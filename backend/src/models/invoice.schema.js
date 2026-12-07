import { DEFAULT_CURRENCY } from "../constants.js";

/**
 * Returns the Invoice model bound strictly to the given tenant's isolated Mongoose connection.
 * Uses `connection.base.Schema` so schema instances always belong to `database`'s Mongoose version.
 */
export function getTenantInvoiceModel(connection) {
  if (connection.models?.Invoice) {
    return connection.models.Invoice;
  }

  const SchemaCtor = connection.base.Schema;
  const invoiceSchema = new SchemaCtor(
    {
      invoiceNumber: { type: String, required: true, unique: true, trim: true },
      accountId: {
        type: SchemaCtor.Types.ObjectId,
        ref: "BillingAccount",
        required: true,
        index: true,
      },
      companyName: { type: String, required: true, trim: true },
      amountMinor: {
        type: Number,
        required: true,
        min: 1,
        validate: {
          validator: Number.isInteger,
          message: "amountMinor must be a whole number",
        },
      },
      currency: { type: String, default: DEFAULT_CURRENCY },
      status: {
        type: String,
        enum: ["Successful", "Pending", "Failed"],
        default: "Pending",
        index: true,
      },
      dueDate: { type: Date, required: true },
      paidAt: { type: Date },
      ledgerEntryId: { type: SchemaCtor.Types.ObjectId, ref: "LedgerEntry" },
      description: { type: String, trim: true },
    },
    { timestamps: true }
  );

  return connection.model("Invoice", invoiceSchema);
}
