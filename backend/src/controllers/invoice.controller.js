import mongoose from "mongoose";
import { DEFAULT_CURRENCY } from "../constants.js";
import { getTenantInvoiceModel } from "../models/invoice.schema.js";
import { chargeAccount } from "../services/billing.service.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/**
 * GET /api/v1/invoices
 * Supports `?tab=all|paid|pending|overdue` matching frontend Billing tabs.
 */
export const listInvoices = asyncHandler(async (req, res) => {
  const Invoice = getTenantInvoiceModel(req.tenantContext.connection);
  const tab = String(req.query.tab || "all").toLowerCase();
  const now = new Date();

  const filter = {};
  if (tab === "paid") {
    filter.status = "Successful";
  } else if (tab === "pending") {
    filter.status = "Pending";
  } else if (tab === "overdue") {
    filter.$or = [
      { status: "Failed" },
      { status: "Pending", dueDate: { $lt: now } },
    ];
  }

  const [invoices, allAgg] = await Promise.all([
    Invoice.find(filter).sort({ createdAt: -1 }).lean(),
    Invoice.aggregate([
      {
        $group: {
          _id: null,
          totalInvoices: { $sum: 1 },
          totalAmountMinor: { $sum: "$amountMinor" },
          paidCount: {
            $sum: { $cond: [{ $eq: ["$status", "Successful"] }, 1, 0] },
          },
          pendingCount: {
            $sum: { $cond: [{ $eq: ["$status", "Pending"] }, 1, 0] },
          },
          overdueCount: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ["$status", "Failed"] },
                    {
                      $and: [
                        { $eq: ["$status", "Pending"] },
                        { $lt: ["$dueDate", now] },
                      ],
                    },
                  ],
                },
                1,
                0,
              ],
            },
          },
          outstandingAmountMinor: {
            $sum: {
              $cond: [{ $ne: ["$status", "Successful"] }, "$amountMinor", 0],
            },
          },
        },
      },
    ]),
  ]);

  const summary = allAgg[0] || {
    totalInvoices: 0,
    totalAmountMinor: 0,
    paidCount: 0,
    pendingCount: 0,
    overdueCount: 0,
    outstandingAmountMinor: 0,
  };

  return res
    .status(200)
    .json(new ApiResponse(200, { invoices, summary }, "Invoices fetched"));
});

/**
 * GET /api/v1/invoices/:invoiceId
 */
export const getInvoice = asyncHandler(async (req, res) => {
  const { invoiceId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(invoiceId)) {
    throw new ApiError(404, `Invoice "${invoiceId}" not found`);
  }

  const Invoice = getTenantInvoiceModel(req.tenantContext.connection);
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) {
    throw new ApiError(404, `Invoice "${invoiceId}" not found`);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { invoice }, "Invoice fetched"));
});

/**
 * POST /api/v1/invoices
 */
export const createInvoice = asyncHandler(async (req, res) => {
  const {
    invoiceNumber,
    accountId,
    companyName,
    amountMinor,
    currency = DEFAULT_CURRENCY,
    dueDate,
    description,
  } = req.body;

  if (!accountId || !mongoose.Types.ObjectId.isValid(accountId)) {
    throw new ApiError(400, "Valid accountId is required");
  }
  if (!companyName || typeof companyName !== "string") {
    throw new ApiError(400, "companyName is required");
  }
  if (!Number.isInteger(amountMinor) || amountMinor < 1) {
    throw new ApiError(400, "amountMinor must be a positive whole number");
  }

  const Invoice = getTenantInvoiceModel(req.tenantContext.connection);
  const { BillingAccount } = req.tenantContext.models;
  const account = await BillingAccount.findById(accountId).lean();
  if (!account) {
    throw new ApiError(404, `Billing account "${accountId}" not found`);
  }

  const number =
    invoiceNumber?.trim() ||
    `INV-${Date.now().toString().slice(-6)}`;

  const invoice = await Invoice.create({
    invoiceNumber: number,
    accountId,
    companyName: companyName.trim(),
    amountMinor,
    currency: String(currency).trim().toUpperCase(),
    dueDate: dueDate ? new Date(dueDate) : new Date(Date.now() + 14 * 86400000),
    description,
  });

  return res
    .status(201)
    .json(new ApiResponse(201, { invoice }, "Invoice created"));
});

/**
 * POST /api/v1/invoices/:invoiceId/pay
 * Pays an invoice atomically using SnehaSaha-1906 `processCharge`.
 */
export const payInvoice = asyncHandler(async (req, res) => {
  const { invoiceId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(invoiceId)) {
    throw new ApiError(404, `Invoice "${invoiceId}" not found`);
  }

  const Invoice = getTenantInvoiceModel(req.tenantContext.connection);
  const invoice = await Invoice.findById(invoiceId);
  if (!invoice) {
    throw new ApiError(404, `Invoice "${invoiceId}" not found`);
  }
  if (invoice.status === "Successful") {
    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          { invoice, duplicate: true },
          "Invoice is already paid"
        )
      );
  }

  const eventId =
    req.body?.eventId ||
    req.headers["idempotency-key"] ||
    `inv_pay_${invoice._id.toString()}`;

  const payment = await chargeAccount({
    tenantId: req.tenantId,
    eventId: String(eventId),
    accountId: invoice.accountId.toString(),
    amountMinor: invoice.amountMinor,
    description: `Payment for invoice ${invoice.invoiceNumber}`,
  });

  invoice.status = "Successful";
  invoice.paidAt = new Date();
  invoice.ledgerEntryId = new mongoose.Types.ObjectId(payment.entryId);
  await invoice.save();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { invoice, payment },
        "Invoice paid successfully"
      )
    );
});
