// money.test.ts — RED-first spec for the display-only money formatter.
//
// money.ts formats a single server decimal STRING into the design's decomposed parts
// (`.cur` = sign+symbol, integer digits, `.minor` = fraction) via Intl.NumberFormat —
// and performs ZERO arithmetic on money. The amount arrives as a string; Number(value)
// is used ONLY to feed Intl for display, never returned, never summed (CLAUDE.md "no
// client money math"; T-05-04). A guard test reads money.ts as source text and asserts
// it contains no reduce/+-summation over .amount/.total/.balance.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { deriveMinorUnits, formatParts } from "./money";

// --------------------------------------------------------------------------- //
// formatParts — decomposed { cur, integer, fraction } for the .cur/.minor spans.
// --------------------------------------------------------------------------- //
describe("formatParts — display-only decomposition", () => {
  it("formats a signed credit: +€ / 142 / .50", () => {
    const p = formatParts("142.50", "EUR", 2, { signed: true, kind: "credit" });
    expect(p.cur).toBe("+€");
    expect(p.integer).toBe("142");
    expect(p.fraction).toBe(".50");
  });

  it("formats a signed debit with a minus sign: −€ / 42 / .50", () => {
    const p = formatParts("42.50", "EUR", 2, { signed: true, kind: "debit" });
    expect(p.cur).toBe("−€"); // U+2212 MINUS SIGN, not a hyphen
    expect(p.integer).toBe("42");
    expect(p.fraction).toBe(".50");
  });

  it("a calm/zero value carries no sign: € / 0 / .00", () => {
    const p = formatParts("0.00", "EUR", 2, { signed: true, kind: "settled" });
    expect(p.cur).toBe("€");
    expect(p.integer).toBe("0");
    expect(p.fraction).toBe(".00");
  });

  it("unsigned (default) never prefixes a sign even for a positive value", () => {
    const p = formatParts("100.00", "EUR", 2);
    expect(p.cur).toBe("€");
    expect(p.integer).toBe("100");
    expect(p.fraction).toBe(".00");
  });

  it("minorUnits=0 currency (JPY) formats with NO fraction span", () => {
    const p = formatParts("500", "JPY", 0);
    expect(p.fraction).toBe(""); // no decimal/fraction for a 0-minor-unit currency
    expect(p.integer).toBe("500");
    expect(p.cur).toBe("¥");
  });

  it("preserves locale grouping in the integer (JPY 1500 → '1 500' in ru-RU)", () => {
    const p = formatParts("1500", "JPY", 0);
    expect(p.integer).toBe("1 500"); // ru-RU groups with a non-breaking space
    expect(p.fraction).toBe("");
  });

  it("does not lose the leading negative for an already-negative string when signed", () => {
    // Server may send a signed balance string; the kind drives the sign, magnitude is shown.
    const p = formatParts("-42.50", "EUR", 2, { signed: true, kind: "debit" });
    expect(p.cur).toBe("−€");
    expect(p.integer).toBe("42");
    expect(p.fraction).toBe(".50");
  });
});

// --------------------------------------------------------------------------- //
// deriveMinorUnits — data-driven from the currency (never hardcoded to 2).
// --------------------------------------------------------------------------- //
describe("deriveMinorUnits — data-driven from currency", () => {
  it.each([
    ["EUR", 2],
    ["USD", 2],
    ["JPY", 0],
    ["BHD", 3],
  ])("deriveMinorUnits(%s) === %i", (currency, expected) => {
    expect(deriveMinorUnits(currency)).toBe(expected);
  });

  it("defaults to 2 for an unknown/garbage currency", () => {
    expect(deriveMinorUnits("ZZZ")).toBe(2);
  });
});

// --------------------------------------------------------------------------- //
// GUARD: no money math. money.ts must NOT sum/derive server amounts. This mirrors
// the backend AST float-guard intent — a regex over the source text fails the build
// if a reduce/+-summation over .amount/.total/.balance ever creeps in (T-05-04).
// --------------------------------------------------------------------------- //
describe("no money math", () => {
  // Resolve from the Vitest cwd (= frontend/). Under jsdom `import.meta.url` is an http:
  // URL, so fileURLToPath rejects it — read the source by its repo-relative path instead.
  const src = readFileSync(resolve(process.cwd(), "src/lib/money.ts"), "utf8");
  // Strip line comments and block comments so a comment mentioning the banned tokens
  // (to explain the rule) does not trip the guard — we assert over CODE only.
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, ""))
    .join("\n");

  it("contains no Array.reduce(", () => {
    expect(code).not.toMatch(/\.reduce\s*\(/);
  });

  it("contains no +-summation over .amount / .total / .balance", () => {
    // e.g. `a + Number(x.amount)`, `acc + b.total`, `x.balance + y.balance`
    expect(code).not.toMatch(/\+\s*[A-Za-z0-9_.()]*\.(amount|total|balance)\b/);
    expect(code).not.toMatch(/\.(amount|total|balance)\b[^\n]*\+/);
  });
});
