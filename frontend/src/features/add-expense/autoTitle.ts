// autoTitle.ts — the auto-generated expense title (design manual, pattern 12).
//
// CONTRACT (mirrors the tally.ts header, minus the money): this module contains NO MONEY MATH AT
// ALL. It is a pure string/calendar function — meal window from a LOCAL clock reading, a Russian
// weekday in the accusative, a zero-padded DD.MM, and a duplicate suffix. Every amount on the form
// is still server-computed; nothing here ever touches an amount, so there is no float/minor-unit
// question to get wrong. What it produces is a REAL title: the placeholder is grey in the field,
// but it is saved verbatim as the expense's name (pattern 12: «серый = плейсхолдер-значение ·
// тёмный 600 = ручной ввод»). Erased and left empty → the feed falls back to the category name,
// which is a rendering concern elsewhere, not this module's job.
//
// Pattern 12, verbatim from the mockups:
//   «Завтрак» 8:00–12:30 · «Обед» 12:30–17:30 · «Ужин» 17:30–24:00 · «Поздний ужин» 0:00–8:00;
//   для остальных категорий — «Магазин в пятницу, 21.08»; дубли за день получают «(2)».
// Lower bound INCLUSIVE, upper bound EXCLUSIVE — 12:30 is already «Обед», 17:30 already «Ужин».
//
// TIME IS READ IN LOCAL TIME, deliberately. The brief says «Еда по локальному времени»: a dinner
// typed at 21:00 on a Greek island must read «Ужин», not whatever UTC thinks the hour is.
// `Date#getHours()`/`getMinutes()` are local by definition, so no timezone arithmetic happens here.
//
// WHY THE `YYYY-MM-DD` STRING IS PARSED BY HAND, and not via `new Date(iso)`: `new Date("2026-08-21")`
// parses as UTC MIDNIGHT, so west of Greenwich it renders as the 20th — the dinner silently moves to
// the previous day, and with it the weekday. `src/lib/dates.ts` has the same note and the same
// hand-rolled parse, but its `parseDay` is module-private (it exports only `formatDayLabel`, which
// produces «Сегодня»/«11 июня» — a different shape from the «в пятницу, 21.08» this pattern needs).
// Rather than widen that module's API from here, the two lines of parsing live locally. If a third
// caller ever needs it, promote it into dates.ts as a shared export.
//
// That parse is EXPORTED ({@link parseLocalDay}) purely so the local-midnight contract can be pinned
// by the spec. Asserting it through `formatAutoTitle` alone is not enough: a weekday survives the
// UTC-midnight bug on every host EAST of Greenwich (Europe/Minsk, where this is developed, reads
// «2026-08-21» as Fri 03:00 — still Friday), so a weekday assertion is green there no matter which
// parse is used. The instant itself is the discriminator — local midnight vs the offset hour — and
// only a direct assertion on the returned Date can see it. No caller outside the spec should use it.

/** The four meal windows of pattern 12. */
export type Meal = "breakfast" | "lunch" | "dinner" | "late";

/** The Russian word each window puts at the head of the title. */
const MEAL_WORD: Record<Meal, string> = {
  breakfast: "Завтрак",
  lunch: "Обед",
  dinner: "Ужин",
  late: "Поздний ужин",
};

/** Window edges as minutes-since-local-midnight. Lower inclusive, upper exclusive. */
const BREAKFAST_FROM = 8 * 60; // 08:00
const LUNCH_FROM = 12 * 60 + 30; // 12:30
const DINNER_FROM = 17 * 60 + 30; // 17:30

/**
 * Russian weekday in the ACCUSATIVE, with its preposition, indexed by `Date#getDay()`
 * (0 = Sunday). The preposition is «в» for six of the seven days and «во» before «вторник» —
 * Russian inserts the vowel before the consonant cluster «вт». «в вторник» is simply wrong, and it
 * is the single most likely thing to be got wrong here, so the pair is stored together rather than
 * assembled from a bare weekday list at the call site.
 */
const WEEKDAY_ACCUSATIVE: readonly string[] = [
  "в воскресенье", // 0
  "в понедельник", // 1
  "во вторник", // 2  ← the preposition changes
  "в среду", // 3
  "в четверг", // 4
  "в пятницу", // 5
  "в субботу", // 6
];

/**
 * Parse a `YYYY-MM-DD` calendar day (a full ISO timestamp is tolerated — the date part is used) into
 * a Date standing at LOCAL midnight of that day. Returns null for anything malformed or non-existent
 * (e.g. `2026-02-30`), so the caller can degrade to a title without a date rather than render
 * «NaN.NaN».
 *
 * `new Date(value)` is NOT equivalent and must never replace this: it reads the string as UTC
 * midnight, which is a different instant on every host with a non-zero offset, and a different
 * CALENDAR DAY (and weekday) on every host west of Greenwich.
 *
 * Exported only so the spec can assert that returned instant directly — see the module header. The
 * form code goes through {@link formatAutoTitle}.
 */
