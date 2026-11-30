import { prisma, Prisma, SellerType } from "../../config/db";
import { withPerishableProduct } from "../../utils/perishable";
import { ReviewsService } from "../reviews/reviews.service";

export type ProductSort = "newest" | "price_asc" | "price_desc" | "name_asc";

export type ProductSearch = {
  search?: string;
  categoryId?: string;
  storeId?: string;
  sellerType?: SellerType;
  openOnly?: boolean;
  paymongoVerified?: boolean;
  minPrice?: number;
  maxPrice?: number;
  sort: ProductSort;
  page: number;
  limit: number;
};

const ORDER_BY: Record<ProductSort, Prisma.ProductOrderByWithRelationInput> = {
  newest: { createdAt: "desc" },
  price_asc: { price: "asc" },
  price_desc: { price: "desc" },
  name_asc: { name: "asc" },
};

export class CatalogService {
  static async searchProducts(q: ProductSearch) {
    const sellerProfileFilter: Prisma.SellerProfileWhereInput = {
      verificationStatus: "VERIFIED",
      user: { isBanned: false },
      ...(q.sellerType ? { sellerType: q.sellerType } : {}),
      ...(q.paymongoVerified !== undefined ? { isPaymongoVerified: q.paymongoVerified } : {}),
    };

    // Prisma ignores undefined values, so unset filters simply drop out.
    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      approvalStatus: "VERIFIED",
      isAvailable: true,
      stockQuantity: { gt: 0 },
      categoryId: q.categoryId,
      storeId: q.storeId,
      price: { gte: q.minPrice, lte: q.maxPrice },
      OR: q.search
        ? [
            { name: { contains: q.search, mode: "insensitive" } },
            { description: { contains: q.search, mode: "insensitive" } },
            { store: { name: { contains: q.search, mode: "insensitive" } } },
          ]
        : undefined,
      store: {
        approvalStatus: "VERIFIED",
        ...(q.openOnly === true ? { isOpen: true } : {}),
        sellerProfile: sellerProfileFilter,
      },
    };

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy: ORDER_BY[q.sort],
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: {
          category: { select: { name: true, slug: true } },
          store: {
            select: {
              id: true,
              name: true,
              slug: true,
              pickupLocation: true,
              isOpen: true,
              approvalStatus: true,
              sellerProfile: { select: { sellerType: true, isPaymongoVerified: true } },
            },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);

    const statsMap = await ReviewsService.getProductRatingStats(items.map((p) => p.id));

    return {
      items: items.map((item) => {
        const stats = statsMap.get(item.id) ?? { averageRating: 0, reviewCount: 0 };
        return {
          ...withPerishableProduct(item),
          averageRating: stats.averageRating,
          reviewCount: stats.reviewCount,
        };
      }),
      pagination: {
        page: q.page,
        limit: q.limit,
        total,
        totalPages: Math.ceil(total / q.limit),
      },
    };
  }
}
