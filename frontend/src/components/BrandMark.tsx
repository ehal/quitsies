// BrandMark.tsx — the Quitsies sign, «Донат» (Ф1 §1; Профиль и аватарки, вариация З2-c;
// usage rules in Компоненты, паттерн 18).
//
// The shape is a Q read as a pie: a ring whose counter is the letter's hole, one wedge lifted
// clear of it — that wedge is «твоя доля» — and the knife that cut it doubling as the Q's tail.
// It replaces the scales, which said «суд» about an app whose whole argument is that nobody has
// to argue.
//
// Three geometry notes, because they are the difference between a mark and a smudge:
//   · FILLED paths, never strokes. A stroked ring closes its counter at favicon sizes; a filled
//     one keeps the hole to the last pixel. The 16px floor in the phase brief is the size at
//     which this was checked.
//   · The gaps — between the lifted wedge and the ring, and between the knife and the ring — are
//     part of the drawing, not slack. Scaling the viewBox scales them; nudging the paths does not.
//   · The knife carries a 1.5 stroke of its OWN fill colour so its point does not thin to nothing.
//     design-system.css re-asserts that width, because the global `svg { stroke-width: 1.75 }`
//     rule would otherwise beat the attribute.
//
// Two tones ship, because two surfaces exist:
//   · "tile"  — on the coral tile: ring + knife white, wedge peach at .85 (the app-icon lockup)
//   · "mono"  — one tone from `currentColor`, wedge at .5 (inline in text, dark or light)
// Паттерн 18's third presentation (coloured on a light background) has no surface in the app
// today; it is left unbuilt rather than shipped as dead, untested code.

import type { SVGProps } from "react";

export type BrandTone = "tile" | "mono";

export interface BrandMarkProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "children"> {
  /** Colour treatment. Default "tile" (the presentation inside `.brand-tile`). */
  tone?: BrandTone;
  /** Square pixel size. Omit inside `.brand-tile`, which sizes the mark itself. */
  size?: number;
  /**
   * Accessible label. Omitted → the mark is decorative (`aria-hidden`), which is right whenever
   * the wordmark «Quitsies» sits next to it and would otherwise be announced twice.
   */
  "aria-label"?: string;
}

// The three paths of вариация c, verbatim from the design package.
const RING =
  "M36.9 16.25A15.5 15.5 0 1 1 28.8 9.4L25.7 17.9A6.5 6.5 0 1 0 29.1 20.75Z";
const WEDGE = "M32 5.6A15.5 15.5 0 0 1 40.1 12.45L32.3 16.95A6.5 6.5 0 0 0 28.9 14.1Z";
const KNIFE = "M32.2 37.3L36.8 32.7L44.5 44.5Z";

export function BrandMark({
  tone = "tile",
  size,
  "aria-label": ariaLabel,
  className,
  ...rest
}: BrandMarkProps) {
  const onTile = tone === "tile";
  const ink = onTile ? "var(--brand-on)" : "currentColor";
  const wedgeFill = onTile ? "var(--brand-segment)" : "currentColor";
  const wedgeOpacity = onTile ? 0.85 : 0.5;

  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      fill="none"
      className={["brand-mark", className].filter(Boolean).join(" ")}
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      {...rest}
    >
      <path d={RING} fill={ink} />
      <path d={WEDGE} fill={wedgeFill} fillOpacity={wedgeOpacity} />
      <path d={KNIFE} fill={ink} stroke={ink} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

export interface BrandLockupProps {
  /** `.brand-tile` size modifier. Omit for the 44px default. */
  size?: "sm" | "lg";
  /** Render the «Quitsies» wordmark next to the tile (default true). */
  wordmark?: boolean;
  className?: string;
}

/**
 * Tile + wordmark, the lockup every entry surface shows (login, invite, the desktop rail).
 * The tile is `aria-hidden` and the word carries the name, so a screen reader hears «Quitsies»
 * once rather than twice.
 */
export function BrandLockup({ size, wordmark = true, className }: BrandLockupProps) {
  return (
    <span className={["brand-lockup", className].filter(Boolean).join(" ")}>
      <span className={["brand-tile", size ?? null].filter(Boolean).join(" ")}>
        <BrandMark />
      </span>
      {wordmark ? <span className="brand-wordmark">Quitsies</span> : null}
    </span>
  );
}

export default BrandMark;
