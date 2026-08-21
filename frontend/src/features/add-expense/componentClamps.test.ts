// componentClamps.test.ts — the executable spec for the component clamps (Ф2 test mandate 3:
// «Клампы: алкоголь + блюда ≤ чека»).
//
// The bill splits into three components: общая еда, алкоголь, отдельные блюда. The brief bounds two of
// them by the bill — §5 «Блюда + алкоголь ≤ суммы чека (кламп)», §6 «Сумма ограничена остатком чека» —
// and the third is whatever is left over.
//
// These clamps are a CLIENT-SIDE GUARD RAIL, not a decision: the server's engine enforces the same
// bound and answers an over-claim with PERSONAL_EXCEEDS_TOTAL / ALCOHOL_EXCEEDS_TOTAL. What the tests
// below pin is that a person cannot TYPE a number the server would reject, and that `sharedFoodMinor`
// — the client «ориентир» only — never goes negative and never reports money the bill does not hold.
//
// That promise has two halves. The clamps bound a component as it is typed; `reconcileComponents`
// re-applies the bound when the TOTAL itself is edited downward afterwards — the sequence in which
// every single input was legal when it was made and the resulting payload is still rejectable.
//
// Every assertion is in INTEGER MINOR UNITS (cents), never float. The numbers are the Greek-trip
// fixture from the artboards, so the mockups double as the fixture: чек €186.40 = 18640, алкоголь
// €54.00 = 5400, блюдо Юли €24.40 = 2440, общая еда €108.00 = 10800.

import { describe, expect, it } from "vitest";

import {
  clampAlcoholInputMinor,
  clampAlcoholMinor,
  clampDishInputMinor,
  clampDishMinor,
  reconcileComponents,
  sharedFoodMinor,
  sumDishesMinor,
} from "./componentClamps";

const MINOR = 2; // EUR — two minor units (cents). Data-driven elsewhere; fixed here for the spec.

const TOTAL = 18640; // €186.40 — сумма по чеку
const ALCOHOL = 5400; // €54.00 — алкоголь на двоих
const DISH = 2440; // €24.40 — отдельное блюдо Юли
const SHARED_FOOD = 10800; // €108.00 — общая еда на пятерых

describe("sharedFoodMinor — the leftover, for the client «ориентир» only", () => {
  it("the Greek fixture reconciles: 18640 − 5400 − 2440 = 10800", () => {
    expect(sharedFoodMinor(TOTAL, ALCOHOL, DISH)).toBe(SHARED_FOOD);
    // …and the three components put the bill back together exactly (integer, no lost cent).
    expect(SHARED_FOOD + ALCOHOL + DISH).toBe(TOTAL);
  });

  it("without a dish it is the Ш3 bill: 18640 − 5400 = 13240 (€132.40 на шестерых)", () => {
    expect(sharedFoodMinor(TOTAL, ALCOHOL, 0)).toBe(13240);
  });

  it("with neither alcohol nor dishes the whole bill is shared food", () => {
    expect(sharedFoodMinor(TOTAL, 0, 0)).toBe(TOTAL);
  });

  it("is exactly 0 when alcohol + dishes consume the whole bill", () => {
    expect(sharedFoodMinor(TOTAL, 16200, DISH)).toBe(0);
  });

  it("NEVER goes negative when the inputs would overshoot the bill", () => {
    // Un-clamped inputs (hydrated state, a total edited down after the fact) must not print
    // «еда −€64.00» — the remainder floors at 0 and the server stays the authority.
    expect(sharedFoodMinor(TOTAL, 15000, 10000)).toBe(0);
    expect(sharedFoodMinor(0, ALCOHOL, DISH)).toBe(0);
    expect(sharedFoodMinor(TOTAL, TOTAL + 1, 0)).toBe(0);
  });

  it("a negative component is read as a 0 claim, never as extra headroom", () => {
    expect(sharedFoodMinor(TOTAL, -100, DISH)).toBe(TOTAL - DISH);
    expect(sharedFoodMinor(TOTAL, ALCOHOL, -100)).toBe(TOTAL - ALCOHOL);
  });
});

