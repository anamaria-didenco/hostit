/**
 * The event page's row of tabs (EventDetail). Only Contracts and Client
 * portal are left: the Comms log, Budget plan, Equipment and Seating tabs
 * were removed. What was saved in them stays in the database, just not shown.
 */
export const EVENT_MODULE_TABS = [
  { id: "contracts", label: "Contracts" },
  { id: "portal", label: "Client portal" },
] as const;

export type EventModuleTabId = (typeof EVENT_MODULE_TABS)[number]["id"];

/** A staff login can't read contracts or portal links (server/_core/trpc.ts),
 *  so it gets no tabs at all. */
const STAFF_HIDDEN = new Set<string>(["contracts", "portal"]);

export function eventModuleTabs(isStaff: boolean) {
  return isStaff ? EVENT_MODULE_TABS.filter(t => !STAFF_HIDDEN.has(t.id)) : [...EVENT_MODULE_TABS];
}

/** The tab to show for a ?tab= value. An old link to a removed tab (comms,
 *  budget, equipment, seating) or any unknown value opens the first tab. */
export function pickEventModuleTab(requested: string | null | undefined, isStaff: boolean): EventModuleTabId | null {
  const tabs = eventModuleTabs(isStaff);
  const hit = tabs.find(t => t.id === requested);
  return (hit ?? tabs[0])?.id ?? null;
}

/** ?tab=spend (the drawer's SPEND button) and old ?tab=budget links (the
 *  removed Budget plan tab) scroll to the "Budget & spend" card instead. */
export function opensSpendSection(requested: string | null | undefined): boolean {
  return requested === "spend" || requested === "budget";
}