export function parseLocalDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec((value ?? "").trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  // Building the LOCAL date and reading it back catches the JS Date rollover (2026-02-30 → March 2).
  const local = new Date(year, month - 1, day);
  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== day) {
    return null;
  }
  return local;
}

/** Two digits, zero-padded — «21.08», never «21.8» (pattern 12 shows both parts padded). */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The meal window a LOCAL clock reading falls into (pattern 12).
 *
 *   08:00–12:30 → breakfast «Завтрак»
 *   12:30–17:30 → lunch     «Обед»
 *   17:30–24:00 → dinner    «Ужин»
 *   00:00–08:00 → late      «Поздний ужин»
 *
 * Lower bound inclusive, upper exclusive: 12:29 is still breakfast, 12:30 is already lunch.
 */
export function mealForTime(at: Date): Meal {
  const minutes = at.getHours() * 60 + at.getMinutes();
  if (minutes < BREAKFAST_FROM) return "late"; // 00:00–07:59
  if (minutes < LUNCH_FROM) return "breakfast"; // 08:00–12:29
  if (minutes < DINNER_FROM) return "lunch"; // 12:30–17:29
  return "dinner"; // 17:30–23:59
}

/** Input to {@link formatAutoTitle}. */
export interface AutoTitleInput {
  /** The chosen category's display name, e.g. «Еда» / «Магазин». */
  categoryName: string;
  /**
   * The category's `supports_alcohol` flag. It — NOT the name — decides whether this is a meal:
   * true → the title heads with the meal word, false → «{Категория} в пятницу, 21.08».
   */
  supportsAlcohol: boolean;
  /** The expense's calendar day, `YYYY-MM-DD` (the wire shape of `Expense.date`). */
  date: string;
  /**
   * The meal window. For today it comes from {@link mealForTime}; for another day the clock says
   * nothing, so the date panel's chips pick it (default «Ужин»). `null` — or a non-meal category —
   * means no meal word.
   */
  meal: Meal | null;
  /** 1 = no suffix. 2 → « (2)», 3 → « (3)» — the same-day duplicate marker. */
  ordinal: number;
}

/**
 * Build the auto-title: «Ужин в пятницу, 21.08» · «Магазин в четверг, 20.08» · a same-day duplicate
 * gets « (2)».
 *
 * Degradations, all deliberate and all silent (the field is a placeholder the user may overwrite —
 * it must never show machine noise):
 *   - unparseable `date` → the head word alone, no «, DD.MM» tail;
 *   - non-meal category with a blank name → «» (empty), and the feed falls back to the category;
 *   - `ordinal` below 2 (or not finite) → no suffix.
 */
export function formatAutoTitle(input: AutoTitleInput): string {
  const { categoryName, supportsAlcohol, date, meal, ordinal } = input;

  // The head: the meal word only for a category the bill can carry drinks on; otherwise the
  // category's own name. A food category with no meal chosen also falls back to the name.
  const head =
    supportsAlcohol && meal !== null ? MEAL_WORD[meal] : (categoryName ?? "").trim();
  if (head === "") return "";

  const day = parseLocalDay(date);
  const base =
    day === null
      ? head
      : `${head} ${WEEKDAY_ACCUSATIVE[day.getDay()]}, ${pad2(day.getDate())}.${pad2(
          day.getMonth() + 1,
        )}`;

  const n = Math.trunc(ordinal);
  return Number.isFinite(n) && n >= 2 ? `${base} (${n})` : base;
}

/** Escape a string for literal use inside a RegExp (titles carry «.», «(», «)»). */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The ordinal a NEW bill should take, given the titles already recorded for that same day.
 *
 * `base` is the suffix-free title ({@link formatAutoTitle} with `ordinal: 1`). A title counts as
 * taken when it is exactly `base` or exactly `base (N)`. The answer is the SMALLEST free ordinal
 * ≥ 1, so «Ужин в пятницу, 21.08» → « (2)» → « (3)», and a hole left by an erased or renamed
 * earlier bill is reused instead of the counter drifting upward forever.
 *
 * Comparison is on trimmed text: the stored title is what the user sees, and a stray space must not
 * mint a phantom duplicate.
 */
export function nextOrdinal(existingTitles: readonly string[], base: string): number {
  const trimmedBase = (base ?? "").trim();
  if (trimmedBase === "") return 1;

  const pattern = new RegExp(`^${escapeRegExp(trimmedBase)}(?: \\((\\d+)\\))?$`);
  const taken = new Set<number>();

  for (const title of existingTitles) {
    const match = pattern.exec((title ?? "").trim());
    if (!match) continue;
    // No capture group → the bare base, which occupies ordinal 1.
    taken.add(match[1] === undefined ? 1 : Number(match[1]));
  }

  let n = 1;
  while (taken.has(n)) n += 1;
  return n;
}
