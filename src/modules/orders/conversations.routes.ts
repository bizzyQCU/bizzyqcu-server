import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.middleware";
import { validate } from "../../middlewares/validate.middleware";
import { notMuted } from "../../middlewares/rbac.middleware";
import { asyncHandler } from "../../utils/asyncHandler";
import { ConversationsService } from "./conversations.service";

const router = Router();
router.use(requireAuth);

router.get("/", asyncHandler(async (req, res) => {
  const data = await ConversationsService.list({ id: req.user!.id, role: req.user!.role });
  res.status(200).json({ success: true, count: data.length, data });
}));

router.post("/", validate(z.object({ body: z.object({ storeId: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const data = await ConversationsService.openForStore(req.body.storeId, req.user!.id);
  res.status(200).json({ success: true, data });
}));

router.get("/:id/messages", validate(z.object({ params: z.object({ id: z.string().uuid() }) })), asyncHandler(async (req, res) => {
  const data = await ConversationsService.messages(req.params.id as string, { id: req.user!.id, role: req.user!.role });
  res.status(200).json({ success: true, count: data.length, data });
}));

router.post("/:id/messages", notMuted, validate(z.object({
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ message: z.string().trim().min(1).max(1000), orderId: z.string().uuid().optional() }),
})), asyncHandler(async (req, res) => {
  const data = await ConversationsService.send(req.params.id as string, req.user!.id, req.body.message, req.body.orderId);
  res.status(201).json({ success: true, message: "Message sent successfully.", data });
}));

export default router;
