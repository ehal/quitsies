// Skeleton.tsx — loading placeholder over `.skeleton` (+ `@keyframes shimmer`,
// design-system.css). prefers-reduced-motion is honored by the shared CSS media query (it freezes
// the shimmer) — no JS needed.
//
// THE RULE THESE SHAPES EXIST FOR (Ф3 «Состояния»): a skeleton must have the GEOMETRY of the
// content it replaces. A generic three-bar placeholder standing in for the balances answer card
// means the page jumps when the data lands — the reader's eye has to find the number twice. So
// each read screen gets a variant shaped like itself, and they all render zero digits, so a
// skeleton can never be mistaken for an amount.
//
//   bar          — a single shimmer block (sized via width/height props)
//   balance-row  — a list row group: avatar + two lines + an amount, repeated `rows` times
//   answer-card  — the balances hero (kicker / big number / caption) over the 3-up payer grid
//   history-row  — the ledger row: a 38px glyph tile + two lines + an amount
//   bars         — the reports chart: a label/amount line over a track, repeated
//
// The container carries `aria-busy` + a polite live region so the wait is announced once, not
// re-announced per bar.

import type { CSSProperties } from "react";

export type SkeletonVariant = "bar" | "balance-row" | "answer-card" | "history-row" | "bars";

export interface SkeletonProps {
  /** Shape. `bar` (default) is a single shimmer block; the others mirror a screen's geometry. */
  variant?: SkeletonVariant;
  /** For the repeating variants: how many rows to render (default 3). */
  rows?: number;
  /** For `bar`: explicit width (number → px, or any CSS length). */
  width?: number | string;
  /** For `bar`: explicit height (number → px, or any CSS length). */
  height?: number | string;
  /** For `bar`: border radius override (number → px). */
  radius?: number | string;
  className?: string;
}

function len(v: number | string | undefined): string | undefined {
  if (v == null) return undefined;
  return typeof v === "number" ? `${v}px` : v;
}

/** The shared busy container — one live region per skeleton block, not one per bar. */
function Busy({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div aria-busy="true" aria-live="polite" className={className}>
      {children}
    </div>
  );
}

function Bar({ w, h, r }: { w: number | string; h: number; r?: number | string }) {
  const style: CSSProperties = { width: len(w), height: h };
  if (r != null) style.borderRadius = len(r);
  return <div className="skeleton" style={style} aria-hidden="true" />;
}

export function Skeleton({ variant = "bar", rows = 3, width, height, radius, className }: SkeletonProps) {
  if (variant === "balance-row") {
    return (
      <Busy className={className}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="sk-row">
            <Bar w={36} h={36} r="50%" />
            <div className="sk-lines" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
              <Bar w="60%" h={12} />
              <Bar w="40%" h={10} />
            </div>
            <Bar w={72} h={16} />
          </div>
        ))}
      </Busy>
    );
  }

  // The balances answer card: the hero number's geometry, then the three payer cells. Sized to the
  // real thing (a 44px number, 34px avatars) so nothing shifts when the amounts arrive.
  if (variant === "answer-card") {
    return (
      <Busy className={className}>
        <div className="sk-hero">
          <Bar w={96} h={11} />
          <Bar w={190} h={44} r={12} />
          <Bar w={120} h={13} />
        </div>
        <div className="sk-payer-net">
          {[0, 1, 2].map((i) => (
            <div className="sk-pn" key={i}>
              <Bar w={34} h={34} r="50%" />
              <Bar w={44} h={10} />
              <Bar w={62} h={14} />
            </div>
          ))}
        </div>
      </Busy>
    );
  }

  // The ledger row: the 38px rounded category tile leads, exactly as HistoryRow's does.
  if (variant === "history-row") {
    return (
      <Busy className={className}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="sk-hrow">
            <Bar w={38} h={38} r={8} />
            <div className="sk-lines" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
              <Bar w="52%" h={13} />
              <Bar w="34%" h={11} />
            </div>
            <Bar w={78} h={15} />
          </div>
        ))}
      </Busy>
    );
  }

  // The reports chart: a label/amount line over an 8px track, per bar.
  if (variant === "bars") {
    return (
      <Busy className={className}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="sk-bar">
            <div className="sk-bar-top">
              <Bar w={34} h={34} r={8} />
              <Bar w="42%" h={13} />
              <Bar w={68} h={15} />
            </div>
            <Bar w="100%" h={8} r={8} />
            <Bar w="46%" h={11} />
          </div>
        ))}
      </Busy>
    );
  }

  const style: CSSProperties = {
    width: len(width) ?? "100%",
    height: len(height) ?? 16,
  };
  if (radius != null) style.borderRadius = len(radius);
  return <div className={["skeleton", className].filter(Boolean).join(" ")} style={style} aria-hidden="true" />;
}

export default Skeleton;
