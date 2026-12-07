import { Router } from "express";
import {
  createCharge,
  createCredit,
  createRefund,
} from "../controllers/payment.controller.js";
import {
  attachTenantContext,
  verifyJWT,
} from "../middlewares/auth.middleware.js";
import { rateLimitMiddleware } from "../middlewares/rateLimit.middleware.js";
import { verifyRsaSignature } from "../middlewares/signature.middleware.js";

const router = Router();

router.use(verifyJWT, attachTenantContext, rateLimitMiddleware, verifyRsaSignature);

router.route("/charge").post(createCharge);
router.route("/credit").post(createCredit);
router.route("/refund").post(createRefund);

export default router;
