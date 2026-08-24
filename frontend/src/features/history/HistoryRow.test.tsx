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

// --------------------------------------------------------------------------- //
// Ф0 fixes 2-4 — the row answers «кто платил?», drops the raw date, and draws   //
// its own category                                                             //
// --------------------------------------------------------------------------- //
describe("HistoryRow — the meta line", () => {
  it("names the payer, so the feed answers «кто платил?» without opening the card", () => {
    const { container } = renderRow(expenseRow({ payers: [11] }));
    const meta = container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent).toContain("платил Женя");
  });

  it("names both payers of a split bill", () => {
    const { container } = renderRow(expenseRow({ payers: [11, 13] }));
    const meta = container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent).toContain("платили Женя и Толя");
  });

  it("names the first payer and counts the rest once a row would outgrow its line", () => {
    const { container } = renderRow(expenseRow({ payers: [11, 13, 15, 17] }));
    const meta = container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent).toContain("платили Женя и ещё 3 человека");
  });

  it("says nothing about payers when the row names none (a feed older than the field)", () => {
    const { container } = renderRow(expenseRow({ payers: [] }));
    const meta = container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent ?? "").not.toMatch(/платил/);
  });

  it("prefixes the category only when the row's own name is something else", () => {
    // Named bill: «Ужин в таверне» leads, so the category belongs on the meta line…
    const named = renderRow(expenseRow({ title: "Ужин в таверне", payers: [11] }));
    expect((named.container.querySelector(".x-meta") as HTMLElement).textContent).toContain(
      "Категория #1",
    );
    named.unmount();

    // …but an UNNAMED bill is already titled by its category — repeating it is the duplication
    // fix 6 removes from the expense card, so the meta line carries the payer alone.
    const unnamed = renderRow(expenseRow({ title: "", payers: [11] }));
    const meta = unnamed.container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent).toBe("платил Женя");
  });

  it("does NOT repeat the day the group header above it already gives", () => {
    const { container } = renderRow(expenseRow({ date: "2026-05-02", payers: [11] }));
    expect(container.textContent ?? "").not.toContain("2026-05-02");
  });

  it("keeps a comped €0.00 row calm AND still names who fronted it", () => {
    const { container } = renderRow(expenseRow({ total: "0.00", payers: [11] }));
    const meta = container.querySelector(".x-meta") as HTMLElement;
    expect(meta.textContent).toContain("бесплатно");
    expect(meta.textContent).toContain("платил Женя");
  });
});

describe("HistoryRow — the category glyph", () => {
  /** The glyph path an expense row draws when its category resolves to `name`. */
  function glyphPathFor(name: string): string | null | undefined {
    const view = render(
      <MemoryRouter>
        <HistoryRow
          row={expenseRow({})}
          tripId={1}
          currency={CURRENCY}
          minorUnits={MINOR}
          categoryName={() => name}
          personName={who}
        />
      </MemoryRouter>,
    );
    const d = view.container.querySelector(".x-cat svg path")?.getAttribute("d");
    view.unmount();
    return d;
  }

  it("draws the category, not the same clock on every row", () => {
    const food = glyphPathFor("Еда");
    const store = glyphPathFor("Магазин");
    const excursion = glyphPathFor("Экскурсии");

    expect(food).toBeTruthy();
    expect(new Set([food, store, excursion]).size).toBe(3);
  });

  it("falls back to a neutral glyph for a category the set does not recognise", () => {
    // A user-written category is a label, never a behaviour switch — an unknown one must still
    // draw something rather than nothing.
    expect(glyphPathFor("Фуникулёр")).toBeTruthy();
  });
});

// --------------------------------------------------------------------------- //
// Ф6 — the booking summary on a feed row                                       //
// --------------------------------------------------------------------------- //
describe("HistoryRow — a cancelled booking", () => {
  it("marks a burned booking «(отменено)» — the brief's own wording for the row it leaves behind", () => {
    // «Сгорела» keeps the expense ACTIVE on the money that was already paid, so without this
    // marker the row is indistinguishable from an ordinary paid bill for an excursion nobody went
    // on (phase-6-bookings.md:23 — «в ленте остаётся „Катамаран (отменено)“ на €50»).
    const { container } = renderRow(
      expenseRow({
        title: "Катамаран",
        total: "50.00",
        payers: [11],
        booking: { status: "cancelled", cancel_outcome: "burned", full_price: "240.00" },
      }),
    );
    const name = container.querySelector(".x-name") as HTMLElement;
    expect(name.textContent).toContain("Катамаран");
    expect(name.textContent).toContain("(отменено)");
    // Still the SERVER total, untouched — the marker says what happened, it does not restate money.
    expect(container.querySelector(".money")?.textContent).toContain("50");
  });

  it("marks an unnamed cancelled booking by its category, not by an empty «(отменено)»", () => {
    const { container } = renderRow(
      expenseRow({
        title: "",
        total: "50.00",
        payers: [11],
        booking: { status: "cancelled", cancel_outcome: "burned", full_price: "240.00" },
      }),
    );
    const name = container.querySelector(".x-name") as HTMLElement;
    expect(name.textContent).toBe("Категория #1 (отменено)");
  });

  it("leaves an OPEN booking unmarked — «забронировано» is not «отменено»", () => {
    const { container } = renderRow(
      expenseRow({
        title: "Катамаран",
        total: "50.00",
        payers: [11],
        booking: { status: "booked", cancel_outcome: null, full_price: "240.00" },
      }),
    );
    const name = container.querySelector(".x-name") as HTMLElement;
    expect(name.textContent).toBe("Катамаран");
  });

  it("leaves an ordinary bill (no booking block) untouched", () => {
    const { container } = renderRow(expenseRow({ title: "Ужин в таверне", payers: [11] }));
    expect((container.querySelector(".x-name") as HTMLElement).textContent).toBe("Ужин в таверне");
  });
});
