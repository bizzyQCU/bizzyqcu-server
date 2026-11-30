import { z } from "zod";
import { AUDIT_ACTIONS } from "../../utils/audit";
import { paginationSchema } from "../../utils/pagination";
import { hasValidDateRange, optionalDateQuery } from "../../utils/queryFilters";

/**
 * Castro & Duay's complaint, audit log, and transaction monitoring validation schemas.
 *
 * Review schemas from Guades are re-exported for backwards compatibility.
 */
export {
  reviewUserVerificationSchema,
  reviewProductApprovalSchema,
} from "./verification.validation";

const optionalBlankToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  schema
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" ? undefined : v));

const RESERVED_AUDIT_ACTIONS = new Set<string>(Object.values(AUDIT_ACTIONS));

export const COMPLAINT_STATUSES = [
  "OPEN",
  "UNDER_REVIEW",
  "RESOLVED",
  "DISMISSED",
] as const;

export const createComplaintSchema = z.object({
  body: z.object({
    orderId: z.string().uuid("Invalid order ID").optional(),
    subject: z
      .string()
      .trim()
      .min(5, "Subject must be at least 5 characters")
      .max(150, "Subject must be at most 150 characters"),
    description: z
      .string()
      .trim()
      .min(10, "Description must be at least 10 characters")
      .max(2000, "Description must be at most 2000 characters"),
    evidenceUrls: z
      .array(z.string().url("Evidence URL must be a valid URL"))
      .max(10, "Maximum of 10 evidence URLs allowed")
      .default([]),
  }),
});

export const getComplaintsQuerySchema = z.object({
  query: paginationSchema
    .extend({
      status: optionalBlankToUndefined(z.enum(COMPLAINT_STATUSES)),
      orderId: optionalBlankToUndefined(z.string().uuid("Invalid order ID")),
      complainantId: optionalBlankToUndefined(z.string().uuid("Invalid complainant ID")),
      search: optionalBlankToUndefined(z.string().trim()),
      from: optionalDateQuery,
      to: optionalDateQuery,
      sort: z.enum(["newest", "oldest"]).default("newest"),
    })
    .refine((q) => hasValidDateRange(q.from, q.to), {
      message: "Start date cannot be after end date",
      path: ["from"],
    }),
});

export const getComplaintByIdSchema = z.object({
  params: z.object({
    complaintId: z.string().uuid("Invalid complaint ID"),
  }),
});

export const resolveComplaintSchema = z.object({
  params: z.object({
    complaintId: z.string().uuid("Invalid complaint ID"),
  }),
  body: z.object({
    status: z.enum(["UNDER_REVIEW", "RESOLVED", "DISMISSED"]),
    adminResolutionNote: z
      .string()
      .trim()
      .min(5, "Resolution note must be at least 5 characters")
      .max(1000, "Resolution note must be at most 1000 characters"),
  }),
});

export const getAuditLogsQuerySchema = z.object({
  query: paginationSchema
    .extend({
      subsystem: optionalBlankToUndefined(
        z.enum(["AUTH", "MARKETPLACE", "ORDERS", "ADMIN"])
      ),
      action: optionalBlankToUndefined(z.string().trim()),
      search: optionalBlankToUndefined(z.string().trim()),
      actorId: optionalBlankToUndefined(z.string().uuid("Invalid actor ID")),
      from: optionalDateQuery,
      to: optionalDateQuery,
      sort: z.enum(["newest", "oldest"]).default("newest"),
    })
    .refine((q) => hasValidDateRange(q.from, q.to), {
      message: "Start date cannot be after end date",
      path: ["from"],
    }),
});

export const createAuditLogSchema = z.object({
  body: z.object({
    subsystem: z.enum(["AUTH", "MARKETPLACE", "ORDERS", "ADMIN"]),
    action: z
      .string()
      .trim()
      .min(2, "Action must be at least 2 characters")
      .max(100)
      .refine(
        (val) => !RESERVED_AUDIT_ACTIONS.has(val.toUpperCase()),
        "System audit action names are reserved for server-side transactions."
      ),
    targetId: optionalBlankToUndefined(z.string().trim()),
    details: z.record(z.string(), z.any()).optional(),
  }),
});

export const getTransactionLogsQuerySchema = z.object({
  query: paginationSchema
    .extend({
      status: optionalBlankToUndefined(
        z.enum(["PENDING", "PAID", "FAILED", "CANCELLED"])
      ),
      method: optionalBlankToUndefined(z.enum(["CASH", "GCASH_PAYMONGO"])),
      orderId: optionalBlankToUndefined(z.string().uuid("Invalid order ID")),
      search: optionalBlankToUndefined(z.string().trim()),
      from: optionalDateQuery,
      to: optionalDateQuery,
      minAmount: z.coerce.number().nonnegative().optional(),
      maxAmount: z.coerce.number().nonnegative().optional(),
      sort: z.enum(["newest", "oldest", "amount_desc", "amount_asc"]).default("newest"),
    })
    .refine((q) => hasValidDateRange(q.from, q.to), {
      message: "Start date cannot be after end date",
      path: ["from"],
    })
    .refine(
      (q) => q.minAmount === undefined || q.maxAmount === undefined || q.minAmount <= q.maxAmount,
      { message: "minAmount cannot exceed maxAmount", path: ["minAmount"] }
    ),
});

export const getTransactionByIdSchema = z.object({
  params: z.object({
    transactionId: z.string().uuid("Invalid transaction ID"),
  }),
});

export type CreateComplaintInput = z.infer<typeof createComplaintSchema>["body"];
export type GetComplaintsQuery = z.infer<typeof getComplaintsQuerySchema>["query"];
export type ResolveComplaintInput = z.infer<typeof resolveComplaintSchema>["body"];
export type GetAuditLogsQuery = z.infer<typeof getAuditLogsQuerySchema>["query"];
export type CreateAuditLogInput = z.infer<typeof createAuditLogSchema>["body"];
export type GetTransactionLogsQuery = z.infer<typeof getTransactionLogsQuerySchema>["query"];
