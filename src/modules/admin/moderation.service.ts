import { prisma, Prisma, VerificationStatus } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { AUDIT_ACTIONS, logAudit, requestIp } from "../../utils/audit";
import { buildPagination, skipTake } from "../../utils/pagination";
import {
  USER_MODERATION_SELECT,
  buildModerationSnapshot,
} from "../../utils/moderation";
import { NotificationService } from "../notifications/notifications.service";
import type {
  ListAdminProductsQuery,
  ListUsersModerationQuery,
  ModerationAction,
} from "./moderation.validation";

const SAFE_ADMIN_USER_SELECT = {
  id: true,
  qcuIdNumber: true,
  email: true,
  fullName: true,
  memberType: true,
  role: true,
  verificationStatus: true,
  rejectionReason: true,
  lastKickedAt: true,
  createdAt: true,
  updatedAt: true,
  ...USER_MODERATION_SELECT,
  sellerProfile: {
    select: {
      id: true,
      sellerType: true,
      verificationStatus: true,
      isPaymongoVerified: true,
      store: {
        select: {
          id: true,
          name: true,
          slug: true,
          approvalStatus: true,
          isOpen: true,
        },
      },
    },
  },
  _count: {
    select: {
      buyerOrders: true,
      complaintsFiled: true,
    },
  },
} satisfies Prisma.UserSelect;

function serializeAdminUser(user: any, now: Date = new Date()) {
  const { tokenVersion: _tv, ...rest } = user;
  return {
    ...rest,
    ...buildModerationSnapshot(user, now),
  };
}

function addHours(base: Date, hours: number): Date {
  return new Date(base.getTime() + hours * 60 * 60 * 1000);
}

export class ModerationService {
  // ---------------------------------------------------------------------------
  // 1. User / Seller / Buyer Moderation
  // ---------------------------------------------------------------------------

