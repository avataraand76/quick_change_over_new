// backend/src/modules/dashboard/dashboard.service.js
//
// HIỆU SUẤT 3 NGÀY ĐẦU SAU CHUYỂN ĐỔI.
//
// 1. Tìm ngày chuyển đổi (n1) từ báo cáo năng suất ngày của Hiline
//    (HiPro.BaoCao_NangSuat_Ngay). Trên mỗi chuyền, ngày n1 phải thoả CẢ:
//    - báo cáo đổi sang mã chưa xuất hiện trong NEW_WINDOW ngày làm việc trước
//      (lọc chuyền chạy song song hai mã, báo cáo đổi qua đổi lại);
//    - B1: số còn lại của mã cũ (a) < may trong ngày hôm trước (b), với
//      a = kế hoạch - luỹ kế (STT 2 - STT 3) và b = STT 17, đều của ngày
//      làm việc trước n1. Điều kiện này lọc lần đổi đợt kế hoạch/PO.
// 2. Hiệu suất ngày k = nhập kho mã mới trong ngày / định mức Đ.
//    - B2 (ngày 1): Đ = (T - t-) / SAM, t- = a / b * T - phần thời gian
//      chuyền còn may mã cũ.
//      T: bản chốt khai báo định mức của chuyền ĐÚNG NGÀY n1
//      (IT_VLH...DinhMuc_History). T trong khai báo hiện tại bị ghi đè mỗi
//      ngày nên chỉ dùng khi không có bản chốt (trước 29/10/2026).
//      SAM: khai báo HIỆN TẠI (SAM trong bản chốt có thể là số nhập sai rồi
//      sửa sau, ví dụ C15 AU778MST ngày 14/11 ghi 1968, sau sửa 1350).
//    - Ngày 2, 3: Đ = định mức trong ngày của báo cáo Hiline (STT 16).
//    Hàng MITSU (khách hàng của đơn hàng eGMF), CẢ 3 NGÀY: n = số quét code
//    lần 2 (c2) trong ngày (report_mitsu.Kiem_Lan_2), không lấy nhập kho.
//    Nhập kho: nhật ký quét nhập kho eGMF. Ngày không có số quét (nhập kho
//    hoặc c2) -> n = 0, KHÔNG lấy tạm số may ra của báo cáo.
// 3. Ghép lần chuyển đổi với LƯỢT KẾ HOẠCH HiGMF (các KHT liên tiếp cùng mã
//    trên chuyền, MỌI tình trạng kể cả đã chạy xong) cùng chuyền, cùng mã,
//    ngày vào chuyền kế hoạch gần nhất. Người phụ trách + cờ lặp lại lấy từ
//    tb_plan theo CHÍNH các KHT của lượt đó. Lượt không có KHT nào được phân
//    công -> không đưa vào báo cáo.
//
//    Vì sao không ghép thẳng với tb_plan: tb_plan chỉ có lượt "MoiTao". Ví dụ
//    chuyền 25 chuyển sang BM077LP ngày 04/11 (KHT 137040-137044, nay đã chạy
//    xong); lượt BM077LP kế hoạch 13/11 (KHT 137046/137048) chỉ là may tiếp,
//    không phải chuyển đổi mới - không được gán người của lượt 13/11 cho lần
//    chuyển đổi 04/11.

const ApiError = require("../../utils/ApiError");
const plansService = require("../plans/plans.service");
const repo = require("./dashboard.repository");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_TARGETS = { d1: 60, d2: 70, d3: 80 };
const HSBQ_TARGET = 70; // ramp-up đạt khi HSBQ 3 ngày >= 70%
const NEW_WINDOW = 10; // ngày làm việc - mã không thấy trong ngần này = mã mới vào
const HISTORY_DAYS = 40; // đọc lùi để biết mã đã chạy trước kỳ báo cáo chưa
const FOLLOW_DAYS = 14; // đọc tới sau kỳ để đủ ngày 2, ngày 3
const DAY3_WITHIN = 10; // ngày làm việc - quá xa thì bỏ, không tính là ngày 1-3
const MATCH_PLAN_DAYS = 14; // lệch tối đa giữa ngày vào chuyền kế hoạch và thực tế
const MAX_RANGE_DAYS = 366;
const TREND_MONTHS = 6; // biểu đồ xu hướng: 6 tháng tính tới tháng cuối kỳ

