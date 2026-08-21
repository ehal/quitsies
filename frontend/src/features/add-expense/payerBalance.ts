// payerBalance.ts — the «резиновый» primary payer (Ф2 §7 / Компоненты паттерн 13). This is the
// SECOND sanctioned client arithmetic module in the add-expense feature, and it carries exactly the
// same contract as `tally.ts`: it is a literal subtraction of the user's OWN typed co-payer amounts
// from their OWN typed bill total, for instant feedback while filling the form. It NEVER derives
// shares, components, roll-ups or balances — those are all server-returned. The server RE-VALIDATES
// the payer amounts on submit (a mismatch → PAYMENTS_SUM_MISMATCH, routed back to the payer
// section), so every number produced here is an «ориентир» for the field UI, never an authority.
//
// CRITICAL: all arithmetic is in INTEGER MINOR UNITS (cents), NOT float. Decimal strings are parsed
// by `toMinorUnits` from tally.ts — the single parser — so `Number("0.1") + Number("0.2")` (which is
// 0.30000000000000004) can never enter the money path. Integer arithmetic makes "Σ payers === total"
// exact by construction, mirroring the backend's integer-cents engine.
//
// THE PATTERN-13 CONTRACT (verbatim from the mockup):
//   «пунктирное поле + бейдж «авто» = вычисляемое; сплошное = ручное (заморожено);
//    «Выровнять» дополняет основного до суммы счёта»
//   Ввод соплательщика ограничен остатком — «больше счёта не ввести».
//
// THE CO-PAYER CLAMP BOUNDS A ROW AGAINST THE TOTAL *AT THE MOMENT IT IS TYPED*, and the total is
// editable afterwards. Чек «186.40», Толя «86.40» (legal) → Женя auto 100.00, минтовый счётчик; the
// user then corrects the total to «50.00». Nothing re-clamps Толя, so the primary drops to 0 and the
// counter turns red «превышение» on a field the user NEVER hand-edited — dashed border, бейдж «авто»
// and all. `reconcileCoPayers` is what F4 must run on every change of the total to prevent it, and
// `shouldOfferLevelUp` is what decides whether «Выровнять» is on screen — the affordance belongs to
// ANY unreconciled bill, frozen or not, or that red state is a dead end with no one-tap way out.
//
// «Выровнять» IS ONE EXPORT, `levelUp`, AND F4 CALLS NOTHING ELSE FOR IT. §7 words the action as
// «дополняет основного до чека», and implementing exactly that — top up the primary, leave the rows
// alone — ships a DEAD BUTTON on every co-payer over-claim: the primary is already 0, so topping it
// up adds nothing and the red «превышение» survives the tap. The sweep in payerBalance.test.ts
// walks 2640 states (22 totals × 10 row-sets × 6 manual primaries × {frozen, unfrozen}); the
// affordance is offered in 1836 of them, and the primary-only action leaves 1296 (71%) still
// unreconciled. That is not a caller mistake to warn about in prose — it is the brief's own wording
// taken literally. So the whole action is one function that reconciles the rows and THEN settles
// the primary over them, returning both; the sound sequence is the only reachable one, and there is
// no primary-only «Выровнять» export left to reach for.

import { asClaim, asMinor, atLeastZero } from "./minorUnits";
import { isUsableClaim, toMinorUnits } from "./tally";

/** The payer rows as the auto-balance sees them: the bill, the co-payers, and the freeze flag. */
export interface PayerBalanceInput {
  /** Bill total in integer minor units (parsed from the typed «Сумма по чеку»). */
  totalMinor: number;
  /** Every NON-primary payer row's amount, in integer minor units. */
  coPayerMinor: readonly number[];
  /** The primary's own typed amount — consulted ONLY while `frozen` is true. */
  manualPrimaryMinor: number;
  /** True once the user edited the PRIMARY by hand (badge flips «авто» → «вручную»). */
  frozen: boolean;
}