describe("clampAlcoholMinor — «Сумма ограничена остатком чека» (Ф2 §6)", () => {
  it("caps alcohol at total − dishes: 18640 − 2440 = 16200 on the Greek bill", () => {
    expect(clampAlcoholMinor(30000, TOTAL, DISH)).toBe(16200);
  });

  it("lets an in-bounds amount through untouched", () => {
    expect(clampAlcoholMinor(ALCOHOL, TOTAL, DISH)).toBe(ALCOHOL);
  });

  it("allows exactly the cap (the bound is inclusive)", () => {
    expect(clampAlcoholMinor(16200, TOTAL, DISH)).toBe(16200);
  });

  it("caps at the whole bill when there are no dishes", () => {
    expect(clampAlcoholMinor(30000, TOTAL, 0)).toBe(TOTAL);
  });

  it("floors at 0 for a negative raw input", () => {
    expect(clampAlcoholMinor(-1, TOTAL, DISH)).toBe(0);
    expect(clampAlcoholMinor(-30000, TOTAL, DISH)).toBe(0);
  });

  it("floors at 0 when the dishes already claim the whole bill", () => {
    expect(clampAlcoholMinor(ALCOHOL, TOTAL, TOTAL)).toBe(0);
    // Dishes overshooting the bill must not produce a NEGATIVE cap.
    expect(clampAlcoholMinor(ALCOHOL, TOTAL, 30000)).toBe(0);
  });

  it("floors at 0 on an empty bill (nothing typed yet → nothing claimable)", () => {
    expect(clampAlcoholMinor(ALCOHOL, 0, 0)).toBe(0);
  });
});

describe("clampDishMinor — «Блюда + алкоголь ≤ суммы чека» (Ф2 §5)", () => {
  it("caps a dish at total − alcohol − otherDishes", () => {
    // Only alcohol claimed: 18640 − 5400 = 13240.
    expect(clampDishMinor(30000, TOTAL, ALCOHOL, 0)).toBe(13240);
    // Plus a second dish of €20.00: 18640 − 5400 − 2000 = 11240.
    expect(clampDishMinor(30000, TOTAL, ALCOHOL, 2000)).toBe(11240);
  });

  it("lets Юля's €24.40 through untouched", () => {
    expect(clampDishMinor(DISH, TOTAL, ALCOHOL, 0)).toBe(DISH);
  });

  it("allows exactly the cap (the bound is inclusive)", () => {
    expect(clampDishMinor(13240, TOTAL, ALCOHOL, 0)).toBe(13240);
  });

  it("does not clamp a row against itself — `otherDishesMinor` EXCLUDES the row being edited", () => {
    // The caller contract, pinned where it can actually break. Two dish rows and a big alcohol
    // claim, so the edited row sits near its cap: the bill leaves 18640 − 13000 − 2000 = 3640 for
    // Юля's row. `otherDishesMinor` is built from the OTHER rows only.
    const rows = ["24.40", "20.00"];
    const bigAlcohol = 13000;
    const otherThanFirst = sumDishesMinor(rows.slice(1), MINOR);
    expect(otherThanFirst).toBe(2000);

    // Re-clamping the row against its own current state is IDEMPOTENT — the number the user typed
    // comes back unchanged, keystroke after keystroke.
    const typed = clampDishInputMinor(rows[0], TOTAL, bigAlcohol, otherThanFirst, MINOR);
    expect(typed).toBe(DISH);
    expect(clampDishMinor(typed, TOTAL, bigAlcohol, otherThanFirst)).toBe(DISH);

    // …and the row can still grow into the whole remaining headroom — 3640, not 3640 − its own value.
    expect(clampDishMinor(30000, TOTAL, bigAlcohol, otherThanFirst)).toBe(3640);

    // The integration bug this pins: passing the sum of ALL rows (the edited one included) makes the
    // field ratchet DOWN on every keystroke — 2440 → 1200 → … , money the user typed disappearing.
    const allRowsIncludingEdited = sumDishesMinor(rows, MINOR);
    expect(allRowsIncludingEdited).toBe(4440);
    expect(clampDishMinor(DISH, TOTAL, bigAlcohol, allRowsIncludingEdited)).toBe(1200);
  });

  it("floors at 0 for a negative raw input", () => {
    expect(clampDishMinor(-1, TOTAL, ALCOHOL, 0)).toBe(0);
  });

  it("floors at 0 when alcohol + the other dishes already consume the bill", () => {
    expect(clampDishMinor(DISH, TOTAL, 16200, DISH)).toBe(0);
    expect(clampDishMinor(DISH, TOTAL, TOTAL, 0)).toBe(0);
    expect(clampDishMinor(DISH, TOTAL, 30000, 0)).toBe(0);
  });

  it("floors at 0 on an empty bill", () => {
    expect(clampDishMinor(DISH, 0, 0, 0)).toBe(0);
  });
});

