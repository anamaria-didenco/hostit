/**
 * Which Settings section a login may open. Anything else (an unknown
 * ?sub= value, an owner-only section for a manager, the platform owner's
 * Waitlist for anyone else) shows Venue instead, so no URL lands on a blank
 * panel. The server refuses the underlying calls regardless.
 */
export const OWNER_ONLY_SETTINGS = ["brand-pack", "team", "integrations"] as const;
/**
 * Only for the login auth.me's canSeeWaitlist is true for (the platform
 * owner's own account). Not the user's role: every venue that signs up is an
 * "admin" of its own account (server/signup.ts).
 */
export const WAITLIST_ONLY_SETTINGS = ["waitlist"] as const;

/** Who is looking: canSeeWaitlist is null/undefined while auth.me loads. */
export type SettingsWho = { canManageAccount: boolean; canSeeWaitlist: boolean | null | undefined };

export function settingsSectionAllowed(sub: string, known: readonly string[], who: SettingsWho): boolean {
  if (!known.includes(sub)) return false;
  if ((OWNER_ONLY_SETTINGS as readonly string[]).includes(sub) && !who.canManageAccount) return false;
  // Not known yet (still loading): don't move the platform owner off Waitlist
  // too early. Once known, the swap to Venue is a correction, adding no
  // history entry (settingsHistoryStep).
  if ((WAITLIST_ONLY_SETTINGS as readonly string[]).includes(sub) && who.canSeeWaitlist === false) return false;
  return true;
}

/**
 * The section to show for the one asked for (by a click, a link or Back):
 * itself if this login may open it, otherwise Venue. Worked out while
 * drawing, not by moving the login afterwards, so a section that isn't
 * allowed never reads as a new choice and adds no history entry (which left
 * Back stuck on Settings).
 */
export function shownSettingsSection<T extends string>(asked: T, known: readonly T[], who: SettingsWho, fallback: T): T {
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
