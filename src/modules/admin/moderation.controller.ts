import { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getValidatedQuery } from "../../middlewares/validate.middleware";
import { ModerationService } from "./moderation.service";
import type {
  ListAdminProductsQuery,
  ListUsersModerationQuery,
} from "./moderation.validation";

export class ModerationController {
  /** GET /api/v1/admin/users */
  static listUsers = asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<ListUsersModerationQuery>(req, res);
    const result = await ModerationService.listUsers(query);
    res.status(200).json({
      success: true,
      data: result.items,
      ...result,
    });
  });

  /** POST /api/v1/admin/users/:userId/moderate */
  static moderateUser = asyncHandler(async (req: Request, res: Response) => {
    const updated = await ModerationService.moderateUser({
      adminId: req.user!.id,
      userId: req.params.userId as string,
      action: req.body.action,
      reason: req.body.reason,
      durationHours: req.body.durationHours,
      ipAddress: req.ip,
    });
    res.status(200).json({
      success: true,
      message: `Moderation action ${req.body.action} applied successfully.`,
      data: updated,
    });
  });

  /** GET /api/v1/admin/products */
  static listProducts = asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<ListAdminProductsQuery>(req, res);
    const result = await ModerationService.listProducts(query);
    res.status(200).json({
      success: true,
      data: result.items,
      ...result,
    });
  });

  /** PATCH /api/v1/admin/products/:productId/moderate */
  static moderateProduct = asyncHandler(async (req: Request, res: Response) => {
    const updated = await ModerationService.moderateProduct({
      adminId: req.user!.id,
      productId: req.params.productId as string,
      status: req.body.status,
      reason: req.body.reason,
      ipAddress: req.ip,
    });
    res.status(200).json({
      success: true,
      message: `Product status updated to ${req.body.status}.`,
      data: updated,
    });
  });

  /** DELETE /api/v1/admin/products/:productId */
  static deleteProduct = asyncHandler(async (req: Request, res: Response) => {
    const result = await ModerationService.deleteProduct({
      adminId: req.user!.id,
      productId: req.params.productId as string,
      reason: req.body.reason,
      ipAddress: req.ip,
    });
    res.status(200).json({
      success: true,
      message: `Product "${result.name}" deleted successfully.`,
      data: result,
    });
  });
}
