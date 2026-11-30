import mongoose from "mongoose";
import { MASTER_DB_NAME } from "../constants.js";

let dbModulePromise = null;
let dbModuleOverride = null;
let masterAppConnection = null;

/**
 * Lazily loads the unmodified database module from SnehaSaha-1906 (`database/src/index.ts`).
 */
export async function getDbModule() {
  if (dbModuleOverride) {
    return dbModuleOverride;
  }
  if (!dbModulePromise) {
    dbModulePromise = import("../../../database/src/index.ts");
  }
  return dbModulePromise;
}

/** Test hook to inject a mock database module without mutating SnehaSaha-1906 code. */
export function setDbModuleOverride(mockModule) {
  dbModuleOverride = mockModule;
}

/**
 * Initializes both the `database` module (master + Redis) and the backend's
 * master-DB connection used for backend-owned collections (User, TenantMeta, ApiKey, SecurityEvent).
 */
export async function initAppDatabase() {
  const db = await getDbModule();
  await db.initDatabase();

  if (!masterAppConnection && process.env.MONGO_URI) {
    masterAppConnection = await mongoose
      .createConnection(process.env.MONGO_URI, {
        dbName: MASTER_DB_NAME,
        maxPoolSize: 10,
      })
      .asPromise();
  }
  return db;
}

/** Closes backend master connection and delegates database + Redis shutdown. */
export async function shutdownAppDatabase() {
  if (masterAppConnection) {
    await masterAppConnection.close().catch(() => undefined);
    masterAppConnection = null;
  }
  if (dbModulePromise || dbModuleOverride) {
    const db = await getDbModule();
    await db.shutdownDatabase();
  }
}

/** Returns the backend's connection to `ledgerguard_master`, connecting lazily if needed. */
export async function getMasterConnection() {
  if (masterAppConnection && masterAppConnection.readyState === 1) {
    return masterAppConnection;
  }
  if (!process.env.MONGO_URI) {
    throw new Error("Missing environment variable: MONGO_URI");
  }
  masterAppConnection = await mongoose
    .createConnection(process.env.MONGO_URI, {
      dbName: MASTER_DB_NAME,
      maxPoolSize: 10,
    })
    .asPromise();
  return masterAppConnection;
}

export function setMasterConnectionOverride(conn) {
  masterAppConnection = conn;
}

export async function getMasterModel(name, schema) {
  if (masterAppConnection?.models?.[name]) {
    return masterAppConnection.models[name];
  }
  const conn = await getMasterConnection();
  return conn.models[name] || conn.model(name, schema);
}

/** Public database API wrappers (all routed through database/src/index.ts). */
export async function getTenantContext(tenantId) {
  const db = await getDbModule();
  return db.getTenantContext(tenantId);
}

export async function createTenant(tenantId, name, dbUri) {
  const db = await getDbModule();
  return db.createTenant(tenantId, name, dbUri);
}

export async function setTenantStatus(tenantId, status) {
  const db = await getDbModule();
  return db.setTenantStatus(tenantId, status);
}

export async function processCharge(input) {
  const db = await getDbModule();
  return db.processCharge(input);
}

export async function recordLedgerEntry(input) {
  const db = await getDbModule();
  return db.recordLedgerEntry(input);
}

export async function withLock(key, fn, options) {
  const db = await getDbModule();
  return db.withLock(key, fn, options);
}

export async function openTenantCount() {
  const db = await getDbModule();
  return db.openTenantCount();
}

export async function getDatabaseHealth() {
  const mongoReady = Boolean(masterAppConnection && masterAppConnection.readyState === 1);
  let openTenants = 0;
  try {
    openTenants = await openTenantCount();
  } catch {
    openTenants = 0;
  }
  return {
    masterDbConnected: mongoReady,
    openTenantConnections: openTenants,
  };
}
