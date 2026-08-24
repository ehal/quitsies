// Status.tsx — the status pill (`.status` + `.credit`/`.debit`/`.settled` + `.ico`,
// design-system.css L344-348). Sign + label, NEVER color-only (UI-SPEC: colorblind-safe).
// credit = "вам должны" (+ teal), debit = "вы должны" (− amber), settled = calm grey.
//
// WHY `aria-label` BECOMES TEXT HERE. A caller that passes `aria-label` is naming the pill —
// «в плюсе» / «в минусе» on the reports screen, where the pill is the ONLY place the direction is
// said at all (the number beside it is a `+`/`−` glyph, and `−` U+2212 is punctuation a screen
// reader is free to skip). But ARIA prohibits `aria-label` on an element with no role, and a bare
// `<span>` has role `generic`: Chrome and Firefox drop the attribute on the floor, so that label
// reached nobody. Rather than invent a role for a decorative pill — `img` would swallow the amount
// inside it, `status` would turn every render into a live-region announcement — the label is
// rendered as REAL, visually hidden text inside the pill. It is then part of the pill's own
// content: the row reads «в плюсе +€142,50», in that order, with no ARIA involved.
//
// The hiding style is inline rather than a class because there is no visually-hidden utility in
// design-system.css to reach for; it is geometry only (no colour), so it breaks no token rule.

import type { CSSProperties, HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";
import type { IconName } from "./Icon";

export type StatusKind = "credit" | "debit" | "settled";

export interface StatusProps extends Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children"> {
  /** `.credit` / `.debit` / `.settled` color class. */
  kind: StatusKind;
  /** Optional leading glyph (rendered with the `.ico` class). */
  icon?: IconName;
  /** The label text (always present — color is never the only signal). */
  children: ReactNode;
  className?: string;
}

/**
 * Clipped-to-nothing but still in the accessibility tree — the standard visually-hidden recipe.
 * `clip` is kept alongside `clipPath` for the older engines that ignore the latter.
 */
const HIDDEN_LABEL: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  border: 0,
};

export function Status({ kind, icon, children, ...rest }: StatusProps) {
  const { className, "aria-label": ariaLabel, ...restProps } = rest;
  const classes = ["status", kind, className].filter(Boolean).join(" ");
  return (
    <span className={classes} {...restProps}>
      {ariaLabel ? <span style={HIDDEN_LABEL}>{ariaLabel}</span> : null}
      {icon ? <Icon name={icon} size={14} className="ico" /> : null}
      {children}
    </span>
  );
}

export default Status;
