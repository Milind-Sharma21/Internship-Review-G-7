import mongoose from "mongoose";
import { DEFAULT_CURRENCY } from "../constants.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/**
 * GET /api/v1/accounts
 */
export const listAccounts = asyncHandler(async (req, res) => {
  const { BillingAccount } = req.tenantContext.models;
  const accounts = await BillingAccount.find().sort({ createdAt: -1 }).lean();
  return res
    .status(200)
    .json(new ApiResponse(200, { accounts }, "Billing accounts fetched"));
});

/**
 * POST /api/v1/accounts
 */
export const createAccount = asyncHandler(async (req, res) => {
  const { name, currency = DEFAULT_CURRENCY, balanceMinor = 0 } = req.body;
  if (!name || typeof name !== "string" || !name.trim()) {
    throw new ApiError(400, "Account name is required");
  }
  if (!Number.isInteger(balanceMinor) || balanceMinor < 0) {
    throw new ApiError(400, "balanceMinor must be a non-negative whole number");
  }

  const { BillingAccount } = req.tenantContext.models;
  const account = await BillingAccount.create({
    name: name.trim(),
    currency: String(currency).trim().toUpperCase(),
    balanceMinor,
  });

  return res
    .status(201)
    .json(new ApiResponse(201, { account }, "Billing account created"));
});

/**
 * GET /api/v1/accounts/:accountId
 */
export const getAccount = asyncHandler(async (req, res) => {
  const { accountId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(accountId)) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  const { BillingAccount } = req.tenantContext.models;
  const account = await BillingAccount.findById(accountId).lean();
  if (!account) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { account }, "Billing account fetched"));
});

/**
 * PATCH /api/v1/accounts/:accountId/close
 */
export const closeAccount = asyncHandler(async (req, res) => {
  const { accountId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(accountId)) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  const { BillingAccount } = req.tenantContext.models;
  const account = await BillingAccount.findByIdAndUpdate(
    accountId,
    { status: "closed" },
    { new: true }
  );
  if (!account) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { account }, "Billing account closed"));
});
