// parseItemLine.test.ts — the quantity parser (Ф5 «Тесты: Парсер количества»).

import { describe, expect, it } from "vitest";

import { parseItemLine, parseItemLines } from "./parseItemLine";

describe("parseItemLine — the multiplier tail", () => {
  it.each([
    ["молоко ×2", "×2"],
    ["молоко x2", "×2"],
    ["молоко х2", "×2"], // Cyrillic х — what a Russian keyboard actually types
    ["молоко *2", "×2"],
    ["молоко ×  2", "×2"],
    ["молоко×2", "×2"],
  ])("%s → %s", (line, qty) => {
    expect(parseItemLine(line)).toEqual({ title: "Молоко", qty_text: qty, is_alcohol: false });
  });
});

describe("parseItemLine — the measure tail", () => {
  it.each([
    ["помидоры 1 кг", "Помидоры", "1 кг"],
    ["салфетки 3 шт", "Салфетки", "3 шт"],
    ["вода 0,5 л", "Вода", "0,5 л"],
    ["мука 500 г", "Мука", "500 г"],
    ["сок 1.5 л", "Сок", "1.5 л"],
    ["сыр 200гр", "Сыр", "200 гр"],
    ["стаканы 6 штук", "Стаканы", "6 штук"],
  ])("%s → %s · %s", (line, title, qty) => {
    expect(parseItemLine(line)).toEqual({ title, qty_text: qty, is_alcohol: false });
  });
});

describe("parseItemLine — no tail", () => {
  it.each(["кофе молотый", "Хлеб", "бумажные полотенца"])("%s keeps its whole name", (line) => {
    const parsed = parseItemLine(line)!;
    expect(parsed.qty_text).toBe("");
    expect(parsed.title.toLocaleLowerCase("ru")).toBe(line.toLocaleLowerCase("ru"));
  });

  it("does not mistake a number inside the name for a quantity", () => {
    // «6 л» is part of what the bottle IS; the tail «×2» is the quantity (the Л2 mockup's row).
    expect(parseItemLine("вода 6 л ×2")).toEqual({
      title: "Вода 6 л",
      qty_text: "×2",
      is_alcohol: false,
    });
  });

  it("never reads a LEADING number as a quantity", () => {
    expect(parseItemLine("7 морей соус")).toEqual({
      title: "7 морей соус",
      qty_text: "",
      is_alcohol: false,
    });
  });

  it("leaves an unknown unit attached to the name", () => {
    expect(parseItemLine("помидоры 2 пакета")).toEqual({
      title: "Помидоры 2 пакета",
      qty_text: "",
      is_alcohol: false,
    });
  });
});

describe("parseItemLine — edges", () => {
  it("returns null for a blank line", () => {
    expect(parseItemLine("")).toBeNull();
    expect(parseItemLine("   ")).toBeNull();
  });

  it("strips pasted bullets and numbering", () => {
    expect(parseItemLine("- молоко ×2")?.title).toBe("Молоко");
    expect(parseItemLine("• хлеб")?.title).toBe("Хлеб");
    expect(parseItemLine("1. фета")?.title).toBe("Фета");
  });

  it("keeps a line that is ONLY a quantity as the name, rather than making a nameless row", () => {
    expect(parseItemLine("×2")).toEqual({ title: "×2", qty_text: "", is_alcohol: false });
    expect(parseItemLine("2 кг")).toEqual({ title: "2 кг", qty_text: "", is_alcohol: false });
  });

  it("leaves a name that carries its own capitals alone", () => {
    expect(parseItemLine("iPhone кабель")?.title).toBe("iPhone кабель");
    expect(parseItemLine("Coca-Cola ×2")?.title).toBe("Coca-Cola");
  });

  it("never guesses the alcohol flag — that is a human's answer", () => {
    expect(parseItemLine("вино белое ×2")?.is_alcohol).toBe(false);
  });
});

describe("parseItemLines — the whole textarea", () => {
  it("makes one row per line and skips the blanks (the Ф5 acceptance example)", () => {
    const rows = parseItemLines("молоко ×2\nпомидоры 1 кг\n\nвино белое\n");
    expect(rows).toEqual([
      { title: "Молоко", qty_text: "×2", is_alcohol: false },
      { title: "Помидоры", qty_text: "1 кг", is_alcohol: false },
      { title: "Вино белое", qty_text: "", is_alcohol: false },
    ]);
  });

  it("handles CRLF from a pasted note", () => {
    expect(parseItemLines("хлеб\r\nфета")).toHaveLength(2);
  });
});