  static async listUsers(query: ListUsersModerationQuery) {
    const { page, limit, role, verificationStatus, moderationFilter, search } =
      query;
    const { skip, take } = skipTake(page, limit);
    const now = new Date();

    const activeRestrictCondition: Prisma.UserWhereInput = {
      isRestricted: true,
      OR: [{ restrictedUntil: null }, { restrictedUntil: { gt: now } }],
    };

    const activeMuteCondition: Prisma.UserWhereInput = {
      isMuted: true,
      OR: [{ mutedUntil: null }, { mutedUntil: { gt: now } }],
    };

    let moderationWhere: Prisma.UserWhereInput = {};
    if (moderationFilter === "BANNED") {
      moderationWhere = { isBanned: true };
    } else if (moderationFilter === "RESTRICTED") {
      moderationWhere = activeRestrictCondition;
    } else if (moderationFilter === "MUTED") {
      moderationWhere = activeMuteCondition;
    } else if (moderationFilter === "ACTIVE") {
      moderationWhere = {
        isBanned: false,
        NOT: {
          OR: [activeRestrictCondition, activeMuteCondition],
        },
      };
    }

    const where: Prisma.UserWhereInput = {
      ...(role ? { role } : {}),
      ...(verificationStatus ? { verificationStatus } : {}),
      ...moderationWhere,
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: "insensitive" } },
              { qcuIdNumber: { contains: search, mode: "insensitive" } },
              { email: { contains: search, mode: "insensitive" } },
              {
                sellerProfile: {
                  store: { name: { contains: search, mode: "insensitive" } },
                },
              },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: SAFE_ADMIN_USER_SELECT,
        orderBy: [{ isBanned: "desc" }, { createdAt: "desc" }],
        skip,
        take,
      }),
      prisma.user.count({ where }),
    ]);

    return {
      items: items.map((u) => serializeAdminUser(u, now)),
      pagination: buildPagination(page, limit, total),
    };
  }

  static async moderateUser(input: {
    adminId: string;
    userId: string;
    action: ModerationAction;
    reason?: string;
    durationHours?: number;
    ipAddress?: string | null;
  }) {
    const target = await prisma.user.findUnique({
      where: { id: input.userId },
      select: {
        id: true,
        fullName: true,
        qcuIdNumber: true,
        role: true,
        ...USER_MODERATION_SELECT,
      },
    });

    if (!target) {
      throw new AppError("User account not found.", 404);
    }
    if (target.id === input.adminId) {
      throw new AppError("You cannot moderate your own administrator account.", 400);
    }
    if (target.role === "ADMIN") {
      throw new AppError("Administrator accounts cannot be moderated.", 403);
    }

    const now = new Date();
    const reason = input.reason?.trim() || null;

    let updateData: Prisma.UserUpdateInput = {};
    let auditAction: string;
    let notification: { title: string; message: string } | null = null;

    switch (input.action) {
      case "BAN": {
        updateData = {
          isBanned: true,
          banReason: reason,
          bannedAt: now,
          bannedByAdminId: input.adminId,
          tokenVersion: { increment: 1 },
          otpCode: null,
          otpExpiresAt: null,
          currentChallenge: null,
        };
        auditAction = AUDIT_ACTIONS.BANNED_USER;
        notification = {
          title: "Account Suspended",
          message: `Your account was suspended by an administrator. Reason: ${reason}`,
        };
        break;
      }

      case "UNBAN": {
        updateData = {
          isBanned: false,
          banReason: null,
          bannedAt: null,
          bannedByAdminId: null,
        };
        auditAction = AUDIT_ACTIONS.UNBANNED_USER;
        notification = {
          title: "Account Reinstated",
          message: reason
            ? `Your account suspension was lifted. Note: ${reason}`
            : "Your account suspension has been lifted by an administrator.",
        };
        break;
      }

      case "KICK": {
        updateData = {
          tokenVersion: { increment: 1 },
          lastKickedAt: now,
          otpCode: null,
          otpExpiresAt: null,
          currentChallenge: null,
        };
        auditAction = AUDIT_ACTIONS.KICKED_USER;
        notification = {
          title: "Active Session Terminated",
          message: `An administrator ended your active session. Reason: ${reason}`,
        };
        break;
      }

      case "RESTRICT": {
        const restrictedUntil = input.durationHours
          ? addHours(now, input.durationHours)
          : null;
        updateData = {
          isRestricted: true,
          restrictionReason: reason,
          restrictedAt: now,
          restrictedUntil,
          restrictedByAdminId: input.adminId,
        };
        auditAction = AUDIT_ACTIONS.RESTRICTED_USER;
        notification = {
          title: "Account Restricted",
          message: `Marketplace transactions are restricted${
            restrictedUntil ? ` until ${restrictedUntil.toLocaleString()}` : ""
          }. Reason: ${reason}`,
        };
        break;
      }

      case "UNRESTRICT": {
        updateData = {
          isRestricted: false,
          restrictionReason: null,
          restrictedAt: null,
          restrictedUntil: null,
          restrictedByAdminId: null,
        };
        auditAction = AUDIT_ACTIONS.UNRESTRICTED_USER;
        notification = {
          title: "Account Restriction Lifted",
          message: reason
            ? `Your marketplace restriction was lifted. Note: ${reason}`
            : "Your marketplace restriction has been lifted by an administrator.",
        };
        break;
      }

      case "MUTE": {
        const mutedUntil = input.durationHours
          ? addHours(now, input.durationHours)
          : null;
        updateData = {
          isMuted: true,
          muteReason: reason,
          mutedAt: now,
          mutedUntil,
          mutedByAdminId: input.adminId,
        };
        auditAction = AUDIT_ACTIONS.MUTED_USER;
        notification = {
          title: "Messaging Muted",
          message: `You are muted from sending order messages${
            mutedUntil ? ` until ${mutedUntil.toLocaleString()}` : ""
          }. Reason: ${reason}`,
        };
        break;
      }

      case "UNMUTE": {
        updateData = {
          isMuted: false,
          muteReason: null,
          mutedAt: null,
          mutedUntil: null,
          mutedByAdminId: null,
        };
        auditAction = AUDIT_ACTIONS.UNMUTED_USER;
        notification = {
          title: "Messaging Unmuted",
          message: reason
            ? `Your messaging mute was lifted. Note: ${reason}`
            : "Your messaging mute has been lifted by an administrator.",
        };
        break;
      }
    }

    return prisma.$transaction(async (tx: any) => {
      const updated = await tx.user.update({
        where: { id: input.userId },
        data: updateData,
        select: SAFE_ADMIN_USER_SELECT,
      });

      await logAudit(tx, {
        actorId: input.adminId,
        subsystem: "ADMIN",
        action: auditAction,
        targetId: input.userId,
        ipAddress: requestIp(input.ipAddress),
        details: {
          targetType: "USER",
          targetRole: target.role,
          targetQcuId: target.qcuIdNumber,
          action: input.action,
          reason,
          durationHours: input.durationHours ?? null,
        },
      });

      if (notification) {
        await NotificationService.create(tx, {
          userId: input.userId,
          type: "MODERATION",
          title: notification.title,
          message: notification.message,
          link: "/account",
          metadata: {
            action: input.action,
            reason,
          },
        });
      }

      return serializeAdminUser(updated, now);
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Admin Product Controls (List All, Review/Moderate Any Status, Delete)
  // ---------------------------------------------------------------------------

  static async listProducts(query: ListAdminProductsQuery) {
    const { page, limit, approvalStatus, storeId, categoryId, search } = query;
    const { skip, take } = skipTake(page, limit);

    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      ...(approvalStatus ? { approvalStatus } : {}),
      ...(storeId ? { storeId } : {}),
      ...(categoryId ? { categoryId } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: "insensitive" } },
              { description: { contains: search, mode: "insensitive" } },
              { store: { name: { contains: search, mode: "insensitive" } } },
              { category: { name: { contains: search, mode: "insensitive" } } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        select: {
          id: true,
          name: true,
          description: true,
          price: true,
          stockQuantity: true,
          imageUrls: true,
          isAvailable: true,
          approvalStatus: true,
          rejectionReason: true,
          createdAt: true,
          updatedAt: true,
          category: { select: { id: true, name: true, slug: true } },
          store: {
            select: {
              id: true,
              name: true,
              slug: true,
              approvalStatus: true,
              isOpen: true,
              sellerProfile: {
                select: {
                  id: true,
                  sellerType: true,
                  verificationStatus: true,
                  user: {
                    select: {
                      id: true,
                      fullName: true,
                      email: true,
                      qcuIdNumber: true,
                      isBanned: true,
                    },
                  },
                },
              },
            },
          },
          _count: {
            select: { orderItems: true },
          },
        },
        orderBy: { updatedAt: "desc" },
        skip,
        take,
      }),
      prisma.product.count({ where }),
    ]);

    return {
      items: items.map((p: any) => ({ ...p, price: Number(p.price) })),
      pagination: buildPagination(page, limit, total),
    };
  }

  static async moderateProduct(input: {
    adminId: string;
    productId: string;
    status: VerificationStatus;
    reason?: string;
    ipAddress?: string | null;
  }) {
    const product = await prisma.product.findUnique({
      where: { id: input.productId },
      select: {
        id: true,
        name: true,
        approvalStatus: true,
        deletedAt: true,
        store: {
          select: {
            id: true,
            name: true,
            approvalStatus: true,
            sellerProfile: { select: { userId: true } },
          },
        },
      },
    });

    if (!product || product.deletedAt) {
      throw new AppError("Product not found.", 404);
    }

    if (product.store.sellerProfile.userId === input.adminId) {
      throw new AppError("An admin cannot moderate their own product.", 400);
    }

    if (
      input.status === "VERIFIED" &&
      product.store.approvalStatus !== "VERIFIED"
    ) {
      throw new AppError(
        "The store must be VERIFIED before its products can be approved.",
        409
      );
    }

    const reason = input.reason?.trim() || null;

    return prisma.$transaction(async (tx: any) => {
      const updated = await tx.product.update({
        where: { id: input.productId },
        data: {
          approvalStatus: input.status,
          rejectionReason: input.status === "REJECTED" ? reason : null,
        },
        select: {
          id: true,
          name: true,
          price: true,
          stockQuantity: true,
          isAvailable: true,
          approvalStatus: true,
          rejectionReason: true,
          updatedAt: true,
        },
      });

      const action =
        input.status === "VERIFIED"
          ? AUDIT_ACTIONS.APPROVED_PRODUCT
          : input.status === "REJECTED"
          ? AUDIT_ACTIONS.REJECTED_PRODUCT
          : "PRODUCT_REVIEW_REOPENED";

      await logAudit(tx, {
        actorId: input.adminId,
        subsystem: "MARKETPLACE",
        action,
        targetId: input.productId,
        ipAddress: requestIp(input.ipAddress),
        details: {
          targetType: "PRODUCT",
          storeId: product.store.id,
          previousStatus: product.approvalStatus,
          newStatus: input.status,
          reason,
        },
      });

      await NotificationService.create(tx, {
        userId: product.store.sellerProfile.userId,
        type: "PRODUCT_MODERATION",
        title:
          input.status === "VERIFIED"
            ? `Product Approved: ${product.name}`
            : input.status === "REJECTED"
            ? `Product Rejected / Removed from Catalog: ${product.name}`
            : `Product Returned for Review: ${product.name}`,
        message:
          input.status === "VERIFIED"
            ? `Your listing "${product.name}" is approved and live in the marketplace.`
            : reason
            ? `Your listing "${product.name}" was set to ${input.status}. Reason: ${reason}`
            : `Your listing "${product.name}" status was updated to ${input.status}.`,
        link: "/seller/products",
        metadata: {
          productId: input.productId,
          status: input.status,
          reason,
        },
      });

      return { ...updated, price: Number(updated.price) };
    });
  }

  static async deleteProduct(input: {
    adminId: string;
    productId: string;
    reason: string;
    ipAddress?: string | null;
  }) {
    const product = await prisma.product.findUnique({
      where: { id: input.productId },
      select: {
        id: true,
        name: true,
        deletedAt: true,
        approvalStatus: true,
        store: {
          select: {
            id: true,
            name: true,
            sellerProfile: { select: { userId: true } },
          },
        },
        _count: {
          select: { orderItems: true },
        },
      },
    });

    if (!product || product.deletedAt) {
      throw new AppError("Product not found.", 404);
    }

    const now = new Date();
    const reason = input.reason.trim();
    const hasOrders = product._count.orderItems > 0;

    return prisma.$transaction(async (tx: any) => {
      if (hasOrders) {
        // Preserve historical OrderItem foreign-key integrity while removing the product everywhere.
        await tx.cartItem.deleteMany({ where: { productId: product.id } });
        await tx.product.update({
          where: { id: product.id },
          data: {
            deletedAt: now,
            deletedByAdminId: input.adminId,
            deletionReason: reason,
            isAvailable: false,
            approvalStatus: "REJECTED",
            rejectionReason: reason,
          },
        });
      } else {
        await tx.product.delete({
          where: { id: product.id },
        });
      }

      await logAudit(tx, {
        actorId: input.adminId,
        subsystem: "MARKETPLACE",
        action: AUDIT_ACTIONS.DELETED_PRODUCT,
        targetId: product.id,
        ipAddress: requestIp(input.ipAddress),
        details: {
          targetType: "PRODUCT",
          productName: product.name,
          storeId: product.store.id,
          storeName: product.store.name,
          deletionMode: hasOrders ? "SOFT" : "HARD",
          reason,
        },
      });

      await NotificationService.create(tx, {
        userId: product.store.sellerProfile.userId,
        type: "PRODUCT_MODERATION",
        title: `Product Deleted by Admin: ${product.name}`,
        message: `Your listing "${product.name}" was removed by an administrator. Reason: ${reason}`,
        link: "/seller/products",
        metadata: {
          productId: product.id,
          reason,
          deletionMode: hasOrders ? "SOFT" : "HARD",
        },
      });

      return {
        id: product.id,
        name: product.name,
        deleted: true,
        deletionMode: hasOrders ? "SOFT" : "HARD",
      };
    });
  }
}
