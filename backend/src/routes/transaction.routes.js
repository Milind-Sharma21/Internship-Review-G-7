import { Router } from "express";
import {
  exportTransactionsCsv,
  listTransactions,
} from "../controllers/transaction.controller.js";
import {
  attachTenantContext,
  verifyJWT,
} from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT, attachTenantContext);

router.route("/").get(listTransactions);
router.route("/export").get(exportTransactionsCsv);

export default router;
