import { prisma, Prisma, SellerType } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { ReviewsService } from "../reviews/reviews.service";
import { AUDIT_ACTIONS, logAudit } from "../../utils/audit";

export type PublicStoresQuery = {
  search?: string;
  categoryId?: string;
  sellerType?: SellerType;
  openOnly?: boolean;
  paymongoVerified?: boolean;
  sort?: "newest" | "name_asc" | "products_desc";
  page: number;
  limit: number;
};

type CreateStoreData = {
  name: string;
  description: string;
  logoUrl?: string;
  bannerUrl?: string;
  pickupLocation?: string;
};

type UpdateStoreData = {
  name?: string;
  description?: string;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  pickupLocation?: string | null;
  isOpen?: boolean;
};

export class StoreService {
  // Generate a unique URL-friendly store slug
  private static async generateUniqueSlug(name: string, excludeId?: string) {
    const baseSlug =
      name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "store";

    let slug = baseSlug;
    let counter = 2;

    while (
      await prisma.store.findFirst({
        where: {
          slug,
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        select: { id: true },
      })
    ) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  }

  // Register a store for a verified seller
  static async createStore(userId: string, data: CreateStoreData) {
    const sellerProfile = await prisma.sellerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        verificationStatus: true,
        store: { select: { id: true } },
      },
    });

    if (!sellerProfile || sellerProfile.verificationStatus !== "VERIFIED") {
      throw new AppError(
        "You must have an approved seller profile to register a store.",
        403
      );
    }

    if (sellerProfile.store) {
      throw new AppError("You already have a registered store.", 409);
    }

    const existingName = await prisma.store.findUnique({
      where: { name: data.name },
      select: { id: true },
    });

    if (existingName) {
      throw new AppError("This store name is already taken.", 409);
    }

    const slug = await this.generateUniqueSlug(data.name);

    return prisma.store.create({
      data: {
        ...data,
        slug,
        sellerProfileId: sellerProfile.id,
        approvalStatus: "PENDING",
      },
    });
  }

  // Retrieve the authenticated seller's store
  static async getMyStore(userId: string) {
    const store = await prisma.store.findFirst({
      where: {
        sellerProfile: { userId },
      },
      include: {
        sellerProfile: {
          select: {
            sellerType: true,
            verificationStatus: true,
            isPaymongoVerified: true,
          },
        },
      },
    });

    if (!store) {
      throw new AppError("You have not registered a store yet.", 404);
    }

    return store;
  }

  // Retrieve public store profile by ID
  static async getStoreById(storeId: string) {
    const store = await prisma.store.findUnique({
      where: { id: storeId },
      include: {
        sellerProfile: {
          select: {
            sellerType: true,
            verificationStatus: true,
            isPaymongoVerified: true,
            user: { select: { isBanned: true } },
          },
        },
        products: {
          where: {
            deletedAt: null,
            approvalStatus: "VERIFIED",
            isAvailable: true,
          },
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            stockQuantity: true,
            imageUrls: true,
            category: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });

    if (
      !store ||
      store.approvalStatus !== "VERIFIED" ||
      store.sellerProfile?.verificationStatus !== "VERIFIED" ||
      store.sellerProfile?.user?.isBanned
    ) {
      throw new AppError("Store not found or not yet approved.", 404);
    }

    const [storeStatsMap, productStatsMap] = await Promise.all([
      ReviewsService.getStoreRatingStats([store.id]),
      ReviewsService.getProductRatingStats(store.products.map((p) => p.id)),
    ]);
    const storeStats = storeStatsMap.get(store.id) ?? { averageRating: 0, reviewCount: 0 };

    const { user: _owner, ...safeSellerProfile } = store.sellerProfile;
    return {
      ...store,
      rating: storeStats.averageRating,
      reviewCount: storeStats.reviewCount,
      products: store.products.map((p) => {
        const ps = productStatsMap.get(p.id) ?? { averageRating: 0, reviewCount: 0 };
        return { ...p, averageRating: ps.averageRating, reviewCount: ps.reviewCount };
      }),
      sellerProfile: safeSellerProfile,
    };
  }

  // Retrieve public store profile by slug
  static async getStoreBySlug(slug: string) {
    const store = await prisma.store.findUnique({
      where: { slug },
      include: {
        sellerProfile: {
          select: {
            sellerType: true,
            verificationStatus: true,
            isPaymongoVerified: true,
            user: { select: { isBanned: true } },
          },
        },
        products: {
          where: {
            deletedAt: null,
            approvalStatus: "VERIFIED",
            isAvailable: true,
          },
          select: {
            id: true,
            name: true,
            description: true,
            price: true,
            stockQuantity: true,
            imageUrls: true,
            category: { select: { id: true, name: true, slug: true } },
          },
        },
      },
    });

    if (
      !store ||
      store.approvalStatus !== "VERIFIED" ||
      store.sellerProfile?.verificationStatus !== "VERIFIED" ||
      store.sellerProfile?.user?.isBanned
    ) {
      throw new AppError("Store not found or not yet approved.", 404);
    }

    const [storeStatsMap, productStatsMap] = await Promise.all([
      ReviewsService.getStoreRatingStats([store.id]),
      ReviewsService.getProductRatingStats(store.products.map((p) => p.id)),
    ]);
    const storeStats = storeStatsMap.get(store.id) ?? { averageRating: 0, reviewCount: 0 };

    const { user: _owner, ...safeSellerProfile } = store.sellerProfile;
    return {
      ...store,
      rating: storeStats.averageRating,
      reviewCount: storeStats.reviewCount,
      products: store.products.map((p) => {
        const ps = productStatsMap.get(p.id) ?? { averageRating: 0, reviewCount: 0 };
        return { ...p, averageRating: ps.averageRating, reviewCount: ps.reviewCount };
      }),
      sellerProfile: safeSellerProfile,
    };
  }

  // Public: List verified stores with pagination and filtering
  static async listPublicStores(q: PublicStoresQuery) {
    const page = q.page && q.page > 0 ? Number(q.page) : 1;
    const limit = q.limit && q.limit > 0 ? Math.min(50, Number(q.limit)) : 12;

    const sellerProfileFilter: Prisma.SellerProfileWhereInput = {
      verificationStatus: "VERIFIED",
      user: { isBanned: false },
      ...(q.sellerType ? { sellerType: q.sellerType } : {}),
      ...(q.paymongoVerified !== undefined ? { isPaymongoVerified: q.paymongoVerified } : {}),
    };

    const where: Prisma.StoreWhereInput = {
      approvalStatus: "VERIFIED",
      ...(q.openOnly === true ? { isOpen: true } : {}),
      sellerProfile: sellerProfileFilter,
      ...(q.categoryId
        ? {
          products: {
            some: {
              deletedAt: null,
              approvalStatus: "VERIFIED",
              isAvailable: true,
              categoryId: q.categoryId,
            },
          },
        }
        : {}),
      ...(q.search
        ? {
          OR: [
            { name: { contains: q.search, mode: "insensitive" } },
            { description: { contains: q.search, mode: "insensitive" } },
            { pickupLocation: { contains: q.search, mode: "insensitive" } },
          ],
        }
        : {}),
    };

    const orderBy: Prisma.StoreOrderByWithRelationInput[] =
      q.sort === "name_asc"
        ? [{ name: "asc" }]
        : q.sort === "products_desc"
          ? [{ products: { _count: "desc" } }, { createdAt: "desc" }]
          : [{ createdAt: "desc" }];

    const [stores, total] = await Promise.all([
      prisma.store.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          sellerProfile: {
            select: {
              sellerType: true,
              isPaymongoVerified: true,
            },
          },
          products: {
            where: {
              deletedAt: null,
              approvalStatus: "VERIFIED",
              isAvailable: true,
            },
            select: {
              id: true,
              price: true,
              stockQuantity: true,
              category: { select: { id: true, name: true, slug: true } },
            },
          },
        },
      }),
      prisma.store.count({ where }),
    ]);

    const storeStatsMap = await ReviewsService.getStoreRatingStats(stores.map((s) => s.id));

    const items = stores.map((store) => {
      const prices = store.products
        .map((p) => Number(p.price))
        .filter((price) => Number.isFinite(price) && price > 0);
      const categories = Array.from(
        new Set(store.products.map((p) => p.category?.name).filter(Boolean))
      );
      const stats = storeStatsMap.get(store.id) ?? { averageRating: 0, reviewCount: 0 };

      return {
        id: store.id,
        name: store.name,
        slug: store.slug,
        description: store.description,
        logoUrl: store.logoUrl,
        bannerUrl: store.bannerUrl,
        pickupLocation: store.pickupLocation,
        isOpen: store.isOpen,
        approvalStatus: store.approvalStatus,
        sellerProfile: store.sellerProfile,
        productCount: store.products.length,
        minPrice: prices.length > 0 ? Math.min(...prices) : 0,
        categories,
        rating: stats.averageRating,
        reviewCount: stats.reviewCount,
      };
    });

    return {
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  // Update the authenticated seller's store profile
  static async updateMyStore(userId: string, data: UpdateStoreData) {
    const store = await prisma.store.findFirst({
      where: {
        sellerProfile: { userId },
      },
      select: {
        id: true,
        name: true,
        description: true,
        logoUrl: true,
        bannerUrl: true,
        pickupLocation: true,
        approvalStatus: true,
      },
    });

    if (!store) {
      throw new AppError("You have not registered a store yet.", 404);
    }

    const updateData: any = { ...data };
    const profileFields = [
      "name",
      "description",
      "logoUrl",
      "bannerUrl",
      "pickupLocation",
    ] as const;

    const changedProfileFields = profileFields.filter((key) => {
      const nextVal = (data as Record<string, unknown>)[key];
      if (nextVal === undefined) return false;
      const currentVal = (store as Record<string, unknown>)[key] ?? null;
      return (nextVal ?? null) !== currentVal;
    });

    const suppliedProfileFields = profileFields.some(
      (key) => (data as Record<string, unknown>)[key] !== undefined
    );

    const requiresReverification =
      changedProfileFields.length > 0 ||
      (store.approvalStatus === "REJECTED" && suppliedProfileFields);

    if (requiresReverification) {
      updateData.approvalStatus = "PENDING";
      updateData.rejectionReason = null;
      updateData.lastProfileChange = new Date();
    }

    if (data.name && data.name !== store.name) {
      const existingName = await prisma.store.findUnique({
        where: { name: data.name },
        select: { id: true },
      });

      if (existingName && existingName.id !== store.id) {
        throw new AppError("This store name is already taken.", 409);
      }

      updateData.name = data.name;
      updateData.slug = await this.generateUniqueSlug(data.name, store.id);
    }

    if (!requiresReverification) {
      return prisma.store.update({
        where: { id: store.id },
        data: updateData,
      });
    }

    return prisma.$transaction(async (tx: any) => {
      const updated = await tx.store.update({
        where: { id: store.id },
        data: updateData,
      });

      await logAudit(tx, {
        actorId: userId,
        subsystem: "MARKETPLACE",
        action: AUDIT_ACTIONS.STORE_REVERIFICATION_REQUIRED,
        targetId: store.id,
        details: {
          targetType: "STORE",
          ownerUserId: userId,
          changedFields:
            changedProfileFields.length > 0 ? changedProfileFields : ["resubmit"],
          previousStatus: store.approvalStatus,
          newStatus: "PENDING",
        },
      });

      return updated;
    });
  }

  // Delete a store only if it has no existing orders
  static async deleteMyStore(userId: string) {
    const store = await prisma.store.findFirst({
      where: {
        sellerProfile: { userId },
      },
      select: {
        id: true,
        _count: {
          select: { orders: true },
        },
      },
    });

    if (!store) {
      throw new AppError("You have not registered a store yet.", 404);
    }

    if (store._count.orders > 0) {
      throw new AppError(
        "This store cannot be deleted because it has existing orders.",
        409
      );
    }

    await prisma.store.delete({
      where: { id: store.id },
    });

    return { message: "Store deleted successfully." };
  }
}
