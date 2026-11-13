// backend/src/modules/plans/plans.service.js
//
// NGHIỆP VỤ PHÂN CÔNG NGƯỜI PHỤ TRÁCH MÃ HÀNG.
//
// Đơn vị hiển thị là một LƯỢT CHUYỂN ĐỔI: trên mỗi chuyền, xếp các dòng KHT
// theo thời điểm vào chuyền, rồi gom các dòng LIÊN TIẾP cùng mã hàng. Giống
// Hi-Garment: chuyền 01 chạy AP768LJ -> AP503MJ -> AU587MJ -> AP503MJ thì
// AP503MJ là HAI lượt, hiển thị hai dòng, phân công riêng.
//
// Phân công lưu theo từng KHTId (tb_plan.kht_id) - không theo (chuyền, mã) -
// để hai lượt cùng mã không dính nhau, và khi người lập kế hoạch dời ngày thì
// người phụ trách vẫn đi theo đúng dòng kế hoạch.

const ApiError = require("../../utils/ApiError");
const adminService = require("../admin/admin.service");
const repo = require("./plans.repository");

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS_PER_ASSIGN = 500;

const MAX_KHT_PER_ASSIGN = 5000;

const byLineThenTime = (x, y) =>
  Number(x.line) - Number(y.line) ||
  String(x.line_in_at).localeCompare(String(y.line_in_at)) ||
  Number(x.kht_id) - Number(y.kht_id);

/**
 * Chia các dòng KHT thành các lượt chuyển đổi: trên mỗi chuyền, các dòng
 * liên tiếp (theo thời điểm vào chuyền) cùng mã hàng là một lượt.
 */
const buildRuns = (rows) => {
  const sorted = [...rows].sort(byLineThenTime);
  const runs = [];
  let cur = null;

  for (const r of sorted) {
    if (!cur || cur.line !== r.line || cur.product !== r.product) {
      cur = {
        key: `${r.line}|${r.product}|${r.kht_id}`,
        line: r.line,
        product: r.product,
        customer: r.customer,
        categories: new Set(),
        quantity: 0,
        line_in_date: r.line_in_date,
        last_line_in_date: r.line_in_date,
        sewing_date: r.sewing_date,
        pos: [],
      };
      runs.push(cur);
    }

    if (r.category) cur.categories.add(r.category);
    cur.quantity += Number(r.quantity) || 0;
    cur.pos.push({
      kht_id: String(r.kht_id),
      buy_month: r.buy_month,
      po_no: r.po_no,
      category: r.category,
      quantity: Number(r.quantity) || 0,
      capacity: r.capacity,
      line_in_date: r.line_in_date,
      sewing_date: r.sewing_date,
    });
    if (r.line_in_date > cur.last_line_in_date) {
      cur.last_line_in_date = r.line_in_date;
    }
    if (r.sewing_date && (!cur.sewing_date || r.sewing_date < cur.sewing_date)) {
      cur.sewing_date = r.sewing_date;
    }
  }

  return runs.map(({ categories, ...run }) => ({
    ...run,
    category: [...categories].join(", "),
  }));
};

// ── Dọn KHT đã bị HiGMF xoá ────────────────────────────────────────────────
//
// Khi người lập kế hoạch xoá một dòng KHT bên HiGMF, dòng tương ứng trong
// tb_plan không còn ai đọc tới. Bước này XOÁ MỀM chúng (deleted_by = 0 =
// hệ thống).
//
// Chỉ xoá khi KHTId KHÔNG CÒN TỒN TẠI trong OMM_KeHoachThang. KHT chạy xong
// (hết "MoiTao") vẫn còn trong bảng -> giữ nguyên làm lịch sử ai phụ trách.
//
// - Chạy NỀN sau khi tải danh sách, tối đa 10 phút một lần: không làm chậm
//   trang, lỗi chỉ ghi log.
// - Chỉ xét KHT vào chuyền trong 90 ngày gần đây (KHT bị xoá thường là kế
//   hoạch sắp tới), bỏ qua KHT đang có trong danh sách vừa tải.
// - Chốt an toàn: nếu "mất" quá nửa số KHT cần xét (> 20 dòng) thì nhiều khả
//   năng HiGMF đang lỗi chứ không phải bị xoá thật -> không làm gì.

