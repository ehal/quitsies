// sections.test.ts — the card's "show this section?" rule (Ф0 fix 5).
//
// The bug this locks down: a bill with no alcohol rendered «Кто пил» with a counter reading 0 and
// an empty box beneath it. Zero members must mean the section is not rendered AT ALL — not
// rendered small, not rendered greyed.

import { describe, expect, it } from "vitest";

import { shouldShowSection } from "./sections";

describe("shouldShowSection", () => {
  it("is false for zero members — the «Кто пил · 0» case", () => {
    expect(shouldShowSection([])).toBe(false);
  });

  it("is false when the field is absent from the response shape", () => {
    expect(shouldShowSection(undefined)).toBe(false);
    expect(shouldShowSection(null)).toBe(false);
  });

  it("is true from the first member onwards", () => {
    expect(shouldShowSection([7])).toBe(true);
    expect(shouldShowSection([7, 11, 13])).toBe(true);
  });

  it("does not care what the members are — it counts, it never inspects", () => {
    expect(shouldShowSection([{ id: 11, amount: "0.00" }])).toBe(true);
  });
});
