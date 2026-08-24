// ThemeChoice.tsx — Система / Светлая / Тёмная (Ф1 §2).
//
// A three-way control, not a two-way switch. «Система» is the default and a real option: most
// people never touch it and want the app to follow the phone, and the ones who do touch it
// usually want ONE app to disagree with the phone rather than to stop following it forever.
//
// It lives in the PROFILE (features/profile/ProfilePage), which is where Ф4 moved it from trip
// settings: the choice is a property of the device and the person, not of the trip. Nothing about
// the control is trip-aware, and the move was a change of parent and nothing else — which is why
// this file did not change when it happened, and why nothing here should be read as pending.
//
// The whole effect is one attribute on <html> plus one localStorage key (lib/theme.ts). No
// context, no re-render of the tree, no palette in JS: the resolving is done by CSS, so the
// repaint is the browser's, not React's.

import { Segmented } from "./Segmented";
import type { SegmentedOption } from "./Segmented";
import { useThemePref } from "../lib/theme";
import type { ThemePref } from "../lib/theme";

const OPTIONS: SegmentedOption<ThemePref>[] = [
  { value: "system", label: "Система" },
  { value: "light", label: "Светлая" },
  { value: "dark", label: "Тёмная" },
];

export interface ThemeChoiceProps {
  /** Id of the visible caption that names this control (preferred over a duplicate aria-label). */
  labelledBy?: string;
  className?: string;
}

export function ThemeChoice({ labelledBy, className }: ThemeChoiceProps) {
  const [pref, choose] = useThemePref();
  return (
    <Segmented
      className={className}
      options={OPTIONS}
      value={pref}
      onChange={choose}
      aria-label={labelledBy ? undefined : "Тема оформления"}
      aria-labelledby={labelledBy}
    />
  );
}

export default ThemeChoice;
