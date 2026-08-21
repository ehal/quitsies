// bookingHints.test.ts — the form's live booking echo.
//
// These numbers exist for the few seconds between typing and saving, and then the server's own
// versions replace them forever. That makes them easy to get subtly wrong and never notice — which
// is why the two things asserted hardest here are the two that WOULD be noticed: nights (six, not
// seven) and the rounding direction (up, matching the engine's `per_head_nominal`, so the figure
// does not visibly change by a cent the instant the expense is saved).

import { describe, expect, it } from "vitest";

import { computeBookingHints, nightsBetween, perUnitMinor } from "./bookingHints";

const MINOR = 2; // EUR

describe("nightsBetween", () => {
  it("counts NIGHTS, not days — 20.08 → 26.08 is six", () => {
    expect(nightsBetween("2026-08-20", "2026-08-26")).toBe(6);
  });

  it("one night", () => {
    expect(nightsBetween("2026-08-20", "2026-08-21")).toBe(1);
  });

  it("crosses a month boundary", () => {
    expect(nightsBetween("2026-08-31", "2026-09-02")).toBe(2);
  });

  it("crosses a year boundary", () => {
    expect(nightsBetween("2026-12-30", "2027-01-02")).toBe(3);
  });

  it("knows February has 29 days in a leap year and 28 otherwise", () => {
    expect(nightsBetween("2028-02-28", "2028-03-01")).toBe(2);
    expect(nightsBetween("2026-02-28", "2026-03-01")).toBe(1);
  });

  it("is null for the same day, a reversed pair, or anything unparseable", () => {
    expect(nightsBetween("2026-08-20", "2026-08-20")).toBeNull();
    expect(nightsBetween("2026-08-26", "2026-08-20")).toBeNull();
    expect(nightsBetween("", "2026-08-26")).toBeNull();
    expect(nightsBetween("2026-08-20", "")).toBeNull();
    expect(nightsBetween("20.08.2026", "26.08.2026")).toBeNull();
    // A date that does not exist must not roll over into the next month.
    expect(nightsBetween("2026-02-30", "2026-03-05")).toBeNull();
  });

  it("does not shift a day west of Greenwich (the new Date(iso) trap)", () => {
    // Parsed by hand into UTC day numbers, so the count is the same whatever the host timezone.
    // If this ever regressed to `new Date("2026-08-20")` the count would still be 6 — but the
    // BOUNDARY cases above (a one-night stay) are what would break, which is why they are here.
    expect(nightsBetween("2026-08-20", "2026-08-21")).toBe(1);
  });
});

describe("perUnitMinor — ceiling division, matching the engine", () => {
  it("divides evenly when it divides evenly", () => {
    expect(perUnitMinor(72000, 6)).toBe(12000); // €720 / 6 nights = €120.00
    expect(perUnitMinor(24000, 6)).toBe(4000); // €240 / 6 people = €40.00
  });

  it("rounds UP, the way per_head_nominal does — never down", () => {
    // 5000 / 6 = 833.33…; the engine's nominal is the LARGEST share, 834.
    expect(perUnitMinor(5000, 6)).toBe(834);
    expect(perUnitMinor(10000, 7)).toBe(1429);
  });

  it("is 0 for an empty set or a zero amount rather than dividing by zero", () => {
    expect(perUnitMinor(24000, 0)).toBe(0);
    expect(perUnitMinor(0, 6)).toBe(0);
    expect(perUnitMinor(-100, 6)).toBe(0);
  });
});

describe("computeBookingHints — the Э1 catamaran", () => {
  const hints = computeBookingHints({
    fullPrice: "240.00",
    paidNow: "50.00",
    members: 6,
    minorUnits: MINOR,
  });

  it("reads the price and the deposit as integer minor units", () => {
    expect(hints.fullMinor).toBe(24000);
    expect(hints.paidMinor).toBe(5000);
  });

  it("states what is left", () => {
    expect(hints.remainingMinor).toBe(19000);
    expect(hints.overpaid).toBe(false);
    expect(hints.settled).toBe(false);
  });

  it("states both per-head figures — now, and after the whole thing is paid", () => {
    expect(hints.perHeadNowMinor).toBe(834); // €50 over six, rounded the engine's way
    expect(hints.perHeadFullMinor).toBe(4000); // €240 over six is exactly €40.00
  });

  it("has no nights without stay dates", () => {
    expect(hints.nights).toBeNull();
    expect(hints.perNightMinor).toBeNull();
  });
});

describe("computeBookingHints — the Ж1 villa", () => {
  const hints = computeBookingHints({
    fullPrice: "720.00",
    paidNow: "216.00",
    members: 6,
    minorUnits: MINOR,
    checkIn: "2026-08-20",
    checkOut: "2026-08-26",
  });

  it("computes «6 ночей · выходит €120.00/ночь»", () => {
    expect(hints.nights).toBe(6);
    expect(hints.perNightMinor).toBe(12000);
  });

  it("computes «сейчас по €36.00 · после полной оплаты по €120.00»", () => {
    expect(hints.perHeadNowMinor).toBe(3600);
    expect(hints.perHeadFullMinor).toBe(12000);
  });

  it("states the remainder «€504.00»", () => {
    expect(hints.remainingMinor).toBe(50400);
  });
});

describe("computeBookingHints — the edges the form has to survive", () => {
  it("flags an overpayment rather than showing a negative remainder", () => {
    const h = computeBookingHints({
      fullPrice: "100.00",
      paidNow: "150.00",
      members: 3,
      minorUnits: MINOR,
    });
    expect(h.overpaid).toBe(true);
    expect(h.remainingMinor).toBe(-5000);
  });

  it("flags a deposit that covers the whole price — that is a bill, not a booking", () => {
    const h = computeBookingHints({
      fullPrice: "100.00",
      paidNow: "100.00",
      members: 3,
      minorUnits: MINOR,
    });
    expect(h.settled).toBe(true);
    expect(h.overpaid).toBe(false);
  });

  it("an empty form is not «settled» — a blank price is not a paid booking", () => {
    const h = computeBookingHints({ fullPrice: "", paidNow: "", members: 6, minorUnits: MINOR });
    expect(h.settled).toBe(false);
    expect(h.overpaid).toBe(false);
    expect(h.perHeadNowMinor).toBe(0);
  });

  it("accepts a comma decimal, exactly as the tally does", () => {
    const h = computeBookingHints({
      fullPrice: "240,00",
      paidNow: "50,50",
      members: 6,
      minorUnits: MINOR,
    });
    expect(h.fullMinor).toBe(24000);
    expect(h.paidMinor).toBe(5050);
  });

  it("does no float arithmetic — 0.1 + 0.2 style inputs stay exact", () => {
    const h = computeBookingHints({
      fullPrice: "0.30",
      paidNow: "0.10",
      members: 3,
      minorUnits: MINOR,
    });
    expect(h.remainingMinor).toBe(20); // exactly 20 minor units, not 19.999999999999996
  });

  it("nobody participating yields no per-head figure rather than a division by zero", () => {
    const h = computeBookingHints({
      fullPrice: "240.00",
      paidNow: "50.00",
      members: 0,
      minorUnits: MINOR,
    });
    expect(h.perHeadNowMinor).toBe(0);
    expect(h.perHeadFullMinor).toBe(0);
  });
});
