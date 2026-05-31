// Skeleton.tsx — loading placeholder over `.skeleton` (+ `@keyframes shimmer`,
// design-system.css L384-390). prefers-reduced-motion is honored by the shared CSS media
// query (it freezes the shimmer) — no JS needed. Two shapes:
//   - default: a single shimmer bar (sized via width/height props)
//   - variant="balance-row": the states.md balance-row skeleton (avatar + two lines + amount),
//     repeated `rows` times, with aria-busy on the container and NO numbers.

import type { CSSProperties } from "react";

export type SkeletonVariant = "bar" | "balance-row";

export interface SkeletonProps {
  /** Shape. `bar` (default) is a single shimmer block; `balance-row` is the list-row group. */
  variant?: SkeletonVariant;
  /** For `balance-row`: how many rows to render (default 3). */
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

export function Skeleton({ variant = "bar", rows = 3, width, height, radius, className }: SkeletonProps) {
  if (variant === "balance-row") {
    return (
      <div aria-busy="true" aria-live="polite" className={className}>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="sk-row">
            <div className="skeleton sk-av" style={{ width: 36, height: 36, borderRadius: "50%" }} />
            <div className="sk-lines" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
              <div className="skeleton" style={{ width: "60%", height: 12 }} />
              <div className="skeleton" style={{ width: "40%", height: 10 }} />
            </div>
            <div className="skeleton sk-amt" style={{ width: 72, height: 16 }} />
          </div>
        ))}
      </div>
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
