import { PipelineStage, Types } from "mongoose";
import { getTenantContext } from "../connection/tenantConnectionManager";
import { AccountNotFoundError } from "./paymentService";

/** `from` is included, `to` is NOT included. */
export interface DateRange {
  from: Date;
  to: Date;
}

export interface ResourceUsage {
  resource: string;
  totalQuantity: number;
  totalCostMinor: number;
  recordCount: number;
}

export interface UsageTotals {
  totalQuantity: number;
  totalCostMinor: number;
  recordCount: number;
}

function checkRange(range: DateRange): void {
  const fromOk = range.from instanceof Date && !Number.isNaN(range.from.getTime());
  const toOk = range.to instanceof Date && !Number.isNaN(range.to.getTime());
  if (!fromOk || !toOk) {
    throw new Error("from and to must be valid dates");
  }
  if (range.from.getTime() >= range.to.getTime()) {
    throw new Error("from must be earlier than to");
  }
}

function parseAccountId(accountId: string): Types.ObjectId {
  if (!Types.ObjectId.isValid(accountId)) {
    throw new AccountNotFoundError(accountId);
  }
  return new Types.ObjectId(accountId);
}

/** Total quantity and cost per resource, most expensive first. */
export async function usageCostByResource(
  tenantId: string,
  range: DateRange,
  accountId?: string
): Promise<ResourceUsage[]> {
  checkRange(range);
  const accountFilter =
    accountId !== undefined ? { accountId: parseAccountId(accountId) } : {};
  const { models } = await getTenantContext(tenantId);

  const pipeline: PipelineStage[] = [
    // 1) keep only the records in the date range (and the account, if given)
    {
      $match: {
        recordedAt: { $gte: range.from, $lt: range.to },
        ...accountFilter,
      },
    },
    // 2) one bucket per resource, adding up quantity, cost and number of records
    {
      $group: {
        _id: "$resource",
        totalQuantity: { $sum: "$quantity" },
        totalCostMinor: { $sum: "$totalCostMinor" },
        recordCount: { $sum: 1 },
      },
    },
    // 3) most expensive first (resource name breaks ties, so the order is always the same)
    { $sort: { totalCostMinor: -1, _id: 1 } },
    // 4) tidy: rename _id to resource
    {
      $project: {
        _id: 0,
        resource: "$_id",
        totalQuantity: 1,
        totalCostMinor: 1,
        recordCount: 1,
      },
    },
  ];

  return models.UsageRecord.aggregate<ResourceUsage>(pipeline).exec();
}

/** One grand total for the whole range (all resources together). */
export async function usageGrandTotal(
  tenantId: string,
  range: DateRange,
  accountId?: string
): Promise<UsageTotals> {
  checkRange(range);
  const accountFilter =
    accountId !== undefined ? { accountId: parseAccountId(accountId) } : {};
  const { models } = await getTenantContext(tenantId);

  const rows = await models.UsageRecord.aggregate<UsageTotals>([
    {
      $match: {
        recordedAt: { $gte: range.from, $lt: range.to },
        ...accountFilter,
      },
    },
    {
      $group: {
        _id: null, // null means: everything goes into ONE bucket
        totalQuantity: { $sum: "$quantity" },
        totalCostMinor: { $sum: "$totalCostMinor" },
        recordCount: { $sum: 1 },
      },
    },
    {
      $project: {
        _id: 0,
        totalQuantity: 1,
        totalCostMinor: 1,
        recordCount: 1,
      },
    },
  ]).exec();

  // no matching records means no bucket, so return zeros
  return rows[0] ?? { totalQuantity: 0, totalCostMinor: 0, recordCount: 0 };
}