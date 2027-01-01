import React, { useState } from "react";
import { Type, Check } from "lucide-react";
import { useAppTheme, FONT_THEMES, FontTheme } from "@/contexts/ThemeContext";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

/**
 * The header's Font button: the dashboard's font, for this browser only.
 * Colours are the venue's one setting (Settings › Venue › Colour scheme):
 * a colour picked here used to be overwritten by it on every load.
 */
export function ThemeSwitcher() {
  const { fontTheme, setFontTheme } = useAppTheme();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Trigger button */}
      <DialogTrigger asChild>
        <button
          title="Change the font"
          aria-label="Change the font"
          className="flex items-center gap-1.5 px-2.5 py-1.5 min-h-[44px] sm:min-h-0 rounded-lg text-xs font-medium border border-border bg-card text-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <Type className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Font</span>
        </button>
      </DialogTrigger>

      <DialogContent className="max-w-sm rounded-2xl p-0 gap-0 overflow-hidden">
        {/* Header */}
        <DialogHeader className="px-5 py-4 border-b border-border">
          <DialogTitle className="text-sm font-semibold text-foreground">Font</DialogTitle>
        </DialogHeader>

        <div className="p-4 flex flex-col gap-2 max-h-80 overflow-y-auto" role="group" aria-label="Fonts">
          {FONT_THEMES.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFontTheme(f.id as FontTheme)}
              aria-pressed={fontTheme === f.id}
              className={`flex items-center justify-between px-4 py-3 rounded-xl border-2 transition-all text-left ${
                fontTheme === f.id
                  ? "border-primary bg-primary/5"
                  : "border-border hover:border-muted-foreground/30 hover:bg-muted/50"
              }`}
            >
              <div className="flex flex-col gap-0.5">
                <span
                  className="text-base font-semibold text-foreground leading-tight"
                  style={{ fontFamily: getFontFamily(f.id, "heading") }}
                >
                  {f.label}
                </span>
                <span
                  className="text-xs text-muted-foreground"
                  style={{ fontFamily: getFontFamily(f.id, "body") }}
                >
                  {f.heading} · {f.body}
                </span>
              </div>
              {fontTheme === f.id && (
                <Check className="w-4 h-4 text-primary flex-shrink-0" />
              )}
            </button>
          ))}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-border bg-muted/30">
          <p className="text-[12px] text-muted-foreground text-center">
            The font is saved in this browser. Colours are set for the whole venue in Settings › Venue › Colour scheme.
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function getFontFamily(id: string, role: "heading" | "body"): string {
  const map: Record<string, { heading: string; body: string }> = {
    modern:    { heading: "'Spectral', serif",                body: "'Hanken Grotesk', sans-serif" },
    editorial: { heading: "'Playfair Display', serif",        body: "'Lato', sans-serif" },
    luxe:      { heading: "'Cormorant Garamond', serif",      body: "'Jost', sans-serif" },
    dm:        { heading: "'DM Serif Display', serif",        body: "'DM Sans', sans-serif" },
    classic:   { heading: "'Libre Baskerville', serif",       body: "'Source Sans 3', sans-serif" },
    literary:  { heading: "'Fraunces', serif",                body: "'Nunito', sans-serif" },
    bold:      { heading: "'Bebas Neue', sans-serif",         body: "'Montserrat', sans-serif" },
  };
  return map[id]?.[role] ?? "'Hanken Grotesk', sans-serif";
}
