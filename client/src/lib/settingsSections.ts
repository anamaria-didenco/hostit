/**
 * Which Settings section a login may open. Anything else (an unknown
 * ?sub= value, an owner-only section for a manager, the platform owner's
 * Waitlist for anyone else) shows Venue instead, so no URL lands on a blank
 * panel. The server refuses the underlying calls regardless.
 */
export const OWNER_ONLY_SETTINGS = ["brand-pack", "team", "integrations"] as const;
export const ADMIN_ONLY_SETTINGS = ["waitlist"] as const;

export function settingsSectionAllowed(
  sub: string,
  known: readonly string[],
  who: { canManageAccount: boolean; role: string | null | undefined },
): boolean {
  if (!known.includes(sub)) return false;
  if ((OWNER_ONLY_SETTINGS as readonly string[]).includes(sub) && !who.canManageAccount) return false;
  // Role unknown (still loading): don't move an admin off Waitlist too early.
  if ((ADMIN_ONLY_SETTINGS as readonly string[]).includes(sub) && who.role != null && who.role !== "admin") return false;
  return true;
}
