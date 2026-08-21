// componentClamps.ts — the three components of a bill (общая еда / алкоголь / отдельные блюда) and
// the CLAMPS that keep them inside the typed total. Ф2 §5 «Блюда + алкоголь ≤ суммы чека (кламп)»
// and §6 «Сумма ограничена остатком чека».
//
// THIS IS A CLIENT-SIDE GUARD RAIL, NOT THE SOURCE OF TRUTH. The server's engine enforces the very
// same bound and rejects an over-claim with PERSONAL_EXCEEDS_TOTAL / ALCOHOL_EXCEEDS_TOTAL. The whole
// point of the clamp is that a person CANNOT TYPE A NUMBER THE SERVER WILL REJECT — it is an input
// bound, not a decision. The client never decides how a bill divides: splitting, rounding and netting
// are computed server-side and returned ready to display (CLAUDE.md core value). `sharedFoodMinor`
// exists ONLY to feed the «ориентир» copy («еда €108.00 на пятерых»), which ships with its
// disclaimer; точные доли считает сервер.
//
// THE CLAMPS BOUND A COMPONENT AGAINST THE TOTAL *AT THE MOMENT IT IS TYPED* — which is only half the
// promise, because the TOTAL is editable too. Чек «186.40» → алкоголь «54.00» → блюдо «24.40», then
// the user corrects the total to «30.00»: every входное значение was legal when it was made, and the
// state is now 5400 + 2440 on a 3000 bill. That is exactly the payload the server answers with
// ALCOHOL_EXCEEDS_TOTAL, and the mint strip would meanwhile read «еда €0.00 … + алкоголь €54.00» on a
// €30.00 bill. `reconcileComponents` closes that hole and MUST be run on every change of the total.
//
// CRITICAL: every number here is an INTEGER COUNT OF MINOR UNITS (cents), NEVER a float. There is no
// division, no `Number("0.1") + Number("0.2")`, no `toFixed` — only integer +, −, comparison and
// `Math.trunc` (identity on the integers this module accepts). Decimal STRINGS typed by the user are
// parsed by `toMinorUnits` from ./tally — the feature's single sanctioned parser — so this module and
// the tally read a typed «24,40» identically. This mirrors the backend money path, which converts
// Decimal → integer minor units before splitting.

import { asClaim, asMinor, atLeastZero } from "./minorUnits";
import { toMinorUnits } from "./tally";

/**
 * What the bill has left after the given components have claimed their part — floored at 0.
 * This is the single bound behind all three exported functions. `asClaim` (shared with payerBalance
 * via ./minorUnits) is what keeps a bogus negative component from *widening* the headroom.
 */
function headroomMinor(totalMinor: number, claims: readonly number[]): number {
  let left = asMinor(totalMinor);
  for (const claim of claims) left -= asClaim(claim);
  return atLeastZero(left);
}

/** Bound a raw minor-unit input into `[0, headroom]`. Pure integer comparison. */
function clampToHeadroom(rawMinor: number, headroom: number): number {
  const raw = asMinor(rawMinor);
  if (raw <= 0) return 0;
  return raw > headroom ? headroom : raw;
}

/**
 * Alcohol is bounded by what the dishes have not already claimed — «Сумма ограничена остатком чека»
 * (Ф2 §6). On the Greek fixture (чек 186.40, блюдо 24.40) alcohol can be at most 162.00 → 16200.
 * Floors at 0: a negative raw, an empty field, or dishes that already swallow the bill all give 0.
 */
export function clampAlcoholMinor(
  rawMinor: number,
  totalMinor: number,
  dishesMinor: number,
): number {
  return clampToHeadroom(rawMinor, headroomMinor(totalMinor, [dishesMinor]));
}

/**
 * One dish is bounded by what alcohol AND the other dishes have not claimed — «Блюда + алкоголь ≤
 * суммы чека» (Ф2 §5). `otherDishesMinor` is the sum of the OTHER rows (there may be «сколько угодно»
 * of them), so the row being edited never clamps against itself. Floors at 0.
 */
export function clampDishMinor(
  rawMinor: number,
  totalMinor: number,
  alcoholMinor: number,
  otherDishesMinor: number,
): number {
  return clampToHeadroom(rawMinor, headroomMinor(totalMinor, [alcoholMinor, otherDishesMinor]));
}

