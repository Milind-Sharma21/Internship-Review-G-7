import {
  chargeAccount,
  creditOrRefundAccount,
} from "../services/billing.service.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

function resolveEventId(req) {
  const eventId = req.body?.eventId || req.headers["idempotency-key"];
  if (!eventId || typeof eventId !== "string" || !eventId.trim()) {
    throw new ApiError(400, "eventId or Idempotency-Key header is required");
  }
  return eventId.trim();
}

/**
 * POST /api/v1/payments/charge
 * Calls SnehaSaha-1906 `processCharge` with tenantId strictly from verified JWT.
 */
export const createCharge = asyncHandler(async (req, res) => {
  const eventId = resolveEventId(req);
  const { accountId, amountMinor, description } = req.body;
  if (!accountId) {
    throw new ApiError(400, "accountId is required");
  }

  const result = await chargeAccount({
    tenantId: req.tenantId,
    eventId,
    accountId,
    amountMinor,
    description,
  });

  return res
    .status(result.duplicate ? 200 : 201)
    .json(
      new ApiResponse(
        result.duplicate ? 200 : 201,
        result,
        result.duplicate ? "Duplicate charge returned safely" : "Charge processed"
      )
    );
});

/**
 * POST /api/v1/payments/credit
 */
export const createCredit = asyncHandler(async (req, res) => {
  const eventId = resolveEventId(req);
  const { accountId, amountMinor, description } = req.body;
  if (!accountId) {
    throw new ApiError(400, "accountId is required");
  }

  const result = await creditOrRefundAccount({
    tenantId: req.tenantId,
    eventId,
    accountId,
    amountMinor,
    type: "credit",
    description,
  });

  return res
    .status(result.duplicate ? 200 : 201)
    .json(
      new ApiResponse(
        result.duplicate ? 200 : 201,
        result,
        result.duplicate ? "Duplicate credit returned safely" : "Credit applied"
      )
    );
});

/**
 * POST /api/v1/payments/refund
 */
export const createRefund = asyncHandler(async (req, res) => {
  const eventId = resolveEventId(req);
  const { accountId, amountMinor, description } = req.body;
  if (!accountId) {
    throw new ApiError(400, "accountId is required");
  }

  const result = await creditOrRefundAccount({
    tenantId: req.tenantId,
    eventId,
    accountId,
    amountMinor,
    type: "refund",
    description,
  });

  return res
    .status(result.duplicate ? 200 : 201)
    .json(
      new ApiResponse(
        result.duplicate ? 200 : 201,
        result,
        result.duplicate ? "Duplicate refund returned safely" : "Refund processed"
      )
    );
});
