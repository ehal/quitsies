// categoryLabel.ts — presentation-only Russian display label for a category name.
//
// The backend seeds the three default categories with ENGLISH names ("Food"/"Store"/
// "Excursion"). The add-expense form already shows Russian tiles ("Еда"/"Магазин"/
// "Экскурсия"), but history / reports / the expense-detail header render the RAW server
// name — so the same category reads "Food" on one screen and "Еда" on another. This maps
// the known defaults (either vocabulary) to the canonical Russian label and passes any
// custom category name through unchanged. Display-only; the stored category is untouched.
//
// ONLY the English seeded names are translated; any already-Russian name (including the reports
// vocabulary's «Экскурсии») passes through UNCHANGED — both so we never second-guess a localized
// backend and so the singular/plural the server chose is preserved. Keys mirror the English half of
// add-expense's categoryNameToSlug.
const EN_TO_RU: Record<string, string> = {
  food: "Еда",
  store: "Магазин",
  excursion: "Экскурсия",
  excursions: "Экскурсия",
};

/** Translate a seeded English default name to its Russian label; every other name passes through. */
export function categoryLabel(name: string): string {
  return EN_TO_RU[name.trim().toLowerCase()] ?? name;
}
