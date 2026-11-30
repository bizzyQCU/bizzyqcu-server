import { prisma, Prisma, VerificationStatus } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { withPerishableProduct } from "../../utils/perishable";
import { ReviewsService } from "../reviews/reviews.service";

type CreateProductData = {
  storeId: string;
  categoryId: string;
  name: string;
  description: string;
  price: number;
  stockQuantity: number;
  imageUrls: string[];
};

type UpdateProductData = {
  categoryId?: string;
  name?: string;
  description?: string;
  price?: number;
  stockQuantity?: number;
  imageUrls?: string[];
};

type SellerProductsSort =
  | "newest"
  | "oldest"
  | "price_asc"
  | "price_desc"
  | "stock_asc"
  | "stock_desc"
  | "name_asc";

type SellerProductsQuery = {
  page?: number;
  limit?: number;
  search?: string;
  categoryId?: string;
  approvalStatus?: VerificationStatus;
  isAvailable?: boolean;
  stockStatus?: "IN_STOCK" | "LOW_STOCK" | "OUT_OF_STOCK";
  minPrice?: number;
  maxPrice?: number;
  sort?: SellerProductsSort;
};

const SELLER_PRODUCT_ORDER_BY: Record<SellerProductsSort, Prisma.ProductOrderByWithRelationInput> = {
  newest: { createdAt: "desc" },
  oldest: { createdAt: "asc" },
  price_asc: { price: "asc" },
  price_desc: { price: "desc" },
  stock_asc: { stockQuantity: "asc" },
  stock_desc: { stockQuantity: "desc" },
  name_asc: { name: "asc" },
};

export class MarketplaceService {
  // Create Product (Subject to Admin Approval)
  static async createProduct(userId: string, data: CreateProductData) {
    const category = await prisma.category.findUnique({
      where: { id: data.categoryId },
      select: { id: true },
    });

    if (!category) {
      throw new AppError("Specified category does not exist.", 404);
    }

    const store = await prisma.store.findFirst({
      where: {
        id: data.storeId,
        sellerProfile: { userId, verificationStatus: "VERIFIED" },
        approvalStatus: "VERIFIED",
      },
      select: { id: true },
    });

    if (!store) {
      throw new AppError(
        "Store does not exist, is not verified, or does not belong to you.",
        403
      );
    }

    const created = await prisma.product.create({
      data: {
        ...data,
        approvalStatus: "PENDING",
      },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
      },
    });

