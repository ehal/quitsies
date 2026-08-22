// alcoholHints.test.ts — the alcohol dictionary (Ф5 «Тесты: Словарь алко-подсказки, позитив/негатив»).

import { describe, expect, it } from "vitest";

import { alcoholSuggestions, looksLikeAlcohol } from "./alcoholHints";

describe("looksLikeAlcohol — positives", () => {
  it.each([
    "вино белое",
    "Вино",
    "вина красные",
    "винный набор",
    "пиво ×6",
    "Пива тёмного",
    "джин",
    "узо",
    "ракия",
    "сидр",
    "водка",
    "виски",
    "просекко",
    "шампанское",
    "игристое",
    "вермут",
    "коньяк",
    "текила",
    "лимончелло",
    "метакса",
    "рецина",
    "ципуро",
    "граппа",
    "Ouzo 700ml",
    "prosecco",
    "craft beer",
    "red wine",
  ])("%s reads as alcohol", (title) => {
    expect(looksLikeAlcohol(title)).toBe(true);
  });
});

describe("looksLikeAlcohol — negatives (the false friends this exists for)", () => {
  it.each([
    "виноград",
    "виноградный сок",
    "виноградный уксус",
    "винегрет",
    "винт мебельный",
    "ромашковый чай",
    "ромашка аптечная",
    "вискозная салфетка",
    "джинсы",
    "молоко",
    "вода 6 л",
    "хлеб",
    "оливки",
    "бумажные полотенца",
    "сыр фета",
  ])("%s does NOT read as alcohol", (title) => {
    expect(looksLikeAlcohol(title)).toBe(false);
  });

  it("does not suggest a flag for a drink that says it is not alcohol", () => {
    expect(looksLikeAlcohol("безалкогольное пиво")).toBe(false);
    expect(looksLikeAlcohol("Пиво безалкогольное 0,0%")).toBe(false);
  });

  it("is not fooled by one good word among false friends", () => {
    expect(looksLikeAlcohol("виноград и винегрет")).toBe(false);
  });

  it("still catches the real thing next to a false friend", () => {
    expect(looksLikeAlcohol("виноград и вино")).toBe(true);
  });

  it("ignores an empty title", () => {
    expect(looksLikeAlcohol("")).toBe(false);
    expect(looksLikeAlcohol("   ")).toBe(false);
  });
});

describe("alcoholSuggestions — «Пометить все N»", () => {
  const rows = [
    { title: "Молоко", is_alcohol: false },
    { title: "Вино белое", is_alcohol: false },
    { title: "Пиво", is_alcohol: false },
    { title: "Узо", is_alcohol: true }, // already flagged — nothing to ask
  ];

  it("returns the indexes of the rows worth asking about", () => {
    expect(alcoholSuggestions(rows)).toEqual([1, 2]);
  });

  it("does not re-ask about a row the person already flagged", () => {
    expect(alcoholSuggestions(rows)).not.toContain(3);
  });

  it("returns nothing for a batch with no alcohol in it", () => {
    expect(alcoholSuggestions([{ title: "Хлеб", is_alcohol: false }])).toEqual([]);
  });

  it("keeps two identical titles as two separate answers", () => {
    // Someone may want one bottle flagged and the other not; matching by title would merge them.
    expect(
      alcoholSuggestions([
        { title: "Вино", is_alcohol: false },
        { title: "Вино", is_alcohol: false },
      ]),
    ).toEqual([0, 1]);
  });
});