describe("the invariant the server also enforces: alcohol + dishes ≤ total", () => {
  it("holds for every combination of over-typed inputs, in BOTH clamp orders", () => {
    const raws = [-5000, 0, 1, 2440, 13240, 18640, 30000];
    for (const rawAlcohol of raws) {
      for (const rawDish of raws) {
        // Order A — the dish was typed first, so alcohol clamps against the dish.
        const dishFirst = clampDishMinor(rawDish, TOTAL, 0, 0);
        const alcoholSecond = clampAlcoholMinor(rawAlcohol, TOTAL, dishFirst);

        // Order B — the ALCOHOL was typed first, so the dish clamps against the alcohol. This is
        // the branch the matrix used to claim it covered while passing `alcoholMinor: 0` on every
        // single iteration, i.e. never running it at all.
        const alcoholFirst = clampAlcoholMinor(rawAlcohol, TOTAL, 0);
        const dishSecond = clampDishMinor(rawDish, TOTAL, alcoholFirst, 0);

        const orders: ReadonlyArray<readonly [number, number]> = [
          [alcoholSecond, dishFirst],
          [alcoholFirst, dishSecond],
        ];
        for (const [alcohol, dish] of orders) {
          expect(alcohol).toBeGreaterThanOrEqual(0);
          expect(dish).toBeGreaterThanOrEqual(0);
          expect(alcohol + dish).toBeLessThanOrEqual(TOTAL);
          // …and the leftover shown to the user is exactly the rest of the bill.
          expect(sharedFoodMinor(TOTAL, alcohol, dish)).toBe(TOTAL - alcohol - dish);
        }
      }
    }
  });
});

