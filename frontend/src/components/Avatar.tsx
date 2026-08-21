// Avatar.tsx — thin wrapper over `.avatar` (+ `.sm`/`.lg`/`.payer`) from design-system.css.
// Renders initials. The `.payer` variant adds the accent ring that marks a payer node (UI-SPEC:
// accent is reserved for, among others, the payer-avatar ring).
//
// Ф1 — FALLBACK DUETS. Given a person `id`, the avatar gets one of 8 gradient+initials pairs
// (`.duet .duet-N`), chosen by hash(id) % 8 in lib/avatarDuet.ts. Deterministic on purpose: the
// same person is the same colour on every phone in the group, which is what makes a colour worth
// scanning for at all. Without an `id` the neutral avatar renders exactly as before — the trip
// glyph in the rail, a draft participant who has no server id yet, an initial standing in for an
// account. Those are placeholders, and a stable colour would be a lie about identity.
//
// Not passed here: the person's photo. That arrives in Ф4 with the profile; when it does, it
// becomes another branch of this same component and the duet stays as the fallback beneath it.

import type { HTMLAttributes, ReactNode } from "react";
import { duetClass } from "../lib/avatarDuet";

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
  /**
   * The person's stable id — the ONLY input to the duet colour. Omit for a placeholder avatar
   * that does not stand for a real person. Named `personId`, not `id`, so it cannot be confused
   * with (or collide with) the DOM id attribute this component also forwards.
   */
  personId?: string | number;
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

export function Avatar({
  size,
  payer = false,
  name,
  personId,
  children,
  "aria-label": ariaLabel,
  ...rest
}: AvatarProps) {
  const classes = [
    "avatar",
    size ?? null,
    payer ? "payer" : null,
    // `duet` is the marker (drops the neutral hairline), `duet-N` carries the colours.
    personId != null ? "duet" : null,
    personId != null ? duetClass(personId) : null,
    rest.className,
  ]
    .filter(Boolean)
    .join(" ");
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
