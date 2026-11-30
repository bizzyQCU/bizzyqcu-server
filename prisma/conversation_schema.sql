-- Review and apply manually only after taking a database backup.
-- This additive PostgreSQL script preserves existing orders and messages.
BEGIN;

CREATE TABLE "Conversation" (
  "id" TEXT NOT NULL,
  "buyerId" TEXT NOT NULL,
  "sellerId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Conversation_buyerId_fkey" FOREIGN KEY ("buyerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Conversation_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Conversation_buyerId_sellerId_key" UNIQUE ("buyerId", "sellerId")
);

CREATE INDEX "Conversation_sellerId_updatedAt_idx" ON "Conversation"("sellerId", "updatedAt");
CREATE INDEX "Conversation_buyerId_updatedAt_idx" ON "Conversation"("buyerId", "updatedAt");

CREATE TABLE "ConversationTicket" (
  "id" TEXT NOT NULL,
  "conversationId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ConversationTicket_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConversationTicket_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ConversationTicket_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConversationTicket_orderId_key" UNIQUE ("orderId")
);
CREATE INDEX "ConversationTicket_conversationId_createdAt_idx" ON "ConversationTicket"("conversationId", "createdAt");

ALTER TABLE "Order" ADD COLUMN "conversationId" TEXT;
ALTER TABLE "OrderMessage" ALTER COLUMN "orderId" DROP NOT NULL;
ALTER TABLE "OrderMessage" ADD COLUMN "conversationId" TEXT;

-- Backfill one shared conversation for every existing buyer/seller pair.
INSERT INTO "Conversation" ("id", "buyerId", "sellerId", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, pair."buyerId", pair."sellerId", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT o."buyerId", sp."userId" AS "sellerId"
  FROM "Order" o
  JOIN "Store" s ON s."id" = o."storeId"
  JOIN "SellerProfile" sp ON sp."id" = s."sellerProfileId"
) pair
ON CONFLICT ("buyerId", "sellerId") DO NOTHING;

UPDATE "Order" o
SET "conversationId" = c."id"
FROM "Store" s
JOIN "SellerProfile" sp ON sp."id" = s."sellerProfileId"
JOIN "Conversation" c ON c."sellerId" = sp."userId"
WHERE s."id" = o."storeId" AND c."buyerId" = o."buyerId";

UPDATE "OrderMessage" m
SET "conversationId" = o."conversationId"
FROM "Order" o
WHERE m."orderId" = o."id";

INSERT INTO "ConversationTicket" ("id", "conversationId", "orderId", "createdAt")
SELECT gen_random_uuid()::text, o."conversationId", o."id", o."createdAt"
FROM "Order" o
ON CONFLICT ("orderId") DO NOTHING;

ALTER TABLE "Order" ALTER COLUMN "conversationId" SET NOT NULL;
ALTER TABLE "OrderMessage" ALTER COLUMN "conversationId" SET NOT NULL;
ALTER TABLE "Order" ADD CONSTRAINT "Order_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderMessage" ADD CONSTRAINT "OrderMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Order_conversationId_createdAt_idx" ON "Order"("conversationId", "createdAt");
CREATE INDEX "OrderMessage_conversationId_createdAt_idx" ON "OrderMessage"("conversationId", "createdAt");
CREATE INDEX "OrderMessage_orderId_createdAt_idx" ON "OrderMessage"("orderId", "createdAt");

COMMIT;
