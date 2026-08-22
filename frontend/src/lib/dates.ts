// dates.ts — DISPLAY-ONLY calendar-date formatting. No money, no timezone math, no Date arithmetic
// beyond comparing two calendar days.
//
// The API speaks `YYYY-MM-DD` (Expense.date / Settlement.date are plain calendar days, not
// instants). The UI used to render those strings verbatim, so a Russian-language screen showed
// «2026-06-11» in every history day header and again in every row's meta line. This module turns a
// calendar day into the way a person says it:
//
//   today          → «Сегодня»
//   yesterday      → «Вчера»
//   same year      → «11 июня»
//   another year   → «11 июня 2025 г.»
//
// WHY THE STRING IS PARSED BY HAND rather than fed to `new Date(iso)`: `new Date("2026-06-11")`
// parses as UTC MIDNIGHT, so anywhere west of Greenwich it renders as the 10th. A trip ledger that
// silently shifts a dinner to the previous day is exactly the kind of quiet wrongness this project
// does not ship. Splitting the string and building a LOCAL date keeps the calendar day intact
// whatever the phone's timezone.

import { pluralRu } from "./plural";

/** The parts of a calendar day. */
interface DayParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
}

/**
 * Parse a `YYYY-MM-DD` calendar day (a full ISO timestamp is tolerated by taking its date part).
 * Returns null for anything that is not a well-formed date, so callers can fall back to the raw
 * string instead of rendering «NaN».
 */
function parseDay(value: string): DayParts | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Reject a day that does not exist in that month (e.g. 2026-02-30): building the local date and
  // reading it back catches the JS Date rollover.
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

/** Whole days between two LOCAL calendar days (positive = `a` is later than `b`). */
function daysBetween(a: DayParts, b: DayParts): number {
  // Date.UTC on the calendar parts sidesteps DST: both ends are the same nominal hour, so the
  // difference is always a whole number of days.
  const msPerDay = 86_400_000;
  const left = Date.UTC(a.year, a.month - 1, a.day);
  const right = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((left - right) / msPerDay);
}

/** Cache the two formatters — constructing an Intl.DateTimeFormat per row is measurably slow. */
const withoutYear = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const withYear = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  year: "numeric",
});

/**
 * Human label for a calendar day: «Сегодня» / «Вчера» / «11 июня» / «11 июня 2025 г.».
 *
 * @param value a `YYYY-MM-DD` day (or an ISO timestamp — the date part is used)
 * @param now   the reference instant, injectable so the behaviour is testable without faking the
 *              system clock. Defaults to the real now.
 *
 * An unparseable value is returned unchanged: showing the raw server string is honest, showing
 * «Invalid Date» is not.
 */
export function formatDayLabel(value: string, now: Date = new Date()): string {
  const day = parseDay(value);
  if (!day) return value;

  const today: DayParts = {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };
  const delta = daysBetween(day, today);
  if (delta === 0) return "Сегодня";
  if (delta === -1) return "Вчера";

  const date = new Date(day.year, day.month - 1, day.day);
  return day.year === today.year ? withoutYear.format(date) : withYear.format(date);
}

/** The weekday formatter for the history day header («четверг»). Cached like the two above. */
const weekdayOnly = new Intl.DateTimeFormat("ru-RU", { weekday: "long" });

/**
 * The HISTORY DAY HEADER label: «Сегодня» / «Вчера» / «11 июня, четверг» / «11 июня 2025 г., среда».
 *
 * The feed's headers do one job the row meta lines cannot: locate you in the trip. «11 июня» alone
 * is a date; «11 июня, четверг» is a day you remember — which taverna, which boat. Today and
 * yesterday keep their word form, because appending a weekday to «Сегодня» tells you nothing you
 * did not already know.
 *
 * Shares {@link formatDayLabel}'s parsing (local calendar day, never `new Date(iso)`), so a header
 * cannot drift to the previous day west of Greenwich. An unparseable value comes back unchanged.
 *
 * @param value a `YYYY-MM-DD` day (or an ISO timestamp — the date part is used)
 * @param now   the reference instant, injectable for tests
 */
