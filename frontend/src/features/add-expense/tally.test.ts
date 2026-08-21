// tally.test.ts — the executable spec for the live tally echo (RED first).
//
// THE TALLY IS THE ONLY ARITHMETIC IN THE ENTIRE add-expense FEATURE (CLAUDE.md §5 sole exception,
// design-manual "Gotchas"). It is a literal sum of the user's OWN typed payer amounts vs the typed
// total — for instant "paid / remaining / over" feedback — re-validated server-side on submit. It
// must be computed in INTEGER MINOR UNITS (parse each decimal string to integer cents, sum/subtract
// integers, classify), NEVER in float, so that 0.1 + 0.2 style inputs never drift (the classic
// floating-point money bug). It produces:
//   - status: "exact" (remaining minor units === 0), "under" (remaining > 0), "over" (remaining < 0)
//   - paidMinor / totalMinor / remainingMinor — integer minor units (display formats from the trip
//     currency elsewhere; the tally returns the integers + the classification only).

import { describe, expect, it } from "vitest";

import {
  counterState,
  counterStateFor,
  paidForState,
  primaryClaimMinor,
  shouldOfferLevelUp,
  totalPaidMinor,
} from "./payerBalance";
import { computeTally, toMinorUnits } from "./tally";

const MINOR = 2; // EUR — two minor units (cents). Data-driven elsewhere; fixed here for the spec.

describe("computeTally — exact / under / over (the ONLY client arithmetic)", () => {
  it("a single payer covering the full total is EXACT (remaining 0)", () => {
    const t = computeTally("186.40", [{ amount: "186.40" }], MINOR);
    expect(t.status).toBe("exact");
    expect(t.remainingMinor).toBe(0);
    expect(t.paidMinor).toBe(18640);
    expect(t.totalMinor).toBe(18640);
  });

  it("Σ payers LESS THAN total is UNDER (positive remaining)", () => {
    const t = computeTally("186.40", [{ amount: "100.00" }], MINOR);
    expect(t.status).toBe("under");
    expect(t.remainingMinor).toBe(8640); // 186.40 − 100.00 = 86.40 → 8640 cents
  });

  it("Σ payers GREATER THAN total is OVER (negative remaining)", () => {
    const t = computeTally("186.40", [{ amount: "200.00" }], MINOR);
    expect(t.status).toBe("over");
    expect(t.remainingMinor).toBe(-1360); // 186.40 − 200.00 = −13.60 → −1360 cents
  });

  it("multiple payers summing EXACTLY to the total is EXACT", () => {
    const t = computeTally("186.40", [{ amount: "124.26" }, { amount: "62.14" }], MINOR);
    expect(t.status).toBe("exact");
    expect(t.paidMinor).toBe(18640);
    expect(t.remainingMinor).toBe(0);
  });

  it("an empty / blank payer amount counts as 0 (so an empty split reads UNDER, never NaN)", () => {
    const t = computeTally("50.00", [{ amount: "" }, { amount: "0.00" }], MINOR);
    expect(t.status).toBe("under");
    expect(t.paidMinor).toBe(0);
    expect(t.remainingMinor).toBe(5000);
  });
});

describe("computeTally — INTEGER minor-unit arithmetic (no float drift)", () => {
  it("0.1 + 0.2 against 0.30 is EXACT (float 0.1+0.2 = 0.30000000000000004 would NOT be)", () => {
    // The canonical floating-point trap: in float, 0.1 + 0.2 !== 0.3. Integer cents make it exact.
    const t = computeTally("0.30", [{ amount: "0.10" }, { amount: "0.20" }], MINOR);
    expect(t.paidMinor).toBe(30); // 10 + 20 cents, integer-exact
    expect(t.remainingMinor).toBe(0);
    expect(t.status).toBe("exact");
  });

  it("accumulates many small amounts without drift (0.01 × 100 === 1.00)", () => {
    const payers = Array.from({ length: 100 }, () => ({ amount: "0.01" }));
    const t = computeTally("1.00", payers, MINOR);
    expect(t.paidMinor).toBe(100); // 100 × 1 cent
    expect(t.remainingMinor).toBe(0);
    expect(t.status).toBe("exact");
  });

  it("a comped €0.00 bill with a €0.00 payer is EXACT (0 minor remaining)", () => {
    const t = computeTally("0.00", [{ amount: "0.00" }], MINOR);
    expect(t.status).toBe("exact");
    expect(t.totalMinor).toBe(0);
    expect(t.remainingMinor).toBe(0);
  });

  it("respects data-driven minor units (a 0-minor currency parses whole units)", () => {
    // JPY-like: 0 minor units. "1000" total, one payer "1000" → exact, 1000 minor (= whole) units.
    const t = computeTally("1000", [{ amount: "1000" }], 0);
    expect(t.totalMinor).toBe(1000);
    expect(t.paidMinor).toBe(1000);
    expect(t.status).toBe("exact");
  });
});

