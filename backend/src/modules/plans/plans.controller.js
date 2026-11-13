// backend/src/modules/plans/plans.controller.js
//
// CONTROLLER CHO KẾ HOẠCH CHUYỂN ĐỔI & PHÂN CÔNG NGƯỜI PHỤ TRÁCH.

const asyncHandler = require("../../utils/asyncHandler");
const { ok } = require("../../utils/response");
const service = require("./plans.service");

/** GET /api/plans?line=15 - mọi kế hoạch MoiTao */
const listPlans = asyncHandler(async (req, res) => {
  const { line } = req.query;
  const data = await service.listPlans({ line });
  res.json(ok(data, "Lấy danh sách kế hoạch thành công"));
});

/** GET /api/plans/owners - người có thể được phân công */
const listOwners = asyncHandler(async (req, res) => {
  const data = await service.listOwners();
  res.json(ok(data, "Lấy danh sách người phụ trách thành công"));
});

/**
 * PUT /api/plans/owner
 * Body: { items: [{ line, product, line_in_date, kht_ids }], id_nhan_vien }
 * id_nhan_vien = null để gỡ phân công.
 */
const assignOwner = asyncHandler(async (req, res) => {
  const { items, id_nhan_vien } = req.body || {};
  const data = await service.assignOwner(
    items,
    id_nhan_vien,
    req.user?.id || 0
  );
  res.json(
    ok(
      data,
      data.id_nhan_vien
        ? `Đã phân công ${data.count} lượt chuyển đổi`
        : `Đã gỡ phân công ${data.count} lượt chuyển đổi`
    )
  );
});

/**
 * PUT /api/plans/repeat
 * Body: { items: [{ line, product, line_in_date, kht_ids }], is_repeat: true|false }
 */
const setRepeat = asyncHandler(async (req, res) => {
  const { items, is_repeat } = req.body || {};
  const data = await service.setRepeat(items, is_repeat, req.user?.id || 0);
  res.json(
    ok(
      data,
      data.is_repeat
        ? `Đã đánh dấu ${data.count} mã hàng lặp lại`
        : `Đã bỏ đánh dấu lặp lại ${data.count} mã hàng`
    )
  );
});

module.exports = { listPlans, listOwners, assignOwner, setRepeat };
