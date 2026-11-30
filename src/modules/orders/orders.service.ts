import { randomUUID } from "node:crypto";
import {
  prisma,
  Prisma,
  DeliveryMethod,
  PaymentMethod,
  OrderStatus,
  UserRole,
} from "../../config/db";
import { AppError } from "../../utils/AppError";
import { AUDIT_ACTIONS, logAudit } from "../../utils/audit";
import { InventoryService } from "../marketplace/inventory.service";
import {
  assertRoleCanSetStatus,
  assertValidTransition,
} from "./order.state";
import { PayMongoService } from "./paymongo.service";
import { env } from "../../config/env";
import { parseDateRangeFilter, splitCsvParam } from "../../utils/queryFilters";
import {
  formatBanMessage,
  formatMuteMessage,
  formatRestrictionMessage,
  isEffectivelyMuted,
  isEffectivelyRestricted,
} from "../../utils/moderation";
import {
  hasPerishableOrderItems,
  PERISHABLE_NON_CANCELLABLE_MESSAGE,
  withPerishableOrder,
} from "../../utils/perishable";
type CheckoutData = {
  buyerId: string;
  deliveryMethod: DeliveryMethod;
  paymentMethod: PaymentMethod;
  campusBuilding?: string;
  campusRoomNumber?: string;
  pickupInstructions?: string;
  deliveryNotes?: string;
  buyerContactNumber?: string;
  idempotencyKey?: string;
  ipAddress?: string | null;
  items?: Array<{ productId: string; quantity: number }>;
  cartItemIds?: string[];
  storeId?: string;
};

const PENDING_PAYMENT_WINDOW_MS = 30 * 60 * 1000;

function normalizeContactNumber(raw?: string | null): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.startsWith("63") && digits.length >= 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith("09") && digits.length >= 11) {
    digits = digits.slice(1);
  }
  if (digits.length === 10 && digits.startsWith("9")) {
    return `+63 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6, 10)}`;
  }
  const trimmed = raw.trim();
  return trimmed || null;
}

const orderItemWithCategory = {
  include: {
    product: {
      select: {
        id: true,
        categoryId: true,
        category: { select: { id: true, name: true, slug: true } },
      },
    },
  },
} as const;

const orderDetails = {
  items: orderItemWithCategory,
  payment: true,
  store: { select: { id: true, name: true, pickupLocation: true } },
  statusHistory: { orderBy: { createdAt: "asc" as const } },
  refundRequests: { orderBy: { createdAt: "desc" as const } },
} as const;

export class OrdersService {
  private static activeCheckouts = new Set<string>();

