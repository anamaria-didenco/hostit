import { trpc } from "@/lib/trpc";

type Utils = ReturnType<typeof trpc.useUtils>;

/**
 * Refresh everything that reads the menu catalogue after a dish, drink or
 * category is added, changed or deleted in Settings › Menu & Catalogue.
 *
 * The catalogue list refreshes its own items, but the Menu packages editor on
 * the same page reads the catalogue by kind (food, drinks) and each package's
 * ticked items, including whether each one is still in the catalogue. Without
 * this, a ticked dish deleted a moment ago still showed in the editor as an
 * ordinary dish instead of under "No longer in your catalogue".
 */
export function invalidateCatalogue(utils: Utils) {
  // Every listItems query: the catalogue list, the packages editor, pickers.
  utils.menuCatalog.listItems.invalidate();
  utils.menuCatalog.listCategories.invalidate();
  // The package being edited: its items and which are still in the catalogue.
  utils.menu.getPackage.invalidate();
}
