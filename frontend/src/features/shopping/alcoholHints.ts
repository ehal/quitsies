// alcoholHints.ts — «похоже на алкоголь — пометить?» (Л3). Pure, no React, no network.
//
// A DICTIONARY SUGGESTION, NEVER A DECISION. The design is explicit: the app may notice that
// «вино белое» is probably wine and offer the flag; the human answers. That is why this module
// returns a boolean the UI renders as a QUESTION, and why nothing downstream reads it — the flag
// that reaches the server is always the one a person left set.
//
// It matters because the flag has money consequences at checkout: flagged rows are what the
// «Алкоголь из чека» section collects, and the alcohol sum is split over drinkers rather than the
// whole group. Guessing silently would move money; guessing out loud costs one tap.
//
// MATCHING: word stems + a short suffix, not substrings. «вино» is inside «виноград», and a
// substring matcher would put grapes on the drinkers' bill. So a word matches a stem only when
// what follows the stem is at most three letters of inflection («вин|о», «вин|ный», «пив|а»),
// which «вин|оград» (five) fails — and a small deny list covers the words that slip through
// anyway.

/** Stems, matched against a word plus at most {@link MAX_INFLECTION} trailing letters. */
const ALCOHOL_STEMS: readonly string[] = [
  // Russian
  "вин", // вино, вина, винный  (NOT виноград — see DENY)
  "пив", // пиво, пива, пивной
  "джин",
  "узо",
  "ракия",
  "ракы",
  "сидр",
  "водк",
  "виски",
  "вискар",
  "ром", // ромовый; «ромашка» falls outside the suffix window
  "ромов",
  "текил",
  "коньяк",
  "шампанск",
  "игрист",
  "просекко",
  "вермут",
  "ликёр",
  "ликер",
  "бренди",
  "мартини",
  "абсент",
  "портвейн",
  "лимончелло",
  "метакса",
  "цикудь",
  "ципуро",
  "рецина",
  "чача",
  "граппа",
  "кальвадос",
  "самбук",
  "наливк",
  "настойк",
  "глинтвейн",
  "апероль",
  "кампари",
  "бурбон",
  "мескаль",
  "саке",
  "сангри",
  // Latin — the labels on a Greek supermarket shelf
  "wine",
  "beer",
  "gin",
  "rum",
  "vodka",
  "whisky",
  "whiskey",
  "ouzo",
  "raki",
  "tsipouro",
  "metaxa",
  "retsina",
  "prosecco",
  "cider",
  "tequila",
  "brandy",
  "liqueur",
  "vermouth",
  "champagne",
];

/**
 * Words that START with an alcohol stem but are not alcohol. Checked per word, before the stems,
 * so one false friend cannot be rescued by another word in the same title.
 */
const DENY_PREFIXES: readonly string[] = [
  "виноград", // сок, гроздь, уксус — the reason this module is not a substring match
  "винегрет",
  "винт",
  "ромашк", // ромашковый чай
  "вискоз",
  "джинс",
];

/**
 * A whole-title escape hatch: «безалкогольное пиво» is beer-shaped and is not alcohol. The phrase
 * is checked on the RAW title because it modifies the whole line, not one word.
 */
const NON_ALCOHOLIC_MARKERS: readonly string[] = ["безалкогольн", "б/а", "0,0%", "0.0%"];

/** How much inflection may follow a stem before the word stops being that word. */
const MAX_INFLECTION = 3;

/** Split a title into comparable words (lowercased, punctuation dropped). */
function wordsOf(title: string): string[] {
  return title
    .toLocaleLowerCase("ru")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

function matchesStem(word: string): boolean {
  return ALCOHOL_STEMS.some(
    (stem) => word.startsWith(stem) && word.length - stem.length <= MAX_INFLECTION,
  );
}

/**
 * True when the title looks like alcohol and the UI should ASK.
 *
 * Never call this to SET a flag — call it to offer one.
 */
export function looksLikeAlcohol(title: string): boolean {
  const lower = title.toLocaleLowerCase("ru");
  if (NON_ALCOHOLIC_MARKERS.some((marker) => lower.includes(marker))) return false;
  return wordsOf(title).some(
    (word) => !DENY_PREFIXES.some((deny) => word.startsWith(deny)) && matchesStem(word),
  );
}

/**
 * The rows of a batch that should be asked about — «несколько похожих строк — одно действие
 * „Пометить все N"».
 *
 * Returns the INDEXES into the batch, so the caller can flip exactly those rows without matching
 * on titles (two identical «Вино» lines are two rows, and the person may want only one flagged).
 * Rows already flagged are not asked about again.
 */
export function alcoholSuggestions(rows: readonly { title: string; is_alcohol: boolean }[]): number[] {
  return rows.flatMap((row, index) =>
    !row.is_alcohol && looksLikeAlcohol(row.title) ? [index] : [],
  );
}
