// ReportsPage.test.tsx — RPT-01 + RPT-02's load-bearing contracts (RTL + MSW + user-event), against
// the verbatim Greek-trip fixtures:
//
//   1. The trip total is the SERVER's `grand_total` — and when the server does not send one, the
//      headline DISAPPEARS rather than being summed from the rows. That negative is the point of
//      the field existing.
//   2. ?tab=cat (RPT-01): one row per category carrying name, server total, a proportion bar and a
//      caption («53% трат · 1 счёт, из них алкоголь €54.00»). A €0.00 comped category is a calm
//      `.zero` row — never an error, never hidden.
//   3. ?tab=ppl (RPT-02): one row per PAYER NODE (settled_by===null) carrying the pair, the net
//      position pill from the SEPARATE balances query, and «доля группы» from by_payer[].total —
//      both server strings, neither recomputed. Dependents live inside their wallet's row.
//   4. Bar widths and caption percentages are PRESENTATION ratios (0..1 / 0..100), never money.
//   5. The tab is URL-driven (?tab=) — switching updates the param and swaps the panel.
//
// The page reads useActiveTrip() (trip + persons + currency + payerNodes) and useSession(), so each
// render wraps it in SessionProvider + an ActiveTripProvider mounted at the real /trips/:tripId/*
// layout route (both fetch through the shared MSW server). A fresh QueryClient per render isolates
// the cache; the MemoryRouter carries the ?tab= query so the URL-driven tab is observable.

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

/** The rows of the panel currently on screen. */
function rowsOf(container: HTMLElement, panel: "cat" | "ppl"): HTMLElement[] {
  return Array.from(container.querySelectorAll(`[data-panel="${panel}"] .rep-row`));
}

/** The row whose label matches, from the panel currently on screen. */
function rowNamed(container: HTMLElement, panel: "cat" | "ppl", label: string): HTMLElement {
  const row = rowsOf(container, panel).find(
    (r) => (r.querySelector(".rep-label") as HTMLElement).textContent === label,
  );
  expect(row).toBeTruthy();
  return row!;
}

afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});

// --------------------------------------------------------------------------- //
// The trip total                                                               //
// --------------------------------------------------------------------------- //
describe("ReportsPage — the trip total", () => {
  it("leads with the SERVER's grand_total, above the tabs", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    expect(screen.getByText("Потрачено за поездку")).toBeInTheDocument();
    // 450.20 is the server's own sum of the category rows — the SPA did not add them up.
    const hero = screen.getByText("Потрачено за поездку").parentElement as HTMLElement;
    const heroMoney = hero.querySelector(".money") as HTMLElement;
    expect(heroMoney.textContent).toContain("450");
    expect(heroMoney.textContent).toContain(".20");
    // «5 счетов · 6 участников» — both counts, neither of them money.
    expect(hero.textContent).toContain("5 счетов");
    expect(hero.textContent).toContain("6 участников");
  });

  it("DROPS the headline when the server sends no total, instead of summing the rows", async () => {
    // The whole reason grand_total exists. A report that invents its own headline is one refactor
    // away from a headline that disagrees with the rows under it.
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({
          by_category: greek.reports.by_category,
          by_payer: greek.reports.by_payer,
        }),
      ),
    );

    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    expect(screen.queryByText("Потрачено за поездку")).not.toBeInTheDocument();
    // And 450.20 appears nowhere — nothing computed it.
    expect(container.textContent ?? "").not.toContain("450");
  });
});

