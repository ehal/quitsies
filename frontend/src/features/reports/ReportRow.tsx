// ReportRow.tsx — one line of a report: what it is, what it cost, how big a slice that is.
//
// The screen used to render each grouping TWICE — a bar chart card beside a table card, the same
// names and the same amounts in both, the chart carrying the proportion and the table carrying the
// figure. Reading it meant looking at one card to find out how much and the other to find out how
// much of the whole. A row now carries all three facts in the order you ask for them: the label,
// the amount, the bar, and one caption underneath («53% трат · 1 счёт»).
//
// The bar's WIDTH and the caption's PERCENT are presentation ratios (reportScale) — unitless
// proportions for a picture and a caption, never currency values, never summed. The amount is a
// server STRING through <Money>. Nothing here computes money.

import type { ReactNode } from "react";

import { Money } from "../../components";

export interface ReportRowProps {
  /** The leading mark: a category glyph tile, or a payer duet. */
  leading: ReactNode;
  /** The row's name («Экскурсия» / «Женя и Галя»). */
  label: string;
  /** The row's amount — a server STRING. Rendered unless `trailing` replaces it. */
  amount?: string;
  /** An alternative right-hand slot (the people tab puts the net position pill here). */
  trailing?: ReactNode;
  /** Bar width as a 0..1 display fraction (reportScale.barFraction). */
  fraction: number;
  /** True for the single largest row — the one bar allowed to wear the accent. */
  lead?: boolean;
  /** True for a €0.00 row: a calm grey reading, never an error and never a hidden row. */
  zero?: boolean;
  /** The caption under the bar («53% трат · 1 счёт»). */
  caption?: ReactNode;
  /** Accessible description of the bar, since a width is not readable. */
  barLabel: string;
  /** ISO-4217 currency code (for <Money>). */
  currency: string;
  /** Data-driven minor units (for <Money>). */
  minorUnits: number;
}

export function ReportRow({
  leading,
  label,
  amount,
  trailing,
  fraction,
  lead = false,
  zero = false,
  caption,
  barLabel,
  currency,
  minorUnits,
}: ReportRowProps) {
  const classes = ["rep-row", lead ? "lead" : null, zero ? "zero" : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={classes}
      // --v drives the bar width in CSS; data-fraction exposes the same DISPLAY ratio so a test can
      // assert it is a 0..1 proportion and never a currency value.
      style={{ "--v": String(fraction) } as React.CSSProperties}
      data-fraction={fraction}
    >
      <div className="rep-top">
        {leading}
        <span className="rep-label">{label}</span>
        {trailing ??
          (amount != null ? (
            <Money
              value={amount}
              currency={currency}
              minorUnits={minorUnits}
              kind={zero ? "settled" : undefined}
              className="rep-amt"
            />
          ) : null)}
      </div>
      <div className="rep-track" role="img" aria-label={barLabel}>
        <div className="rep-fill" />
      </div>
      {caption ? <div className="rep-caption">{caption}</div> : null}
    </div>
  );
}

export default ReportRow;
