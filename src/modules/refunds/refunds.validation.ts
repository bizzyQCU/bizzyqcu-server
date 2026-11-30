import { z } from "zod";
import { hasValidDateRange, optionalBlankString, optionalDateQuery } from "../../utils/queryFilters";

export const REFUND_REASON_CATEGORIES = [
  "ITEM_NOT_RECEIVED",
  "DAMAGED_OR_DEFECTIVE",
  "WRONG_ITEM",
  "MISSING_ITEMS",
  "QUALITY_NOT_AS_DESCRIBED",
  "OVERCHARGED",
  "OTHER",
] as const;

export const createRefundSchema = z.object({
  params: z.object({ id: z.string().uuid("Invalid order ID") }),
  body: z
    .object({
      type: z.enum(["FULL", "PARTIAL"]),
      requestedAmount: z.coerce.number().positive("Refund amount must be greater than 0").optional(),
      reasonCategory: z.enum(REFUND_REASON_CATEGORIES),
      description: z
        .string()
        .trim()
        .min(10, "Please describe the issue in at least 10 characters")
        .max(1000),
      evidenceUrls: z.array(z.string().trim().url("Invalid evidence URL")).max(6).default([]),
      restoreStockRequested: z.boolean().optional(),
    })
    .superRefine((body, ctx) => {
      if (body.type === "PARTIAL" && !body.requestedAmount) {
        ctx.addIssue({
          code: "custom",
          path: ["requestedAmount"],
          message: "A partial refund requires an amount.",
        });
      }
    }),
});

export const listRefundsSchema = z.object({
  query: z
    .object({
      status: z
        .enum(["REQUESTED", "SELLER_APPROVED", "SELLER_REJECTED", "APPROVED", "REJECTED", "PROCESSED"])
        .optional(),
      search: optionalBlankString,
      from: optionalDateQuery,
      to: optionalDateQuery,
      sort: z.enum(["newest", "oldest", "amount_desc"]).default("newest"),
      page: z.coerce.number().int().min(1).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .refine((q) => hasValidDateRange(q.from, q.to), {
      message: "Start date cannot be after end date",
      path: ["from"],
    }),
});

export const sellerDecisionSchema = z.object({
  params: z.object({ id: z.string().uuid("Invalid refund ID") }),
  body: z.object({
    decision: z.enum(["APPROVE", "REJECT"]),
    sellerNote: z.string().trim().min(5, "Note must be at least 5 characters").max(500),
    restoreStock: z.boolean().optional(),
  }),
});

export const adminResolveSchema = z.object({
  params: z.object({ id: z.string().uuid("Invalid refund ID") }),
  body: z
    .object({
      decision: z.enum(["APPROVE", "REJECT"]),
      approvedAmount: z.coerce.number().positive().optional(),
      adminNote: z.string().trim().min(5, "Note must be at least 5 characters").max(500),
      restoreStock: z.boolean().optional(),
    }),
});

export type RefundListQuery = z.infer<typeof listRefundsSchema>["query"];
