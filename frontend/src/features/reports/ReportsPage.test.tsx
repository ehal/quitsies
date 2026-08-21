// ReportsPage.test.tsx — proves RPT-01 + RPT-02's load-bearing contracts (RTL + MSW + user-event),
// against the verbatim Greek-trip fixtures (reconciled to the REAL DTOs):
//
//   1. ?tab=cat (RPT-01): the by_category rows render with their SERVER totals; a €0.00 (comped)
//      category is a calm `.zero` row (settled-grey money), NOT an error / NOT hidden.
//   2. ?tab=ppl (RPT-02): the 3 PAYER NODES (settled_by===null) list with «Пришлось на него»
//      (the rolled-up CHARGE) from by_payer[].total
//      and «Чистый баланс» from the SEPARATE balances query's per_payer[].balance — both server strings,
//      NEITHER recomputed; non-payer persons fold under their payer via the `.wc-sub` hint.
//   3. NO client-summed grand total is rendered anywhere (the spec's grand total has no server field;
//      summing by_category would be client money math — banned).
//   4. The chart bar WIDTH comes from reportScale (the presentation `--v` 0..1 ratio), not a money calc.
//   5. The tab is URL-driven (?tab=) — switching updates the param and swaps the panel.
//
// The page reads useActiveTrip() (trip + persons + currency + payerNodes) and useSession() (viewer) —
// so each render wraps it in SessionProvider + an ActiveTripProvider mounted at the real
// /trips/:tripId/* layout route (both fetch through the shared MSW server). A fresh QueryClient per
// render isolates the cache; the MemoryRouter carries the ?tab= query so the URL-driven tab is observable.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { ReportsPage } from "./ReportsPage";