/**
 * The payment counter's states (паттерн 7). The copy the four drawn ones carry, verbatim:
 *   neutral → «введите сумму счёта»
 *   exact   → «оплачено €186.40 из €186.40 — сходится»
 *   under   → «оплачено €150.00 из €186.40 · осталось €36.40»
 *   over    → «оплачено €200.00 из €186.40 · превышение €13.60»
 * …plus a fifth паттерн 7 does not draw, and which therefore has no copy of its own here:
 *   invalid → the rows ADD UP to the bill, but one of them is not a usable amount (a typed or
 *             pasted negative, floored to a 0 claim). The bill cannot reconcile — submit refuses
 *             it — so this is "exact" minus the right to paint mint and say «сходится». It mirrors
 *             `tally.TallyStatus`, so the two counters return the same verdict on the same rows.
 * Formatting/rendering belongs to the section components; this module returns the state only, and
 * the words for "invalid" belong to the design, not to this file.
 */
export type CounterState = "neutral" | "exact" | "under" | "over" | "invalid";

/**
 * Integer sum of payer rows, EACH ONE FLOORED AT 0 (`asClaim`). The sanctioned Σ — same standing as
 * `computeTally`'s. The flooring is not cosmetic: summing the rows signed let a single negative row
 * *widen* the bill's ceiling (a pasted or Android-keyboard «-50.00» made `clampCoPayerMinor(30000,
 * 18640, [-5000])` answer 23640 and the primary render €236.40 on a €186.40 bill). A payer row that
 * says «minus fifty» paid nothing; it can never mean the bill has more room. `asClaim` is shared
 * with componentClamps via ./minorUnits precisely so the two modules cannot drift on this again.
 */
function sumClaims(values: readonly number[]): number {
  return values.reduce<number>((acc, value) => acc + asClaim(value), 0);
}

/**
 * The «резиновый» primary: the bill total MINUS every co-payer, floored at 0.
 *
 * This is the whole of §7 in one line — Толя types 86.40 on a 186.40 bill and Женя becomes 100.00
 * with no interaction at all. With no co-payers the primary simply holds the whole bill, which is
 * why a single-payer expense needs no payer interaction whatsoever.
 *
 * Floored at 0, never negative: co-payers over-filling the bill drive the primary to exactly 0
 * (the over-payment then shows up in `counterState`, not as a negative field).
 */
export function autoPrimaryMinor(totalMinor: number, coPayerMinor: readonly number[]): number {
  return atLeastZero(asMinor(totalMinor) - sumClaims(coPayerMinor));
}

/**
 * A co-payer's typed amount CLAMPED by the remainder — «больше счёта не ввести».
 *
 * The ceiling is `total − Σ other co-payers` (the primary is elastic, so it does not consume
 * headroom). Both ends are clamped: a negative raw value floors at 0, an over-large one caps at the
 * remainder. `otherCoPayerMinor` must exclude the row being edited.
 */
export function clampCoPayerMinor(
  rawMinor: number,
  totalMinor: number,
  otherCoPayerMinor: readonly number[],
): number {
  const ceiling = atLeastZero(asMinor(totalMinor) - sumClaims(otherCoPayerMinor));
  const raw = asMinor(rawMinor);
  if (raw <= 0) return 0;
  return raw > ceiling ? ceiling : raw;
}

/**
 * String-level entry point for the reducer: parse a co-payer's typed text with the ONE parser
 * (`toMinorUnits` — comma or dot, blank reads as 0) and clamp it by the remainder in one step.
 */
export function clampCoPayerAmount(
  raw: string,
  totalMinor: number,
  otherCoPayerMinor: readonly number[],
  minorUnits: number,
): number {
  return clampCoPayerMinor(toMinorUnits(raw, minorUnits), totalMinor, otherCoPayerMinor);
}

/**
 * ONE CO-PAYER ROW THAT WAS REWRITTEN — the before/after detail behind `ReconciledCoPayers.changed`.
 * Enough for F4 to name what moved in the words on screen: «Толя уменьшен до €50.00». The row index
 * is the caller's own row order, so the name is a lookup away; this module reports integers only.
 */
export interface CoPayerAdjustment {
  /** The row's index in the caller's `coPayerMinor` order — i.e. WHICH named person. */
  index: number;
  /** What the caller passed in, as an integer (`asMinor`) — the number the user believes is there. */
  fromMinor: number;
  /**
   * What this function returned for it — never above the CLAIM `fromMinor` made. For a legal
   * (non-negative) row that means `toMinor < fromMinor`, strictly; for a bogus negative, whose claim
   * on the bill is 0, it is the normalisation `-5000 → 0`.
   */
  toMinor: number;
}

