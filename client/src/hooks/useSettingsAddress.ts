import { useEffect, useRef } from "react";
import { readSettingsPlace, settingsSearch, type SettingsPlace } from "@/lib/settingsAddress";

/**
 * Keeps the Settings section in the address (?sub=, ?stab=; lib/settingsAddress)
 * while Settings shows. Opening Settings replaces the entry the tab change
 * made; choosing another section adds one, so Back returns to the section
 * before. Back / Forward put the section from the address back.
 *
 * Call it after useDashboardHistory, which writes ?tab= first.
 */
export function useSettingsAddress(opts: {
  active: boolean;
  place: SettingsPlace;
  /** Show the section the address names; returns the place it shows (an
   *  unknown or missing one falls back), so no entry is added for it. */
  onRestore: (sub: string | null, stab: string | null) => SettingsPlace;
}) {
  const o = useRef(opts);
  o.current = opts;
  const { active, place } = opts;
  const last = useRef<{ active: boolean; key: string }>({ active: false, key: "" });

  useEffect(() => {
    const key = `${place.sub}|${place.stab ?? ""}`;
    const was = last.current;
    last.current = { active, key };
    if (!active || window.location.pathname !== "/dashboard") return;
    const next = `${window.location.pathname}${settingsSearch(window.location.search, place)}`;
    if (next === `${window.location.pathname}${window.location.search}`) return;
    // Just arrived in Settings (or the page just loaded): the tab change has its
    // own entry already. A new section of Settings gets one of its own.
    if (was.active && was.key !== key) window.history.pushState(null, "", next);
    else window.history.replaceState(window.history.state, "", next);
  }, [active, place.sub, place.stab]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onPop = () => {
      if (window.location.pathname !== "/dashboard") return;
      if (new URLSearchParams(window.location.search).get("tab") !== "settings") return;
      const { sub, stab } = readSettingsPlace(window.location.search);
      const shown = o.current.onRestore(sub, stab);
      // Going Back or Forward to a section adds no entry of its own.
      last.current = { active: true, key: `${shown.sub}|${shown.stab ?? ""}` };
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}
