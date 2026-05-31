// Status.tsx — the status pill (`.status` + `.credit`/`.debit`/`.settled` + `.ico`,
// design-system.css L344-348). Sign + label, NEVER color-only (UI-SPEC: colorblind-safe).
// credit = "вам должны" (+ teal), debit = "вы должны" (− amber), settled = calm grey.

import type { HTMLAttributes, ReactNode } from "react";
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

export function Status({ kind, icon, children, ...rest }: StatusProps) {
  const classes = ["status", kind, rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  return (
    <span className={classes} {...restNoClass}>
      {icon ? <Icon name={icon} size={14} className="ico" /> : null}
      {children}
    </span>
  );
}

export default Status;
