// Avatar.tsx — thin wrapper over `.avatar` (+ `.sm`/`.lg`/`.payer`) from design-system.css
// L318-328. Renders initials. The `.payer` variant adds the accent ring that marks a payer
// node (UI-SPEC: accent is reserved for, among others, the payer-avatar ring).

import type { HTMLAttributes, ReactNode } from "react";

export type AvatarSize = "sm" | "lg";

export interface AvatarProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children"> {
  /** `.avatar.sm` (30px) / `.avatar.lg` (48px); omit for the 38px default. */
  size?: AvatarSize;
  /** `.avatar.payer` — accent ring marking a payer node. */
  payer?: boolean;
  /**
   * The initials to show. Either pass explicit `children`, or pass `name` and the first
   * 1-2 letters are derived. `name` is also used to build a default `aria-label`.
   */
  name?: string;
  /** Explicit initials override (e.g. "Ти"). */
  children?: ReactNode;
  className?: string;
}

/** Derive up to two leading letters from a display name (first word, first two chars). */
function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const first = trimmed.split(/\s+/)[0];
  return first.slice(0, 2);
}

export function Avatar({ size, payer = false, name, children, "aria-label": ariaLabel, ...rest }: AvatarProps) {
  const classes = ["avatar", size ?? null, payer ? "payer" : null, rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  const content = children ?? (name ? initialsOf(name) : null);
  const label = ariaLabel ?? name;
  return (
    <span className={classes} aria-label={label} {...restNoClass}>
      {content}
    </span>
  );
}

export default Avatar;