const toIso = (d) => {
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return toIso(d);
};
const dayDiff = (a, b) =>
  Math.round((new Date(`${a}T00:00:00`) - new Date(`${b}T00:00:00`)) / 864e5);
const sameProduct = (a, b) =>
  String(a || "")
    .trim()
    .toUpperCase() ===
  String(b || "")
    .trim()
    .toUpperCase();
const avg = (vals) =>
  vals.length
    ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length)
    : null;

/** "2026-11" lùi n tháng -> "2026-06-01" */
const monthStartBack = (iso, n) => {
  const d = new Date(`${iso.slice(0, 7)}-01T00:00:00`);
  d.setMonth(d.getMonth() - n);
  return toIso(d);
};

/**
 * HSBQ 3 ngày theo tháng (theo ngày chuyển đổi), mỗi nhóm một chuỗi.
 * Tháng không có lượt nào của nhóm -> null (đường đứt đoạn, không vẽ 0%).
 */
const buildMonthly = (rows, monthKeys) => {
  const monthAvg = (list) =>
    monthKeys.map((m) =>
      avg(
        list
          .filter((r) => r.date.startsWith(m) && r.hsbq3 != null)
          .map((r) => r.hsbq3),
      ),
    );
  const groups = [...new Set(rows.map((r) => r.group))];
  return {
    months: monthKeys,
    series: groups.map((g) => ({
      name: g,
      values: monthAvg(rows.filter((r) => r.group === g)),
    })),
    company: monthAvg(rows),
  };
};

/** Kỳ mặc định: từ đầu tháng tới hôm nay. */
const resolvePeriod = ({ from, to } = {}) => {
  const today = toIso(new Date());
  const f = from || `${today.slice(0, 8)}01`;
  const t = to || today;
  if (!DATE_RE.test(f) || !DATE_RE.test(t)) {
    throw ApiError.badRequest("from / to phải có dạng YYYY-MM-DD");
  }
  if (f > t) throw ApiError.badRequest("from phải trước hoặc bằng to");
  if (dayDiff(t, f) > MAX_RANGE_DAYS) {
    throw ApiError.badRequest("Chỉ xem tối đa một năm");
  }
  return { from: f, to: t };
};

const productKey = (line, product) =>
  `${Number(line)}|${String(product || "")
    .trim()
    .toUpperCase()}`;

/**
 * Lần chuyển đổi thực tế trong [from, to] kèm hiệu suất ngày 1-3.
 *
 * @param {Array<{date, line, product, plan, cum, dayTarget, sewn, rate}>} cells
 * @param {{daily: Map<string, {product, sam, t}>, latest: Map<string, {sam, t}>}} stdTimes
 *        daily khoá "ngày|chuyền" (bản chốt theo ngày), latest khoá "chuyền|MÃ"
 * @param {Map<string, number>}   warehouse  khoá "ngày|chuyền|MÃ"
 * @param {{products: Set<string>, qc2: Map<string, number>}} mitsu
 *        mã hàng MITSU + số quét code lần 2 khoá "ngày|chuyền|MÃ"
 */
