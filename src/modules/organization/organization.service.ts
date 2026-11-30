import { prisma } from "../../config/db";
import { AppError } from "../../utils/AppError";
import { AUDIT_ACTIONS, logAudit } from "../../utils/audit";
import { hashPassword, comparePassword } from "../../utils/password";

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000; // 604,800,000 ms

export class OrganizationService {
  /**
   * Helper to verify if 7 days have passed since the last change for a field.
   * Throws 403 Forbidden if still in cooldown.
   */
  private static checkCooldown(lastChange: Date | null | undefined, fieldName: string) {
    if (!lastChange) return;
    const elapsed = Date.now() - new Date(lastChange).getTime();
    if (elapsed < SEVEN_DAYS_MS) {
      throw new AppError(`You can only change this ${fieldName} once every 7 days.`, 403);
    }
  }

  /**
   * Helper to generate a unique URL slug for store names.
   */
  private static async generateUniqueSlug(name: string, excludeId?: string) {
    const baseSlug =
      name
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "store";

    let slug = baseSlug;
    let counter = 2;

    while (
      await prisma.store.findFirst({
        where: {
          slug,
          ...(excludeId ? { NOT: { id: excludeId } } : {}),
        },
        select: { id: true },
      })
    ) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    return slug;
  }

  /**
   * Get organization profile and current cooldown timestamps.
   */
  static async getProfile(userId: string) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        sellerProfile: {
          include: { store: true },
        },
      },
    });

    if (!user) {
      throw new AppError("User not found.", 404);
    }

    const store = user.sellerProfile?.store;

    return {
      id: user.id,
      email: user.email,
      contactNumber: user.contactNumber || store?.contactNumber || null,
      name: store?.name || user.fullName,
      location: store?.pickupLocation || null,
      bio: store?.description || null,
      logoUrl: store?.logoUrl || null,
      bannerUrl: store?.bannerUrl || null,
      storeId: store?.id || null,
      isOpen: store?.isOpen ?? true,
      approvalStatus: store?.approvalStatus || null,
      rejectionReason: store?.rejectionReason || null,
      userVerificationStatus: user.verificationStatus,
      sellerVerificationStatus: user.sellerProfile?.verificationStatus || null,
      sellerRejectionReason: user.sellerProfile?.rejectionReason || null,
      cooldowns: {
        email: user.lastEmailChange,
        contact: user.lastContactChange || store?.lastContactChange,
        password: user.lastPasswordChange,
        name: store?.lastNameChange,
        location: store?.lastLocationChange,
        bio: store?.lastBioChange,
      },
    };
  }

  /**
   * Update organization / seller profile with 7-day cooldown and validation checks.
   * Any modification to seller account or store profile fields automatically
   * requires administrator verification before taking public effect.
   */
  static async updateProfile(userId: string, body: any) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        sellerProfile: {
          include: { store: true },
        },
      },
    });

    if (!user) {
      throw new AppError("User not found.", 404);
    }

    let store = user.sellerProfile?.store || null;
    const isSingleField = Boolean(body.field);
    const singleFieldKey = isSingleField ? String(body.field).toLowerCase().trim() : null;

    if (
      singleFieldKey &&
      !["contact", "email", "name", "location", "bio"].includes(singleFieldKey)
    ) {
      throw new AppError(`Unknown field: ${body.field}`, 400);
    }

    const rawContact =
      singleFieldKey === "contact" ? body.value : body.contactNumber ?? body.contact;
    const rawEmail = singleFieldKey === "email" ? body.value : body.email;
    const rawName = singleFieldKey === "name" ? body.value : body.name;
    const rawLocation = singleFieldKey === "location" ? body.value : body.location;
    const rawBio = singleFieldKey === "bio" ? body.value : body.bio;

    const now = new Date();
    const updateUserData: any = {};
    const updateStoreData: any = {};
    const accountChangedFields: string[] = [];
    const storeChangedFields: string[] = [];

    if (rawContact !== undefined) {
      const contactVal = typeof rawContact === "string" ? rawContact.trim() : "";
      if (!/^09\d{9}$/.test(contactVal)) {
        throw new AppError(
          "Contact number must be exactly 11 digits, numbers only, and start with 09.",
          400
        );
      }
      const currentContact = (user.contactNumber || store?.contactNumber || "").trim();
      if (contactVal !== currentContact) {
        this.checkCooldown(user.lastContactChange, "contact");
        updateUserData.contactNumber = contactVal;
        updateUserData.lastContactChange = now;
        if (store) {
          updateStoreData.contactNumber = contactVal;
          updateStoreData.lastContactChange = now;
        }
        accountChangedFields.push("contactNumber");
      }
    }

    if (rawEmail !== undefined) {
      const emailVal = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailVal || !emailRegex.test(emailVal)) {
        throw new AppError("A valid email address is required.", 400);
      }
      if (emailVal !== user.email.toLowerCase()) {
        this.checkCooldown(user.lastEmailChange, "email");
        const existing = await prisma.user.findFirst({
          where: { email: { equals: emailVal, mode: "insensitive" }, NOT: { id: userId } },
          select: { id: true },
        });
        if (existing) {
          throw new AppError("This email address is already in use.", 409);
        }
        updateUserData.email = emailVal;
        updateUserData.lastEmailChange = now;
        accountChangedFields.push("email");
      }
    }

    const nameVal = rawName !== undefined ? String(rawName).trim() : undefined;
    const locationVal = rawLocation !== undefined ? String(rawLocation).trim() : undefined;
    const bioVal = rawBio !== undefined ? String(rawBio).trim() : undefined;

    if (nameVal !== undefined && nameVal.length < 3) {
      throw new AppError("Organization name must be at least 3 characters.", 400);
    }
    if (locationVal !== undefined && locationVal.length < 1) {
      throw new AppError("Campus location cannot be empty.", 400);
    }
    if (bioVal !== undefined && bioVal.length < 10) {
      throw new AppError("Short bio must be at least 10 characters.", 400);
    }

    if (store) {
      if (nameVal !== undefined) {
        if (nameVal !== store.name) {
          this.checkCooldown(store.lastNameChange, "name");
          const existingName = await prisma.store.findUnique({
            where: { name: nameVal },
            select: { id: true },
          });
          if (existingName && existingName.id !== store.id) {
            throw new AppError("This organization name is already taken.", 409);
          }
          updateStoreData.name = nameVal;
          updateStoreData.slug = await this.generateUniqueSlug(nameVal, store.id);
          updateStoreData.lastNameChange = now;
          storeChangedFields.push("name");
        } else if (store.approvalStatus === "REJECTED") {
          storeChangedFields.push("name");
        }
      }

      if (locationVal !== undefined) {
        if (locationVal !== (store.pickupLocation ?? "")) {
          this.checkCooldown(store.lastLocationChange, "location");
          updateStoreData.pickupLocation = locationVal;
          updateStoreData.lastLocationChange = now;
          storeChangedFields.push("pickupLocation");
        } else if (store.approvalStatus === "REJECTED") {
          storeChangedFields.push("pickupLocation");
        }
      }

      if (bioVal !== undefined) {
        if (bioVal !== (store.description ?? "")) {
          this.checkCooldown(store.lastBioChange, "bio");
          updateStoreData.description = bioVal;
          updateStoreData.lastBioChange = now;
          storeChangedFields.push("description");
        } else if (store.approvalStatus === "REJECTED") {
          storeChangedFields.push("description");
        }
      }
    }

    const isSellerAccount =
      user.role !== "ADMIN" && (user.role === "SELLER" || Boolean(user.sellerProfile));
    const requiresSellerReverification =
      isSellerAccount &&
      Boolean(user.sellerProfile) &&
      user.sellerProfile!.verificationStatus === "REJECTED" &&
      storeChangedFields.length > 0;
    const requiresStoreReverification =
      Boolean(store) && storeChangedFields.length > 0;

    // Auto-provision a pending Store if an already-verified seller edits store fields before store setup.
    const shouldCreateStore =
      !store &&
      Boolean(user.sellerProfile) &&
      user.sellerProfile!.verificationStatus === "VERIFIED" &&
      (nameVal !== undefined || locationVal !== undefined || bioVal !== undefined);

    if (shouldCreateStore) {
      const initialName = nameVal || `${user.fullName}'s Store`;
      const existingName = await prisma.store.findUnique({
        where: { name: initialName },
        select: { id: true },
      });
      if (existingName) {
        throw new AppError("This organization name is already taken.", 409);
      }
      const slug = await this.generateUniqueSlug(initialName);
      store = await prisma.store.create({
        data: {
          sellerProfileId: user.sellerProfile!.id,
          name: initialName,
          slug,
          description: bioVal || "Campus seller store profile awaiting administrator review.",
          pickupLocation: locationVal || null,
          contactNumber: updateUserData.contactNumber ?? user.contactNumber ?? null,
          approvalStatus: "PENDING",
          lastProfileChange: now,
        },
      });
      storeChangedFields.push("storeCreated");
    } else if (
      Object.keys(updateUserData).length > 0 ||
      Object.keys(updateStoreData).length > 0 ||
      requiresSellerReverification ||
      requiresStoreReverification
    ) {
      await prisma.$transaction(async (tx: any) => {
        if (Object.keys(updateUserData).length > 0) {
          await tx.user.update({
            where: { id: userId },
            data: updateUserData,
          });

          if (accountChangedFields.length > 0) {
            await logAudit(tx, {
              actorId: userId,
              subsystem: "AUTH",
              action: "USER_PROFILE_UPDATED",
              targetId: userId,
              details: {
                targetType: "USER",
                changedFields: accountChangedFields,
              },
            });
          }
        }

        if (requiresSellerReverification && user.sellerProfile) {
          await tx.sellerProfile.update({
            where: { id: user.sellerProfile.id },
            data: {
              verificationStatus: "PENDING",
              rejectionReason: null,
            },
          });

          await logAudit(tx, {
            actorId: userId,
            subsystem: "AUTH",
            action: AUDIT_ACTIONS.SELLER_REVERIFICATION_REQUIRED,
            targetId: user.sellerProfile.id,
            details: {
              targetType: "SELLER_PROFILE",
              ownerUserId: userId,
              changedFields: accountChangedFields,
              previousStatus: user.sellerProfile.verificationStatus,
              newStatus: "PENDING",
            },
          });
        }

        if (store && (Object.keys(updateStoreData).length > 0 || requiresStoreReverification)) {
          if (requiresStoreReverification) {
            updateStoreData.approvalStatus = "PENDING";
            updateStoreData.rejectionReason = null;
          }
          updateStoreData.lastProfileChange = now;
          await tx.store.update({
            where: { id: store.id },
            data: updateStoreData,
          });

          if (requiresStoreReverification) {
            await logAudit(tx, {
              actorId: userId,
              subsystem: "MARKETPLACE",
              action: AUDIT_ACTIONS.STORE_REVERIFICATION_REQUIRED,
              targetId: store.id,
              details: {
                targetType: "STORE",
                ownerUserId: userId,
                changedFields: storeChangedFields,
                previousStatus: store.approvalStatus,
                newStatus: "PENDING",
              },
            });
          }
        }
      });
    }

    const requiresAdminVerification =
      requiresSellerReverification || requiresStoreReverification || shouldCreateStore;
    const singleValue =
      singleFieldKey === "contact"
        ? updateUserData.contactNumber ?? rawContact
        : singleFieldKey === "email"
          ? updateUserData.email ?? rawEmail
          : singleFieldKey
            ? String(body.value).trim()
            : undefined;

    return {
      message: requiresAdminVerification
        ? "Profile updated and submitted for administrator verification."
        : "Profile updated successfully.",
      ...(singleFieldKey ? { field: singleFieldKey, value: singleValue } : {}),
      requiresAdminVerification,
      sellerVerificationStatus: requiresSellerReverification
        ? "PENDING"
        : user.sellerProfile?.verificationStatus ?? null,
      storeApprovalStatus:
        requiresStoreReverification || shouldCreateStore
          ? "PENDING"
          : store?.approvalStatus ?? null,
    };
  }

  /**
   * Change password with bcrypt verification and 7-day server cooldown.
   * Throws 401 Unauthorized if current password does not match.
   * Throws 403 Forbidden if password change is currently on cooldown.
   */
  static async changePassword(
    userId: string,
    data: { currentPassword: string; newPassword: string }
  ) {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        passwordHash: true,
        lastPasswordChange: true,
      },
    });

    if (!user) {
      throw new AppError("User not found.", 404);
    }

    // Enforce 7-day cooldown on password change
    this.checkCooldown(user.lastPasswordChange, "password");

    if (!user.passwordHash) {
      throw new AppError("No password set on this account.", 400);
    }

    // Security: Use bcrypt to compare currentPassword with hashed password
    const isMatched = await comparePassword(data.currentPassword, user.passwordHash);
    if (!isMatched) {
      throw new AppError("Current password does not match.", 401);
    }

    if (!data.newPassword || data.newPassword.length < 8) {
      throw new AppError("New password must be at least 8 characters.", 400);
    }

    // Hash the new password and update with cooldown timestamp
    const newHash = await hashPassword(data.newPassword);
    await prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash: newHash,
        lastPasswordChange: new Date(),
      },
    });

    return {
      message: "Password changed successfully.",
    };
  }
}
