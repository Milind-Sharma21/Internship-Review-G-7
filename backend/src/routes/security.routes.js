import { Router } from "express";
import {
  createApiKey,
  getSecurityActivity,
  getSecurityStatus,
  listApiKeys,
  revokeApiKey,
  updateSecuritySettings,
} from "../controllers/security.controller.js";
import { verifyJWT } from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT);

router.route("/status").get(getSecurityStatus);
router.route("/activity").get(getSecurityActivity);
router.route("/settings").patch(updateSecuritySettings);
router.route("/api-keys").get(listApiKeys).post(createApiKey);
router.route("/api-keys/:keyId/revoke").patch(revokeApiKey);

export default router;
