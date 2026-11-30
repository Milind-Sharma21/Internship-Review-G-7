import assert from "node:assert/strict";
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

function createQueryChain(result) {
  return {
    select() {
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
};

before(async () => {
  process.env.ACCESS_TOKEN_SECRET = "test-access-secret";
  process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";
  process.env.MONGO_URI = "mongodb://127.0.0.1:27017/ledgerguard_test";

  // Verify real SnehaSaha-1906 TypeScript module loads cleanly via tsx
  const realDb = await getDbModule();
  assert.equal(typeof realDb.initDatabase, "function");
  assert.equal(typeof realDb.getTenantContext, "function");
  assert.equal(typeof realDb.createTenant, "function");

  const UserModel = {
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

  setMasterConnectionOverride({
    readyState: 1,
    models: { User: UserModel },
  });

  setDbModuleOverride({
    openTenantCount: () => state.tenants.size,
    createTenant: async (tenantId, name) => {
      const id = tenantId.trim().toLowerCase();
      if (!state.tenants.has(id)) {
        state.tenants.set(id, { tenantId: id, name, status: "active" });
      }
      return state.tenants.get(id);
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

test("Feature 1 & 2 flow: health check, register, login, /me, refresh-token, and logout", async () => {
  // 1. Health check
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthData = await healthRes.json();
  assert.equal(healthData.status, "ok");

  // 2. Register user (creates tenant via createTenant)
  const regRes = await fetch(`${baseUrl}/api/v1/users/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Yash Sharma",
      email: "yash@acme.com",
      password: "Password123!",
      orgName: "Acme Corp",
    }),
  });
  assert.equal(regRes.status, 201);
  const regData = await regRes.json();
  assert.equal(regData.data.user.tenantId, "acme-corp");
  assert.equal(regData.data.user.password, undefined);

  // 3. Duplicate email returns 409
  const dupRes = await fetch(`${baseUrl}/api/v1/users/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      fullName: "Yash Duplicate",
      email: "yash@acme.com",
      password: "Password123!",
      orgName: "Acme Corp",
    }),
  });
  assert.equal(dupRes.status, 409);

  // 4. Login
  const loginRes = await fetch(`${baseUrl}/api/v1/users/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "yash@acme.com",
      password: "Password123!",
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = await loginRes.json();
  const { accessToken, refreshToken } = loginData.data;
  assert.ok(accessToken);
  assert.ok(refreshToken);

  // 5. /me without token returns 401
  const unauthMe = await fetch(`${baseUrl}/api/v1/users/me`);
  assert.equal(unauthMe.status, 401);

  // 6. /me with Bearer token returns user
  const meRes = await fetch(`${baseUrl}/api/v1/users/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.data.user.email, "yash@acme.com");

  // 7. Refresh access token
  const refreshRes = await fetch(`${baseUrl}/api/v1/users/refresh-token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  });
  assert.equal(refreshRes.status, 200);
  const refreshed = await refreshRes.json();
  assert.ok(refreshed.data.accessToken);

  // 8. Logout
  const logoutRes = await fetch(`${baseUrl}/api/v1/users/logout`, {
    method: "POST",
    headers: { authorization: `Bearer ${refreshed.data.accessToken}` },
  });
  assert.equal(logoutRes.status, 200);
});
