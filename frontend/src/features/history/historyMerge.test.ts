// historyMerge.test.ts — RED-first executable spec for the pure history-ledger composition.
//
// HIST-01's real API is TWO flat cursor feeds (GET /api/expenses/?trip= + GET /api/settlements/?trip=)
// with NO server day-grouping and NO per-day tally (05-RESEARCH "History" row; FOLLOW-UP-4). The SPA
// composes ONE chronological ledger client-side. These tests pin that composition as PRESENTATION
// ONLY — ordering + day-bucketing + row-kind tagging — and forbid any money arithmetic:
//   - mergeLedger merges expenses + settlements into a flat list sorted date-desc then id-desc
//     (matching the backend `-date,-id` ordering), each row tagged with its kind.
//   - groupByDay buckets that flat list by calendar day, days in descending order, and a group
//     object carries NO money-total field (the no-tally guard — summing would be client money math).
//   - a disabled expense keeps its status flag through the merge (so the row can render struck-through).

import { describe, expect, it } from "vitest";

import type { ExpenseReadT, SettlementT } from "../../api/dto";
import { groupByDay, mergeLedger } from "./historyMerge";

// --------------------------------------------------------------------------- //
// Tiny typed fixtures spanning TWO calendar days (2026-05-02 and 2026-05-01).  //
// Ids are intentionally interleaved across days so a date-then-id sort is      //
// observable (not an accident of insertion order).                            //
// --------------------------------------------------------------------------- //
const TRIP = 1;

function expense(id: number, date: string, over: Partial<ExpenseReadT> = {}): ExpenseReadT {
  return {
    id,
    trip: TRIP,
    category: 1,
    title: "",
    date,
    total: "10.00",
    status: "active",
    payers: [],
    created_by: 42,
    created_at: `${date}T12:00:00Z`,
    ...over,
  };
}

function settlement(id: number, date: string): SettlementT {
  return {
    id,
    trip: TRIP,
    from_payer: 13,
    to_payer: 11,
    amount: "50.00",
    date,
    status: "active",
    created_by: 42,
    created_at: `${date}T12:00:00Z`,
  };
}

describe("mergeLedger — flat chronological order (date-desc, id-desc tiebreak)", () => {
  it("merges expenses + settlements into one list sorted by date desc then id desc", () => {
    const expenses = [
      expense(100, "2026-05-01"),
      expense(102, "2026-05-02"),
    ];
    const settlements = [
      settlement(200, "2026-05-02"),
      settlement(150, "2026-05-01"),
    ];

    const rows = mergeLedger(expenses, settlements);

    // 4 rows total — nothing dropped.
    expect(rows).toHaveLength(4);

    // Day 2026-05-02 first (newest), within it id desc (200 > 102); then 2026-05-01 (150 > 100).
    expect(rows.map((r) => [r.date, r.kind, r.id])).toEqual([
      ["2026-05-02", "settlement", 200],
      ["2026-05-02", "expense", 102],
      ["2026-05-01", "settlement", 150],
      ["2026-05-01", "expense", 100],
    ]);
  });

  it("tags each row with its kind and keeps the underlying item reachable", () => {
    const rows = mergeLedger([expense(100, "2026-05-01")], [settlement(200, "2026-05-01")]);

    const settlementRow = rows.find((r) => r.kind === "settlement");
    const expenseRow = rows.find((r) => r.kind === "expense");
    expect(settlementRow).toBeTruthy();
    expect(expenseRow).toBeTruthy();
    // The tagged row carries the ORIGINAL item (so the renderer reads server fields, never re-derives).
    expect(settlementRow!.item.amount).toBe("50.00");
    expect(expenseRow!.item.total).toBe("10.00");
  });

  it("preserves a disabled expense's status flag through the merge (struck-through rendering)", () => {
    const rows = mergeLedger([expense(104, "2026-05-01", { status: "disabled" })], []);
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("expense");
    expect(rows[0].kind === "expense" && rows[0].item.status).toBe("disabled");
  });

  it("is a pure read — does not mutate or reorder the input arrays", () => {
    const expenses = [expense(100, "2026-05-01"), expense(102, "2026-05-02")];
    const before = expenses.map((e) => e.id);
    mergeLedger(expenses, []);
    expect(expenses.map((e) => e.id)).toEqual(before);
  });
});

describe("groupByDay — structural day buckets (descending), NO money tally", () => {
  it("buckets the flat ledger by calendar day in descending order", () => {
    const rows = mergeLedger(
      [expense(100, "2026-05-01"), expense(102, "2026-05-02"), expense(101, "2026-05-02")],
      [settlement(200, "2026-05-01")],
    );

    const groups = groupByDay(rows);

    // Two day buckets, newest first.
    expect(groups.map((g) => g.dayKey)).toEqual(["2026-05-02", "2026-05-01"]);

    // Day 2 holds its two expenses (id desc: 102, 101); day 1 holds the settlement + the expense.
    expect(groups[0].rows.map((r) => [r.kind, r.id])).toEqual([
      ["expense", 102],
      ["expense", 101],
    ]);
    expect(groups[1].rows.map((r) => [r.kind, r.id])).toEqual([
      ["settlement", 200],
      ["expense", 100],
    ]);
  });

  it("a day-group object exposes NO money-total field (the no-tally guard, FOLLOW-UP-4)", () => {
    const groups = groupByDay(mergeLedger([expense(100, "2026-05-01")], []));
    const group = groups[0];
    // The group is exactly { dayKey, rows } — no `total`/`tally`/`sum`/`amount` money field.
    expect(Object.keys(group).sort()).toEqual(["dayKey", "rows"]);
    expect(group).not.toHaveProperty("total");
    expect(group).not.toHaveProperty("tally");
    expect(group).not.toHaveProperty("sum");
    expect(group).not.toHaveProperty("amount");
  });

  it("handles an empty ledger as zero day-groups (distinct from a loading state upstream)", () => {
    expect(groupByDay(mergeLedger([], []))).toEqual([]);
  });
});
