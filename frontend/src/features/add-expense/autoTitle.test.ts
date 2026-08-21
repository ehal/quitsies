// autoTitle.test.ts — the executable spec for pattern 12 (the auto-generated expense title).
//
// The brief makes this a MANDATED test area: «Автоназвание: все временные границы, дубль-суффикс,
// категории» and acceptance criterion 2 «границы 12:30/17:30/24:00/8:00, дубли «(2)»». So every
// window edge is pinned from BOTH sides — the bug this catches is an off-by-one minute that files a
// 12:30 lunch as «Завтрак», which then reads wrong in the feed forever (the title is saved, not
// recomputed).
//
// The other trap pinned here is grammatical: the Russian weekday goes in the ACCUSATIVE after «в»,
// and the preposition itself becomes «во» before «вторник» («во вторник», never «в вторник»). All
// seven days are asserted, because a table like that is exactly where a copy-paste slip hides.
//
// Every Date in this file is built with the LOCAL constructor `new Date(y, m, d, h, min)` — never
// from a string — so the spec is timezone-independent: the module reads local hours, and the test
// writes local hours. The ONE deliberate exception is the string parse in «parses the ISO day at
// LOCAL midnight», where `new Date(iso)` appears as the counter-example being ruled out.

import { describe, expect, it } from "vitest";

import { formatAutoTitle, mealForTime, nextOrdinal, parseLocalDay, type Meal } from "./autoTitle";

// August 2026 gives a clean whole week to name: Mon 17 → Sun 23. 2026-08-21 is the Friday the
// mockups themselves use («Ужин в пятницу, 21.08»), so the fixture and the design agree.
const FRIDAY = "2026-08-21";
const THURSDAY = "2026-08-20";
const TUESDAY = "2026-08-18";

/** A local wall-clock reading on the mockups' Friday. */
function at(hour: number, minute: number): Date {
  return new Date(2026, 7, 21, hour, minute, 0, 0); // month 7 = August
}

/** The «Еда» shape: a category the bill can carry drinks on, so the title heads with a meal word. */
function meal(mealWindow: Meal | null, date = FRIDAY, ordinal = 1) {
  return { categoryName: "Еда", supportsAlcohol: true, date, meal: mealWindow, ordinal };
}

describe("mealForTime — the four windows of pattern 12, LOCAL time", () => {
  it("names each window's Russian word through formatAutoTitle", () => {
    expect(formatAutoTitle(meal("breakfast"))).toBe("Завтрак в пятницу, 21.08");
    expect(formatAutoTitle(meal("lunch"))).toBe("Обед в пятницу, 21.08");
    expect(formatAutoTitle(meal("dinner"))).toBe("Ужин в пятницу, 21.08");
    expect(formatAutoTitle(meal("late"))).toBe("Поздний ужин в пятницу, 21.08");
  });

  // Each edge is asserted from BOTH sides — lower bound inclusive, upper bound exclusive.
  it.each([
    ["00:00 → «Поздний ужин» (the 0:00–8:00 window opens at midnight)", 0, 0, "late"],
    ["07:59 → «Поздний ужин» (still before 8:00)", 7, 59, "late"],
    ["08:00 → «Завтрак» (lower bound INCLUSIVE)", 8, 0, "breakfast"],
    ["12:29 → «Завтрак» (upper bound EXCLUSIVE)", 12, 29, "breakfast"],
    ["12:30 → «Обед» (lower bound INCLUSIVE)", 12, 30, "lunch"],
    ["17:29 → «Обед» (upper bound EXCLUSIVE)", 17, 29, "lunch"],
    ["17:30 → «Ужин» (lower bound INCLUSIVE)", 17, 30, "dinner"],
    ["23:59 → «Ужин» (the window runs to 24:00 exclusive)", 23, 59, "dinner"],
  ] as const)("%s", (_label, hour, minute, expected) => {
    expect(mealForTime(at(hour, minute))).toBe(expected);
  });

  it("reads the LOCAL clock, so seconds and milliseconds never nudge a boundary", () => {
    // 12:29:59.999 is still breakfast; the module compares whole minutes only.
    expect(mealForTime(new Date(2026, 7, 21, 12, 29, 59, 999))).toBe("breakfast");
    expect(mealForTime(new Date(2026, 7, 21, 12, 30, 0, 1))).toBe("lunch");
  });

  it("midnight rolls back to «Поздний ужин» rather than continuing yesterday's «Ужин»", () => {
    expect(mealForTime(at(23, 59))).toBe("dinner");
    expect(mealForTime(new Date(2026, 7, 22, 0, 0))).toBe("late");
  });
});

