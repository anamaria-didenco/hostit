/**
 * The venue's colour scheme: one setting (venue_settings.themeKey), chosen in
 * Settings › Venue › Colour scheme, used by the dashboard and the pages
 * clients see. Each key has a [data-theme="…"] block in client/src/index.css.
 *
 * A key with no theme behind it (an old "blush" tile, or anything else) reads
 * as the default, so nobody who picked it is left with a broken palette.
 */
export const COLOUR_THEMES = [
  { id: "sage",          label: "VenueFlow",     swatches: ["#2f5488", "#fffdf9", "#b07c25", "#211d18"] },
  { id: "forest",        label: "Forest",        swatches: ["#2d5a27", "#FBF7E8", "#c9a84c", "#1a3d15"] },
  { id: "dusty-merlot",  label: "Dusty Merlot",  swatches: ["#62202F", "#FBF7E8", "#BFAD0E", "#C9DAA8"] },
  { id: "brique",        label: "Brique",        swatches: ["#741D28", "#FFF0F3", "#B9AC39", "#FF88BE"] },
  { id: "charcoal",      label: "Charcoal",      swatches: ["#1a1a2e", "#f0ede8", "#d4a843", "#2e2e42"] },
  { id: "olivie",        label: "Olivie",        swatches: ["#1a5c5c", "#edf5f5", "#e8734a", "#0d2e2e"] },
  { id: "seafoam",       label: "Seafoam",       swatches: ["#C9DAA8", "#FBF7E8", "#F5D0C6", "#62202F"] },
  { id: "retro-warm",    label: "Retro Warm",    swatches: ["#f94e19", "#d1c260", "#f5c8c0", "#3d3d1a"] },
  { id: "claret",        label: "Claret",        swatches: ["#6b2338", "#b7d8fe", "#f0e8d8", "#2d0d18"] },
  { id: "midnight-rose", label: "Midnight Rose", swatches: ["#1a1a3e", "#e8b4c0", "#f5f0ea", "#c9a84c"] },
  { id: "matcha",        label: "Matcha",        swatches: ["#5a7a4a", "#f5f0e8", "#c87941", "#2d3d20"] },
  { id: "champagne",     label: "Champagne",     swatches: ["#f0d8a8", "#3d1a3d", "#e8c8a0", "#1a0d1a"] },
] as const;

export type ColourTheme = (typeof COLOUR_THEMES)[number]["id"];
export const DEFAULT_THEME: ColourTheme = "sage";
export const COLOUR_THEME_KEYS: readonly ColourTheme[] = COLOUR_THEMES.map(t => t.id);

/** The theme a saved key means: itself when it exists, else the default. */
export function normaliseThemeKey(raw: string | null | undefined): ColourTheme {
  const key = String(raw ?? "").trim();
  return (COLOUR_THEME_KEYS as readonly string[]).includes(key) ? key as ColourTheme : DEFAULT_THEME;
}
