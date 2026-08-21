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
//
// EACH PAYER ROW IS FLOORED AT 0 (`asClaim`, ./minorUnits) BEFORE IT IS ADDED. The sum used to be
// SIGNED, and that made this module disagree with `payerBalance.totalPaidMinor` — which floors —
// about the same three rows on the same screen: primary «100.00» + Толя «86.40» + a pasted
// «-50.00» on a €186.40 bill read `paidMinor` 13640 / «осталось €50.00» here and 18640 /
// «сходится» there. Both drive the payment counter, so whichever one F4 wired up, the other
// module's spec was false on screen. `isValidMoney` rejects a negative only at SUBMIT and is not
// consulted by this echo at all, so the divergence lasted the whole typing session — exactly the
// window this counter exists for. A row that says «minus fifty» paid nothing; three modules, one
// rule, imported from one place so they cannot drift again.
//
// FLOORING THE SUM IS NOT THE WHOLE FIX — ON ITS OWN IT PAINTS A FALSE GREEN. On those same three
// rows the floored sum is 18640 against an 18640 bill, so `status` read "exact", step G rendered
// done and the счётчик went mint: «сходится» on a form `isValidMoney` will refuse to submit,
// because the row still says «-50.00». That is audit finding 15 again («зелёный не загорается на
// 0=0» — a false signal from a counter whose ONLY job is to report reconciliation). So the rows are
// FLOORED AND JUDGED: `isUsableClaim` marks a row that had to be floored, `reconcilable` carries
// that verdict out of the module, and what would otherwise have been "exact" is reported as
// "invalid". `payerBalance.totalPaidMinor` carries the same flag into `counterState`, which applies
// the same rule — so the two modules still return the SAME verdict on the same rows (the property
// pinned in tally.test.ts): under, over, exact, and now invalid alike.

import { asClaim, asMinor } from "./minorUnits";

/** A payer row as the tally sees it — just the typed amount string (member id is irrelevant here). */
export interface TallyPayer {
  amount: string;
}

/**
 * exact / under / over — plus "invalid", the state a bill lands in when the arithmetic adds up but
 * a row is not a usable amount (see `reconcilable`). "invalid" is "exact" MINUS the right to say
 * «сходится»: the counter must not go mint on a bill that cannot reconcile. It mirrors
 * `payerBalance.CounterState` exactly (that union additionally has "neutral", which is the empty
 * form — a state this echo does not classify).
 */
export type TallyStatus = "exact" | "under" | "over" | "invalid";

/** The tally result — integer minor units + the classification. Formatting happens elsewhere. */
export interface TallyResult {
  /** Total in integer minor units (parsed from the typed total string). */
  totalMinor: number;
  /** Σ payer amounts in integer minor units, EACH ROW FLOORED AT 0 (`asClaim`). */
  paidMinor: number;
  /** totalMinor − paidMinor (positive = under, negative = over, 0 = adds up). */
  remainingMinor: number;
  /** exact (remaining 0, every row usable) / under (> 0) / over (< 0) / invalid (see below). */
  status: TallyStatus;
  /**
   * FALSE when at least one payer row is not a usable claim (`isUsableClaim` — in practice a typed
   * or pasted negative). The sum is floored, so such a bill can still ADD UP to the total exactly;
   * this flag is the only thing that can tell that apart from a bill that genuinely reconciles, and
   * `status` is "invalid" rather than "exact" whenever it is false.
   */
  reconcilable: boolean;
}

/**
 * IS THIS ROW A USABLE CLAIM ON THE BILL? False for a negative (once truncated to an integer count
 * of minor units) — the only shape `asClaim` has to rewrite. A blank or unparseable field reads as
 * 0 through `toMinorUnits` and is USABLE: an empty row is a normal moment mid-typing, not a broken
 * bill.
 *
 * `asClaim` floors such a row to 0 so it can never widen a ceiling or lower a tally; this is the
 * QUESTION that flooring answers, and it has to be asked separately because the floored sum alone
 * cannot say whether anything was floored. It lives here, beside the single parser both money
 * modules already import, rather than in ./minorUnits — that module holds the coercions themselves
 * and is a leaf nothing may import back into (see its header).
 */
export function isUsableClaim(minor: number): boolean {
  return asMinor(minor) >= 0;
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
 *
 * `paidMinor` is Σ of the rows EACH FLOORED AT 0 (`asClaim`) — identical to
 * `payerBalance.totalPaidMinor`, and pinned against it in tally.test.ts so the two counters can
 * never again say different things about the same rows (see the module header).
 *
 * AN UNUSABLE ROW FORBIDS "exact". Flooring keeps the arithmetic honest but hides the row that was
 * floored, and a floored bill can still add up to the total exactly (primary «100.00» + Толя
 * «86.40» + «-50.00» on €186.40). Reporting THAT as «сходится» is a false green on a form submit
 * refuses, so `reconcilable` is false and the status is "invalid" instead. `counterState` applies
 * the identical rule to `totalPaidMinor`, so both counters agree.
 */
export function computeTally(
  total: string,
  payers: TallyPayer[],
  minorUnits: number,
): TallyResult {
  const totalMinor = toMinorUnits(total, minorUnits);
  const rowsMinor = payers.map((p) => toMinorUnits(p.amount, minorUnits));

  // The sanctioned echo: integer-minor-unit sum of the user's own typed amounts, each one a CLAIM
  // (floored at 0) so a pasted «-50.00» cannot lower the tally into a false «осталось»…
  const paidMinor = rowsMinor.reduce((acc, rowMinor) => acc + asClaim(rowMinor), 0);
  // …and the record of whether anything HAD to be floored, so it cannot raise one either.
  const reconcilable = rowsMinor.every(isUsableClaim);
  const remainingMinor = totalMinor - paidMinor;

  let status: TallyStatus;
  if (remainingMinor > 0) status = "under";
  else if (remainingMinor < 0) status = "over";
  else status = reconcilable ? "exact" : "invalid";

  return { totalMinor, paidMinor, remainingMinor, status, reconcilable };
}