describe("formatAutoTitle — the weekday goes in the accusative, and «во» before вторник", () => {
  it.each([
    ["2026-08-17", "Ужин в понедельник, 17.08"],
    ["2026-08-18", "Ужин во вторник, 18.08"], // ← «во», not «в» — the preposition trap
    ["2026-08-19", "Ужин в среду, 19.08"],
    ["2026-08-20", "Ужин в четверг, 20.08"],
    ["2026-08-21", "Ужин в пятницу, 21.08"],
    ["2026-08-22", "Ужин в субботу, 22.08"],
    ["2026-08-23", "Ужин в воскресенье, 23.08"],
  ])("%s → %s", (date, expected) => {
    expect(formatAutoTitle(meal("dinner", date))).toBe(expected);
  });

  it("uses «во вторник» — never «в вторник» — for a non-meal category too", () => {
    const title = formatAutoTitle({
      categoryName: "Магазин",
      supportsAlcohol: false,
      date: TUESDAY,
      meal: null,
      ordinal: 1,
    });
    expect(title).toBe("Магазин во вторник, 18.08");
    expect(title).not.toContain("в вторник");
  });

  it("builds the weekday from a LOCAL date, so 2026-08-21 is never read as the 20th", () => {
    // `new Date("2026-08-21")` is UTC midnight — west of Greenwich that is Thursday the 20th.
    // The module parses the string by hand, so the calendar day (and its weekday) survives.
    //
    // NOTE this assertion alone does NOT catch the bug: east of Greenwich the UTC-midnight parse
    // still lands on Friday the 21st (in Europe/Minsk it reads «Fri Aug 21 2026 03:00»), so the
    // weekday is right for the wrong reason. The test below is the one that bites.
    expect(formatAutoTitle(meal("dinner", "2026-08-21"))).toContain("в пятницу, 21.08");
  });

  it("parses the ISO day at LOCAL midnight — `new Date(iso)` would land at the offset hour", () => {
    // THE discriminator between the two parses is the INSTANT, not the weekday. `new Date(y, m, d)`
    // stands at local midnight; `new Date("2026-08-21")` stands at UTC midnight, which is the same
    // wall-clock day only where the offset is zero. Swap the module's parse for `new Date(iso)` and
    // this fails on any host at a non-zero offset — which is what the module header warns about and
    // what the weekday assertion above cannot see.
    const parsed = parseLocalDay(FRIDAY);
    expect(parsed).not.toBeNull();

    // Exactly the instant the LOCAL constructor produces. Comparing instants (rather than asserting
    // getHours() === 0) also survives the handful of zones whose DST jump happens AT midnight.
    expect(parsed!.getTime()).toBe(new Date(2026, 7, 21).getTime());

    // …and it is the right calendar day, read through the same local getters the module uses.
    expect(parsed!.getFullYear()).toBe(2026);
    expect(parsed!.getMonth()).toBe(7); // August
    expect(parsed!.getDate()).toBe(21);
    expect(parsed!.getDay()).toBe(5); // Friday

    // The counter-example, stated outright. HONEST LIMIT: on a host that genuinely runs at UTC the
    // two parses are the same instant, so there is nothing to tell apart and this branch is skipped
    // — the guard bites everywhere else, including east of Greenwich where the weekday cannot.
    const utcMidnight = new Date(FRIDAY);
    if (utcMidnight.getTimezoneOffset() !== 0) {
      expect(parsed!.getTime()).not.toBe(utcMidnight.getTime());
    }
  });

  it("rejects a malformed or non-existent day, so the title degrades instead of showing «NaN»", () => {
    // The same contract as «unparseable date drops the tail», asserted on the parse itself now that
    // it is exported: the null is the module's own validation, not a JS Date rollover leaking out.
    expect(parseLocalDay("не дата")).toBeNull();
    expect(parseLocalDay("2026-02-30")).toBeNull(); // JS would roll this to March 2
    expect(parseLocalDay("2026-13-01")).toBeNull();
    expect(parseLocalDay("")).toBeNull();
    // A full ISO timestamp keeps its date part — and still lands at LOCAL midnight, not 19:40Z.
    expect(parseLocalDay("2026-08-21T19:40:00Z")!.getTime()).toBe(new Date(2026, 7, 21).getTime());
  });
});

