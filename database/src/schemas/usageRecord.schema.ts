import { Schema, InferSchemaType } from "mongoose";

export const usageRecordSchema = new Schema({
  accountId: {
    type: Schema.Types.ObjectId,
    ref: "BillingAccount",
    required: true,
  },
  resource: { type: String, required: true, trim: true, lowercase: true },
  quantity: { type: Number, required: true, min: 0 },
  unitCostMinor: {
    type: Number,
    required: true,
    min: 0,
    validate: {
      validator: Number.isInteger,
      message: "unitCostMinor must be a whole number",
    },
  },
  totalCostMinor: {
    type: Number,
    required: true,
    min: 0,
    validate: {
      validator: Number.isInteger,
      message: "totalCostMinor must be a whole number",
    },
  },
  recordedAt: { type: Date, default: Date.now },
});

// One index for each way the analytics functions search the data.
usageRecordSchema.index({ recordedAt: 1, resource: 1 }); // all accounts, one date range
usageRecordSchema.index({ accountId: 1, recordedAt: 1 }); // one account, one date range
usageRecordSchema.index({ resource: 1, recordedAt: 1 }); // one resource, one date range

export type UsageRecordDoc = InferSchemaType<typeof usageRecordSchema>;