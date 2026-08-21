// TripsPage.test.tsx — proves the trip-list lifecycle (RTL + MSW), the three branches as DISTINCT
// states, and the no-fabricated-money rule:
//
//   1. Empty: GET /api/trips/ → []  ⇒ the empty state (data-state="empty") + the «Создать поездку»
//      CTA render; the CTA navigates to /trips/new (sentinel).
//   2. Populated: GET /api/trips/ → rows ⇒ each trip name renders as a link to /trips/:id; the
//      normal state (data-state="normal") is shown — NOT the empty/loading state.
//   3. Error: GET /api/trips/ → 500 ⇒ a retryable error (data-state="error") with a «Повторить»
//      button; loading and empty are NOT shown.
//
// Distinctness: each branch tags its <section data-state="…"> so the test asserts only one of
// {loading, empty, normal, error} is present at a time (loading ≠ empty ≠ normal ≠ error).
//
// TripsPage calls useSession(), so the rig wraps it in a SessionProvider (the shared MSW server's
// GET /api/auth/user/ handler resolves the ['me'] probe). A fresh QueryClient per render isolates
// the ['trips'] + ['me'] caches; retry:false makes a 500 resolve to isError immediately.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { TripsPage } from "./TripsPage";

function renderTrips() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={["/trips"]}>
          <Routes>
            <Route path="/trips" element={<TripsPage />} />
            <Route path="/trips/new" element={<div>CREATE TRIP SCREEN</div>} />
            {/* tapping a card lands on /trips/:id (the real app redirects it to balances) */}
            <Route path="/trips/:tripId" element={<div>TRIP HOME</div>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

describe("TripsPage — empty (first run)", () => {
  it("renders the empty state + «Создать поездку» CTA and navigates to /trips/new", async () => {
    const user = userEvent.setup();
    // SCALE-PAGINATION: /api/trips/ returns the {next,previous,results} envelope (empty page).
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );

    renderTrips();

    // The empty branch (distinct from loading/normal): copy + CTA.
    expect(await screen.findByText("Пока нет поездок")).toBeInTheDocument();
    const empty = document.querySelector('[data-state="empty"]');
    expect(empty).not.toBeNull();
    // Neither the populated grid nor the loading skeleton is present.
    expect(document.querySelector('[data-state="normal"]')).toBeNull();
    expect(document.querySelector('[data-state="loading"]')).toBeNull();

    // The CTA navigates to the create flow. Scoped to the empty state on purpose: the shell's
    // desktop page-head carries a second «Создать поездку» (see the create-action block below),
    // and an unscoped query would match both.
    await user.click(within(empty as HTMLElement).getByRole("button", { name: /Создать поездку/ }));
    expect(await screen.findByText("CREATE TRIP SCREEN")).toBeInTheDocument();
  });
});

describe("TripsPage — populated list", () => {
  it("renders each trip name as a link to /trips/:id (normal state, not empty)", async () => {
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
      ),
    );

    renderTrips();

    // The trip name renders…
    const link = await screen.findByRole("link", { name: new RegExp(greek.trip.name) });
    // …as an anchor to /trips/:id.
    expect(link).toHaveAttribute("href", `/trips/${greek.TRIP_ID}`);

    // The normal branch is shown; the empty branch is NOT.
    expect(document.querySelector('[data-state="normal"]')).not.toBeNull();
    expect(document.querySelector('[data-state="empty"]')).toBeNull();
  });

  it("does NOT fabricate a money/net-position chip on a card (no backend field)", async () => {
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
      ),
    );

    renderTrips();

    await screen.findByRole("link", { name: new RegExp(greek.trip.name) });

    // The mockup's `.money` net chip (`.tc-foot`) is intentionally dropped (FOLLOW-UP-3) — there is
    // no money element rendered anywhere on the list.
    expect(document.querySelector(".money")).toBeNull();
  });
});

describe("TripsPage — error", () => {
  it("renders a retryable error (with «Повторить») on a 500 — not loading, not empty", async () => {
    server.use(http.get("*/api/trips/", () => new HttpResponse(null, { status: 500 })));

    renderTrips();

    // The retryable error branch (distinct from empty/loading).
    expect(await screen.findByText("Не удалось загрузить поездки")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    const errorSection = document.querySelector('[data-state="error"]');
    expect(errorSection).not.toBeNull();
    expect(document.querySelector('[data-state="empty"]')).toBeNull();
    expect(document.querySelector('[data-state="loading"]')).toBeNull();
  });

  it("a 403 shows the no-access message and NO retry", async () => {
    server.use(http.get("*/api/trips/", () => new HttpResponse(null, { status: 403 })));

    renderTrips();

    expect(await screen.findByText("У вас нет доступа к этой поездке")).toBeInTheDocument();
    // No retry affordance on a forbidden.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Повторить" })).not.toBeInTheDocument(),
    );
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 10 — «Создать поездку» is a full-width target, not a corner button      //
// --------------------------------------------------------------------------- //
describe("TripsPage — the create action", () => {
  it("renders the CTA full width above the list", async () => {
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
      ),
    );

    renderTrips();

    // BOTH chromes are in the DOM at once (CSS picks one per breakpoint), so the CTA is queried
    // per chrome rather than globally.
    const normal = (await screen.findByRole("link", { name: new RegExp(greek.trip.name) }))
      .closest('[data-state="normal"]') as HTMLElement;
    const cta = within(normal).getByRole("button", { name: /Создать поездку/ });
    // `.btn-block` is the design system's full-width modifier — the audit's «вне зоны большого
    // пальца» complaint was about a small right-aligned button, so the width IS the fix.
    expect(cta.className).toContain("btn-block");
  });

  it("does NOT double up on an empty list — the empty state owns the only CTA", async () => {
    // The page-head action and the empty state's CTA are both primary and both say the same
    // thing; on a desktop first run they landed ~100px apart, asking a brand-new visitor to
    // choose between two identical buttons.
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );

    renderTrips();

    await screen.findByText("Пока нет поездок");
    expect(screen.getAllByRole("button", { name: /Создать поездку/ })).toHaveLength(1);
  });

  it("also offers it in the desktop page-head, where the full-width one is hidden", async () => {
    // The mobile CTA is `display: none` at >=1024 (a full-width primary across a 1000px column is
    // a wall) and for a long time NOTHING replaced it: a desktop user who already had one trip
    // could not create a second. Only the empty state still had a CTA, which is why it survived.
    server.use(
      http.get("*/api/trips/", () =>
        HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
      ),
    );

    renderTrips();

    await screen.findByRole("link", { name: new RegExp(greek.trip.name) });
    const head = document.querySelector(".page-head") as HTMLElement;
    expect(head).not.toBeNull();
    const cta = within(head).getByRole("button", { name: /Создать поездку/ });
    // Not full-width here — it sits beside the heading.
    expect(cta.className).not.toContain("btn-block");
  });
});
