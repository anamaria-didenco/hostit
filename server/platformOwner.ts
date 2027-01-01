/**
 * The platform owner: the account whose openId is ENV.ownerOpenId (the
 * owner-password login, "local-admin" unless OWNER_OPEN_ID is set). That is
 * Bar Franco, which runs VenueFlowHQ. Venues that sign up themselves are
 * separate accounts and never get what is only the platform owner's: the
 * marketing waitlist, Bar Franco's own tools and its report inbox.
 *
 * ctx.user is always the workspace owner (extra logins and team links run
 * under the owner's row), so a check on ctx.user covers the whole workspace.
 */
import { eq } from "drizzle-orm";
import { users, venueSettings } from "../drizzle/schema";
import { ENV } from "./_core/env";
import { getDb } from "./db";

/** True when this user row (a session's workspace owner) is the platform owner. */
export function isPlatformOwner(user: { openId?: string | null } | null | undefined): boolean {
  return !!user?.openId && user.openId === ENV.ownerOpenId;
}

/** The platform owner's users.id, or null when that account has no row yet. */
export async function platformOwnerUserId(): Promise<number | null> {
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select({ id: users.id }).from(users).where(eq(users.openId, ENV.ownerOpenId)).limit(1);
  return row?.id ?? null;
}

/** True when ownerId (a users.id) is the platform owner's account. */
export async function isPlatformOwnerId(ownerId: number | null | undefined): Promise<boolean> {
  if (!ownerId) return false;
  const id = await platformOwnerUserId();
  return id !== null && id === ownerId;
}

/** The platform owner's venue settings row, or null when there is none. */
export async function platformOwnerVenue() {
  const ownerId = await platformOwnerUserId();
  if (ownerId === null) return null;
  const db = await getDb();
  if (!db) return null;
  const [row] = await db.select().from(venueSettings).where(eq(venueSettings.ownerId, ownerId)).limit(1);
  return row ?? null;
}
