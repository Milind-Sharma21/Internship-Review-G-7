export const MASTER_DB_NAME = "ledgerguard_master";

export const USER_ROLES = Object.freeze({
  ADMIN: "admin",
  COMPANY: "company",
});

export const TENANT_PLANS = Object.freeze(["Starter", "Business", "Enterprise"]);
export const TENANT_STATUSES = Object.freeze(["active", "suspended"]);

export const DEFAULT_CURRENCY = "INR";
export const PAGINATION_DEFAULTS = Object.freeze({
  PAGE: 1,
  LIMIT: 10,
  MAX_LIMIT: 100,
});

export const isProduction = process.env.NODE_ENV === "production";

export const ACCESS_COOKIE_OPTIONS = Object.freeze({
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  maxAge: 15 * 60 * 1000, // 15 minutes
});

export const REFRESH_COOKIE_OPTIONS = Object.freeze({
  httpOnly: true,
  secure: isProduction,
  sameSite: isProduction ? "none" : "lax",
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
});
