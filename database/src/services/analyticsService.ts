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

export type TimeUnit = "day" | "week" | "month";

/** One box on a chart. `period` is the start of the day, week (Monday) or month, in UTC. */
export interface TimePoint {
  period: Date;
  totalQuantity: number;
  totalCostMinor: number;
  recordCount: number;
}

export interface TimeSeriesOptions {
  accountId?: string;
  resource?: string;
  /** Add the empty days, weeks or months with zeros. Default: true. */
  fillGaps?: boolean;
}

export interface LedgerTypeTotal {
  count: number;
  totalMinor: number;
}

export interface LedgerSummary {
  charge: LedgerTypeTotal;
  refund: LedgerTypeTotal;
  credit: LedgerTypeTotal;
  /** credits + refunds - charges, using completed entries only */
  netEffectMinor: number;
}

const DAY_MS = 86_400_000;
const MAX_BUCKETS = 1000;
const UNITS: readonly string[] = ["day", "week", "month"];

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

function accountMatch(accountId?: string): { accountId?: Types.ObjectId } {
  return accountId !== undefined ? { accountId: parseAccountId(accountId) } : {};
}

// ---------- Pipeline builders (exported so the benchmark can explain() them) ----------

export function buildUsageByResourcePipeline(
  range: DateRange,
  accountId?: string
): PipelineStage[] {
  checkRange(range);
  return [
    {
      $match: {
        recordedAt: { $gte: range.from, $lt: range.to },
        ...accountMatch(accountId),
      },
    },
    {
      $group: {
        _id: "$resource",
        totalQuantity: { $sum: "$quantity" },
        totalCostMinor: { $sum: "$totalCostMinor" },
        recordCount: { $sum: 1 },
      },
    },
    { $sort: { totalCostMinor: -1, _id: 1 } },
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
}

export function buildUsageOverTimePipeline(
  range: DateRange,
  unit: TimeUnit,
  options: { accountId?: string; resource?: string } = {}
): PipelineStage[] {
  checkRange(range);
  if (!UNITS.includes(unit)) {
    throw new Error(`unit must be one of: ${UNITS.join(", ")}`);
  }
  const { accountId, resource } = options;
  if (resource !== undefined && resource.trim() === "") {
    throw new Error("resource must not be empty");
  }
  const resourceFilter =
    resource !== undefined ? { resource: resource.trim().toLowerCase() } : {};

  const truncate: {
    date: string;
    unit: TimeUnit;
    timezone: string;
    startOfWeek?: string;
  } = { date: "$recordedAt", unit, timezone: "UTC" };
  if (unit === "week") truncate.startOfWeek = "monday";

  return [
    {
      $match: {
        recordedAt: { $gte: range.from, $lt: range.to },
        ...accountMatch(accountId),
        ...resourceFilter,
      },
    },
    {
      $group: {
        _id: { $dateTrunc: truncate },
        totalQuantity: { $sum: "$quantity" },
        totalCostMinor: { $sum: "$totalCostMinor" },
        recordCount: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
    {
      $project: {
        _id: 0,
        period: "$_id",
        totalQuantity: 1,
        totalCostMinor: 1,
        recordCount: 1,
      },
    },
  ];
}

export function buildLedgerSummaryPipeline(
  range: DateRange,
  accountId?: string
): PipelineStage[] {
  checkRange(range);
  return [
    {
      $match: {
        createdAt: { $gte: range.from, $lt: range.to },
        status: "completed", // failed, rolled back and pending entries moved no money
        ...accountMatch(accountId),
      },
    },
    {
      $group: {
        _id: "$type",
        count: { $sum: 1 },
        totalMinor: { $sum: "$amountMinor" },
      },
    },
  ];
}

// ---------- Usage per resource ----------

/** Total quantity and cost per resource, most expensive first. */
export async function usageCostByResource(
  tenantId: string,
  range: DateRange,
  accountId?: string
): Promise<ResourceUsage[]> {
  const pipeline = buildUsageByResourcePipeline(range, accountId);
  const { models } = await getTenantContext(tenantId);
  return models.UsageRecord.aggregate<ResourceUsage>(pipeline).exec();
}

/** One grand total for the whole range (all resources together). */
export async function usageGrandTotal(
  tenantId: string,
  range: DateRange,
  accountId?: string
): Promise<UsageTotals> {
  checkRange(range);
  const match = accountMatch(accountId);
  const { models } = await getTenantContext(tenantId);

  const rows = await models.UsageRecord.aggregate<UsageTotals>([
    {
      $match: {
        recordedAt: { $gte: range.from, $lt: range.to },
        ...match,
      },
    },
    {
      $group: {
        _id: null,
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

  return rows[0] ?? { totalQuantity: 0, totalCostMinor: 0, recordCount: 0 };
}

// ---------- Usage over time ----------

function periodStart(ms: number, unit: TimeUnit): number {
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (unit === "month") return Date.UTC(year, month, 1);
  const midnight = Date.UTC(year, month, date.getUTCDate());
  if (unit === "day") return midnight;
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return midnight - daysSinceMonday * DAY_MS;
}

function nextPeriodStart(ms: number, unit: TimeUnit): number {
  if (unit === "day") return ms + DAY_MS;
  if (unit === "week") return ms + 7 * DAY_MS;
  const date = new Date(ms);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
}

/** Every box start between the beginning and the end of the range. */
function listPeriods(range: DateRange, unit: TimeUnit): number[] {
  const starts: number[] = [];
  let current = periodStart(range.from.getTime(), unit);
  while (current < range.to.getTime()) {
    starts.push(current);
    if (starts.length > MAX_BUCKETS) {
      throw new Error(
        `This range has more than ${MAX_BUCKETS} ${unit}s. Use a larger unit or a shorter range.`
      );
    }
    current = nextPeriodStart(current, unit);
  }
  return starts;
}

/** Usage cost per day, week (starting Monday) or month, oldest first. All dates are UTC. */
export async function usageCostOverTime(
  tenantId: string,
  range: DateRange,
  unit: TimeUnit,
  options: TimeSeriesOptions = {}
): Promise<TimePoint[]> {
  checkRange(range);
  if (!UNITS.includes(unit)) {
    throw new Error(`unit must be one of: ${UNITS.join(", ")}`);
  }
  const periods = listPeriods(range, unit);
  const pipeline = buildUsageOverTimePipeline(range, unit, options);
  const fillGaps = options.fillGaps ?? true;

  const { models } = await getTenantContext(tenantId);
  const rows = await models.UsageRecord.aggregate<TimePoint>(pipeline).exec();
  if (!fillGaps) return rows;

  // add the empty boxes back, with zeros
  const byPeriod = new Map<number, TimePoint>();
  for (const row of rows) byPeriod.set(row.period.getTime(), row);
  return periods.map(
    (start) =>
      byPeriod.get(start) ?? {
        period: new Date(start),
        totalQuantity: 0,
        totalCostMinor: 0,
        recordCount: 0,
      }
  );
}

// ---------- Ledger summary ----------

/** Completed ledger entries in the range, grouped into charges, refunds and credits. */
export async function ledgerSummary(
  tenantId: string,
  range: DateRange,
  accountId?: string
): Promise<LedgerSummary> {
  const pipeline = buildLedgerSummaryPipeline(range, accountId);
  const { models } = await getTenantContext(tenantId);

  const rows = await models.LedgerEntry.aggregate<{
    _id: string;
    count: number;
    totalMinor: number;
  }>(pipeline).exec();

  const summary = {
    charge: { count: 0, totalMinor: 0 },
    refund: { count: 0, totalMinor: 0 },
    credit: { count: 0, totalMinor: 0 },
  };
  for (const row of rows) {
    if (row._id === "charge" || row._id === "refund" || row._id === "credit") {
      summary[row._id] = { count: row.count, totalMinor: row.totalMinor };
    }
  }

  return {
    ...summary,
    netEffectMinor:
      summary.credit.totalMinor + summary.refund.totalMinor - summary.charge.totalMinor,
  };
}