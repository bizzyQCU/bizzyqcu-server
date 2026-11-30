export const USER_MODERATION_SELECT = {
  isBanned: true,
  banReason: true,
  bannedAt: true,
  isRestricted: true,
  restrictionReason: true,
  restrictedAt: true,
  restrictedUntil: true,
  isMuted: true,
  muteReason: true,
  mutedAt: true,
  mutedUntil: true,
  tokenVersion: true,
} as const;

export interface UserModerationFields {
  isBanned: boolean;
  banReason?: string | null;
  bannedAt?: Date | null;
  isRestricted: boolean;
  restrictionReason?: string | null;
  restrictedAt?: Date | null;
  restrictedUntil?: Date | null;
  isMuted: boolean;
  muteReason?: string | null;
  mutedAt?: Date | null;
  mutedUntil?: Date | null;
}

export function isEffectivelyRestricted(
  user: Pick<UserModerationFields, "isRestricted" | "restrictedUntil">,
  now: Date = new Date()
): boolean {
  if (!user.isRestricted) return false;
  if (user.restrictedUntil && user.restrictedUntil <= now) return false;
  return true;
}

export function isEffectivelyMuted(
  user: Pick<UserModerationFields, "isMuted" | "mutedUntil">,
  now: Date = new Date()
): boolean {
  if (!user.isMuted) return false;
  if (user.mutedUntil && user.mutedUntil <= now) return false;
  return true;
}

export function formatBanMessage(banReason?: string | null): string {
  const detail = banReason?.trim() ? ` Reason: ${banReason.trim()}` : "";
  return `Your account has been suspended by an administrator.${detail}`;
}

export function formatRestrictionMessage(
  reason?: string | null,
  until?: Date | null
): string {
  const detail = reason?.trim() ? ` Reason: ${reason.trim()}` : "";
  const expiry = until ? ` (until ${until.toISOString()})` : "";
  return `Your account is currently restricted from marketplace transactions${expiry}.${detail}`;
}

export function formatMuteMessage(
  reason?: string | null,
  until?: Date | null
): string {
  const detail = reason?.trim() ? ` Reason: ${reason.trim()}` : "";
  const expiry = until ? ` (until ${until.toISOString()})` : "";
  return `Your account is currently muted from sending order messages${expiry}.${detail}`;
}

export function buildModerationSnapshot(
  user: UserModerationFields,
  now: Date = new Date()
) {
  const restricted = isEffectivelyRestricted(user, now);
  const muted = isEffectivelyMuted(user, now);

  return {
    isBanned: user.isBanned,
    banReason: user.isBanned ? user.banReason ?? null : null,
    bannedAt: user.isBanned ? user.bannedAt ?? null : null,
    isRestricted: restricted,
    restrictionReason: restricted ? user.restrictionReason ?? null : null,
    restrictedUntil: restricted ? user.restrictedUntil ?? null : null,
    isMuted: muted,
    muteReason: muted ? user.muteReason ?? null : null,
    mutedUntil: muted ? user.mutedUntil ?? null : null,
  };
}
