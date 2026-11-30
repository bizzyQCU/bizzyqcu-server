import { Router, Request, Response } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.middleware";
import { validate, getValidatedQuery } from "../../middlewares/validate.middleware";
import { asyncHandler } from "../../utils/asyncHandler";
import { NotificationService } from "./notifications.service";

const listNotificationsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    unreadOnly: z
      .union([z.boolean(), z.enum(["true", "false"])])
      .transform((v) => v === true || v === "true")
      .optional(),
  }),
});

const notificationIdSchema = z.object({
  params: z.object({ id: z.string().uuid("Invalid notification ID") }),
});

const router = Router();
router.use(requireAuth);

/** GET /api/v1/notifications */
router.get(
  "/",
  validate(listNotificationsSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<{ page?: number; limit?: number; unreadOnly?: boolean }>(req, res);
    const result = await NotificationService.list(req.user!.id, query);
    res.status(200).json({ success: true, data: result.items, ...result });
  })
);

/** PATCH /api/v1/notifications/read-all */
router.patch(
  "/read-all",
  asyncHandler(async (req: Request, res: Response) => {
    const result = await NotificationService.markAllRead(req.user!.id);
    res.status(200).json({ success: true, data: result });
  })
);

/** PATCH /api/v1/notifications/:id/read */
router.patch(
  "/:id/read",
  validate(notificationIdSchema),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await NotificationService.markRead(req.user!.id, req.params.id as string);
    res.status(200).json({ success: true, data: result });
  })
);

export default router;
