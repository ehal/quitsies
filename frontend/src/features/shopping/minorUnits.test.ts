// minorUnits.test.ts — the checkout's amount reader. The float trap is the whole point.

import { describe, expect, it } from "vitest";

import { dot, toMinorUnits } from "./minorUnits";

describe("toMinorUnits", () => {
  it.each([
    ["0", 0],
    ["0.00", 0],
    ["9.60", 960],
    ["64.30", 6430],
    ["64,30", 6430], // a Russian keyboard's decimal separator
    ["64.3", 6430], // one typed digit, two stored
    ["64", 6400],
    ["1000000.99", 100000099],
  ])("%s → %i", (input, expected) => {
    expect(toMinorUnits(input)).toBe(expected);
  });

  it("is EXACT where the float route is not", () => {
    // Number("64.30") * 100 === 6429.999999999999 — the reason this function exists.
    expect(toMinorUnits("64.30")).toBe(6430);
    expect(toMinorUnits("0.29")).toBe(29);
    expect(toMinorUnits("1.10")).toBe(110);
    expect(toMinorUnits("2.03")).toBe(203);
  });

  it.each(["", "   ", "abc", "-5.00", "64.305", "64..3", "1 000", "1e3", "."])(
    "%s is not an amount",
    (input) => {
      expect(toMinorUnits(input)).toBeNull();
    },
  );

  it("returns null rather than 0 for a half-typed amount", () => {
    // 0 would read as «бесплатно» and let the CTA arm itself on nothing.
    expect(toMinorUnits("64.")).toBeNull();
    expect(toMinorUnits(",")).toBeNull();
  });

  it("compares two amounts exactly (the alcohol ≤ receipt guard)", () => {
    expect(toMinorUnits("9.60")! > toMinorUnits("64.30")!).toBe(false);
    expect(toMinorUnits("99.00")! > toMinorUnits("10.00")!).toBe(true);
    // Equal is not "over": spending the whole receipt on wine is legal.
    expect(toMinorUnits("10.00")! > toMinorUnits("10.00")!).toBe(false);
  });

  it("honours a currency with no minor units", () => {
    expect(toMinorUnits("1200", 0)).toBe(1200);
    expect(toMinorUnits("1200.50", 0)).toBeNull();
  });
});

describe("dot", () => {
  it("re-spells the decimal separator for the wire", () => {
    expect(dot(" 64,30 ")).toBe("64.30");
    expect(dot("64.30")).toBe("64.30");
  });
});