const detectChangeovers = (cells, from, to, stdTimes, warehouse, mitsu) => {
  // Ngày làm việc của từng chuyền: có may và có mã hàng
  const byLine = new Map();
  for (const c of cells) {
    if (!c.product || c.sewn <= 0) continue;
    if (!byLine.has(c.line)) byLine.set(c.line, []);
    byLine.get(c.line).push(c);
  }

  const result = [];
  for (const [line, days] of byLine) {
    days.sort((a, b) => a.date.localeCompare(b.date));
    days.forEach((day, i) => {
      if (day.date < from || day.date > to) return;
      // Ngày đầu tiên không có lịch sử trước đó -> không chắc là mới vào
      if (i === 0) return;
      const recent = days.slice(Math.max(0, i - NEW_WINDOW), i);
      if (recent.some((d) => sameProduct(d.product, day.product))) return;

      // B1: mã cũ phải sắp hết - còn lại (a) < may hôm trước (b)
      const prev = days[i - 1];
      if (prev.plan == null || prev.cum == null) return;
      const a = prev.plan - prev.cum;
      const b = prev.sewn;
      if (!(a < b)) return;

      const series = days
        .slice(i, i + DAY3_WITHIN)
        .filter((d) => sameProduct(d.product, day.product))
        .slice(0, 3);
      // Mã chỉ hiện 1-2 ngày rồi chuyền may mã khác suốt sau đó: báo cáo ghi
      // nhầm / may chen vài chiếc, không phải chuyển đổi -> bỏ.
      if (series.length < 3) {
        const lastIdx = days.indexOf(series[series.length - 1]);
        if (days.length - 1 - lastIdx >= 3) return;
      }

      // B2 (ngày 1): Đ = (T - t-) / SAM. Mã cũ đã hết (a <= 0) -> t- = 0.
      // Ngày 2, 3: Đ = định mức trong ngày của báo cáo Hiline.
      const snap = stdTimes.daily.get(`${day.date}|${Number(line)}`);
      const daily =
        snap && sameProduct(snap.product, day.product) ? snap : null;
      const latest = stdTimes.latest.get(productKey(line, day.product));
      const std =
        daily || latest
          ? {
              t: daily ? daily.t : latest.t,
              sam: latest ? latest.sam : daily.sam,
              source: daily ? "chot_ngay" : "khai_bao",
            }
          : null;
      const tOld = std ? (Math.max(0, a) / b) * std.t : null;
      const dmOf = (d, k) => {
        if (k > 0) return d.dayTarget;
        return std ? (std.t - tOld) / std.sam : null;
      };

      // B3: hiệu suất = nhập kho / định mức. Hàng MITSU: quét code lần 2.
      const isMitsu = mitsu.products.has(
        String(day.product).trim().toUpperCase(),
      );
      const perDay = series.map((d, k) => {
        const key = `${d.date}|${productKey(line, day.product)}`;
        const wh = warehouse.get(key);
        const qc2 = mitsu.qc2.get(key);
        let n;
        let source;
        if (isMitsu && qc2 > 0) {
          n = qc2;
          source = "quet_c2";
        } else if (!isMitsu && wh > 0) {
          n = wh;
          source = "nhap_kho";
        } else {
          // Không có số quét trong ngày -> 0 (không lấy tạm số may ra)
          n = 0;
          source = "khong_co";
        }
        const dm = dmOf(d, k);
        return {
          date: d.date,
          rate: dm > 0 ? Math.round((n / dm) * 100) : null,
          qty: n,
          source,
          target: dm != null ? Math.round(dm) : null,
          hiline_rate: d.rate,
        };
      });

      const rates = perDay.map((d) => d.rate);
      const done = rates.filter((r) => r != null);

      result.push({
        line,
        product: day.product,
        date: day.date,
        days: perDay,
        d1: rates[0] ?? null,
        d2: rates[1] ?? null,
        d3: rates[2] ?? null,
        hsbq3: avg(done),
        // Chỉ kết luận khi đã đủ 3 ngày
        complete: done.length === 3,
        calc: {
          prev_product: prev.product,
          a,
          b,
          sam: std?.sam ?? null,
          t: std?.t ?? null,
          t_old: tOld != null ? Math.round(tOld) : null,
          std_source: std?.source ?? null,
          customer: isMitsu ? "MITSU" : null,
          missing_std: !std,
        },
      });
    });
  }
  return result;
};

/**
 * Gom KHT HiGMF thành lượt: trên mỗi chuyền, xếp theo thời điểm vào chuyền,
 * các KHT liên tiếp cùng mã là một lượt (giống trang Phân công). Gắn người
 * phụ trách = người được gán nhiều KHT nhất; lặp lại nếu có KHT bị đánh dấu.
 */
const buildPlanRuns = (khtRows, assignments) => {
  const sorted = [...khtRows].sort(
    (x, y) =>
      Number(x.line) - Number(y.line) ||
      String(x.line_in_at).localeCompare(String(y.line_in_at)) ||
      Number(x.kht_id) - Number(y.kht_id),
  );
  const runs = [];
  let cur = null;
  for (const k of sorted) {
    if (!cur || cur.line !== k.line || !sameProduct(cur.product, k.product)) {
      cur = {
        line: k.line,
        product: k.product,
        line_in_date: String(k.line_in_at).slice(0, 10),
        run_kht_id: k.kht_id,
        counts: new Map(),
        is_repeat: false,
      };
      runs.push(cur);
    }
    const a = assignments.get(k.kht_id);
    if (!a) continue;
    if (a.is_repeat) cur.is_repeat = true;
    if (a.id_nhan_vien) {
      const id = Number(a.id_nhan_vien);
      cur.counts.set(id, (cur.counts.get(id) || 0) + 1);
    }
  }
  return runs.map(({ counts, ...run }) => {
    let owner = null;
    let best = 0;
    for (const [id, n] of counts) {
      if (n > best) {
        owner = id;
        best = n;
      }
    }
    return { ...run, id_nhan_vien: owner };
  });
};

