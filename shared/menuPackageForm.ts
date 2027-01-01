/**
 * The menu package form in Settings › Menu & Catalogue, checked the same way
 * in the browser and on the server (menu.createPackage / updatePackage).
 * The price is tidied the way the payment form tidies an amount ("$80",
 * "1,200" and " 65.50 " are fine), with the same helper.
 */
import { tidyPaymentAmount } from "./paymentForm";

export type MenuPackageKind = "food" | "beverages" | "food_and_beverages";

export const MENU_PACKAGE_KINDS: { value: MenuPackageKind; label: string }[] = [
  { value: "food", label: "Food" },
  { value: "beverages", label: "Drinks" },
  { value: "food_and_beverages", label: "Food and drinks" },
];

export const PACKAGE_NAME_MAX = 255;
export const PACKAGE_DESCRIPTION_MAX = 2000;
export const PACKAGE_MENU_MAX = 20000;
export const PACKAGE_PRICE_MAX = 100000;

/** Why a package name can't be saved, or null. */
export function packageNameError(name: string | null | undefined): string | null {
  const v = String(name ?? "").trim();
  if (!v) return "Give the package a name.";
  if (v.length > PACKAGE_NAME_MAX) return `Keep the name under ${PACKAGE_NAME_MAX} characters.`;
  return null;
}

/** The price as typed, tidied: no "$", commas or spaces. */
const tidyPrice = (price: string | number | null | undefined) =>
  typeof price === "number" ? String(price) : tidyPaymentAmount(price);

/** Why a price per person can't be saved, or null. Blank means no price. */
export function packagePriceError(price: string | number | null | undefined): string | null {
  const raw = tidyPrice(price);
  if (!raw) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return "Enter the price in dollars, like 65 or 65.50.";
  const n = Number(raw);
  if (!Number.isFinite(n) || n > PACKAGE_PRICE_MAX) return `Enter a price under $${PACKAGE_PRICE_MAX.toLocaleString("en-NZ")}.`;
  return null;
}

/** The price to save: null when blank. Check packagePriceError first. */
export function packagePrice(price: string | number | null | undefined): number | null {
  const raw = tidyPrice(price);
  return raw ? Number(raw) : null;
}

/** The form's problems by field (name, price, description, menu); empty when it can be saved. */
export function menuPackageErrors(form: { name?: string | null; pricePerHead?: string | number | null; description?: string | null; chefNotes?: string | null }): Record<string, string> {
  const errors: Record<string, string> = {};
  const name = packageNameError(form.name);
  if (name) errors.name = name;
  const price = packagePriceError(form.pricePerHead);
  if (price) errors.price = price;
  if (String(form.description ?? "").length > PACKAGE_DESCRIPTION_MAX) errors.description = `Keep the description under ${PACKAGE_DESCRIPTION_MAX} characters.`;
  if (String(form.chefNotes ?? "").length > PACKAGE_MENU_MAX) errors.menu = `Keep the menu under ${PACKAGE_MENU_MAX.toLocaleString("en-NZ")} characters.`;
  return errors;
}
