// greek-trip.test.ts — proves the reconciled Greek-trip fixtures parse cleanly through the REAL
// zod DTOs (so any drift from the shipped backend shape fails here), and that the deliberate
// LEGACY/design-shaped negative fixture FAILS parse (the "don't trust the wire" gate, T-05-09).

import { describe, expect, it } from "vitest";

import {
  Balances,
  ExpenseRead,
  ExpenseResult,
  Jwt,
  Paginated,
  Person,
  ReceiptRead,
  Reports,
  Settlement,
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
});

describe("greek-trip negative fixture — don't trust the wire", () => {
  it("the legacy/design-shaped balances payload FAILS Balances.safeParse", () => {
    // perPayer/payerId/net + fromPayerId/toPayerId + money-as-number — all wrong vs the real shape.
    expect(Balances.safeParse(greek.legacyBalancesPayload).success).toBe(false);
  });
});
