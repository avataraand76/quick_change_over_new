// backend/src/modules/plans/plans.repository.js
//
// TẦNG TRUY VẤN CHO KẾ HOẠCH CHUYỂN ĐỔI + PHÂN CÔNG NGƯỜI PHỤ TRÁCH.
//
// - `db.legacy` (eGMF + HiPro, MSSQL): CHỈ ĐỌC kế hoạch tháng.
// - `db.app`    (qco_database): ĐỌC & GHI tb_plan (ai phụ trách mã nào).

const { db } = require("../../database");
const { sql } = require("../../database/mssql");
const ApiError = require("../../utils/ApiError");

/**
 * Lấy mọi dòng kế hoạch (KHT) đang ở trạng thái "MoiTao" - tức chưa sản xuất
 * xong. Giống màn PRODUCTION SCHEDULE của Hi-Garment: không lọc theo ngày.
 *
 * WITH (NOLOCK): eGMF đang được người lập kế hoạch ghi liên tục; không có
 * NOLOCK câu truy vấn có thể chờ khoá hàng phút. Đọc bẩn chấp nhận được vì
 * đây chỉ là danh sách để phân công, không dùng để tính số liệu.
 *
 * @param {{ line?: string }} filter
 * @returns {Promise<Array<object>>}
 */
const findLegacyPlanRows = async ({ line } = {}) => {
  if (!db.legacy) {
    throw ApiError.internal(
      "Chưa cấu hình kết nối HiGMF (MSSQL_SERVER trong .env)"
    );
  }

  const request = db.legacy.request();

  let lineFilter = "";
  if (line) {
    request.input("line", sql.Int, Number(line));
    lineFilter = "AND dmc.MaChuyen = @line";
  }

  const result = await request.query(`
    SELECT
      kht.KHTId                                                AS kht_id,
      CAST(dmc.MaChuyen AS varchar(20))                        AS line,
      kh.TenNgan                                               AS customer,
      dh.MaHang                                                AS product,
      po.DonDatHang                                            AS buy_month,
      po.PONo                                                  AS po_no,
      ct.MaChungLoai                                           AS category,
      kht.SoLuong                                              AS quantity,
      kht.NangLucSXChuyen                                      AS capacity,
      CONVERT(varchar(10), kht.NgayVaoChuyenKeHoachBatDau, 23) AS line_in_date,
      CONVERT(varchar(19), kht.NgayVaoChuyenKeHoachBatDau, 120) AS line_in_at,
      CONVERT(varchar(10), kht.NgayMayKeHoachBatDau, 23)       AS sewing_date
    FROM eGMF.dbo.OMM_KeHoachThang kht WITH (NOLOCK)
    JOIN eGMF.dbo.OMM_PO_ChiTiet ct  WITH (NOLOCK) ON ct.POCTId = kht.CTPOId
    JOIN eGMF.dbo.OMM_PO po          WITH (NOLOCK) ON po.POId = ct.POId
    JOIN eGMF.dbo.OMM_DonHang dh     WITH (NOLOCK) ON dh.DHId = po.DHId
    JOIN eGMF.dbo.Lib_KhachHang kh   WITH (NOLOCK) ON kh.KHId = dh.KHId
    JOIN HiPro.dbo.DM_Chuyen dmc     WITH (NOLOCK) ON dmc.IdChuyenOMM = kht.ChuyenId
    WHERE kht.isGoc = 0
      AND kht.TinhTrang = 'MoiTao'
      ${lineFilter}
    ORDER BY dmc.MaChuyen, kht.NgayVaoChuyenKeHoachBatDau, kht.KHTId
  `);

  return result.recordset;
};

/**
 * Thông tin QCO đã lưu cho các dòng KHT: người phụ trách + cờ mã lặp lại.
 *
 * @param {Array<string|number>} khtIds
 * @returns {Promise<Array<{kht_id, id_nhan_vien, is_repeat, updated_at}>>}
 */
const findAssignments = async (khtIds) => {
  if (!khtIds.length) return [];
  const [rows] = await db.app.query(
    `
    SELECT kht_id, run_kht_id, id_nhan_vien, is_repeat, updated_at
    FROM tb_plan
    WHERE kht_id IN (?) AND deleted_at IS NULL
    `,
    [khtIds.map(Number)]
  );
  return rows;
};

/**
 * Ghi MỘT cột (id_nhan_vien hoặc is_repeat) cho nhiều dòng KHT trong một câu
 * lệnh; dòng chưa có thì tạo, cột còn lại giữ nguyên.
 *
 * @param {Array<{kht_id, line, product, line_in_date}>} rows
 * @param {"id_nhan_vien"|"is_repeat"} column
 * @param {number|null} value
 * @param {number} operatorUserId
 */
