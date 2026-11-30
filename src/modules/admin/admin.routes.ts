import { Router } from "express";
import { AdminController } from "./admin.controller";
import { VerificationController } from "./verification.controller";
import { AnalyticsController } from "./analytics.controller";
import { DisputesController } from "./disputes.controller";
import { ModerationController } from "./moderation.controller";
import { RefundsController } from "../refunds/refunds.controller";
import {
  listRefundsSchema,
  adminResolveSchema,
} from "../refunds/refunds.validation";
import { validate } from "../../middlewares/validate.middleware";
import { requireAuth } from "../../middlewares/auth.middleware";
import { isAdmin } from "../../middlewares/rbac.middleware";

// Guades – Subsystem 4
import {
  listVerificationsSchema,
  reviewUserVerificationSchema,
  reviewSellerVerificationSchema,
  reviewStoreVerificationSchema,
  reviewProductApprovalSchema,
  reviewSellerPaymongoSchema,
} from "./verification.validation";
import {
  salesAnalyticsSchema,
  storesAnalyticsSchema,
  demandAnalyticsSchema,
} from "./analytics.validation";
import {
  listDuplicatesSchema,
  rejectDuplicateSchema,
  reopenDisputeSchema,
} from "./disputes.validation";

// Duay & Castro – Subsystem 4
import {
  createComplaintSchema,
  getComplaintsQuerySchema,
  getComplaintByIdSchema,
  resolveComplaintSchema,
  getAuditLogsQuerySchema,
  createAuditLogSchema,
  getTransactionLogsQuerySchema,
  getTransactionByIdSchema,
} from "./admin.validation";
import {
  listUsersModerationSchema,
  moderateUserSchema,
  listAdminProductsSchema,
  moderateProductSchema,
  deleteAdminProductSchema,
} from "./moderation.validation";

const router = Router();

// Subsystem 4: Requires authenticated session
router.use(requireAuth);

// ---------------------------------------------------------------------------
// Open to all authenticated users (Buyers, Sellers, Admins)
// ---------------------------------------------------------------------------

/** POST /api/v1/admin/complaints - Submit complaint ticket */
router.post(
  "/complaints",
  validate(createComplaintSchema),
  AdminController.createComplaint
);

/** GET /api/v1/admin/complaints/my - View current user's submitted tickets */
router.get(
  "/complaints/my",
  validate(getComplaintsQuerySchema),
  AdminController.getMyComplaints
);

// ---------------------------------------------------------------------------
// Strictly ADMIN-ONLY routes below
// ---------------------------------------------------------------------------
router.use(isAdmin);

// ---------------------------------------------------------------------------
// Phase 2 – Verification queue (Guades)
// GET /verifications?type=user|seller|store|product&page=&limit=
// ---------------------------------------------------------------------------
router.get(
  "/verifications",
  validate(listVerificationsSchema),
  VerificationController.list
);

// ---------------------------------------------------------------------------
// Phase 3 – Review actions (Guades)
// ---------------------------------------------------------------------------
router.patch(
  "/verifications/users/:userId",
  validate(reviewUserVerificationSchema),
  VerificationController.reviewUser
);
router.patch(
  "/verifications/sellers/:sellerProfileId",
  validate(reviewSellerVerificationSchema),
  VerificationController.reviewSeller
);
router.patch(
  "/verifications/sellers/:sellerProfileId/paymongo",
  validate(reviewSellerPaymongoSchema),
  VerificationController.reviewSellerPaymongo
);
router.patch(
  "/verifications/stores/:storeId",
  validate(reviewStoreVerificationSchema),
  VerificationController.reviewStore
);

router.patch(
  "/verifications/:userId",
  validate(reviewUserVerificationSchema),
  VerificationController.reviewUser
);

router.patch(
  "/products/:productId",
  validate(reviewProductApprovalSchema),
  VerificationController.reviewProduct
);
router.patch(
  "/verifications/products/:productId",
  validate(reviewProductApprovalSchema),
  VerificationController.reviewProduct
);

// ---------------------------------------------------------------------------
// Phase 4 – Analytics (Guades)
// ---------------------------------------------------------------------------
router.get(
  "/analytics/sales",
  validate(salesAnalyticsSchema),
  AnalyticsController.sales
);
router.get(
  "/analytics/stores",
  validate(storesAnalyticsSchema),
  AnalyticsController.stores
);
router.get(
  "/analytics/demand",
  validate(demandAnalyticsSchema),
  AnalyticsController.demand
);

