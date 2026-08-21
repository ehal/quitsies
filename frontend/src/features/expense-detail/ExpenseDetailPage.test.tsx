// ExpenseDetailPage.test.tsx — proves the "show-the-math" detail's load-bearing contracts (HIST-02),
// RTL + MSW + user-event, against the verbatim Greek-trip FULL-shape fixture (greek.tavernaDetail):
//
//   1. Full-shape breakdown: the per_individual per-person shares render with the SERVER amounts, the
//      per_payer_charge + per_payer_balance roll-up renders — none recomputed (a screen-level
//      no-recompute guard asserts every on-screen money chunk is a fixture magnitude). A widened
//      payload (who-ate/drank/paid + food/alcohol components) renders those input rows too — proving
//      the additive full-shape path (the engine computes them; FOLLOW-UP-1 will serialize them).
//   2. €0.00 comped: the calm header renders (no error/empty reading).
//   3. Soft-deleted (status:"disabled"): struck-through + a Restore control (and NO Delete); pressing
//      Restore invalidates balances + history (the server re-nets; we never recompute).
//   4. Bare-row (breakdown sections empty): the page renders without crashing — graceful empty/skeleton
//      for the missing sections (the live backend returns only the bare row today).
//
// The page reads useActiveTrip() (trip + persons + currency) + useSession() — so each render wraps it
// in SessionProvider + an ActiveTripProvider mounted at the real /trips/:tripId/* layout route (both
// fetch through the shared MSW server). A fresh QueryClient per render isolates the cache; we spy on
// its invalidateQueries to assert the precise post-restore invalidation. MemoryRouter seeds the
// :expenseId param via the route path.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { ExpenseDetailPage } from "./ExpenseDetailPage";
import { SharesTable } from "./SharesTable";
import type { SharesBreakdown } from "./SharesTable";