const upsertColumn = async (rows, column, value, operatorUserId = 0) => {
  if (!["id_nhan_vien", "is_repeat"].includes(column)) {
    throw new Error(`Cột không hợp lệ: ${column}`);
  }
  if (!rows.length) return;

  const values = rows.map((r) => [
    r.kht_id,
    r.run_kht_id ?? null,
    r.line,
    r.product,
    r.line_in_date,
    value,
    operatorUserId,
    operatorUserId,
  ]);

  await db.app.query(
    `
    INSERT INTO tb_plan
      (kht_id, run_kht_id, line, product, line_in_date, ${column}, created_by, updated_by)
    VALUES ?
    AS new
    ON DUPLICATE KEY UPDATE
      run_kht_id   = COALESCE(new.run_kht_id, tb_plan.run_kht_id),
      line         = new.line,
      product      = new.product,
      line_in_date = COALESCE(new.line_in_date, tb_plan.line_in_date),
      ${column}    = new.${column},
      updated_by   = new.updated_by,
      -- dòng từng bị xoá mềm -> khôi phục (khoá UNIQUE kht_id giữ 1 dòng/KHT)
      deleted_at   = NULL,
      deleted_by   = NULL
    `,
    [values]
  );
};

/**
 * XOÁ MỀM các dòng không còn mang thông tin gì (chưa phân công, không lặp
 * lại): ghi deleted_at / deleted_by, không DELETE.
 */
const pruneEmpty = async (khtIds, operatorUserId = 0) => {
  if (!khtIds.length) return;
  await db.app.query(
    `
    UPDATE tb_plan
    SET deleted_at = NOW(), deleted_by = ?, updated_by = ?
    WHERE kht_id IN (?)
      AND id_nhan_vien IS NULL
      AND is_repeat = 0
      AND deleted_at IS NULL
    `,
    [operatorUserId, operatorUserId, khtIds.map(Number)]
  );
};

/**
 * KHTId đang có hiệu lực trong tb_plan, vào chuyền từ ngày `since` trở đi
 * (dòng không có ngày cũng lấy). Dùng cho bước dọn KHT đã bị HiGMF xoá.
 *
 * @param {string} since YYYY-MM-DD
 * @returns {Promise<string[]>}
 */
const findActiveKhtIds = async (since) => {
  const [rows] = await db.app.query(
    `
    SELECT kht_id
    FROM tb_plan
    WHERE deleted_at IS NULL
      AND (line_in_date IS NULL OR line_in_date >= ?)
    `,
    [since]
  );
  return rows.map((r) => String(r.kht_id));
};

/**
 * Trong các KHTId cho trước, những cái CÒN TỒN TẠI bên HiGMF (bất kể tình
 * trạng). Chia lô 1000 để không vượt giới hạn câu lệnh MSSQL; id đã được
 * kiểm tra là số nguyên nên ghép thẳng vào câu lệnh an toàn.
 *
 * @param {string[]} khtIds
 * @returns {Promise<Set<string>>}
 */
const findExistingKhtIds = async (khtIds) => {
  const existing = new Set();
  const ids = khtIds.filter((id) => /^\d+$/.test(String(id)));
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000).join(",");
    const result = await db.legacy.request().query(`
      SELECT CAST(KHTId AS varchar(20)) AS kht_id
      FROM eGMF.dbo.OMM_KeHoachThang WITH (NOLOCK)
      WHERE KHTId IN (${chunk})
    `);
    result.recordset.forEach((r) => existing.add(String(r.kht_id)));
  }
  return existing;
};

/**
 * XOÁ MỀM theo danh sách KHTId (bất kể đang phân công hay lặp lại).
 *
 * @param {string[]} khtIds
 * @param {number} operatorUserId 0 = hệ thống tự dọn
 */
const softDeleteByKht = async (khtIds, operatorUserId = 0) => {
  if (!khtIds.length) return 0;
  const [res] = await db.app.query(
    `
    UPDATE tb_plan
    SET deleted_at = NOW(), deleted_by = ?, updated_by = ?
    WHERE kht_id IN (?) AND deleted_at IS NULL
    `,
    [operatorUserId, operatorUserId, khtIds.map(Number)]
  );
  return res.affectedRows;
};

/**
 * Cập nhật nhóm (run_kht_id) cho các dòng đã lưu khi lượt bên HiGMF đổi
 * (dời ngày, thêm/xoá PO làm dòng đầu lượt đổi). Giữ nguyên updated_at /
 * updated_by: đây không phải thao tác phân công.
 *
 * @param {Map<string, string[]>} groups run_kht_id -> các kht_id thuộc lượt
 */
const setRunKht = async (groups) => {
  for (const [runKhtId, khtIds] of groups) {
    if (!khtIds.length) continue;
    await db.app.query(
      `
      UPDATE tb_plan
      SET run_kht_id = ?, updated_at = updated_at
      WHERE kht_id IN (?) AND deleted_at IS NULL
      `,
      [Number(runKhtId), khtIds.map(Number)]
    );
  }
};

module.exports = {
  setRunKht,
  findLegacyPlanRows,
  findAssignments,
  upsertColumn,
  pruneEmpty,
  findActiveKhtIds,
  findExistingKhtIds,
  softDeleteByKht,
};
