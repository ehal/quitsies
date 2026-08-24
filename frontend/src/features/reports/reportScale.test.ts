// reportScale.test.ts — RED-first executable spec for the reports chart's PRESENTATION bar scale.
//
// The real GET /api/trips/:id/reports/ returns by_category:[{category,name,total}] + by_payer:[{payer,total}]
// with NO server-provided pct / count / grand-total and NO bar fraction (05-RESEARCH §"reports" + Open
// Q#1; 05-PATTERNS §"Reports DTO"; FOLLOW-UP-2). The design's ReportChart wants a 0..1 width per bar, so
// the SPA derives a VISUAL SCALE `Number(total)/Number(maxTotal)` — explicitly a display ratio, NOT a
// currency/owed-amount computation: it produces a unitless width fraction, never a money value.
//
// These tests pin that the scale module:
//   - barFraction returns the correct 0..1 ratio (mid → its share of the max; the max itself → 1; a 0 → 0)
//   - guards the all-zero denominator (maxTotal === "0…") → 0 (never NaN / Infinity)
//   - maxTotalOf SELECTS the largest total STRING by numeric comparison — it returns a row's OWN string,
//     never a computed sum (no money is added together anywhere)
//   - neither function emits a money value (outputs are a number ratio + a selected string)

import { describe, expect, it } from "vitest";

import { barFraction, maxTotalOf, sharePercent } from "./reportScale";

describe("reportScale.barFraction — a presentation (display) ratio, not money math", () => {
  it("returns the max value's share as 1 (the longest bar)", () => {
    expect(barFraction("240.00", "240.00")).toBe(1);
  });

  it("returns a mid value's correct 0..1 ratio against the max", () => {
    // 120 / 240 = 0.5 — a unitless width fraction (no currency in/out).
    expect(barFraction("120.00", "240.00")).toBeCloseTo(0.5, 10);
    // 186.40 / 240.00 = 0.776666… (the design's ≈.777 illustrative value).
    expect(barFraction("186.40", "240.00")).toBeCloseTo(0.7766666, 5);
  });

  it("returns 0 for a €0.00 (comped) row — a calm empty bar, not an error", () => {
    expect(barFraction("0.00", "240.00")).toBe(0);
  });

  it("returns 0 when the max is zero (all-zero dataset) — guards NaN/Infinity", () => {
    expect(barFraction("0.00", "0.00")).toBe(0);
    expect(barFraction("0", "0")).toBe(0);
  });

  it("clamps to the 0..1 range (a defensive presentation guard)", () => {
    // Even if a value somehow exceeds the chosen max, the WIDTH never exceeds 1.
    expect(barFraction("500.00", "240.00")).toBe(1);
    // A negative magnitude never produces a negative width.
    expect(barFraction("-10.00", "240.00")).toBe(0);
  });

  it("produces a number ratio, never a money string/value", () => {
    const v = barFraction("23.80", "240.00");
    expect(typeof v).toBe("number");
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThan(1);
  });
});

describe("reportScale.maxTotalOf — selects the largest total STRING (never a sum)", () => {
  it("returns the largest total as the row's own string (the denominator)", () => {
    const rows = [{ total: "186.40" }, { total: "23.80" }, { total: "240.00" }];
    const max = maxTotalOf(rows);
    // It must be one of the input strings — proves a SELECT, not a computed aggregate.
    expect(rows.map((r) => r.total)).toContain(max);
    expect(max).toBe("240.00");
  });

  it("is NOT a sum of the totals (would be client money math)", () => {
    const rows = [{ total: "10.00" }, { total: "20.00" }, { total: "30.00" }];
    // The sum (60.00) must never be returned — only the max string (30.00).
    expect(maxTotalOf(rows)).toBe("30.00");
    expect(maxTotalOf(rows)).not.toBe("60.00");
  });

  it("returns the all-zero string when every row is €0.00 (drives the barFraction guard)", () => {
    expect(maxTotalOf([{ total: "0.00" }, { total: "0.00" }])).toBe("0.00");
  });

  it("returns a safe '0' for an empty dataset (no rows to select from)", () => {
    expect(barFraction("0.00", maxTotalOf([]))).toBe(0);
  });
});

describe("sharePercent — the «53% трат» clause", () => {
  it("reads a row's share of the SERVER's grand total", () => {
    // The Greek fixture: 240.00 of 450.20 is 53%, 186.40 is 41%, 23.80 is 5%.
    expect(sharePercent("240.00", "450.20")).toBe(53);
    expect(sharePercent("186.40", "450.20")).toBe(41);
    expect(sharePercent("23.80", "450.20")).toBe(5);
  });

  it("drops the clause when the server sent no grand total (deploy skew)", () => {
    // Rather than summing the rows to invent one — which is the client money math the field
    // exists to prevent.
    expect(sharePercent("240.00", undefined)).toBeNull();
  });

  it("drops the clause rather than dividing by nothing", () => {
    expect(sharePercent("0.00", "0.00")).toBeNull();
    expect(sharePercent("10.00", "0.00")).toBeNull();
    expect(sharePercent("10.00", "не число")).toBeNull();
  });

  it("says nothing about a €0.00 comped row", () => {
    expect(sharePercent("0.00", "450.20")).toBeNull();
  });

  it("clamps a row that somehow exceeds the total, instead of printing «112% трат»", () => {
    expect(sharePercent("500.00", "450.20")).toBe(100);
  });

  it("drops the clause when rounding would print «0% трат» over a REAL amount", () => {
    // The one case the docstring promised and the code did not deliver: a row that is genuinely
    // tiny next to the trip (a €0.10 plastic bag in a €450.20 trip) rounds to 0, and «0% трат»
    // printed under «€0.10» contradicts the amount right above it — the reader has to decide
    // which of the two numbers on one line is lying. Neither: the clause simply has nothing to
    // say at this scale, and CategoryCaption already knows how to drop it.
    expect(sharePercent("0.10", "450.20")).toBeNull();
    expect(sharePercent("0.01", "450.20")).toBeNull();
    // The boundary stays reported: 0.5% of 450.20 rounds UP to 1%, which is a true statement.
    expect(sharePercent("2.26", "450.20")).toBe(1);
  });
});