/**
 * The shared-food remainder: total − alcohol − dishes, NEVER negative. Client «ориентир» ONLY — it
 * feeds the mint reconciliation copy and the CTA subtext, both of which carry the disclaimer. The
 * server returns the authoritative `food_component`; when the two ever disagree, the server is right.
 */
export function sharedFoodMinor(
  totalMinor: number,
  alcoholMinor: number,
  dishesMinor: number,
): number {
  return headroomMinor(totalMinor, [alcoholMinor, dishesMinor]);
}

/**
 * ONE COMPONENT THAT WAS REWRITTEN — the before/after detail behind `ReconciledComponents.changed`.
 * Enough for F4 to name what moved in words the user recognises: «алкоголь уменьшен до €5.60»,
 * «Отдельно: Юля уменьшено до €24.40». Formatting (and looking up the dish's title from `index`)
 * belongs to the section component; this module reports integers only.
 */
export interface ComponentAdjustment {
  /** «Сумма алкоголя из счёта» (one field) or one dish row. */
  kind: "alcohol" | "dish";
  /** The dish's index in the caller's `dishesMinor` order; `null` for alcohol (no rows). */
  index: number | null;
  /** What the caller passed in, as an integer (`asMinor`) — the number the user believes is there. */
  fromMinor: number;
  /**
   * What this function returned for it — never above the CLAIM `fromMinor` made. For a legal
   * (non-negative) input that means `toMinor < fromMinor`, strictly; for a bogus negative, whose
   * claim on the bill is 0, it is the normalisation `-5000 → 0`.
   */
  toMinor: number;
}

/** The components after a total change has been absorbed — the shape `reconcileComponents` returns. */
export interface ReconciledComponents {
  /** Alcohol, shrunk first if the bill no longer holds everything. */
  alcoholMinor: number;
  /** The dish rows, in the caller's order; only the rows that had to yield are lowered. */
  dishesMinor: number[];
  /**
   * TRUE IFF THIS CALL REWROTE MONEY THE USER TYPED — `lowered.length > 0`. A no-op reconcile (the
   * bill still holds everything, no bogus negative) reports `false` and an empty `lowered`.
   *
   * WHY THE RETURN SHAPE CARRIES A SIGNAL AT ALL: this function is the one place in the client that
   * silently changes a number a person entered — «54.00» becomes «5.60» and the field just says
   * 5.60 afterwards. The docblock below argues carefully about WHO yields precisely because that
   * change is expensive; a shape that cannot report it leaves the caller no way to say so. For a
   * project whose ledger is soft-delete + append-only audit + actor and reason on every edit, a
   * seam that rewrites money without a word is out of character. F4 is expected to surface this.
   */
  changed: boolean;
  /**
   * Every component this call lowered, ALCOHOL FIRST then the dish rows in ASCENDING index order
   * (a stable reading order — not the order in which they yielded, which walks backwards).
   * Includes a negative input normalised to a 0 claim: `-5000 → 0` is money vanishing from a field
   * as far as the person looking at it is concerned, and it is reported like any other move.
   */
  lowered: ComponentAdjustment[];
}

/**
 * RE-CLAMP EVERYTHING AGAINST A CHANGED TOTAL — the other half of the clamp promise. The clamps above
 * bound one component as it is typed; this one is what F4 calls on EVERY change of «Сумма по чеку»,
 * so a total corrected DOWNWARD cannot leave алкоголь + блюда claiming more than the bill holds.
 * Nothing else re-applies the bound, and «Блюда + алкоголь ≤ суммы чека» (Ф2 §5) has to keep holding
 * after the total moves, not only while it stands still.
 *
 * POLICY — WHO YIELDS, AND WHY IN THIS ORDER:
 *   1. ALCOHOL YIELDS FIRST, up to the whole shortfall. It is a single aggregate the user enters in
 *      ONE field («Сумма алкоголя из счёта»), so shrinking it is cheap to see and cheap to redo: the
 *      one number that moved is the one number they retype.
 *   2. THEN THE DISHES, FROM THE LAST ROW BACKWARDS. Every dish is attached to a NAMED PERSON
 *      («Отдельно: Юля»), so silently shrinking Юля's €24.40 is expensive — it changes what a
 *      specific human owes and it is easy to miss. When dishes must yield anyway, the LAST row is the
 *      one the user just added and is least attached to, and the named rows they set up earlier
 *      survive untouched.
 *   3. A ROW THAT STILL FITS IS NEVER TOUCHED. Only the shortfall is taken, and only from as many
 *      rows as it takes to cover it; a total that still holds everything changes nothing at all.
 * A total of 0 (the field cleared) zeroes every component — an empty bill holds nothing.
 *
 * Pure integer arithmetic on minor units; the returned dish array is always a fresh array, in the
 * caller's row order, with every value normalised through `asClaim` (a negative row reads as 0).
 *
 * IT ALSO SAYS WHAT IT MOVED. `changed` / `lowered` report every component whose returned value is
 * below what the caller passed — see `ReconciledComponents`. The ARITHMETIC is untouched by this;
 * the signal is derived from the same numbers, after the fact.
 */
