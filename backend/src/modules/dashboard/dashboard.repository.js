// backend/src/modules/dashboard/dashboard.repository.js
//
// TẦNG TRUY VẤN CHO DASHBOARD HIỆU SUẤT SAU CHUYỂN ĐỔI.
//
// - `db.legacy` (HiPro, MSSQL, CHỈ ĐỌC): báo cáo năng suất ngày của Hiline.
// - `db.app`    (qco_database): các lượt đã phân công (tb_plan). Cùng máy
//   chủ MySQL nên đọc luôn report_mitsu (quét code lần 2 hàng MITSU).

const env = require("../../config/env");
const { db } = require("../../database");
const { sql } = require("../../database/mssql");
const ApiError = require("../../utils/ApiError");

// Các dòng cần trong HiPro.dbo.BaoCao_NangSuat_Ngay - bảng dạng "xoay": mỗi
// ngày 20 dòng (STT), mỗi chuyền một cột lineN.
const STT_PRODUCT = 1; // "Mã Hàng": "AP503MJ##578dd3##11-Nov"
const STT_PLAN = 2; // kế hoạch (số lượng yêu cầu) của mã đang chạy
const STT_CUM = 3; // luỹ kế may ra của mã đang chạy
const STT_DAY_TARGET = 16; // "Định mức trong ngày" của mã đang chạy
const STT_SEWN = 17; // "May trong ngày"
const STT_RATE = 20; // "Tỉ lệ" - hiệu suất ngày (%)

/**
 * Báo cáo năng suất ngày, trải thành từng (ngày, chuyền).
 *
 * @param {string} from YYYY-MM-DD
 * @param {string} to   YYYY-MM-DD (tính cả ngày này)
 * @returns {Promise<Array<{date, line, product, plan, cum, dayTarget, sewn, rate}>>}
 */
const findDailyLineReport = async (from, to) => {
  if (!db.legacy) {
    throw ApiError.internal(
      "Chưa cấu hình kết nối HiPro (MSSQL_SERVER trong .env)",
    );
  }

  const result = await db.legacy
    .request()
    .input("from", sql.Date, from)
    .input("to", sql.Date, to).query(`
      SELECT CONVERT(varchar(10), Ngay, 23) AS report_date, *
      FROM HiPro.dbo.BaoCao_NangSuat_Ngay WITH (NOLOCK)
      WHERE Ngay >= @from AND Ngay < DATEADD(day, 1, @to)
        AND STT IN (${STT_PRODUCT}, ${STT_PLAN}, ${STT_CUM}, ${STT_DAY_TARGET}, ${STT_SEWN}, ${STT_RATE})
    `);

  const num = (text) => {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : null;
  };
  // (ngày|chuyền) -> { date, line, product, plan, cum, dayTarget, sewn, rate }
  const cells = new Map();
  for (const row of result.recordset) {
    for (const [col, raw] of Object.entries(row)) {
      const m = /^line(\d+)$/.exec(col);
      if (!m) continue;
      const line = String(Number(m[1]));
      const key = `${row.report_date}|${line}`;
      if (!cells.has(key)) {
        cells.set(key, {
          date: row.report_date,
          line,
          product: null,
          plan: null,
          cum: null,
          dayTarget: null,
          sewn: 0,
          rate: null,
        });
      }
      const c = cells.get(key);
      const text = raw == null ? "" : String(raw).trim();
      if (row.STT === STT_PRODUCT) {
        c.product = text.split("##")[0].trim() || null;
      } else if (row.STT === STT_PLAN) {
        c.plan = num(text);
      } else if (row.STT === STT_CUM) {
        c.cum = num(text);
      } else if (row.STT === STT_DAY_TARGET) {
        c.dayTarget = num(text);
      } else if (row.STT === STT_SEWN) {
        c.sewn = Number(text) || 0;
      } else if (row.STT === STT_RATE) {
        c.rate = num(text);
      }
    }
  }
  return [...cells.values()];
};

/**
 * Mọi dòng KHT (MỌI tình trạng, kể cả đã chạy xong) vào chuyền trong khoảng
 * cho trước - để biết lần chuyển đổi thực tế thuộc lượt kế hoạch nào.
 *
 * @returns {Promise<Array<{kht_id, line, product, line_in_at}>>}
 */
