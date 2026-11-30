import { z } from "zod";

/** Coerces `"true"` / `"false"` query params to boolean while leaving empty/unset as undefined. */
export const optionalBooleanQuery = z.preprocess((val) => {
  if (val === undefined || val === null || val === "") return undefined;
  if (val === true || val === "true" || val === "1") return true;
  if (val === false || val === "false" || val === "0") return false;
  return val;
}, z.boolean().optional());

export const optionalBlankString = z
  .string()
  .trim()
  .optional()
  .or(z.literal(""))
  .transform((v) => (v === "" ? undefined : v));

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const optionalDateQuery = optionalBlankString.refine(
  (v) => v === undefined || ISO_DATE_RE.test(v) || !Number.isNaN(Date.parse(v)),
  "Invalid date format (expected YYYY-MM-DD)"
);

export function hasValidDateRange(from?: string, to?: string): boolean {
  if (!from || !to) return true;
  return new Date(from) <= new Date(to);
}

/**
 * Parses `from` and `to` (YYYY-MM-DD or ISO string) into an inclusive Prisma DateTimeFilter `{ gte, lt }`
 * covering the full `to` calendar day (Manila UTC+8 safe by using UTC midnight bounds or adding 1 day to YYYY-MM-DD).
 */
export function parseDateRangeFilter(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined;
  const filter: { gte?: Date; lt?: Date } = {};

  if (from) {
    filter.gte = ISO_DATE_RE.test(from)
      ? new Date(`${from}T00:00:00.000+08:00`)
      : new Date(from);
  }

  if (to) {
    if (ISO_DATE_RE.test(to)) {
      const endStart = new Date(`${to}T00:00:00.000+08:00`);
      filter.lt = new Date(endStart.getTime() + 24 * 60 * 60 * 1000);
    } else {
      const parsed = new Date(to);
      filter.lt = new Date(parsed.getTime() + 1);
    }
  }

  return filter;
}

export function splitCsvParam(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}
