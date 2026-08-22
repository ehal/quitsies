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

/** «N перевод/перевода/переводов» — the netted transfer rows on the balances screen. */
export function transfersWord(n: number): string {
  return pluralRu(n, "перевод", "перевода", "переводов");
}

/** «N операция/операции/операций» — the non-money item count in a history day header. */
export function operationsWord(n: number): string {
  return pluralRu(n, "операция", "операции", "операций");
}

/** «N кошелёк/кошелька/кошельков» — payer nodes, phrased as wallets on the balances screen. */
export function walletsWord(n: number): string {
  return pluralRu(n, "кошелёк", "кошелька", "кошельков");
}

/** «N счёт/счёта/счетов» — bills, in the reports hero and each category row. */
export function billsWord(n: number): string {
  return pluralRu(n, "счёт", "счёта", "счетов");
}

/** «N человек/человека/человек» — heads, where «участник» would be too formal. */
export function peopleWord(n: number): string {
  return pluralRu(n, "человек", "человека", "человек");
}

/** «N пункт/пункта/пунктов» — rows on a shopping list (Ф5). Never money: this counts things. */
export function itemsWord(n: number): string {
  return pluralRu(n, "пункт", "пункта", "пунктов");
}

/** «N список/списка/списков» — shopping lists in a trip (Ф5). */
export function listsWord(n: number): string {
  return pluralRu(n, "список", "списка", "списков");
}

/**
 * The collective numeral phrase the split story uses: «на пятерых», «на двоих».
 *
 * Russian counts a group of people with a collective numeral, and «на 5 человек» — the shape a
 * template produces — reads like a form field next to «Ели все шестеро». The words only exist up
 * to ten in common use, so beyond that it falls back to the digits, which at that size is what a
 * person would say anyway.
 */
const COLLECTIVE_NA: readonly string[] = [
  "", // 0 — never rendered (a layer with no members has no sentence)
  "на одного",
  "на двоих",
  "на троих",
  "на четверых",
  "на пятерых",
  "на шестерых",
  "на семерых",
  "на восьмерых",
  "на девятерых",
  "на десятерых",
];

/** «на пятерых» for 1–10; «на 14 человек» beyond that; "" for a count of 0 or less. */
export function naCollective(n: number): string {
  if (n <= 0) return "";
  return COLLECTIVE_NA[n] ?? `на ${n} ${peopleWord(n)}`;
}