/** The co-payer rows after a total change has been absorbed — what `reconcileCoPayers` returns. */
export interface ReconciledCoPayers {
  /** The rows, in the caller's order; only the rows that had to yield are lowered. */
  coPayerMinor: number[];
  /**
   * TRUE IFF THIS CALL REWROTE MONEY THE USER TYPED — `lowered.length > 0`. A no-op reconcile (the
   * bill still holds every row, no bogus negative) reports `false` and an empty `lowered`.
   *
   * WHY THE RETURN SHAPE CARRIES A SIGNAL AT ALL: `reconcileCoPayers(5000, [8640, 2000, 1000])`
   * answers `[5000, 0, 0]` — two named people's rows zeroed — and without this the caller could not
   * tell that from a call where nothing happened. Every co-payer row belongs to a PERSON, which is
   * exactly why the policy note below argues so carefully about who yields; a seam that rewrites
   * what Толя paid and returns no way to say so is out of character for a ledger built on
   * soft-delete, an append-only audit log and a reason on every edit. F4 is expected to surface it.
   */
  changed: boolean;
  /** Every row this call lowered, in ASCENDING index order (a reading order for the copy). */
  lowered: CoPayerAdjustment[];
}

/**
 * RE-CLAMP THE CO-PAYER ROWS AGAINST A CHANGED TOTAL — the other half of «больше счёта не ввести».
 * `clampCoPayerMinor` bounds a row as it is typed; this is what F4 calls on EVERY change of «Сумма по
 * чеку», so a total corrected DOWNWARD cannot leave the co-payers claiming more than the bill holds
 * (which is what silently turns an untouched «авто» primary into a red «превышение»).
 *
 * POLICY — THE LAST ROW YIELDS FIRST, and only as far as it must; a row that still fits is never
 * touched. Same reasoning as the dish rows in componentClamps: every co-payer row is attached to a
 * NAMED PERSON, so quietly rewriting what Толя paid is expensive and easy to miss, while the row the
 * user added last is the one they are least attached to. The primary is elastic and absorbs whatever
 * is left, so it never needs a turn here.
 *
 * A total of 0 (the field cleared) zeroes every row. Returns a fresh array in the caller's row order,
 * every value normalised through `asClaim` (a negative row reads as 0, never as extra headroom).
 *
 * IT ALSO SAYS WHAT IT MOVED. `changed` / `lowered` report every row whose returned value differs
 * from what the caller passed — see `ReconciledCoPayers`. The ARITHMETIC is untouched by this; the
 * signal is derived from the same numbers, after the fact.
 */
export function reconcileCoPayers(
  totalMinor: number,
  coPayerMinor: readonly number[],
): ReconciledCoPayers {
  const total = atLeastZero(asMinor(totalMinor));
  // What the caller believes is in the fields, as integers — the "before" side of the report.
  const before = coPayerMinor.map(asMinor);
  const rows = coPayerMinor.map(asClaim);

  let claimed = 0;
  for (const row of rows) claimed += row;

  // A bogus negative was already normalised to a 0 claim above, so even this path can report a move.
  let shortfall = claimed - total;
  if (shortfall > 0) {
    for (let i = rows.length - 1; i >= 0 && shortfall > 0; i--) {
      const row = rows[i];
      const fromRow = row < shortfall ? row : shortfall;
      rows[i] = row - fromRow;
      shortfall -= fromRow;
    }
  }

  const lowered: CoPayerAdjustment[] = [];
  rows.forEach((row, index) => {
    if (row !== before[index]) {
      lowered.push({ index, fromMinor: before[index], toMinor: row });
    }
  });

  return { coPayerMinor: rows, changed: lowered.length > 0, lowered };
}

/** What «Выровнять» produces — the WHOLE reconciled payer section, rows and primary together. */
export interface LevelledPayers {
  /** The co-payer rows after `reconcileCoPayers`, in the caller's row order. */
  coPayerMinor: number[];
  /** The primary settled over THOSE rows. Together they always sum to the bill exactly. */
  primaryMinor: number;
  /** True when the tap had to rewrite a co-payer row — a NAMED person's amount. See `lowered`. */
  coPayersChanged: boolean;
  /** Which rows the tap rewrote, and from what to what. Empty when only the primary moved. */
  loweredCoPayers: CoPayerAdjustment[];
}

