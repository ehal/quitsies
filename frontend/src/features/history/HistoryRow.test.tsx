// HistoryRow.test.tsx — focused unit tests for the tagged ledger row (RTL + MemoryRouter).
//
// These render HistoryRow directly with hand-built LedgerRow values (NOT through the zod-parsed feed)
// so they can prove the row's RENDERING CAPABILITY for shapes the live list DTO does not yet carry:
//   - a disabled expense row renders the who-deleted + reason when the row provides them (the
//     FOLLOW-UP-1 "full contract shape" — HistoryRow reads `deleted_by_name`/`delete_reason` when
//     present, and falls back to a calm reason-record note when absent, as the real list feed is today),
//   - a comped €0.00 expense row renders CALM (a «бесплатно» note + settled-grey money), not an error,
//   - a settlement row renders as a distinct «{from} → {to}» transfer (no detail link in this phase),
//   - an active expense row links to the expense detail.

import { render, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import type { ExpenseReadT, SettlementT } from "../../api/dto";
import { HistoryRow } from "./HistoryRow";
import type { LedgerRow } from "./historyMerge";

const CURRENCY = "EUR";
const MINOR = 2;
const cat = (id: number) => `Категория #${id}`;
const who = (id: number) => ({ 11: "Женя", 13: "Толя" })[id] ?? `#${id}`;

function expenseRow(over: Partial<ExpenseReadT> & { deleted_by_name?: string; delete_reason?: string }): LedgerRow {
  const item = {
    id: 100,
    trip: 1,
    category: 1,
    date: "2026-05-02",
    total: "186.40",
    status: "active",
    created_by: 42,
    created_at: "2026-05-02T20:15:00Z",
    ...over,
  } as ExpenseReadT;
  return { kind: "expense", id: item.id, date: item.date, item };
}

function settlementRow(over: Partial<SettlementT> = {}): LedgerRow {
  const item: SettlementT = {
    id: 200,
    trip: 1,
    from_payer: 13,
    to_payer: 11,
    amount: "50.00",
    date: "2026-05-04",
    status: "active",
    created_by: 42,
    created_at: "2026-05-04T19:00:00Z",
    ...over,
  };
  return { kind: "settlement", id: item.id, date: item.date, item };
}

function renderRow(row: LedgerRow, onRestore?: (id: number) => void, restoring = false) {
  return render(
    <MemoryRouter>
      <HistoryRow
        row={row}
        tripId={1}
        currency={CURRENCY}
        minorUnits={MINOR}
        categoryName={cat}
        personName={who}
        onRestore={onRestore}
        restoring={restoring}
      />
    </MemoryRouter>,
  );
}

describe("HistoryRow — active expense", () => {
  it("renders a navigable link to the expense detail with the category label + total", () => {
    const { container } = renderRow(expenseRow({ id: 100, category: 1, total: "186.40" }));
    const link = container.querySelector('a[data-row="expense"]') as HTMLAnchorElement;
    expect(link).toBeTruthy();
    expect(link.getAttribute("href")).toBe("/trips/1/expenses/100");
    expect(within(link).getByText("Категория #1")).toBeInTheDocument();
    expect(link.querySelector(".money")?.textContent).toContain("186");
  });

  it("renders a comped €0.00 row calm (a «бесплатно» note + settled money), not an error", () => {
    const { container } = renderRow(expenseRow({ id: 103, total: "0.00" }));
    const row = container.querySelector('[data-row="expense"]') as HTMLElement;
    expect(row.className).toContain("comped");
    expect(within(row).getByText("бесплатно")).toBeInTheDocument();
    expect(row.querySelector(".money.settled")).toBeTruthy();
    // no error role anywhere in the row
    expect(row.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("HistoryRow — soft-deleted expense", () => {
  it("renders who-deleted + reason when the row carries them (FOLLOW-UP full-contract shape)", () => {
    const { container } = renderRow(
      expenseRow({ id: 104, status: "disabled", deleted_by_name: "Толя", delete_reason: "дубль" }),
    );
    const row = container.querySelector('[data-row="expense-deleted"]') as HTMLElement;
    expect(row).toBeTruthy();
    const meta = row.querySelector(".x-del-meta") as HTMLElement;
    expect(meta.textContent).toContain("удалил");
    expect(meta.textContent).toContain("Толя");
    expect(meta.textContent).toContain("дубль");
    // inert — not a link.
    expect(row.tagName).not.toBe("A");
    expect(row.querySelector("a")).toBeNull();
  });

  it("falls back to a calm reason-record note when who/reason are absent (today's list feed)", () => {
    const { container } = renderRow(expenseRow({ id: 104, status: "disabled" }));
    const meta = container.querySelector(".x-del-meta") as HTMLElement;
    expect(meta.textContent).toMatch(/удал/i);
    expect(meta.textContent).toMatch(/причина/i);
  });

  it("fires onRestore(id) when «Восстановить» is clicked, and disables while restoring", () => {
    const onRestore = vi.fn();
    const { container, rerender } = renderRow(expenseRow({ id: 104, status: "disabled" }), onRestore);
    const btn = container.querySelector(".restore-btn") as HTMLButtonElement;
    btn.click();
    expect(onRestore).toHaveBeenCalledWith(104);

    // While restoring, the control is disabled + relabelled.
    rerender(
      <MemoryRouter>
        <HistoryRow
          row={expenseRow({ id: 104, status: "disabled" })}
          tripId={1}
          currency={CURRENCY}
          minorUnits={MINOR}
          categoryName={cat}
          personName={who}
          onRestore={onRestore}
          restoring
        />
      </MemoryRouter>,
    );
    const busy = container.querySelector(".restore-btn") as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(busy.textContent).toContain("Восстанавливаем");
  });
});

describe("HistoryRow — settlement transfer", () => {
  it("renders a distinct «{from} → {to}» transfer row (no detail link)", () => {
    const { container } = renderRow(settlementRow({ from_payer: 13, to_payer: 11, amount: "50.00" }));
    const row = container.querySelector('[data-row="settlement"]') as HTMLElement;
    expect(row.className).toContain("transfer");
    const edge = row.querySelector(".transfer-edge") as HTMLElement;
    expect(edge.textContent).toContain("Толя"); // from
    expect(edge.textContent).toContain("Женя"); // to
    expect(within(row).getByText(/Перевод/)).toBeInTheDocument();
    expect(row.querySelector(".money")?.textContent).toContain("50");
    // a transfer is not a navigable expense-detail link in this phase
    expect(row.tagName).not.toBe("A");
  });
});
