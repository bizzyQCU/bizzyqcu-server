import { prisma, Prisma, RefundStatus } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { AUDIT_ACTIONS, logAudit } from "../../utils/audit";
import { InventoryService } from "../marketplace/inventory.service";
import { NotificationService } from "../notifications/notifications.service";
import { parseDateRangeFilter } from "../../utils/queryFilters";
import type { RefundListQuery } from "./refunds.validation";

/** Buyers may open a refund request up to this many days after completion/payment. */
export const REFUND_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses that still block a new request for the same order. */
export const OPEN_REFUND_STATUSES: RefundStatus[] = ["REQUESTED", "SELLER_APPROVED", "APPROVED"];
/** Statuses an Admin may still resolve. */
const ADMIN_RESOLVABLE: RefundStatus[] = ["REQUESTED", "SELLER_APPROVED", "SELLER_REJECTED", "APPROVED"];

const round2 = (n: number) => Math.round(n * 100) / 100;

const refundInclude = {
  order: {
    select: {
      id: true,
      orderNumber: true,
      totalAmount: true,
      paymentMethod: true,
      orderStatus: true,
      createdAt: true,
      completedAt: true,
      items: {
        select: {
          id: true,
          productNameSnapshot: true,
          quantity: true,
          unitPriceSnapshot: true,
          subtotal: true,
        },
      },
      payment: {
        select: {
          id: true,
          amount: true,
          refundedAmount: true,
          status: true,
          method: true,
          paidAt: true,
        },
      },
    },
  },
  buyer: { select: { id: true, fullName: true, qcuIdNumber: true, email: true } },
  store: { select: { id: true, name: true } },
} as const;

/** Pure helper (exported for tests): computes what can still be refunded. */
export function computeRefundableBalance(paymentAmount: number, refundedAmount: number) {
  return round2(Math.max(0, Number(paymentAmount || 0) - Number(refundedAmount || 0)));
}

/** Pure helper (exported for tests): resulting payment status after a refund. */
export function resolvePaymentStatusAfterRefund(
  paymentAmount: number,
  newRefundedTotal: number
): "REFUNDED" | "PARTIALLY_REFUNDED" {
  return round2(newRefundedTotal) >= round2(paymentAmount) ? "REFUNDED" : "PARTIALLY_REFUNDED";
}

function paginate(query: RefundListQuery) {
  const page = Math.max(1, query.page ?? 1);
  const limit = Math.min(100, Math.max(1, query.limit ?? 20));
  return { page, limit, skip: (page - 1) * limit };
}