export function formatDayHeading(value: string, now: Date = new Date()): string {
  const label = formatDayLabel(value, now);
  if (label === "Сегодня" || label === "Вчера" || label === value) return label;

  const day = parseDay(value);
  if (!day) return label;
  const date = new Date(day.year, day.month - 1, day.day);
  return `${label}, ${weekdayOnly.format(date)}`;
}

/** Short weekday («чт»), for the expense card's one-line meta. Cached like the others. */
const weekdayShort = new Intl.DateTimeFormat("ru-RU", { weekday: "short" });

/**
 * The COMPACT day, for a meta line that already carries two other facts: «11 июня, чт».
 *
 * Same reasoning as {@link formatDayHeading} — the weekday is what places a bill inside the trip —
 * but abbreviated, because here it shares a line with the category and the payer and a full
 * «четверг» would push the payer off the end on a narrow phone.
 */
export function formatDayCompact(value: string, now: Date = new Date()): string {
  const label = formatDayLabel(value, now);
  if (label === "Сегодня" || label === "Вчера" || label === value) return label;

  const day = parseDay(value);
  if (!day) return label;
  const date = new Date(day.year, day.month - 1, day.day);
  // Intl gives «чт.» in some ICU builds; the trailing period reads as a typo mid-sentence.
  return `${label}, ${weekdayShort.format(date).replace(/\.$/, "")}`;
}

/**
 * The bare numeric day for one end of a RANGE: «20.08».
 *
 * The spoken forms above are right for a single date — «20 августа, чт» places a bill in the trip.
 * Put two of them either side of an arrow and the weekdays stop helping: «20 августа, чт → 26
 * августа, ср · 6 ночей» is three quarters punctuation, and the nights count already says how long
 * it is. A range wants two anchors and nothing else (Ж2 writes it exactly this way).
 *
 * Unparseable input comes back unchanged, like every other formatter here.
 */
export function formatDayNumeric(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? "").trim());
  return match ? `${match[3]}.${match[2]}` : value;
}

/**
 * The LOCAL calendar day an ISO instant falls on, as `YYYY-MM-DD`.
 *
 * The formatters above take a calendar DAY and read the date straight off the front of the string,
 * which is right for `Expense.date` (a plain day the user chose) and WRONG for a timestamp: an
 * instant recorded at 02:11 in Athens is still the previous day in UTC, so feeding its ISO string
 * to {@link formatDayCompact} renders a deposit returned two minutes ago as «вернули Вчера».
 *
 * This is the one place an instant crosses into calendar-day land. Anything unparseable comes back
 * unchanged, so the caller still renders something honest.
 */
export function localDayOf(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

/**
 * How long is left until a deadline, in words: «осталось 4 дня» / «сегодня последний день» /
 * «просрочено на 2 дня» (Ф6).
 *
 * Takes the SERVER's signed day count rather than computing one — the server owns "today" (it is
 * the same day for everyone in the group, whatever timezone each phone is in), and the sign is the
 * point: an overdue booking must read as overdue, not as «сегодня».
 *
 * Lives here rather than beside the booking panel because two screens say it — the card and the
 * balances banner — and a deadline phrased two ways is a deadline nobody trusts.
 *
 * `null` in, `null` out: a booking with no deadline has nothing to count down to, and the caller
 * omits the clause rather than inventing one.
 */
export function deadlineWords(daysLeft: number | null): string | null {
  if (daysLeft === null) return null;
  if (daysLeft === 0) return "сегодня последний день";
  if (daysLeft > 0) return `осталось ${daysLeft} ${dayWord(daysLeft)}`;
  const overdue = Math.abs(daysLeft);
  return `просрочено на ${overdue} ${dayWord(overdue)}`;
}

/** «день» / «дня» / «дней». */
function dayWord(n: number): string {
  return pluralRu(n, "день", "дня", "дней");
}

export default formatDayLabel;
