import jwt from "jsonwebtoken";
import {
  ACCESS_COOKIE_OPTIONS,
  REFRESH_COOKIE_OPTIONS,
  USER_ROLES,
} from "../constants.js";
import { createTenant } from "../db/databaseClient.js";
import { recordSecurityEvent } from "../models/securityEvent.model.js";
import { getTenantMetaModel } from "../models/tenantMeta.model.js";
import { getUserModel } from "../models/user.model.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

function toTenantSlug(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function generateAccessAndRefreshTokens(user) {
  const accessToken = user.generateAccessToken();
  const refreshToken = user.generateRefreshToken();
  user.refreshToken = refreshToken;
  await user.save({ validateBeforeSave: false });
  return { accessToken, refreshToken };
}

/**
 * POST /api/v1/users/register
 * Registers a user and provisions/links their tenant in SnehaSaha-1906's master DB.
 */
export const registerUser = asyncHandler(async (req, res) => {
  const { fullName, email, username, password, orgName, tenantId, role } = req.body;

  if (
    [fullName, email, password].some(
      (field) => typeof field !== "string" || field.trim() === ""
    )
  ) {
    throw new ApiError(400, "fullName, email, and password are required");
  }

  const resolvedTenantId = toTenantSlug(tenantId || orgName);
  if (!resolvedTenantId) {
    throw new ApiError(400, "tenantId or orgName is required");
  }

  const normalizedEmail = email.trim().toLowerCase();
  const User = await getUserModel();

  const conflictQuery = username
    ? { $or: [{ email: normalizedEmail }, { username: username.trim().toLowerCase() }] }
    : { email: normalizedEmail };

  const existingUser = await User.findOne(conflictQuery);
  if (existingUser) {
    throw new ApiError(409, "User with this email or username already exists");
  }

  const resolvedOrgName = (orgName || resolvedTenantId).trim();
  await createTenant(resolvedTenantId, resolvedOrgName);

  const TenantMeta = await getTenantMetaModel();
  await TenantMeta.findOneAndUpdate(
    { tenantId: resolvedTenantId },
    {
      $setOnInsert: {
        tenantId: resolvedTenantId,
        name: resolvedOrgName,
        email: normalizedEmail,
        status: "active",
      },
    },
    { upsert: true, new: true }
  );

  const assignedRole =
    role === USER_ROLES.ADMIN ? USER_ROLES.ADMIN : USER_ROLES.COMPANY;

  const user = await User.create({
    fullName: fullName.trim(),
    email: normalizedEmail,
    ...(username ? { username: username.trim().toLowerCase() } : {}),
    password,
    tenantId: resolvedTenantId,
    role: assignedRole,
  });

  const { accessToken, refreshToken } = await generateAccessAndRefreshTokens(user);
  const safeUser = user.toSafeObject();

  return res
    .status(201)
    .cookie("accessToken", accessToken, ACCESS_COOKIE_OPTIONS)
    .cookie("refreshToken", refreshToken, REFRESH_COOKIE_OPTIONS)
    .json(
      new ApiResponse(
        201,
        { user: safeUser, accessToken, refreshToken },
        "User registered successfully"
      )
    );
});

/**
 * POST /api/v1/users/login
 */
export const loginUser = asyncHandler(async (req, res) => {
  const { email, password, loginType } = req.body;
  if (!email || !password) {
    throw new ApiError(400, "Email and password are required");
  }

  const User = await getUserModel();
  const user = await User.findOne({ email: email.trim().toLowerCase() });
  if (!user || !user.isActive) {
    throw new ApiError(404, "User does not exist");
  }

  const isPasswordValid = await user.isPasswordCorrect(password);
  if (!isPasswordValid) {
    await recordSecurityEvent({
      tenantId: user.tenantId,
      actorUserId: user._id,
      type: "login_failed",
      title: "Failed login attempt",
      description: `Invalid password for ${user.email}`,
      ipAddress: req.ip || "",
    });
    throw new ApiError(401, "Invalid credentials");
  }

  if (loginType === USER_ROLES.ADMIN && user.role !== USER_ROLES.ADMIN) {
    throw new ApiError(403, "Admin login requires an admin account");
  }

  user.lastLoginAt = new Date();
  const { accessToken, refreshToken } = await generateAccessAndRefreshTokens(user);
  const safeUser = user.toSafeObject();

  await recordSecurityEvent({
    tenantId: user.tenantId,
    actorUserId: user._id,
    type: "login_success",
    title: `Successful ${user.role} login`,
    description: `${user.fullName} signed in`,
    ipAddress: req.ip || "",
  });

  return res
    .status(200)
    .cookie("accessToken", accessToken, ACCESS_COOKIE_OPTIONS)
    .cookie("refreshToken", refreshToken, REFRESH_COOKIE_OPTIONS)
    .json(
      new ApiResponse(
        200,
        { user: safeUser, accessToken, refreshToken },
        "User logged in successfully"
      )
    );
});

/**
 * POST /api/v1/users/logout (protected)
 */
export const logoutUser = asyncHandler(async (req, res) => {
  const User = await getUserModel();
  await User.findByIdAndUpdate(req.user._id, { $unset: { refreshToken: 1 } });

  return res
    .status(200)
    .clearCookie("accessToken", ACCESS_COOKIE_OPTIONS)
    .clearCookie("refreshToken", REFRESH_COOKIE_OPTIONS)
    .json(new ApiResponse(200, {}, "User logged out"));
});

/**
 * POST /api/v1/users/refresh-token
 */
export const refreshAccessToken = asyncHandler(async (req, res) => {
  const incoming = req.cookies?.refreshToken || req.body?.refreshToken;
  if (!incoming) {
    throw new ApiError(401, "Unauthorized request: missing refresh token");
  }

  let decoded;
  try {
    decoded = jwt.verify(incoming, process.env.REFRESH_TOKEN_SECRET);
  } catch {
    throw new ApiError(401, "Invalid or expired refresh token");
  }

  const User = await getUserModel();
  const user = await User.findById(decoded._id);
  if (!user || !user.isActive || incoming !== user.refreshToken) {
    throw new ApiError(401, "Refresh token is expired or already used");
  }

  const { accessToken, refreshToken } = await generateAccessAndRefreshTokens(user);

  return res
    .status(200)
    .cookie("accessToken", accessToken, ACCESS_COOKIE_OPTIONS)
    .cookie("refreshToken", refreshToken, REFRESH_COOKIE_OPTIONS)
    .json(
      new ApiResponse(
        200,
        { accessToken, refreshToken },
        "Access token refreshed"
      )
    );
});

/**
 * GET /api/v1/users/me (protected)
 */
export const getCurrentUser = asyncHandler(async (req, res) => {
  return res
    .status(200)
    .json(new ApiResponse(200, { user: req.user }, "Current user fetched"));
});
