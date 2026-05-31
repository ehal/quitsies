// historyMerge.ts — the PURE, non-monetary composition of the history ledger.
//
// HIST-01's real backend is TWO flat cursor feeds with NO server day-grouping and NO per-day tally
// (05-RESEARCH "History"; FOLLOW-UP-4): GET /api/expenses/?trip= (active + disabled ExpenseRead rows,
// ordered `-date,-id`) and a SEPARATE GET /api/settlements/?trip=. The SPA composes ONE chronological
// ledger client-side. This module is that composition and NOTHING else:
//
//   - mergeLedger  : tag each row with its kind ('expense' | 'settlement'), then sort the union by
//                    `date` DESC then `id` DESC (mirroring the backend `-date,-id`), with a final
//                    deterministic kind tiebreak so the order is total even if an expense id and a
//                    settlement id collide across the two tables.
//   - groupByDay   : bucket the flat ledger by its `date` calendar day, days in DESCENDING order.
//                    A group is exactly { dayKey, rows } — it carries NO money total. Summing row
//                    amounts would be CLIENT MONEY MATH (banned, CLAUDE.md §5 / FOLLOW-UP-4); the
//                    backend provides no per-day tally, so we omit it rather than fabricate one.
//
// THIS FILE PERFORMS NO MONEY ARITHMETIC. It never reduces over amounts and never coerces a money
// string to a JS number — the grep gate (05-10 acceptance criteria, threat T-05-32) enforces that.
// Row totals stay server strings and are rendered downstream via <Money>. Ordering/grouping is
// structural only.

import type { ExpenseReadT, SettlementT } from "../../api/dto";

/** A tagged ledger row — a discriminated union over the two feeds. `date` is the sort/group key. */
export type LedgerRow =
  | { kind: "expense"; id: number; date: string; item: ExpenseReadT }
  | { kind: "settlement"; id: number; date: string; item: SettlementT };

/** One structural day bucket. NOTE: { dayKey, rows } ONLY — no money total (FOLLOW-UP-4). */
export interface DayGroup {
  /** The calendar day these rows share (the row `date`, e.g. "2026-05-02"). */
  dayKey: string;
  /** The rows for this day, already in the merged date-desc/id-desc order. */
  rows: LedgerRow[];
}

/** Deterministic kind rank for the final tiebreak (settlement before expense on a date+id tie). */
const KIND_RANK: Record<LedgerRow["kind"], number> = { settlement: 0, expense: 1 };

/**
 * Merge the expense + settlement feeds into one flat chronological ledger.
 *
 * Order: `date` descending, then `id` descending (matching the backend `-date,-id`), then a stable
 * kind tiebreak. Pure — the inputs are not mutated (we tag into fresh arrays before sorting).
 */
export function mergeLedger(expenses: ExpenseReadT[], settlements: SettlementT[]): LedgerRow[] {
  const rows: LedgerRow[] = [
    ...expenses.map((item): LedgerRow => ({ kind: "expense", id: item.id, date: item.date, item })),
    ...settlements.map(
      (item): LedgerRow => ({ kind: "settlement", id: item.id, date: item.date, item }),
    ),
  ];

  // Sort a COPY's references in place (rows is already a fresh array, so this does not touch inputs).
  rows.sort((a, b) => {
    // date DESC — string compare is correct for ISO `YYYY-MM-DD` (and full timestamps).
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    // id DESC.
    if (a.id !== b.id) return b.id - a.id;
    // deterministic final tiebreak (date+id collision across the two tables).
    return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  });

  return rows;
}

/**
 * Bucket an already-merged ledger into day groups (days in descending order, preserving the
 * within-day row order). STRUCTURAL ONLY — no per-day money total is computed or attached.
 *
 * Relies on `mergeLedger`'s date-desc ordering: walking the sorted rows, a new day starts a new
 * group, so the resulting groups are naturally in descending day order.
 */
export function groupByDay(rows: LedgerRow[]): DayGroup[] {
  const groups: DayGroup[] = [];
  let current: DayGroup | null = null;

  for (const row of rows) {
    const dayKey = dayOf(row.date);
    if (current === null || current.dayKey !== dayKey) {
      current = { dayKey, rows: [] };
      groups.push(current);
    }
    current.rows.push(row);
  }

  return groups;
}

/**
 * The calendar-day key for a row date. `ExpenseRead.date` / `Settlement.date` are `YYYY-MM-DD`
 * already, but a full ISO timestamp is tolerated by slicing the date portion — never a Date math op.
 */
function dayOf(date: string): string {
  return date.length > 10 ? date.slice(0, 10) : date;
}
