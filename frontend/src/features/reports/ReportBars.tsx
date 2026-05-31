// ReportBars.tsx — the reports horizontal bar chart (design/reports.html L245-270 `.chart`/`.bar-row`).
// One job: render a set of bars where each bar's WIDTH is a PRESENTATION ratio from reportScale
// (`barFraction(row.total, maxTotalOf(rows))` → the `--v` CSS var), the label is the category/payer
// name, and the amount is the server money STRING via <Money>. The widest bar is the `.lead` (coral)
// accent; a €0.00 row is a calm `.zero` row (settled-grey money), NEVER an error or a hidden row.
//
// NO money math here: the only numeric touch is the labeled bar fraction (a display scale, not a
// currency value); the amount is rendered verbatim from the server string. The component reads the
// max ONCE (the denominator) and scales each row against it — it never sums the totals.

import { Money } from "../../components";
import { barFraction, maxTotalOf } from "./reportScale";

/** One chart bar: a label, a server money-string total, and presentation flags. */
export interface ReportBarRow {
  /** A stable React key (category id / payer id). */
  key: string | number;
  /** The bar label (category name / payer name). */
  label: string;
  /** The server money STRING for this row (rendered via <Money>; scaled for width only). */
  total: string;
  /** A sub-line under the bar (e.g. «оплатил · Catamaran») — optional, presentation only. */
  meta?: string;
  /** True for the single widest row → the coral `.lead` accent. */
  lead?: boolean;
  /** True for a €0.00 row → the calm `.zero` reading (grey fill + settled money). */
  zero?: boolean;
}

export interface ReportBarsProps {
  /** The bars, in display order. */
  rows: ReportBarRow[];
  /** Trip currency (drives <Money> formatting). */
  currency: string;
  /** Data-driven minor units (drives <Money>). */
  minorUnits: number;
}

/**
 * Render the bar set. The denominator (the largest total) is selected ONCE via maxTotalOf; each
 * bar's width is `barFraction(row.total, max)` — a 0..1 display ratio applied as the `--v` CSS var
 * (design's `transform: scaleX(var(--v))`). The width is presentation; the amount text is the server
 * string. Each bar carries an accessible label so the chart is not width-only.
 */
export function ReportBars({ rows, currency, minorUnits }: ReportBarsProps) {
  const max = maxTotalOf(rows);

  return (
    <div className="chart">
      {rows.map((row) => {
        // Presentation scale only — a unitless 0..1 width fraction, NOT a money value.
        const fraction = barFraction(row.total, max);
        const rowClass = ["bar-row", row.lead ? "lead" : null, row.zero ? "zero" : null]
          .filter(Boolean)
          .join(" ");
        return (
          <div
            key={row.key}
            className={rowClass}
            // The `--v` custom property is the bar width fraction (display scale).
            style={{ "--v": String(fraction) } as React.CSSProperties}
            data-fraction={fraction}
          >
            <div className="bar-top">
              <span className="bar-label">{row.label}</span>
              <Money
                value={row.total}
                currency={currency}
                minorUnits={minorUnits}
                kind={row.zero ? "settled" : undefined}
                className="bar-amt"
              />
            </div>
            <div
              className="bar-track"
              role="img"
              aria-label={`${row.label}: доля ${Math.round(fraction * 100)}% от наибольшей категории`}
            >
              <div className="bar-fill" />
            </div>
            {row.meta ? <span className="bar-meta">{row.meta}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

export default ReportBars;
