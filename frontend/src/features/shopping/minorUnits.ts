// minorUnits.ts — read a typed money string as an integer count of minor units. Pure, no React.
//
// The checkout sheet has to answer two questions about amounts the person typed: "is this a valid
// amount at all?" and "is the alcohol sum bigger than the receipt?". Both are comparisons, not
// arithmetic — the SPA still computes no money — but they have to be exact, and the obvious way to
// do them is the banned one:
//
//     Number("64.30") * 100  ===  6429.999999999999
//
// So the string is read digit-by-digit into an integer, exactly as the server converts a Decimal
// to minor units before the engine touches it. Nothing here is added, divided, rounded, or
// rendered; the value never leaves this comparison.
//
// The server enforces the same rules independently (a DecimalField rejects over-precision;
// ALCOHOL_EXCEEDS_TOTAL rejects an oversized alcohol sum). This only makes the answer arrive
// before the request does.

/**
 * A non-negative decimal with at most `decimals` places, comma OR dot (mirrors
 * `addExpenseSchema.isValidMoney`).
 *
 * `decimals <= 0` is a WHOLE number — a currency with no minor unit (JPY). That branch is not
 * hypothetical tidiness: `\d{1,0}` is a SyntaxError, so building the pattern naively throws on the
 * first keystroke of a yen trip instead of rejecting anything.
 */
function moneyPattern(decimals: number): RegExp {
  return decimals <= 0 ? /^\d+$/ : new RegExp(`^\\d+([.,]\\d{1,${decimals}})?$`);
}

/** Comma → dot at the wire boundary; DRF's DecimalField rejects «64,30». A re-spelling, not math. */
export function dot(value: string): string {
  return value.trim().replace(",", ".");
}

/**
 * `"64.30"` → `6430`, or `null` when the string is not a valid amount.
 *
 * `null` is the "not a number yet" answer the caller renders as a field error — it is deliberately
 * NOT `0`, which would let a half-typed amount look like a valid free receipt.
 */
export function toMinorUnits(value: string, decimals = 2): number | null {
  const trimmed = dot(value);
  if (!moneyPattern(decimals).test(trimmed)) return null;
  const [whole, fraction = ""] = trimmed.split(".");
  if (decimals <= 0) return Number(whole);
  const padded = (fraction + "0".repeat(decimals)).slice(0, decimals);
  return Number(whole) * 10 ** decimals + Number(padded || "0");
}
