import { Types } from "mongoose";
import { createTenant } from "../services/tenantService";
import { Tenant } from "../models/tenant.model";
import {
  getTenantContext,
  closeAllTenantConnections,
} from "../connection/tenantConnectionManager";
import { disconnectMaster } from "../connection/masterConnection";
import {
  usageCostByResource,
  usageGrandTotal,
  DateRange,
  ResourceUsage,
} from "../services/analyticsService";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const BASE = Date.UTC(2026, 0, 1); // 1 Jan 2026, 00:00 UTC
const DAYS = 60;
const RESOURCES = [
  { name: "api-calls", unitCostMinor: 2 },
  { name: "storage-gb", unitCostMinor: 150 },
  { name: "emails", unitCostMinor: 10 },
];

interface Row {
  accountId: Types.ObjectId;
  resource: string;
  quantity: number;
  unitCostMinor: number;
  totalCostMinor: number;
  recordedAt: Date;
}

let failures = 0;

function check(name: string, ok: boolean): void {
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

// Three rows per day for 60 days. The numbers follow a fixed formula.
function buildRows(accountId: Types.ObjectId, multiplier: number, withEdges: boolean): Row[] {
  const rows: Row[] = [];
  for (let day = 0; day < DAYS; day++) {
    RESOURCES.forEach((resource, index) => {
      const quantity = (((day * 5 + index * 11) % 40) + 1) * multiplier;
      rows.push(
        makeRow(
          accountId,
          resource.name,
          quantity,
          resource.unitCostMinor,
          BASE + day * DAY_MS + (index + 1) * HOUR_MS
        )
      );
    });
  }
  if (withEdges) {
    // one row exactly at day 10 and one exactly at day 20, to test the range edges
    rows.push(makeRow(accountId, "edge-from", 1, 100, BASE + 10 * DAY_MS));
    rows.push(makeRow(accountId, "edge-to", 1, 100, BASE + 20 * DAY_MS));
  }
  return rows;
}

// The independent check: the same answer, calculated with a plain loop.
function expectedByResource(
  rows: Row[],
  range: DateRange,
  accountId?: Types.ObjectId
): ResourceUsage[] {
  const buckets = new Map<string, ResourceUsage>();
  for (const row of rows) {
    const at = row.recordedAt.getTime();
    if (at < range.from.getTime() || at >= range.to.getTime()) continue;
    if (accountId && !row.accountId.equals(accountId)) continue;
    const bucket = buckets.get(row.resource) ?? {
      resource: row.resource,
      totalQuantity: 0,
      totalCostMinor: 0,
      recordCount: 0,
    };
    bucket.totalQuantity += row.quantity;
    bucket.totalCostMinor += row.totalCostMinor;
    bucket.recordCount += 1;
    buckets.set(row.resource, bucket);
  }
  return [...buckets.values()].sort((x, y) => {
    if (y.totalCostMinor !== x.totalCostMinor) return y.totalCostMinor - x.totalCostMinor;
    return x.resource < y.resource ? -1 : x.resource > y.resource ? 1 : 0;
  });
}

function describe(list: ResourceUsage[]): string {
  return JSON.stringify(
    list.map((r) => `${r.resource}:${r.totalQuantity}:${r.totalCostMinor}:${r.recordCount}`)
  );
}

function same(actual: ResourceUsage[], expected: ResourceUsage[]): boolean {
  return describe(actual) === describe(expected);
}

function sumCost(list: ResourceUsage[]): number {
  return list.reduce((sum, r) => sum + r.totalCostMinor, 0);
}

async function main(): Promise<void> {
  await createTenant("analyticsa", "Analytics demo A");
  await createTenant("analyticsb", "Analytics demo B");
  const a = await getTenantContext("analyticsa");
  const b = await getTenantContext("analyticsb");

  // start clean
  for (const ctx of [a, b]) {
    await ctx.models.UsageRecord.deleteMany({});
    await ctx.models.BillingAccount.deleteMany({});
  }

  const a1 = await a.models.BillingAccount.create({ name: "A account 1" });
  const a2 = await a.models.BillingAccount.create({ name: "A account 2" });
  const b1 = await b.models.BillingAccount.create({ name: "B account 1" });

  const rowsA1 = buildRows(a1._id, 1, true);
  const rowsA2 = buildRows(a2._id, 3, false);
  const rowsA = [...rowsA1, ...rowsA2];
  const rowsB = buildRows(b1._id, 10, false);

  await a.models.UsageRecord.insertMany(rowsA);
  await b.models.UsageRecord.insertMany(rowsB);
  console.log(`Seeded ${rowsA.length} records for tenant A and ${rowsB.length} for tenant B\n`);

  const full: DateRange = {
    from: new Date(BASE - DAY_MS),
    to: new Date(BASE + (DAYS + 1) * DAY_MS),
  };
  const narrow: DateRange = {
    from: new Date(BASE + 10 * DAY_MS),
    to: new Date(BASE + 20 * DAY_MS),
  };
  const before: DateRange = {
    from: new Date(Date.UTC(2020, 0, 1)),
    to: new Date(Date.UTC(2020, 0, 2)),
  };

  const fullResult = await usageCostByResource("analyticsa", full);
  const narrowResult = await usageCostByResource("analyticsa", narrow);

  console.log("Tenant A, day 10 to day 20 (amounts in paise):");
  console.table(narrowResult);
  console.log("");

  // 1) The database answer equals the independent calculation
  check(
    "whole period: the database result matches the independent calculation",
    same(fullResult, expectedByResource(rowsA, full))
  );
  check(
    "day 10 to 20: the database result matches the independent calculation",
    same(narrowResult, expectedByResource(rowsA, narrow))
  );

  // 2) The edges of the date range
  check(
    "a record exactly at the start of the range is included",
    narrowResult.some((r) => r.resource === "edge-from")
  );
  check(
    "a record exactly at the end of the range is NOT included",
    !narrowResult.some((r) => r.resource === "edge-to")
  );
  check(
    "the whole period contains both edge records",
    fullResult.some((r) => r.resource === "edge-from") &&
      fullResult.some((r) => r.resource === "edge-to")
  );

  // 3) Sorting
  check(
    "results are sorted with the most expensive resource first",
    fullResult.every((r, i) => i === 0 || fullResult[i - 1].totalCostMinor >= r.totalCostMinor)
  );

  // 4) One account at a time
  const acc1 = await usageCostByResource("analyticsa", narrow, a1._id.toString());
  const acc2 = await usageCostByResource("analyticsa", narrow, a2._id.toString());
  check(
    "filtering by account 1 matches the independent calculation",
    same(acc1, expectedByResource(rowsA, narrow, a1._id))
  );
  check(
    "filtering by account 2 matches the independent calculation",
    same(acc2, expectedByResource(rowsA, narrow, a2._id))
  );
  check(
    "account 1 plus account 2 add up to the whole tenant",
    sumCost(acc1) + sumCost(acc2) === sumCost(narrowResult)
  );

  // 5) The grand total
  const grand = await usageGrandTotal("analyticsa", narrow);
  const expectedNarrow = expectedByResource(rowsA, narrow);
  check(
    "grand total equals the sum of the per-resource totals",
    grand.totalCostMinor === sumCost(narrowResult)
  );
  check(
    "grand total equals the independent calculation (cost and record count)",
    grand.totalCostMinor === sumCost(expectedNarrow) &&
      grand.recordCount === expectedNarrow.reduce((sum, r) => sum + r.recordCount, 0)
  );

  // 6) A period with no data
  const none = await usageCostByResource("analyticsa", before);
  const noneTotal = await usageGrandTotal("analyticsa", before);
  check("a period with no data returns an empty list", none.length === 0);
  check(
    "a period with no data gives a grand total of zero",
    noneTotal.totalCostMinor === 0 && noneTotal.recordCount === 0
  );

  // 7) Tenants stay separate
  const fullB = await usageCostByResource("analyticsb", full);
  check(
    "tenant B result matches its own independent calculation",
    same(fullB, expectedByResource(rowsB, full))
  );
  check(
    "tenant B does not see tenant A's records (no edge resources)",
    !fullB.some((r) => r.resource.startsWith("edge-"))
  );
  check(
    "tenant A and tenant B totals are different",
    sumCost(fullB) !== sumCost(fullResult)
  );
  check(
    "an account id from another tenant returns nothing",
    (await usageCostByResource("analyticsb", full, a1._id.toString())).length === 0
  );

  // 8) Bad input is refused
  check(
    "a reversed date range is rejected",
    await rejects(() => usageCostByResource("analyticsa", { from: full.to, to: full.from }))
  );
  check(
    "an invalid date is rejected",
    await rejects(() =>
      usageCostByResource("analyticsa", { from: new Date("not a date"), to: full.to })
    )
  );
  check(
    "an invalid account id is rejected",
    await rejects(() => usageCostByResource("analyticsa", full, "not-an-id"))
  );

  // Clean up the demo databases and tenants
  for (const ctx of [a, b]) {
    await ctx.connection.dropDatabase();
  }
  await Tenant.deleteMany({ tenantId: { $in: ["analyticsa", "analyticsb"] } });
  await closeAllTenantConnections();
  await disconnectMaster();

  console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});