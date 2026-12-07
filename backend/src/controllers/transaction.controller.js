import { PAGINATION_DEFAULTS } from "../constants.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { buildTransactionsCsv } from "../utils/csvExport.js";

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseDateParam(raw, label) {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError(400, `Invalid "${label}" date parameter`);
  }
  return parsed;
}

function buildTransactionFilter(query) {
  const filter = {};
  if (query.status && query.status !== "all") {
    filter.status = String(query.status).trim().toLowerCase();
  }
  if (query.type && query.type !== "all") {
    filter.type = String(query.type).trim().toLowerCase();
  }
  if (query.accountId) {
    filter.accountId = String(query.accountId).trim();
  }
  if (query.from || query.to) {
    filter.createdAt = {};
    if (query.from) filter.createdAt.$gte = parseDateParam(query.from, "from");
    if (query.to) filter.createdAt.$lte = parseDateParam(query.to, "to");
  }
  if (query.search && String(query.search).trim()) {
    const regex = new RegExp(escapeRegex(String(query.search).trim()), "i");
    filter.$or = [{ eventId: regex }, { description: regex }];
  }
  return filter;
}

/**
 * GET /api/v1/transactions
 */
export const listTransactions = asyncHandler(async (req, res) => {
  const { LedgerEntry } = req.tenantContext.models;
  const filter = buildTransactionFilter(req.query);

  const page = Math.max(
    1,
    parseInt(req.query.page, 10) || PAGINATION_DEFAULTS.PAGE
  );
  const limit = Math.min(
    PAGINATION_DEFAULTS.MAX_LIMIT,
    Math.max(1, parseInt(req.query.limit, 10) || PAGINATION_DEFAULTS.LIMIT)
  );
  const skip = (page - 1) * limit;

  const [items, total, summaryAgg] = await Promise.all([
    LedgerEntry.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    LedgerEntry.countDocuments(filter),
    LedgerEntry.aggregate([
      { $match: filter },
      {
        $group: {
          _id: null,
          totalCount: { $sum: 1 },
          completedCount: {
            $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
          },
          completedVolumeMinor: {
            $sum: {
              $cond: [{ $eq: ["$status", "completed"] }, "$amountMinor", 0],
            },
          },
        },
      },
    ]),
  ]);

  const stats = summaryAgg[0] || {
    totalCount: 0,
    completedCount: 0,
    completedVolumeMinor: 0,
  };
  const successRate =
    stats.totalCount > 0
      ? Number(((stats.completedCount / stats.totalCount) * 100).toFixed(1))
      : 0;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        transactions: items,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit)),
        },
        summary: {
          totalTransactions: stats.totalCount,
          successfulVolumeMinor: stats.completedVolumeMinor,
          successRate,
        },
      },
      "Transactions fetched"
    )
  );
});

/**
 * GET /api/v1/transactions/export
 */
export const exportTransactionsCsv = asyncHandler(async (req, res) => {
  const { LedgerEntry } = req.tenantContext.models;
  const filter = buildTransactionFilter(req.query);
  const rows = await LedgerEntry.find(filter)
    .sort({ createdAt: -1 })
    .limit(5000)
    .lean();

  const csv = buildTransactionsCsv(rows);
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="ledgerguard-${req.tenantId}-transactions.csv"`
  );
  return res.status(200).send(csv);
});
