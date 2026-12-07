import { Router } from "express";
import {
  closeAccount,
  createAccount,
  getAccount,
  listAccounts,
} from "../controllers/account.controller.js";
import {
  attachTenantContext,
  verifyJWT,
} from "../middlewares/auth.middleware.js";

const router = Router();

router.use(verifyJWT, attachTenantContext);

router.route("/").get(listAccounts).post(createAccount);
router.route("/:accountId").get(getAccount);
router.route("/:accountId/close").patch(closeAccount);

export default router;
