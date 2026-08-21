// Chip.tsx — the participant chip, the ONLY pill in the system (`.chip` + `.is-on`/`.is-off`,
// design-system.css L304-316; radius `--r-pill`). Used by the add-expense participant
// toggles: `on` = selected eater/participant, `off` = excluded ("не участвует"). Renders a
// <button role="switch"> so the on/off state is announced; shows an Avatar + label + a check
// glyph when on.

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children"> {
  /** Selected → `.is-on` + `aria-checked`. Unselected (but present) → base. */
  on?: boolean;
  /** Excluded → `.is-off` (dimmed). */
  off?: boolean;
  /** Person display name → drives the leading Avatar initials + label. */
  name?: string;
  /** The person's stable id → the avatar's duet colour (Ф1). */
  personId?: string | number;
  /** Explicit label override (defaults to `name`). */
  children?: ReactNode;
  /** Show the leading avatar (default true). */
  avatar?: boolean;
  className?: string;
}

export function Chip({
  on = false,
  off = false,
  name,
  personId,
  children,
  avatar = true,
  ...rest
}: ChipProps) {
  const classes = ["chip", on ? "is-on" : null, off ? "is-off" : null, rest.className].filter(Boolean).join(" ");
  const { className: _c, type, ...restNoClass } = rest;
  void _c;
  return (
    <button
      type={type ?? "button"}
      className={classes}
      role="switch"
      aria-checked={on}
      {...restNoClass}
    >
      {/* DECORATIVE. Avatar labels itself from `name` by default, and inside a chip that made
          the control's accessible name «Вика Вика» — the colour disc says the same thing the
          label beside it already says. `aria-hidden` is what AddExpensePage's hand-rolled chip
          has always done; the primitive now matches it. */}
      {avatar && name ? (
        <Avatar size="sm" name={name} personId={personId} aria-hidden="true" aria-label={undefined} />
      ) : null}
      <span>{children ?? name}</span>
      {on ? <Icon name="check" size={16} className="check" /> : null}
    </button>
  );
}

export default Chip;