/**
 * «Выровнять» — THE WHOLE ACTION, and the only export F4 should wire to that button.
 *
 * §7 words it «дополняет основного до чека», and taken literally that is one line: top the primary
 * up, leave the co-payer rows as they are. That reading ships a DEAD BUTTON. On a co-payer
 * over-claim — чек corrected down to 50.00 with Толя still holding 86.40 — the primary is ALREADY
 * 0, so «дополняет основного» adds nothing and the red «превышение» is still there after the tap.
 * Over the 2640-state sweep in payerBalance.test.ts, `shouldOfferLevelUp` is true in 1836 states
 * and the primary-only action leaves 1296 of them (71%) still unreconciled.
 *
 * So the order is fixed HERE, in one export, not left to the caller and a prose warning:
 *   1. `reconcileCoPayers` — bring the rows back inside the bill («больше счёта не ввести»,
 *      re-applied to a total that has since moved). The LAST row yields first; see its policy note.
 *   2. `autoPrimaryMinor` over THE RECONCILED ROWS — the primary absorbs whatever is left.
 * The result RECONCILES FOR EVERY BILL THIS MODULE CAN REPRESENT: for every state built from SAFE
 * INTEGERS (`Number.isSafeInteger`) where `shouldOfferLevelUp` is true, the returned pair lands on
 * `counterState === "exact"`. That is pinned as a property over a generated sweep in
 * payerBalance.test.ts, not as a handful of examples.
 *
 * THE SAFE-INTEGER BOUND IS STATED BECAUSE IT IS REAL, not as a hedge. Above
 * `Number.MAX_SAFE_INTEGER` (9007199254740991) a JavaScript number stops being exact — 2^53 + 1 has
 * no representation, so `x + 1 === x` starts happening — and the property fails there: totalMinor
 * 9007199254740994 with coPayerMinor [1] is offered, and levelling it lands on "under", because the
 * primary 9007199254740993 cannot exist. A money value past that bound is already beyond what this
 * module (and JSON, and the wire) can carry — €90 071 992 547 409.94 on a restaurant bill — so there
 * is deliberately NO runtime guard for it: a check that can only ever fire on an impossible bill is
 * dead code pretending to be safety. The bound is written down instead, and pinned in the test.
 *
 * WHAT F4 DOES WITH IT: write `primaryMinor` into the primary field, `coPayerMinor` back into the
 * rows, and set `frozen: false` — the badge returns to «авто» and the counter goes mint. When
 * `coPayersChanged` is true the tap rewrote a NAMED person's row, so say so («Толя уменьшен до
 * €50.00») rather than letting the number change under their hands; `loweredCoPayers` carries the
 * before/after for that copy.
 *
 * There is deliberately NO primary-only «Выровнять» export. `autoPrimaryMinor` is still there for
 * the live balance, but nothing is named after the button except the sound sequence.
 */
export function levelUp(state: PayerBalanceInput): LevelledPayers {
  const reconciled = reconcileCoPayers(state.totalMinor, state.coPayerMinor);
  return {
    coPayerMinor: reconciled.coPayerMinor,
    primaryMinor: autoPrimaryMinor(state.totalMinor, reconciled.coPayerMinor),
    coPayersChanged: reconciled.changed,
    loweredCoPayers: reconciled.lowered,
  };
}

/**
 * The primary's displayed amount given the freeze flag: elastic while live, the user's own typed
 * value once frozen. THIS is what "editing the primary freezes the auto-balance" means — a frozen
 * primary is NOT recomputed when a co-payer changes, which is what makes the counter diverge and
 * the «Выровнять» button appear. Editing a co-payer never sets `frozen`.
 *
 * IT IS A DISPLAY VALUE, AND IT IS FLOORED (`atLeastZero`) — so it is NOT what the counter may be
 * built from. A frozen «-50.00» arrives here as 0, and a 0 is a perfectly usable claim, so the
 * negative disappears before `totalPaidMinor` can flag it: the rows then «сходятся» on a bill
 * `computeTally` calls "invalid" and submit refuses. `primaryClaimMinor` is the un-floored
 * counterpart, and it — not this — is what `paidForState` / `counterStateFor` / `shouldOfferLevelUp`
 * ask.
 */
export function resolvePrimaryMinor(state: PayerBalanceInput): number {
  if (state.frozen) return atLeastZero(asMinor(state.manualPrimaryMinor));
  return autoPrimaryMinor(state.totalMinor, state.coPayerMinor);
}