export class RefundService {
  // ---------------------------------------------------------------------------
  // Buyer: open a refund request
  // ---------------------------------------------------------------------------
  static async requestRefund(
    buyerId: string,
    orderId: string,
    body: {
      type: "FULL" | "PARTIAL";
      requestedAmount?: number;
      reasonCategory: string;
      description: string;
      evidenceUrls: string[];
      restoreStockRequested?: boolean;
    },
    ipAddress?: string | null
  ) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: {
        payment: true,
        store: { select: { id: true, name: true, sellerProfile: { select: { userId: true } } } },
        refundRequests: { select: { id: true, status: true } },
      },
    });

    if (!order) throw new AppError("Order not found.", 404);
    if (order.buyerId !== buyerId) {
      throw new AppError("You can only request refunds for your own orders.", 403);
    }
    if (!order.payment) throw new AppError("This order has no payment record.", 409);

    const paymentStatus = order.payment.status;
    if (paymentStatus !== "PAID" && paymentStatus !== "PARTIALLY_REFUNDED") {
      throw new AppError(
        paymentStatus === "REFUNDED"
          ? "This order has already been fully refunded."
          : "Refunds are only available for paid orders.",
        409
      );
    }

    const anchor = order.completedAt ?? order.payment.paidAt ?? order.createdAt;
    if (Date.now() - new Date(anchor).getTime() > REFUND_WINDOW_DAYS * DAY_MS) {
      throw new AppError(
        `The ${REFUND_WINDOW_DAYS}-day refund window for this order has closed. Please contact Support.`,
        409
      );
    }

    if (order.refundRequests.some((r) => OPEN_REFUND_STATUSES.includes(r.status))) {
      throw new AppError("There is already an open refund request for this order.", 409);
    }

    const balance = computeRefundableBalance(
      Number(order.payment.amount),
      Number(order.payment.refundedAmount)
    );
    if (balance <= 0) throw new AppError("Nothing left to refund on this order.", 409);

    const requestedAmount =
      body.type === "FULL" ? balance : round2(Number(body.requestedAmount ?? 0));
    if (requestedAmount <= 0 || requestedAmount > balance) {
      throw new AppError(
        `Refund amount must be between ₱0.01 and ₱${balance.toFixed(2)}.`,
        400
      );
    }

    return prisma.$transaction(async (tx) => {
      const refund = await tx.refundRequest.create({
        data: {
          orderId,
          buyerId,
          storeId: order.storeId,
          type: body.type,
          requestedAmount,
          reasonCategory: body.reasonCategory,
          description: body.description,
          evidenceUrls: body.evidenceUrls ?? [],
          restoreStock: Boolean(body.restoreStockRequested),
          status: "REQUESTED",
        },
        include: refundInclude,
      });

      const sellerUserId = order.store.sellerProfile?.userId;
      if (sellerUserId) {
        await NotificationService.create(tx, {
          userId: sellerUserId,
          type: "REFUND_UPDATE",
          title: "New Refund Request",
          message: `Buyer requested a ${body.type.toLowerCase()} refund of ₱${requestedAmount.toFixed(2)} on order #${order.orderNumber}.`,
          link: `/seller/orders?orderId=${order.id}`,
          orderId: order.id,
          metadata: { refundId: refund.id },
        });
      }

      await logAudit(tx, {
        actorId: buyerId,
        subsystem: "ORDERS",
        action: AUDIT_ACTIONS.REFUND_REQUESTED,
        targetId: order.id,
        ipAddress: ipAddress ?? null,
        details: {
          refundId: refund.id,
          orderNumber: order.orderNumber,
          type: body.type,
          requestedAmount,
          reasonCategory: body.reasonCategory,
        },
      });

      return refund;
    });
  }

  // ---------------------------------------------------------------------------
  // Listings
  // ---------------------------------------------------------------------------
  static async listForBuyer(buyerId: string, query: RefundListQuery) {
    const { page, limit, skip } = paginate(query);
    const where: Prisma.RefundRequestWhereInput = {
      buyerId,
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.refundRequest.findMany({
        where,
        include: refundInclude,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.refundRequest.count({ where }),
    ]);
    return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  static async listForSeller(sellerUserId: string, query: RefundListQuery) {
    const store = await prisma.store.findFirst({
      where: { sellerProfile: { userId: sellerUserId } },
      select: { id: true },
    });
    if (!store) throw new AppError("No registered store found for this seller account.", 404);

    const { page, limit, skip } = paginate(query);
    const where: Prisma.RefundRequestWhereInput = {
      storeId: store.id,
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.refundRequest.findMany({
        where,
        include: refundInclude,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.refundRequest.count({ where }),
    ]);
    return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  static async listForAdmin(query: RefundListQuery) {
    const { page, limit, skip } = paginate(query);
    const createdAt = parseDateRangeFilter(query.from, query.to);
    const search = query.search?.trim();
    const where: Prisma.RefundRequestWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(search
        ? {
            OR: [
              { id: { contains: search, mode: "insensitive" } },
              { order: { orderNumber: { contains: search, mode: "insensitive" } } },
              { buyer: { fullName: { contains: search, mode: "insensitive" } } },
              { buyer: { qcuIdNumber: { contains: search, mode: "insensitive" } } },
              { store: { name: { contains: search, mode: "insensitive" } } },
            ],
          }
        : {}),
    };
    const orderBy: Prisma.RefundRequestOrderByWithRelationInput =
      query.sort === "oldest"
        ? { createdAt: "asc" }
        : query.sort === "amount_desc"
          ? { requestedAmount: "desc" }
          : { createdAt: "desc" };
    const [items, total] = await Promise.all([
      prisma.refundRequest.findMany({
        where,
        include: refundInclude,
        orderBy,
        skip,
        take: limit,
      }),
      prisma.refundRequest.count({ where }),
    ]);
    return { items, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
  }

  // ---------------------------------------------------------------------------
  // Seller decision (recommendation stage)
  // ---------------------------------------------------------------------------
  static async sellerDecision(
    sellerUserId: string,
    refundId: string,
    body: { decision: "APPROVE" | "REJECT"; sellerNote: string; restoreStock?: boolean },
    ipAddress?: string | null
  ) {
    const refund = await prisma.refundRequest.findUnique({
      where: { id: refundId },
      include: {
        order: { select: { id: true, orderNumber: true } },
        store: { select: { name: true, sellerProfile: { select: { userId: true } } } },
      },
    });
    if (!refund) throw new AppError("Refund request not found.", 404);
    if (refund.store.sellerProfile?.userId !== sellerUserId) {
      throw new AppError("You can only review refunds for your own store.", 403);
    }
    if (refund.status !== "REQUESTED") {
      throw new AppError("This refund request has already been reviewed.", 409);
    }

    const nextStatus: RefundStatus = body.decision === "APPROVE" ? "SELLER_APPROVED" : "SELLER_REJECTED";

    return prisma.$transaction(async (tx) => {
      const changed = await tx.refundRequest.updateMany({
        where: { id: refundId, status: "REQUESTED" },
        data: {
          status: nextStatus,
          sellerNote: body.sellerNote,
          ...(body.restoreStock !== undefined ? { restoreStock: body.restoreStock } : {}),
        },
      });
      if (changed.count !== 1) {
        throw new AppError("Refund request changed concurrently. Refresh and try again.", 409);
      }

      await NotificationService.create(tx, {
        userId: refund.buyerId,
        type: "REFUND_UPDATE",
        title: body.decision === "APPROVE" ? "Seller Approved Your Refund" : "Seller Declined Your Refund",
        message:
          body.decision === "APPROVE"
            ? `${refund.store.name} approved your refund request for order #${refund.order.orderNumber}. It is now awaiting final processing by BizzyQCU Admin.`
            : `${refund.store.name} declined your refund request for order #${refund.order.orderNumber}. Reason: ${body.sellerNote}. BizzyQCU Admin will review the dispute.`,
        link: `/orders/${refund.orderId}`,
        orderId: refund.orderId,
        metadata: { refundId },
      });

      await logAudit(tx, {
        actorId: sellerUserId,
        subsystem: "ORDERS",
        action:
          body.decision === "APPROVE"
            ? AUDIT_ACTIONS.REFUND_SELLER_APPROVED
            : AUDIT_ACTIONS.REFUND_SELLER_REJECTED,
        targetId: refund.orderId,
        ipAddress: ipAddress ?? null,
        details: {
          refundId,
          orderNumber: refund.order.orderNumber,
          sellerNote: body.sellerNote,
        },
      });

      return tx.refundRequest.findUniqueOrThrow({ where: { id: refundId }, include: refundInclude });
    });
  }

  // ---------------------------------------------------------------------------
  // Admin final resolution (records the refund on the payment)
  // ---------------------------------------------------------------------------
  static async adminResolve(
    adminId: string,
    refundId: string,
    body: {
      decision: "APPROVE" | "REJECT";
      approvedAmount?: number;
      adminNote: string;
      restoreStock?: boolean;
    },
    ipAddress?: string | null
  ) {
    const refund = await prisma.refundRequest.findUnique({
      where: { id: refundId },
      include: {
        order: {
          select: {
            id: true,
            orderNumber: true,
            orderStatus: true,
            paymentMethod: true,
            payment: { select: { id: true, amount: true, refundedAmount: true, status: true } },
          },
        },
        store: { select: { name: true, sellerProfile: { select: { userId: true } } } },
      },
    });
    if (!refund) throw new AppError("Refund request not found.", 404);
    if (!ADMIN_RESOLVABLE.includes(refund.status)) {
      throw new AppError("This refund request has already been resolved.", 409);
    }

    const sellerUserId = refund.store.sellerProfile?.userId;
    const now = new Date();

    if (body.decision === "REJECT") {
      return prisma.$transaction(async (tx) => {
        const changed = await tx.refundRequest.updateMany({
          where: { id: refundId, status: { in: ADMIN_RESOLVABLE } },
          data: { status: "REJECTED", adminNote: body.adminNote, resolvedById: adminId, resolvedAt: now },
        });
        if (changed.count !== 1) {
          throw new AppError("Refund request changed concurrently. Refresh and try again.", 409);
        }

        const message = `Refund request for order #${refund.order.orderNumber} was rejected by BizzyQCU Admin. Note: ${body.adminNote}`;
        await NotificationService.create(tx, {
          userId: refund.buyerId,
          type: "REFUND_UPDATE",
          title: "Refund Request Rejected",
          message,
          link: `/orders/${refund.orderId}`,
          orderId: refund.orderId,
          metadata: { refundId },
        });
        if (sellerUserId) {
          await NotificationService.create(tx, {
            userId: sellerUserId,
            type: "REFUND_UPDATE",
            title: "Refund Request Closed",
            message,
            link: `/seller/orders?orderId=${refund.orderId}`,
            orderId: refund.orderId,
            metadata: { refundId },
          });
        }
        await logAudit(tx, {
          actorId: adminId,
          subsystem: "ORDERS",
          action: AUDIT_ACTIONS.REFUND_REJECTED,
          targetId: refund.orderId,
          ipAddress: ipAddress ?? null,
          details: { refundId, orderNumber: refund.order.orderNumber, adminNote: body.adminNote },
        });

        return tx.refundRequest.findUniqueOrThrow({ where: { id: refundId }, include: refundInclude });
      });
    }

    // APPROVE
    const payment = refund.order.payment;
    if (!payment) throw new AppError("This order has no payment record.", 409);
    if (payment.status !== "PAID" && payment.status !== "PARTIALLY_REFUNDED") {
      throw new AppError("Payment is not in a refundable state.", 409);
    }

    const paymentAmount = Number(payment.amount);
    const balance = computeRefundableBalance(paymentAmount, Number(payment.refundedAmount));
    const amount = round2(Number(body.approvedAmount ?? refund.requestedAmount));
    if (amount <= 0 || amount > balance) {
      throw new AppError(`Approved amount must be between ₱0.01 and ₱${balance.toFixed(2)}.`, 400);
    }

    const newRefundedTotal = round2(Number(payment.refundedAmount) + amount);
    const nextPaymentStatus = resolvePaymentStatusAfterRefund(paymentAmount, newRefundedTotal);
    const isFullyRefunded = nextPaymentStatus === "REFUNDED";
    const wantsRestock = body.restoreStock ?? refund.restoreStock;
    // Stock was already returned when an order is cancelled/rejected/expired.
    const stockAlreadyRestored = ["CANCELLED", "REJECTED", "EXPIRED", "FAILED"].includes(
      refund.order.orderStatus
    );
    // restoreOrderStock returns every line item, so only allow it on a full refund.
    const shouldRestoreStock = Boolean(wantsRestock) && isFullyRefunded && !stockAlreadyRestored;
    const manualPayoutRequired = refund.order.paymentMethod === "GCASH_PAYMONGO";

    return prisma.$transaction(async (tx) => {
      const changed = await tx.refundRequest.updateMany({
        where: { id: refundId, status: { in: ADMIN_RESOLVABLE } },
        data: {
          status: "PROCESSED",
          approvedAmount: amount,
          adminNote: body.adminNote,
          restoreStock: shouldRestoreStock,
          resolvedById: adminId,
          resolvedAt: now,
        },
      });
      if (changed.count !== 1) {
        throw new AppError("Refund request changed concurrently. Refresh and try again.", 409);
      }

      // Optimistic guard: only apply if refundedAmount is unchanged since we read it.
      const paymentUpdate = await tx.paymentTransaction.updateMany({
        where: {
          id: payment.id,
          refundedAmount: payment.refundedAmount,
          status: { in: ["PAID", "PARTIALLY_REFUNDED"] },
        },
        data: { refundedAmount: newRefundedTotal, status: nextPaymentStatus },
      });
      if (paymentUpdate.count !== 1) {
        throw new AppError("Payment changed concurrently. Refresh and try again.", 409);
      }

      if (shouldRestoreStock) {
        await InventoryService.restoreOrderStock(tx, refund.orderId);
      }

      const buyerMessage = `₱${amount.toFixed(2)} refund approved for order #${refund.order.orderNumber}.${
        manualPayoutRequired
          ? " Your GCash refund will be sent by the platform shortly."
          : " Please coordinate with the seller for the cash return."
      }`;
      await NotificationService.create(tx, {
        userId: refund.buyerId,
        type: "REFUND_UPDATE",
        title: isFullyRefunded ? "Full Refund Approved" : "Partial Refund Approved",
        message: buyerMessage,
        link: `/orders/${refund.orderId}`,
        orderId: refund.orderId,
        metadata: { refundId, amount },
      });
      if (sellerUserId) {
        await NotificationService.create(tx, {
          userId: sellerUserId,
          type: "REFUND_UPDATE",
          title: "Refund Processed",
          message: `Admin processed a ₱${amount.toFixed(2)} refund on order #${refund.order.orderNumber}. This amount is deducted from your sales.`,
          link: `/seller/orders?orderId=${refund.orderId}`,
          orderId: refund.orderId,
          metadata: { refundId, amount },
        });
      }

      await logAudit(tx, {
        actorId: adminId,
        subsystem: "ORDERS",
        action: AUDIT_ACTIONS.REFUND_PROCESSED,
        targetId: refund.orderId,
        ipAddress: ipAddress ?? null,
        details: {
          refundId,
          orderNumber: refund.order.orderNumber,
          amount,
          newRefundedTotal,
          paymentStatus: nextPaymentStatus,
          restoredStock: shouldRestoreStock,
          manualPayoutRequired,
          adminNote: body.adminNote,
        },
      });

      return tx.refundRequest.findUniqueOrThrow({ where: { id: refundId }, include: refundInclude });
    });
  }
}
