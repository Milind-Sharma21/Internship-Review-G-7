import crypto from "node:crypto";
import { getApiKeyModel } from "../models/apiKey.model.js";
import { recordSecurityEvent } from "../models/securityEvent.model.js";
import { getTenantMetaModel } from "../models/tenantMeta.model.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";

export function buildSignaturePayload({ timestamp, method, url, body }) {
  const serializedBody =
    typeof body === "string" ? body : JSON.stringify(body || {});
  return `${timestamp}.${method.toUpperCase()}.${url}.${serializedBody}`;
}

export function verifyPayloadSignature({ payload, signatureBase64, publicKeyPem }) {
  return crypto.verify(
    "RSA-SHA256",
    Buffer.from(payload, "utf8"),
    publicKeyPem,
    Buffer.from(signatureBase64, "base64")
  );
}

/**
 * Verifies RSA-SHA256 request signatures (`X-Signature`, `X-Timestamp`, `X-Key-Id`)
 * when required by environment/tenant policy or when `X-Signature` is supplied.
 */
export const verifyRsaSignature = asyncHandler(async (req, _res, next) => {
  const signature = req.headers["x-signature"];
  const timestampRaw = req.headers["x-timestamp"];
  const keyId = req.headers["x-key-id"];

  let required = process.env.REQUIRE_RSA_SIGNATURE === "true";
  if (!required && req.tenantId) {
    try {
      const TenantMeta = await getTenantMetaModel();
      const meta = await TenantMeta.findOne({ tenantId: req.tenantId })
        .select("requireRsaSignature")
        .lean();
      required = Boolean(meta?.requireRsaSignature);
    } catch {
      // Keep env default if master metadata cannot be queried
    }
  }

  if (!required && !signature) {
    return next();
  }

  if (!signature || !timestampRaw || !keyId) {
    throw new ApiError(
      401,
      "Missing RSA signature headers (x-signature, x-timestamp, x-key-id)"
    );
  }

  const timestamp = Number(timestampRaw);
  const windowSec = Number(process.env.SIGNATURE_WINDOW_SECONDS || 300);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(timestamp) || Math.abs(nowSec - timestamp) > windowSec) {
    throw new ApiError(401, "Request signature timestamp expired or invalid");
  }

  const ApiKey = await getApiKeyModel();
  const keyRecord = await ApiKey.findOne({
    tenantId: req.tenantId,
    keyId: String(keyId).trim(),
    status: "active",
  });
  if (!keyRecord) {
    throw new ApiError(401, "Unknown or revoked signing key");
  }

  const payload = buildSignaturePayload({
    timestamp: String(timestampRaw),
    method: req.method,
    url: req.originalUrl,
    body: req.body,
  });

  let valid = false;
  try {
    valid = verifyPayloadSignature({
      payload,
      signatureBase64: String(signature),
      publicKeyPem: keyRecord.publicKeyPem,
    });
  } catch {
    valid = false;
  }

  if (!valid) {
    await recordSecurityEvent({
      tenantId: req.tenantId,
      actorUserId: req.user?._id,
      type: "signature_rejected",
      title: "RSA-256 signature verification failed",
      description: `Rejected request signed with key ${keyId}`,
      ipAddress: req.ip || "",
    });
    throw new ApiError(401, "Invalid RSA-SHA256 request signature");
  }

  keyRecord.lastUsedAt = new Date();
  await keyRecord.save({ validateBeforeSave: false });

  await recordSecurityEvent({
    tenantId: req.tenantId,
    actorUserId: req.user?._id,
    type: "signature_verified",
    title: "Signature verification passed",
    description: `Verified ${req.method} ${req.originalUrl} with key ${keyId}`,
    ipAddress: req.ip || "",
  });

  next();
});
