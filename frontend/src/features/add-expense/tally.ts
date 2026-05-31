// tally.ts — the live "paid / remaining / over" echo. THIS IS THE ONLY ARITHMETIC IN THE ENTIRE
// add-expense FEATURE (CLAUDE.md §5 sole exception; design-manual "Gotchas"). It is a literal sum of
// the user's OWN typed payer amounts vs the typed total — for instant feedback — and the server
// RE-VALIDATES it on submit (a mismatch → PAYMENTS_SUM_MISMATCH, routed to the payer step). It never
// derives shares, components, roll-ups, or balances — those are all server-returned.
//
// CRITICAL: the arithmetic is done in INTEGER MINOR UNITS (cents), NOT float. A decimal string is
// parsed to an integer count of minor units by splitting on the dot and scaling the integer part —
// no `Number("0.1") + Number("0.2")` (which is 0.30000000000000004). This makes the
// "Σ shares === total" classification exact by construction (mirrors the backend's integer-cents
// money path: domain/ converts Decimal → integer minor units before splitting).
//
// The `+` summation over `.amount` here is the SANCTIONED echo — the no-money-math guard scans
// money.ts (display only), and the acceptance gate allows this summation ONLY in tally.ts.

/** A payer row as the tally sees it — just the typed amount string (member id is irrelevant here). */
export interface TallyPayer {
  amount: string;
}

export type TallyStatus = "exact" | "under" | "over";

/** The tally result — integer minor units + the classification. Formatting happens elsewhere. */
export interface TallyResult {
  /** Total in integer minor units (parsed from the typed total string). */
  totalMinor: number;
  /** Σ payer amounts in integer minor units. */
  paidMinor: number;
  /** totalMinor − paidMinor (positive = under, negative = over, 0 = exact). */
  remainingMinor: number;
  /** exact (remaining 0) / under (remaining > 0) / over (remaining < 0). */
  status: TallyStatus;
}

/**
 * Parse a decimal STRING (e.g. "186.40", "0.1", "1000", "", "  ") to an INTEGER count of minor
 * units, given the currency's minor-unit count. Pure integer string math — no float:
 *   - split on the dot; scale the whole part by 10**minorUnits;
 *   - pad/truncate the fractional part to exactly `minorUnits` digits and add it.
 * A blank / non-numeric input is treated as 0 (so an empty payer row reads as a 0 contribution, not
 * NaN). A leading sign is honored. Grouping separators / spaces are stripped defensively.
 */
export function toMinorUnits(value: string, minorUnits: number): number {
  const raw = (value ?? "").trim();
  if (raw === "") return 0;

  // Accept a comma OR dot decimal separator; strip spaces/grouping. Keep a single leading sign.
  const sign = raw.startsWith("-") ? -1 : 1;
  const cleaned = raw.replace(/[\s,]/g, (m) => (m === "," ? "." : "")).replace(/^[+-]/, "");

  // Must look like digits with an optional single decimal point; otherwise treat as 0.
  if (!/^\d*\.?\d*$/.test(cleaned) || cleaned === "" || cleaned === ".") return 0;

  const [intPart = "", fracPartRaw = ""] = cleaned.split(".");
  const scale = 10 ** minorUnits;

  // Whole units → minor units (integer multiply).
  const wholeMinor = (intPart === "" ? 0 : parseInt(intPart, 10)) * scale;

  // Fractional digits → minor units: pad/truncate to exactly `minorUnits` digits, then parse as int.
  let fracMinor = 0;
  if (minorUnits > 0 && fracPartRaw !== "") {
    const fracDigits = fracPartRaw.slice(0, minorUnits).padEnd(minorUnits, "0");
    fracMinor = parseInt(fracDigits, 10);
  }

  return sign * (wholeMinor + fracMinor);
}

/**
 * Compute the tally: Σ payer amounts vs the total, all in integer minor units, classified
 * exact/under/over. `remainingMinor === 0` is exact (this is the "|remaining| < half a minor unit"
 * rule made exact by integer arithmetic). This is the ONLY money summation in the feature.
 */
export function computeTally(
  total: string,
  payers: TallyPayer[],
  minorUnits: number,
): TallyResult {
  const totalMinor = toMinorUnits(total, minorUnits);
  // The sanctioned echo: integer-minor-unit sum of the user's own typed amounts.
  const paidMinor = payers.reduce((acc, p) => acc + toMinorUnits(p.amount, minorUnits), 0);
  const remainingMinor = totalMinor - paidMinor;

  let status: TallyStatus;
  if (remainingMinor === 0) status = "exact";
  else if (remainingMinor > 0) status = "under";
  else status = "over";

  return { totalMinor, paidMinor, remainingMinor, status };
}