// ---------------------------------------------------------------------------
// Phase 5 – Duplicates & disputes (Guades)
// ---------------------------------------------------------------------------
router.get(
  "/duplicates",
  validate(listDuplicatesSchema),
  DisputesController.listDuplicates
);
router.patch(
  "/duplicates/:userId",
  validate(rejectDuplicateSchema),
  DisputesController.rejectDuplicate
);
router.post(
  "/disputes/:userId/reopen",
  validate(reopenDisputeSchema),
  DisputesController.reopenDispute
);

// ---------------------------------------------------------------------------
// Complaints Management (Duay & Castro)
// ---------------------------------------------------------------------------

/** GET /api/v1/admin/complaints - List all complaints with pagination & filters */
router.get(
  "/complaints",
  validate(getComplaintsQuerySchema),
  AdminController.getComplaints
);

/** GET /api/v1/admin/complaints/:complaintId - View single complaint details */
router.get(
  "/complaints/:complaintId",
  validate(getComplaintByIdSchema),
  AdminController.getComplaintById
);

/** PATCH /api/v1/admin/complaints/:complaintId - Resolve or dismiss complaint */
router.patch(
  "/complaints/:complaintId",
  validate(resolveComplaintSchema),
  AdminController.resolveComplaint
);

// ---------------------------------------------------------------------------
// Refunds Management (Phase 7)
// ---------------------------------------------------------------------------

/** GET /api/v1/admin/refunds - List all refund requests */
router.get(
  "/refunds",
  validate(listRefundsSchema),
  RefundsController.listAdmin
);

/** PATCH /api/v1/admin/refunds/:id/resolve - Approve/process or reject refund request */
router.patch(
  "/refunds/:id/resolve",
  validate(adminResolveSchema),
  RefundsController.adminResolve
);

// ---------------------------------------------------------------------------
// System Activity & Audit Logs (Duay & Castro)
// ---------------------------------------------------------------------------

/** GET /api/v1/admin/audit-logs - View audit trail with pagination and filters */
router.get(
  "/audit-logs",
  validate(getAuditLogsQuerySchema),
  AdminController.getAuditLogs
);

/** POST /api/v1/admin/audit-logs - Record manual administrative activity entry */
router.post(
  "/audit-logs",
  validate(createAuditLogSchema),
  AdminController.recordAuditLog
);

// ---------------------------------------------------------------------------
// Transaction Monitoring Logs (Duay & Castro)
// ---------------------------------------------------------------------------

/** GET /api/v1/admin/transactions - View PayMongo split payments & cash logs */
router.get(
  "/transactions",
  validate(getTransactionLogsQuerySchema),
  AdminController.getTransactionLogs
);

/** GET /api/v1/admin/transactions/:transactionId - Inspect single transaction with webhook payload */
router.get(
  "/transactions/:transactionId",
  validate(getTransactionByIdSchema),
  AdminController.getTransactionById
);

// ---------------------------------------------------------------------------
// User Moderation (Ban, Kick, Restrict, Mute) & Product Controls
// ---------------------------------------------------------------------------

/** GET /api/v1/admin/users - List buyers & sellers with moderation status */
router.get(
  "/users",
  validate(listUsersModerationSchema),
  ModerationController.listUsers
);

/** POST /api/v1/admin/users/:userId/moderate - Ban/Unban, Kick, Restrict/Unrestrict, Mute/Unmute */
router.post(
  "/users/:userId/moderate",
  validate(moderateUserSchema),
  ModerationController.moderateUser
);

/** GET /api/v1/admin/products - List all non-deleted products across all approval statuses */
router.get(
  "/products",
  validate(listAdminProductsSchema),
  ModerationController.listProducts
);

/** PATCH /api/v1/admin/products/:productId/moderate - Review/approve/reject/takedown any product */
router.patch(
  "/products/:productId/moderate",
  validate(moderateProductSchema),
  ModerationController.moderateProduct
);

/** DELETE /api/v1/admin/products/:productId - Admin delete product with audit log */
router.delete(
  "/products/:productId",
  validate(deleteAdminProductSchema),
  ModerationController.deleteProduct
);

export default router;
