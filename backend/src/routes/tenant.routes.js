import { Router } from "express";
import {
  getCurrentTenant,
  listTenants,
  provisionTenant,
  updateCurrentTenant,
  updateTenantStatus,
} from "../controllers/tenant.controller.js";
import { requireAdmin, verifyJWT } from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT);

router.route("/").get(listTenants).post(requireAdmin, provisionTenant);
router.route("/current").get(getCurrentTenant).patch(updateCurrentTenant);
router.route("/:tenantId/status").patch(requireAdmin, updateTenantStatus);

export default router;
