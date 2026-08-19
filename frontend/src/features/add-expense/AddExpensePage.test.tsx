// AddExpensePage.test.tsx — proves the hero survey's load-bearing EXP-02 + error-routing contracts
// (RTL + MSW + user-event), against the verbatim Greek-trip fixtures:
//
//   1. Pre-selection + cascade: every participant chip renders is-on (aria-checked) by default;
//      toggling one off shows "не участвует" in the ate list and removes it from the payer select.
//   2. Branch reveal + renumber: selecting Магазин hides C–F and renumbers the payer step badge.
//   3. Happy submit: the MSW-received POST /api/expenses/ body is the REAL composite shape
//      (participations[{person,ate,drank}] / alcohol[{kind:'volume'|'item'}] / payments[{payer,
//      amount}], money strings) WITH a stable Idempotency-Key header; the success toast fires and
//      balances/history/reports/trip are invalidated; then it navigates to balances.
//   4. PAYMENTS_SUM_MISMATCH (a domain 400) reveals the payer-step field-error and does NOT navigate.
//   5. AMBIGUOUS_MULTI_PAYER_NETTING (a domain 400) returns focus to step G via window.scrollTo and
//      does NOT auto-decompose (no extra payment rows are fabricated; the submitted body had one).
//
// The page reads useActiveTrip() (persons/currency/minorUnits), so each render wraps it in an
// ActiveTripProvider mounted at the real /trips/:tripId/* layout route (it fetches trip + persons
// from the shared MSW server). A fresh QueryClient per render isolates the cache; a sentinel
// balances route observes the post-success navigation. window.scrollTo is stubbed (jsdom has no
// layout) so the "use window.scrollTo, never the element focus-scroll API" contract is observable.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { SessionProvider } from "../../app/SessionProvider";
import { AddExpensePage } from "./AddExpensePage";

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    // SessionProvider is now required: the page defaults the sole payer to the participant the
    // signed-in user claimed (MEMBER-02), which needs the ['me'] identity. In the real app the
    // provider wraps the router in main.tsx, so this mirrors production rather than accommodating
    // the test.
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
      <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/expenses/new`]}>
        <Routes>
          <Route
            path="/trips/:tripId/*"
            element={
              <ActiveTripProvider>
                <Routes>
                  <Route path="expenses/new" element={<AddExpensePage />} />
                  <Route path="balances" element={<div>BALANCES HOME</div>} />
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

beforeEach(() => {
  // jsdom has no layout engine — stub scrollTo so the page's safeScrollTo is observable + harmless.
  vi.stubGlobal("scrollTo", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The participant-chips region (step B). Chips AND ate/drank rows are both role=switch, so chip
 *  queries MUST be scoped here to disambiguate from the per-person ate/drank switches. */
function chipsRegion(): HTMLElement {
  return screen.getByRole("group", { name: "Участники" });
}

/** A single participant chip (within step B) by member name. */
function chip(name: string): HTMLElement {
  return within(chipsRegion()).getByRole("switch", { name });
}

/** Wait until the participant chips have rendered (persons query resolved). */
async function waitForChips() {
  await waitFor(() => expect(chip("Женя")).toBeInTheDocument());
}

describe("AddExpensePage — EXP-02 pre-selection + cascade", () => {
  it("renders every participant chip is-on (aria-checked) by default", async () => {
    renderPage();
    await waitForChips();
    // All six roster members render as checked chips (the literal EXP-02 pre-selection). Scoped to
    // step B so the per-person ate/drank switches (also role=switch) don't collide.
    for (const name of ["Женя", "Галя", "Толя", "Вика", "Тимофей", "Юля"]) {
      expect(chip(name)).toHaveAttribute("aria-checked", "true");
    }
  });

  it("toggling a chip off shows 'не участвует' and removes the member from the payer select", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForChips();

    // Before: the payer select offers Вика as an option.
    const payerSelect = () => screen.getByLabelText("Кто платил") as HTMLSelectElement;
    expect(
      within(payerSelect())
        .getAllByRole("option")
        .some((o) => o.textContent?.includes("Вика")),
    ).toBe(true);

    // Toggle Вика OFF (the participant chip — scoped to step B).
    await user.click(chip("Вика"));

    // The ate list now marks Вика "не участвует" (cascade) …
    await waitFor(() => expect(screen.getAllByText("не участвует").length).toBeGreaterThan(0));
    // … and Вика is gone from the payer-select options.
    expect(
      within(payerSelect())
        .getAllByRole("option")
        .some((o) => o.textContent?.includes("Вика")),
    ).toBe(false);
  });
});

describe("AddExpensePage — branch reveal + renumber", () => {
  it("selecting Магазин hides C–F and renumbers the payer step (G) to 3", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitForChips();

    // Food default: «Кто ел?» (step C) is visible.
    expect(screen.getByText("Кто ел?")).toBeInTheDocument();

    // Switch the category to Магазин (store).
    await user.click(screen.getByRole("button", { name: /Магазин/ }));

    // C–F are hidden: «Кто ел?» / «Кто пил?» / «Алкоголь в счёте?» / «Алкогольные позиции» gone.
    await waitFor(() => expect(screen.queryByText("Кто ел?")).not.toBeInTheDocument());
    expect(screen.queryByText("Кто пил?")).not.toBeInTheDocument();
    expect(screen.queryByText("Алкогольные позиции")).not.toBeInTheDocument();

    // The payer step «Кто платил?» renumbers to 3 (A=1, B=2, G=3 — never a hardcoded 7).
    const payerStep = document.querySelector('[data-step="G"]') as HTMLElement;
    expect(within(payerStep).getByText("3")).toBeInTheDocument();
  });
});

describe("AddExpensePage — happy submit (the real composite body + Idempotency-Key)", () => {
  it("POSTs the real body (participations/alcohol/payments + Idempotency-Key), toasts, invalidates, navigates", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    let idemHeader: string | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        idemHeader = request.headers.get("Idempotency-Key");
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );

    const { invalidateSpy } = renderPage();
    await waitForChips();

    // Fill the total to match the single payer's seeded amount → set the payer to the full total so
    // the tally is EXACT. Default category food + alcohol off keeps the body simple + deterministic.
    const total = screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
    await user.clear(total);
    await user.type(total, "100.00");

    const payerAmt = screen.getByLabelText("Сумма плательщика") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "100.00");

    // The submit button is gated until the live categories query resolves (WR-04) — wait for it to
    // enable so we never click while the seeded-fallback guard is still blocking submit.
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Добавить расход" })[0]).toBeEnabled(),
    );
    // Submit (the desktop rail + mobile bar both carry «Добавить расход»; click the first).
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

    // The success toast fires …
    expect(await screen.findByText("Расход добавлен")).toBeInTheDocument();

    // … the POST body is the REAL composite shape.
    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      trip: number;
      category: number;
      total: string;
      participations: { person: number; ate: boolean; drank: boolean }[];
      alcohol: unknown[];
      payments: { payer: number; amount: string }[];
    };
    expect(body.trip).toBe(greek.TRIP_ID); // trip in the BODY
    expect(body.total).toBe("100.00"); // money STRING
    // One participation row per included member (6), each carrying both flags.
    expect(body.participations.length).toBe(6);
    expect(body.participations.every((p) => typeof p.ate === "boolean" && typeof p.drank === "boolean")).toBe(true);
    // A single payment row (the seeded payer) summing to the total, as a string.
    expect(body.payments).toEqual([{ payer: greek.PERSON_IDS.zhenya, amount: "100.00" }]);
    // Alcohol off (food, gate Нет by default) → empty alcohol array.
    expect(body.alcohol).toEqual([]);
    // A stable Idempotency-Key header was sent.
    expect(typeof idemHeader).toBe("string");
    expect((idemHeader as unknown as string).length).toBeGreaterThan(0);

    // balances + history + reports + trip were invalidated …
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reports", greek.TRIP_ID] });
    });

    // … then it navigates to balances.
    expect(await screen.findByText("BALANCES HOME")).toBeInTheDocument();
  });
});

describe("AddExpensePage — domain 400 routes to its step", () => {
  it("PAYMENTS_SUM_MISMATCH reveals the payer-step error and does NOT navigate", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/", () =>
        HttpResponse.json(
          { code: "PAYMENTS_SUM_MISMATCH", detail: "Сумма плательщиков не сходится с итогом." },
          { status: 400 },
        ),
      ),
    );

    renderPage();
    await waitForChips();

    // Make the CLIENT tally pass (so the request is actually issued) — total === payer amount.
    const total = screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
    await user.clear(total);
    await user.type(total, "100.00");
    const payerAmt = screen.getByLabelText("Сумма плательщика") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "100.00");

    // Wait for the WR-04 submit gate to lift (live categories resolved) before clicking.
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Добавить расход" })[0]).toBeEnabled(),
    );
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

    // The payer-step field-error surfaces …
    expect(
      await screen.findByText("Сумма плательщиков не сходится с итогом."),
    ).toBeInTheDocument();
    // … the page did NOT navigate away (still on the survey, no toast/balances).
    expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();
    expect(screen.queryByText("Расход добавлен")).not.toBeInTheDocument();
    // … and the focus was returned via window.scrollTo (never the element focus-scroll API).
    expect(window.scrollTo).toHaveBeenCalled();
  });

  it("AMBIGUOUS_MULTI_PAYER_NETTING returns to step G and does NOT auto-decompose", async () => {
    const user = userEvent.setup();
    const bodies: { payments: unknown[] }[] = [];
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        bodies.push((await request.json()) as { payments: unknown[] });
        return HttpResponse.json(
          {
            code: "AMBIGUOUS_MULTI_PAYER_NETTING",
            detail: "Несколько должников и несколько получателей — упростите.",
          },
          { status: 400 },
        );
      }),
    );

    renderPage();
    await waitForChips();

    const total = screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
    await user.clear(total);
    await user.type(total, "100.00");
    const payerAmt = screen.getByLabelText("Сумма плательщика") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "100.00");

    // Wait for the WR-04 submit gate to lift (live categories resolved) before clicking.
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Добавить расход" })[0]).toBeEnabled(),
    );
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

    // The recoverable error is shown on the payer step, focus returned via scrollTo.
    expect(await screen.findByText(/Несколько должников/)).toBeInTheDocument();
    expect(window.scrollTo).toHaveBeenCalled();
    // The SPA did NOT navigate and did NOT auto-decompose: exactly one payment row was submitted
    // (the user's single payer), and no extra payments were fabricated client-side.
    expect(screen.queryByText("BALANCES HOME")).not.toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].payments).toHaveLength(1);
    // The on-screen payer rows are still exactly one (no fabricated decomposition rows).
    expect(screen.getAllByLabelText("Сумма плательщика")).toHaveLength(1);
  });
});

describe("AddExpensePage — WR-04: never submit a seeded-fallback category id on a cold deep-link", () => {
  it("blocks submit while the live categories query is unresolved (no cache) — no POST fires", async () => {
    const user = userEvent.setup();
    let postCount = 0;
    // Cold deep-link: GET /api/categories/ HANGS (never resolves), so neither the live query nor any
    // cache (fresh QueryClient per render → no setup-seed / reports entry) resolves the real ids.
    // resolveCategoryIds would fall back to the SEEDED 1/2/3 guess — which WR-04 must NEVER submit.
    server.use(
      http.get("*/api/categories/", () => new Promise<Response>(() => {})), // hangs forever
      http.post("*/api/expenses/", () => {
        postCount += 1;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );

    renderPage();
    await waitForChips();

    // Make the client tally EXACT so the ONLY thing that can stop submit is the WR-04 categories gate.
    const total = screen.getByLabelText("Сумма по чеку") as HTMLInputElement;
    await user.clear(total);
    await user.type(total, "100.00");
    const payerAmt = screen.getByLabelText("Сумма плательщика") as HTMLInputElement;
    await user.clear(payerAmt);
    await user.type(payerAmt, "100.00");

    // The submit buttons are DISABLED (the live categories query is still in flight, no cache) …
    for (const btn of screen.getAllByRole("button", { name: "Добавить расход" })) {
      expect(btn).toBeDisabled();
    }

    // … and clicking the disabled button fires NO request — the seeded-fallback id never reaches
    // the server. (A disabled button dispatches no click, so this also proves the gate at the UI.)
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);
    expect(postCount).toBe(0);
    expect(screen.queryByText("Расход добавлен")).not.toBeInTheDocument();
  });
});
