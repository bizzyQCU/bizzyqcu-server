import { prisma, Prisma } from "../../config/db";
import { AppError } from "../../utils/AppError";

export type NotificationInput = {
  userId: string;
  type: string;
  title: string;
  message: string;
  link?: string | null;
  orderId?: string | null;
  metadata?: Prisma.InputJsonObject;
};

export class NotificationService {
  /**
   * Creates a notification. Pass the transaction client (`tx`) when the
   * notification must commit together with the triggering change.
   */
  static async create(client: any, input: NotificationInput) {
    return (client ?? prisma).notification.create({
      data: {
        userId: input.userId,
        type: input.type,
        title: input.title,
        message: input.message,
        link: input.link ?? null,
        orderId: input.orderId ?? null,
        metadata: input.metadata,
      },
    });
  }

  static async list(
    userId: string,
    query: { page?: number; limit?: number; unreadOnly?: boolean }
  ) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(query.unreadOnly ? { isRead: false } : {}),
    };

    const [items, total, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId, isRead: false } }),
    ]);

    return {
      items,
      unreadCount,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  static async markRead(userId: string, notificationId: string) {
    const existing = await prisma.notification.findFirst({
      where: { id: notificationId, userId },
      select: { id: true, isRead: true },
    });
    if (!existing) throw new AppError("Notification not found.", 404);
    if (existing.isRead) {
      return prisma.notification.findUniqueOrThrow({ where: { id: notificationId } });
    }
    return prisma.notification.update({
      where: { id: notificationId },
      data: { isRead: true, readAt: new Date() },
    });
  }

  static async markAllRead(userId: string) {
    const result = await prisma.notification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true, readAt: new Date() },
    });
    return { updated: result.count };
  }
}
