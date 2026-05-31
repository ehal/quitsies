// reportScale.ts — the reports chart's PRESENTATION bar scale. This is the ONE numeric touch in the
// reports screen, and it is a DISPLAY SCALE, NOT money math.
//
// Why this exists: GET /api/trips/:id/reports/ returns by_category:[{category,name,total}] +
// by_payer:[{payer,total}] with NO server-provided percentage / count / grand-total and NO bar
// fraction (05-RESEARCH §"reports" Open Q#1; 05-PATTERNS §"Reports DTO"; HUMAN-UAT FOLLOW-UP-2). The
// design's horizontal bar chart wants a 0..1 width per row, so we derive a VISUAL RATIO from the
// displayed totals: `Number(total) / Number(maxTotal)`.
//
// CRITICAL — this is presentation scaling, not ledger arithmetic:
//   - it produces a UNITLESS width fraction (a CSS `--v` between 0 and 1), never a currency value;
//   - it NEVER sums money (there is no `reduce`/`+` over amounts anywhere in this file) — the
//     denominator is the SINGLE largest total STRING, selected (not aggregated) by `maxTotalOf`;
//   - `Number(...)` is used ONLY to compare/scale for the bar width, mirroring how lib/money.ts uses
//     `Number(...)` strictly for display — the numeric value is never returned as money and never
//     feeds an owed-amount/net computation. All real splitting/netting/roll-up is server-side
//     (CLAUDE.md "What NOT to Use"; UI-SPEC §Hard Interaction Contracts).
//
// So: no grand total is computed for display from these helpers (the screen renders only server
// strings via <Money>); these functions exist purely to scale and select for the chart bars.

/** A row carrying a server money STRING total (by_category or by_payer share). */
interface TotalRow {
  total: string;
}

/**
 * The presentation bar width for one row: `total / maxTotal`, clamped to 0..1.
 *
 * This is a DISPLAY SCALE (the CSS `--v` fraction), not a money value: it returns a unitless ratio
 * for the bar's `transform: scaleX(--v)`, never a currency amount. Guards the all-zero denominator
 * (every row €0.00 → max "0" → return 0, never NaN/Infinity) and clamps defensively so a width is
 * always a sane 0..1 even on unexpected input. No summation, no money output.
 */
export function barFraction(total: string, maxTotal: string): number {
  const max = Number(maxTotal);
  // All-zero / non-positive denominator → a calm empty bar (never NaN or Infinity).
  if (!Number.isFinite(max) || max <= 0) return 0;

  const value = Number(total);
  if (!Number.isFinite(value) || value <= 0) return 0;

  const ratio = value / max;
  // Clamp to a sane bar width — presentation only.
  if (ratio >= 1) return 1;
  return ratio;
}

/**
 * SELECT the largest total STRING from a set of rows (the chart's bar denominator).
 *
 * Returns one of the input rows' OWN `total` strings — it COMPARES numerically to find the max, it
 * does NOT add the totals together (summing would be client money math, banned). For an empty set it
 * returns "0" so {@link barFraction} short-circuits to a 0 width. The returned string is handed back
 * verbatim; the only numeric use is the `>` comparison to pick the winner.
 */
export function maxTotalOf(rows: TotalRow[]): string {
  // Empty set → a safe "0" so barFraction short-circuits to a 0 width.
  if (rows.length === 0) return "0";

  // Seed from the first row so the result is ALWAYS one of the input strings (a select, never a
  // sum) — including the all-zero case, where every total is "0.00" and none is strictly greater.
  let maxStr = rows[0].total;
  let maxNum = Number(maxStr);
  if (!Number.isFinite(maxNum)) maxNum = 0;

  for (const row of rows) {
    const n = Number(row.total);
    if (Number.isFinite(n) && n > maxNum) {
      maxNum = n;
      maxStr = row.total; // return the ROW's own string — a select, never a sum
    }
  }
  return maxStr;
}
