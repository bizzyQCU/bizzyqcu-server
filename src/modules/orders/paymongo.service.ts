import axios from "axios";
import { env } from "../../config/env";
import { isPayMongoConfigured, paymongoClient } from "../../config/paymongo";
import { prisma, UserRole } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { AUDIT_ACTIONS, logAudit } from "../../utils/audit";
import { InventoryService } from "../marketplace/inventory.service";
import { sendOrderReceiptEmail } from "../../utils/email";

type CheckoutLineItem = {
  name: string;
  amount: number;
  quantity: number;
};

type PayMongoCheckoutPayment = {
  id?: string;
  attributes?: {
    status?: string;
    amount?: number;
    fee?: number;
    net_amount?: number;
    paid_at?: number;
    source?: { type?: string };
  };
};

type CheckoutSessionAttributes = {
  checkout_url?: string;
  status?: string;
  reference_number?: string;
  payment_intent?: {
    id?: string;
    attributes?: { status?: string };
  };
  payments?: PayMongoCheckoutPayment[];
};

type CheckoutSessionResponse = {
  data: {
    id: string;
    attributes: CheckoutSessionAttributes;
  };
};

function selectPaymentMethodTypes(totalCentavos: number): string[] {
  // PayMongo enforces per-method minimums (Card >= ₱100, QRPh/Maya >= ₱20, GCash >= ₱1).
  if (totalCentavos >= 10000) return ["gcash", "qrph", "paymaya", "card"];
  if (totalCentavos >= 2000) return ["gcash", "qrph", "paymaya"];
  return ["gcash"];
}

function extractPayMongoErrorMessage(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const errors = (error.response?.data as { errors?: Array<{ detail?: string; code?: string }> })?.errors;
  if (Array.isArray(errors) && errors.length > 0) {
    return errors.map((e) => e.detail || e.code).filter(Boolean).join("; ");
  }
  return error.message || null;
}

export class PayMongoService {
  static async dispatchOrderReceiptEmail(
    orderId: string,
    receiptType: "order_placed" | "payment_receipt"
  ): Promise<void> {
    try {
      const fullOrder = await prisma.order.findUnique({
        where: { id: orderId },
        include: {
          buyer: { select: { fullName: true, email: true, qcuIdNumber: true } },
          store: { select: { name: true, pickupLocation: true } },
          items: true,
          payment: true,
        },
      });

      if (!fullOrder || !fullOrder.buyer?.email) return;

      await sendOrderReceiptEmail({
        recipientEmail: fullOrder.buyer.email,
        buyerName: fullOrder.buyer.fullName,
        buyerQcuId: fullOrder.buyer.qcuIdNumber,
        orderNumber: fullOrder.orderNumber,
        storeName: fullOrder.store.name,
        pickupLocation: fullOrder.store.pickupLocation,
        deliveryMethod: fullOrder.deliveryMethod,
        campusBuilding: fullOrder.campusBuilding,
        campusRoomNumber: fullOrder.campusRoomNumber,
        pickupInstructions: fullOrder.pickupInstructions,
        paymentMethod: fullOrder.paymentMethod,
        paymentStatus: fullOrder.payment?.status ?? "PENDING",
        paymentReference: fullOrder.payment?.id ?? null,
        paymongoCheckoutId: fullOrder.payment?.paymongoCheckoutId ?? null,
        paymongoPaymentIntentId: fullOrder.payment?.paymongoPaymentIntentId ?? null,
        totalAmount: Number(fullOrder.totalAmount),
        paidAt: fullOrder.payment?.paidAt ?? null,
        createdAt: fullOrder.createdAt,
        items: fullOrder.items.map((item) => ({
          productNameSnapshot: item.productNameSnapshot,
          quantity: item.quantity,
          unitPriceSnapshot: Number(item.unitPriceSnapshot),
          subtotal: Number(item.subtotal),
        })),
        receiptType,
      });
    } catch (err) {
      console.error(`[Receipt Email] Non-fatal error sending receipt for order ${orderId}:`, err);
    }
  }

