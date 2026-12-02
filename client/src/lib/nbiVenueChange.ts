/**
 * Settings → Now Book It: what the owner is asked before the connection
 * moves to another venue or system. The areas found for the old one are
 * forgotten; saved area choices stay, marked to check; unsaved changes on
 * the Areas card are cleared when it reloads for the new venue.
 */
export function venueChangeQuestion(o: {
  from: { venueId: string; env: string };
  to: { venueId: string; env: string };
  /** The Areas card has changes that aren't saved yet. */
  unsavedAreaChanges: boolean;
}): string {
  const system = (e: string) => (e === "uat" ? "Now Book It's test system" : "the live Now Book It");
  const from = `venue ${o.from.venueId}${o.from.env === "uat" ? " on Now Book It's test system" : ""}`;
  const question = o.to.venueId !== o.from.venueId
    ? `Change from venue ${o.from.venueId} to venue ${o.to.venueId}${o.to.env !== o.from.env ? ` on ${system(o.to.env)}` : ""}?`
    : `Switch venue ${o.to.venueId} from ${system(o.from.env)} to ${system(o.to.env)}?`;
  return `${question}\n\n`
    + `VenueFlow will forget the booking statuses, tag and areas it found for ${from}, and turn the Now Book It connection off. `
    + "Your saved area choices are kept, but each one is marked for you to check before anything is sent."
    + (o.unsavedAreaChanges ? " Your unsaved area changes will be cleared." : "");
}
