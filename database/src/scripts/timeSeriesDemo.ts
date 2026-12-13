import { Types } from "mongoose";
import { createTenant } from "../services/tenantService";
import { Tenant } from "../models/tenant.model";
import {
  getTenantContext,
  closeAllTenantConnections,
} from "../connection/tenantConnectionManager";
import { disconnectMaster } from "../connection/masterConnection";
import {
  usageCostOverTime,
  ledgerSummary,
  TimePoint,
  TimeUnit,
} from "../services/analyticsService";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const BASE = Date.UTC(2026, 0, 1); // Thursday 1 Jan 2026, 00:00 UTC
const DAYS = 90; // 1 Jan to 31 Mar

interface Row {
  accountId: Types.ObjectId;
  resource: string;
  quantity: number;
  unitCostMinor: number;
  totalCostMinor: number;
  recordedAt: Date;
}

interface Bucket {
  quantity: number;
  cost: number;
  count: number;
}

interface Filter {
  accountId?: Types.ObjectId;
  resource?: string;
}

let failures = 0;
let checks = 0;

function check(name: string, ok: boolean): void {
  checks++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures++;
}

async function rejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

function makeRow(
  accountId: Types.ObjectId,
  resource: string,
  quantity: number,
  unitCostMinor: number,
  at: number
): Row {
  return {
    accountId,
    resource,
    quantity,
    unitCostMinor,
    totalCostMinor: quantity * unitCostMinor,
    recordedAt: new Date(at),
  };
}

// Two records every day for 90 days: api-calls at 10:00 and emails at 22:00 UTC.
function buildDense(accountId: Types.ObjectId, multiplier: number): Row[] {
  const rows: Row[] = [];
  for (let day = 0; day < DAYS; day++) {
    const dayStart = BASE + day * DAY_MS;
    rows.push(
      makeRow(accountId, "api-calls", (((day * 3) % 20) + 1) * multiplier, 2, dayStart + 10 * HOUR_MS)
    );
    rows.push(
      makeRow(accountId, "emails", (((day * 7) % 15) + 1) * multiplier, 10, dayStart + 22 * HOUR_MS)
    );
  }
  return rows;
}

// Only two records, on 1 Jan and 10 Feb, to test the gap filling.
function buildSparse(accountId: Types.ObjectId): Row[] {
  return [
    makeRow(accountId, "storage-gb", 5, 150, BASE + 11 * HOUR_MS),
    makeRow(accountId, "storage-gb", 5, 150, BASE + 40 * DAY_MS + 11 * HOUR_MS),
  ];
}

// The independent check: which day, week (Monday) or month does a moment belong to?
function keyFor(ms: number, unit: TimeUnit): string {
  const date = new Date(ms);
  if (unit === "month") return date.toISOString().slice(0, 7);
  if (unit === "day") return date.toISOString().slice(0, 10);
  const back = (date.getUTCDay() + 6) % 7;
  const midnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  return new Date(midnight - back * DAY_MS).toISOString().slice(0, 10);
}

function expected(
  rows: Row[],
  from: number,
  to: number,
  unit: TimeUnit,
  filter: Filter = {}
): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    const at = row.recordedAt.getTime();
    if (at < from || at >= to) continue;
    if (filter.accountId && !row.accountId.equals(filter.accountId)) continue;
    if (filter.resource && row.resource !== filter.resource) continue;
    const key = keyFor(at, unit);
    const bucket = buckets.get(key) ?? { quantity: 0, cost: 0, count: 0 };
    bucket.quantity += row.quantity;
    bucket.cost += row.totalCostMinor;
    bucket.count += 1;
    buckets.set(key, bucket);
  }
  return buckets;
}

function matches(result: TimePoint[], want: Map<string, Bucket>, unit: TimeUnit): boolean {
  const seen = new Set<string>();
  for (const point of result) {
    const key = keyFor(point.period.getTime(), unit);
    seen.add(key);
    const bucket = want.get(key) ?? { quantity: 0, cost: 0, count: 0 };
    if (
      point.totalQuantity !== bucket.quantity ||
      point.totalCostMinor !== bucket.cost ||
      point.recordCount !== bucket.count
    ) {
      return false;
    }
  }
  for (const key of want.keys()) {
    if (!seen.has(key)) return false;
  }
  return true;
}