  static async createCheckoutSession(data: {
    orderId: string;
    orderNumber: string;
    items: CheckoutLineItem[];
    successUrl: string;
    cancelUrl: string;
    sellerSubAccountId?: string | null;
  }) {
    if (!isPayMongoConfigured()) {
      throw new AppError(
        "PayMongo secret key is not configured on the server.",
        503
      );
    }

    const totalCentavos = data.items.reduce(
      (sum, item) => sum + item.amount * item.quantity,
      0
    );
    const preferredMethods = selectPaymentMethodTypes(totalCentavos);

    const buildPayload = (paymentMethodTypes: string[]) => ({
      data: {
        attributes: {
          description: `BizzyQCU Campus Order #${data.orderNumber}`,
          show_description: true,
          show_line_items: true,
          send_email_receipt: true,
          line_items: data.items.map((item) => ({
            name: item.name,
            amount: item.amount,
            currency: "PHP",
            quantity: item.quantity,
          })),
          payment_method_types: paymentMethodTypes,
          success_url: data.successUrl,
          cancel_url: data.cancelUrl,
          reference_number: data.orderNumber,
          metadata: {
            order_id: data.orderId,
            order_number: data.orderNumber,
            seller_sub_account_id: data.sellerSubAccountId || "",
          },
        },
      },
    });

    try {
      const response = await paymongoClient.post<CheckoutSessionResponse>(
        "/v2/checkout_sessions",
        buildPayload(preferredMethods)
      );

      return {
        checkoutSessionId: response.data.data.id,
        checkoutUrl: response.data.data.attributes.checkout_url ?? "",
      };
    } catch (error) {
      const detail = extractPayMongoErrorMessage(error);
      // If an unactivated payment method caused a 400 error, fall back to ["gcash"].
      if (
        axios.isAxiosError(error) &&
        error.response?.status === 400 &&
        preferredMethods.length > 1
      ) {
        try {
          const fallbackResponse = await paymongoClient.post<CheckoutSessionResponse>(
            "/v2/checkout_sessions",
            buildPayload(["gcash"])
          );
          return {
            checkoutSessionId: fallbackResponse.data.data.id,
            checkoutUrl: fallbackResponse.data.data.attributes.checkout_url ?? "",
          };
        } catch (fallbackError) {
          const fallbackDetail = extractPayMongoErrorMessage(fallbackError);
          console.error("[PayMongo Checkout Error]", fallbackDetail || fallbackError);
          throw new AppError(
            fallbackDetail
              ? `PayMongo gateway error: ${fallbackDetail}`
              : "Unable to create PayMongo checkout session.",
            502
          );
        }
      }

      console.error("[PayMongo Checkout Error]", detail || error);
      throw new AppError(
        detail
          ? `PayMongo gateway error: ${detail}`
          : "Unable to create PayMongo checkout session.",
        502
      );
    }
  }

  static async getCheckoutSession(checkoutSessionId: string) {
    if (!isPayMongoConfigured()) {
      throw new AppError("PayMongo secret key is not configured.", 503);
    }
    const response = await paymongoClient.get<CheckoutSessionResponse>(
      `/v2/checkout_sessions/${encodeURIComponent(checkoutSessionId)}`
    );
    return response.data.data;
  }