const findPlanKhtRows = async (from, to) => {
  const result = await db.legacy
    .request()
    .input("from", sql.Date, from)
    .input("to", sql.Date, to).query(`
      SELECT
        CAST(kht.KHTId AS varchar(20))                            AS kht_id,
        CAST(dmc.MaChuyen AS varchar(20))                         AS line,
        dh.MaHang                                                 AS product,
        CONVERT(varchar(19), kht.NgayVaoChuyenKeHoachBatDau, 120) AS line_in_at
      FROM eGMF.dbo.OMM_KeHoachThang kht WITH (NOLOCK)
      JOIN eGMF.dbo.OMM_PO_ChiTiet ct  WITH (NOLOCK) ON ct.POCTId = kht.CTPOId
      JOIN eGMF.dbo.OMM_PO po          WITH (NOLOCK) ON po.POId = ct.POId
      JOIN eGMF.dbo.OMM_DonHang dh     WITH (NOLOCK) ON dh.DHId = po.DHId
      JOIN HiPro.dbo.DM_Chuyen dmc     WITH (NOLOCK) ON dmc.IdChuyenOMM = kht.ChuyenId
      WHERE kht.isGoc = 0
        AND kht.NgayVaoChuyenKeHoachBatDau >= @from
        AND kht.NgayVaoChuyenKeHoachBatDau < DATEADD(day, 1, @to)
    `);
  return result.recordset;
};

/**
 * Phân công còn hiệu lực trong tb_plan, theo KHTId.
 *
 * @returns {Promise<Map<string, {id_nhan_vien, is_repeat}>>}
 */
const findAssignmentsByKht = async () => {
  const [rows] = await db.app.query(`
    SELECT kht_id, id_nhan_vien, is_repeat
    FROM tb_plan
    WHERE deleted_at IS NULL
  `);
  return new Map(
    rows.map((r) => [
      String(r.kht_id),
      { id_nhan_vien: r.id_nhan_vien, is_repeat: Boolean(r.is_repeat) },
    ]),
  );
};

/**
 * SAM và T (tổng giây lao động/ngày) trong khai báo định mức của Hiline,
 * theo (chuyền, mã hàng) - chỉ giữ bản MỚI NHẤT, T bị ghi đè mỗi ngày. Dùng khi
 * không có bản chốt theo ngày (findDailyStandardTimes). Cột `SoLaoDong` của bảng thực chất là T:
 * T / SAM = `DinhMuc` (sản phẩm/ngày).
 *
 * @returns {Promise<Map<string, {sam, t}>>} khoá "chuyền|MÃ HÀNG"
 */
const findStandardTimes = async () => {
  const result = await db.legacy.request().query(`
    SELECT RTRIM(TenChuyen) AS line, RTRIM(MaHang) AS product,
           SAM AS sam, SoLaoDong AS t, Id
    FROM HiPro.dbo.NV_SoDoChuyen_KhaiBaoDinhMuc WITH (NOLOCK)
    WHERE SAM > 0 AND SoLaoDong > 0
    ORDER BY Id
  `);
  const map = new Map();
  // Id tăng dần: khai báo mới hơn ghi đè khai báo cũ
  for (const r of result.recordset) {
    map.set(`${Number(r.line)}|${String(r.product).toUpperCase()}`, {
      sam: Number(r.sam),
      t: Number(r.t),
    });
  }
  return map;
};

/**
 * SAM và T CHỐT THEO NGÀY: Hiline chụp khai báo định mức của từng chuyền mỗi
 * sáng (cho ngày hôm trước) vào IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History.
 * GioLamViec = T của ngày đó (đổi theo lao động có mặt), DinhMuc = T / SAM =
 * "định mức trong ngày" của báo cáo năng suất. Có T từ 29/10/2026.
 *
 * @returns {Promise<Map<string, {product, sam, t}>>} khoá "ngày|chuyền"
 */
const findDailyStandardTimes = async (from, to) => {
  const result = await db.legacy
    .request()
    .input("from", sql.Date, from)
    .input("to", sql.Date, to).query(`
      SELECT CONVERT(varchar(10), ngay, 23) AS report_date,
             RTRIM(TenChuyen) AS line, RTRIM(MaHang) AS product,
             SAM AS sam, GioLamViec AS t
      FROM IT_VLH.dbo.NV_SoDoChuyen_DinhMuc_History WITH (NOLOCK)
      WHERE ngay >= @from AND ngay <= @to
        AND SAM > 0 AND GioLamViec > 0
      ORDER BY id
    `);
  const map = new Map();
  for (const r of result.recordset) {
    map.set(`${r.report_date}|${Number(r.line)}`, {
      product: String(r.product).toUpperCase(),
      sam: Number(r.sam),
      t: Number(r.t),
    });
  }
  return map;
};

/**
 * Mã hàng của khách MITSU (eGMF: đơn hàng -> khách hàng, TenNgan có "MITSU").
 *
 * @returns {Promise<Set<string>>} MÃ HÀNG viết hoa
 */
const findMitsuProducts = async () => {
  const result = await db.legacy.request().query(`
    SELECT DISTINCT RTRIM(dh.MaHang) AS product
    FROM eGMF.dbo.OMM_DonHang dh WITH (NOLOCK)
    JOIN eGMF.dbo.Lib_KhachHang kh WITH (NOLOCK) ON kh.KHId = dh.KHId
    WHERE kh.TenNgan LIKE '%MITSU%' AND dh.MaHang IS NOT NULL
  `);
  return new Set(
    result.recordset.map((r) => String(r.product).trim().toUpperCase()),
  );
};