    return withPerishableProduct(created);
  }

  // Public: Retrieve an approved product detail for buyers and visitors
  static async getPublicProduct(productId: string) {
    const product = await prisma.product.findUnique({
      where: { id: productId },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        store: {
          select: {
            id: true,
            name: true,
            slug: true,
            pickupLocation: true,
            isOpen: true,
            approvalStatus: true,
            sellerProfile: {
              select: {
                sellerType: true,
                verificationStatus: true,
                isPaymongoVerified: true,
                user: { select: { isBanned: true } },
              },
            },
          },
        },
      },
    });

    if (
      !product ||
      product.deletedAt !== null ||
      product.approvalStatus !== "VERIFIED" ||
      !product.isAvailable ||
      product.store.approvalStatus !== "VERIFIED" ||
      product.store.sellerProfile?.verificationStatus !== "VERIFIED" ||
      product.store.sellerProfile?.user?.isBanned
    ) {
      throw new AppError("Product not found or currently unavailable.", 404);
    }

    const statsMap = await ReviewsService.getProductRatingStats([product.id]);
    const stats = statsMap.get(product.id) ?? { averageRating: 0, reviewCount: 0 };

    return {
      ...withPerishableProduct(product),
      averageRating: stats.averageRating,
      reviewCount: stats.reviewCount,
    };
  }

  // Seller: Retrieve all products belonging to the seller's store (with pagination and status filters)
  static async getSellerProducts(userId: string, query: SellerProductsQuery = {}) {
    const page = query.page && query.page > 0 ? Number(query.page) : 1;
    const limit = query.limit && query.limit > 0 ? Number(query.limit) : 20;

    const store = await prisma.store.findFirst({
      where: { sellerProfile: { userId } },
      select: { id: true },
    });

    if (!store) {
      throw new AppError("You have not registered a store yet.", 404);
    }

    const stockFilter: Prisma.IntFilter | undefined =
      query.stockStatus === "IN_STOCK"
        ? { gt: 5 }
        : query.stockStatus === "LOW_STOCK"
          ? { gt: 0, lte: 5 }
          : query.stockStatus === "OUT_OF_STOCK"
            ? { equals: 0 }
            : undefined;

    const where: Prisma.ProductWhereInput = {
      storeId: store.id,
      deletedAt: null,
      ...(query.approvalStatus ? { approvalStatus: query.approvalStatus } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.isAvailable !== undefined ? { isAvailable: query.isAvailable } : {}),
      ...(stockFilter ? { stockQuantity: stockFilter } : {}),
      ...(query.minPrice !== undefined || query.maxPrice !== undefined
        ? { price: { gte: query.minPrice, lte: query.maxPrice } }
        : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search, mode: "insensitive" } },
              { description: { contains: query.search, mode: "insensitive" } },
              { category: { name: { contains: query.search, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const orderBy = SELLER_PRODUCT_ORDER_BY[query.sort || "newest"] ?? { createdAt: "desc" };

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          category: {
            select: { id: true, name: true, slug: true },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);

    return {
      items: items.map(withPerishableProduct),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  // Seller: Retrieve a specific product belonging to the authenticated seller (including unapproved)
  static async getSellerProduct(userId: string, productId: string) {
    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        deletedAt: null,
        store: { sellerProfile: { userId } },
      },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        store: {
          select: { id: true, name: true, slug: true },
        },
      },
    });

    if (!product) {
      throw new AppError("Product not found in your store.", 404);
    }

    const statsMap = await ReviewsService.getProductRatingStats([product.id]);
    const stats = statsMap.get(product.id) ?? { averageRating: 0, reviewCount: 0 };

    return {
      ...withPerishableProduct(product),
      averageRating: stats.averageRating,
      reviewCount: stats.reviewCount,
    };
  }

  // Seller: Update a product belonging to the authenticated seller
  static async updateProduct(
    userId: string,
    productId: string,
    data: UpdateProductData
  ) {
    if (data.categoryId) {
      const category = await prisma.category.findUnique({
        where: { id: data.categoryId },
        select: { id: true },
      });

      if (!category) {
        throw new AppError("Specified category does not exist.", 404);
      }
    }

    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        deletedAt: null,
        store: { sellerProfile: { userId, verificationStatus: "VERIFIED" } },
      },
      select: { id: true },
    });

    if (!product) {
      throw new AppError("Product not found in your store.", 404);
    }

    const updated = await prisma.product.update({
      where: { id: product.id },
      data: {
        ...data,
        approvalStatus: "PENDING",
        rejectionReason: null,
      },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
      },
    });

    return withPerishableProduct(updated);
  }

  // Seller: Delete a product belonging to the authenticated seller
  static async deleteProduct(userId: string, productId: string) {
    const product = await prisma.product.findFirst({
      where: {
        id: productId,
        deletedAt: null,
        store: { sellerProfile: { userId } },
      },
      select: {
        id: true,
        _count: {
          select: { orderItems: true },
        },
      },
    });

    if (!product) {
      throw new AppError("Product not found in your store.", 404);
    }

    if (product._count.orderItems > 0) {
      throw new AppError(
        "This product cannot be deleted because it has existing order records.",
        409
      );
    }

    await prisma.product.delete({
      where: { id: product.id },
    });

    return { message: "Product deleted successfully." };
  }
}