  /**
   * Asserts whether an actor (buyer, seller of the store, or admin) has permission
   * to access or interact with an order.
   */
  static async assertCanAccessOrder(
    orderId: string,
    actor: { id: string; role: UserRole }
  ) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: orderItemWithCategory,
        store: {
          select: {
            id: true,
            name: true,
            sellerProfile: { select: { userId: true } },
          },
        },
      },
    });

    if (!order) {
      throw new AppError("Order not found.", 404);
    }

    if (actor.role === "ADMIN") return order;
    if (order.buyerId === actor.id) return order;
    if (
      actor.role === "SELLER" &&
      order.store.sellerProfile?.userId === actor.id
    ) {
      return order;
    }

    throw new AppError(
      "You do not have permission to view or manage this order.",
      403
    );
  }

  /**
   * Automatically expires abandoned PENDING_PAYMENT orders past their 30-minute window
   * and restores reserved inventory.
   */
  static async expireStalePendingOrders() {
    const now = new Date();
    const fallbackCutoff = new Date(now.getTime() - PENDING_PAYMENT_WINDOW_MS);

    const staleOrders = await prisma.order.findMany({
      where: {
        orderStatus: "PENDING_PAYMENT",
        payment: { is: { status: "PENDING" } },
        OR: [
          { expiresAt: { lt: now } },
          { expiresAt: null, createdAt: { lt: fallbackCutoff } },
        ],
      },
      select: {
        id: true,
        orderNumber: true,
        buyerId: true,
      },
      take: 50,
    });

    for (const stale of staleOrders) {
      await prisma.$transaction(async (tx) => {
        const payment = await tx.paymentTransaction.findUnique({
          where: { orderId: stale.id },
          select: { status: true },
        });
        if (!payment || payment.status !== "PENDING") return;

        const changed = await tx.order.updateMany({
          where: { id: stale.id, orderStatus: "PENDING_PAYMENT" },
          data: {
            orderStatus: "EXPIRED",
            cancelledAt: now,
            cancellationReason: "Payment window expired automatically.",
          },
        });
        if (changed.count !== 1) return;

        await InventoryService.restoreOrderStock(tx, stale.id);
        await tx.paymentTransaction.updateMany({
          where: { orderId: stale.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: stale.id,
            fromStatus: "PENDING_PAYMENT",
            toStatus: "EXPIRED",
            actorId: null,
            actorRole: null,
            reason: "Payment window expired automatically.",
          },
        });
        await tx.notification.create({
          data: {
            userId: stale.buyerId,
            type: "ORDER_EXPIRED",
            title: "Order Expired",
            message: `Order #${stale.orderNumber} expired because payment was not completed within 30 minutes.`,
            link: `/orders/${stale.id}`,
            orderId: stale.id,
          },
        });
        await logAudit(tx, {
          actorId: stale.buyerId,
          subsystem: "ORDERS",
          action: AUDIT_ACTIONS.ORDER_EXPIRED,
          targetId: stale.id,
          details: {
            orderNumber: stale.orderNumber,
            triggeredBy: "SYSTEM_AUTO_EXPIRY",
          },
        });
      });
    }
  }

  private static buildOrderQueryArgs(query: {
    search?: string;
    status?: string;
    paymentStatus?: string;
    paymentMethod?: "CASH" | "GCASH_PAYMONGO";
    deliveryMethod?: "ROOM_TO_ROOM" | "PICKUP";
    from?: string;
    to?: string;
    sort?: "newest" | "oldest" | "total_desc" | "total_asc";
    page?: number;
    limit?: number;
  } = {}) {
    const statuses = splitCsvParam(query.status);
    const paymentStatuses = splitCsvParam(query.paymentStatus);
    const createdAt = parseDateRangeFilter(query.from, query.to);

    const where: any = {
      ...(statuses.length > 0 ? { orderStatus: { in: statuses } } : {}),
      ...(paymentStatuses.length > 0 ? { payment: { is: { status: { in: paymentStatuses } } } } : {}),
      ...(query.paymentMethod ? { paymentMethod: query.paymentMethod } : {}),
      ...(query.deliveryMethod ? { deliveryMethod: query.deliveryMethod } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(query.search
        ? {
            OR: [
              { orderNumber: { contains: query.search, mode: "insensitive" } },
              { buyer: { fullName: { contains: query.search, mode: "insensitive" } } },
              { buyer: { qcuIdNumber: { contains: query.search, mode: "insensitive" } } },
              { store: { name: { contains: query.search, mode: "insensitive" } } },
              { items: { some: { productNameSnapshot: { contains: query.search, mode: "insensitive" } } } },
            ],
          }
        : {}),
    };

    const orderBy =
      query.sort === "oldest"
        ? { createdAt: "asc" as const }
        : query.sort === "total_desc"
          ? { totalAmount: "desc" as const }
          : query.sort === "total_asc"
            ? { totalAmount: "asc" as const }
            : { createdAt: "desc" as const };

    const take = query.limit && query.limit > 0 ? Math.min(100, Number(query.limit)) : undefined;
    const skip = take && query.page && query.page > 0 ? (Number(query.page) - 1) * take : undefined;

    return { where, orderBy, ...(skip !== undefined ? { skip } : {}), ...(take !== undefined ? { take } : {}) };
  }

  /**
   * Fetches the order history for the authenticated buyer.
   */
  static async getUserOrders(buyerId: string, query: Parameters<typeof OrdersService.buildOrderQueryArgs>[0] = {}) {
    await this.expireStalePendingOrders().catch(() => { });
    const args = this.buildOrderQueryArgs(query);

    const orders = await prisma.order.findMany({
      where: { buyerId, ...args.where },
      include: {
        store: { select: { id: true, name: true, pickupLocation: true } },
        items: orderItemWithCategory,
        payment: {
          select: {
            id: true,
            amount: true,
            refundedAmount: true,
            method: true,
            status: true,
            paymongoCheckoutId: true,
            paymongoPaymentIntentId: true,
            checkoutUrl: true,
            checkoutExpiresAt: true,
            paidAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        refundRequests: {
          select: {
            id: true,
            status: true,
            type: true,
            requestedAmount: true,
            approvedAmount: true,
          },
        },
        reviews: {
          select: {
            id: true,
            productId: true,
            orderItemId: true,
            rating: true,
            comment: true,
            createdAt: true,
          },
        },
        _count: { select: { messages: true } },
      },
      orderBy: args.orderBy,
      ...(args.skip !== undefined ? { skip: args.skip } : {}),
      ...(args.take !== undefined ? { take: args.take } : {}),
    });

    return orders.map(withPerishableOrder);
  }

  /**
   * Fetches incoming orders received by the authenticated seller's store.
   */
  static async getSellerOrders(sellerUserId: string, query: Parameters<typeof OrdersService.buildOrderQueryArgs>[0] = {}) {
    await this.expireStalePendingOrders().catch(() => { });

    const store = await prisma.store.findFirst({
      where: { sellerProfile: { userId: sellerUserId } },
      select: { id: true, name: true },
    });

    if (!store) {
      throw new AppError("No registered store found for this seller account.", 404);
    }

    const args = this.buildOrderQueryArgs(query);

    const orders = await prisma.order.findMany({
      where: { storeId: store.id, ...args.where },
      include: {
        buyer: {
          select: {
            id: true,
            fullName: true,
            email: true,
            qcuIdNumber: true,
            contactNumber: true,
          },
        },
        items: orderItemWithCategory,
        payment: {
          select: {
            id: true,
            amount: true,
            refundedAmount: true,
            method: true,
            status: true,
            paymongoCheckoutId: true,
            paymongoPaymentIntentId: true,
            paidAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        statusHistory: { orderBy: { createdAt: "asc" } },
        refundRequests: { orderBy: { createdAt: "desc" } },
        _count: { select: { messages: true } },
      },
      orderBy: args.orderBy,
      ...(args.skip !== undefined ? { skip: args.skip } : {}),
      ...(args.take !== undefined ? { take: args.take } : {}),
    });

    return orders.map(withPerishableOrder);
  }

  /**
   * Fetches a single order by ID with authorization check.
   */
  static async getOrderById(
    orderId: string,
    actor: { id: string; role: UserRole }
  ) {
    await this.expireStalePendingOrders().catch(() => { });
    await this.assertCanAccessOrder(orderId, actor);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: {
        store: {
          select: {
            id: true,
            name: true,
            pickupLocation: true,
            sellerProfile: { select: { userId: true, sellerType: true } },
          },
        },
        buyer: {
          select: {
            id: true,
            fullName: true,
            email: true,
            qcuIdNumber: true,
            memberType: true,
            contactNumber: true,
          },
        },
        items: orderItemWithCategory,
        payment: {
          select: {
            id: true,
            amount: true,
            refundedAmount: true,
            method: true,
            status: true,
            paymongoCheckoutId: true,
            paymongoPaymentIntentId: true,
            checkoutUrl: true,
            checkoutExpiresAt: true,
            paidAt: true,
            createdAt: true,
            updatedAt: true,
          },
        },
        statusHistory: { orderBy: { createdAt: "asc" } },
        refundRequests: { orderBy: { createdAt: "desc" } },
        reviews: {
          select: {
            id: true,
            productId: true,
            orderItemId: true,
            rating: true,
            comment: true,
            createdAt: true,
          },
        },
        messages: {
          include: {
            sender: {
              select: {
                id: true,
                fullName: true,
                role: true,
              },
            },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    return withPerishableOrder(order);
  }

  /**
   * Retrieves designated campus pickup locations and list of campus buildings.
   */
  static async getPickupLocations() {
    const stores = await prisma.store.findMany({
      where: {
        approvalStatus: "VERIFIED",
        isOpen: true,
        pickupLocation: { not: null },
      },
      select: {
        id: true,
        name: true,
        pickupLocation: true,
      },
    });

    const campusBuildings = [
      "Belmonte Hall (Academic Building 1)",
      "Bautista Hall (Academic Building 2)",
      "TechVoc Building",
      "Administration Building",
      "Student Center / Lobby",
      "University Library Building",
      "San Bartolome Gymnasium",
    ];

    return {
      pickupStores: stores,
      campusBuildings,
    };
  }

  /**
   * Fetches the messages/notes communication log for an order.
   */
  static async getOrderMessages(
    orderId: string,
    actor: { id: string; role: UserRole }
  ) {
    await this.assertCanAccessOrder(orderId, actor);

    return prisma.orderMessage.findMany({
      where: { orderId },
      include: {
        sender: {
          select: {
            id: true,
            fullName: true,
            role: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * Appends an order message or note between buyer and seller.
   */
  static async createOrderMessage(
    orderId: string,
    senderId: string,
    messageText: string,
    actor: { id: string; role: UserRole }
  ) {
    const sender = await prisma.user.findUnique({
      where: { id: senderId },
      select: {
        id: true,
        isBanned: true,
        banReason: true,
        isMuted: true,
        muteReason: true,
        mutedUntil: true,
      },
    });
    if (!sender) {
      throw new AppError("User account not found.", 404);
    }
    if (sender.isBanned) {
      throw new AppError(formatBanMessage(sender.banReason), 403);
    }
    if (isEffectivelyMuted(sender)) {
      throw new AppError(
        formatMuteMessage(sender.muteReason, sender.mutedUntil),
        403
      );
    }

    const order = await this.assertCanAccessOrder(orderId, actor);
    const sellerUserId = order.store.sellerProfile?.userId;

    let conversationId = order.conversationId;
    if (!conversationId) {
      if (!sellerUserId) {
        throw new AppError("Seller account not found.", 404);
      }
      const conversation = await prisma.conversation.upsert({
        where: {
          buyerId_sellerId: {
            buyerId: order.buyerId,
            sellerId: sellerUserId,
          },
        },
        create: {
          buyerId: order.buyerId,
          sellerId: sellerUserId,
        },
        update: {},
      });
      conversationId = conversation.id;
    }

    const created = await prisma.orderMessage.create({
      data: {
        orderId,
        conversationId,
        senderId,
        message: messageText,
      },
      include: {
        sender: {
          select: {
            id: true,
            fullName: true,
            role: true,
          },
        },
      },
    });

    await prisma.conversation.update({
      where: { id: conversationId },
      data: { updatedAt: created.createdAt },
    });

    const recipientId =
      senderId === order.buyerId ? sellerUserId : order.buyerId;
    if (recipientId && recipientId !== senderId) {
      const link =
        recipientId === order.buyerId
          ? `/orders/${order.id}`
          : `/seller/messages?orderId=${order.id}`;
      await prisma.notification
        .create({
          data: {
            userId: recipientId,
            type: "ORDER_MESSAGE",
            title: `New Message on #${order.orderNumber}`,
            message: `${created.sender.fullName}: ${messageText.slice(0, 120)}`,
            link,
            orderId: order.id,
          },
        })
        .catch(() => { });
    }

    return created;
  }

  /**
   * Checks out the buyer's persisted cart. A separate order is created for each seller.
   */
  static async createOrder(data: CheckoutData) {
    await this.expireStalePendingOrders().catch(() => { });

    if (data.idempotencyKey) {
      const existing = await prisma.order.findMany({
        where: { buyerId: data.buyerId, idempotencyKey: data.idempotencyKey },
        include: orderDetails,
        orderBy: { createdAt: "asc" },
      });
      if (existing.length > 0) {
        return { orders: existing.map(withPerishableOrder), deduplicated: true };
      }
    }

    if (this.activeCheckouts.has(data.buyerId)) {
      throw new AppError("A checkout is already in progress for this cart.", 409);
    }
    this.activeCheckouts.add(data.buyerId);
    try {
      return await this.createOrderFromCart(data);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002" &&
        data.idempotencyKey
      ) {
        const existing = await prisma.order.findMany({
          where: { buyerId: data.buyerId, idempotencyKey: data.idempotencyKey },
          include: orderDetails,
          orderBy: { createdAt: "asc" },
        });
        if (existing.length > 0) {
          return { orders: existing.map(withPerishableOrder), deduplicated: true };
        }
      }
      throw error;
    } finally {
      this.activeCheckouts.delete(data.buyerId);
    }
  }

  private static async createOrderFromCart(data: CheckoutData) {
    const buyer = await prisma.user.findUnique({
      where: { id: data.buyerId },
      select: {
        id: true,
        isBanned: true,
        banReason: true,
        isRestricted: true,
        restrictionReason: true,
        restrictedUntil: true,
      },
    });
    if (!buyer) {
      throw new AppError("Buyer account not found.", 404);
    }
    if (buyer.isBanned) {
      throw new AppError(formatBanMessage(buyer.banReason), 403);
    }
    if (isEffectivelyRestricted(buyer)) {
      throw new AppError(
        formatRestrictionMessage(buyer.restrictionReason, buyer.restrictedUntil),
        403
      );
    }

    const isDirectCheckout = Boolean(data.items && data.items.length > 0);
    let checkoutItems: Array<{
      id?: string;
      productId: string;
      quantity: number;
      product: any;
    }> = [];
    let cartId: string | null = null;

    if (isDirectCheckout && data.items) {
      const productIds = data.items.map((i) => i.productId);
      const products = await prisma.product.findMany({
        where: { id: { in: productIds } },
        include: {
          store: {
            include: {
              sellerProfile: {
                select: {
                  userId: true,
                  verificationStatus: true,
                  isPaymongoVerified: true,
                  paymongoSubAccountId: true,
                  user: {
                    select: {
                      id: true,
                      isBanned: true,
                      isRestricted: true,
                      restrictedUntil: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      const productMap = new Map(products.map((p) => [p.id, p]));
      for (const item of data.items) {
        const prod = productMap.get(item.productId);
        if (!prod) {
          throw new AppError(`Product with ID "${item.productId}" not found.`, 404);
        }
        checkoutItems.push({
          productId: item.productId,
          quantity: item.quantity,
          product: prod,
        });
      }
    } else {
      const cart = await prisma.cart.findUnique({
        where: { userId: data.buyerId },
        include: {
          items: {
            include: {
              product: {
                include: {
                  store: {
                    include: {
                      sellerProfile: {
                        select: {
                          userId: true,
                          verificationStatus: true,
                          isPaymongoVerified: true,
                          paymongoSubAccountId: true,
                          user: {
                            select: {
                              id: true,
                              isBanned: true,
                              isRestricted: true,
                              restrictedUntil: true,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (!cart?.items.length) throw new AppError("Your cart is empty.", 400);
      cartId = cart.id;
      checkoutItems = cart.items;
    }

    const byStore = new Map<string, typeof checkoutItems>();
    for (const item of checkoutItems) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1) {
        throw new AppError("Order contains an invalid quantity.", 400);
      }
      const bucket = byStore.get(item.product.storeId) ?? [];
      bucket.push(item);
      byStore.set(item.product.storeId, bucket);
    }

    // Validate every seller, product status, stock, and PayMongo readiness
    for (const items of byStore.values()) {
      const store = items[0].product.store;
      const storeOwner = store.sellerProfile?.user;
      if (
        !store.isOpen ||
        store.approvalStatus !== "VERIFIED" ||
        store.sellerProfile?.verificationStatus !== "VERIFIED" ||
        storeOwner?.isBanned ||
        (storeOwner && isEffectivelyRestricted(storeOwner))
      ) {
        throw new AppError(
          `Store "${store.name}" is currently unavailable for checkout.`,
          409
        );
      }

      if (store.sellerProfile?.userId === data.buyerId) {
        throw new AppError(
          `You cannot purchase items from your own store ("${store.name}").`,
          400
        );
      }

      // SIA Rule: Sellers without verified PayMongo linked account accept Cash only
      if (
        data.paymentMethod === "GCASH_PAYMONGO" &&
        !store.sellerProfile?.isPaymongoVerified
      ) {
        throw new AppError(
          `Store "${store.name}" has not completed PayMongo sub-account verification to accept GCash. Please select CASH or order separately.`,
          400
        );
      }

      for (const item of items) {
        const product = item.product;
        if (
          product.deletedAt !== null ||
          !product.isAvailable ||
          product.approvalStatus !== "VERIFIED"
        ) {
          throw new AppError(
            `Product "${product.name}" is no longer available for purchase.`,
            409
          );
        }
        if (product.stockQuantity < item.quantity) {
          throw new AppError(
            `Insufficient stock for "${product.name}". Available: ${product.stockQuantity}.`,
            409
          );
        }
      }
    }

    // Perform atomic transaction: deduct stock, create orders and payments
    const now = new Date();
    const pendingExpiry =
      data.paymentMethod === "GCASH_PAYMONGO"
        ? new Date(now.getTime() + PENDING_PAYMENT_WINDOW_MS)
        : null;
    const normalizedContact = normalizeContactNumber(data.buyerContactNumber);

    const createdOrders = await prisma.$transaction(async (tx) => {
      const orders = [];
      for (const [storeId, items] of byStore) {
        const store = items[0].product.store;
        const sellerId = store.sellerProfile?.userId;
        if (!sellerId) {
          throw new AppError("Seller account not found.", 404);
        }
        const conversation = await tx.conversation.upsert({
          where: {
            buyerId_sellerId: {
              buyerId: data.buyerId,
              sellerId,
            },
          },
          create: {
            buyerId: data.buyerId,
            sellerId,
          },
          update: {
            updatedAt: now,
          },
        });
        const lines = items.map(({ product, quantity }) => ({
          productId: product.id,
          quantity,
          productNameSnapshot: product.name,
          unitPriceSnapshot: product.price,
          subtotal: Number((Number(product.price) * quantity).toFixed(2)),
        }));
        const totalAmount = Number(
          lines.reduce((sum, line) => sum + line.subtotal, 0).toFixed(2)
        );
        const orderNumber = `BZQ-${new Date()
          .toISOString()
          .slice(0, 10)
          .replace(/-/g, "")}-${randomUUID().slice(0, 8).toUpperCase()}`;
        const initialStatus: OrderStatus =
          data.paymentMethod === "GCASH_PAYMONGO"
            ? "PENDING_PAYMENT"
            : "PENDING_CONFIRMATION";

        await InventoryService.deductStock(
          tx,
          items.map(({ productId, quantity }) => ({ productId, quantity }))
        );

        const order = await tx.order.create({
          data: {
            orderNumber,
            buyerId: data.buyerId,
            storeId,
            conversationId: conversation.id,
            deliveryMethod: data.deliveryMethod,
            paymentMethod: data.paymentMethod,
            campusBuilding: data.campusBuilding || null,
            campusRoomNumber: data.campusRoomNumber || null,
            pickupInstructions: data.pickupInstructions || null,
            deliveryNotes: data.deliveryNotes || null,
            buyerContactNumber: normalizedContact,
            idempotencyKey: data.idempotencyKey || null,
            expiresAt: pendingExpiry,
            totalAmount,
            orderStatus: initialStatus,
            items: { create: lines },
            payment: {
              create: {
                amount: totalAmount,
                method: data.paymentMethod,
                status: "PENDING",
                sellerSubAccountId:
                  data.paymentMethod === "GCASH_PAYMONGO"
                    ? store.sellerProfile?.paymongoSubAccountId || null
                    : null,
              },
            },
            statusHistory: {
              create: {
                fromStatus: null,
                toStatus: initialStatus,
                actorId: data.buyerId,
                actorRole: "BUYER",
                reason: "Order placed",
              },
            },
          },
          include: orderDetails,
        });

        await tx.conversationTicket.create({
          data: {
            conversationId: conversation.id,
            orderId: order.id,
          },
        });

        if (store.sellerProfile?.userId) {
          await tx.notification.create({
            data: {
              userId: store.sellerProfile.userId,
              type: "ORDER_CREATED",
              title: "New Campus Order",
              message: `New order #${orderNumber} placed for ${store.name}.`,
              link: `/seller/orders?orderId=${order.id}`,
              orderId: order.id,
            },
          });
        }

        await logAudit(tx, {
          actorId: data.buyerId,
          subsystem: "ORDERS",
          action: AUDIT_ACTIONS.ORDER_CREATED,
          targetId: order.id,
          ipAddress: data.ipAddress ?? null,
          details: {
            orderNumber,
            storeId,
            totalAmount,
            paymentMethod: data.paymentMethod,
            deliveryMethod: data.deliveryMethod,
          },
        });

        orders.push(order);
      }

      if (data.paymentMethod === "CASH") {
        const targetCartId =
          cartId ??
          (data.cartItemIds && data.cartItemIds.length > 0
            ? (
              await tx.cart.findUnique({
                where: { userId: data.buyerId },
                select: { id: true },
              })
            )?.id ?? null
            : null);

        if (targetCartId) {
          if (data.cartItemIds && data.cartItemIds.length > 0) {
            await tx.cartItem.deleteMany({
              where: {
                cartId: targetCartId,
                id: { in: data.cartItemIds },
              },
            });
          } else if (!isDirectCheckout) {
            await tx.cartItem.deleteMany({
              where: {
                cartId: targetCartId,
                OR: checkoutItems.map((item) => ({
                  ...(item.id ? { id: item.id } : { productId: item.productId }),
                })),
              },
            });
          }
        }
      }
      return orders;
    });

    const orderIds = createdOrders.map((order) => order.id);

    if (data.paymentMethod === "GCASH_PAYMONGO") {
      try {
        const results = await Promise.allSettled(
          createdOrders.map(async (order) => {
            const items = order.items.map((item) => ({
              name: item.productNameSnapshot,
              amount: Math.round(Number(item.unitPriceSnapshot) * 100),
              quantity: item.quantity,
            }));
            const session = await PayMongoService.createCheckoutSession({
              orderId: order.id,
              orderNumber: order.orderNumber,
              items,
              successUrl: `${env.FRONTEND_URL}/checkout/success?order=${order.orderNumber}`,
              cancelUrl: `${env.FRONTEND_URL}/checkout/cancel?order=${order.orderNumber}`,
              sellerSubAccountId: order.payment?.sellerSubAccountId || null,
            });

            await prisma.paymentTransaction.update({
              where: { orderId: order.id },
              data: {
                paymongoCheckoutId: session.checkoutSessionId,
                checkoutUrl: session.checkoutUrl,
                checkoutExpiresAt: new Date(Date.now() + PENDING_PAYMENT_WINDOW_MS),
              },
            });

            return { ...order, checkoutUrl: session.checkoutUrl };
          })
        );

        const failedSessionCreation = results.some(
          (result) => result.status === "rejected"
        );

        if (failedSessionCreation) {
          await this.cancelUnpaidOrders(orderIds, "FAILED");
          throw new AppError(
            "Payment session creation failed. The cart was kept for retry.",
            502
          );
        }

        const withCheckout = results.map(
          (result) =>
            (
              result as PromiseFulfilledResult<
                (typeof createdOrders)[number] & { checkoutUrl: string }
              >
            ).value
        );

        // Clear cart items only after PayMongo sessions are initialized
        if (!isDirectCheckout && cartId) {
          await prisma.cartItem.deleteMany({
            where: {
              cartId,
              OR: checkoutItems.map((item) => ({
                ...(item.id ? { id: item.id } : { productId: item.productId }),
              })),
            },
          });
        }

        return { orders: withCheckout.map(withPerishableOrder) };
      } catch (error) {
        if (error instanceof AppError) throw error;
        await this.cancelUnpaidOrders(orderIds, "FAILED");
        throw new AppError(
          "Payment session creation failed. The cart was kept for retry.",
          502
        );
      }
    }

    if (data.paymentMethod === "CASH") {
      for (const order of createdOrders) {
        void PayMongoService.dispatchOrderReceiptEmail(order.id, "order_placed");
      }
    }

    return { orders: createdOrders.map(withPerishableOrder) };
  }

  /**
   * Atomic rollback for unpaid orders; safely cancels order and restores inventory.
   */
  static async cancelUnpaidOrders(
    orderIds: string[],
    paymentStatus: "FAILED" | "CANCELLED"
  ) {
    for (const orderId of orderIds) {
      const existingPayment = await prisma.paymentTransaction.findUnique({
        where: { orderId },
        select: { status: true, method: true, paymongoCheckoutId: true },
      });
      if (!existingPayment || existingPayment.status !== "PENDING") continue;

      if (
        existingPayment.method === "GCASH_PAYMONGO" &&
        existingPayment.paymongoCheckoutId
      ) {
        try {
          await PayMongoService.expireCheckoutSession(
            existingPayment.paymongoCheckoutId
          );
        } catch {
          // Keep stock reserved if the session may already be paid or processing.
          continue;
        }
      }

      await prisma.$transaction(async (tx) => {
        const payment = await tx.paymentTransaction.findUnique({
          where: { orderId },
          select: { status: true },
        });
        if (!payment || payment.status !== "PENDING") return;

        const reasonText =
          paymentStatus === "FAILED"
            ? "Payment session creation failed."
            : "Unpaid order cancelled.";

        const changed = await tx.order.updateMany({
          where: { id: orderId, orderStatus: "PENDING_PAYMENT" },
          data: {
            orderStatus: paymentStatus,
            cancelledAt: new Date(),
            cancellationReason: reasonText,
          },
        });
        if (changed.count !== 1) return;

        await InventoryService.restoreOrderStock(tx, orderId);
        await tx.paymentTransaction.updateMany({
          where: { orderId, status: "PENDING" },
          data: { status: paymentStatus },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId,
            fromStatus: "PENDING_PAYMENT",
            toStatus: paymentStatus,
            reason: reasonText,
          },
        });
      });
    }
  }

  /**
   * Updates an order's status with delivery method, role, and reason constraints.
   */
  static async updateStatus(
    orderId: string,
    status: OrderStatus,
    actor: { id: string; role: UserRole },
    reason?: string,
    ipAddress?: string | null
  ) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        items: orderItemWithCategory,
        store: {
          select: {
            id: true,
            name: true,
            sellerProfile: { select: { userId: true } },
          },
        },
        payment: {
          select: {
            id: true,
            amount: true,
            status: true,
            method: true,
            paymongoCheckoutId: true,
          },
        },
      },
    });

    if (!order) throw new AppError("Order not found.", 404);

    const isOrderBuyer = order.buyerId === actor.id;
    const isStoreSeller = order.store.sellerProfile?.userId === actor.id;
    let effectiveRole: UserRole;

    // Determine the contextual role of the actor for this specific order
    if (actor.role === "ADMIN") {
      effectiveRole = "ADMIN";
      assertRoleCanSetStatus("ADMIN", status);
    } else if (isStoreSeller) {
      effectiveRole = "SELLER";
      assertRoleCanSetStatus("SELLER", status);
    } else if (isOrderBuyer) {
      effectiveRole = "BUYER";
      assertRoleCanSetStatus("BUYER", status);
      if (status === "COMPLETED") {
        if (!["READY_FOR_PICKUP", "OUT_FOR_DELIVERY"].includes(order.orderStatus)) {
          throw new AppError(
            "You can only confirm receipt once your order is ready for pickup or out for delivery.",
            403
          );
        }
      } else if (
        status !== "CANCELLED" ||
        !["PENDING_PAYMENT", "PENDING_CONFIRMATION"].includes(order.orderStatus) ||
        order.payment?.status === "PAID"
      ) {
        throw new AppError(
          "Buyers may only cancel their own unpaid orders awaiting payment or confirmation.",
          403
        );
      } else if (hasPerishableOrderItems(order.items)) {
        throw new AppError(PERISHABLE_NON_CANCELLABLE_MESSAGE, 403);
      }
    } else {
      throw new AppError(
        "You do not have permission to modify this order.",
        403
      );
    }

    const trimmedReason = reason?.trim() || "";
    if ((status === "CANCELLED" || status === "REJECTED") && trimmedReason.length < 5) {
      throw new AppError(
        "A cancellation or rejection reason of at least 5 characters is required.",
        400
      );
    }

    assertValidTransition(order.orderStatus, status, order.deliveryMethod);

    if (
      order.payment?.method === "GCASH_PAYMONGO" &&
      order.payment.status !== "PAID" &&
      !["CANCELLED", "REJECTED", "EXPIRED", "FAILED"].includes(status)
    ) {
      throw new AppError(
        "GCash payment must be confirmed before order fulfillment.",
        409
      );
    }

    const isCancelOrReject = status === "CANCELLED" || status === "REJECTED";
    if (isCancelOrReject && order.payment?.status === "PAID") {
      const canSellerCancelPaid =
        effectiveRole === "SELLER" &&
        ["PENDING_CONFIRMATION", "PREPARING"].includes(order.orderStatus);
      if (effectiveRole !== "ADMIN" && !canSellerCancelPaid) {
        throw new AppError(
          "Paid orders already ready or in transit require Admin mediation or a refund request.",
          409
        );
      }
    }

    if (
      isCancelOrReject &&
      order.payment?.method === "GCASH_PAYMONGO" &&
      order.payment.status === "PENDING" &&
      order.payment.paymongoCheckoutId &&
      env.PAYMONGO_SECRET_KEY
    ) {
      await PayMongoService.expireCheckoutSession(
        order.payment.paymongoCheckoutId
      );
    }

    const now = new Date();
    const orderUpdateData: Prisma.OrderUpdateManyMutationInput = {
      orderStatus: status,
    };

    if (status === "PENDING_CONFIRMATION") {
      orderUpdateData.confirmedAt = order.confirmedAt ?? now;
    } else if (status === "PREPARING") {
      orderUpdateData.confirmedAt = order.confirmedAt ?? now;
      orderUpdateData.preparingAt = now;
    } else if (status === "READY_FOR_PICKUP") {
      orderUpdateData.readyAt = now;
    } else if (status === "OUT_FOR_DELIVERY") {
      orderUpdateData.outForDeliveryAt = now;
    } else if (status === "COMPLETED") {
      orderUpdateData.completedAt = now;
    } else if (
      status === "CANCELLED" ||
      status === "REJECTED" ||
      status === "EXPIRED" ||
      status === "FAILED"
    ) {
      orderUpdateData.cancelledAt = now;
      orderUpdateData.cancellationReason = trimmedReason || null;
      orderUpdateData.cancelledByRole = effectiveRole;
      orderUpdateData.cancelledById = actor.id;
    }

    const updatedOrder = await prisma.$transaction(async (tx) => {
      const changed = await tx.order.updateMany({
        where: { id: orderId, orderStatus: order.orderStatus },
        data: orderUpdateData,
      });

      if (changed.count !== 1) {
        throw new AppError("Order status changed concurrently. Refresh and try again.", 409);
      }

      let refundedOnCancel = false;
      let autoRefundRequested = false;
      if (isCancelOrReject) {
        await InventoryService.restoreOrderStock(tx, orderId);

        if (order.payment?.status === "PAID") {
          const isSellerPaidGcash =
            effectiveRole === "SELLER" && order.payment.method === "GCASH_PAYMONGO";
          if (isSellerPaidGcash) {
            autoRefundRequested = true;
            await tx.refundRequest.create({
              data: {
                orderId,
                buyerId: order.buyerId,
                storeId: order.storeId,
                type: "FULL",
                requestedAmount: order.payment.amount,
                reasonCategory:
                  status === "REJECTED" ? "SELLER_REJECTED_ORDER" : "ORDER_CANCELLED",
                description: trimmedReason,
                evidenceUrls: [],
                status: "SELLER_APPROVED",
                restoreStock: false,
                sellerNote: trimmedReason,
              },
            });
          } else {
            refundedOnCancel = true;
            await tx.refundRequest.create({
              data: {
                orderId,
                buyerId: order.buyerId,
                storeId: order.storeId,
                type: "FULL",
                requestedAmount: order.payment.amount,
                approvedAmount: order.payment.amount,
                reasonCategory:
                  status === "REJECTED" ? "SELLER_REJECTED_ORDER" : "ORDER_CANCELLED",
                description: trimmedReason,
                evidenceUrls: [],
                status: "PROCESSED",
                restoreStock: true,
                sellerNote: effectiveRole === "SELLER" ? trimmedReason : null,
                adminNote: effectiveRole === "ADMIN" ? trimmedReason : null,
                resolvedById: actor.id,
                resolvedAt: now,
              },
            });

            await tx.paymentTransaction.updateMany({
              where: { orderId, status: "PAID" },
              data: {
                status: "REFUNDED",
                refundedAmount: order.payment.amount,
              },
            });
          }
        } else if (order.payment?.status === "PENDING") {
          await tx.paymentTransaction.updateMany({
            where: { orderId, status: "PENDING" },
            data: { status: "CANCELLED" },
          });
        }
      } else if (status === "EXPIRED" || status === "FAILED") {
        await InventoryService.restoreOrderStock(tx, orderId);
        await tx.paymentTransaction.updateMany({
          where: { orderId, status: "PENDING" },
          data: { status },
        });
      } else if (status === "COMPLETED") {
        await tx.paymentTransaction.updateMany({
          where: { orderId, status: "PENDING", method: "CASH" },
          data: { status: "PAID", paidAt: now },
        });
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: order.orderStatus,
          toStatus: status,
          actorId: actor.id,
          actorRole: effectiveRole,
          reason: trimmedReason || null,
        },
      });

      const sellerUserId = order.store.sellerProfile?.userId;
      if (effectiveRole === "BUYER" && sellerUserId && sellerUserId !== actor.id) {
        await tx.notification.create({
          data: {
            userId: sellerUserId,
            type: isCancelOrReject ? "ORDER_CANCELLED" : "ORDER_STATUS",
            title: isCancelOrReject ? "Order Cancelled by Buyer" : "Order Updated",
            message: `Order #${order.orderNumber} was ${status.toLowerCase().replace(/_/g, " ")} by the buyer.${trimmedReason ? ` Reason: ${trimmedReason}` : ""}`,
            link: `/seller/orders?orderId=${order.id}`,
            orderId: order.id,
          },
        });
      } else if (effectiveRole !== "BUYER" && order.buyerId !== actor.id) {
        await tx.notification.create({
          data: {
            userId: order.buyerId,
            type: isCancelOrReject ? "ORDER_CANCELLED" : "ORDER_STATUS",
            title:
              status === "REJECTED"
                ? "Order Declined by Seller"
                : status === "CANCELLED"
                  ? "Order Cancelled"
                  : `Order ${status.replace(/_/g, " ")}`,
            message: `Order #${order.orderNumber} from ${order.store.name} is now ${status.toLowerCase().replace(/_/g, " ")}.${trimmedReason ? ` Reason: ${trimmedReason}` : ""}${refundedOnCancel ? " A full refund record has been issued." : autoRefundRequested ? " An automatic refund request has been submitted for Admin GCash processing." : ""}`,
            link: `/orders/${order.id}`,
            orderId: order.id,
          },
        });
      }

      await logAudit(tx, {
        actorId: actor.id,
        subsystem: "ORDERS",
        action:
          status === "REJECTED"
            ? AUDIT_ACTIONS.ORDER_REJECTED
            : status === "CANCELLED"
              ? AUDIT_ACTIONS.ORDER_CANCELLED
              : status === "EXPIRED"
                ? AUDIT_ACTIONS.ORDER_EXPIRED
                : AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
        targetId: orderId,
        ipAddress: ipAddress ?? null,
        details: {
          orderNumber: order.orderNumber,
          fromStatus: order.orderStatus,
          toStatus: status,
          actorRole: effectiveRole,
          reason: trimmedReason || null,
          refundedOnCancel,
          autoRefundRequested,
        },
      });

      return tx.order.findUniqueOrThrow({
        where: { id: orderId },
        include: orderDetails,
      });
    });

    if (
      status === "COMPLETED" &&
      updatedOrder.payment?.method === "CASH" &&
      updatedOrder.payment?.status === "PAID"
    ) {
      void PayMongoService.dispatchOrderReceiptEmail(updatedOrder.id, "payment_receipt");
    }

    return withPerishableOrder(updatedOrder);
  }
}
