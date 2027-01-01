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

/**
 * The section to show for the one asked for (by a click, a link or Back):
 * itself if this login may open it, otherwise Venue. Worked out while
 * drawing, not by moving the login afterwards, so a section that isn't
 * allowed never reads as a new choice and adds no history entry (which left
 * Back stuck on Settings).
 */
export function shownSettingsSection<T extends string>(
  asked: T,
  known: readonly T[],
  who: { canManageAccount: boolean; role: string | null | undefined },
  fallback: T,
): T {
  return settingsSectionAllowed(asked, known, who) ? asked : fallback;
}

/**
 * Where a "change your logo" link should go. Brand Pack is for the account
 * owner only; a manager's login can set the logo in Contact Form's Branding
 * (the same logo), so they go there instead of landing on Venue.
 */
export function logoSettingsLink(canManageAccount: boolean): { href: string; label: string } {
  return canManageAccount
    ? { href: "/dashboard?tab=settings&sub=brand-pack", label: "Settings › Brand Pack" }
    : { href: "/dashboard?tab=settings&sub=lead-form", label: "Settings › Contact Form" };
}
