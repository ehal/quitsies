// greek-trip.test.ts — proves the reconciled Greek-trip fixtures parse cleanly through the REAL
// zod DTOs (so any drift from the shipped backend shape fails here), and that the deliberate
// LEGACY/design-shaped negative fixture FAILS parse (the "don't trust the wire" gate, T-05-09).

import { describe, expect, it } from "vitest";

import {
  Balances,
  ExpenseRead,
  ExpenseResult,
  Jwt,
  ListItem,
  Paginated,
  Person,
  ReceiptRead,
  Reports,
  Settlement,
  ShoppingList,
  ShoppingListDetail,
  Trip,
  User,
} from "../../api/dto";
import * as greek from "./greek-trip";

describe("greek-trip fixtures — parse through the real DTOs", () => {
  it("Trip parses", () => {
    expect(() => Trip.parse(greek.trip)).not.toThrow();
  });

  it("every Person parses (payer nodes have settled_by === null)", () => {
    for (const p of greek.persons) expect(() => Person.parse(p)).not.toThrow();
    const payers = greek.persons.filter((p) => p.settled_by === null);
    expect(payers).toHaveLength(3); // 3 couples => 3 payer nodes
  });

  it("Balances parses (money as strings)", () => {
    expect(() => Balances.parse(greek.balances)).not.toThrow();
  });

  it("the all-settled Balances variant parses and has empty edges", () => {
    expect(() => Balances.parse(greek.balancesAllSettled)).not.toThrow();
    expect(greek.balancesAllSettled.edges).toEqual([]);
  });

  it("the history feed parses as Paginated(ExpenseRead) and includes a disabled row", () => {
    expect(() => Paginated(ExpenseRead).parse(greek.historyPage)).not.toThrow();
    expect(greek.expenseRows.some((e) => e.status === "disabled")).toBe(true);
  });

  it("the Taverna ExpenseResult detail parses (breakdown + balances)", () => {
    expect(() => ExpenseResult.parse(greek.tavernaDetail)).not.toThrow();
  });

  it("Reports parses and includes a €0.00 category (the calm .zero row)", () => {
    expect(() => Reports.parse(greek.reports)).not.toThrow();
    expect(greek.reports.by_category.some((c) => c.total === "0.00")).toBe(true);
  });

  it("the settlement feed parses as Paginated(Settlement)", () => {
    expect(() => Paginated(Settlement).parse(greek.settlementsPage)).not.toThrow();
    for (const s of greek.settlements) expect(() => Settlement.parse(s)).not.toThrow();
  });

  it("the ReceiptRead parses and its url is the auth-gated serve path", () => {
    expect(() => ReceiptRead.parse(greek.receipt)).not.toThrow();
    expect(greek.receipt.url).toBe(`/api/receipts/${greek.RECEIPT_ID}/`);
  });

  it("the auth user + jwt fixtures parse", () => {
    expect(() => User.parse(greek.user)).not.toThrow();
    expect(() => Jwt.parse(greek.jwt)).not.toThrow();
  });

  it("every shopping list card parses, and the archived one names its expense", () => {
    for (const card of greek.shoppingListCards) {
      expect(() => ShoppingList.parse(card)).not.toThrow();
    }
    const archived = greek.shoppingListCards.find((c) => c.state === "archived")!;
    expect(archived.expense).toBe(greek.EXPENSE_IDS.market);
    expect(archived.open_count).toBe(0);
  });

  it("the list detail parses and its counts agree with its rows", () => {
    expect(() => ShoppingListDetail.parse(greek.supermarketDetail)).not.toThrow();
    // The fixture would be lying if its card counts disagreed with the rows it carries — and
    // every partition/progress assertion downstream reads both.
    expect(greek.supermarketDetail.items).toHaveLength(greek.supermarketDetail.total_count);
    expect(greek.supermarketDetail.items.filter((i) => !i.is_checked)).toHaveLength(
      greek.supermarketDetail.open_count,
    );
  });

  it("a ticked row carries BOTH who ticked it and when (the pair the server constrains)", () => {
    for (const item of greek.supermarketItems) {
      expect(() => ListItem.parse(item)).not.toThrow();
      expect(item.checked_at === null).toBe(!item.is_checked);
      expect(item.checked_by_person === null).toBe(!item.is_checked);
    }
  });
});

describe("greek-trip negative fixture — don't trust the wire", () => {
  it("the legacy/design-shaped balances payload FAILS Balances.safeParse", () => {
    // perPayer/payerId/net + fromPayerId/toPayerId + money-as-number — all wrong vs the real shape.
    expect(Balances.safeParse(greek.legacyBalancesPayload).success).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// THE KEY ITSELF, not the parsed value — `expense_status` on the shopping card
// (apps/shopping/services.py::serialize_list, emitted on EVERY card).
//
// The parse tests above cannot catch a MISSING key here, and that is the point: `expense_status`
// is `StatusEnum.nullable().default(null)` (api/dto.ts), so a card with the key absent parses
// exactly like one with the key null. A fixture that omits it therefore models a server that no
// longer exists while every test around it stays green — which is finding 33's mechanism
// (`personal_items` vs `personal_line_items` shipped with both halves green). Assert on presence.
// --------------------------------------------------------------------------- //
describe("greek-trip — the shopping cards carry every key the server always sends", () => {
  it.each(greek.shoppingListCards.map((card, i) => [i, card] as const))(
    "shoppingListCards[%i] has `expense_status` PRESENT, not merely nullish",
    (_i, card) => {
      expect("expense_status" in card).toBe(true);
      expect([null, "active", "disabled"]).toContain(card.expense_status);
    },
  );

  it("answers null exactly when the list never became an expense", () => {
    // `_expense_status` returns None iff `expense_id is None`. A fixture that disagreed would let a
    // card test pass against a state the server cannot produce — an expense id with no status, or
    // a status with no expense.
    for (const card of greek.shoppingListCards) {
      expect(card.expense_status === null).toBe(card.expense === null);
    }
  });

  it("carries onto the Л2 detail shapes too — the banner asks the same question", () => {
    expect("expense_status" in greek.supermarketDetail).toBe(true);
    expect("expense_status" in greek.wineDetail).toBe(true);
  });
});