describe("reconcileComponents — the bound re-applied when the TOTAL itself is edited", () => {
  it("changes nothing while the new, smaller total still holds every component", () => {
    // 186.40 → 100.00 with алкоголь 54.00 + блюдо 24.40 = 78.40 claimed: everything still fits.
    expect(reconcileComponents(10000, ALCOHOL, [DISH])).toEqual({
      alcoholMinor: ALCOHOL,
      dishesMinor: [DISH],
      changed: false,
      lowered: [],
    });
    // The Greek fixture at its own total is likewise untouched.
    expect(reconcileComponents(TOTAL, ALCOHOL, [DISH])).toEqual({
      alcoholMinor: ALCOHOL,
      dishesMinor: [DISH],
      changed: false,
      lowered: [],
    });
  });

  it("ALCOHOL absorbs the whole shortfall — a named person's dish is never touched first", () => {
    // The reachable sequence, every input legal when it was made: чек «186.40» → алкоголь «54.00» →
    // блюдо Юли «24.40» → the user corrects the total to «30.00». Юля keeps her €24.40; the single
    // aggregate the user retypes in one field gives up the 4840 shortfall: 5400 → 560.
    const reconciled = reconcileComponents(3000, ALCOHOL, [DISH]);
    expect(reconciled).toEqual({
      alcoholMinor: 560,
      dishesMinor: [DISH],
      // …and it SAYS SO, so F4 can tell the user «алкоголь уменьшен до €5.60» instead of just
      // rewriting the field under their hands.
      changed: true,
      lowered: [{ kind: "alcohol", index: null, fromMinor: ALCOHOL, toMinor: 560 }],
    });

    // Before this existed the state was 5400 + 2440 on a 3000 bill: the mint strip read «еда €0.00 …
    // + алкоголь €54.00» on a €30.00 bill and submit earned an ALCOHOL_EXCEEDS_TOTAL.
    expect(ALCOHOL + DISH).toBeGreaterThan(3000);
    expect(sharedFoodMinor(3000, ALCOHOL, DISH)).toBe(0); // the floor hid the overshoot
    // After it, the three components put the bill back together exactly.
    expect(reconciled.alcoholMinor + reconciled.dishesMinor[0]).toBe(3000);
    expect(sharedFoodMinor(3000, reconciled.alcoholMinor, reconciled.dishesMinor[0])).toBe(0);
  });

  it("alcohol goes to 0 and the LAST dish absorbs the rest", () => {
    // total 3000; alcohol 5400 + dishes [2440, 2000] = 9840 → shortfall 6840. Alcohol gives all it
    // has (5400) and the remaining 1440 comes off the row added LAST; Юля's row is untouched.
    expect(reconcileComponents(3000, ALCOHOL, [DISH, 2000])).toEqual({
      alcoholMinor: 0,
      dishesMinor: [DISH, 560],
      changed: true,
      // Both movers named, alcohol first then the dish rows in ascending index order — and Юля's
      // row (index 0) is absent from the report because it genuinely did not move.
      lowered: [
        { kind: "alcohol", index: null, fromMinor: ALCOHOL, toMinor: 0 },
        { kind: "dish", index: 1, fromMinor: 2000, toMinor: 560 },
      ],
    });
  });

  it("several dishes shrink in REVERSE order — the earliest row is the last to yield", () => {
    // total 3000; no alcohol; dishes [2440, 2000, 1000] = 5440 → shortfall 2440. The last row empties
    // (1000), the middle row gives the remaining 1440 (2000 → 560), the first row keeps its 2440.
    expect(reconcileComponents(3000, 0, [DISH, 2000, 1000])).toEqual({
      alcoholMinor: 0,
      dishesMinor: [DISH, 560, 0],
      changed: true,
      // Reported in ASCENDING index order even though row 2 yielded before row 1 — a reading order
      // for the copy, not a replay of the algorithm. Alcohol was 0 and stayed 0: not a move.
      lowered: [
        { kind: "dish", index: 1, fromMinor: 2000, toMinor: 560 },
        { kind: "dish", index: 2, fromMinor: 1000, toMinor: 0 },
      ],
    });
  });

  it("a total cleared to 0 zeroes every component — an empty bill holds nothing", () => {
    expect(reconcileComponents(0, ALCOHOL, [DISH, 2000])).toEqual({
      alcoholMinor: 0,
      dishesMinor: [0, 0],
      // Three fields wiped at once. This is the loudest case and it must not be the quietest.
      changed: true,
      lowered: [
        { kind: "alcohol", index: null, fromMinor: ALCOHOL, toMinor: 0 },
        { kind: "dish", index: 0, fromMinor: DISH, toMinor: 0 },
        { kind: "dish", index: 1, fromMinor: 2000, toMinor: 0 },
      ],
    });
  });

  it("normalises a negative component to a 0 claim rather than extra headroom", () => {
    expect(reconcileComponents(TOTAL, -5000, [DISH])).toEqual({
      alcoholMinor: 0,
      dishesMinor: [DISH],
      // A negative that becomes 0 is money vanishing from a field too — reported like any move.
      changed: true,
      lowered: [{ kind: "alcohol", index: null, fromMinor: -5000, toMinor: 0 }],
    });
    expect(reconcileComponents(TOTAL, ALCOHOL, [-100, DISH])).toEqual({
      alcoholMinor: ALCOHOL,
      dishesMinor: [0, DISH],
      changed: true,
      lowered: [{ kind: "dish", index: 0, fromMinor: -100, toMinor: 0 }],
    });
  });

  it("handles a bill with no dish rows at all", () => {
    expect(reconcileComponents(3000, ALCOHOL, [])).toEqual({
      alcoholMinor: 3000,
      dishesMinor: [],
      changed: true,
      lowered: [{ kind: "alcohol", index: null, fromMinor: ALCOHOL, toMinor: 3000 }],
    });
    expect(reconcileComponents(TOTAL, ALCOHOL, [])).toEqual({
      alcoholMinor: ALCOHOL,
      dishesMinor: [],
      changed: false,
      lowered: [],
    });
  });

  it("a NaN component is not reported as a move (it never claimed anything)", () => {
    // `asMinor(NaN)` is 0 and `asClaim(NaN)` is 0, so nothing moved — the report must not invent
    // «алкоголь уменьшен до €0.00» out of a value that was never a number.
    expect(reconcileComponents(TOTAL, Number.NaN, [DISH])).toEqual({
      alcoholMinor: 0,
      dishesMinor: [DISH],
      changed: false,
      lowered: [],
    });
  });

  it("over every combination: components fit the new total, no row ever GROWS, all integers", () => {
    const totals = [0, 1, 3000, 7840, 18640, 30000];
    const alcohols = [-5000, 0, 560, ALCOHOL, 30000];
    const dishSets: ReadonlyArray<readonly number[]> = [[], [DISH], [DISH, 2000], [DISH, 2000, 1000]];

    for (const total of totals) {
      for (const alcohol of alcohols) {
        for (const dishes of dishSets) {
          const reconciled = reconcileComponents(total, alcohol, dishes);
          const dishTotal = reconciled.dishesMinor.reduce<number>((acc, row) => acc + row, 0);

          expect(reconciled.alcoholMinor + dishTotal).toBeLessThanOrEqual(total);
          expect(reconciled.alcoholMinor).toBeGreaterThanOrEqual(0);
          expect(reconciled.alcoholMinor).toBeLessThanOrEqual(alcohol > 0 ? alcohol : 0);
          expect(reconciled.dishesMinor).toHaveLength(dishes.length);
          reconciled.dishesMinor.forEach((row, index) => {
            const before = dishes[index];
            expect(row).toBeGreaterThanOrEqual(0);
            expect(row).toBeLessThanOrEqual(before > 0 ? before : 0);
            expect(Number.isInteger(row)).toBe(true);
          });
          expect(Number.isInteger(reconciled.alcoholMinor)).toBe(true);
          // Nothing the user can now type is rejectable: the leftover is a real, non-negative rest.
          expect(sharedFoodMinor(total, reconciled.alcoholMinor, dishTotal)).toBe(
            total > 0 ? total - reconciled.alcoholMinor - dishTotal : 0,
          );

          // THE SIGNAL IS EXACTLY THE TRUTH — over every one of these states. `changed` is true iff
          // something actually differs from what was passed in, and `lowered` names precisely the
          // components that differ, with their real before/after values.
          const movedAlcohol = reconciled.alcoholMinor !== Math.trunc(alcohol);
          const movedDishes = dishes
            .map((row, index) => ({ index, before: Math.trunc(row) }))
            .filter(({ index, before }) => reconciled.dishesMinor[index] !== before);

          expect(reconciled.changed).toBe(movedAlcohol || movedDishes.length > 0);
          expect(reconciled.changed).toBe(reconciled.lowered.length > 0);
          expect(reconciled.lowered).toEqual([
            ...(movedAlcohol
              ? [{
                  kind: "alcohol",
                  index: null,
                  fromMinor: Math.trunc(alcohol),
                  toMinor: reconciled.alcoholMinor,
                }]
              : []),
            ...movedDishes.map(({ index, before }) => ({
              kind: "dish",
              index,
              fromMinor: before,
              toMinor: reconciled.dishesMinor[index],
            })),
          ]);
          // A reported move never invents a rise above what that field CLAIMED on the bill.
          for (const move of reconciled.lowered) {
            expect(move.toMinor).toBeLessThanOrEqual(move.fromMinor > 0 ? move.fromMinor : 0);
          }
        }
      }
    }
  });
});

