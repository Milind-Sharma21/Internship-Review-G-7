import { Schema, InferSchemaType } from "mongoose";

export const ledgerEntrySchema = new Schema(
  {
    eventId: { type: String, required: true, unique: true },
    accountId: {
      type: Schema.Types.ObjectId,
      ref: "BillingAccount",
      required: true,
      index: true,
    },
    type: { type: String, enum: ["charge", "refund", "credit"], required: true },
    amountMinor: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "amountMinor must be a whole number",
      },
    },
    currency: { type: String, default: "INR" },
    status: {
      type: String,
      enum: ["pending", "completed", "failed", "rolled_back"],
      default: "completed",
    },
    description: { type: String },
  },
  { timestamps: true }
);

// For the ledger summary: completed entries in a date range.
ledgerEntrySchema.index({ accountId: 1, status: 1, createdAt: 1 }); // one account
ledgerEntrySchema.index({ status: 1, createdAt: 1 }); // all accounts

export type LedgerEntryDoc = InferSchemaType<typeof ledgerEntrySchema>;