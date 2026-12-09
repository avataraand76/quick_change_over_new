// backend/src/modules/dashboard/dashboard.routes.js
//
// Ai có quyền vào hệ thống cũng xem được dashboard.

const { Router } = require("express");
const {
  authenticateToken,
  requirePermission,
  PERMISSIONS,
} = require("../auth");
const controller = require("./dashboard.controller");

const router = Router();

router.use(authenticateToken);
router.get(
  "/changeovers",
  requirePermission(PERMISSIONS.ADMIN, PERMISSIONS.EDIT, PERMISSIONS.VIEW),
  controller.getChangeovers
);

module.exports = router;
