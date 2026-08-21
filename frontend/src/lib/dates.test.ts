// dates.test.ts — the day-label formatter (Ф0 fix 3). The history feed used to print the raw
// server string «2026-06-11» in a Russian-language interface, in the day header AND again in
// every row of that same day.
//
// `now` is injected rather than faked at the clock, so these assertions are stable whenever the
// suite runs — including the year rollover, which is precisely the case a "today minus N days"
// test would get wrong.

import { describe, expect, it } from "vitest";

import { formatDayHeading, formatDayLabel } from "./dates";

/** A fixed reference "now": Thursday 11 June 2026, mid-afternoon local time. */
const NOW = new Date(2026, 5, 11, 15, 30);

describe("formatDayLabel", () => {
  it("says «Сегодня» for the reference day", () => {
    expect(formatDayLabel("2026-06-11", NOW)).toBe("Сегодня");
  });

  it("says «Вчера» for the day before", () => {
    expect(formatDayLabel("2026-06-10", NOW)).toBe("Вчера");
  });

  it("names the day and month for anything older in the same year", () => {
    expect(formatDayLabel("2026-06-09", NOW)).toBe("9 июня");
    expect(formatDayLabel("2026-05-02", NOW)).toBe("2 мая");
  });

  it("adds the year once the day falls in a different one", () => {
    expect(formatDayLabel("2025-06-11", NOW)).toBe("11 июня 2025 г.");
    expect(formatDayLabel("2025-12-31", NOW)).toBe("31 декабря 2025 г.");
  });

  it("does not call the previous year's last day «Вчера» on New Year's Day", () => {
    // The naive "same date minus one" check reads 1 января as 31 декабря of the SAME year.
    const newYear = new Date(2026, 0, 1, 9, 0);
    expect(formatDayLabel("2025-12-31", newYear)).toBe("Вчера");
    expect(formatDayLabel("2026-01-01", newYear)).toBe("Сегодня");
  });

  it("names a future day rather than pretending it is today", () => {
    expect(formatDayLabel("2026-06-12", NOW)).toBe("12 июня");
  });

  it("reads the date part of a full ISO timestamp", () => {
    expect(formatDayLabel("2026-05-02T20:15:00Z", NOW)).toBe("2 мая");
  });

  it("keeps the calendar day the server sent, whatever the local timezone", () => {
    // `new Date("2026-06-11")` is UTC midnight — west of Greenwich it renders as the 10th. The
    // formatter parses the parts by hand precisely so a dinner never slides to the day before.
    expect(formatDayLabel("2026-01-15", new Date(2026, 0, 20))).toBe("15 января");
  });

  it("returns an unparseable value unchanged instead of «Invalid Date»", () => {
    expect(formatDayLabel("", NOW)).toBe("");
    expect(formatDayLabel("не дата", NOW)).toBe("не дата");
    expect(formatDayLabel("2026-02-30", NOW)).toBe("2026-02-30");
  });
});

describe("formatDayHeading — the history day header", () => {
  const NOW = new Date(2026, 5, 11); // 11 June 2026, a Thursday

  it("keeps «Сегодня» / «Вчера» wordy — a weekday adds nothing you did not know", () => {
    expect(formatDayHeading("2026-06-11", NOW)).toBe("Сегодня");
    expect(formatDayHeading("2026-06-10", NOW)).toBe("Вчера");
  });

  it("names the weekday for any earlier day — a date you can place in the trip", () => {
    expect(formatDayHeading("2026-06-09", NOW)).toBe("9 июня, вторник");
    expect(formatDayHeading("2026-06-06", NOW)).toBe("6 июня, суббота");
  });

  it("keeps the year for another year, weekday last", () => {
    expect(formatDayHeading("2025-06-11", NOW)).toBe("11 июня 2025 г., среда");
  });

  it("returns an unparseable value unchanged, exactly as formatDayLabel does", () => {
    expect(formatDayHeading("не дата", NOW)).toBe("не дата");
  });

  it("reads the LOCAL calendar day — a header must not slip to the previous day", () => {
    // The same trap formatDayLabel avoids: `new Date("2026-06-09")` is UTC midnight, which is the
    // 8th anywhere west of Greenwich. The heading must still say the 9th.
    expect(formatDayHeading("2026-06-09", NOW).startsWith("9 июня")).toBe(true);
  });
});
