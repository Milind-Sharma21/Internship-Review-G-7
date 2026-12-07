import mongoose from "mongoose";
import { getMasterModel } from "../db/databaseClient.js";

const apiKeySchema = new mongoose.Schema(
  {
    tenantId: { type: String, required: true, lowercase: true, trim: true, index: true },
    keyId: { type: String, required: true, unique: true, trim: true },
    label: { type: String, required: true, trim: true },
    publicKeyPem: { type: String, required: true },
    status: { type: String, enum: ["active", "revoked"], default: "active" },
    lastUsedAt: { type: Date },
  },
  { timestamps: true }
);

export async function getApiKeyModel() {
  return getMasterModel("ApiKey", apiKeySchema);
}
