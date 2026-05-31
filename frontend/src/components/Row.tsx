// Row.tsx — generic list rows over the design-system.css `.row` family (L331-341):
//   - `Row`     → `.row` (+ `.row-main`/`.row-title`/`.row-sub` helpers) for list items
//   - `Edge`    → `.edge` (+ `.who`/`.arrow`/`.edge-amt`) the design-system directed-edge
//                  vocabulary (the generic counterpart to the gold-standard DebtEdge layout)
//
// These wrap the EXACT design-system classes; the gold-standard balances edge with its claim
// row + settle button is the separate DebtEdge primitive.

import type { HTMLAttributes, ReactNode } from "react";

// --------------------------------------------------------------------------- //
// Row — `.row` with optional main column (`.row-main` + `.row-title`/`.row-sub`)//
// --------------------------------------------------------------------------- //
export interface RowProps extends Omit<HTMLAttributes<HTMLDivElement>, "className" | "title"> {
  /** Leading slot (avatar, icon, tag). */
  leading?: ReactNode;
  /** Primary line (rendered as `.row-title` inside `.row-main`). */
  title?: ReactNode;
  /** Secondary line (`.row-sub`). */
  sub?: ReactNode;
  /** Trailing slot (amount, chevron) — pushed to the right by `.row-main` flex. */
  trailing?: ReactNode;
  /** Arbitrary children (used instead of the title/sub/main composition when provided). */
  children?: ReactNode;
  className?: string;
}

export function Row({ leading, title, sub, trailing, children, ...rest }: RowProps) {
  const classes = ["row", rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  if (children != null) {
    return (
      <div className={classes} {...restNoClass}>
        {children}
      </div>
    );
  }
  return (
    <div className={classes} {...restNoClass}>
      {leading != null ? leading : null}
      <div className="row-main">
        {title != null ? <div className="row-title">{title}</div> : null}
        {sub != null ? <div className="row-sub">{sub}</div> : null}
      </div>
      {trailing != null ? trailing : null}
    </div>
  );
}

// --------------------------------------------------------------------------- //
// Edge — design-system `.edge` (.who / .arrow / .edge-amt)                      //
// --------------------------------------------------------------------------- //
export interface EdgeProps extends Omit<HTMLAttributes<HTMLDivElement>, "className"> {
  /** Left party slot (`.who`). */
  who?: ReactNode;
  /** Directed arrow slot (`.arrow`). */
  arrow?: ReactNode;
  /** Right-aligned amount slot (`.edge-amt`). */
  amount?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function Edge({ who, arrow, amount, children, ...rest }: EdgeProps) {
  const classes = ["edge", rest.className].filter(Boolean).join(" ");
  const { className: _c, ...restNoClass } = rest;
  void _c;
  if (children != null) {
    return (
      <div className={classes} {...restNoClass}>
        {children}
      </div>
    );
  }
  return (
    <div className={classes} {...restNoClass}>
      {who != null ? <span className="who">{who}</span> : null}
      {arrow != null ? <span className="arrow">{arrow}</span> : null}
      {amount != null ? <span className="edge-amt">{amount}</span> : null}
    </div>
  );
}

export default Row;