/** Lượt kế hoạch cùng chuyền, cùng mã, vào chuyền gần ngày chuyển đổi nhất. */
const matchPlan = (co, planRuns) => {
  let best = null;
  let bestGap = Infinity;
  for (const run of planRuns) {
    if (run.line !== co.line || !sameProduct(run.product, co.product)) continue;
    const gap = Math.abs(dayDiff(run.line_in_date, co.date));
    if (gap <= MATCH_PLAN_DAYS && gap < bestGap) {
      best = run;
      bestGap = gap;
    }
  }
  return best;
};

/**
 * Bảng "Chi tiết hiệu suất 3 ngày và ramp-up theo nhóm chuyển đổi".
 *
 * @param {{from?: string, to?: string}} query
 */
const getChangeoverPerformance = async (query = {}) => {
  const { from, to } = resolvePeriod(query);
  // Đọc rộng ra để vẽ được xu hướng 6 tháng
  const trendFrom = monthStartBack(to, TREND_MONTHS - 1);
  const scanFrom = trendFrom < from ? trendFrom : from;

  const [
    cells,
    khtRows,
    assignments,
    owners,
    latestStd,
    dailyStd,
    warehouse,
    mitsuProducts,
    qc2,
  ] = await Promise.all([
    repo.findDailyLineReport(
      addDays(scanFrom, -HISTORY_DAYS),
      addDays(to, FOLLOW_DAYS),
    ),
    repo.findPlanKhtRows(
      addDays(scanFrom, -HISTORY_DAYS),
      addDays(to, MATCH_PLAN_DAYS),
    ),
    repo.findAssignmentsByKht(),
    plansService.listOwners(),
    repo.findStandardTimes(),
    repo.findDailyStandardTimes(scanFrom, to),
    repo.findDailyWarehouseIn(scanFrom, addDays(to, FOLLOW_DAYS)),
    repo.findMitsuProducts(),
    repo.findDailyQc2Mitsu(scanFrom, addDays(to, FOLLOW_DAYS)),
  ]);
  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  const planRuns = buildPlanRuns(khtRows, assignments);

  const stdTimes = { daily: dailyStd, latest: latestStd };
  const mitsu = { products: mitsuProducts, qc2 };
  const all = detectChangeovers(cells, scanFrom, to, stdTimes, warehouse, mitsu)
    .map((co) => {
      const plan = matchPlan(co, planRuns);
      const ownerId = plan?.id_nhan_vien || null;
      const o = ownerId ? ownerMap.get(ownerId) : null;
      return {
        ...co,
        run_kht_id: plan?.run_kht_id || null,
        plan_line_in_date: plan?.line_in_date || null,
        // null = chưa phân công / chưa xác định mã mới hay lặp lại
        is_repeat: plan ? plan.is_repeat : null,
        owner: ownerId
          ? {
              id: ownerId,
              ma_nv: o?.ma_nv || null,
              ten_nv: o?.ten_nv || `Nhân viên #${ownerId}`,
            }
          : null,
        group: ownerId
          ? (o?.ten_nv || `Nhân viên #${ownerId}`).toUpperCase()
          : null,
        ramp_up: co.complete ? co.hsbq3 >= HSBQ_TARGET : null,
      };
    })
    // Báo cáo chỉ tính lượt ĐÃ PHÂN CÔNG: lượt không ai phụ trách (chuyền
    // mẫu, mã cũ trước khi có trang Phân công...) không thuộc nhóm nào.
    .filter((r) => r.owner)
    .sort(
      (a, b) => a.date.localeCompare(b.date) || Number(a.line) - Number(b.line),
    );

  const monthKeys = Array.from({ length: TREND_MONTHS }, (_, i) =>
    monthStartBack(to, TREND_MONTHS - 1 - i).slice(0, 7),
  );
  const monthly = buildMonthly(
    all.filter((r) => r.date >= trendFrom),
    monthKeys,
  );

  const rows = all
    .filter((r) => r.date >= from)
    .map((r, i) => ({ stt: i + 1, ...r }));

  return {
    period: { from, to },
    day_targets: DAY_TARGETS,
    hsbq_target: HSBQ_TARGET,
    rows,
    monthly,
  };
};

module.exports = { getChangeoverPerformance, detectChangeovers };
