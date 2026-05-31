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

import { computeTally } from "./tally";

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
