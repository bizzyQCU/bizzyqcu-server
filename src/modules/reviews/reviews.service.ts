import { prisma } from "../../config/db";
import { AppError } from "../../utils/AppError";

export type RatingSummary = {
  averageRating: number;
  reviewCount: number;
};

function formatAvg(value: number | null | undefined): number {
  if (!value || !Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export class ReviewsService {
  static async getProductRatingStats(productIds: string[]): Promise<Map<string, RatingSummary>> {
    const unique = Array.from(new Set(productIds.filter(Boolean)));
    const map = new Map<string, RatingSummary>();
    if (unique.length === 0) return map;

    const rows = await prisma.productReview.groupBy({
      by: ["productId"],
      where: { productId: { in: unique } },
      _avg: { rating: true },
      _count: { _all: true },
    });

    for (const row of rows) {
      map.set(row.productId, {
        averageRating: formatAvg(row._avg.rating),
        reviewCount: row._count._all,
      });
    }
    return map;
  }

  static async getStoreRatingStats(storeIds: string[]): Promise<Map<string, RatingSummary>> {
    const unique = Array.from(new Set(storeIds.filter(Boolean)));
    const map = new Map<string, RatingSummary>();
    if (unique.length === 0) return map;

    const rows = await prisma.productReview.groupBy({
      by: ["storeId"],
      where: { storeId: { in: unique } },
      _avg: { rating: true },
      _count: { _all: true },
    });

    for (const row of rows) {
      map.set(row.storeId, {
        averageRating: formatAvg(row._avg.rating),
        reviewCount: row._count._all,
      });
    }
    return map;
  }

  static async upsertProductReview(
    buyerId: string,
    data: { orderId: string; productId: string; rating: number; comment?: string }
  ) {
    const order = await prisma.order.findUnique({
      where: { id: data.orderId },
      select: {
        id: true,
        buyerId: true,
        storeId: true,
        orderStatus: true,
        items: {
          where: { productId: data.productId },
          select: { id: true, productId: true },
          take: 1,
        },
      },
    });

    if (!order) {
      throw new AppError("Order not found.", 404);
    }
    if (order.buyerId !== buyerId) {
      throw new AppError("You can only rate products from your own orders.", 403);
    }
    if (order.orderStatus !== "COMPLETED") {
      throw new AppError("You can only rate products after the order is completed.", 409);
    }

    const orderItem = order.items[0];
    if (!orderItem) {
      throw new AppError("Product was not part of this order.", 404);
    }

    const cleanComment = data.comment?.trim() || null;

    const review = await prisma.productReview.upsert({
      where: { orderItemId: orderItem.id },
      create: {
        productId: data.productId,
        storeId: order.storeId,
        orderId: order.id,
        orderItemId: orderItem.id,
        buyerId,
        rating: data.rating,
        comment: cleanComment,
      },
      update: {
        rating: data.rating,
        comment: cleanComment,
      },
      include: {
        buyer: { select: { id: true, fullName: true } },
        product: { select: { id: true, name: true } },
      },
    });

    const statsMap = await this.getProductRatingStats([data.productId]);
    return {
      review,
      summary: statsMap.get(data.productId) ?? { averageRating: 0, reviewCount: 0 },
    };
  }

  static async listProductReviews(productId: string, page = 1, limit = 10) {
    const [items, total, agg] = await Promise.all([
      prisma.productReview.findMany({
        where: { productId },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          buyer: { select: { id: true, fullName: true } },
        },
      }),
      prisma.productReview.count({ where: { productId } }),
      prisma.productReview.aggregate({
        where: { productId },
        _avg: { rating: true },
        _count: { _all: true },
      }),
    ]);

    return {
      items,
      summary: {
        averageRating: formatAvg(agg._avg.rating),
        reviewCount: agg._count._all,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  static async listStoreReviews(storeId: string, page = 1, limit = 10) {
    const [items, total, agg] = await Promise.all([
      prisma.productReview.findMany({
        where: { storeId },
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          buyer: { select: { id: true, fullName: true } },
          product: { select: { id: true, name: true } },
        },
      }),
      prisma.productReview.count({ where: { storeId } }),
      prisma.productReview.aggregate({
        where: { storeId },
        _avg: { rating: true },
        _count: { _all: true },
      }),
    ]);

    return {
      items,
      summary: {
        averageRating: formatAvg(agg._avg.rating),
        reviewCount: agg._count._all,
      },
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }
}