  /**
   * Idempotently confirms a paid PayMongo checkout session and dispatches the Official E-Receipt email.
   * Safe to invoke from both webhook deliveries and active buyer return verification.
   */
  static async confirmPaidCheckoutSession(params: {
    sessionId: string;
    referenceNumber?: string | null;
    paymentIntentId?: string | null;
    rawPayload: unknown;
  }): Promise<{ processed: boolean; duplicate: boolean; orderId?: string }> {
    const existing = await prisma.order.findFirst({
      where: {
        ...(params.referenceNumber ? { orderNumber: params.referenceNumber } : {}),
        payment: {
          is: {
            paymongoCheckoutId: params.sessionId,
            method: "GCASH_PAYMONGO",
          },
        },
      },
      select: {
        id: true,
        orderNumber: true,
        buyerId: true,
        orderStatus: true,
        store: {
          select: {
            name: true,
            sellerProfile: { select: { userId: true } },
          },
        },
        payment: { select: { status: true } },
      },
    });

    if (!existing) {
      return { processed: false, duplicate: false };
    }

    if (existing.payment?.status === "PAID") {
      return { processed: false, duplicate: true, orderId: existing.id };
    }

    const processed = await prisma.$transaction(async (tx) => {
      const orderChanged = await tx.order.updateMany({
        where: { id: existing.id, orderStatus: "PENDING_PAYMENT" },
        data: { orderStatus: "PENDING_CONFIRMATION" },
      });
      if (orderChanged.count !== 1) return false;

      const paymentChanged = await tx.paymentTransaction.updateMany({
        where: {
          orderId: existing.id,
          status: "PENDING",
          paymongoCheckoutId: params.sessionId,
        },
        data: {
          status: "PAID",
          paidAt: new Date(),
          paymongoPaymentIntentId: params.paymentIntentId ?? null,
          webhookPayload: params.rawPayload as object,
        },
      });

      if (paymentChanged.count !== 1) {
        throw new Error("Payment was not pending during confirmation.");
      }

      await tx.orderStatusHistory.create({
        data: {
          orderId: existing.id,
          fromStatus: "PENDING_PAYMENT",
          toStatus: "PENDING_CONFIRMATION",
          actorId: existing.buyerId,
          actorRole: "BUYER",
          reason: "GCash payment confirmed via PayMongo.",
        },
      });

      await tx.notification.create({
        data: {
          userId: existing.buyerId,
          type: "PAYMENT_PAID",
          title: "Payment Confirmed",
          message: `Your GCash payment for order #${existing.orderNumber} from ${existing.store.name} is confirmed and awaiting seller confirmation.`,
          link: `/orders/${existing.id}`,
          orderId: existing.id,
        },
      });

      const sellerUserId = existing.store.sellerProfile?.userId;
      if (sellerUserId && sellerUserId !== existing.buyerId) {
        await tx.notification.create({
          data: {
            userId: sellerUserId,
            type: "PAYMENT_PAID",
            title: "Payment Received",
            message: `Order #${existing.orderNumber} has been paid via GCash and is ready for confirmation.`,
            link: `/seller/orders?orderId=${existing.id}`,
            orderId: existing.id,
          },
        });
      }

      await logAudit(tx, {
        actorId: existing.buyerId,
        subsystem: "ORDERS",
        action: AUDIT_ACTIONS.ORDER_STATUS_CHANGED,
        targetId: existing.id,
        details: {
          orderNumber: existing.orderNumber,
          fromStatus: "PENDING_PAYMENT",
          toStatus: "PENDING_CONFIRMATION",
          paymentMethod: "GCASH_PAYMONGO",
          sessionId: params.sessionId,
        },
      });

      return true;
    });

    if (processed) {
      void this.dispatchOrderReceiptEmail(existing.id, "payment_receipt");
    }

    return { processed, duplicate: !processed, orderId: existing.id };
  }

