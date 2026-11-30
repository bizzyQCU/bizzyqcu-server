-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "buyerId" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationTicket" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Conversation_sellerId_updatedAt_idx" ON "Conversation"("sellerId", "updatedAt");

-- CreateIndex
CREATE INDEX "Conversation_buyerId_updatedAt_idx" ON "Conversation"("buyerId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_buyerId_sellerId_key" ON "Conversation"("buyerId", "sellerId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationTicket_orderId_key" ON "ConversationTicket"("orderId");

-- CreateIndex
CREATE INDEX "ConversationTicket_conversationId_createdAt_idx" ON "ConversationTicket"("conversationId", "createdAt");

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationTicket" ADD CONSTRAINT "ConversationTicket_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationTicket" ADD CONSTRAINT "ConversationTicket_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- DropForeignKey
ALTER TABLE "OrderMessage" DROP CONSTRAINT "OrderMessage_orderId_fkey";

-- AlterTable (add nullable conversationId first so existing rows can be backfilled)
ALTER TABLE "Order" ADD COLUMN     "conversationId" TEXT;

-- AlterTable
ALTER TABLE "OrderMessage" ADD COLUMN     "conversationId" TEXT,
ALTER COLUMN "orderId" DROP NOT NULL;

-- AddForeignKey (preserve shared conversation history when an order is deleted)
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill one shared conversation per existing buyer/seller pair
INSERT INTO "Conversation" ("id", "buyerId", "sellerId", "createdAt", "updatedAt")
SELECT
    gen_random_uuid()::text,
    pair."buyerId",
    pair."sellerId",
    pair."firstActivityAt",
    pair."lastActivityAt"
FROM (
    SELECT
        o."buyerId",
        sp."userId" AS "sellerId",
        MIN(o."createdAt") AS "firstActivityAt",
        GREATEST(MAX(o."createdAt"), COALESCE(MAX(m."createdAt"), MAX(o."createdAt"))) AS "lastActivityAt"
    FROM "Order" o
    JOIN "Store" s ON s."id" = o."storeId"
    JOIN "SellerProfile" sp ON sp."id" = s."sellerProfileId"
    LEFT JOIN "OrderMessage" m ON m."orderId" = o."id"
    GROUP BY o."buyerId", sp."userId"
) pair
ON CONFLICT ("buyerId", "sellerId") DO NOTHING;

-- Backfill Order.conversationId
UPDATE "Order" o
SET "conversationId" = c."id"
FROM "Store" s
JOIN "SellerProfile" sp ON sp."id" = s."sellerProfileId"
JOIN "Conversation" c ON c."sellerId" = sp."userId"
WHERE s."id" = o."storeId" AND c."buyerId" = o."buyerId";

-- Backfill OrderMessage.conversationId
UPDATE "OrderMessage" m
SET "conversationId" = o."conversationId"
FROM "Order" o
WHERE m."orderId" = o."id";

-- Backfill ConversationTicket (one per existing Order)
INSERT INTO "ConversationTicket" ("id", "conversationId", "orderId", "createdAt")
SELECT gen_random_uuid()::text, o."conversationId", o."id", o."createdAt"
FROM "Order" o
ON CONFLICT ("orderId") DO NOTHING;

-- Tighten NOT NULL constraints after backfill
ALTER TABLE "Order" ALTER COLUMN "conversationId" SET NOT NULL;
ALTER TABLE "OrderMessage" ALTER COLUMN "conversationId" SET NOT NULL;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Order_conversationId_createdAt_idx" ON "Order"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderMessage_conversationId_createdAt_idx" ON "OrderMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderMessage_orderId_createdAt_idx" ON "OrderMessage"("orderId", "createdAt");
