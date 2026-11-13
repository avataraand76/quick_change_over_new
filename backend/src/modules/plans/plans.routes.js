// backend/src/modules/plans/plans.routes.js
//
// Xem danh sách: ai có quyền vào hệ thống cũng xem được.
// Phân công, đánh dấu mã lặp lại: chỉ admin.

const { Router } = require("express");
const {
  authenticateToken,
  requirePermission,
  PERMISSIONS,
} = require("../auth");
const controller = require("./plans.controller");

const router = Router();

const anyAccess = requirePermission(
  PERMISSIONS.ADMIN,
  PERMISSIONS.EDIT,
  PERMISSIONS.VIEW
);
const adminOnly = requirePermission(PERMISSIONS.ADMIN);

router.use(authenticateToken);

router.get("/", anyAccess, controller.listPlans);
router.get("/owners", adminOnly, controller.listOwners);
router.put("/owner", adminOnly, controller.assignOwner);
router.put("/repeat", adminOnly, controller.setRepeat);

module.exports = router;
