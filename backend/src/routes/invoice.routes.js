import { Router } from "express";
import {
  createInvoice,
  getInvoice,
  listInvoices,
  payInvoice,
} from "../controllers/invoice.controller.js";
import {
  attachTenantContext,
  verifyJWT,
} from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT, attachTenantContext);

router.route("/").get(listInvoices).post(createInvoice);
router.route("/:invoiceId").get(getInvoice);
router.route("/:invoiceId/pay").post(payInvoice);

export default router;