// --------------------------------------------------------------------------- //
// RPT-01 — by category                                                         //
// --------------------------------------------------------------------------- //
describe("ReportsPage — by category (RPT-01)", () => {
  it("renders one row per category carrying name, server total, bar and caption", async () => {
    const { container } = renderReports("cat");

    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="ppl"]')).toBeNull();

    // Four categories, each named ONCE — the chart-plus-table duplication is gone.
    expect(rowsOf(container, "cat")).toHaveLength(4);
    const panel = container.querySelector('[data-panel="cat"]') as HTMLElement;
    expect(within(panel).getAllByText("Еда")).toHaveLength(1);

    // The Food row: the SERVER total (186.40) and the caption's own facts.
    const food = rowNamed(container, "cat", "Еда");
    const text = (food.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("186");
    expect(text).toContain(".40");
    // 186.40 of 450.20 is 41% — a proportion for a caption, not a currency value.
    expect(text).toContain("41% трат");
    expect(text).toContain("2 счёта");
    // The alcohol clause is a SERVER string, and only appears where there was alcohol.
    expect(text).toContain("из них алкоголь");
    expect(text).toContain("54");
    expect((rowNamed(container, "cat", "Магазин").textContent ?? "")).not.toContain("алкоголь");
  });

  it("renders a €0.00 (comped) category as a calm .zero row, not an error and not hidden", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    const zeroRow = rowNamed(container, "cat", "Прочее");
    expect(zeroRow.className).toContain("zero");

    // Calm settled-grey money (NOT a debit/credit, NOT an error banner).
    const money = zeroRow.querySelector(".money") as HTMLElement;
    expect(money.className).toContain("settled");
    expect(zeroRow.querySelector(".banner")).toBeNull();
    // And it says nothing about a percentage: 0% of the trip is not a fact worth printing.
    expect(zeroRow.textContent ?? "").not.toContain("% трат");
  });

  it("derives the bar WIDTH from reportScale (a presentation ratio), not a money value", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(rowsOf(container, "cat").length).toBeGreaterThan(0));

    for (const row of rowsOf(container, "cat")) {
      expect(row.style.getPropertyValue("--v")).not.toBe("");
      const f = Number(row.getAttribute("data-fraction"));
      expect(f).toBeGreaterThanOrEqual(0);
      expect(f).toBeLessThanOrEqual(1);
    }

    // Exactly ONE row wears the accent — the largest (Экскурсии €240.00) at fraction 1.
    const leads = container.querySelectorAll('[data-panel="cat"] .rep-row.lead');
    expect(leads).toHaveLength(1);
    const leadRow = leads[0] as HTMLElement;
    expect(Number(leadRow.getAttribute("data-fraction"))).toBe(1);
    expect(leadRow.textContent).toContain("Экскурсии");

    expect(Number(rowNamed(container, "cat", "Прочее").getAttribute("data-fraction"))).toBe(0);
  });
});

// --------------------------------------------------------------------------- //
// RPT-02 — by person                                                           //
// --------------------------------------------------------------------------- //
describe("ReportsPage — by person (RPT-02)", () => {
  it("lists one row per WALLET: the pair, its net position, and its share of the group", async () => {
    const { container } = renderReports("ppl");

    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="cat"]')).toBeNull();

    // EXACTLY the 3 payer nodes — not all 6 members. Each is named as the PAIR it settles for, so
    // the dependents are inside the row that decides their money instead of a footnote below it.
    const rows = rowsOf(container, "ppl");
    expect(rows).toHaveLength(3);
    const labels = rows.map((r) => (r.querySelector(".rep-label") as HTMLElement).textContent);
    expect(labels).toEqual(
      expect.arrayContaining(["Женя и Галя", "Толя и Вика", "Тимофей и Юля"]),
    );

    // «доля группы» is the SERVER by_payer total (Женя's wallet: 210.20), verbatim.
    const zhenya = rowNamed(container, "ppl", "Женя и Галя");
    const text = (zhenya.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("доля группы");
    expect(text).toContain("210");
    expect(text).toContain(".20");

    // The net is the SEPARATE balances query's per_payer balance (+142.50) — a different number
    // from the charge, and never recomputed from it.
    const pill = zhenya.querySelector(".status") as HTMLElement;
    expect(pill.className).toContain("credit");
    expect(pill.textContent).toContain("142");
    expect(pill.textContent).toContain(".50");
    expect(pill.querySelector(".money")?.textContent).toContain("+"); // signed

    // The glossary is ONE line, said once — not a definition per column.
    const notes = container.querySelectorAll('[data-panel="ppl"] p');
    expect(notes).toHaveLength(1);
    expect(notes[0].textContent).toContain("Доля группы");
    expect(notes[0].textContent).toContain("Итог");
  });

  it("renders a negative net as a debit — the server balance, distinct from the charge", async () => {
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const row = rowNamed(container, "ppl", "Тимофей и Юля");
    const text = (row.textContent ?? "").replace(/\s+/g, " ");
    // charge = by_payer 216.20; net = balances −24.50 — two UNRELATED server numbers on one row.
    expect(text).toContain("216");
    const pill = row.querySelector(".status") as HTMLElement;
    expect(pill.className).toContain("debit");
    expect(pill.textContent).toContain("24");
    expect(pill.textContent).toContain(".50");
    expect(pill.querySelector(".money")?.textContent).toContain("−"); // U+2212 minus
  });

  it("renders a settled (zero) net as calm grey, not an error", async () => {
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

    const statuses = Array.from(
      container.querySelectorAll('[data-panel="ppl"] .status'),
    ) as HTMLElement[];
    expect(statuses).toHaveLength(3);
    for (const s of statuses) {
      expect(s.className).toContain("settled");
      expect(s.className).not.toContain("debit");
      expect(s.className).not.toContain("credit");
    }
    expect(container.querySelector('[data-panel="ppl"] .banner')).toBeNull();
  });
});

