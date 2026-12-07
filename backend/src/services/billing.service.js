import mongoose from "mongoose";
import {
  getTenantContext,
  processCharge,
  withLock,
} from "../db/databaseClient.js";
import { ApiError } from "../utils/ApiError.js";

function isDuplicateKeyError(err) {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === 11000
  );
}

export async function chargeAccount({
  tenantId,
  eventId,
  accountId,
  amountMinor,
  description,
}) {
  return processCharge({
    tenantId,
    eventId,
    accountId,
    amountMinor,
    description,
  });
}

/**
 * Atomically credits or refunds a BillingAccount using SnehaSaha-1906's
 * Redis distributed lock (`withLock`) and per-tenant MongoDB ACID session.
 */
export async function creditOrRefundAccount({
  tenantId,
  eventId,
  accountId,
  amountMinor,
  type,
  description,
}) {
  if (type !== "credit" && type !== "refund") {
    throw new ApiError(400, 'type must be "credit" or "refund"');
  }
  if (!Number.isInteger(amountMinor) || amountMinor < 1) {
    throw new ApiError(400, "amountMinor must be a positive whole number");
  }
  if (!mongoose.Types.ObjectId.isValid(accountId)) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  const { connection, models } = await getTenantContext(tenantId);
  const accountObjectId = new mongoose.Types.ObjectId(accountId);

  return withLock(`${tenantId}:${eventId}`, async () => {
    const existing = await models.LedgerEntry.findOne({ eventId });
    if (existing) {
      return { entryId: existing._id.toString(), duplicate: true };
    }

    const session = await connection.startSession();
    try {
      let entryId = "";
      await session.withTransaction(async () => {
        const account = await models.BillingAccount.findById(accountObjectId).session(
          session
        );
        if (!account) {
          throw new ApiError(404, `Billing account "${accountId}" not found`);
        }
        if (account.status !== "active") {
          throw new ApiError(409, "Billing account is closed");
        }

        const [entry] = await models.LedgerEntry.create(
          [
            {
              eventId,
              accountId: accountObjectId,
              type,
              amountMinor,
              currency: account.currency,
              description,
              status: "completed",
            },
          ],
          { session }
        );
        entryId = entry._id.toString();

        await models.BillingAccount.updateOne(
          { _id: accountObjectId, status: "active" },
          { $inc: { balanceMinor: amountMinor } },
          { session }
        );
      });

      return { entryId, duplicate: false };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const winner = await models.LedgerEntry.findOne({ eventId });
        if (winner) {
          return { entryId: winner._id.toString(), duplicate: true };
        }
      }
      throw err;
    } finally {
      await session.endSession();
    }
  });
}
