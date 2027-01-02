import { useEffect, useRef } from "react";
import {
  readSettingsPlace, settingsAddressUpdate, settingsPlaceKey,
  type SettingsAddressMemo, type SettingsPlace,
} from "@/lib/settingsAddress";

/**
 * Keeps the Settings section in the address (?sub=, ?stab=; lib/settingsAddress)
 * while Settings shows. Opening Settings replaces the entry the tab change
 * made; choosing another section adds one, so Back returns to the section
 * before. Back / Forward put the section from the address back.
 *
 * `place` is the section showing and `asked` the one that was asked for.
 * They differ when this login may not open the section asked for and sees
 * Venue instead: that swap rewrites the address rather than adding an entry,
 * so Back never leads to the refused section again (settingsHistoryStep).
 *
 * Call it after useDashboardHistory, which writes ?tab= first.
 */
export function useSettingsAddress(opts: {
  active: boolean;
  place: SettingsPlace;
  asked: SettingsPlace;
  /** Show the section the address names; returns the place it shows (an
   *  unknown, missing or refused one falls back), so no entry is added for it. */
  onRestore: (sub: string | null, stab: string | null) => SettingsPlace;
}) {
  const o = useRef(opts);
  o.current = opts;
  const { active, place } = opts;
  const shown = settingsPlaceKey(place);
  const asked = settingsPlaceKey(opts.asked);
  const last = useRef<SettingsAddressMemo>({ active: false, shown: "", asked: "" });

  useEffect(() => {
    const now: SettingsAddressMemo = { active, shown, asked };
    const was = last.current;
    last.current = now;
    const change = settingsAddressUpdate(was, now, place, window.location);
    if (change?.action === "push") window.history.pushState(null, "", change.url);
    else if (change) window.history.replaceState(window.history.state, "", change.url);
  }, [active, shown, asked]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onPop = () => {
      if (window.location.pathname !== "/dashboard") return;
      if (new URLSearchParams(window.location.search).get("tab") !== "settings") return;
      const { sub, stab } = readSettingsPlace(window.location.search);
      const showing = settingsPlaceKey(o.current.onRestore(sub, stab));
      // Going Back or Forward to a section adds no entry of its own: the draw
      // that follows shows this same place, which only rewrites the address.
      last.current = { active: true, shown: showing, asked: showing };
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
}