  /**
   * Actively queries PayMongo's Checkout Session API for an order and updates DB status
   * when paid. Ensures seamless local and production confirmation even if webhooks lag.
   */
  static async verifyOrderPayment(
    orderIdentifier: string,
    actor: { id: string; role: UserRole }
  ) {
    const order = await prisma.order.findFirst({
      where: {
        OR: [{ id: orderIdentifier }, { orderNumber: orderIdentifier }],
      },
      include: {
        store: {
          select: {
            id: true,
            name: true,
            pickupLocation: true,
            sellerProfile: { select: { userId: true } },
          },
        },
        items: true,
        payment: true,
      },
    });

    if (!order) {
      throw new AppError("Order not found.", 404);
    }

    const isAllowed =
      actor.role === "ADMIN" ||
      order.buyerId === actor.id ||
      order.store.sellerProfile?.userId === actor.id;
    if (!isAllowed) {
      throw new AppError("You do not have permission to verify this order.", 403);
    }

    if (order.payment?.status === "PAID") {
      return {
        verified: true,
        status: "PAID" as const,
        alreadyConfirmed: true,
        order,
      };
    }

    if (
      order.payment?.method !== "GCASH_PAYMONGO" ||
      !order.payment?.paymongoCheckoutId
    ) {
      return {
        verified: false,
        status: order.payment?.status ?? "PENDING",
        alreadyConfirmed: false,
        order,
      };
    }

    if (!isPayMongoConfigured()) {
      return {
        verified: false,
        status: order.payment.status,
        alreadyConfirmed: false,
        order,
      };
    }

    const session = await this.getCheckoutSession(order.payment.paymongoCheckoutId);
    const payments = session.attributes?.payments ?? [];
    const paidEntry = payments.find((p) => p.attributes?.status === "paid");
    const intentStatus = session.attributes?.payment_intent?.attributes?.status;
    const isPaid = Boolean(paidEntry) || intentStatus === "succeeded";

    if (isPaid) {
      await this.confirmPaidCheckoutSession({
        sessionId: session.id,
        referenceNumber: session.attributes?.reference_number ?? order.orderNumber,
        paymentIntentId: session.attributes?.payment_intent?.id ?? null,
        rawPayload: {
          source: "active_session_verification",
          verifiedAt: new Date().toISOString(),
          session,
        },
      });

      const updatedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          store: { select: { id: true, name: true, pickupLocation: true } },
          items: true,
          payment: true,
        },
      });

      return {
        verified: true,
        status: "PAID" as const,
        alreadyConfirmed: false,
        order: updatedOrder,
      };
    }

    if (session.attributes?.status === "expired") {
      const now = new Date();
      await prisma.$transaction(async (tx) => {
        const expiredOrder = await tx.order.updateMany({
          where: { id: order.id, orderStatus: "PENDING_PAYMENT" },
          data: {
            orderStatus: "EXPIRED",
            cancelledAt: now,
            cancellationReason: "PayMongo checkout session expired.",
          },
        });
        if (expiredOrder.count !== 1) return;

        await InventoryService.restoreOrderStock(tx, order.id);
        await tx.paymentTransaction.updateMany({
          where: { orderId: order.id, status: "PENDING" },
          data: { status: "EXPIRED" },
        });
        await tx.orderStatusHistory.create({
          data: {
            orderId: order.id,
            fromStatus: "PENDING_PAYMENT",
            toStatus: "EXPIRED",
            actorId: actor.id,
            actorRole: actor.role,
            reason: "PayMongo checkout session expired.",
          },
        });
        await tx.notification.create({
          data: {
            userId: order.buyerId,
            type: "ORDER_EXPIRED",
            title: "Order Expired",
            message: `Order #${order.orderNumber} expired because the PayMongo checkout session timed out.`,
            link: `/orders/${order.id}`,
            orderId: order.id,
          },
        });
        await logAudit(tx, {
          actorId: actor.id,
          subsystem: "ORDERS",
          action: AUDIT_ACTIONS.ORDER_EXPIRED,
          targetId: order.id,
          details: {
            orderNumber: order.orderNumber,
            sessionId: session.id,
            triggeredBy: "ACTIVE_VERIFY_EXPIRED",
          },
        });
      });

      const refreshedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
        include: {
          store: { select: { id: true, name: true, pickupLocation: true } },
          items: true,
          payment: true,
        },
      });

      return {
        verified: false,
        status: "EXPIRED" as const,
        alreadyConfirmed: false,
        order: refreshedOrder,
      };
    }

    return {
      verified: false,
      status: "PENDING" as const,
      alreadyConfirmed: false,
      checkoutUrl: session.attributes?.checkout_url ?? null,
      order,
    };
  }

  /** Expire a session before cancelling an unpaid order so it can no longer accept payment. */
  static async expireCheckoutSession(checkoutSessionId: string) {
    if (!isPayMongoConfigured()) {
      throw new AppError("PayMongo secret key is not configured.", 503);
    }
    try {
      await paymongoClient.post(`/v2/checkout_sessions/${encodeURIComponent(checkoutSessionId)}/expire`);
    } catch {
      // An already expired session is safe. Paid/processing or still-active sessions are not.
      try {
        const response = await paymongoClient.get<{
          data?: { attributes?: { status?: string } };
        }>(`/v2/checkout_sessions/${encodeURIComponent(checkoutSessionId)}`);
        if (response.data.data?.attributes?.status === "expired") return;
      } catch {
        // Fall through to a single safe failure response.
      }
      throw new AppError("PayMongo could not safely expire this checkout session.", 409);
    }
  }

  /**
   * Onboard or link a seller's GCash payout account for PayMongo checkout acceptance.
   */
  static async onboardSeller(
    userId: string,
    data: {
      accountName: string;
      gcashNumber: string;
      bankCode?: string;
    }
  ) {
    const seller = await prisma.sellerProfile.findUnique({
      where: { userId },
      include: { store: { select: { id: true, name: true } } },
    });

    if (!seller) {
      throw new AppError("No seller profile found for this account.", 404);
    }

    if (seller.verificationStatus !== "VERIFIED") {
      throw new AppError(
        "Your seller profile must be approved before onboarding to PayMongo.",
        403
      );
    }

    const nextMockReference = `pm_gcash_${data.gcashNumber}`;
    const hasCustomPlatformSubAccount =
      Boolean(seller.paymongoSubAccountId) &&
      !seller.paymongoSubAccountId!.startsWith("pm_gcash_");
    const payoutChanged =
      !seller.paymongoSubAccountId ||
      (!hasCustomPlatformSubAccount && seller.paymongoSubAccountId !== nextMockReference) ||
      hasCustomPlatformSubAccount;

    let subAccountId = hasCustomPlatformSubAccount
      ? seller.paymongoSubAccountId
      : nextMockReference;
    let isPaymongoVerified = payoutChanged ? false : seller.isPaymongoVerified;

    // Attempt to register with PayMongo Platforms Accounts API if configured and not yet provisioned
    if (!hasCustomPlatformSubAccount && isPayMongoConfigured()) {
      try {
        const response = await paymongoClient.post<{
          data: { id: string; attributes?: { status?: string } };
        }>("/v2/accounts", {
          data: {
            attributes: {
              name: data.accountName,
              type: "merchant",
              contact_info: {
                phone: data.gcashNumber,
              },
              metadata: {
                seller_profile_id: seller.id,
                store_id: seller.store?.id || "",
              },
            },
          },
        });

        if (response.data?.data?.id) {
          subAccountId = response.data.data.id;
          isPaymongoVerified = response.data.data.attributes?.status === "active";
        }
      } catch {
        // Standard merchant API keys do not provision /v2/accounts sub-accounts;
        // store a clean payout reference for admin approval and PayMongo metadata routing.
      }
    }

    const updated = await prisma.$transaction(async (tx: any) => {
      const saved = await tx.sellerProfile.update({
        where: { id: seller.id },
        data: {
          paymongoSubAccountId: subAccountId,
          isPaymongoVerified,
        },
        select: {
          id: true,
          userId: true,
          sellerType: true,
          paymongoSubAccountId: true,
          isPaymongoVerified: true,
          verificationStatus: true,
          updatedAt: true,
        },
      });

      if (seller.isPaymongoVerified && !saved.isPaymongoVerified) {
        await logAudit(tx, {
          actorId: userId,
          subsystem: "ADMIN",
          action: AUDIT_ACTIONS.PAYMONGO_REVERIFICATION_REQUIRED,
          targetId: seller.id,
          details: {
            targetType: "SELLER_PROFILE",
            ownerUserId: userId,
            previousSubAccountId: seller.paymongoSubAccountId,
            newSubAccountId: saved.paymongoSubAccountId,
          },
        });
      }

      return saved;
    });

    return {
      sellerProfile: updated,
      accountDetails: {
        accountName: data.accountName,
        gcashNumber: data.gcashNumber,
        subAccountId: updated.paymongoSubAccountId,
        isVerified: updated.isPaymongoVerified,
      },
      message: updated.isPaymongoVerified
        ? "PayMongo account verified and ready for online payments."
        : "PayMongo payout details submitted. Pending admin approval before online GCash payments go live.",
    };
  }

  /**
   * Check the authenticated seller's PayMongo connection and verification status.
   */
  static async getSellerPaymongoStatus(userId: string) {
    const seller = await prisma.sellerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        paymongoSubAccountId: true,
        isPaymongoVerified: true,
        verificationStatus: true,
        store: { select: { id: true, name: true, isOpen: true } },
      },
    });

    if (!seller) {
      throw new AppError("No seller profile found for this account.", 404);
    }

    return {
      hasSubAccount: Boolean(seller.paymongoSubAccountId),
      paymongoSubAccountId: seller.paymongoSubAccountId,
      isPaymongoVerified: seller.isPaymongoVerified,
      canAcceptGcash: seller.isPaymongoVerified,
      sellerVerificationStatus: seller.verificationStatus,
      gatewayConfigured: isPayMongoConfigured(),
    };
  }
}
