import crypto from "node:crypto";
import { getDatabaseHealth } from "../db/databaseClient.js";
import { getApiKeyModel } from "../models/apiKey.model.js";
import {
  getSecurityEventModel,
  recordSecurityEvent,
} from "../models/securityEvent.model.js";
import { getTenantMetaModel } from "../models/tenantMeta.model.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/**
 * GET /api/v1/security/status
 */
export const getSecurityStatus = asyncHandler(async (req, res) => {
  const [TenantMeta, ApiKey, dbHealth] = await Promise.all([
    getTenantMetaModel(),
    getApiKeyModel(),
    getDatabaseHealth(),
  ]);

  const [meta, activeKeys] = await Promise.all([
    TenantMeta.findOne({ tenantId: req.tenantId }).lean(),
    ApiKey.countDocuments({ tenantId: req.tenantId, status: "active" }),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        checks: {
          jwtAuthentication: "Operational",
          rsaSignatureVerification: meta?.requireRsaSignature
            ? "Verified"
            : "Optional",
          databaseIsolation: dbHealth.masterDbConnected
            ? "Protected"
            : "Disconnected",
          redisDistributedLocks: "Configured",
        },
        settings: {
          requireRsaSignature: Boolean(meta?.requireRsaSignature),
          idempotencyEnabled: meta?.idempotencyEnabled ?? true,
          rateLimitEnabled: meta?.rateLimitEnabled ?? true,
        },
        activeApiKeys: activeKeys,
        openTenantConnections: dbHealth.openTenantConnections,
      },
      "Security status fetched"
    )
  );
});

/**
 * GET /api/v1/security/activity
 */
export const getSecurityActivity = asyncHandler(async (req, res) => {
  const SecurityEvent = await getSecurityEventModel();
  const events = await SecurityEvent.find({ tenantId: req.tenantId })
    .sort({ createdAt: -1 })
    .limit(25)
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { events }, "Security activity fetched"));
});

/**
 * PATCH /api/v1/security/settings
 */
export const updateSecuritySettings = asyncHandler(async (req, res) => {
  const { requireRsaSignature, idempotencyEnabled, rateLimitEnabled } = req.body;
  const updates = {};
  if (typeof requireRsaSignature === "boolean") {
    updates.requireRsaSignature = requireRsaSignature;
  }
  if (typeof idempotencyEnabled === "boolean") {
    updates.idempotencyEnabled = idempotencyEnabled;
  }
  if (typeof rateLimitEnabled === "boolean") {
    updates.rateLimitEnabled = rateLimitEnabled;
  }

  const TenantMeta = await getTenantMetaModel();
  const meta = await TenantMeta.findOneAndUpdate(
    { tenantId: req.tenantId },
    updates,
    { new: true }
  );
  if (!meta) {
    throw new ApiError(404, `Tenant "${req.tenantId}" not found`);
  }

  await recordSecurityEvent({
    tenantId: req.tenantId,
    actorUserId: req.user._id,
    type: "security_settings_updated",
    title: "Security settings updated",
    description: `Updated flags: ${Object.keys(updates).join(", ") || "none"}`,
    ipAddress: req.ip || "",
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        settings: {
          requireRsaSignature: meta.requireRsaSignature,
          idempotencyEnabled: meta.idempotencyEnabled,
          rateLimitEnabled: meta.rateLimitEnabled,
        },
      },
      "Security settings updated"
    )
  );
});

/**
 * GET /api/v1/security/api-keys
 */
export const listApiKeys = asyncHandler(async (req, res) => {
  const ApiKey = await getApiKeyModel();
  const keys = await ApiKey.find({ tenantId: req.tenantId })
    .select("-publicKeyPem")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, { keys }, "API keys fetched"));
});

/**
 * POST /api/v1/security/api-keys
 * Registers an RSA public key (or generates an RSA-2048 keypair and returns the private key once).
 */
export const createApiKey = asyncHandler(async (req, res) => {
  const { label = "Production API Key", publicKeyPem } = req.body;

  let resolvedPublicPem = publicKeyPem;
  let oneTimePrivateKeyPem = null;

  if (!resolvedPublicPem) {
    const pair = crypto.generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    resolvedPublicPem = pair.publicKey;
    oneTimePrivateKeyPem = pair.privateKey;
  }

  const keyId = `lgk_${crypto.randomBytes(6).toString("hex")}`;
  const ApiKey = await getApiKeyModel();
  const key = await ApiKey.create({
    tenantId: req.tenantId,
    keyId,
    label: String(label).trim(),
    publicKeyPem: resolvedPublicPem,
  });

  await recordSecurityEvent({
    tenantId: req.tenantId,
    actorUserId: req.user._id,
    type: "api_key_created",
    title: "API key created",
    description: `Key ${keyId} (${key.label}) created`,
    ipAddress: req.ip || "",
  });

  return res.status(201).json(
    new ApiResponse(
      201,
      {
        key: {
          keyId: key.keyId,
          label: key.label,
          status: key.status,
          createdAt: key.createdAt,
        },
        ...(oneTimePrivateKeyPem ? { privateKeyPem: oneTimePrivateKeyPem } : {}),
      },
      "API key created"
    )
  );
});

/**
 * PATCH /api/v1/security/api-keys/:keyId/revoke
 */
export const revokeApiKey = asyncHandler(async (req, res) => {
  const keyId = String(req.params.keyId || "").trim();
  const ApiKey = await getApiKeyModel();
  const key = await ApiKey.findOneAndUpdate(
    { tenantId: req.tenantId, keyId },
    { status: "revoked" },
    { new: true }
  );
  if (!key) {
    throw new ApiError(404, `API key "${keyId}" not found`);
  }

  await recordSecurityEvent({
    tenantId: req.tenantId,
    actorUserId: req.user._id,
    type: "api_key_revoked",
    title: "API key revoked",
    description: `Key ${keyId} revoked`,
    ipAddress: req.ip || "",
  });

  return res
    .status(200)
    .json(new ApiResponse(200, { key: { keyId: key.keyId, status: key.status } }, "API key revoked"));
});