describe("ReportsPage — a wallet the roster no longer has", () => {
  // «Оплата через» is two taps away in the trip settings and has no "already in the ledger" guard,
  // so a person who fronted bills can stop being a payer node while the FROZEN overlay snapshots
  // keep charging their wallet. The server then answers with a `by_payer` key that is not in
  // today's payerNodes. Iterating the roster instead of the server's keys drops that row — the
  // «доля группы» column stops adding up to the headline, and a creditor disappears from the
  // screen while «По категориям» keeps counting their money.
  const RETIRED = greek.PERSON_IDS.yulya; // was a payer node, now settles through Тимофей

  function serveRetiredWallet() {
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({
          ...greek.reports,
          by_payer: [...greek.reports.by_payer, { payer: RETIRED, total: "30.00" }],
        }),
      ),
      http.get("*/api/trips/:id/balances/", () =>
        HttpResponse.json({
          per_payer: [...greek.balances.per_payer, { payer: RETIRED, balance: "60.00" }],
          edges: greek.balances.edges,
        }),
      ),
    );
  }

  it("keeps the historical wallet's row instead of silently dropping its spend", async () => {
    serveRetiredWallet();
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const rows = rowsOf(container, "ppl");
    expect(rows).toHaveLength(4);
    const row = rows.find((r) => (r.textContent ?? "").includes("30")) as HTMLElement;
    expect(row).toBeTruthy();
    // It is named — the roster still knows Юля even though she is no longer a wallet.
    expect((row.querySelector(".rep-label") as HTMLElement).textContent).toContain("Юля");
    // …and its net position comes from the balances query, like every other row.
    expect((row.querySelector(".status") as HTMLElement).textContent).toContain("60");
  });

  it("names an UNKNOWN wallet «#id» rather than dropping the money it holds", async () => {
    // The harsher variant: the payer is not in the roster at all (a node that was disabled after
    // its dependents moved away). Balances already resolve this case as «#id»; the report must
    // not answer by deleting the row.
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({
          ...greek.reports,
          by_payer: [...greek.reports.by_payer, { payer: 991, total: "30.00" }],
        }),
      ),
    );
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const rows = rowsOf(container, "ppl");
    expect(rows).toHaveLength(4);
    const labels = rows.map((r) => (r.querySelector(".rep-label") as HTMLElement).textContent);
    expect(labels).toContain("#991");
  });

  it("scales the bars over the FULL set, so the accent lands on the real leader", async () => {
    // The lead/bar lengths are computed from the rows on screen; with the biggest wallet dropped,
    // the accent moved to a wallet that is not the largest — a wrong emphasis, silently.
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({
          ...greek.reports,
          by_payer: [...greek.reports.by_payer, { payer: 991, total: "900.00" }],
        }),
      ),
    );
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const leads = container.querySelectorAll('[data-panel="ppl"] .rep-row.lead');
    expect(leads).toHaveLength(1);
    expect((leads[0] as HTMLElement).textContent).toContain("900");
    expect(Number((leads[0] as HTMLElement).getAttribute("data-fraction"))).toBe(1);
  });
});

