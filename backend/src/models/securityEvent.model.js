import mongoose from "mongoose";
import { getMasterModel } from "../db/databaseClient.js";

const securityEventSchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true, lowercase: true, trim: true, index: true },
    actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    type: {
      type: String,
      enum: [
        "login_success",
        "login_failed",
        "api_key_created",
        "api_key_revoked",
        "signature_verified",
        "signature_rejected",
        "tenant_status_changed",
        "security_settings_updated",
      ],
      required: true,
    },
    title: { type: String, required: true },
    description: { type: String, default: "" },
    ipAddress: { type: String, default: "" },
  },
  { timestamps: true }
);

export async function getSecurityEventModel() {
  return getMasterModel("SecurityEvent", securityEventSchema);
}

/** Records a security audit event without breaking request flow if logging fails. */
export async function recordSecurityEvent({
  tenantId,
  actorUserId,
  type,
  title,
  description = "",
  ipAddress = "",
}) {
  try {
    const SecurityEvent = await getSecurityEventModel();
    await SecurityEvent.create({
      tenantId,
      actorUserId,
      type,
      title,
      description,
      ipAddress,
    });
  } catch {
    // Non-blocking audit trail
  }
}