describe("formatAutoTitle — non-food categories carry no meal word", () => {
  it("«Магазин в четверг, 20.08» — the category name heads the title (Ш7)", () => {
    expect(
      formatAutoTitle({
        categoryName: "Магазин",
        supportsAlcohol: false,
        date: THURSDAY,
        meal: null,
        ordinal: 1,
      }),
    ).toBe("Магазин в четверг, 20.08");
  });

  it("a non-alcohol category IGNORES a meal even if one is passed (supports_alcohol decides)", () => {
    // The date panel keeps its last meal chip when the user switches to «Экскурсии»; the flag, not
    // the leftover chip, decides. Otherwise «Ужин в пятницу» would head a catamaran rental.
    expect(
      formatAutoTitle({
        categoryName: "Экскурсии",
        supportsAlcohol: false,
        date: FRIDAY,
        meal: "dinner",
        ordinal: 1,
      }),
    ).toBe("Экскурсии в пятницу, 21.08");
  });

  it("a food category with NO meal chosen falls back to the category name", () => {
    expect(formatAutoTitle(meal(null))).toBe("Еда в пятницу, 21.08");
  });
});

describe("formatAutoTitle — the date is zero-padded DD.MM", () => {
  it("«21.08», not «21.8» — the month keeps its leading zero", () => {
    const title = formatAutoTitle(meal("dinner", FRIDAY));
    expect(title).toBe("Ужин в пятницу, 21.08");
    expect(title).not.toContain("21.8,");
    expect(title.endsWith("21.08")).toBe(true);
  });

  it("«03.08», not «3.08» — the day keeps its leading zero too", () => {
    expect(formatAutoTitle(meal("dinner", "2026-08-03"))).toBe("Ужин в понедельник, 03.08");
  });

  it("«01.09» — both parts padded, and September is 09 (a Tuesday, so «во» again)", () => {
    expect(formatAutoTitle(meal("dinner", "2026-09-01"))).toBe("Ужин во вторник, 01.09");
  });
});

describe("formatAutoTitle — the same-day duplicate suffix", () => {
  it("ordinal 1 carries NO suffix", () => {
    expect(formatAutoTitle(meal("dinner", FRIDAY, 1))).toBe("Ужин в пятницу, 21.08");
  });

  it("the second dinner of the day gets « (2)»", () => {
    expect(formatAutoTitle(meal("dinner", FRIDAY, 2))).toBe("Ужин в пятницу, 21.08 (2)");
  });

  it("the third gets « (3)» — the counter keeps going", () => {
    expect(formatAutoTitle(meal("dinner", FRIDAY, 3))).toBe("Ужин в пятницу, 21.08 (3)");
  });

  it("a non-meal category takes the same suffix", () => {
    expect(
      formatAutoTitle({
        categoryName: "Магазин",
        supportsAlcohol: false,
        date: THURSDAY,
        meal: null,
        ordinal: 2,
      }),
    ).toBe("Магазин в четверг, 20.08 (2)");
  });
});

