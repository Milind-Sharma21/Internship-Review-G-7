import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { after, before, test } from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { app } from "../src/app.js";
import {
  getDbModule,
  setDbModuleOverride,
  setMasterConnectionOverride,
} from "../src/db/databaseClient.js";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import {
  buildSignaturePayload,
  verifyPayloadSignature,
} from "../src/middlewares/signature.middleware.js";
import { buildTransactionsCsv, escapeCsvCell } from "../src/utils/csvExport.js";

function createQueryChain(result) {
  return {
    select() {
      return this;
    },
    sort() {
      return this;
    },
    skip() {
      return this;
    },
    limit() {
      return this;
    },
    lean: async () => result,
    then(resolve, reject) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
}

class InsufficientFundsError extends Error {
  constructor() {
    super("Insufficient funds");
    this.name = "InsufficientFundsError";
  }
}

class AccountNotFoundError extends Error {
  constructor(id) {
    super(`Billing account "${id}" not found`);
    this.name = "AccountNotFoundError";
  }
}

class LockNotAcquiredError extends Error {
  constructor(key) {
    super(`Could not acquire lock "${key}"`);
    this.name = "LockNotAcquiredError";
  }
}

let server;
let baseUrl;

const state = {
  users: [],
  tenants: new Map(),
  tenantMetas: [],
  apiKeys: [],
  securityEvents: [],
  accountsByTenant: new Map(),
  ledgerByTenant: new Map(),
  invoicesByTenant: new Map(),
};

function getTenantBucket(map, tenantId) {
  const key = tenantId.toLowerCase();
  if (!map.has(key)) map.set(key, []);
  return map.get(key);
}

before(async () => {
  process.env.ACCESS_TOKEN_SECRET = "test-access-secret";
  process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
  process.env.MONGO_URI = "mongodb://127.0.0.1:27017/ledgerguard_test";

  // Verify real SnehaSaha-1906 TypeScript module loads cleanly via tsx
  const realDb = await getDbModule();
  assert.equal(typeof realDb.initDatabase, "function");
  assert.equal(typeof realDb.processCharge, "function");
  assert.equal(typeof realDb.getTenantContext, "function");
  assert.equal(typeof realDb.createTenant, "function");
  assert.equal(typeof realDb.setTenantStatus, "function");

  const makeMasterModel = (name) => {
    if (name === "User") {
      return {
        findOne: async (q) => {
          const match = state.users.find((u) => {
            if (q.$or) {
              return q.$or.some(
                (cond) =>
                  (cond.email && u.email === cond.email) ||
                  (cond.username && u.username === cond.username)
              );
            }
            return q.email ? u.email === q.email : false;
          });
          return match || null;
        },
        findById: (id) => {
          const user = state.users.find((u) => u._id === String(id)) || null;
          return createQueryChain(user);
        },
        findByIdAndUpdate: async (id, update) => {
          const user = state.users.find((u) => u._id === String(id));
          if (user && update.$unset?.refreshToken) {
            user.refreshToken = undefined;
          }
          return user || null;
        },
        create: async (doc) => {
          const id = new mongoose.Types.ObjectId().toString();
          const record = {
            _id: id,
            isActive: true,
            ...doc,
            isPasswordCorrect: async (pw) => pw === doc.password,
            generateAccessToken() {
              return jwt.sign(
                {
                  _id: this._id,
                  email: this.email,
                  tenantId: this.tenantId,
                  role: this.role,
                },
                process.env.ACCESS_TOKEN_SECRET,
                { expiresIn: "15m" }
              );
            },
            generateRefreshToken() {
              return jwt.sign(
                { _id: this._id, tenantId: this.tenantId },
                process.env.REFRESH_TOKEN_SECRET,
                { expiresIn: "7d" }
              );
            },
            async save() {
              return this;
            },
            toSafeObject() {
              const copy = { ...this };
              delete copy.password;
              delete copy.refreshToken;
              return copy;
            },
          };
          state.users.push(record);
          return record;
        },
      };
    }

    if (name === "TenantMeta") {
      return {
        find: (filter = {}) =>
          createQueryChain(
            state.tenantMetas.filter(
              (m) => !filter.tenantId || m.tenantId === filter.tenantId
            )
          ),
        findOne: (q) =>
          createQueryChain(
            state.tenantMetas.find((m) => m.tenantId === q.tenantId) || null
          ),
        findOneAndUpdate: async (q, update, opts = {}) => {
          let item = state.tenantMetas.find((m) => m.tenantId === q.tenantId);
          if (!item && opts.upsert) {
            item = {
              plan: "Starter",
              status: "active",
              customerCount: 0,
              requireRsaSignature: false,
              idempotencyEnabled: true,
              rateLimitEnabled: true,
              ...(update.$setOnInsert || {}),
            };
            state.tenantMetas.push(item);
          } else if (item && !update.$setOnInsert) {
            Object.assign(item, update);
          }
          return item || null;
        },
        countDocuments: async (q = {}) =>
          state.tenantMetas.filter((m) => !q.status || m.status === q.status)
            .length,
      };
    }

    if (name === "ApiKey") {
      return {
        find: (q) =>
          createQueryChain(
            state.apiKeys.filter((k) => k.tenantId === q.tenantId)
          ),
        findOne: async (q) =>
          state.apiKeys.find(
            (k) =>
              k.tenantId === q.tenantId &&
              k.keyId === q.keyId &&
              k.status === q.status
          ) || null,
        findOneAndUpdate: async (q, update) => {
          const item = state.apiKeys.find(
            (k) => k.tenantId === q.tenantId && k.keyId === q.keyId
          );
          if (!item) return null;
          Object.assign(item, update);
          return item;
        },
        countDocuments: async (q) =>
          state.apiKeys.filter(
            (k) => k.tenantId === q.tenantId && k.status === q.status
          ).length,
        create: async (doc) => {
          const item = {
            status: "active",
            createdAt: new Date(),
            ...doc,
            async save() {
              return this;
            },
          };
          state.apiKeys.push(item);
          return item;
        },
      };
    }

    if (name === "SecurityEvent") {
      return {
        find: (q) =>
          createQueryChain(
            state.securityEvents.filter((e) => e.tenantId === q.tenantId)
          ),
        create: async (doc) => {
          const item = { createdAt: new Date(), ...doc };
          state.securityEvents.unshift(item);
          return item;
        },
      };
    }

    throw new Error(`Unexpected master model ${name}`);
  };

  setMasterConnectionOverride({
    readyState: 1,
    models: {
      User: makeMasterModel("User"),
      TenantMeta: makeMasterModel("TenantMeta"),
      ApiKey: makeMasterModel("ApiKey"),
      SecurityEvent: makeMasterModel("SecurityEvent"),
    },
  });

  setDbModuleOverride({
    openTenantCount: () =>
      [...state.tenants.values()].filter((t) => t.status === "active").length,
    createTenant: async (tenantId, name) => {
      const id = tenantId.trim().toLowerCase();
      if (!state.tenants.has(id)) {
        state.tenants.set(id, { tenantId: id, name, status: "active" });
      }
      return state.tenants.get(id);
    },
    setTenantStatus: async (tenantId, status) => {
      const id = tenantId.trim().toLowerCase();
      const t = state.tenants.get(id);
      if (!t) throw new Error(`Tenant "${id}" not found`);
      t.status = status;
      return t;
    },
    getTenantContext: async (tenantId) => {
      const id = tenantId.trim().toLowerCase();
      const t = state.tenants.get(id);
      if (!t || t.status !== "active") {
        throw new Error(`Tenant "${id}" not found or suspended`);
      }

      const accounts = getTenantBucket(state.accountsByTenant, id);
      const ledger = getTenantBucket(state.ledgerByTenant, id);
      const invoices = getTenantBucket(state.invoicesByTenant, id);

      const InvoiceModel = {
        find: (filter) => {
          const filtered = invoices.filter((inv) => {
            if (filter.status && inv.status !== filter.status) return false;
            return true;
          });
          return createQueryChain(filtered);
        },
        aggregate: async () => [
          {
            totalInvoices: invoices.length,
            totalAmountMinor: invoices.reduce((s, i) => s + i.amountMinor, 0),
            paidCount: invoices.filter((i) => i.status === "Successful").length,
            pendingCount: invoices.filter((i) => i.status === "Pending").length,
            overdueCount: invoices.filter((i) => i.status === "Failed").length,
            outstandingAmountMinor: invoices
              .filter((i) => i.status !== "Successful")
              .reduce((s, i) => s + i.amountMinor, 0),
          },
        ],
        create: async (doc) => {
          const inv = {
            _id: new mongoose.Types.ObjectId().toString(),
            status: "Pending",
            createdAt: new Date(),
            ...doc,
            async save() {
              return this;
            },
          };
          invoices.push(inv);
          return inv;
        },
        findById: async (invId) =>
          invoices.find((i) => i._id === String(invId)) || null,
      };

      const fakeConnection = {
        readyState: 1,
        models: { Invoice: InvoiceModel },
        base: mongoose,
        startSession: async () => ({
          withTransaction: async (fn) => fn(),
          endSession: async () => undefined,
        }),
      };

      return {
        tenantId: id,
        connection: fakeConnection,
        models: {
          BillingAccount: {
            find: () => createQueryChain(accounts),
            create: async (doc) => {
              const acc = {
                _id: new mongoose.Types.ObjectId().toString(),
                status: "active",
                currency: "INR",
                createdAt: new Date(),
                ...doc,
              };
              accounts.push(acc);
              return acc;
            },
            findById: (accId) => {
              const acc =
                accounts.find((a) => a._id === String(accId)) || null;
              return {
                session: async () => acc,
                lean: async () => acc,
                then: (res, rej) => Promise.resolve(acc).then(res, rej),
              };
            },
            findByIdAndUpdate: async (accId, update) => {
              const acc = accounts.find((a) => a._id === String(accId));
              if (!acc) return null;
              Object.assign(acc, update);
              return acc;
            },
            updateOne: async (filter, update) => {
              const acc = accounts.find(
                (a) => a._id === String(filter._id) && a.status === "active"
              );
              if (!acc) return { modifiedCount: 0 };
              acc.balanceMinor += update.$inc.balanceMinor;
              return { modifiedCount: 1 };
            },
            aggregate: async () => [
              {
                totalBalanceMinor: accounts.reduce(
                  (s, a) => s + a.balanceMinor,
                  0
                ),
                activeAccounts: accounts.filter((a) => a.status === "active")
                  .length,
              },
            ],
          },
          LedgerEntry: {
            findOne: async (q) =>
              ledger.find((e) => e.eventId === q.eventId) || null,
            find: (filter) => {
              const matched = ledger.filter((e) => {
                if (filter.status && e.status !== filter.status) return false;
                if (filter.type && e.type !== filter.type) return false;
                return true;
              });
              return createQueryChain(matched);
            },
            countDocuments: async () => ledger.length,
            create: async (docs) => {
              const list = Array.isArray(docs) ? docs : [docs];
              const created = list.map((d) => ({
                _id: new mongoose.Types.ObjectId().toString(),
                currency: "INR",
                status: "completed",
                createdAt: new Date(),
                ...d,
              }));
              ledger.push(...created);
              return Array.isArray(docs) ? created : created[0];
            },
            aggregate: async () => [
              {
                totalCount: ledger.length,
                completedCount: ledger.filter((e) => e.status === "completed")
                  .length,
                completedVolumeMinor: ledger
                  .filter((e) => e.status === "completed")
                  .reduce((s, e) => s + e.amountMinor, 0),
                totalRevenueMinor: ledger
                  .filter((e) => e.status === "completed" && e.type === "charge")
                  .reduce((s, e) => s + e.amountMinor, 0),
                successfulPayments: ledger.filter(
                  (e) => e.status === "completed"
                ).length,
                failedPayments: ledger.filter((e) => e.status === "failed")
                  .length,
                pendingPayments: ledger.filter((e) => e.status === "pending")
                  .length,
              },
            ],
          },
        },
      };
    },
    withLock: async (_key, fn) => fn(),
    processCharge: async ({
      tenantId,
      eventId,
      accountId,
      amountMinor,
      description,
    }) => {
      if (!Number.isInteger(amountMinor) || amountMinor < 1) {
        throw new Error("amountMinor must be a positive whole number");
      }
      const id = tenantId.trim().toLowerCase();
      const t = state.tenants.get(id);
      if (!t || t.status !== "active") {
        throw new Error(`Tenant "${id}" not found or suspended`);
      }
      const accounts = getTenantBucket(state.accountsByTenant, id);
      const ledger = getTenantBucket(state.ledgerByTenant, id);
      const existing = ledger.find((e) => e.eventId === eventId);
      if (existing) {
        return { entryId: existing._id, duplicate: true };
      }
      const account = accounts.find((a) => a._id === String(accountId));
      if (!account) throw new AccountNotFoundError(accountId);
      if (account.balanceMinor < amountMinor) throw new InsufficientFundsError();
      account.balanceMinor -= amountMinor;
      const entry = {
        _id: new mongoose.Types.ObjectId().toString(),
        eventId,
        accountId,
        type: "charge",
        amountMinor,
        currency: account.currency,
        status: "completed",
        description,
        createdAt: new Date(),
      };
      ledger.push(entry);
      return { entryId: entry._id, duplicate: false };
    },
  });

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("errorHandler maps SnehaSaha-1906 database errors to expected HTTP status codes", () => {
  const invoke = (err) => {
    let statusCode;
    let payload;
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        payload = body;
        return this;
      },
    };
    errorHandler(err, {}, res, () => {});
    return { statusCode, payload };
  };

  assert.equal(invoke(new InsufficientFundsError()).statusCode, 402);
  assert.equal(invoke(new AccountNotFoundError("abc")).statusCode, 404);
  assert.equal(invoke(new LockNotAcquiredError("k")).statusCode, 503);
  assert.equal(
    invoke(new Error('Tenant "acme" not found or suspended')).statusCode,
    403
  );
  assert.equal(
    invoke(new Error("amountMinor must be a positive whole number")).statusCode,
    400
  );
});

test("CSV export neutralizes spreadsheet formula injection", () => {
  assert.equal(escapeCsvCell("=SUM(A1:A2)"), `"'=SUM(A1:A2)"`);
  const csv = buildTransactionsCsv([
    {
      eventId: "evt_1",
      type: "charge",
      amountMinor: 500,
      currency: "INR",
      status: "completed",
      description: "+cmd",
      createdAt: "2026-11-29T00:00:00.000Z",
    },
  ]);
  assert.ok(csv.includes(`"'+cmd"`));
});

test("Full multi-tenant API flow across Features 1-7", async () => {
  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);

  // 2. Register Acme admin & Globex company user
  const regRes = await fetch(`${baseUrl}/api/v1/users/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Yash Admin",
      email: "yash@acme.com",
      password: "Password123!",
      orgName: "Acme Corp",
      role: "admin",
    }),
  });
  assert.equal(regRes.status, 201);
  const acmeToken = (await regRes.json()).data.accessToken;

  const globexRes = await fetch(`${baseUrl}/api/v1/users/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Globex User",
      email: "finance@globex.io",
      password: "Password123!",
      orgName: "Globex Ltd",
    }),
  });
  assert.equal(globexRes.status, 201);
  const globexToken = (await globexRes.json()).data.accessToken;

  // 3. Create BillingAccount for Acme & verify isolation from Globex
  const accRes = await fetch(`${baseUrl}/api/v1/accounts`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ name: "Acme Primary", balanceMinor: 1000 }),
  });
  assert.equal(accRes.status, 201);
  const accountId = (await accRes.json()).data.account._id;

  const globexAccs = await fetch(`${baseUrl}/api/v1/accounts`, {
    headers: { authorization: `Bearer ${globexToken}` },
  });
  assert.equal((await globexAccs.json()).data.accounts.length, 0);

  // 4. Idempotent charge + 402 insufficient funds + credit
  const chargeBody = { eventId: "evt_pay_1", accountId, amountMinor: 400 };
  const c1 = await fetch(`${baseUrl}/api/v1/payments/charge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify(chargeBody),
  });
  assert.equal(c1.status, 201);
  assert.equal((await c1.json()).data.duplicate, false);

  const c2 = await fetch(`${baseUrl}/api/v1/payments/charge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify(chargeBody),
  });
  assert.equal(c2.status, 200);
  assert.equal((await c2.json()).data.duplicate, true);

  const failCharge = await fetch(`${baseUrl}/api/v1/payments/charge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ eventId: "evt_big", accountId, amountMinor: 9000 }),
  });
  assert.equal(failCharge.status, 402);

  const creditRes = await fetch(`${baseUrl}/api/v1/payments/credit`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ eventId: "evt_cred_1", accountId, amountMinor: 500 }),
  });
  assert.equal(creditRes.status, 201);

  // 5. Invoices: create, fetch detail, and pay
  const invRes = await fetch(`${baseUrl}/api/v1/invoices`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({
      accountId,
      companyName: "Acme Corp",
      amountMinor: 300,
    }),
  });
  assert.equal(invRes.status, 201);
  const invoiceId = (await invRes.json()).data.invoice._id;

  const invDetail = await fetch(`${baseUrl}/api/v1/invoices/${invoiceId}`, {
    headers: { authorization: `Bearer ${acmeToken}` },
  });
  assert.equal(invDetail.status, 200);

  const payInv = await fetch(`${baseUrl}/api/v1/invoices/${invoiceId}/pay`, {
    method: "POST",
    headers: { authorization: `Bearer ${acmeToken}` },
  });
  assert.equal(payInv.status, 200);
  assert.equal((await payInv.json()).data.invoice.status, "Successful");

  // 6. Transactions CSV export & invalid date filter validation + Analytics
  const badDateRes = await fetch(
    `${baseUrl}/api/v1/transactions?from=not-a-date`,
    { headers: { authorization: `Bearer ${acmeToken}` } }
  );
  assert.equal(badDateRes.status, 400);

  const csvRes = await fetch(`${baseUrl}/api/v1/transactions/export`, {
    headers: { authorization: `Bearer ${acmeToken}` },
  });
  assert.equal(csvRes.status, 200);
  assert.ok((await csvRes.text()).includes("evt_pay_1"));

  const analyticsRes = await fetch(
    `${baseUrl}/api/v1/analytics/overview?range=30D`,
    { headers: { authorization: `Bearer ${acmeToken}` } }
  );
  assert.equal(analyticsRes.status, 200);
  assert.equal((await analyticsRes.json()).data.kpis.totalRevenueMinor, 700);

  // 7. Security: create RSA API key, enforce signature, verify signed charge, revoke key, and suspend tenant
  const keyRes = await fetch(`${baseUrl}/api/v1/security/api-keys`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ label: "CI Signing Key" }),
  });
  assert.equal(keyRes.status, 201);
  const keyData = (await keyRes.json()).data;

  await fetch(`${baseUrl}/api/v1/security/settings`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ requireRsaSignature: true }),
  });

  const unsignedRes = await fetch(`${baseUrl}/api/v1/payments/charge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ eventId: "evt_unsigned", accountId, amountMinor: 50 }),
  });
  assert.equal(unsignedRes.status, 401);

  const signedBody = { eventId: "evt_signed_1", accountId, amountMinor: 50 };
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = buildSignaturePayload({
    timestamp: ts,
    method: "POST",
    url: "/api/v1/payments/charge",
    body: signedBody,
  });
  const sig = crypto
    .sign("RSA-SHA256", Buffer.from(payload, "utf8"), keyData.privateKeyPem)
    .toString("base64");
  assert.ok(
    verifyPayloadSignature({
      payload,
      signatureBase64: sig,
      publicKeyPem: crypto
        .createPublicKey(keyData.privateKeyPem)
        .export({ type: "spki", format: "pem" }),
    })
  );

  const signedRes = await fetch(`${baseUrl}/api/v1/payments/charge`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
      "x-key-id": keyData.key.keyId,
      "x-timestamp": ts,
      "x-signature": sig,
    },
    body: JSON.stringify(signedBody),
  });
  assert.equal(signedRes.status, 201);

  const revokeRes = await fetch(
    `${baseUrl}/api/v1/security/api-keys/${keyData.key.keyId}/revoke`,
    {
      method: "PATCH",
      headers: { authorization: `Bearer ${acmeToken}` },
    }
  );
  assert.equal(revokeRes.status, 200);
  assert.equal((await revokeRes.json()).data.key.status, "revoked");

  const suspendRes = await fetch(`${baseUrl}/api/v1/tenants/globex-ltd/status`, {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${acmeToken}`,
    },
    body: JSON.stringify({ status: "suspended" }),
  });
  assert.equal(suspendRes.status, 200);

  const globexBlocked = await fetch(`${baseUrl}/api/v1/accounts`, {
    headers: { authorization: `Bearer ${globexToken}` },
  });
  assert.equal(globexBlocked.status, 403);
});
