import { Types } from "mongoose";
import { createTenant } from "../services/tenantService";
import {
  getTenantContext,
  closeAllTenantConnections,
} from "../connection/tenantConnectionManager";
import { disconnectMaster } from "../connection/masterConnection";
import { recordUsage } from "../services/usageService";
import { AccountNotFoundError } from "../services/paymentService";

const DAYS = 90;
const DAY_MS = 86_400_000;
const RESOURCES = [
  { name: "api-calls", unitCostMinor: 2 },
  { name: "storage-gb", unitCostMinor: 150 },
  { name: "emails", unitCostMinor: 10 },
];

interface SeedRow {
  accountId: Types.ObjectId;
  resource: string;
  quantity: number;
  unitCostMinor: number;
  totalCostMinor: number;
  recordedAt: Date;
}

// The numbers follow a fixed formula, so the results are the same every run.
function buildRows(accountId: Types.ObjectId, multiplier: number): SeedRow[] {
  const now = new Date();
  const todayNoon = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    12
  );
  const rows: SeedRow[] = [];
  for (let day = 1; day <= DAYS; day++) {
    RESOURCES.forEach((resource, index) => {
      const quantity = (((day * 7 + index * 13) % 50) + 1) * multiplier;
      rows.push({
        accountId,
        resource: resource.name,
        quantity,
        unitCostMinor: resource.unitCostMinor,
        totalCostMinor: quantity * resource.unitCostMinor,
        recordedAt: new Date(todayNoon - day * DAY_MS),
      });
    });
  }
  return rows;
}

async function seedTenant(tenantId: string, multiplier: number) {
  await createTenant(tenantId, `Usage seed ${tenantId}`);
  const ctx = await getTenantContext(tenantId);

  await ctx.models.UsageRecord.deleteMany({});
  await ctx.models.BillingAccount.deleteMany({ name: "Usage seed account" });

  const account = await ctx.models.BillingAccount.create({
    name: "Usage seed account",
    balanceMinor: 0,
  });
  const rows = buildRows(account._id, multiplier);
  await ctx.models.UsageRecord.insertMany(rows);

  const expectedTotal = rows.reduce((sum, row) => sum + row.totalCostMinor, 0);
  return { ctx, account, expectedTotal };
}

async function rejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

async function main(): Promise<void> {
  const a = await seedTenant("companya", 1);
  const b = await seedTenant("companyb", 2);

  const docsA = await a.ctx.models.UsageRecord.find().lean();
  const docsB = await b.ctx.models.UsageRecord.find().lean();
  const totalA = docsA.reduce((sum, d) => sum + d.totalCostMinor, 0);
  const totalB = docsB.reduce((sum, d) => sum + d.totalCostMinor, 0);

  console.log("companya usage records stored (expect 270):", docsA.length);
  console.log("companyb usage records stored (expect 270):", docsB.length);
  console.log("companya stored total matches the generated total (expect true):", totalA === a.expectedTotal);
  console.log("companyb total is exactly double companya (expect true):", totalB === 2 * totalA);
  console.log(
    "resources found (expect api-calls,emails,storage-gb):",
    (await a.ctx.models.UsageRecord.distinct("resource")).sort().join(",")
  );

  const days = new Set(docsA.map((d) => d.recordedAt.toISOString().slice(0, 10)));
  const times = docsA.map((d) => d.recordedAt.getTime());
  console.log("distinct days covered (expect 90):", days.size);
  console.log(
    "date range:",
    new Date(Math.min(...times)).toISOString().slice(0, 10),
    "to",
    new Date(Math.max(...times)).toISOString().slice(0, 10)
  );

  // Isolation: companya must not see companyb's usage
  console.log(
    "companya sees companyb's usage (expect 0):",
    await a.ctx.models.UsageRecord.countDocuments({ accountId: b.account._id })
  );

  // The service: rounding and cleaning
  const saved = await recordUsage({
    tenantId: "companya",
    accountId: a.account._id.toString(),
    resource: " API-Calls ",
    quantity: 2.5,
    unitCostMinor: 3,
  });
  console.log("2.5 units x 3 paise rounds to whole paise (expect 8):", saved.totalCostMinor);
  const stored = await a.ctx.models.UsageRecord.findById(saved.id);
  console.log("resource name cleaned to lowercase (expect api-calls):", stored?.resource);
  await a.ctx.models.UsageRecord.deleteOne({ _id: saved.id });

  // The service: bad input is refused
  const base = {
    tenantId: "companya",
    accountId: a.account._id.toString(),
    resource: "api-calls",
    quantity: 1,
    unitCostMinor: 2,
  };
  console.log(
    "negative quantity rejected (expected):",
    await rejects(() => recordUsage({ ...base, quantity: -1 }))
  );
  console.log(
    "fractional unit cost rejected (expected):",
    await rejects(() => recordUsage({ ...base, unitCostMinor: 1.5 }))
  );
  let unknownAccountRefused = false;
  try {
    await recordUsage({ ...base, accountId: new Types.ObjectId().toString() });
  } catch (e) {
    unknownAccountRefused = e instanceof AccountNotFoundError;
  }
  console.log("unknown account rejected (expected):", unknownAccountRefused);

  await closeAllTenantConnections();
  await disconnectMaster();
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});