/**
 * THE PRIMARY AS A CLAIM ON THE BILL — the same number `resolvePrimaryMinor` resolves, MINUS the
 * floor. Frozen: the raw value the user typed, sign and all. Unfrozen: the elastic primary, which
 * is derived and never negative, so the two agree there.
 *
 * The floor is exactly what had to come off. `asClaim`-ing a row keeps a Σ honest, but it also
 * ERASES the evidence that anything was floored, and the flooring here happened one call too early:
 * `totalPaidMinor` judges usability from what it is handed, so handing it a floored 0 told it the
 * bill was fine. A FROZEN primary holding «-50.00» with co-payers covering the whole bill therefore
 * read "exact" — mint, «сходится», no «Выровнять» — while `computeTally` over the very same rows
 * read "invalid". Same screen, two counters, opposite verdicts; the one painting mint was the liar.
 *
 * This is the co-payer rule applied to the field the co-payer rule did not cover: an unusable row
 * makes the bill non-reconcilable NO MATTER WHICH field holds it. The floored value still feeds the
 * Σ (`totalPaidMinor` floors every row it adds, this one included) — what it may no longer do is let
 * the counter call the bill reconciled.
 */
export function primaryClaimMinor(state: PayerBalanceInput): number {
  if (state.frozen) return asMinor(state.manualPrimaryMinor);
  return autoPrimaryMinor(state.totalMinor, state.coPayerMinor);
}

/**
 * WHAT THE PAYER ROWS SAY WAS PAID — the Σ, and whether every row was a usable claim. The two travel
 * TOGETHER because the sum alone cannot answer the counter's question, and `counterState` takes this
 * whole object: there is no way to hand it a bare number and lose the verdict on the way.
 */
export interface PaidTotal {
  /** Σ of the primary and every co-payer, each row floored at 0 (`asClaim`). */
  minor: number;
  /**
   * FALSE when at least one row was not a usable claim (`isUsableClaim` — a negative). Flooring
   * keeps `minor` honest but says nothing about what it had to floor, and a floored bill can still
   * add up to the total exactly; without this flag that is indistinguishable from a bill that
   * really reconciles. See `counterState`.
   */
  reconcilable: boolean;
}

/**
 * Σ of everything the payer rows say was paid — the primary plus every co-payer. Every row is floored
 * at 0 (`asClaim`): a row reading «-50.00» paid nothing, and must never quietly LOWER the tally into
 * a false «осталось» — nor RAISE it into a false «сходится», which is why the return value also
 * carries `reconcilable`. Identical, sum and flag both, to what `computeTally` reports for the same
 * rows; pinned against it in tally.test.ts.
 */
export function totalPaidMinor(primaryMinor: number, coPayerMinor: readonly number[]): PaidTotal {
  return {
    minor: asClaim(primaryMinor) + sumClaims(coPayerMinor),
    reconcilable: isUsableClaim(primaryMinor) && coPayerMinor.every(isUsableClaim),
  };
}

/**
 * The payment counter (паттерн 7), classified in integer minor units.
 *
 * NEUTRAL WHENEVER THERE IS NO BILL YET. «зелёный не загорается на 0=0 (ложный сигнал из аудита
 * 15)» — a 0 = 0 form is not a reconciled bill, it is an empty one, and painting it mint is a false
 * green. A non-positive total is therefore always "neutral", never "exact" and never "over",
 * regardless of what the payer rows hold.
 *
 * AND NEVER EXACT ON ROWS THAT CANNOT RECONCILE. `paid.reconcilable` is false as soon as one row is
 * not a usable amount, and such a bill gets "invalid" in place of "exact" — the same finding-15
 * false green, reached the other way round: the rows are floored, so they ADD UP to the bill (100.00
 * + 86.40 + a pasted −50.00 on €186.40 = 18640 = 18640) on a form submit refuses. "under" and
 * "over" are unaffected: those numbers are true about the claims and are worth showing while the
 * user types.
 */
export function counterState(totalMinor: number, paid: PaidTotal): CounterState {
  const total = asMinor(totalMinor);
  if (total <= 0) return "neutral";

  const paidMinor = asMinor(paid.minor);
  if (paidMinor !== total) return paidMinor < total ? "under" : "over";
  return paid.reconcilable ? "exact" : "invalid";
}

