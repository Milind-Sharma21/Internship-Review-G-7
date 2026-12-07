import mongoose from "mongoose";
import { TENANT_PLANS, TENANT_STATUSES } from "../constants.js";
import { getMasterModel } from "../db/databaseClient.js";

const tenantMetaSchema = new mongoose.Schema(
  {
    tenantId: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    name: { type: String, required: true, trim: true },
    email: { type: String, trim: true, lowercase: true, default: "" },
    plan: { type: String, enum: TENANT_PLANS, default: "Starter" },
    status: { type: String, enum: TENANT_STATUSES, default: "active" },
    customerCount: { type: Number, default: 0, min: 0 },
    requireRsaSignature: { type: Boolean, default: false },
    idempotencyEnabled: { type: Boolean, default: true },
    rateLimitEnabled: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export async function getTenantMetaModel() {
  return getMasterModel("TenantMeta", tenantMetaSchema);
}
