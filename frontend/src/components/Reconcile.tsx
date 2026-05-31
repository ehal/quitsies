// Reconcile.tsx — the reconciliation strip (`.reconcile`, design-system.css L418). A calm
// teal "it balances" trust signal (e.g. the net-foot "Сумма позиций сходится в ноль" or the
// add-expense "подтверждено сервером" seal). Shows a check glyph + label. The server
// guarantees the reconciliation; this strip only DISPLAYS it (no client math).

import type { HTMLAttributes, ReactNode } from "react";
import { Icon } from "./Icon";

export interface ReconcileProps extends Omit<HTMLAttributes<HTMLDivElement>, "className" | "children"> {
  /** The trust copy, e.g. "Сумма позиций сходится в ноль". */
  children: ReactNode;
  className?: string;
}

export function Reconcile({ children, ...rest }: ReconcileProps) {
  const classes = ["reconcile", rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  return (
    <div className={classes} {...restNoClass}>
      <Icon name="check" size={14} />
      {children}
    </div>
  );
}

export default Reconcile;