// --------------------------------------------------------------------------- //
// A negative payer row is a 0 CLAIM here too — the tally and payerBalance agree — AND IT IS NEVER
// MINT.
//
// These two modules both drive the payment counter, and they used to disagree about the same
// three rows: `computeTally` summed SIGNED while `totalPaidMinor` floored each claim. Whichever
// one the page wired up, the other module's spec was false on screen for the entire typing
// session (`isValidMoney` rejects a negative only at SUBMIT and is not consulted by the echo).
//
// Flooring both sums made them agree — on the WRONG answer. Floored, those three rows add up to
// the bill exactly, so the counter read "exact" and painted «сходится» on a form submit refuses:
// audit finding 15's false green («зелёный не загорается на 0=0») reached from the other side. The
// sum stays floored, because that arithmetic is honest; what it may not do is call itself
// reconciled. Both modules now carry the verdict alongside the sum and report "invalid".
// --------------------------------------------------------------------------- //
describe("computeTally — a negative payer row claims 0, and agrees with payerBalance", () => {
  const MINOR_EUR = 2;
  const BILL = "186.40";
  const NEGATIVE_ROWS = [{ amount: "100.00" }, { amount: "86.40" }, { amount: "-50.00" }];

  it("a pasted «-50.00» row does not lower the tally into a false «осталось»", () => {
    // The minus is typeable (several Android decimal keyboards) and always pasteable.
    expect(toMinorUnits("-50.00", MINOR_EUR)).toBe(-5000);

    const t = computeTally(BILL, NEGATIVE_ROWS, MINOR_EUR);
    // Summed signed this read 13640 / "under" — a yellow «осталось €50.00» out of nothing.
    expect(t.paidMinor).toBe(18640);
    expect(t.remainingMinor).toBe(0);
  });

  it("…and does not raise it into a false «сходится» either — the mint state is unreachable", () => {
    const t = computeTally(BILL, NEGATIVE_ROWS, MINOR_EUR);
    // The floored arithmetic DOES add up to the bill. That is not the same as reconciling.
    expect(t.paidMinor).toBe(t.totalMinor);
    expect(t.remainingMinor).toBe(0);
    // The counter must not go mint, and the page must not mark step G done, on a form
    // `isValidMoney` will refuse to submit while the row still says «-50.00».
    expect(t.reconcilable).toBe(false);
    expect(t.status).not.toBe("exact");
    expect(t.status).toBe("invalid");
  });

  it("the same false green is unreachable on the payerBalance path, on the same rows", () => {
    // payerBalance sees the same three rows as primary 100.00 + co-payers [86.40, −50.00].
    const paid = totalPaidMinor(
      toMinorUnits("100.00", MINOR_EUR),
      [toMinorUnits("86.40", MINOR_EUR), toMinorUnits("-50.00", MINOR_EUR)],
    );
    expect(paid.minor).toBe(18640);
    expect(paid.reconcilable).toBe(false);
    expect(counterState(toMinorUnits(BILL, MINOR_EUR), paid)).not.toBe("exact");
    expect(counterState(toMinorUnits(BILL, MINOR_EUR), paid)).toBe("invalid");
  });

  it("reports the SAME paid total as payerBalance.totalPaidMinor on those same rows", () => {
    const t = computeTally(BILL, NEGATIVE_ROWS, MINOR_EUR);

    const paid = totalPaidMinor(
      toMinorUnits("100.00", MINOR_EUR),
      [toMinorUnits("86.40", MINOR_EUR), toMinorUnits("-50.00", MINOR_EUR)],
    );

    expect(t.paidMinor).toBe(paid.minor);
    expect(t.reconcilable).toBe(paid.reconcilable);
    // …and therefore the two counters classify the bill identically, not one «сходится» and one
    // «осталось €50.00» — and neither of them mint.
    expect(counterState(t.totalMinor, paid)).toBe(t.status);
    expect(t.status).toBe("invalid");
  });

  it("agrees with payerBalance across a sweep of rows, negative ones included", () => {
    // «186.40» IS IN THIS LIST ON PURPOSE. Without it no pair in the sweep could reach
    // `remaining === 0` WHILE a row was negative — a negative floors to 0, so the other row has to
    // carry the whole bill on its own — and the `!reconcilable` guard below, the one this sweep
    // exists for, never executed once in 64 combinations. It advertised the fix and pinned nothing.
    const amounts = ["-50.00", "-0.01", "", "0.00", "0.01", "86.40", "100.00", "186.40", "300.00"];
    // The state the guard is about, counted rather than assumed: floored rows that DO add up to the
    // bill with a negative still on screen. That is the only shape in which the false green was
    // reachable, so a sweep that never lands on it cannot claim to have closed it.
    let flooredButAddingUp = 0;

    for (const primary of amounts) {
      for (const co of amounts) {
        const t = computeTally(BILL, [{ amount: primary }, { amount: co }], MINOR_EUR);
        const paid = totalPaidMinor(
          toMinorUnits(primary, MINOR_EUR),
          [toMinorUnits(co, MINOR_EUR)],
        );
        expect(t.paidMinor).toBe(paid.minor);
        expect(t.reconcilable).toBe(paid.reconcilable);
        // The classifications line up too (the tally has no "neutral"; the bill here is real).
        expect(t.status).toBe(counterState(t.totalMinor, paid));
        // And wherever a row was negative, neither module reports the mint state.
        if (!t.reconcilable) {
          expect(t.status).not.toBe("exact");
          if (t.remainingMinor === 0) {
            // «сходится» is exactly what this would have said. It says "invalid" instead.
            expect(t.status).toBe("invalid");
            expect(counterState(t.totalMinor, paid)).toBe("invalid");
            flooredButAddingUp += 1;
          }
        }
      }
    }

    // ("-50.00", "186.40") and ("-0.01", "186.40") and both mirror images: four combinations that
    // add up to €186.40 on the nose with a negative row on screen. If this is ever 0 again, the
    // sweep has stopped covering the state it was written for.
    expect(flooredButAddingUp).toBe(4);
  });
});

