import { Router } from "express";
import { getAnalyticsOverview } from "../controllers/analytics.controller.js";
import {
  attachTenantContext,
  verifyJWT,
} from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT, attachTenantContext);

router.route("/overview").get(getAnalyticsOverview);

export default router;
