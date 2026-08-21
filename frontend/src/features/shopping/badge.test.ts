// badge.test.ts — the nav badge aggregate (Ф5 «Тесты: Агрегат бейджа»).

import { describe, expect, it } from "vitest";

import { openItemsTotal } from "./badge";

describe("openItemsTotal", () => {
  it("sums the unbought rows across every active list", () => {
    expect(
      openItemsTotal([
        { state: "active", open_count: 5 },
        { state: "active", open_count: 4 },
      ]),
    ).toBe(9);
  });

  it("ignores archived lists — a paid bill can never be shopped for again", () => {
    expect(
      openItemsTotal([
        { state: "active", open_count: 5 },
        { state: "archived", open_count: 7 },
      ]),
    ).toBe(5);
  });

  it("counts the OPEN rows, not the total ones", () => {
    // A list of 12 with 7 in the basket contributes 5 — the badge is «сколько ещё купить».
    expect(openItemsTotal([{ state: "active", open_count: 5 }])).toBe(5);
  });

  it("is zero for an empty trip and for a fully-shopped one", () => {
    expect(openItemsTotal([])).toBe(0);
    expect(openItemsTotal([{ state: "active", open_count: 0 }])).toBe(0);
  });
});