const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const SWEEP_LOOKBACK_DAYS = 90;
const SYSTEM_USER_ID = 0;
let lastSweepAt = 0;
let sweepRunning = false;

const isoDaysAgo = (days) => {
  const d = new Date(Date.now() - days * 86400000);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
};

/**
 * Xoá mềm các dòng tb_plan có KHTId đã bị HiGMF xoá.
 *
 * @param {Set<string>} [knownAlive] KHTId vừa thấy bên HiGMF - khỏi hỏi lại
 * @returns {Promise<{checked: number, removed: number, skipped?: string}>}
 */
const sweepDeletedKht = async (knownAlive = new Set()) => {
  const candidates = (
    await repo.findActiveKhtIds(isoDaysAgo(SWEEP_LOOKBACK_DAYS))
  ).filter((id) => !knownAlive.has(id));
  if (!candidates.length) return { checked: 0, removed: 0 };

  const existing = await repo.findExistingKhtIds(candidates);
  const missing = candidates.filter((id) => !existing.has(id));

  if (missing.length > 20 && missing.length > candidates.length / 2) {
    console.warn(
      `[plans] Bỏ qua dọn KHT: ${missing.length}/${candidates.length} KHT không thấy bên HiGMF - nghi HiGMF lỗi`
    );
    return { checked: candidates.length, removed: 0, skipped: "too_many" };
  }

  const removed = await repo.softDeleteByKht(missing, SYSTEM_USER_ID);
  if (removed) {
    console.log(`[plans] Đã xoá mềm ${removed} dòng tb_plan có KHT bị HiGMF xoá`);
  }
  return { checked: candidates.length, removed };
};

