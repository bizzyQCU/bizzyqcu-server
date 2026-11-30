/**
 * reset-to-clean.ts
 *
 * Wipes all mockup/seed data while preserving QA and test accounts
 * (QCU IDs starting with "00-" or "QA-" or "OJ-").
 *
 * Run with: npx tsx prisma/reset-to-clean.ts
 */

import { prisma } from "../src/config/db";

const PRESERVED_ID_PREFIXES = ["00-", "QA-", "OJ-"];

function isPreserved(qcuIdNumber: string): boolean {
  return PRESERVED_ID_PREFIXES.some((prefix) =>
    qcuIdNumber.toUpperCase().startsWith(prefix)
  );
}

async function main() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to wipe a production database.");
  }

  console.log("🧹 Clearing mockup/seed data from BizzyQCU database...\n");

  // Identify preserved user IDs
  const allUsers = await prisma.user.findMany({
    select: { id: true, qcuIdNumber: true, fullName: true, role: true },
  });

  const preservedIds = allUsers
    .filter((u) => isPreserved(u.qcuIdNumber))
    .map((u) => u.id);

  const deletedUsers = allUsers.filter((u) => !isPreserved(u.qcuIdNumber));

  console.log(`Preserving ${preservedIds.length} accounts:`);
  allUsers
    .filter((u) => isPreserved(u.qcuIdNumber))
    .forEach((u) =>
      console.log(`  ✅ ${u.qcuIdNumber} — ${u.fullName} (${u.role})`)
    );

  console.log(`\nDeleting ${deletedUsers.length} mockup accounts:`);
  deletedUsers.forEach((u) =>
    console.log(`  🗑  ${u.qcuIdNumber} — ${u.fullName} (${u.role})`)
  );

  if (deletedUsers.length === 0) {
    console.log("\n✨ Database already clean — nothing to delete.");
    return;
  }

  const deletedUserIds = deletedUsers.map((u) => u.id);

  // Delete in dependency order
  const [auditLogs, complaints, messages, payments, orderItems, orders, cartItems, carts, products, stores, sellerProfiles, passkeys] = await Promise.all([
    prisma.auditLog.deleteMany({ where: { actorId: { in: deletedUserIds } } }),
    prisma.complaint.deleteMany({ where: { OR: [{ buyerId: { in: deletedUserIds } }, { sellerId: { in: deletedUserIds } }] } }),
    prisma.orderMessage.deleteMany({ where: { senderId: { in: deletedUserIds } } }),
    prisma.paymentTransaction.deleteMany({ where: { order: { buyerId: { in: deletedUserIds } } } }),
    prisma.orderItem.deleteMany({ where: { order: { buyerId: { in: deletedUserIds } } } }),
    prisma.order.deleteMany({ where: { buyerId: { in: deletedUserIds } } }),
    prisma.cartItem.deleteMany({ where: { cart: { userId: { in: deletedUserIds } } } }),
    prisma.cart.deleteMany({ where: { userId: { in: deletedUserIds } } }),
    prisma.product.deleteMany({ where: { store: { sellerProfile: { userId: { in: deletedUserIds } } } } }),
    prisma.store.deleteMany({ where: { sellerProfile: { userId: { in: deletedUserIds } } } }),
    prisma.sellerProfile.deleteMany({ where: { userId: { in: deletedUserIds } } }),
    prisma.passkeyCredential.deleteMany({ where: { userId: { in: deletedUserIds } } }),
  ]);

  await prisma.user.deleteMany({ where: { id: { in: deletedUserIds } } });

  // Also clean up any dangling categories with no products
  const emptyCategories = await prisma.category.findMany({
    where: { products: { none: {} } },
    select: { id: true, name: true },
  });
  if (emptyCategories.length > 0) {
    await prisma.category.deleteMany({ where: { id: { in: emptyCategories.map((c) => c.id) } } });
    console.log(`\nRemoved ${emptyCategories.length} empty product categories.`);
  }

  console.log("\n✅ Cleanup complete:");
  console.log(`  auditLogs: ${auditLogs.count} deleted`);
  console.log(`  complaints: ${complaints.count} deleted`);
  console.log(`  messages: ${messages.count} deleted`);
  console.log(`  payments: ${payments.count} deleted`);
  console.log(`  orderItems: ${orderItems.count} deleted`);
  console.log(`  orders: ${orders.count} deleted`);
  console.log(`  cartItems: ${cartItems.count} deleted`);
  console.log(`  carts: ${carts.count} deleted`);
  console.log(`  products: ${products.count} deleted`);
  console.log(`  stores: ${stores.count} deleted`);
  console.log(`  sellerProfiles: ${sellerProfiles.count} deleted`);
  console.log(`  passkeys: ${passkeys.count} deleted`);
  console.log(`  users: ${deletedUsers.length} deleted`);
}

main()
  .catch((e) => {
    console.error("❌ Reset failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