// --------------------------------------------------------------------------- //
// THE SAME AGREEMENT, ONE LEVEL UP — over a whole PAYER STATE rather than a     //
// loose primary. This is where the last false green lived: the counter and      //
// `shouldOfferLevelUp` reached `totalPaidMinor` through `resolvePrimaryMinor`,  //
// which FLOORS, so a FROZEN primary holding «-50.00» arrived as a perfectly     //
// usable 0. The bill read "exact", went mint and offered no «Выровнять», while  //
// `computeTally` over the very same rows read "invalid". `primaryClaimMinor`    //
// keeps the sign, and `counterStateFor` is what the two now agree through.      //
//                                                                              //
// The property, over {frozen, unfrozen} × {negative primary, negative co-payer, //
// clean}: the tally of the rows AS DISPLAYED and the state-level counter return //
// the same verdict, and «Выровнять» is offered exactly when that verdict is not //
// «сходится».                                                                   //
// --------------------------------------------------------------------------- //
describe("computeTally agrees with the STATE-level counter, frozen primary included", () => {
  const MINOR_EUR = 2;

  /**
   * Integer minor units → the decimal string the field would hold. Integer string math, never
   * `minor / 100` (that is the float trap the whole module exists to avoid); the sweep round-trips
   * every string it builds back through `toMinorUnits`, so this helper cannot quietly lie.
   */
  const asText = (minor: number): string => {
    const sign = minor < 0 ? "-" : "";
    const digits = String(Math.abs(minor)).padStart(MINOR_EUR + 1, "0");
    const cut = digits.length - MINOR_EUR;
    return `${sign}${digits.slice(0, cut)}.${digits.slice(cut)}`;
  };

  it("the text helper is exact both ways — no float on the way in or out", () => {
    for (const minor of [0, 1, -1, 99, 100, 5000, -5000, 8640, 18640, 30000]) {
      expect(toMinorUnits(asText(minor), MINOR_EUR)).toBe(minor);
    }
    expect(asText(-5000)).toBe("-50.00");
    expect(asText(1)).toBe("0.01");
    expect(asText(18640)).toBe("186.40");
  });

  it("returns the same verdict on every {frozen, unfrozen} × {negative, clean} combination", () => {
    const totals = [1, 8640, 13640, 18640, 30000];
    const primaries = [-5000, -1, 0, 1, 8640, 10000, 18640];
    const rowSets: ReadonlyArray<readonly number[]> = [
      [],
      [0],
      [1],
      [8640],
      [18640],
      [-5000],
      [-5000, 8640],
      [-5000, 18640],
      [8640, 5000],
    ];

    // The four corners this property is about, counted so the sweep cannot silently stop covering
    // them: a frozen negative primary that reconciles on the arithmetic (the bug), the same
    // unfrozen, a negative co-payer, and a clean bill that really does reconcile.
    let frozenNegativePrimaryAddingUp = 0;
    let negativeCoPayerAddingUp = 0;
    let genuinelyExact = 0;

    for (const totalMinor of totals) {
      for (const manualPrimaryMinor of primaries) {
        for (const coPayerMinor of rowSets) {
          for (const frozen of [false, true]) {
            const state = { totalMinor, coPayerMinor, manualPrimaryMinor, frozen };

            // The rows AS THE FORM SHOWS THEM: the primary the state resolves to (the user's own
            // typed value while frozen, the elastic one otherwise) plus every co-payer row.
            const shown = [primaryClaimMinor(state), ...coPayerMinor];
            const rows = shown.map((minor) => ({ amount: asText(minor) }));
            shown.forEach((minor, i) => {
              expect(toMinorUnits(rows[i].amount, MINOR_EUR)).toBe(minor);
            });

            const t = computeTally(asText(totalMinor), rows, MINOR_EUR);
            const paid = paidForState(state);

            // Same Σ, same verdict on the rows, same classification — nothing left to disagree on.
            expect(t.totalMinor).toBe(totalMinor);
            expect(t.paidMinor).toBe(paid.minor);
            expect(t.reconcilable).toBe(paid.reconcilable);
            expect(counterStateFor(state)).toBe(t.status);
            // …and the affordance follows the counter, not the freeze flag (every total here is a
            // real bill, so "neutral" — the one state the tally does not classify — cannot occur).
            expect(shouldOfferLevelUp(state)).toBe(t.status !== "exact");

            if (t.remainingMinor === 0) {
              const negativeRow = coPayerMinor.some((row) => row < 0);
              if (!t.reconcilable && frozen && manualPrimaryMinor < 0 && !negativeRow) {
                frozenNegativePrimaryAddingUp += 1;
              }
              if (!t.reconcilable && negativeRow) negativeCoPayerAddingUp += 1;
              if (t.reconcilable) genuinelyExact += 1;
            }
          }
        }
      }
    }

    // All three corners are really visited — the bug's own shape, the one closed a round earlier,
    // and a clean mint bill (so the rule is not a blanket ban on «сходится»).
    expect(frozenNegativePrimaryAddingUp).toBeGreaterThan(0);
    expect(negativeCoPayerAddingUp).toBeGreaterThan(0);
    expect(genuinelyExact).toBeGreaterThan(0);
  });
});
