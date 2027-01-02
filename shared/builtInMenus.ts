/**
 * Bar Franco's own lists in the proposal builder: its built-in drinks list
 * (shared/drinksMenu.ts) and the Shared Franco dishes
 * (shared/proposalSharedMenu.ts). They are offered only in Bar Franco's
 * workspace (the platform owner, server/platformOwner.ts). Other venues build
 * from their own Menu & Catalogue.
 *
 * Nothing is moved or rewritten: a proposal keeps the keys it saved, and the
 * proposal page, PDF and BEO still read them, so an old proposal shows
 * exactly what was sold. Another venue can untick one that is already on a
 * proposal, but can't add a new one.
 */

/** The keys a save may store: all of them for Bar Franco; for anyone else,
 *  only keys that were already saved on this proposal. */
export function allowedBuiltInKeys(
  requested: readonly string[] | null | undefined,
  alreadySaved: readonly string[] | null | undefined,
  offersBuiltInMenus: boolean,
): string[] {
  const want = [...(requested ?? [])];
  if (offersBuiltInMenus) return want;
  const had = new Set(alreadySaved ?? []);
  return want.filter(k => had.has(k));
}
