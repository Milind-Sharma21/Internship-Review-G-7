import { TENANT_PLANS, TENANT_STATUSES, USER_ROLES } from "../constants.js";
import {
  createTenant,
  openTenantCount,
  setTenantStatus,
} from "../db/databaseClient.js";
import { recordSecurityEvent } from "../models/securityEvent.model.js";
import { getTenantMetaModel } from "../models/tenantMeta.model.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiRespons.js";
import { asyncHandler } from "../utils/asyncHandler.js";

/**
 * GET /api/v1/tenants
 * Admins see all organizations; company users see only their own tenant.
 */
export const listTenants = asyncHandler(async (req, res) => {
  const TenantMeta = await getTenantMetaModel();
  const filter =
    req.user.role === USER_ROLES.ADMIN ? {} : { tenantId: req.tenantId };
  const tenants = await TenantMeta.find(filter).sort({ createdAt: -1 }).lean();

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { tenants, openConnections: await openTenantCount() },
        "Tenants fetched successfully"
      )
    );
});

/**
 * GET /api/v1/tenants/current
 */
export const getCurrentTenant = asyncHandler(async (req, res) => {
  const TenantMeta = await getTenantMetaModel();
  const tenant = await TenantMeta.findOne({ tenantId: req.tenantId }).lean();
  if (!tenant) {
    throw new ApiError(404, `Tenant "${req.tenantId}" metadata not found`);
  }
  return res
    .status(200)
    .json(new ApiResponse(200, { tenant }, "Current tenant fetched"));
});

/**
 * POST /api/v1/tenants (admin only)
 */
export const provisionTenant = asyncHandler(async (req, res) => {
  const { tenantId, name, email, plan, dbUri, customerCount } = req.body;
  if (!tenantId || !name) {
    throw new ApiError(400, "tenantId and name are required");
  }
  if (plan && !TENANT_PLANS.includes(plan)) {
    throw new ApiError(400, `plan must be one of: ${TENANT_PLANS.join(", ")}`);
  }

  const normalizedId = tenantId.trim().toLowerCase();
  const tenantRecord = await createTenant(normalizedId, name.trim(), dbUri);

  const TenantMeta = await getTenantMetaModel();
  const meta = await TenantMeta.findOneAndUpdate(
    { tenantId: normalizedId },
    {
      $setOnInsert: {
        tenantId: normalizedId,
        name: name.trim(),
        email: (email || "").trim().toLowerCase(),
        plan: plan || "Starter",
        status: tenantRecord.status || "active",
        customerCount: Number(customerCount) || 0,
      },
    },
    { upsert: true, new: true }
  );

  return res
    .status(201)
    .json(
      new ApiResponse(201, { tenant: meta }, "Tenant provisioned successfully")
    );
});

/**
 * PATCH /api/v1/tenants/:tenantId/status (admin only)
 * Calls SnehaSaha-1906 `setTenantStatus` so suspended tenants lose their DB connection immediately.
 */
export const updateTenantStatus = asyncHandler(async (req, res) => {
  const targetId = req.params.tenantId.trim().toLowerCase();
  const { status } = req.body;

  if (!TENANT_STATUSES.includes(status)) {
    throw new ApiError(400, 'status must be "active" or "suspended"');
  }

  const updated = await setTenantStatus(targetId, status);
  const TenantMeta = await getTenantMetaModel();
  const meta = await TenantMeta.findOneAndUpdate(
    { tenantId: targetId },
    { status },
    { new: true }
  );

  await recordSecurityEvent({
    tenantId: targetId,
    actorUserId: req.user._id,
    type: "tenant_status_changed",
    title: `Tenant ${status}`,
    description: `Admin ${req.user.email} set tenant "${targetId}" to ${status}`,
    ipAddress: req.ip || "",
  });

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { tenant: meta || updated },
        `Tenant status updated to ${status}`
      )
    );
});

/**
 * PATCH /api/v1/tenants/current
 */
export const updateCurrentTenant = asyncHandler(async (req, res) => {
  const { name, email, plan, customerCount } = req.body;
  if (plan && !TENANT_PLANS.includes(plan)) {
    throw new ApiError(400, `plan must be one of: ${TENANT_PLANS.join(", ")}`);
  }

  const updates = {};
  if (typeof name === "string" && name.trim()) updates.name = name.trim();
  if (typeof email === "string") updates.email = email.trim().toLowerCase();
  if (plan) updates.plan = plan;
  if (Number.isInteger(customerCount) && customerCount >= 0) {
    updates.customerCount = customerCount;
  }

  const TenantMeta = await getTenantMetaModel();
  const tenant = await TenantMeta.findOneAndUpdate(
    { tenantId: req.tenantId },
    updates,
    { new: true }
  );
  if (!tenant) {
    throw new ApiError(404, `Tenant "${req.tenantId}" not found`);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { tenant }, "Organization updated"));
});