/**
 * Số quét code lần 2 (c2) TRONG NGÀY của hàng MITSU, theo (ngày, chuyền, mã):
 * report_mitsu.Kiem_Lan_2.nhanslkiem, mã hàng theo Hi-Garment
 * (MaHang_PO.mahang_higament), chuyền theo PO_Dep.machuyen. Cách nối giống
 * erp-dashboard (utils/nhapKho.helper.js, Q4).
 *
 * @returns {Promise<Map<string, number>>} khoá "ngày|chuyền|MÃ HÀNG"
 */
const findDailyQc2Mitsu = async (from, to) => {
  const rm = env.mysql.reportMitsuDatabase;
  const [rows] = await db.app.query(
    `
    SELECT DATE_FORMAT(kl.ngay, '%Y-%m-%d') AS report_date,
           pd.machuyen                     AS line,
           TRIM(mhp.mahang_higament)       AS product,
           SUM(kl.nhanslkiem)              AS qty
    FROM \`${rm}\`.Kiem_Lan_2 kl
    JOIN \`${rm}\`.MaHang_PO mhp ON kl.id_mahang_po = mhp.id_mahang_po
    JOIN \`${rm}\`.PO_Dep pd     ON kl.id_po_dep    = pd.id_po_dep
    WHERE kl.ngay >= ? AND kl.ngay < DATE_ADD(?, INTERVAL 1 DAY)
    GROUP BY DATE_FORMAT(kl.ngay, '%Y-%m-%d'), pd.machuyen, TRIM(mhp.mahang_higament)
    `,
    [from, to],
  );
  return new Map(
    rows.map((r) => [
      `${r.report_date}|${Number(r.line)}|${String(r.product).toUpperCase()}`,
      Number(r.qty) || 0,
    ]),
  );
};

/**
 * Số nhập kho TRONG NGÀY theo (ngày, chuyền, mã hàng), từ nhật ký quét nhập
 * kho của eGMF. Nhật ký ghi LUỸ KẾ theo (chuyền, đơn hàng, cụm PO) nên số
 * trong ngày = luỹ kế cuối ngày - luỹ kế cuối lần quét trước (kể cả trước kỳ).
 *
 * @returns {Promise<Map<string, number>>} khoá "ngày|chuyền|MÃ HÀNG"
 */
const findDailyWarehouseIn = async (from, to) => {
  const result = await db.legacy
    .request()
    .input("from", sql.Date, from)
    .input("to", sql.Date, to).query(`
      WITH ids AS (
        SELECT DISTINCT DHid
        FROM eGMF.dbo.Kiem_Tra_Nhap_Kho_Log WITH (NOLOCK)
        WHERE NgayQuet >= @from AND NgayQuet < DATEADD(day, 1, @to)
      ),
      d AS (
        SELECT l.chuyen_id, l.DHid, l.cumpo,
               CAST(l.NgayQuet AS date) AS ngay,
               MAX(l.SoLuongNhapKho) AS luy_ke
        FROM eGMF.dbo.Kiem_Tra_Nhap_Kho_Log l WITH (NOLOCK)
        JOIN ids ON ids.DHid = l.DHid
        WHERE l.NgayQuet < DATEADD(day, 1, @to)
        GROUP BY l.chuyen_id, l.DHid, l.cumpo, CAST(l.NgayQuet AS date)
      ),
      x AS (
        SELECT *, LAG(luy_ke) OVER (
                    PARTITION BY chuyen_id, DHid, cumpo ORDER BY ngay) AS truoc
        FROM d
      )
      SELECT CONVERT(varchar(10), x.ngay, 23)  AS report_date,
             CAST(dmc.MaChuyen AS varchar(20)) AS line,
             RTRIM(dh.MaHang)                  AS product,
             SUM(CASE WHEN x.luy_ke > ISNULL(x.truoc, 0)
                      THEN x.luy_ke - ISNULL(x.truoc, 0) ELSE 0 END) AS qty
      FROM x
      JOIN eGMF.dbo.OMM_DonHang dh  WITH (NOLOCK) ON dh.DHId = x.DHid
      JOIN HiPro.dbo.DM_Chuyen dmc  WITH (NOLOCK) ON dmc.IdChuyenOMM = x.chuyen_id
      WHERE x.ngay >= @from
      GROUP BY x.ngay, dmc.MaChuyen, dh.MaHang
    `);
  return new Map(
    result.recordset.map((r) => [
      `${r.report_date}|${Number(r.line)}|${String(r.product).toUpperCase()}`,
      Number(r.qty) || 0,
    ]),
  );
};

module.exports = {
  findDailyLineReport,
  findPlanKhtRows,
  findAssignmentsByKht,
  findStandardTimes,
  findDailyStandardTimes,
  findDailyWarehouseIn,
  findMitsuProducts,
  findDailyQc2Mitsu,
};
