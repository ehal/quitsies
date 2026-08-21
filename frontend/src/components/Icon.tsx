// Icon.tsx — the inline line-SVG icon set, hand-ported from the design mockups
// (design/balances.html + design/add-expense.html). ZERO icon dependency (UI-SPEC
// "Icon library: none as a dependency"); every glyph is a single `1.75`-stroke,
// `fill="none" stroke="currentColor"` Lucide/Feather-style line path — no pictographic
// unicode glyphs are used anywhere (UI-SPEC forbids them in the icon set).
//
// The shared `svg { stroke-width: 1.75 }` rule lives in design-system.css; each <svg>
// below also carries strokeWidth={1.75} explicitly so the icon is correct even when
// rendered outside that cascade (e.g. inside an inline-styled host).

import type { SVGProps } from "react";

/** The set of glyph names the screens need (nav, edge arrow, seals, chrome). */
export type IconName =
  | "balances" // ledger / scales — Балансы nav
  | "history" // clock — История nav
  | "reports" // bar chart — Отчёты nav
  | "trips" // grid — Поездки nav
  | "add" // plus — Добавить / FAB / add-line
  | "arrow" // right-arrow — directed debt edge
  | "check" // checkmark — reconcile seal / net-foot
  | "check-circle" // checkmark in a circle — confirmed / trust anchor
  | "chevron-left" // back chevron — form-back header
  | "chevron-right" // forward chevron — a row that opens another screen
  | "chevron-updown" // trip switcher caret
  | "close" // × — close / remove / cancel
  | "cog" // settings — trip settings
  | "info" // info circle — info banner
  | "alert" // alert circle — error banner
  | "camera" // camera — the "change photo" badge on the profile avatar (Ф4)
  | "luggage"; // suitcase glyph — trip avatar placeholder

interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  /** Glyph to render. */
  name: IconName;
  /** Square pixel size; sets width + height. Defaults to 20. */
  size?: number;
  /** Accessible label. When omitted the icon is decorative (`aria-hidden`). */
  "aria-label"?: string;
}

// Each entry is the inner markup of the <svg> (paths/circles/rects), ported verbatim
// from the mockups so the rendered glyph is byte-identical to the design.
const PATHS: Record<IconName, React.ReactNode> = {
  // design/balances.html L108/117/334 — the brand/ledger glyph (scales)
  balances: <path d="M12 3v18M3 7h18M6 7l-3 6h6zM18 7l-3 6h6z" />,
  // design/balances.html L118/338 — clock
  history: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  // design/balances.html L119/345 — bar chart
  reports: <path d="M3 3v18h18M8 14v4M13 9v9M18 5v13" />,
  // design/balances.html L120/349 — 4-cell grid
  trips: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </>
  ),
  // design/balances.html L121/342 — plus
  add: <path d="M12 5v14M5 12h14" />,
  // design/balances.html L217 — right arrow (debtor -> creditor)
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  // design/balances.html L199 — checkmark (net-foot reconcile)
  check: <path d="M20 6L9 17l-5-5" />,
  // design/add-expense.html — checkmark inside a circle (confirmed)
  "check-circle": (
    <>
      <path d="M9 12l2 2 4-4" />
      <circle cx="12" cy="12" r="9" />
    </>
  ),
  // design/balances.html L131/322 — back chevron
  "chevron-left": <path d="M15 18l-6-6 6-6" />,
  // The mirror of chevron-left. Ф4 needed one for the «Профиль ›» row in trip settings, and
  // pointing the back arrow forwards would have been a glyph that means the opposite thing.
  "chevron-right": <path d="M9 18l6-6-6-6" />,
  // design/balances.html L114 — up/down caret (trip switch)
  "chevron-updown": <path d="M8 9l4-4 4 4M8 15l4 4 4-4" />,
  // design/add-expense.html — × (close / remove / cancel)
  close: <path d="M18 6L6 18M6 6l12 12" />,
  // design/balances.html L138 — settings cog
  cog: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </>
  ),
  // design/balances.html L314 (info variant of the alert) — info circle
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-5M12 8h.01" />
    </>
  ),
  // design/balances.html L314 — alert circle (error banner)
  alert: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5M12 16h.01" />
    </>
  ),
  // Профиль и аватарки, артборд P1/P2 — the badge on the 96px avatar. Stroked like every
  // other glyph here (the file's `svg { stroke-width: 1.75 }` rule sizes it), so it holds at
  // the 16px it is actually drawn at.
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v12H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  // design/balances.html L112 — suitcase / trip placeholder
  luggage: <path d="M3 20h18M7 20c0-5 2-9 5-13M12 7c2 1 4 3 5 6M12 7c-2 1-4 1-6 0M12 7c2-1 3-3 3-5" />,
};

/**
 * Render an inline line-SVG glyph from {@link PATHS}. Decorative by default
 * (`aria-hidden`); pass `aria-label` to make it an `img`-role labelled icon.
 */
export function Icon({ name, size = 20, "aria-label": ariaLabel, ...rest }: IconProps) {
  const labelled = typeof ariaLabel === "string" && ariaLabel.length > 0;
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={labelled ? "img" : undefined}
      aria-label={labelled ? ariaLabel : undefined}
      aria-hidden={labelled ? undefined : true}
      focusable={false}
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}

export default Icon;
