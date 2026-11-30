import jwt from "jsonwebtoken";
import { USER_ROLES } from "../constants.js";
import { getTenantContext } from "../db/databaseClient.js";
import { getUserModel } from "../models/user.model.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

function extractBearerToken(req) {
  const authHeader = req.headers?.authorization || "";
  if (authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  return req.cookies?.accessToken || null;
}

/**
 * Verifies the JWT access token, loads the user from master DB,
 * and pins `req.tenantId` exclusively from the verified user record.
 */
export const verifyJWT = asyncHandler(async (req, _res, next) => {
  const token = extractBearerToken(req);
  if (!token) {
    throw new ApiError(401, "Unauthorized request: missing access token");
  }

  let decoded;
  try {
    const secret = process.env.ACCESS_TOKEN_SECRET;
    if (!secret) throw new Error("Missing ACCESS_TOKEN_SECRET");
    decoded = jwt.verify(token, secret);
  } catch (err) {
    if (err.message === "Missing ACCESS_TOKEN_SECRET") throw err;
    throw new ApiError(401, "Invalid or expired access token");
  }

  const User = await getUserModel();
  const user = await User.findById(decoded._id).select("-password -refreshToken");
  if (!user || !user.isActive) {
    throw new ApiError(401, "Invalid access token or inactive user");
  }

  req.user = user;
  req.tenantId = user.tenantId;
  next();
});

export const requireAdmin = asyncHandler(async (req, _res, next) => {
  if (!req.user || req.user.role !== USER_ROLES.ADMIN) {
    throw new ApiError(403, "Admin privileges required");
  }
  next();
});

/**
 * Resolves the tenant-isolated database connection and models from SnehaSaha-1906's
 * `getTenantContext(tenantId)`. Refuses unknown or suspended tenants (403).
 */
export const attachTenantContext = asyncHandler(async (req, _res, next) => {
  if (!req.tenantId) {
    throw new ApiError(403, "Tenant context missing from verified identity");
  }
  req.tenantContext = await getTenantContext(req.tenantId);
  next();
});
