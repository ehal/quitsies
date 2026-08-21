// minorUnits.ts — the three defensive guards every money module in the add-expense feature shares:
// `asMinor` (coerce to a safe integer), `atLeastZero` (floor), `asClaim` (both at once). It holds no
// arithmetic of its own beyond a truncation and a floor, and it is NOT a source of truth about money:
// the server's engine splits, rounds and nets the bill and returns the result ready to display
// (CLAUDE.md core value). These helpers only keep the client's guard rails — the tally (tally.ts), the
// component clamps (componentClamps.ts) and the elastic payer (payerBalance.ts) — from rendering a
// number the server would reject.
//
// WHY IT EXISTS — the drift it removes, in two rounds. componentClamps.ts and payerBalance.ts each
// carried a PRIVATE copy of these rules, and the copies disagreed on the same question.
// componentClamps floored every component claim («a negative component never widens the headroom»);
// payerBalance summed its co-payer rows SIGNED, so a single pasted «-50.00» row WIDENED the ceiling
// — clampCoPayerMinor(30000, 18640, [-5000]) answered 23640 and the primary rendered €236.40 on a
// €186.40 bill. A minus is typeable on several Android decimal keyboards and always pasteable, so
// that was reachable, not theoretical.
//
// That unified TWO modules and left the THIRD — and the two survivors then disagreed on screen.
// tally.ts kept summing payer rows SIGNED while payerBalance.totalPaidMinor floored each claim:
// primary «100.00» + Толя «86.40» + a pasted «-50.00» on a €186.40 bill read 13640 / «осталось
// €50.00» in the tally and 18640 / «сходится» in the payer balance. BOTH drive the payment counter,
// so whichever one F4 wired up, the other module's spec was false on screen — for the whole typing
// session, since `isValidMoney` only rejects a negative at SUBMIT. tally.ts now imports `asClaim`
// from here too, and tally.test.ts pins the two against each other. THREE modules, one rule, one
// copy: the invariant is «a row that says minus fifty paid nothing», and it is stated exactly once.
//
// CRITICAL: every value here is an INTEGER COUNT OF MINOR UNITS (cents), NEVER a float. There is no
// division and no `Number("0.1") + Number("0.2")` (which is 0.30000000000000004) — only `Math.trunc`
// and integer comparison. Decimal STRINGS typed by the user are parsed by `toMinorUnits` from
// ./tally, the feature's single sanctioned parser; these guards run on the integers it produces.
// This mirrors the backend money path, which converts Decimal → integer minor units before splitting.
// THIS MODULE IMPORTS NOTHING — that is deliberate. tally.ts imports `asClaim` from here, so any
// import in the other direction would close a cycle; the guards must stay a leaf.

/**
 * Coerce a caller-supplied minor-unit value to a safe integer: non-finite input (a NaN that leaked
 * from somewhere other than `toMinorUnits`, an ±Infinity) reads as 0 rather than rendering "NaN" into
 * a money field, and a fractional value is truncated. `Math.trunc` is IDENTITY on the integers
 * callers should be passing — it is a guard against a stray fraction entering the integer money path,
 * NOT rounding. Rounding money is the server's job and it does it with largest-remainder.
 */
export function asMinor(value: number): number {
  return Number.isFinite(value) ? Math.trunc(value) : 0;
}

/**
 * Floor at 0 — a money field in this form can never display a negative amount (a negative remainder
 * is "nothing left", a negative payer row is "paid nothing"). Non-finite input floors to 0 as well,
 * because `NaN > 0` is false. Expects a value that is already an integer count of minor units;
 * compose with `asMinor` (i.e. use `asClaim`) when the input comes from outside the module.
 */
export function atLeastZero(value: number): number {
  return value > 0 ? value : 0;
}

/**
 * A CLAIM on the bill — an integer, never negative. This is the rule the two clamp modules must
 * share: a bogus negative component or payer row reads as a 0 claim, so it can never *widen* the
 * headroom/ceiling that bounds the next thing the user types.
 */
export function asClaim(value: number): number {
  return atLeastZero(asMinor(value));
}