/** Gọi sweepDeletedKht ở nền, tối đa một lần mỗi SWEEP_INTERVAL_MS. */
const scheduleSweep = (knownAlive) => {
  const now = Date.now();
  if (sweepRunning || now - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = now;
  sweepRunning = true;
  sweepDeletedKht(knownAlive)
    .catch((err) => console.error("[plans] Lỗi khi dọn KHT đã xoá:", err.message))
    .finally(() => {
      sweepRunning = false;
    });
};

/**
 * Người có thể được phân công = người đã được cấp quyền vào hệ thống.
 * Lý do: người phụ trách phải đăng nhập được để cập nhật tiến độ mã của mình.
 */
const listOwners = async () => {
  const users = await adminService.getAssignedUsers();
  return users
    .filter((u) => !String(u.ma_nv).startsWith("ID-"))
    .map((u) => ({
      id: Number(u.id),
      ma_nv: u.ma_nv,
      ten_nv: u.ten_nv,
      ten_phong_ban: u.ten_phong_ban || null,
      ten_bo_phan: u.ten_bo_phan || null,
      permissions: u.permissions,
    }));
};

// Nhóm của lượt = KHTId dòng đầu lượt (vào chuyền sớm nhất). Các dòng tb_plan
// cùng run_kht_id là cùng một lượt chuyển đổi.
const runKhtOf = (run) => run.pos[0].kht_id;

const toRows = (run, khtIds) =>
  khtIds.map((kht_id) => ({
    kht_id,
    run_kht_id: runKhtOf(run),
    line: run.line,
    product: run.product,
    line_in_date: run.line_in_date,
  }));

/**
 * Ghi người phụ trách / cờ lặp lại cho các PO mới của lượt (người ghi = 0,
 * hệ thống). Lỗi chỉ ghi log: danh sách trả về vẫn đúng, lần tải sau sẽ
 * thử ghi lại.
 */
const applyInheritance = async (inherit, inheritRepeat) => {
  try {
    const byOwner = new Map();
    for (const { run, ownerId, khtIds } of inherit) {
      if (!byOwner.has(ownerId)) byOwner.set(ownerId, []);
      byOwner.get(ownerId).push(...toRows(run, khtIds));
    }
    for (const [ownerId, rows] of byOwner) {
      await repo.upsertColumn(rows, "id_nhan_vien", ownerId, SYSTEM_USER_ID);
    }
    const repeatRows = inheritRepeat.flatMap(({ run, khtIds }) =>
      toRows(run, khtIds)
    );
    await repo.upsertColumn(repeatRows, "is_repeat", 1, SYSTEM_USER_ID);

    const n = inherit.reduce((s, x) => s + x.khtIds.length, 0);
    if (n || repeatRows.length) {
      console.log(
        `[plans] PO mới tự nhận theo lượt: ${n} người phụ trách, ${repeatRows.length} cờ lặp lại`
      );
    }
  } catch (err) {
    console.error("[plans] Lỗi khi gán PO mới theo lượt:", err.message);
  }
};

/**
 * Mọi (chuyền, mã hàng) còn kế hoạch "MoiTao", kèm người phụ trách.
 * Sắp theo chuyền, rồi ngày vào chuyền.
 */
const listPlans = async ({ line } = {}) => {
  if (line && !/^\d+$/.test(String(line))) {
    throw ApiError.badRequest("Mã chuyền phải là số");
  }

  const rows = await repo.findLegacyPlanRows({ line });
  const runs = buildRuns(rows);
  scheduleSweep(new Set(rows.map((r) => String(r.kht_id))));

  const [assignments, owners] = await Promise.all([
    repo.findAssignments(rows.map((r) => r.kht_id)),
    listOwners(),
  ]);

  const assignMap = new Map(assignments.map((a) => [String(a.kht_id), a]));
  const ownerMap = new Map(owners.map((o) => [o.id, o]));

  const inherit = [];
  const inheritRepeat = [];
  const regroup = new Map(); // run_kht_id -> kht_id đang lưu sai nhóm
  const items = runs.map((run) => {
    const runKht = runKhtOf(run);
    for (const po of run.pos) {
      const a = assignMap.get(po.kht_id);
      if (a && String(a.run_kht_id ?? "") !== runKht) {
        if (!regroup.has(runKht)) regroup.set(runKht, []);
        regroup.get(runKht).push(po.kht_id);
      }
    }

    // Người phụ trách của lượt = người được gán cho NHIỀU KHT nhất trong lượt.
    const counts = new Map();
    let latest = null;
    let isRepeat = false;
    for (const po of run.pos) {
      const a = assignMap.get(po.kht_id);
      if (!a) continue;
      // Một KHT trong lượt được đánh dấu lặp lại -> cả lượt là mã lặp lại
      if (a.is_repeat) isRepeat = true;
      if (!a.id_nhan_vien) continue;
      const id = Number(a.id_nhan_vien);
      counts.set(id, (counts.get(id) || 0) + 1);
      if (!latest || a.updated_at > latest) latest = a.updated_at;
    }
    let ownerId = null;
    let ownerPo = 0;
    for (const [id, n] of counts) {
      if (n > ownerPo) {
        ownerId = id;
        ownerPo = n;
      }
    }
    const o = ownerId ? ownerMap.get(ownerId) : null;

    // PO mới HiGMF thêm vào lượt sau khi phân công: tự nhận người phụ trách
    // và cờ lặp lại của lượt. Chỉ khi lượt có ĐÚNG MỘT người phụ trách và
    // người đó còn quyền - lượt có 2 người (hai lượt cũ nhập lại) vẫn để
    // admin quyết qua cảnh báo "x/y PO".
    if (ownerId && counts.size === 1 && o && ownerPo < run.pos.length) {
      const missing = run.pos.filter(
        (po) => !assignMap.get(po.kht_id)?.id_nhan_vien
      );
      inherit.push({ run, ownerId, khtIds: missing.map((po) => po.kht_id) });
      ownerPo = run.pos.length;
    }
    if (isRepeat) {
      const unflagged = run.pos.filter(
        (po) => !assignMap.get(po.kht_id)?.is_repeat
      );
      if (unflagged.length) {
        inheritRepeat.push({ run, khtIds: unflagged.map((po) => po.kht_id) });
      }
    }

    return {
      ...run,
      owner: ownerId
        ? {
            id: ownerId,
            ma_nv: o?.ma_nv || null,
            ten_nv: o?.ten_nv || `Nhân viên #${ownerId}`,
            // Đã bị thu hồi quyền sau khi được phân công
            has_access: Boolean(o),
          }
        : null,
      owner_po: ownerPo,
      assigned_at: latest,
      is_repeat: isRepeat,
    };
  });

  await applyInheritance(inherit, inheritRepeat);
  if (regroup.size) {
    await repo
      .setRunKht(regroup)
      .catch((err) =>
        console.error("[plans] Lỗi khi cập nhật nhóm lượt:", err.message)
      );
  }

  return { line: line || null, items };
};

/**
 * Kiểm tra danh sách lượt gửi lên và trải ra thành từng dòng KHT.
 *
 * @param {Array<object>} items [{ line, product, line_in_date, kht_ids: [...] }]
 * @returns {Array<{kht_id, line, product, line_in_date}>}
 */
const toKhtRows = (items) => {
  if (!Array.isArray(items) || items.length === 0) {
    throw ApiError.badRequest("Chưa chọn mã hàng nào");
  }
  if (items.length > MAX_ITEMS_PER_ASSIGN) {
    throw ApiError.badRequest(
      `Mỗi lần chỉ xử lý tối đa ${MAX_ITEMS_PER_ASSIGN} mã hàng`
    );
  }

  const rows = [];
  for (const it of items) {
    const line = String(it?.line ?? "").trim();
    const product = String(it?.product ?? "").trim();
    const khtIds = Array.isArray(it?.kht_ids) ? it.kht_ids : [];
    if (!line || !product || line.length > 20 || product.length > 50) {
      throw ApiError.badRequest("Mỗi mã hàng phải có line và product hợp lệ");
    }
    if (khtIds.length === 0 || khtIds.some((id) => !/^\d+$/.test(String(id)))) {
      throw ApiError.badRequest(`Mã ${product} thiếu danh sách KHT hợp lệ`);
    }
    const lineInDate = DATE_RE.test(it.line_in_date || "")
      ? it.line_in_date
      : null;
    // kht_ids gửi lên theo thứ tự vào chuyền -> phần tử đầu là dòng đầu lượt.
    // Nếu lệch, lần tải danh sách kế tiếp sẽ sửa lại (setRunKht).
    const runKhtId = String(khtIds[0]);
    for (const id of khtIds) {
      rows.push({
        kht_id: String(id),
        run_kht_id: runKhtId,
        line,
        product,
        line_in_date: lineInDate,
      });
    }
  }
  if (rows.length > MAX_KHT_PER_ASSIGN) {
    throw ApiError.badRequest("Chọn quá nhiều dòng kế hoạch trong một lần");
  }
  return rows;
};

/**
 * Gán / gỡ người phụ trách cho một hoặc nhiều lượt chuyển đổi.
 *
 * @param {Array<object>} items [{ line, product, line_in_date, kht_ids: [...] }]
 * @param {number|null} idNhanVien null = gỡ phân công
 * @param {number} operatorUserId
 */
const assignOwner = async (items, idNhanVien, operatorUserId) => {
  const rows = toKhtRows(items);
  const khtIds = rows.map((r) => r.kht_id);

  if (idNhanVien === null || idNhanVien === undefined || idNhanVien === "") {
    await repo.upsertColumn(rows, "id_nhan_vien", null, operatorUserId);
    await repo.pruneEmpty(khtIds, operatorUserId);
    return { count: items.length, id_nhan_vien: null };
  }

  const ownerId = Number(idNhanVien);
  const owners = await listOwners();
  if (!owners.some((o) => o.id === ownerId)) {
    throw ApiError.badRequest(
      "Người được phân công phải là nhân viên đã được cấp quyền vào hệ thống QCO"
    );
  }

  await repo.upsertColumn(rows, "id_nhan_vien", ownerId, operatorUserId);
  return { count: items.length, id_nhan_vien: ownerId };
};

/**
 * Đánh dấu / bỏ đánh dấu một hoặc nhiều lượt là MÃ HÀNG LẶP LẠI.
 *
 * @param {Array<object>} items [{ line, product, line_in_date, kht_ids: [...] }]
 * @param {boolean} isRepeat
 * @param {number} operatorUserId
 */
const setRepeat = async (items, isRepeat, operatorUserId) => {
  if (typeof isRepeat !== "boolean") {
    throw ApiError.badRequest("is_repeat phải là true hoặc false");
  }
  const rows = toKhtRows(items);
  await repo.upsertColumn(rows, "is_repeat", isRepeat ? 1 : 0, operatorUserId);
  if (!isRepeat) {
    await repo.pruneEmpty(rows.map((r) => r.kht_id), operatorUserId);
  }
  return { count: items.length, is_repeat: isRepeat };
};

module.exports = {
  listPlans,
  listOwners,
  assignOwner,
  setRepeat,
  buildRuns,
  sweepDeletedKht,
};