describe("reconcileComponents — the signal is the only way the caller learns money moved", () => {
  // The ethos this closes: the ledger is soft-delete, append-only audit, actor + reason on every
  // edit — and this one client seam used to rewrite «алкоголь 54.00» into «5.60» and return a shape
  // indistinguishable from a call where nothing happened.

  it("is FALSE on a genuine no-op, so the caller shows nothing", () => {
    const untouched = reconcileComponents(TOTAL, ALCOHOL, [DISH, 2000]);
    expect(untouched.changed).toBe(false);
    expect(untouched.lowered).toEqual([]);
    // …and the values really are the ones handed in.
    expect(untouched.alcoholMinor).toBe(ALCOHOL);
    expect(untouched.dishesMinor).toEqual([DISH, 2000]);
  });

  it("is FALSE when the total GROWS — a bigger bill never shrinks anything", () => {
    const grown = reconcileComponents(30000, ALCOHOL, [DISH]);
    expect(grown.changed).toBe(false);
    expect(grown.lowered).toEqual([]);
  });

  it("carries enough detail to write the copy: «алкоголь уменьшен до €5.60»", () => {
    const { lowered } = reconcileComponents(3000, ALCOHOL, [DISH]);
    expect(lowered).toHaveLength(1);
    const [move] = lowered;
    expect(move.kind).toBe("alcohol");
    expect(move.index).toBeNull();
    expect(move.fromMinor).toBe(5400); // €54.00 — what the user typed
    expect(move.toMinor).toBe(560); // €5.60 — what is in the field now
  });

  it("names the dish ROW that moved by index, so the copy can use its person's name", () => {
    // dishes [Юля 24.40, второе блюдо 20.00] on a 30.00 bill with no alcohol: only the last row
    // yields. F4 looks the title up by `index` — «Отдельно: …» — and reports that row alone.
    const { lowered } = reconcileComponents(3000, 0, [DISH, 2000]);
    expect(lowered).toEqual([{ kind: "dish", index: 1, fromMinor: 2000, toMinor: 560 }]);
    expect(lowered[0].index).toBe(1); // NOT the row Юля owns
  });

  it("reports every mover when several yield at once, and only the movers", () => {
    const { lowered, changed } = reconcileComponents(3000, ALCOHOL, [DISH, 2000, 1000]);
    expect(changed).toBe(true);
    // total 3000; claimed 5400 + 2440 + 2000 + 1000 = 10840 → shortfall 7840. Alcohol gives 5400,
    // the last row gives 1000, the middle row gives the remaining 1440 (2000 → 560). Юля untouched.
    expect(lowered).toEqual([
      { kind: "alcohol", index: null, fromMinor: ALCOHOL, toMinor: 0 },
      { kind: "dish", index: 1, fromMinor: 2000, toMinor: 560 },
      { kind: "dish", index: 2, fromMinor: 1000, toMinor: 0 },
    ]);
    // Юля's row is not in the report BECAUSE it is not in the diff.
    expect(lowered.some((m) => m.index === 0)).toBe(false);
  });

  it("does not change the arithmetic it now reports on", () => {
    // The values are exactly what the pre-signal module returned; only the shape grew.
    const { alcoholMinor, dishesMinor } = reconcileComponents(3000, ALCOHOL, [DISH, 2000]);
    expect(alcoholMinor).toBe(0);
    expect(dishesMinor).toEqual([DISH, 560]);
  });
});