const sumCost = (list: TimePoint[]): number =>
  list.reduce((sum, point) => sum + point.totalCostMinor, 0);

const sumRows = (rows: Row[]): number =>
  rows.reduce((sum, row) => sum + row.totalCostMinor, 0);

const iso = (point: TimePoint): string => point.period.toISOString().slice(0, 10);

function entry(
  eventId: string,
  accountId: Types.ObjectId,
  type: "charge" | "refund" | "credit",
  amountMinor: number,
  status: "completed" | "failed" | "rolled_back" | "pending",
  at: number
) {
  return { eventId, accountId, type, amountMinor, status, createdAt: new Date(at) };
}

async function main(): Promise<void> {
  await createTenant("seriesa", "Time series demo A");
  await createTenant("seriesb", "Time series demo B");
  const a = await getTenantContext("seriesa");
  const b = await getTenantContext("seriesb");

  // start clean
  for (const ctx of [a, b]) {
    await ctx.models.UsageRecord.deleteMany({});
    await ctx.models.LedgerEntry.deleteMany({});
    await ctx.models.BillingAccount.deleteMany({});
  }

  const a1 = await a.models.BillingAccount.create({ name: "A account 1" });
  const a2 = await a.models.BillingAccount.create({ name: "A account 2" });
  const b1 = await b.models.BillingAccount.create({ name: "B account 1" });

  const rowsA1 = buildDense(a1._id, 1);
  const rowsA2 = buildSparse(a2._id);
  const rowsA = [...rowsA1, ...rowsA2];
  const rowsB = buildDense(b1._id, 10);
  await a.models.UsageRecord.insertMany(rowsA);
  await b.models.UsageRecord.insertMany(rowsB);

  // Ledger entries for tenant A (some of them must NOT be counted)
  await a.models.LedgerEntry.insertMany([
    entry("e01", a1._id, "charge", 1000, "completed", BASE + 4 * DAY_MS + 10 * HOUR_MS),
    entry("e02", a1._id, "charge", 500, "completed", BASE + 5 * DAY_MS + 10 * HOUR_MS),
    entry("e03", a1._id, "refund", 300, "completed", BASE + 6 * DAY_MS + 10 * HOUR_MS),
    entry("e04", a1._id, "credit", 2000, "completed", BASE + 7 * DAY_MS + 10 * HOUR_MS),
    entry("e05", a1._id, "charge", 700, "failed", BASE + 8 * DAY_MS + 10 * HOUR_MS),
    entry("e06", a1._id, "charge", 900, "rolled_back", BASE + 9 * DAY_MS + 10 * HOUR_MS),
    entry("e07", a1._id, "charge", 100, "pending", BASE + 10 * DAY_MS + 10 * HOUR_MS),
    entry("e08", a1._id, "charge", 400, "completed", BASE + 33 * DAY_MS + 10 * HOUR_MS),
    entry("e09", a2._id, "credit", 50, "completed", BASE + 4 * DAY_MS + 12 * HOUR_MS),
    entry("e10", a1._id, "credit", 5, "completed", BASE), // exactly at the start of January
    entry("e11", a1._id, "credit", 10, "completed", BASE + 31 * DAY_MS), // exactly at 1 Feb
  ]);

  console.log(
    `Seeded ${rowsA.length} usage records and 11 ledger entries for tenant A, ${rowsB.length} usage records for tenant B\n`
  );

  const full = { from: new Date(BASE), to: new Date(BASE + DAYS * DAY_MS) };
  const fromMs = full.from.getTime();
  const toMs = full.to.getTime();

  console.log("--- Usage over time ---\n");

  // Daily
  const daily = await usageCostOverTime("seriesa", full, "day");
  check("daily: 90 boxes, one for every day from 1 Jan to 31 Mar", daily.length === 90);
  check(
    "daily: every box matches the independent calculation",
    matches(daily, expected(rowsA, fromMs, toMs, "day"), "day")
  );
  check(
    "daily: boxes are in strictly increasing date order",
    daily.every((p, i) => i === 0 || p.period.getTime() > daily[i - 1].period.getTime())
  );

  // Weekly
  const weekly = await usageCostOverTime("seriesa", full, "week");
  check("weekly: 14 boxes (the first one is only part of a week)", weekly.length === 14);
  check("weekly: the first box starts on Monday 2025-12-29", iso(weekly[0]) === "2025-12-29");
  check(
    "weekly: every box starts on a Monday",
    weekly.every((p) => p.period.getUTCDay() === 1)
  );
  check(
    "weekly: every box matches the independent calculation",
    matches(weekly, expected(rowsA, fromMs, toMs, "week"), "week")
  );

  // Monthly
  const monthly = await usageCostOverTime("seriesa", full, "month");
  check(
    "monthly: three boxes, January, February and March",
    monthly.map((p) => p.period.toISOString().slice(0, 7)).join(",") ===
      "2026-01,2026-02,2026-03"
  );
  check(
    "monthly: every box matches the independent calculation",
    matches(monthly, expected(rowsA, fromMs, toMs, "month"), "month")
  );
  console.table(
    monthly.map((p) => ({
      month: p.period.toISOString().slice(0, 7),
      costPaise: p.totalCostMinor,
      records: p.recordCount,
    }))
  );

  check(
    "daily, weekly and monthly totals are all equal to the grand total",
    sumCost(daily) === sumRows(rowsA) &&
      sumCost(weekly) === sumRows(rowsA) &&
      sumCost(monthly) === sumRows(rowsA)
  );

  // A range that starts and ends in the middle of a day
  const partial = {
    from: new Date(BASE + 9 * DAY_MS + 12 * HOUR_MS), // 10 Jan, 12:00
    to: new Date(BASE + 11 * DAY_MS + 12 * HOUR_MS), // 12 Jan, 12:00
  };
  const partialDaily = await usageCostOverTime("seriesa", partial, "day");
  check("partial range: three daily boxes (10, 11 and 12 Jan)", partialDaily.length === 3);
  check(
    "partial range: the first box counts only records after 12:00 (cost 40)",
    partialDaily[0].totalCostMinor === 40
  );
  check(
    "partial range: the last box counts only records before 12:00 (cost 28)",
    partialDaily[2].totalCostMinor === 28
  );

  // Gap filling
  const sparseRange = { from: new Date(BASE), to: new Date(BASE + 45 * DAY_MS) };
  const filled = await usageCostOverTime("seriesa", sparseRange, "day", {
    accountId: a2._id.toString(),
  });
  const nonEmpty = filled.filter((p) => p.recordCount > 0);
  check("gap filling: 45 daily boxes, even though there are only 2 records", filled.length === 45);
  check(
    "gap filling: only 1 Jan and 10 Feb have data, the other boxes are zero",
    nonEmpty.length === 2 &&
      iso(nonEmpty[0]) === "2026-01-01" &&
      iso(nonEmpty[1]) === "2026-02-10" &&
      filled.filter((p) => p.recordCount === 0).every((p) => p.totalCostMinor === 0)
  );
  const unfilled = await usageCostOverTime("seriesa", sparseRange, "day", {
    accountId: a2._id.toString(),
    fillGaps: false,
  });
  check("gap filling switched off: only the 2 boxes that have data", unfilled.length === 2);

  // Filters
  const emails = await usageCostOverTime("seriesa", full, "day", { resource: " EMAILS " });
  check(
    "resource filter (spelled ' EMAILS '): matches the independent calculation",
    matches(emails, expected(rowsA, fromMs, toMs, "day", { resource: "emails" }), "day")
  );
  let perResourceTotal = 0;
  for (const resource of ["api-calls", "emails", "storage-gb"]) {
    perResourceTotal += sumCost(
      await usageCostOverTime("seriesa", full, "month", { resource })
    );
  }
  check(
    "the three resources added together equal the whole total",
    perResourceTotal === sumRows(rowsA)
  );
  const onlyA2 = await usageCostOverTime("seriesa", full, "month", {
    accountId: a2._id.toString(),
  });
  check(
    "account filter: account 2 has exactly its 2 records, 1500 paise",
    sumCost(onlyA2) === 1500 && onlyA2.reduce((s, p) => s + p.recordCount, 0) === 2
  );

  console.log("\n--- Ledger summary ---\n");

  check(
    "ledger entries keep the dates they were given (1 entry exactly at 1 Jan)",
    (await a.models.LedgerEntry.countDocuments({ createdAt: new Date(BASE) })) === 1
  );

  // January only (1 Feb 00:00 is NOT included)
  const january = { from: new Date(BASE), to: new Date(BASE + 31 * DAY_MS) };
  const jan = await ledgerSummary("seriesa", january);
  console.table({
    charges: jan.charge,
    refunds: jan.refund,
    credits: jan.credit,
  });
  check(
    "January: 2 charges worth 1500 (failed, rolled back and pending ones not counted)",
    jan.charge.count === 2 && jan.charge.totalMinor === 1500
  );
  check("January: 1 refund worth 300", jan.refund.count === 1 && jan.refund.totalMinor === 300);
  check(
    "January: 3 credits worth 2055 (1 Jan included, 1 Feb not included)",
    jan.credit.count === 3 && jan.credit.totalMinor === 2055
  );
  check("January: net effect is 855 (2055 + 300 - 1500)", jan.netEffectMinor === 855);

  const janA1 = await ledgerSummary("seriesa", january, a1._id.toString());
  check(
    "January, account 1 only: 2 credits worth 2005 and net effect 805",
    janA1.credit.count === 2 && janA1.credit.totalMinor === 2005 && janA1.netEffectMinor === 805
  );

  const jan1ToMar1 = { from: new Date(BASE), to: new Date(BASE + 59 * DAY_MS) };
  const wide = await ledgerSummary("seriesa", jan1ToMar1);
  check(
    "January to February: 3 charges worth 1900 and net effect 465",
    wide.charge.count === 3 && wide.charge.totalMinor === 1900 && wide.netEffectMinor === 465
  );

  const before2026 = { from: new Date(Date.UTC(2020, 0, 1)), to: new Date(Date.UTC(2020, 0, 2)) };
  const none = await ledgerSummary("seriesa", before2026);
  check(
    "a period with no entries gives zeros everywhere",
    none.charge.count === 0 && none.refund.count === 0 && none.credit.count === 0 && none.netEffectMinor === 0
  );

  console.log("\n--- Isolation and bad input ---\n");

  const noneB = await ledgerSummary("seriesb", january);
  check(
    "tenant B has no ledger entries (tenant A's entries are invisible to it)",
    noneB.charge.count === 0 && noneB.credit.count === 0 && noneB.netEffectMinor === 0
  );
  const dailyB = await usageCostOverTime("seriesb", full, "day");
  check(
    "tenant B: every box matches its own independent calculation",
    matches(dailyB, expected(rowsB, fromMs, toMs, "day"), "day")
  );
  check("tenant B's total differs from tenant A's", sumCost(dailyB) !== sumCost(daily));
  const foreign = await usageCostOverTime("seriesb", full, "month", {
    accountId: a1._id.toString(),
  });
  check("an account id that belongs to tenant A finds nothing in tenant B", sumCost(foreign) === 0);

  check(
    "an unknown unit ('year') is rejected",
    await rejects(() => usageCostOverTime("seriesa", full, "year" as unknown as TimeUnit))
  );
  check(
    "a reversed date range is rejected",
    await rejects(() =>
      usageCostOverTime("seriesa", { from: full.to, to: full.from }, "day")
    )
  );
  check(
    "an invalid account id is rejected",
    await rejects(() => usageCostOverTime("seriesa", full, "day", { accountId: "not-an-id" }))
  );
  check(
    "ten years of daily boxes is rejected as too large",
    await rejects(() =>
      usageCostOverTime("seriesa", { from: new Date(Date.UTC(2016, 0, 1)), to: full.to }, "day")
    )
  );
  check(
    "an empty resource name is rejected",
    await rejects(() => usageCostOverTime("seriesa", full, "day", { resource: "  " }))
  );
  check(
    "a reversed range is rejected by the ledger summary too",
    await rejects(() => ledgerSummary("seriesa", { from: full.to, to: full.from }))
  );

  // Clean up the demo databases and tenants
  for (const ctx of [a, b]) {
    await ctx.connection.dropDatabase();
  }
  await Tenant.deleteMany({ tenantId: { $in: ["seriesa", "seriesb"] } });
  await closeAllTenantConnections();
  await disconnectMaster();

  console.log(
    failures === 0
      ? `\nALL ${checks} CHECKS PASSED`
      : `\n${failures} OF ${checks} CHECK(S) FAILED`
  );
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});