function renderDetail(expenseId: number = greek.EXPENSE_IDS.taverna) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/expenses/${expenseId}`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/:expenseId" element={<ExpenseDetailPage />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { ...utils, invalidateSpy };
}

/**
 * Every distinct money MAGNITUDE the full-shape Taverna fixture should put on screen (per_individual
 * 31.07/31.06, per_payer_charge 62.14/62.12, per_payer_balance 124.26/62.14/62.12, total 186.40,
 * the food/alcohol components 132.40/54.00, and the payer's fronted amount 186.40). Every value is a
 * SERVER string — the screen-level guard asserts no rendered money chunk is OUTSIDE this set (the SPA
 * derived nothing; it only re-shapes the participations/payments rows, never sums an amount).
 */
const TAVERNA_MAGNITUDES = [
  "31", "07", "06", // per_individual
  "62", "14", "12", // per_payer_charge / balance
  "124", "26", // Женя's signed balance
  "186", "40", // total + Женя's fronted payment (186.40)
  "132", "54", "00", // food_component 132.40 + alcohol_component 54.00 (server strings)
];

describe("ExpenseDetailPage — full-shape breakdown (HIST-02)", () => {
  it("renders the per_individual shares + per-payer roll-up from SERVER strings (no recompute)", async () => {
    const { container } = renderDetail();

    // The header total renders the server string (186.40) — wait for the success reading.
    const main = await screen.findByText("Доли по людям");
    expect(main).toBeInTheDocument();

    // The per-person shares table shows each person's server share (Женя 31.07, Тимофей 31.06).
    const sharesTable = container.querySelector(".shares") as HTMLElement;
    expect(sharesTable).toBeTruthy();
    expect(within(sharesTable).getByText("Женя")).toBeInTheDocument();
    // The 31.07 share appears for the four .07 people + 31.06 for two — assert both magnitudes present.
    const tableMoney = sharesTable.querySelectorAll(".money");
    const tableText = Array.from(tableMoney).map((m) => m.textContent ?? "").join(" | ");
    expect(tableText).toMatch(/31/);
    expect(tableText).toMatch(/\.07/);
    expect(tableText).toMatch(/\.06/);

    // The per-payer roll-up renders (charge 62.14 + the signed balance 124.26 for Женя).
    const rollup = container.querySelector(".rollup") as HTMLElement;
    expect(rollup).toBeTruthy();
    const rollupText = (rollup.textContent ?? "").replace(/\s+/g, " ");
    expect(rollupText).toMatch(/62/);
    expect(rollupText).toMatch(/124/); // Женя's signed +124.26 balance

    // The reconcile trust line is STATIC (not a client sum). It no longer says "подтверждены
    // сервером": which process did the arithmetic is an implementation detail the reader of a
    // dinner bill has no use for.
    expect(screen.getByText("Доли сходятся с суммой счёта")).toBeInTheDocument();
  });

  it("renders who-ate/drank/paid + food/alcohol components when the full-shape breakdown carries them", () => {
    // The additive input rows + food/alcohol components are computed by the engine but NOT yet
    // serialized by the GET-detail endpoint (FOLLOW-UP-1) — and the zod DTO deliberately omits them
    // (no-phantom-fields, dto.ts). So we prove SharesTable renders them VERBATIM when a full-shape
    // breakdown DOES carry them by rendering the in-scope component directly (no parse boundary).
    const fullShape: SharesBreakdown = {
      ...greek.tavernaDetail.breakdown,
      ate: [
        greek.PERSON_IDS.zhenya,
        greek.PERSON_IDS.galya,
        greek.PERSON_IDS.tolya,
        greek.PERSON_IDS.vika,
        greek.PERSON_IDS.timofey,
        greek.PERSON_IDS.yulya,
      ],
      drank: [
        greek.PERSON_IDS.zhenya,
        greek.PERSON_IDS.tolya,
        greek.PERSON_IDS.timofey,
        greek.PERSON_IDS.yulya,
      ],
      paid: [{ id: greek.PERSON_IDS.zhenya, amount: "186.40" }],
      food_component: "132.40",
      alcohol_component: "54.00",
    };

    render(
      <SharesTable breakdown={fullShape} persons={greek.persons} currency="EUR" minorUnits={2} />,
    );

    // The input-row layers render with their headings…
    expect(screen.getByText("Кто ел")).toBeInTheDocument();
    expect(screen.getByText("Кто пил")).toBeInTheDocument();
    expect(screen.getByText("Кто платил")).toBeInTheDocument();

    // …and the food/alcohol components render as server strings (132.40 + 54.00) — never computed.
    expect(screen.getByText("Еда")).toBeInTheDocument();
    expect(screen.getByText("Алкоголь")).toBeInTheDocument();
    const body = document.body.textContent ?? "";
    expect(body).toMatch(/132/);
    expect(body).toMatch(/54/);
  });

  it("puts no on-screen money value outside the fixture magnitudes (screen-level no-recompute guard)", async () => {
    const { container } = renderDetail();
    await screen.findByText("Доли по людям");

    const moneyEls = container.querySelectorAll(".money");
    expect(moneyEls.length).toBeGreaterThan(0);
    for (const el of Array.from(moneyEls)) {
      const digits = (el.textContent ?? "").match(/\d+/g) ?? [];
      for (const d of digits) {
        expect(TAVERNA_MAGNITUDES).toContain(d);
      }
    }
  });
});

describe("ExpenseDetailPage — €0.00 comped", () => {
  it("renders a calm header for a €0.00 expense (not an error / empty reading)", async () => {
    // The comped Free-walking-tour: a €0.00 total with empty breakdown sections. The enriched detail
    // contract (Plan 06-02) always carries the components + participations/payments/alcohol_lines +
    // receipt, so a €0.00 row sends them as zeros / empty arrays / null (NOT an absent shape).
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          expense: {
            id: greek.EXPENSE_IDS.freeTour,
            trip: greek.TRIP_ID,
            category: greek.CATEGORY_IDS.excursion,
            date: "2026-05-01",
            total: "0.00",
            status: "active",
          },
          breakdown: {
            per_individual: [],
            per_payer_charge: [],
            per_payer_balance: [],
            food_component: "0.00",
            alcohol_component: "0.00",
          },
          participations: [],
          payments: [],
          alcohol_lines: [],
          receipt: null,
          balances: greek.balancesAllSettled,
        }),
      ),
    );

    const { container } = renderDetail(greek.EXPENSE_IDS.freeTour);

    // The header total renders €0.00 calmly (a settled-kind money chunk, not an error banner).
    await waitFor(() => {
      const moneys = container.querySelectorAll(".money");
      const hasZero = Array.from(moneys).some((m) => /0[.,]00/.test(m.textContent ?? ""));
      expect(hasZero).toBe(true);
    });
    // No error reading.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("Что-то пошло не так")).not.toBeInTheDocument();
    // The actions still offer Delete (it is an active expense).
    expect(screen.getByRole("button", { name: "Удалить расход" })).toBeInTheDocument();
  });
});

describe("ExpenseDetailPage — soft-deleted", () => {
  it("renders struck-through with a Restore control (NOT Delete) and restores → invalidates", async () => {
    const user = userEvent.setup();
    // A disabled expense detail (status:"disabled") — the page shows Restore instead of Delete.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, status: "disabled" },
        }),
      ),
      // Restore returns an ExpenseRead row (full shape: created_by/created_at/trip) flipped to active.
      http.post("*/api/expenses/:id/restore/", () =>
        HttpResponse.json(
          {
            id: greek.EXPENSE_IDS.taverna,
            trip: greek.TRIP_ID,
            category: greek.CATEGORY_IDS.food,
            date: "2026-05-02",
            total: "186.40",
            status: "active",
            created_by: 42,
            created_at: "2026-05-02T20:15:00Z",
          },
          { status: 200 },
        ),
      ),
    );

    const { container, invalidateSpy } = renderDetail();

    // The soft-deleted reading: a «Расход скрыт» note + the struck-through header, NO Delete action.
    expect(await screen.findAllByText("Расход скрыт")).not.toHaveLength(0);
    const head = container.querySelector(".detail-head") as HTMLElement;
    expect(head.className).toContain("disabled");
    expect(screen.queryByRole("button", { name: "Удалить расход" })).not.toBeInTheDocument();

    // Restore is offered (in the actions card) and fires the restore mutation.
    const restoreBtn = screen.getByRole("button", { name: "Восстановить расход" });
    await user.click(restoreBtn);

    // The restore invalidates the server-owned views (balances + history at minimum) — never recompute.
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
    });
    // The success toast fires.
    expect(await screen.findByText("Расход восстановлен")).toBeInTheDocument();
  });
});

describe("ExpenseDetailPage — empty-breakdown graceful degradation", () => {
  it("renders without crashing when the enriched breakdown lists are empty", async () => {
    // The enriched detail contract (Plan 06-02) always carries the components + participations/
    // payments/alcohol_lines + receipt — but a degenerate expense can have EMPTY breakdown lists.
    // The page must render the empty/skeleton placeholders for those sections, never crash and never
    // fabricate a share row.
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          expense: greek.tavernaDetail.expense,
          breakdown: {
            per_individual: [],
            per_payer_charge: [],
            per_payer_balance: [],
            food_component: "0.00",
            alcohol_component: "0.00",
          },
          participations: [],
          payments: [],
          alcohol_lines: [],
          receipt: null,
          balances: greek.balances,
        }),
      ),
    );

    const { container } = renderDetail();

    // The page still renders its section labels (the empty sections degrade to placeholders).
    expect(await screen.findByText("Доли по людям")).toBeInTheDocument();
    expect(screen.getByText("Свод по плательщикам")).toBeInTheDocument();
    // No error reading; the actions card is present.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Удалить расход" })).toBeInTheDocument();
    // No share rows were fabricated — the shares table body is absent (graceful empty placeholder).
    expect(container.querySelector(".shares")).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fixes 5-6 — no empty sections, and a heading that is not the tag again     //
// --------------------------------------------------------------------------- //
describe("ExpenseDetailPage — sections with nothing in them", () => {
  it("does not render «Кто пил» for a bill nobody drank on", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          // A dry bill: everyone ate, nobody drank.
          participations: greek.tavernaDetail.participations.map((p) => ({ ...p, drank: false })),
        }),
      ),
    );

    renderDetail();

    // The section that HAS members is there…
    expect(await screen.findByText("Кто ел")).toBeInTheDocument();
    // …and the one that has none is gone entirely — not a heading with a counter reading 0.
    expect(screen.queryByText("Кто пил")).not.toBeInTheDocument();
  });

  it("renders none of the member sections on a €0.00 comped row", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          expense: {
            id: greek.EXPENSE_IDS.freeTour,
            trip: greek.TRIP_ID,
            category: greek.CATEGORY_IDS.excursion,
            title: "",
            date: "2026-05-01",
            total: "0.00",
            status: "active",
          },
          breakdown: {
            per_individual: [],
            per_payer_charge: [],
            per_payer_balance: [],
            food_component: "0.00",
            alcohol_component: "0.00",
          },
          participations: [],
          payments: [],
          alcohol_lines: [],
          receipt: null,
          balances: greek.balancesAllSettled,
        }),
      ),
    );

    renderDetail(greek.EXPENSE_IDS.freeTour);
    await screen.findByText("Доли по людям");

    for (const heading of ["Кто ел", "Кто пил", "Кто платил"]) {
      expect(screen.queryByText(heading)).not.toBeInTheDocument();
    }
  });
});

describe("ExpenseDetailPage — the header", () => {
  it("titles an unnamed bill by its day instead of repeating the category tag", async () => {
    server.use(
      http.get("*/api/expenses/:id/", () =>
        HttpResponse.json({
          ...greek.tavernaDetail,
          expense: { ...greek.tavernaDetail.expense, title: "" },
        }),
      ),
    );

    const { container } = renderDetail();
    await screen.findByText("Доли по людям");

    // `.ttl` is the CARD's heading — the shell's own «Расход» page title is a different element.
    const heading = container.querySelector(".detail-head .ttl") as HTMLElement;
    // The tag still says «Еда»; the heading no longer says it a second time.
    expect((container.querySelector(".tag") as HTMLElement).textContent).toBe("Еда");
    expect(heading.textContent).not.toBe("Еда");
    // The day is human, and it appears exactly once on the card.
    expect(heading.textContent).toContain("2 мая");
    expect(screen.getAllByText(/2 мая/)).toHaveLength(1);
    expect(document.body.textContent ?? "").not.toContain("2026-05-02");
  });

  it("leads with the bill's own name when it has one", async () => {
    const { container } = renderDetail();
    await screen.findByText("Доли по людям");

    const heading = container.querySelector(".detail-head .ttl") as HTMLElement;
    expect(heading.textContent).toBe("Ужин в таверне");
  });
});