describe("INTEGER minor units — no float anywhere in the clamp path", () => {
  it("sums typed dish rows in integer cents (0.10 + 0.20 = 30, not 0.30000000000000004)", () => {
    expect(sumDishesMinor(["0.10", "0.20"], MINOR)).toBe(30);
  });

  it("sums many dish rows without drift (0.01 × 100 = 100 cents)", () => {
    expect(sumDishesMinor(Array.from({ length: 100 }, () => "0.01"), MINOR)).toBe(100);
  });

  it("reads a blank dish row as 0, never NaN", () => {
    expect(sumDishesMinor(["24.40", "", "  "], MINOR)).toBe(DISH);
  });

  it("accepts a comma decimal separator, like the tally does («24,40» → 2440)", () => {
    expect(clampDishInputMinor("24,40", TOTAL, ALCOHOL, 0, MINOR)).toBe(DISH);
    expect(clampAlcoholInputMinor("54,00", TOTAL, DISH, MINOR)).toBe(ALCOHOL);
  });

  it("clamps a typed over-claim: «300.00» alcohol on the Greek bill → 16200", () => {
    expect(clampAlcoholInputMinor("300.00", TOTAL, DISH, MINOR)).toBe(16200);
    expect(clampDishInputMinor("300.00", TOTAL, ALCOHOL, 0, MINOR)).toBe(13240);
  });

  it("respects data-driven minor units — the per-trip scale, never a hardcoded 2", () => {
    // The pin has to be an UNCLAMPED value: two over-claims both landing on the same ceiling would
    // pass even if the module ignored `minorUnits` entirely. «400» in a 0-minor currency (JPY-like)
    // is 400 units — parsed with a hardcoded 2 it would be 40000 and clamp to the 1000-unit bill.
    expect(clampAlcoholInputMinor("400", 1000, 0, 0)).toBe(400);
    expect(clampDishInputMinor("400", 1000, 0, 0, 0)).toBe(400);
    expect(sumDishesMinor(["400"], 0)).toBe(400);

    // …and a 3-minor currency (BHD-like) scales by 1000: «0.400» is 400 minor units, not 40.
    expect(clampAlcoholInputMinor("0.400", 1000, 0, 3)).toBe(400);
    expect(sumDishesMinor(["0.400"], 3)).toBe(400);

    // The ceiling still holds, in whatever units the trip uses.
    expect(clampAlcoholInputMinor("5000", 1000, 0, 0)).toBe(1000);
  });

  it("always returns an integer count of minor units", () => {
    const results = [
      clampAlcoholMinor(30000, TOTAL, DISH),
      clampDishMinor(30000, TOTAL, ALCOHOL, 0),
      sharedFoodMinor(TOTAL, ALCOHOL, DISH),
      clampAlcoholInputMinor("54.005", TOTAL, DISH, MINOR),
      sumDishesMinor(["24.409"], MINOR),
    ];
    for (const value of results) expect(Number.isInteger(value)).toBe(true);
  });

  it("a non-finite value is treated as 0, never as NaN leaking into the money path", () => {
    expect(clampAlcoholMinor(Number.NaN, TOTAL, DISH)).toBe(0);
    expect(clampDishMinor(Number.NaN, TOTAL, ALCOHOL, 0)).toBe(0);
    expect(sharedFoodMinor(TOTAL, Number.NaN, DISH)).toBe(TOTAL - DISH);
    expect(sharedFoodMinor(Number.NaN, ALCOHOL, DISH)).toBe(0);
  });
});
