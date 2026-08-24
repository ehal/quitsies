// handlers.checkout.test.ts — the DEFAULT checkout handler has to answer the request it was sent.
//
// WHY A TEST FOR A TEST DOUBLE. The checkout is the one call in the shopping feature that moves
// money: `item_ids` freezes what the bill was for, `payer` decides whose wallet it lands in, and
// `total` is the receipt. The default MSW handler used to ignore the body entirely and reply with
// a fixed payload — so any test that exercised the checkout through it passed no matter what the
// client actually posted. Indirect coverage of the payload was impossible BY CONSTRUCTION, which
// is the same shape of hole that let the Ф2/Ф3 dish list ship dead with both branches green.
//
// This file pins the handler's honesty, so a future rewrite that quietly goes back to a canned
// answer fails here rather than silently un-testing every screen that leans on it.

import { describe, expect, it } from "vitest";

import { checkoutList } from "../api/shopping";
import * as greek from "./fixtures/greek-trip";

const LIST_ID = greek.SHOPPING_LIST_IDS.supermarket;
const BASKET = greek.supermarketItems.filter((row) => row.is_checked).map((row) => row.id);

function body(overrides: Partial<Parameters<typeof checkoutList>[1]> = {}) {
  return {
    total: "64.30",
    payer: greek.PERSON_IDS.vika,
    item_ids: BASKET,
    alcohol_total: null,
    alcohol_persons: [],
    date: "2026-08-22",
    ...overrides,
  };
}

describe("the default checkout handler reflects what it was sent", () => {
  it("archives exactly the rows the request named, not the whole list", async () => {
    const dropped = BASKET[0];
    const result = await checkoutList(LIST_ID, body({ item_ids: BASKET.slice(1) }));

    expect(result.list.items.map((row) => row.id)).toEqual(BASKET.slice(1));
    expect(result.list.items.map((row) => row.id)).not.toContain(dropped);
    expect(result.list.state).toBe("archived");
    expect(result.list.total_count).toBe(BASKET.length - 1);
  });

  it("carries everything that was NOT bought onto a new list", async () => {
    const result = await checkoutList(LIST_ID, body());
    const notBought = greek.supermarketItems.filter((row) => !BASKET.includes(row.id));

    expect(result.new_list).not.toBeNull();
    expect(result.new_list!.items.map((row) => row.id)).toEqual(notBought.map((row) => row.id));
    expect(result.new_list!.state).toBe("active");
  });

  it("returns no carry-over list when the whole list went through the till", async () => {
    const everything = greek.supermarketItems.map((row) => row.id);
    const result = await checkoutList(LIST_ID, body({ item_ids: everything }));

    expect(result.new_list).toBeNull();
    expect(result.list.items).toHaveLength(everything.length);
  });

  it("puts the typed receipt total and the shopper's day on the bill it answers with", async () => {
    const result = await checkoutList(LIST_ID, body({ total: "12.34", date: "2026-08-19" }));

    // MONEY IS A STRING on the wire, and the handler must not round-trip it through a number.
    expect(result.expense.expense.total).toBe("12.34");
    expect(result.expense.expense.date).toBe("2026-08-19");
  });

  it("answers for the list that was actually posted to", async () => {
    const wineIds = greek.wineDetail.items.map((row) => row.id);
    const result = await checkoutList(
      greek.SHOPPING_LIST_IDS.wine,
      body({ item_ids: wineIds.slice(0, 2) }),
    );

    expect(result.list.id).toBe(greek.SHOPPING_LIST_IDS.wine);
    expect(result.list.items.map((row) => row.id)).toEqual(wineIds.slice(0, 2));
    expect(result.new_list!.items.map((row) => row.id)).toEqual(wineIds.slice(2));
  });

  it("says the bill it just minted is alive — the card's arrow hangs off that", async () => {
    const result = await checkoutList(LIST_ID, body());
    expect(result.list.expense).toBe(greek.EXPENSE_IDS.taverna);
    expect(result.list.expense_status).toBe("active");
  });
});