describe("nextOrdinal — the ordinal a new bill takes among the day's titles", () => {
  const BASE = "Ужин в пятницу, 21.08";

  it("no same-day titles at all → 1 (no suffix)", () => {
    expect(nextOrdinal([], BASE)).toBe(1);
  });

  it("the base title already used → 2", () => {
    expect(nextOrdinal([BASE], BASE)).toBe(2);
  });

  it("the base and its « (2)» already used → 3", () => {
    expect(nextOrdinal([BASE, `${BASE} (2)`], BASE)).toBe(3);
  });

  it("feeding the answer back in walks 1 → 2 → 3", () => {
    const titles: string[] = [];
    for (const expected of [1, 2, 3]) {
      const n = nextOrdinal(titles, BASE);
      expect(n).toBe(expected);
      titles.push(formatAutoTitle(meal("dinner", FRIDAY, n)));
    }
    expect(titles).toEqual([BASE, `${BASE} (2)`, `${BASE} (3)`]);
  });

  it("ignores OTHER titles of the same day", () => {
    // The Ш2 feed siblings — a market run and an excursion — must not push the dinner to «(2)».
    expect(
      nextOrdinal(["Рынок в пятницу, 21.08", "Катамаран", "Обед в пятницу, 21.08"], BASE),
    ).toBe(1);
  });

  it("does not mistake a LONGER title that merely starts with the base", () => {
    // A hand-typed «Ужин в пятницу, 21.08 у Костаса» is a different bill, not a duplicate.
    expect(nextOrdinal([`${BASE} у Костаса`], BASE)).toBe(1);
  });

  it("reuses a hole left by an erased earlier title (smallest free ordinal)", () => {
    // The first dinner's title was wiped by the ✕; the base is free again, so the new bill takes it
    // rather than the counter drifting to «(3)».
    expect(nextOrdinal([`${BASE} (2)`], BASE)).toBe(1);
    expect(nextOrdinal([BASE, `${BASE} (3)`], BASE)).toBe(2);
  });

  it("compares on trimmed text, so a stray space mints no phantom duplicate", () => {
    expect(nextOrdinal([`  ${BASE}  `], BASE)).toBe(2);
  });

  it("treats the base's own dots and parens as literal text, not a regexp", () => {
    // «21.08» must not match «21X08»: an unescaped «.» in the base would make it a wildcard.
    expect(nextOrdinal(["Ужин в пятницу, 21X08"], BASE)).toBe(1);
  });

  it("an empty base is never a duplicate of anything → 1", () => {
    expect(nextOrdinal(["", "   "], "")).toBe(1);
  });
});

describe("formatAutoTitle — honest degradation (the field must never show machine noise)", () => {
  it("an unparseable date drops the tail instead of rendering «NaN»", () => {
    const title = formatAutoTitle(meal("dinner", "не дата"));
    expect(title).toBe("Ужин");
    expect(title).not.toContain("NaN");
  });

  it("a date that does not exist (2026-02-30) is treated as unparseable", () => {
    expect(formatAutoTitle(meal("dinner", "2026-02-30"))).toBe("Ужин");
  });

  it("tolerates a full ISO timestamp by taking its date part", () => {
    expect(formatAutoTitle(meal("dinner", "2026-08-21T19:40:00Z"))).toBe("Ужин в пятницу, 21.08");
  });

  it("a non-meal category with a blank name yields «» (the feed falls back to the category)", () => {
    expect(
      formatAutoTitle({
        categoryName: "   ",
        supportsAlcohol: false,
        date: FRIDAY,
        meal: null,
        ordinal: 1,
      }),
    ).toBe("");
  });

  it("an ordinal below 2 never produces a suffix", () => {
    expect(formatAutoTitle(meal("dinner", FRIDAY, 0))).toBe("Ужин в пятницу, 21.08");
    expect(formatAutoTitle(meal("dinner", FRIDAY, -1))).toBe("Ужин в пятницу, 21.08");
  });

  it("carries no currency and no digits beyond the date — no money is smuggled into the name", () => {
    // Pinned deliberately: the auto-title must never carry an amount. Money is server-computed and
    // rendered by the money components; a title reading «Ужин … €186.40» would be a client figure
    // masquerading as part of the record. The only digits a title may contain are its own DD.MM.
    const title = formatAutoTitle(meal("dinner"));

    // 1. The title is EXACTLY the pattern-12 shape. This is what makes the strip below honest: it
    //    proves the «21.08» is the date, in the place pattern 12 puts it. Stripping a bare literal
    //    «21.08» without this would also swallow an AMOUNT that happened to read 21.08 — the guard
    //    would then be removing the very money it is meant to find.
    expect(title).toBe("Ужин в пятницу, 21.08");

    // 2. No currency in any shape the app could render — «€» is the law, and «EUR»/«евро» are the
    //    spellings the law forbids. None of them carry a digit, so the digit check cannot see them.
    expect(title).not.toContain("€");
    expect(title).not.toMatch(/[€$£¥₽]/u);
    expect(title).not.toMatch(/\bEUR\b|евро/iu);

    // 3. Strip the date — and ONLY the date, anchored to the «, DD.MM» tail — then nothing that
    //    looks like a figure may remain: no money shape «186,40», and in fact no digit at all.
    const withoutDate = title.replace(/, \d{2}\.\d{2}$/u, "");
    expect(withoutDate).toBe("Ужин в пятницу");
    expect(withoutDate).not.toMatch(/\d+[.,]\d{2}/u);
    expect(withoutDate).not.toMatch(/\d/u);
  });
});
