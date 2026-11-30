import { prisma, UserRole } from "../../config/db";
import { AppError } from "../../utils/AppError";

export class ConversationsService {
  static async list(actor: { id: string; role: UserRole }) {
    const where = actor.role === "SELLER" ? { sellerId: actor.id } : { buyerId: actor.id };
    return prisma.conversation.findMany({
      where,
      include: {
        buyer: { select: { id: true, fullName: true } },
        seller: { select: { id: true, fullName: true, sellerProfile: { select: { store: { select: { id: true, name: true } } } } } },
        orders: { select: { id: true, orderNumber: true, orderStatus: true, createdAt: true, ticket: { select: { id: true } }, items: { select: { productNameSnapshot: true } } }, orderBy: { createdAt: "desc" } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, message: true, createdAt: true, orderId: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
  }

  static async openForStore(storeId: string, buyerId: string) {
    const store = await prisma.store.findUnique({
      where: { id: storeId },
      select: { id: true, name: true, sellerProfile: { select: { userId: true } } },
    });
    const sellerId = store?.sellerProfile?.userId;
    if (!store || !sellerId) throw new AppError("Seller not found.", 404);
    if (sellerId === buyerId) throw new AppError("You cannot message your own store.", 400);
    return prisma.conversation.upsert({
      where: { buyerId_sellerId: { buyerId, sellerId } },
      create: { buyerId, sellerId },
      update: {},
      include: { buyer: { select: { id: true, fullName: true } }, seller: { select: { id: true, fullName: true } } },
    });
  }

  private static async assertAccess(id: string, actor: { id: string; role: UserRole }) {
    const conversation = await prisma.conversation.findUnique({ where: { id } });
    if (!conversation) throw new AppError("Conversation not found.", 404);
    if (actor.role !== "ADMIN" && conversation.buyerId !== actor.id && conversation.sellerId !== actor.id) {
      throw new AppError("You are not authorized to access this conversation.", 403);
    }
    return conversation;
  }

  static async messages(id: string, actor: { id: string; role: UserRole }) {
    await this.assertAccess(id, actor);
    return prisma.orderMessage.findMany({
      where: { conversationId: id },
      include: {
        sender: { select: { id: true, fullName: true, role: true } },
        order: { select: { id: true, orderNumber: true, orderStatus: true, ticket: { select: { id: true } } } },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  static async send(id: string, senderId: string, message: string, orderId?: string) {
    const conversation = await this.assertAccess(id, { id: senderId, role: "BUYER" });
    if (orderId) {
      const order = await prisma.order.findFirst({ where: { id: orderId, conversationId: id } });
      if (!order) throw new AppError("The selected transaction does not belong to this conversation.", 404);
    }
    const created = await prisma.orderMessage.create({
      data: { conversationId: id, orderId: orderId || null, senderId, message },
      include: { sender: { select: { id: true, fullName: true, role: true } }, order: { select: { id: true, orderNumber: true, orderStatus: true, ticket: { select: { id: true } } } } },
    });
    await prisma.conversation.update({ where: { id }, data: { updatedAt: created.createdAt } });
    const recipientId = senderId === conversation.buyerId ? conversation.sellerId : conversation.buyerId;
    await prisma.notification.create({
      data: {
        userId: recipientId,
        type: "ORDER_MESSAGE",
        title: orderId ? `New Message${created.order?.orderNumber ? ` on #${created.order.orderNumber}` : ""}` : "New Direct Message",
        message: `${created.sender.fullName}: ${message.slice(0, 120)}`,
        link: orderId ? (created.sender.role === "BUYER" ? `/seller/messages?orderId=${orderId}` : `/messages`) : "/messages",
        orderId: orderId || null,
      },
    }).catch(() => undefined);
    return created;
  }
}