/**
 * WHAT A WHOLE PAYER STATE SAYS WAS PAID — `totalPaidMinor` over the primary the state ACTUALLY
 * shows (`primaryClaimMinor`, un-floored) plus its co-payer rows. THE STATE-LEVEL ENTRY POINT: F4
 * has a `PayerBalanceInput`, not a loose primary, and every time the pair was assembled by hand at
 * the call site the freeze flag was the thing that got it wrong. Assemble it here, once.
 */
export function paidForState(state: PayerBalanceInput): PaidTotal {
  return totalPaidMinor(primaryClaimMinor(state), state.coPayerMinor);
}

/**
 * THE PAYMENT COUNTER FOR A WHOLE PAYER STATE — what F4 renders, and the ONLY correct way to reach
 * `counterState` from a `PayerBalanceInput`.
 *
 * `counterState` classifies a `PaidTotal`; building that `PaidTotal` from `resolvePrimaryMinor`
 * silently drops a frozen negative primary (see `primaryClaimMinor`), and the counter then paints
 * mint on a bill `computeTally` — the other counter on the same screen — calls "invalid". Reading
 * the state through this function is what makes the two agree on EVERY combination of {frozen,
 * unfrozen} × {negative primary, negative co-payer, clean}; that agreement is pinned as a property
 * over a generated sweep in tally.test.ts, not as a list of examples.
 */
export function counterStateFor(state: PayerBalanceInput): CounterState {
  return counterState(state.totalMinor, paidForState(state));
}

/**
 * SHOULD THE «Выровнять» AFFORDANCE BE ON SCREEN? Whenever a REAL bill's payer rows do not reconcile
 * — under OR over, frozen OR live. Not «only when frozen».
 *
 * Паттерн 13 shows «Выровнять» in the frozen card, which reads like the frozen primary is the only
 * way to diverge. It is not: a co-payer row is clamped against the total that stood WHEN IT WAS
 * TYPED, so correcting the total downward afterwards leaves an unfrozen, never-hand-edited form in
 * «превышение» (see the module header). Gating the affordance on `frozen` would leave that user in a
 * red dead end, so the predicate asks the counter, not the freeze flag.
 *
 * A non-positive total returns false: that state is "neutral" («введите сумму счёта»), there is no
 * bill to level up to, and offering the button would be noise on an empty form.
 *
 * A ROW THAT IS NOT A USABLE AMOUNT COUNTS AS UNRECONCILED TOO — the counter reads "invalid" there
 * (see `counterState`), which is not "exact", so the button is offered. That is the right way round:
 * `levelUp` normalises the bogus row to the 0 claim it always was and reports the move in
 * `loweredCoPayers`, where a form left in "invalid" with no affordance would be the dead end this
 * predicate exists to prevent.
 *
 * …AND IT COUNTS NO MATTER WHICH FIELD HOLDS IT. The rule was first written for the co-payer rows,
 * and the FROZEN PRIMARY slipped through it: this predicate went through `resolvePrimaryMinor`,
 * which floors, so a hand-typed «-50.00» primary on a bill the co-payers already cover reported
 * "exact", painted mint and offered no way out — while `computeTally` on those same rows reported
 * "invalid" and submit refused them. It asks `counterStateFor` now, which reads the primary
 * un-floored (`primaryClaimMinor`). A negative in EITHER place makes the bill non-reconcilable, and
 * `levelUp` clears both: it re-derives the primary from the reconciled rows, so nothing negative
 * survives the tap.
 *
 * THE ACTION THIS PREDICATE OFFERS IS `levelUp`, AND ONLY `levelUp`. Whenever this returns true,
 * applying `levelUp` to the same state lands on `counterState === "exact"` — pinned as a property
 * over every state whose numbers are SAFE INTEGERS, so the affordance is never a dead end. (The
 * bound is not a caveat about the algorithm; above `Number.MAX_SAFE_INTEGER` a JavaScript number
 * stops being exact — 9007199254740993 does not exist — so a money value beyond it is already
 * outside what this module can represent at all. See `levelUp`.) That guarantee does NOT hold for
 * topping up the primary alone, which is why no such export exists any more; see `levelUp`.
 */
export function shouldOfferLevelUp(state: PayerBalanceInput): boolean {
  const total = asMinor(state.totalMinor);
  if (total <= 0) return false;

  return counterStateFor(state) !== "exact";
}
