import { z } from "zod";
import { paginationSchema } from "../../utils/pagination";

const optionalBlankToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  schema
    .optional()
    .or(z.literal(""))
    .transform((v) => (v === "" ? undefined : v));

export const MODERATION_ACTIONS = [
  "BAN",
  "UNBAN",
  "KICK",
  "RESTRICT",
  "UNRESTRICT",
  "MUTE",
  "UNMUTE",
] as const;

export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

const ACTIONS_REQUIRING_REASON = new Set<ModerationAction>([
  "BAN",
  "KICK",
  "RESTRICT",
  "MUTE",
]);

export const listUsersModerationSchema = z.object({
  query: paginationSchema.extend({
    role: optionalBlankToUndefined(z.enum(["BUYER", "SELLER", "ADMIN"])),
    verificationStatus: optionalBlankToUndefined(
      z.enum(["PENDING", "VERIFIED", "REJECTED"])
    ),
    moderationFilter: optionalBlankToUndefined(
      z.enum(["ALL", "ACTIVE", "BANNED", "RESTRICTED", "MUTED"])
    ),
    search: optionalBlankToUndefined(z.string().trim()),
  }),
});

export const moderateUserSchema = z.object({
  params: z.object({
    userId: z.string().uuid("Invalid user ID"),
  }),
  body: z
    .object({
      action: z.enum(MODERATION_ACTIONS),
      reason: optionalBlankToUndefined(
        z
          .string()
          .trim()
          .min(5, "Moderation reason must be at least 5 characters")
          .max(500, "Moderation reason must be at most 500 characters")
      ),
      durationHours: z.coerce
        .number()
        .int("Duration must be a whole number of hours")
        .min(1, "Duration must be at least 1 hour")
        .max(8760, "Duration cannot exceed 8760 hours (1 year)")
        .optional(),
    })
    .superRefine((body, ctx) => {
      if (ACTIONS_REQUIRING_REASON.has(body.action) && !body.reason) {
        ctx.addIssue({
          code: "custom",
          path: ["reason"],
          message: `A reason (at least 5 characters) is required for ${body.action}.`,
        });
      }
      if (
        body.durationHours !== undefined &&
        body.action !== "RESTRICT" &&
        body.action !== "MUTE"
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["durationHours"],
          message: "durationHours is only supported for RESTRICT and MUTE actions.",
        });
      }
    }),
});

export const listAdminProductsSchema = z.object({
  query: paginationSchema.extend({
    approvalStatus: optionalBlankToUndefined(
      z.enum(["PENDING", "VERIFIED", "REJECTED"])
    ),
    storeId: optionalBlankToUndefined(z.string().uuid("Invalid store ID")),
    categoryId: optionalBlankToUndefined(
      z.string().uuid("Invalid category ID")
    ),
    search: optionalBlankToUndefined(z.string().trim()),
  }),
});

export const moderateProductSchema = z.object({
  params: z.object({
    productId: z.string().uuid("Invalid product ID"),
  }),
  body: z
    .object({
      status: z.enum(["VERIFIED", "REJECTED", "PENDING"]),
      reason: optionalBlankToUndefined(
        z
          .string()
          .trim()
          .min(5, "Reason must be at least 5 characters")
          .max(500, "Reason must be at most 500 characters")
      ),
    })
    .superRefine((body, ctx) => {
      if (body.status === "REJECTED" && !body.reason) {
        ctx.addIssue({
          code: "custom",
          path: ["reason"],
          message: "A reason (at least 5 characters) is required when rejecting a product.",
        });
      }
    }),
});

export const deleteAdminProductSchema = z.object({
  params: z.object({
    productId: z.string().uuid("Invalid product ID"),
  }),
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(5, "Deletion reason must be at least 5 characters")
      .max(500, "Deletion reason must be at most 500 characters"),
  }),
});

export type ListUsersModerationQuery = z.infer<
  typeof listUsersModerationSchema
>["query"];
export type ModerateUserInput = z.infer<typeof moderateUserSchema>["body"];
export type ListAdminProductsQuery = z.infer<
  typeof listAdminProductsSchema
>["query"];
export type ModerateProductInput = z.infer<typeof moderateProductSchema>["body"];
