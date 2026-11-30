import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import { prisma } from "../config/db";
import { env } from "../config/env";
import { generateAccessToken } from "../utils/jwt";
import {
  isEffectivelyMuted,
  isEffectivelyRestricted,
} from "../utils/moderation";
import {
  deleteAdminProductSchema,
  moderateProductSchema,
  moderateUserSchema,
} from "../modules/admin/moderation.validation";

const BASE_URL = process.env.TEST_API_BASE_URL || `http://localhost:${env.PORT}/api/v1`;

async function request(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {}
) {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }

  return { status: res.status, json };
}

async function loginTestAccount(qcuIdNumber: string) {
  const res = await request("/auth/login/password", {
    method: "POST",
    body: { qcuIdNumber, password: process.env.TEST_ACCOUNT_PASSWORD || "12345678" },
  });
  assert.strictEqual(
    res.status,
    200,
    `Expected login 200 for ${qcuIdNumber}, got ${res.status}: ${JSON.stringify(res.json)}`
  );
  return {
    token: res.json.data.token as string,
    user: res.json.data.user,
  };
}

async function run() {
  console.log("--- Starting Admin Moderation & Security Test Suite ---");

  // 1. Unit tests: JWT tokenVersion & expiry checks
  {
    const token = generateAccessToken("00000000-0000-0000-0000-000000000001", 7);
    const decoded = jwt.verify(token, env.JWT_SECRET) as jwt.JwtPayload;
    assert.strictEqual(decoded.tv, 7, "JWT includes tokenVersion claim tv");

    const now = new Date("2026-11-30T10:00:00Z");
    assert.strictEqual(
      isEffectivelyRestricted(
        { isRestricted: true, restrictedUntil: new Date("2026-11-30T09:59:59Z") },
        now
      ),
      false,
      "Expired restriction is treated as inactive"
    );
    assert.strictEqual(
      isEffectivelyRestricted(
        { isRestricted: true, restrictedUntil: new Date("2026-11-30T11:00:00Z") },
        now
      ),
      true,
      "Active timed restriction is enforced"
    );
    assert.strictEqual(
      isEffectivelyMuted({ isMuted: true, mutedUntil: null }, now),
      true,
      "Indefinite mute is enforced"
    );
    assert.strictEqual(
      isEffectivelyMuted(
        { isMuted: true, mutedUntil: new Date("2026-11-30T09:00:00Z") },
        now
      ),
      false,
      "Expired mute is treated as inactive"
    );
    console.log("✓ 1. Unit checks: JWT tokenVersion and timed restriction/mute expiry pass");
  }

  // 2. Unit tests: Zod moderation validation guards
  {
    assert.throws(
      () =>
        moderateUserSchema.parse({
          params: { userId: "not-a-uuid" },
          body: { action: "BAN", reason: "Spamming" },
        }),
      /Invalid user ID/
    );
    assert.throws(
      () =>
        moderateUserSchema.parse({
          params: { userId: "11111111-1111-4111-8111-111111111111" },
          body: { action: "BAN", reason: "bad" },
        }),
      /at least 5 characters/
    );
    assert.throws(
      () =>
        moderateUserSchema.parse({
          params: { userId: "11111111-1111-4111-8111-111111111111" },
          body: { action: "KICK" },
        }),
      /required for KICK/
    );
    assert.throws(
      () =>
        moderateUserSchema.parse({
          params: { userId: "11111111-1111-4111-8111-111111111111" },
          body: { action: "BAN", reason: "Policy breach", durationHours: 24 },
        }),
      /only supported for RESTRICT and MUTE/
    );
    assert.throws(
      () =>
        moderateProductSchema.parse({
          params: { productId: "11111111-1111-4111-8111-111111111111" },
          body: { status: "REJECTED" },
        }),
      /required when rejecting/
    );
    assert.throws(
      () =>
        deleteAdminProductSchema.parse({
          params: { productId: "11111111-1111-4111-8111-111111111111" },
          body: { reason: "abc" },
        }),
      /at least 5 characters/
    );
    console.log("✓ 2. Zod validation guards reject malformed/missing moderation inputs");
  }

  // 3. Live RBAC & Authorization Tests
  const adminSession = await loginTestAccount("00-0001");
  const buyerSession = await loginTestAccount("00-0002");
  const sellerSession = await loginTestAccount("00-0003");

  const fakeUuid = "11111111-1111-4111-8111-111111111111";

  try {
    // 3a. Unauthenticated -> 401
    for (const [method, path, body] of [
      ["GET", "/admin/users", undefined],
      ["POST", `/admin/users/${fakeUuid}/moderate`, { action: "BAN", reason: "Unauthorized check" }],
      ["GET", "/admin/products", undefined],
      ["PATCH", `/admin/products/${fakeUuid}/moderate`, { status: "REJECTED", reason: "Unauthorized check" }],
      ["DELETE", `/admin/products/${fakeUuid}`, { reason: "Unauthorized check" }],
    ] as const) {
      const res = await request(path, { method, body });
      assert.strictEqual(res.status, 401, `Unauthenticated ${method} ${path} should return 401`);
    }

    // 3b. Non-admin BUYER & SELLER -> 403
    for (const caller of [buyerSession, sellerSession]) {
      for (const [method, path, body] of [
        ["GET", "/admin/users", undefined],
        ["POST", `/admin/users/${fakeUuid}/moderate`, { action: "BAN", reason: "Privilege check" }],
        ["GET", "/admin/products", undefined],
        ["PATCH", `/admin/products/${fakeUuid}/moderate`, { status: "REJECTED", reason: "Privilege check" }],
        ["DELETE", `/admin/products/${fakeUuid}`, { reason: "Privilege check" }],
      ] as const) {
        const res = await request(path, { method, token: caller.token, body });
        assert.strictEqual(
          res.status,
          403,
          `Non-admin (${caller.user.role}) ${method} ${path} should return 403, got ${res.status}`
        );
      }
    }

    // 3c. Admin self-moderation blocked (400)
    const selfBan = await request(`/admin/users/${adminSession.user.id}/moderate`, {
      method: "POST",
      token: adminSession.token,
      body: { action: "BAN", reason: "Attempt self ban" },
    });
    assert.strictEqual(selfBan.status, 400, "Admin cannot moderate themselves");

    // 3d. Admin moderating another ADMIN blocked (403)
    const otherAdmin = await prisma.user.create({
      data: {
        qcuIdNumber: "99-9901",
        email: "temp-admin-test@bizzyqcu.edu.ph",
        fullName: "Temp Admin",
        memberType: "STAFF",
        role: "ADMIN",
        verificationStatus: "VERIFIED",
        qcuIdPhotoUrl: "https://example.com/id.png",
        liveSelfieUrl: "https://example.com/selfie.png",
      },
    });
    try {
      const adminOnAdmin = await request(`/admin/users/${otherAdmin.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "BAN", reason: "Attempt ban peer admin" },
      });
      assert.strictEqual(adminOnAdmin.status, 403, "Admin cannot moderate another admin");
    } finally {
      await prisma.user.delete({ where: { id: otherAdmin.id } });
    }
    console.log("✓ 3. RBAC & Authorization: 401 unauth, 403 non-admin, 400 self, 403 peer-admin");

    // 4. Live KICK test (session invalidation via tokenVersion)
    {
      const tempSeller = await loginTestAccount("00-0003");
      const beforeKick = await request("/auth/profile", { token: tempSeller.token });
      assert.strictEqual(beforeKick.status, 200);

      const kickRes = await request(`/admin/users/${sellerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "KICK", reason: "Security test session termination" },
      });
      assert.strictEqual(kickRes.status, 200);

      const afterKick = await request("/auth/profile", { token: tempSeller.token });
      assert.strictEqual(
        afterKick.status,
        401,
        "Kicked user's old JWT must immediately fail with 401"
      );

      const reLogin = await loginTestAccount("00-0003");
      const afterRelogin = await request("/auth/profile", { token: reLogin.token });
      assert.strictEqual(afterRelogin.status, 200, "Kicked user can log back in");
      console.log("✓ 4. Kick immediately invalidates existing JWTs while allowing fresh login");
    }

    // 5. Live RESTRICT & UNRESTRICT test (blocks buyer cart/checkout & seller writes)
    {
      const restrictBuyer = await request(`/admin/users/${buyerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: {
          action: "RESTRICT",
          reason: "Testing purchase restriction enforcement",
          durationHours: 24,
        },
      });
      assert.strictEqual(restrictBuyer.status, 200);
      assert.strictEqual(restrictBuyer.json.data.isRestricted, true);

      const blockedCart = await request("/cart/items", {
        method: "POST",
        token: buyerSession.token,
        body: { productId: fakeUuid, quantity: 1 },
      });
      assert.strictEqual(blockedCart.status, 403, "Restricted buyer blocked from adding to cart");

      const blockedOrder = await request("/orders", {
        method: "POST",
        token: buyerSession.token,
        body: { deliveryMethod: "PICKUP", paymentMethod: "CASH" },
      });
      assert.strictEqual(blockedOrder.status, 403, "Restricted buyer blocked from checkout");

      const profileAllowed = await request("/auth/profile", { token: buyerSession.token });
      assert.strictEqual(profileAllowed.status, 200, "Restricted buyer can still check profile");
      assert.strictEqual(profileAllowed.json.data.isRestricted, true);

      const unrestrictBuyer = await request(`/admin/users/${buyerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "UNRESTRICT", reason: "Test complete" },
      });
      assert.strictEqual(unrestrictBuyer.status, 200);
      assert.strictEqual(unrestrictBuyer.json.data.isRestricted, false);

      // Seller restriction test
      const freshSeller = await loginTestAccount("00-0003");
      const restrictSeller = await request(`/admin/users/${sellerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "RESTRICT", reason: "Testing seller write restriction" },
      });
      assert.strictEqual(restrictSeller.status, 200);

      const blockedCreateProduct = await request("/marketplace/products", {
        method: "POST",
        token: freshSeller.token,
        body: {
          storeId: fakeUuid,
          categoryId: fakeUuid,
          name: "Blocked",
          description: "Should fail because seller is restricted",
          price: 50,
          stockQuantity: 1,
          imageUrls: ["https://example.com/a.png"],
        },
      });
      assert.strictEqual(
        blockedCreateProduct.status,
        403,
        "Restricted seller blocked from creating products"
      );

      await request(`/admin/users/${sellerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "UNRESTRICT", reason: "Test complete" },
      });
      console.log("✓ 5. Restrict/Unrestrict enforces 403 on cart, checkout, and seller listing writes");
    }

    // 6. Live MUTE & UNMUTE test (blocks order messaging)
    {
      const muteRes = await request(`/admin/users/${buyerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "MUTE", reason: "Testing order message mute", durationHours: 2 },
      });
      assert.strictEqual(muteRes.status, 200);
      assert.strictEqual(muteRes.json.data.isMuted, true);

      const blockedMsg = await request(`/orders/${fakeUuid}/messages`, {
        method: "POST",
        token: buyerSession.token,
        body: { message: "Should be blocked by notMuted middleware" },
      });
      assert.strictEqual(blockedMsg.status, 403, "Muted user blocked from sending order messages");

      const unmuteRes = await request(`/admin/users/${buyerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "UNMUTE", reason: "Test complete" },
      });
      assert.strictEqual(unmuteRes.status, 200);
      assert.strictEqual(unmuteRes.json.data.isMuted, false);
      console.log("✓ 6. Mute/Unmute blocks order messaging with 403");
    }

    // 7. Live Product Controls + Seller Ban Catalog Filtering
    {
      const sellerStore = await prisma.store.findFirst({
        where: { sellerProfile: { userId: sellerSession.user.id } },
        select: { id: true },
      });
      assert.ok(sellerStore, "Test seller 00-0003 has a store");

      const category =
        (await prisma.category.findFirst({ select: { id: true } })) ??
        (await prisma.category.create({
          data: { name: "Test Moderation Category", slug: "test-moderation-cat" },
          select: { id: true },
        }));

      const freshSeller = await loginTestAccount("00-0003");
      const createProd = await request("/marketplace/products", {
        method: "POST",
        token: freshSeller.token,
        body: {
          storeId: sellerStore.id,
          categoryId: category.id,
          name: "QA Moderation Test Item",
          description: "Temporary listing to test admin review, takedown, ban hiding, and deletion.",
          price: 99,
          stockQuantity: 10,
          imageUrls: ["https://images.unsplash.com/photo-1544717305-2782549b5136?w=400"],
        },
      });
      assert.strictEqual(createProd.status, 201, `Create product failed: ${JSON.stringify(createProd.json)}`);
      const productId = createProd.json.data.id as string;

      // Admin lists all products & finds it as PENDING
      const adminList = await request("/admin/products?search=QA%20Moderation%20Test%20Item", {
        token: adminSession.token,
      });
      assert.strictEqual(adminList.status, 200);
      assert.ok(
        adminList.json.items.some((p: any) => p.id === productId && p.approvalStatus === "PENDING"),
        "Admin sees newly created PENDING product"
      );

      // Admin approves product
      const approveRes = await request(`/admin/products/${productId}/moderate`, {
        method: "PATCH",
        token: adminSession.token,
        body: { status: "VERIFIED" },
      });
      assert.strictEqual(approveRes.status, 200);
      assert.strictEqual(approveRes.json.data.approvalStatus, "VERIFIED");

      // Public catalog sees approved product
      const publicBeforeBan = await request("/marketplace/products?search=QA%20Moderation%20Test%20Item");
      assert.strictEqual(publicBeforeBan.status, 200);
      assert.ok(
        publicBeforeBan.json.items.some((p: any) => p.id === productId),
        "Public catalog shows approved product before seller ban"
      );

      // Ban seller -> login blocked (403), old token blocked (401), product hidden from catalog
      const banSeller = await request(`/admin/users/${sellerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "BAN", reason: "Testing ban enforcement and catalog hiding" },
      });
      assert.strictEqual(banSeller.status, 200);

      const bannedTokenCheck = await request("/auth/profile", { token: freshSeller.token });
      assert.strictEqual(bannedTokenCheck.status, 401, "Banned user's active JWT rejected with 401");

      const bannedLoginCheck = await request("/auth/login/password", {
        method: "POST",
        body: { qcuIdNumber: "00-0003", password: process.env.TEST_ACCOUNT_PASSWORD || "12345678" },
      });
      assert.strictEqual(bannedLoginCheck.status, 403, "Banned user blocked from logging in with 403");

      const publicDuringBan = await request("/marketplace/products?search=QA%20Moderation%20Test%20Item");
      assert.ok(
        !publicDuringBan.json.items.some((p: any) => p.id === productId),
        "Banned seller's product is hidden from public catalog"
      );

      // Unban seller -> product visible again
      await request(`/admin/users/${sellerSession.user.id}/moderate`, {
        method: "POST",
        token: adminSession.token,
        body: { action: "UNBAN", reason: "Test cleanup" },
      });

      // Admin takes down (REJECTED) an already-VERIFIED product
      const takedownRes = await request(`/admin/products/${productId}/moderate`, {
        method: "PATCH",
        token: adminSession.token,
        body: { status: "REJECTED", reason: "Prohibited test listing takedown" },
      });
      assert.strictEqual(takedownRes.status, 200);
      assert.strictEqual(takedownRes.json.data.approvalStatus, "REJECTED");

      // Admin deletes product
      const deleteRes = await request(`/admin/products/${productId}`, {
        method: "DELETE",
        token: adminSession.token,
        body: { reason: "Removing test product via admin control" },
      });
      assert.strictEqual(deleteRes.status, 200);
      assert.strictEqual(deleteRes.json.data.deleted, true);

      // Verify product is gone from admin list and public endpoint
      const afterDeleteList = await request("/admin/products?search=QA%20Moderation%20Test%20Item", {
        token: adminSession.token,
      });
      assert.ok(
        !afterDeleteList.json.items.some((p: any) => p.id === productId),
        "Deleted product is no longer listed in admin products"
      );
      console.log("✓ 7. Product review, approve, takedown, seller ban hiding, and admin delete pass");
    }

    // 8. Seller Account Info Modification -> Automatic Admin Verification Gate
    {
      const sellerBefore = await prisma.user.findUniqueOrThrow({
        where: { id: sellerSession.user.id },
        select: {
          email: true,
          contactNumber: true,
          sellerProfile: {
            select: {
              id: true,
              store: {
                select: {
                  id: true,
                  description: true,
                  pickupLocation: true,
                  contactNumber: true,
                },
              },
            },
          },
        },
      });
      const sellerProfileId = sellerBefore.sellerProfile!.id;
      const storeId = sellerBefore.sellerProfile!.store!.id;

      try {
        const freshSellerForEdit = await loginTestAccount("00-0003");

        // 8a. Toggling isOpen alone keeps store VERIFIED
        const openToggleRes = await request("/marketplace/stores/me", {
          method: "PATCH",
          token: freshSellerForEdit.token,
          body: { isOpen: false },
        });
        assert.strictEqual(openToggleRes.status, 200);
        assert.strictEqual(openToggleRes.json.data.approvalStatus, "VERIFIED");

        await request("/marketplace/stores/me", {
          method: "PATCH",
          token: freshSellerForEdit.token,
          body: { isOpen: true },
        });

        // 8b. Modifying store bio via /organization/profile resets store.approvalStatus to PENDING
        const bioEditRes = await request("/organization/profile", {
          method: "PUT",
          token: freshSellerForEdit.token,
          body: { field: "bio", value: "Updated QCU seller bio awaiting admin approval." },
        });
        assert.strictEqual(bioEditRes.status, 200);
        assert.strictEqual(bioEditRes.json.data.requiresAdminVerification, true);
        assert.strictEqual(bioEditRes.json.data.storeApprovalStatus, "PENDING");

        const pendingStoresQueue = await request("/admin/verifications?type=store", {
          token: adminSession.token,
        });
        assert.ok(
          pendingStoresQueue.json.items.some((s: any) => s.id === storeId),
          "Modified store appears in Admin Store Profiles verification queue"
        );

        const publicWhileStorePending = await request(`/marketplace/stores/${storeId}`);
        assert.strictEqual(publicWhileStorePending.status, 404, "Modified store is hidden until approved");

        // Admin approves modified store -> store becomes VERIFIED again
        const approveStoreRes = await request(`/admin/verifications/stores/${storeId}`, {
          method: "PATCH",
          token: adminSession.token,
          body: { status: "VERIFIED" },
        });
        assert.strictEqual(approveStoreRes.status, 200);
        assert.strictEqual(approveStoreRes.json.data.approvalStatus, "VERIFIED");

        // 8c. Modifying seller contact number via /organization/profile resets sellerProfile to PENDING
        const contactEditRes = await request("/organization/profile", {
          method: "PUT",
          token: freshSellerForEdit.token,
          body: { field: "contact", value: "09181112233" },
        });
        assert.strictEqual(contactEditRes.status, 200);
        assert.strictEqual(contactEditRes.json.data.requiresAdminVerification, true);
        assert.strictEqual(contactEditRes.json.data.sellerVerificationStatus, "PENDING");

        const pendingSellersQueue = await request("/admin/verifications?type=seller", {
          token: adminSession.token,
        });
        assert.ok(
          pendingSellersQueue.json.items.some((s: any) => s.id === sellerProfileId),
          "Seller with modified contact appears in Admin Seller Endorsements queue"
        );

        const publicWhileSellerPending = await request(`/marketplace/stores/${storeId}`);
        assert.strictEqual(
          publicWhileSellerPending.status,
          404,
          "Store is hidden from buyers while seller verification is PENDING"
        );

        // 8d. Modifying seller email via /auth/email also keeps/sets seller verification PENDING
        const tempEmail = `seller-reverify-${Date.now()}@qcu.edu.ph`;
        const emailEditRes = await request("/auth/email", {
          method: "PATCH",
          token: freshSellerForEdit.token,
          body: { email: tempEmail },
        });
        assert.strictEqual(emailEditRes.status, 200);
        assert.strictEqual(emailEditRes.json.data.requiresAdminVerification, true);

        // Admin re-verifies seller -> restores VERIFIED access
        const approveSellerRes = await request(`/admin/verifications/sellers/${sellerProfileId}`, {
          method: "PATCH",
          token: adminSession.token,
          body: { status: "VERIFIED" },
        });
        assert.strictEqual(approveSellerRes.status, 200);
        assert.strictEqual(approveSellerRes.json.data.verificationStatus, "VERIFIED");

        const publicAfterReverify = await request(`/marketplace/stores/${storeId}`);
        assert.strictEqual(publicAfterReverify.status, 200, "Store visible again after admin verification");
        console.log("✓ 8. Seller account & store modifications require admin verification cleanly");
      } finally {
        await prisma.user.update({
          where: { id: sellerSession.user.id },
          data: {
            email: sellerBefore.email,
            contactNumber: sellerBefore.contactNumber,
            lastEmailChange: null,
            lastContactChange: null,
          },
        });
        await prisma.sellerProfile.update({
          where: { id: sellerProfileId },
          data: { verificationStatus: "VERIFIED", rejectionReason: null },
        });
        if (sellerBefore.sellerProfile?.store) {
          await prisma.store.update({
            where: { id: storeId },
            data: {
              description: sellerBefore.sellerProfile.store.description,
              pickupLocation: sellerBefore.sellerProfile.store.pickupLocation,
              contactNumber: sellerBefore.sellerProfile.store.contactNumber,
              approvalStatus: "VERIFIED",
              rejectionReason: null,
              isOpen: true,
              lastBioChange: null,
              lastLocationChange: null,
              lastContactChange: null,
              lastProfileChange: null,
            },
          });
        }
      }
    }
  } finally {
    // Restore clean moderation state on test accounts and remove test audit/notification rows
    await prisma.user.updateMany({
      where: { qcuIdNumber: { in: ["00-0002", "00-0003"] } },
      data: {
        isBanned: false,
        banReason: null,
        bannedAt: null,
        bannedByAdminId: null,
        isRestricted: false,
        restrictionReason: null,
        restrictedAt: null,
        restrictedUntil: null,
        restrictedByAdminId: null,
        isMuted: false,
        muteReason: null,
        mutedAt: null,
        mutedUntil: null,
        mutedByAdminId: null,
        lastKickedAt: null,
      },
    });
    await prisma.auditLog.deleteMany({
      where: {
        actorId: { in: [adminSession.user.id, sellerSession.user.id] },
        action: {
          in: [
            "BANNED_USER",
            "UNBANNED_USER",
            "KICKED_USER",
            "RESTRICTED_USER",
            "UNRESTRICTED_USER",
            "MUTED_USER",
            "UNMUTED_USER",
            "APPROVED_PRODUCT",
            "REJECTED_PRODUCT",
            "DELETED_PRODUCT",
            "APPROVED_SELLER",
            "APPROVED_STORE",
            "SELLER_REVERIFICATION_REQUIRED",
            "STORE_REVERIFICATION_REQUIRED",
          ],
        },
        createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
      },
    });
    await prisma.product.deleteMany({
      where: { name: "QA Moderation Test Item" },
    });
    await prisma.notification.deleteMany({
      where: {
        userId: { in: [buyerSession.user.id, sellerSession.user.id] },
        type: { in: ["MODERATION", "PRODUCT_MODERATION"] },
        createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
      },
    });
  }

  console.log("--- All Admin Moderation & Security Tests Passed! ---");
}

run()
  .catch((err) => {
    console.error("Test Suite Failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
