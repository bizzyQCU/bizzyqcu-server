import { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { requestIp } from "../../utils/audit";
import { getValidatedQuery } from "../../middlewares/validate.middleware";
import { RefundService } from "./refunds.service";
import type { RefundListQuery } from "./refunds.validation";

export class RefundsController {
  /** POST /api/v1/orders/:id/refunds */
  static create = asyncHandler(async (req: Request, res: Response) => {
    const refund = await RefundService.requestRefund(
      req.user!.id,
      req.params.id as string,
      req.body,
      requestIp(req.ip)
    );
    res.status(201).json({ success: true, message: "Refund request submitted.", data: refund });
  });

  /** GET /api/v1/refunds/my */
  static listMine = asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<RefundListQuery>(req, res);
    const result = await RefundService.listForBuyer(req.user!.id, query);
    res.status(200).json({ success: true, data: result.items, ...result });
  });

  /** GET /api/v1/refunds/seller */
  static listSeller = asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<RefundListQuery>(req, res);
    const result = await RefundService.listForSeller(req.user!.id, query);
    res.status(200).json({ success: true, data: result.items, ...result });
  });

  /** PATCH /api/v1/refunds/:id/seller-decision */
  static sellerDecision = asyncHandler(async (req: Request, res: Response) => {
    const refund = await RefundService.sellerDecision(
      req.user!.id,
      req.params.id as string,
      req.body,
      requestIp(req.ip)
    );
    res.status(200).json({ success: true, message: "Refund decision recorded.", data: refund });
  });

  /** GET /api/v1/admin/refunds */
  static listAdmin = asyncHandler(async (req: Request, res: Response) => {
    const query = getValidatedQuery<RefundListQuery>(req, res);
    const result = await RefundService.listForAdmin(query);
    res.status(200).json({ success: true, data: result.items, ...result });
  });

  /** PATCH /api/v1/admin/refunds/:id/resolve */
  static adminResolve = asyncHandler(async (req: Request, res: Response) => {
    const refund = await RefundService.adminResolve(
      req.user!.id,
      req.params.id as string,
      req.body,
      requestIp(req.ip)
    );
    res.status(200).json({ success: true, message: "Refund resolved.", data: refund });
  });
}
