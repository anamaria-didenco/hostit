/**
 * A venue's slug is its public form address, /enquire/<slug>. Two venues
 * must never share one, or the link would open either venue's form. The
 * database also refuses duplicates once migration 0116 could add its unique
 * index (it is skipped while old duplicates exist).
 */
import { TRPCError } from "@trpc/server";
import { and, eq, ne } from "drizzle-orm";
import { venueSettings } from "../drizzle/schema";
import { getDb } from "./db";

/** URL-safe form of what was typed: lower case, a-z 0-9 and dashes, at most 60. */
export function normaliseVenueSlug(raw: string): string {
  return raw
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "venue";
}

/** True when another venue (not ownerId) already uses this slug. */
export async function slugUsedByAnotherVenue(slug: string, ownerId: number): Promise<boolean> {
  const db = await getDb();
  if (!db) return false;
  const [clash] = await db.select({ ownerId: venueSettings.ownerId }).from(venueSettings)
    .where(and(eq(venueSettings.slug, slug), ne(venueSettings.ownerId, ownerId))).limit(1);
  return !!clash;
}

export function slugTakenError(slug: string): TRPCError {
  return new TRPCError({
    code: "CONFLICT",
    message: `The form address /enquire/${slug} is already used by another venue. Choose a different one.`,
  });
}

/** Postgres unique violation on the slug index (two saves at once). */
export function isSlugUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } } | null;
  const code = e?.code ?? e?.cause?.code;
  const constraint = e?.constraint ?? e?.cause?.constraint ?? "";
  return code === "23505" && /slug/i.test(constraint);
}
