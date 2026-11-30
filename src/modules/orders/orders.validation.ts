import { z } from "zod";
import { hasValidDateRange, optionalBlankString, optionalDateQuery } from "../../utils/queryFilters";

export const listOrdersQuerySchema = z.object({
  query: z
    .object({
      search: optionalBlankString,
      status: optionalBlankString,
      paymentStatus: optionalBlankString,
      paymentMethod: z.enum(["CASH", "GCASH_PAYMONGO"]).optional(),
      deliveryMethod: z.enum(["ROOM_TO_ROOM", "PICKUP"]).optional(),
      from: optionalDateQuery,
      to: optionalDateQuery,
      sort: z.enum(["newest", "oldest", "total_desc", "total_asc"]).default("newest"),
      page: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().positive().max(100).optional(),
    })
    .refine((q) => hasValidDateRange(q.from, q.to), {
      message: "Start date cannot be after end date",
      path: ["from"],
    }),
});

export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>["query"];

export const createOrderSchema = z.object({
  body: z
    .object({
      deliveryMethod: z.enum(["ROOM_TO_ROOM", "PICKUP"]),
      campusBuilding: z.string().trim().min(1).max(120).optional(),
      campusRoomNumber: z.string().trim().min(1).max(40).optional(),
      pickupInstructions: z.string().trim().max(500).optional(),
      deliveryNotes: z.string().trim().max(500).optional(),
      buyerContactNumber: z
        .string()
        .trim()
        .min(10, "Contact number must be at least 10 digits")
        .max(24)
        .refine(
          (v) => /^(?:63|0)?9\d{9}$/.test(v.replace(/\D/g, "")),
          "Invalid Philippine mobile number"
        )
        .optional(),
      idempotencyKey: z.string().trim().min(8).max(128).optional(),
      paymentMethod: z.enum(["CASH", "GCASH_PAYMONGO"]),
      storeId: z.string().uuid("Invalid store ID").optional(),
      cartItemIds: z.array(z.string().uuid("Invalid cart item ID")).optional(),
      items: z
        .array(
          z.object({
            productId: z.string().uuid("Invalid product ID"),
            quantity: z.number().int().positive("Quantity must be at least 1"),
          })
        )
        .min(1, "Items array must contain at least one product")
        .optional(),
    })
    .superRefine((body, ctx) => {
      if (
        body.deliveryMethod === "ROOM_TO_ROOM" &&
        (!body.campusBuilding || !body.campusRoomNumber)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["campusBuilding"],
          message:
            "Campus building and room number are required for room-to-room delivery.",
        });
      }
    }),
});

export const updateOrderStatusSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid order ID"),
  }),
  body: z
    .object({
      status: z.enum([
        "PENDING_PAYMENT",
        "PENDING_CONFIRMATION",
        "PREPARING",
        "READY_FOR_PICKUP",
        "OUT_FOR_DELIVERY",
        "COMPLETED",
        "CANCELLED",
        "REJECTED",
        "EXPIRED",
        "FAILED",
      ]),
      reason: z
        .string()
        .trim()
        .min(5, "Reason must be at least 5 characters")
        .max(300, "Reason cannot exceed 300 characters")
        .optional(),
    })
    .superRefine((body, ctx) => {
      if (
        (body.status === "CANCELLED" || body.status === "REJECTED") &&
        (!body.reason || body.reason.trim().length < 5)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["reason"],
          message: "A cancellation or rejection reason of at least 5 characters is required.",
        });
      }
    }),
});

export const orderIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid order ID"),
  }),
});

export const createOrderMessageSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid order ID"),
  }),
  body: z.object({
    message: z
      .string()
      .trim()
      .min(1, "Message cannot be empty")
      .max(1000, "Message cannot exceed 1000 characters"),
  }),
});

export const paymongoOnboardSchema = z.object({
  body: z.object({
    accountName: z.string().trim().min(2, "Account holder name is required"),
    gcashNumber: z
      .string()
      .trim()
      .regex(/^09\d{9}$/, "GCash mobile number must be an 11-digit number starting with 09 (e.g. 09171234567)"),
    bankCode: z.string().trim().default("gcash").optional(),
  }),
});
