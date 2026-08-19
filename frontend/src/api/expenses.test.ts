// expenses.test.ts — CR-01/WR-01 regression for the composite-write API wrappers.
//
// The backend's _serialize_expense_result emits the SAME enriched shape for create, edit, and
// idempotency replay: {expense, breakdown(+food/alcohol components), participations, payments,
// alcohol_lines, receipt, balances}. createExpense + editExpense must parse that through
// ExpenseDetail, NOT the pre-phase narrow ExpenseResult (zod strips unknown keys by default, so the
// narrow schema would silently DROP every enriched key — the CR-01 bug). These tests drive the REAL
// wrappers against the shared MSW server (whose POST/PUT /api/expenses/ handlers return the enriched
// greek.tavernaDetail fixture) and assert the enriched keys SURVIVE the boundary.

import { describe, expect, it } from "vitest";

import * as greek from "../test/fixtures/greek-trip";
import { createExpense, editExpense, type ExpenseWriteBody } from "./expenses";

// The MSW server lifecycle is wired globally (src/test/setup.ts); its default handlers already serve
// the enriched greek.tavernaDetail for POST + PUT /api/expenses/, so no per-test override is needed.

/** A minimal valid composite write body (the field-name shape is exercised elsewhere). */
const writeBody: ExpenseWriteBody = {
  trip: greek.TRIP_ID,
  category: greek.CATEGORY_IDS.food,
  title: "Ужин в таверне",
  date: "2026-05-02",
  total: "186.40",
  participations: greek.persons.map((p) => ({ person: p.id, ate: true, drank: false })),
  alcohol: [],
  payments: [{ payer: greek.PERSON_IDS.zhenya, amount: "186.40" }],
};

describe("createExpense — returns the ENRICHED ExpenseDetail (CR-01)", () => {
  it("the create response keeps participations/payments/alcohol_lines/receipt + breakdown components", async () => {
    const result = await createExpense(writeBody, "idem-key-1");

    // The enriched top-level keys survive (they would be undefined if parsed via ExpenseResult).
    expect(result.participations.length).toBe(greek.tavernaDetail.participations.length);
    expect(result.payments).toEqual(greek.tavernaDetail.payments);
    expect(result.alcohol_lines).toEqual(greek.tavernaDetail.alcohol_lines);
    expect(result.receipt?.url).toContain("/api/receipts/");
    // The nested food/alcohol split components survive too (strings — never coerced to number).
    expect(result.breakdown.food_component).toBe(greek.tavernaDetail.breakdown.food_component);
    expect(result.breakdown.alcohol_component).toBe(greek.tavernaDetail.breakdown.alcohol_component);
    expect(typeof result.breakdown.food_component).toBe("string");
  });
});

describe("editExpense — returns the ENRICHED ExpenseDetail (CR-01)", () => {
  it("the edit response keeps the enriched keys (symmetric with create)", async () => {
    const result = await editExpense(greek.EXPENSE_IDS.taverna, writeBody, "поправил сумму");

    expect(result.participations.length).toBe(greek.tavernaDetail.participations.length);
    expect(result.alcohol_lines).toEqual(greek.tavernaDetail.alcohol_lines);
    expect(result.receipt?.url).toContain("/api/receipts/");
    expect(typeof result.breakdown.alcohol_component).toBe("string");
  });
});