function renderReports(
  initialTab: "cat" | "ppl" = "cat",
  queryClient: QueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/reports?tab=${initialTab}`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="reports" element={<ReportsPage />} />
                    <Route path="balances" element={<div data-testid="balances-route" />} />
                    <Route path="expenses/new" element={<div data-testid="add-route" />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

// --------------------------------------------------------------------------- //
// RPT-01 — by category                                                         //
// --------------------------------------------------------------------------- //
describe("ReportsPage — by category (RPT-01)", () => {
  it("renders the server by_category rows with their server totals (no recompute)", async () => {
    const { container } = renderReports("cat");

    // The category panel renders (not the person panel).
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="ppl"]')).toBeNull();

    // Each non-zero category name + its SERVER total string appears (the table, server-verbatim).
    const panel = container.querySelector('[data-panel="cat"]') as HTMLElement;
    expect(within(panel).getAllByText("Еда").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("Магазин").length).toBeGreaterThan(0);
    expect(within(panel).getAllByText("Экскурсии").length).toBeGreaterThan(0);

    // The Food total "186.40" is rendered as a Money decomposition (integer 186 + minor .40).
    const table = panel.querySelector(".rep-table") as HTMLElement;
    expect(table.textContent).toContain("186");
    expect(table.textContent).toContain(".40");
    expect(table.textContent).toContain("240"); // Excursion
    expect(table.textContent).toContain("23"); // Store
  });

  it("renders a €0.00 (comped) category as a calm .zero row, not an error and not hidden", async () => {
    const { container } = renderReports("cat");

    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    // The €0.00 category ("Прочее", total "0.00") renders as a `.zero` table row…
    const table = container.querySelector('[data-panel="cat"] .rep-table') as HTMLElement;
    const zeroRow = within(table).getByText("Прочее").closest("tr") as HTMLElement;
    expect(zeroRow).toBeTruthy();
    expect(zeroRow.className).toContain("zero");

    // …with calm settled-grey money (NOT a debit/credit, NOT an error/banner).
    const money = zeroRow.querySelector(".money") as HTMLElement;
    expect(money.className).toContain("settled");
    expect(table.querySelector(".banner")).toBeNull();
  });

  it("derives the bar WIDTH from reportScale (a presentation --v ratio), not a money value", async () => {
    const { container } = renderReports("cat");

    await waitFor(() => expect(container.querySelectorAll('[data-panel="cat"] .bar-row').length).toBeGreaterThan(0));

    const bars = Array.from(
      container.querySelectorAll('[data-panel="cat"] .bar-row'),
    ) as HTMLElement[];

    // Every bar carries a `--v` style AND a data-fraction in the 0..1 range (the display scale).
    for (const bar of bars) {
      const v = bar.style.getPropertyValue("--v");
      expect(v).not.toBe("");
      const f = Number(bar.getAttribute("data-fraction"));
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
    }

    // The largest category (Excursion €240.00) is the lead bar at fraction 1; a €0.00 bar is 0.
    const leadBar = container.querySelector('[data-panel="cat"] .bar-row.lead') as HTMLElement;
    expect(leadBar).toBeTruthy();
    expect(Number(leadBar.getAttribute("data-fraction"))).toBe(1);
    expect(leadBar.textContent).toContain("Экскурсии");

    const zeroBar = container.querySelector('[data-panel="cat"] .bar-row.zero') as HTMLElement;
    expect(zeroBar).toBeTruthy();
    expect(Number(zeroBar.getAttribute("data-fraction"))).toBe(0);
  });

  it("renders NO client-summed grand total in the category panel (no money sum)", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    const panel = container.querySelector('[data-panel="cat"]') as HTMLElement;
    // The four category totals are 186.40 + 23.80 + 240.00 + 0.00 = 450.20 — that grand total must
    // NEVER appear (it has no server field; summing would be client money math, FOLLOW-UP-2).
    expect(panel.textContent).not.toContain("450.20");
    expect(panel.textContent).not.toContain("450");
    // No "Всего"/"Итого" grand-total foot row either.
    expect(panel.textContent ?? "").not.toMatch(/всего|итого/i);
  });
});

// --------------------------------------------------------------------------- //
// RPT-02 — by person                                                           //
// --------------------------------------------------------------------------- //
describe("ReportsPage — by person (RPT-02)", () => {
  it("lists the 3 payer nodes with «Пришлось на него» (by_payer) + «Чистый баланс» (balances.per_payer), non-payers folded", async () => {
    const { container } = renderReports("ppl");

    // The person panel renders (not the category panel).
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="cat"]')).toBeNull();

    const table = container.querySelector('[data-panel="ppl"] .rep-table') as HTMLElement;
    const bodyRows = Array.from(table.querySelectorAll("tbody tr")) as HTMLElement[];

    // EXACTLY the 3 payer nodes (Женя/Толя/Тимофей) — NOT all 6 members.
    expect(bodyRows.length).toBe(3);
    const names = bodyRows.map((r) => (r.querySelector(".wc-name") as HTMLElement).textContent);
    expect(names).toEqual(expect.arrayContaining(["Женя", "Толя", "Тимофей"]));
    // The dependents (Галя/Вика/Юля) are NOT their own rows.
    for (const dep of ["Галя", "Вика", "Юля"]) {
      expect(table.querySelector(".wc-name")?.textContent).not.toBe(dep);
    }

    // Non-payers fold under their payer via the `.wc-sub` hint ("Галя → Женя" etc.).
    const zhenyaRow = bodyRows.find(
      (r) => (r.querySelector(".wc-name") as HTMLElement).textContent === "Женя",
    ) as HTMLElement;
    expect((zhenyaRow.querySelector(".wc-sub") as HTMLElement).textContent).toContain("Галя → Женя");

    // The column header must NOT claim this is out-of-pocket spend. by_payer is the rolled-up
    // CHARGE — what this payer's group CONSUMED (see expenses/services.py::build_reports). The old
    // «Оплатил» heading, with the note «сколько плательщик внёс из своего кармана», asserted the
    // opposite: a payer who fronted €100 for a €38 share was reported as having paid €38.
    expect(screen.getByRole("columnheader", { name: "Пришлось на него" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Оплатил" })).not.toBeInTheDocument();

    // The value itself is the SERVER by_payer total (Женя 210.20 from the fixture), verbatim.
    const cells = zhenyaRow.querySelectorAll("td.num");
    expect((cells[0] as HTMLElement).textContent).toContain("210");
    expect((cells[0] as HTMLElement).textContent).toContain(".20");

    // «Чистый баланс» = the SERVER balances.per_payer balance (Женя +142.50) — NOT the paid amount,
    // NOT recomputed. The credit sign + colorblind-safe Status label are present.
    const netCell = cells[1] as HTMLElement;
    expect(netCell.textContent).toContain("142");
    expect(netCell.textContent).toContain(".50");
    const status = netCell.querySelector(".status") as HTMLElement;
    expect(status.className).toContain("credit"); // +142.50 → вам должны
    expect(netCell.querySelector(".money")?.textContent).toContain("+"); // signed
  });

  it("renders a negative net as a debit (Тимофей −24.50) — the server balance, distinct from the charge", async () => {
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const table = container.querySelector('[data-panel="ppl"] .rep-table') as HTMLElement;
    const bodyRows = Array.from(table.querySelectorAll("tbody tr")) as HTMLElement[];
    const timofeyRow = bodyRows.find(
      (r) => (r.querySelector(".wc-name") as HTMLElement).textContent === "Тимофей",
    ) as HTMLElement;

    const cells = timofeyRow.querySelectorAll("td.num");
    // charge = by_payer 216.20; Чистый баланс = balances −24.50 — two UNRELATED server numbers.
    expect((cells[0] as HTMLElement).textContent).toContain("216");
    const netCell = cells[1] as HTMLElement;
    expect(netCell.textContent).toContain("24");
    expect(netCell.textContent).toContain(".50");
    const status = netCell.querySelector(".status") as HTMLElement;
    expect(status.className).toContain("debit"); // −24.50 → вы должны
    expect(netCell.querySelector(".money")?.textContent).toContain("−"); // U+2212 minus
  });

  it("renders a settled (zero) net as calm grey (settled), not an error", async () => {
    // Override balances so a payer is exactly 0.00 → the net renders settled-grey, not a debit/error.
    server.use(
      http.get("*/api/trips/:id/balances/", () =>
        HttpResponse.json({
          per_payer: [
            { payer: greek.PERSON_IDS.zhenya, balance: "0.00" },
            { payer: greek.PERSON_IDS.tolya, balance: "0.00" },
            { payer: greek.PERSON_IDS.timofey, balance: "0.00" },
          ],
          edges: [],
        }),
      ),
    );
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const table = container.querySelector('[data-panel="ppl"] .rep-table') as HTMLElement;
    const statuses = Array.from(table.querySelectorAll(".status")) as HTMLElement[];
    expect(statuses.length).toBe(3);
    for (const s of statuses) {
      expect(s.className).toContain("settled"); // calm grey
      expect(s.className).not.toContain("debit");
      expect(s.className).not.toContain("credit");
    }
    expect(table.querySelector(".banner")).toBeNull(); // settled is NOT an error
  });
});

// --------------------------------------------------------------------------- //
// URL-driven tabs + lifecycle                                                  //
// --------------------------------------------------------------------------- //
describe("ReportsPage — URL-driven tabs", () => {
  it("switching the segmented control swaps the panel (URL-driven ?tab=)", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    // Click «По людям» → the person panel replaces the category panel. The Segmented control uses
    // the radiogroup/radio pattern (INF-5), not tablist/tab.
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "По людям" }));

    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="cat"]')).toBeNull();

    // And back to «По категориям».
    await user.click(screen.getByRole("radio", { name: "По категориям" }));
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());
  });

  it("honors ?tab=ppl on first load (deep-linkable)", async () => {
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="cat"]')).toBeNull();
  });
});

describe("ReportsPage — lifecycle states", () => {
  it("shows an empty state when the report has no categories and no payers", async () => {
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({ by_category: [], by_payer: [] }),
      ),
    );
    renderReports("cat");
    expect(await screen.findByText("Пока считать нечего")).toBeInTheDocument();
    // Distinct from loading.
    expect(document.querySelector('[data-state="loading"]')).toBeNull();
  });

  it("shows a retryable error on a 5xx reports failure", async () => {
    server.use(
      http.get("*/api/trips/:id/reports/", () => new HttpResponse(null, { status: 500 })),
    );
    renderReports("cat");
    expect(await screen.findByText("Не получилось загрузить")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // The "К балансам" alternative is offered (reports.md error state).
    expect(screen.getByRole("button", { name: "К балансам" })).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 1 — «Повторить» actually re-requests the report                        //
// --------------------------------------------------------------------------- //
describe("ReportsPage — retrying a failed load", () => {
  it("re-requests the report when «Повторить» is pressed", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/trips/:id/reports/", () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json(greek.reports);
      }),
    );

    const user = userEvent.setup();
    renderReports("cat");

    await user.click(await screen.findByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Структура расходов")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
