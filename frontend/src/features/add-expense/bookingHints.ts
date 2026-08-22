// bookingHints.ts — the FORM's live booking echo: nights, €/night, what is left, and the per-head
// orientation figures under the submit button.
//
// This is the same sanctioned exception `tally.ts` documents, extended to the booking form. Every
// number here is derived from what the USER JUST TYPED, before anything is saved and before the
// server has an opinion — «6 ночей · выходит €120.00/ночь», «остаток €504.00 — до 20.08», «сейчас
// по €36.00 · после полной оплаты по €120.00». There is nothing to fetch: the expense does not
// exist yet. The moment it does, the card reads the SERVER's versions of these same numbers and
// this module has no say in anything.
//
// Two rules carried over from tally.ts, for the same reasons:
//
//   1. INTEGER MINOR UNITS, never float. `toMinorUnits` (shared with the tally so there is one
//      string→cents parser in the feature) turns the typed decimal into an integer, and every
//      division below is integer division. `720 / 6` in IEEE-754 happens to be exact; `10 / 7` is
//      not, and a hint that reads «€1428.5714285714287/ночь» is worse than no hint.
//   2. CEILING division for every per-head/per-night figure, matching the engine's
//      `per_head_nominal` exactly. The server's «по €X» is the LARGEST share the distribution hands
//      out, and if the form rounded the other way the number would visibly change by a cent the
//      instant the expense was saved — which is precisely the kind of small wrongness that makes
//      people stop trusting the totals.

import { toMinorUnits } from "./tally";

/**
 * Whole nights between two `YYYY-MM-DD` days, or `null` when the pair does not describe a stay.
 *
 * 20.08 → 26.08 is SIX nights, not seven days. `null` for a missing, malformed, or non-increasing
 * pair, so the caller renders no hint at all rather than «0 ночей» or «NaN ночей» while the user is
 * still half-way through typing the second date.
 *
 * The dates are parsed BY HAND into a UTC day number rather than through `new Date(iso)`: that
 * constructor reads a bare `YYYY-MM-DD` as UTC midnight, so west of Greenwich every date shifts a
 * day — the same trap `lib/dates.ts` documents, and a stay that silently gains or loses a night is
 * exactly the bug this whole file exists to avoid.
 */
export function nightsBetween(checkIn: string, checkOut: string): number | null {
  const from = dayNumber(checkIn);
  const to = dayNumber(checkOut);
  if (from === null || to === null) return null;
  const nights = to - from;
  return nights > 0 ? nights : null;
}

/** A `YYYY-MM-DD` day as a whole number of days since the epoch, or null if it is not one. */
function dayNumber(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? "").trim());
  if (!match) return null;
  const [, y, m, d] = match;
  const year = Number(y);
  const month = Number(m);
  const day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Date.UTC on the calendar parts is DST-proof: both ends are the same nominal hour, so the
  // difference is always a whole number of days.
  const utc = Date.UTC(year, month - 1, day);
  // Reject a day that does not exist in that month (2026-02-30 rolls over to March otherwise).
  const probe = new Date(utc);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return Math.round(utc / 86_400_000);
}

/**
 * Ceiling division of integer minor units over a count — the shape of every «по €X» in this app.
 *
 * `0` when the count is not positive: an empty set has no per-head price, and the caller omits the
 * clause rather than printing «€0.00» (the same choice `per_head_nominal` makes server-side). A
 * negative amount also yields `0` — it cannot happen through the form's own guards, and inventing
 * a negative per-head figure would be worse than saying nothing.
 */
export function perUnitMinor(totalMinor: number, units: number): number {
  if (units <= 0 || totalMinor <= 0) return 0;
  return Math.ceil(totalMinor / units);
}

/** The booking echo the form renders while the user types. All values are integer minor units. */
export interface BookingHints {
  /** The full price of the thing being booked, as typed. */
  fullMinor: number;
  /** What is being paid right now, as typed. */
  paidMinor: number;
  /** `full − paid`. NEGATIVE when the user has typed a deposit larger than the price. */
  remainingMinor: number;
  /** True when the deposit exceeds the price — the form blocks submit and says so. */
  overpaid: boolean;
  /** True when the deposit covers the whole price — the bill is simply paid, not "booked". */
  settled: boolean;
  /** What each participant carries RIGHT NOW (the deposit, split) — «сейчас по €36.00». */
  perHeadNowMinor: number;
  /** What each will carry once it is fully paid — «после полной оплаты по €120.00». */
  perHeadFullMinor: number;
  /** Nights, when both stay dates are set and sane. */
  nights: number | null;
  /** «выходит €120.00/ночь» — the full price over the nights. `null` without a night count. */
  perNightMinor: number | null;
}

/**
 * Compute the whole booking echo from the raw typed strings.
 *
 * `fullPrice` is the form's SUM field (which is labelled «Цена брони» while a deposit is smaller
 * than it) and `paidNow` is «Внесено сейчас». Both are parsed with the tally's own string→cents
 * parser, so a comma decimal and a blank field behave identically across the two echoes.
 */
export function computeBookingHints(args: {
  fullPrice: string;
  paidNow: string;
  members: number;
  minorUnits: number;
  checkIn?: string;
  checkOut?: string;
}): BookingHints {
  const { fullPrice, paidNow, members, minorUnits, checkIn, checkOut } = args;
  const fullMinor = toMinorUnits(fullPrice, minorUnits);
  const paidMinor = toMinorUnits(paidNow, minorUnits);
  const remainingMinor = fullMinor - paidMinor;

  const nights =
    checkIn && checkOut ? nightsBetween(checkIn, checkOut) : null;

  return {
    fullMinor,
    paidMinor,
    remainingMinor,
    overpaid: remainingMinor < 0,
    // "Settled" only counts when there is actually a price — a blank form is not a paid booking.
    settled: fullMinor > 0 && remainingMinor === 0,
    perHeadNowMinor: perUnitMinor(paidMinor, members),
    perHeadFullMinor: perUnitMinor(fullMinor, members),
    nights,
    perNightMinor: nights === null ? null : perUnitMinor(fullMinor, nights),
  };
}
