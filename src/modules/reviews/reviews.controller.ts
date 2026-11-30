import { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { getValidatedQuery } from "../../middlewares/validate.middleware";
import { ReviewsService } from "./reviews.service";

export class ReviewsController {
  static upsert = asyncHandler(async (req: Request, res: Response) => {
    const { orderId, productId, rating, comment } = req.body;
    const result = await ReviewsService.upsertProductReview(req.user!.id, {
      orderId,
      productId,
      rating: Number(rating),
      comment,
    });

    res.status(200).json({
      success: true,
      message: "Product rating saved.",
      data: result.review,
      summary: result.summary,
    });
  });

  static listByProduct = asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    const { page, limit } = getValidatedQuery<{ page: number; limit: number }>(req, res);
    const result = await ReviewsService.listProductReviews(productId, page, limit);

    res.status(200).json({
      success: true,
      ...result,
    });
  });

  static listByStore = asyncHandler(async (req: Request, res: Response) => {
    const storeId = String(req.params.id);
    const { page, limit } = getValidatedQuery<{ page: number; limit: number }>(req, res);
    const result = await ReviewsService.listStoreReviews(storeId, page, limit);

    res.status(200).json({
      success: true,
      ...result,
    });
  });
}
