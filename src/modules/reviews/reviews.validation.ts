import { z } from "zod";

export const upsertReviewSchema = z.object({
  body: z.object({
    orderId: z.string().uuid("Invalid order ID"),
    productId: z.string().uuid("Invalid product ID"),
    rating: z.coerce.number().int().min(1, "Rating must be 1 to 5").max(5, "Rating must be 1 to 5"),
    comment: z.string().trim().max(500, "Comment cannot exceed 500 characters").optional(),
  }),
});

export const productReviewsParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid product ID"),
  }),
  query: z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(50).default(10),
  }),
});

export const storeReviewsParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid store ID"),
  }),
  query: z.object({
    page: z.coerce.number().int().positive().default(1),
    limit: z.coerce.number().int().positive().max(50).default(10),
  }),
});