export function reconcileComponents(
  totalMinor: number,
  alcoholMinor: number,
  dishesMinor: readonly number[],
): ReconciledComponents {
  const total = atLeastZero(asMinor(totalMinor));
  // What the caller believes is in the fields, as integers — the "before" side of the report.
  const alcoholBefore = asMinor(alcoholMinor);
  const dishesBefore = dishesMinor.map(asMinor);

  let alcohol = asClaim(alcoholMinor);
  const dishes = dishesMinor.map(asClaim);

  let claimed = alcohol;
  for (const dish of dishes) claimed += dish;

  // Everything still fits — «не трогаем то, что помещается». (A bogus negative was still
  // normalised to a 0 claim above, so this path can report a move too.)
  const shortfall = claimed - total;
  if (shortfall > 0) {
    // 1. Alcohol yields first, as far as it can.
    let left = shortfall;
    const fromAlcohol = alcohol < left ? alcohol : left;
    alcohol -= fromAlcohol;
    left -= fromAlcohol;

    // 2. Then the dishes, LAST ROW FIRST, each only as far as it must.
    for (let i = dishes.length - 1; i >= 0 && left > 0; i--) {
      const row = dishes[i];
      const fromRow = row < left ? row : left;
      dishes[i] = row - fromRow;
      left -= fromRow;
    }
  }

  // The report: alcohol first, then the dish rows in ascending index order.
  const lowered: ComponentAdjustment[] = [];
  if (alcohol !== alcoholBefore) {
    lowered.push({ kind: "alcohol", index: null, fromMinor: alcoholBefore, toMinor: alcohol });
  }
  dishes.forEach((row, index) => {
    if (row !== dishesBefore[index]) {
      lowered.push({ kind: "dish", index, fromMinor: dishesBefore[index], toMinor: row });
    }
  });

  return { alcoholMinor: alcohol, dishesMinor: dishes, changed: lowered.length > 0, lowered };
}

/**
 * Σ of the dish rows the user has typed, in integer minor units — the `dishesMinor` /
 * `otherDishesMinor` argument the clamps above expect. Parsed through the feature's sanctioned
 * `toMinorUnits`, so «24,40» and «24.40» read alike and a blank row counts as 0, never NaN.
 */
export function sumDishesMinor(amounts: readonly string[], minorUnits: number): number {
  return amounts.reduce<number>((acc, amount) => acc + asClaim(toMinorUnits(amount, minorUnits)), 0);
}

/** `clampAlcoholMinor` for a typed decimal string (the alcohol field holds text, not a number). */
export function clampAlcoholInputMinor(
  rawAmount: string,
  totalMinor: number,
  dishesMinor: number,
  minorUnits: number,
): number {
  return clampAlcoholMinor(toMinorUnits(rawAmount, minorUnits), totalMinor, dishesMinor);
}

/** `clampDishMinor` for a typed decimal string (the dish price field holds text, not a number). */
export function clampDishInputMinor(
  rawAmount: string,
  totalMinor: number,
  alcoholMinor: number,
  otherDishesMinor: number,
  minorUnits: number,
): number {
  return clampDishMinor(
    toMinorUnits(rawAmount, minorUnits),
    totalMinor,
    alcoholMinor,
    otherDishesMinor,
  );
}
