import { USER_ROLES } from "../constants.js";
import { openTenantCount } from "../db/databaseClient.js";
import { getTenantMetaModel } from "../models/tenantMeta.model.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const RANGE_DAYS = Object.freeze({
  "7D": 7,
  "30D": 30,
  "90D": 90,
});

/**
 * GET /api/v1/analytics/overview?range=7D|30D|90D
 * Aggregates tenant-isolated LedgerEntry and BillingAccount metrics.
 */
export const getAnalyticsOverview = asyncHandler(async (req, res) => {
  const rangeKey = RANGE_DAYS[req.query.range] ? req.query.range : "30D";
  const days = RANGE_DAYS[rangeKey];
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  const { LedgerEntry, BillingAccount } = req.tenantContext.models;
  const TenantMeta = await getTenantMetaModel();

  const [kpiAgg, seriesAgg, accountAgg, activeOrganizations] = await Promise.all([
    LedgerEntry.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: null,
          totalRevenueMinor: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "completed"] },
                    { $eq: ["$type", "charge"] },
                  ],
                },
                "$amountMinor",
                0,
              ],
            },
          },
          successfulPayments: {
            $sum: { $cond: [{ $eq: ["$status", "completed"] }, 1, 0] },
          },
          failedPayments: {
            $sum: { $cond: [{ $eq: ["$status", "failed"] }, 1, 0] },
          },
          pendingPayments: {
            $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
          },
        },
      },
    ]),
    LedgerEntry.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: {
            $dateToString: { format: "%Y-%m-%d", date: "$createdAt" },
          },
          revenueMinor: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ["$status", "completed"] },
                    { $eq: ["$type", "charge"] },
                  ],
                },
                "$amountMinor",
                0,
              ],
            },
          },
          transactions: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    BillingAccount.aggregate([
      {
        $group: {
          _id: null,
          totalBalanceMinor: { $sum: "$balanceMinor" },
          activeAccounts: {
            $sum: { $cond: [{ $eq: ["$status", "active"] }, 1, 0] },
          },
        },
      },
    ]),
    req.user.role === USER_ROLES.ADMIN
      ? TenantMeta.countDocuments({ status: "active" })
      : Promise.resolve(1),
  ]);

  const kpis = kpiAgg[0] || {
    totalRevenueMinor: 0,
    successfulPayments: 0,
    failedPayments: 0,
    pendingPayments: 0,
  };
  const accountsSummary = accountAgg[0] || {
    totalBalanceMinor: 0,
    activeAccounts: 0,
  };

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        range: rangeKey,
        kpis: {
          ...kpis,
          activeOrganizations,
          openTenantConnections: await openTenantCount(),
          ...accountsSummary,
        },
        revenueSeries: seriesAgg.map((bucket) => ({
          date: bucket._id,
          revenueMinor: bucket.revenueMinor,
          transactions: bucket.transactions,
        })),
      },
      "Analytics overview fetched"
    )
  );
});
