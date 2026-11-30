import { Request, Response } from "express";
import { asyncHandler } from "../../utils/asyncHandler";
import { StoreService } from "./store.service";

export class StoreController {
  // Register a new store
  static createStore = asyncHandler(async (req: Request, res: Response) => {
    const store = await StoreService.createStore(
      req.user!.id,
      req.body
    );

    res.status(201).json({
      success: true,
      message: "Store registered and awaiting administrator approval.",
      data: store,
    });
  });

  // Get the authenticated seller's store
  static getMyStore = asyncHandler(async (req: Request, res: Response) => {
    const store = await StoreService.getMyStore(req.user!.id);

    res.status(200).json({
      success: true,
      data: store,
    });
  });

  // Get public verified stores directory
  static listPublicStores = asyncHandler(async (req: Request, res: Response) => {
    const query = {
      search: req.query.search ? String(req.query.search) : undefined,
      categoryId: req.query.categoryId ? String(req.query.categoryId) : undefined,
      sellerType: req.query.sellerType as any,
      sort: (req.query.sort === "name_asc" ? "name_asc" : "newest") as "newest" | "name_asc",
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 12,
    };
    const result = await StoreService.listPublicStores(query);

    res.status(200).json({
      success: true,
      ...result,
    });
  });

  // Get public store profile by ID
  static getStoreById = asyncHandler(async (req: Request, res: Response) => {
    const store = await StoreService.getStoreById(String(req.params.id));

    res.status(200).json({
      success: true,
      data: store,
    });
  });

  // Get public store profile by slug
  static getStoreBySlug = asyncHandler(async (req: Request, res: Response) => {
    const store = await StoreService.getStoreBySlug(String(req.params.slug));

    res.status(200).json({
      success: true,
      data: store,
    });
  });

  // Update the authenticated seller's store
  static updateMyStore = asyncHandler(async (req: Request, res: Response) => {
    const profileModified = [
      "name",
      "description",
      "logoUrl",
      "bannerUrl",
      "pickupLocation",
    ].some((key) => (req.body as Record<string, unknown>)?.[key] !== undefined);

    const store = await StoreService.updateMyStore(
      req.user!.id,
      req.body
    );

    const requiresVerification = profileModified && store.approvalStatus === "PENDING";

    res.status(200).json({
      success: true,
      message: requiresVerification
        ? "Store profile updated and submitted for administrator verification."
        : "Store profile updated successfully.",
      data: store,
    });
  });

  // Delete the authenticated seller's store
  static deleteMyStore = asyncHandler(async (req: Request, res: Response) => {
    const result = await StoreService.deleteMyStore(req.user!.id);

    res.status(200).json({
      success: true,
      ...result,
    });
  });
}
