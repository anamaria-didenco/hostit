import React, { createContext, useContext, useEffect, useState } from "react";
import { COLOUR_THEMES, normaliseThemeKey, type ColourTheme } from "@shared/themes";

// ─── Colour Themes ────────────────────────────────────────────────────────────
// One colour setting: the venue's (Settings › Venue › Colour scheme, in
// shared/themes.ts). The Dashboard puts it here once the venue's settings
// load; this browser keeps a copy so other pages open in the same colours.
export { COLOUR_THEMES, normaliseThemeKey, type ColourTheme };

// ─── Font Themes ─────────────────────────────────────────────────────────────
export type FontTheme =
  | "modern"      // Spectral + Hanken Grotesk (the default)
  | "editorial"   // Playfair Display + Lato
  | "luxe"        // Cormorant Garamond + Jost
  | "dm"          // DM Serif Display + DM Sans
  | "classic"     // Libre Baskerville + Source Sans 3
  | "literary"    // Fraunces + Nunito
  | "bold"        // Bebas Neue + Montserrat

export const FONT_THEMES: { id: FontTheme; label: string; heading: string; body: string }[] = [
  { id: "modern",    label: "Modern",    heading: "Spectral",            body: "Hanken Grotesk" },
  { id: "editorial", label: "Editorial", heading: "Playfair Display",    body: "Lato" },
  { id: "luxe",      label: "Luxe",      heading: "Cormorant Garamond",  body: "Jost" },
  { id: "dm",        label: "DM",        heading: "DM Serif Display",    body: "DM Sans" },
  { id: "classic",   label: "Classic",   heading: "Libre Baskerville",   body: "Source Sans 3" },
  { id: "literary",  label: "Literary",  heading: "Fraunces",            body: "Nunito" },
  { id: "bold",      label: "Bold",      heading: "Bebas Neue",          body: "Montserrat" },
];

// ─── Font CSS variable maps ───────────────────────────────────────────────────
const FONT_HEADING_MAP: Record<FontTheme, string> = {
  modern:    "'Spectral', Georgia, serif",
  editorial: "'Playfair Display', Georgia, serif",
  luxe:      "'Cormorant Garamond', Georgia, serif",
  dm:        "'DM Serif Display', Georgia, serif",
  classic:   "'Libre Baskerville', Georgia, serif",
  literary:  "'Fraunces', Georgia, serif",
  bold:      "'Bebas Neue', 'Impact', sans-serif",
};

const FONT_BODY_MAP: Record<FontTheme, string> = {
  modern:    "'Hanken Grotesk', system-ui, sans-serif",
  editorial: "'Lato', -apple-system, system-ui, sans-serif",
  luxe:      "'Jost', -apple-system, system-ui, sans-serif",
  dm:        "'DM Sans', -apple-system, system-ui, sans-serif",
  classic:   "'Source Sans 3', -apple-system, system-ui, sans-serif",
  literary:  "'Nunito', -apple-system, system-ui, sans-serif",
  bold:      "'Montserrat', -apple-system, system-ui, sans-serif",
};

// ─── Context ─────────────────────────────────────────────────────────────────
interface AppThemeContextType {
  colourTheme: ColourTheme;
  fontTheme: FontTheme;
  setColourTheme: (t: ColourTheme) => void;
  setFontTheme: (t: FontTheme) => void;
}

const AppThemeContext = createContext<AppThemeContextType | undefined>(undefined);

// Safe localStorage helpers — Safari private mode and some embedded webviews
// throw on access, which would otherwise crash the entire app at boot.
function safeGet(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSet(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* ignore quota / private mode */ }
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [colourTheme, setColourThemeState] = useState<ColourTheme>(() => {
    // An old saved value with no theme behind it (such as "blush") reads as the default.
    return normaliseThemeKey(safeGet("venueflow-colour-theme"));
  });
  const [fontTheme, setFontThemeState] = useState<FontTheme>(() => {
    return (safeGet("venueflow-font-theme") as FontTheme) || "modern";
  });

  // Apply colour theme as data-theme attribute on <html>
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", colourTheme);
    safeSet("venueflow-colour-theme", colourTheme);
  }, [colourTheme]);

  // Apply font theme as CSS variables on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--font-heading", FONT_HEADING_MAP[fontTheme]);
    root.style.setProperty("--font-body", FONT_BODY_MAP[fontTheme]);
    safeSet("venueflow-font-theme", fontTheme);
  }, [fontTheme]);

  const setColourTheme = (t: ColourTheme) => setColourThemeState(normaliseThemeKey(t));
  const setFontTheme = (t: FontTheme) => setFontThemeState(t);

  return (
    <AppThemeContext.Provider value={{ colourTheme, fontTheme, setColourTheme, setFontTheme }}>
      {children}
    </AppThemeContext.Provider>
  );
}

export function useAppTheme() {
  const ctx = useContext(AppThemeContext);
  if (!ctx) throw new Error("useAppTheme must be used within ThemeProvider");
  return ctx;
}

// Keep legacy useTheme export for backward compatibility (sonner etc.)
export function useTheme() {
  return { theme: "light" as const, toggleTheme: undefined, switchable: false };
}
