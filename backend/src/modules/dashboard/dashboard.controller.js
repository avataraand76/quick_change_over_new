// backend/src/modules/dashboard/dashboard.controller.js

const asyncHandler = require("../../utils/asyncHandler");
const { ok } = require("../../utils/response");
const service = require("./dashboard.service");

/** GET /api/dashboard/changeovers?from=YYYY-MM-DD&to=YYYY-MM-DD */
const getChangeovers = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const data = await service.getChangeoverPerformance({ from, to });
  res.json(ok(data, "Lấy hiệu suất sau chuyển đổi thành công"));
});

module.exports = { getChangeovers };
