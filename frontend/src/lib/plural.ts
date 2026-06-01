// plural.ts — Russian count-form selection (presentation-only).
//
// Russian nouns take three count forms keyed by the count: `one` (1, 21, 31…), `few`
// (2–4, 22–24…) and `many` (0, 5–20, 11–14…). The UI had hard-coded a single form per
// place (e.g. always «участников»), which reads correctly only inside that form's range
// (so «6 участников» is fine but «4 участников» / «2 человек» are wrong). This helper
// picks the right form so the count + noun always agree. NO money, NO i18n framework —
// a tiny pure function used for participant/payer/wallet/operation counts.

/** Pick the Russian count form for `n` (1 → one, 2-4 → few, else many). */
export function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** «N участник/участника/участников» — the noun only (caller prepends the number). */
export function participantsWord(n: number): string {
  return pluralRu(n, "участник", "участника", "участников");
}
