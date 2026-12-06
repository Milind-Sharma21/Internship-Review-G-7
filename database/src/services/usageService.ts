import { Types } from "mongoose";
import { getTenantContext } from "../connection/tenantConnectionManager";
import { AccountNotFoundError } from "./paymentService";

export interface RecordUsageInput {
  tenantId: string;
  accountId: string;
  resource: string;
  quantity: number;
  unitCostMinor: number;
  recordedAt?: Date;
}

export async function recordUsage(input: RecordUsageInput) {
  if (input.resource.trim() === "") {
    throw new Error("resource must not be empty");
  }
  if (!Number.isFinite(input.quantity) || input.quantity < 0) {
    throw new Error("quantity must be zero or more");
  }
  if (!Number.isInteger(input.unitCostMinor) || input.unitCostMinor < 0) {
    throw new Error("unitCostMinor must be a whole number of paise");
  }
  if (!Types.ObjectId.isValid(input.accountId)) {
    throw new AccountNotFoundError(input.accountId);
  }

  const { models } = await getTenantContext(input.tenantId);
  const accountObjectId = new Types.ObjectId(input.accountId);

  const account = await models.BillingAccount.exists({ _id: accountObjectId });
  if (!account) throw new AccountNotFoundError(input.accountId);

  // The cost is rounded to whole paise, because money is never fractional.
  const totalCostMinor = Math.round(input.quantity * input.unitCostMinor);

  const doc = await models.UsageRecord.create({
    accountId: accountObjectId,
    resource: input.resource,
    quantity: input.quantity,
    unitCostMinor: input.unitCostMinor,
    totalCostMinor,
    recordedAt: input.recordedAt ?? new Date(),
  });

  return { id: doc._id.toString(), totalCostMinor };
}