describe("ReportsPage — a wallet the ledger has not touched yet", () => {
  // Both server lists are keyed by the wallets the ACTIVE ledger moved money on, so a payer node
  // who has not been in a single bill is in NEITHER — the row exists only because the row set is
  // the union with today's nodes. Its «доля группы» already read €0.00; its «Итог» read «—», the
  // same glyph the screen uses when the balances request FAILED. Two different facts, one mark:
  // «мы не знаем» over a wallet whose answer is known and is zero.
  function serveUntouchedWallet() {
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({
          ...greek.reports,
          by_payer: greek.reports.by_payer.filter((r) => r.payer !== greek.PERSON_IDS.zhenya),
        }),
      ),
      http.get("*/api/trips/:id/balances/", () =>
        HttpResponse.json({
          per_payer: greek.balances.per_payer.filter(
            (r) => r.payer !== greek.PERSON_IDS.zhenya,
          ),
          edges: [],
        }),
      ),
    );
  }

  it("reads its Итог as a zero, not as a «—»", async () => {
    serveUntouchedWallet();
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const row = rowNamed(container, "ppl", "Женя и Галя");
    const pill = row.querySelector(".status") as HTMLElement;
    expect(pill).toBeTruthy();
    expect(pill.className).toContain("settled");
    expect((pill.querySelector(".money") as HTMLElement).textContent).toContain("0");
    expect(row.textContent).not.toContain("—");
    // …and no alarm is raised: nothing failed, the wallet is simply square.
    expect(screen.queryByText("Итог не загрузился")).not.toBeInTheDocument();
  });

  it("keeps «—» for the case it was invented for: the Итог did not load at all", async () => {
    // The distinction is the whole point. A wallet at zero and a column that never arrived must
    // not look the same, in EITHER direction — so a failed balances request must never be
    // reported as «все в расчёте».
    server.use(
      http.get("*/api/trips/:id/balances/", () => new HttpResponse(null, { status: 500 })),
    );
    const { container } = renderReports("ppl");
    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());

    const row = rowNamed(container, "ppl", "Женя и Галя");
    expect(row.textContent).toContain("—");
    expect(row.querySelector(".status")).toBeNull();
    expect(await screen.findByText("Итог не загрузился")).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// URL-driven tabs + lifecycle                                                  //
// --------------------------------------------------------------------------- //
describe("ReportsPage — a partial failure", () => {
  it("says the «Итог» column is missing instead of blanking it, and offers the retry", async () => {
    // The net position is a separate request. When it failed, every wallet rendered «—» beside a
    // real spend figure — which reads as a fact about the trip rather than as a gap. History got
    // this right for its settlements feed; this screen had not.
    server.use(
      http.get("*/api/trips/:id/balances/", () => new HttpResponse(null, { status: 500 })),
    );

    const { container } = renderReports("ppl");

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Итог не загрузился")).toBeInTheDocument();
    expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // The spend half still renders — the rows that DID load are worth seeing.
    expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy();
    expect((container.textContent ?? "").replace(/\s+/g, " ")).toContain("доля группы");
  });

  it("says nothing on «По категориям», where no net position is shown at all", async () => {
    // An alert claiming something is missing, over a report that is entirely intact, is worse
    // than silence: it teaches the reader to distrust a screen that is telling the truth.
    server.use(
      http.get("*/api/trips/:id/balances/", () => new HttpResponse(null, { status: 500 })),
    );

    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Итог не загрузился")).not.toBeInTheDocument();
  });
});

describe("ReportsPage — URL-driven tabs", () => {
  it("switching the segmented control swaps the panel (URL-driven ?tab=)", async () => {
    const { container } = renderReports("cat");
    await waitFor(() => expect(container.querySelector('[data-panel="cat"]')).toBeTruthy());

    // The Segmented control uses the radiogroup/radio pattern (INF-5), not tablist/tab.
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "По людям" }));

    await waitFor(() => expect(container.querySelector('[data-panel="ppl"]')).toBeTruthy());
    expect(container.querySelector('[data-panel="cat"]')).toBeNull();
    // The headline holds across the switch — it is the same total either way you slice it.
    expect(screen.getByText("Потрачено за поездку")).toBeInTheDocument();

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
        HttpResponse.json({ grand_total: "0.00", expense_count: 0, by_category: [], by_payer: [] }),
      ),
    );
    renderReports("cat");
    expect(await screen.findByText("Пока нечего показать")).toBeInTheDocument();
    // Distinct from loading.
    expect(document.querySelector('[data-state="loading"]')).toBeNull();
  });

  it("does not claim the trip has never had an expense — it cannot know that", async () => {
    // `compute_trip_reports` groups the ACTIVE ledger, so a trip whose only bill was deleted lands
    // here with `expense_count: 0` while История still shows that bill behind «Восстановить».
    // «Появятся после ПЕРВОГО расхода» / «будет ПЕРВАЯ трата» / «Добавить ПЕРВУЮ трату» all
    // asserted a past this screen has no reading of. The invitation stays; the claim goes.
    server.use(
      http.get("*/api/trips/:id/reports/", () =>
        HttpResponse.json({ grand_total: "0.00", expense_count: 0, by_category: [], by_payer: [] }),
      ),
    );
    renderReports("cat");
    await screen.findByText("Пока нечего показать");
    expect(screen.queryByText(/перв/i)).toBeNull();
    expect(screen.getByRole("button", { name: /Добавить расход/ })).toBeInTheDocument();
  });

  it("shows a retryable error on a 5xx reports failure", async () => {
    server.use(
      http.get("*/api/trips/:id/reports/", () => new HttpResponse(null, { status: 500 })),
    );
    renderReports("cat");
    expect(await screen.findByText("Не получилось загрузить")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // The «К балансам» alternative is offered for the reader who came only to check a number.
    expect(screen.getByRole("button", { name: "К балансам" })).toBeInTheDocument();
  });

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

    expect(await screen.findByText("Потрачено за поездку")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
