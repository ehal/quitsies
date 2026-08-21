// routes.test.tsx — a LIGHTWEIGHT routing smoke (RTL + MSW). The deep behavior of each screen is
// covered by that screen's own test; here we only prove the 05-12 wiring: the route TABLE resolves
// every path to its REAL screen (the wave-5 placeholders are gone) under the right layout.
//
// We rebuild the app's exported `routes` tree with `createMemoryRouter` (same elements, controllable
// initialEntries) and render it through `RouterProvider`, inside a fresh QueryClient. The shared MSW
// server (src/test/setup.ts) answers GET /api/auth/user/ (the ProtectedRoute gate), /api/trips/:id/,
// /api/persons/ and /api/trips/:id/balances/ with the Greek-trip fixtures, so the protected tree and
// the trip-context layout (ActiveTripProvider) resolve without a live backend.
//
// Asserted wiring:
//   1. /login                       → the shell-free AuthPage (brand panel «Кто кому должен …»; NO AppShell page-head)
//   2. /trips/:id/balances          → BalancesPage (the «Балансы» page-head h1)
//   3. /trips/:id                    → redirects to …/balances (lands on the «Балансы» h1)

import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { routes } from "./routes";
import { SessionProvider } from "./SessionProvider";
import * as greek from "../test/fixtures/greek-trip";

/**
 * Render the REAL exported route tree at `path`, with auth + trip queries served by the shared MSW.
 * Mirrors main.tsx's provider order exactly — QueryClientProvider → SessionProvider → RouterProvider
 * — so the protected screens that call useSession() (e.g. BalancesPage) resolve as they do in the app.
 */
function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <RouterProvider router={router} />
      </SessionProvider>
    </QueryClientProvider>,
  );
}

describe("routes.tsx — 05-12 wiring smoke", () => {
  it("mounts the shell-free AuthPage at /login (brand panel, no AppShell page-head)", async () => {
    renderAt("/login");

    // AuthPage is the ONE shell-free screen — its brand panel headline renders, and the login
    // heading «С возвращением» (path selects login mode). No AppShell page-head «Балансы».
    // PERF-CODE-SPLIT: AuthPage is now lazy, so both headings resolve asynchronously through
    // Suspense — await BOTH (a synchronous getByRole could miss the lazy chunk's first paint).
    expect(
      await screen.findByRole("heading", { name: "Кто кому должен — точно и без споров" }),
    ).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "С возвращением" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Балансы" })).not.toBeInTheDocument();
  });

  it("mounts BalancesPage at /trips/:tripId/balances (under the ActiveTripProvider layout)", async () => {
    renderAt(`/trips/${greek.TRIP_ID}/balances`);

    // The ProtectedRoute gate (GET /api/auth/user/ 200) admits the tree, the ActiveTripProvider
    // layout resolves the trip, and BalancesPage composes an AppShell whose page-head h1 is «Балансы».
    expect(await screen.findByRole("heading", { name: "Балансы" })).toBeInTheDocument();
    // The balances answer ultimately resolves (the celebrated/normal reading) — assert the directed
    // edge claim surfaces, proving the REAL BalancesPage (not a placeholder) rendered its query.
    await waitFor(() =>
      expect(screen.getAllByText(/должен/).length).toBeGreaterThan(0),
    );
  });

  it("redirects /trips/:tripId (index) to …/balances", async () => {
    renderAt(`/trips/${greek.TRIP_ID}`);

    // The index route is a <Navigate to="balances" replace/>, so the trip home lands on BalancesPage.
    expect(await screen.findByRole("heading", { name: "Балансы" })).toBeInTheDocument();
  });

  it("mounts the settings screen at /trips/:tripId/settings (UX-05)", async () => {
    renderAt(`/trips/${greek.TRIP_ID}/settings`);

    expect(
      await screen.findByRole("heading", { name: "Настройки поездки" }),
    ).toBeInTheDocument();
  });

  it("mounts the edit survey at /trips/:tripId/expenses/:expenseId/edit (UX-04)", async () => {
    renderAt(`/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.taverna}/edit`);

    // The SAME form component as /expenses/new, in edit mode — the page-head names the mode, and
    // the recorded bill's title proves it hydrated rather than rendering a blank form.
    //
    // Ф2 NOTE (out-of-unit, minimal): the v2 form moved the title into the amount card, where it is
    // the auto-title field (pattern 12) labelled «Название расхода» — the v1 «Название
    // (необязательно)» field no longer exists. Only the LABEL changed here; the claim is the same
    // one the test always made, that this route hydrates the recorded bill instead of a blank form.
    expect(await screen.findByRole("heading", { name: "Изменить расход" })).toBeInTheDocument();
    await waitFor(() =>
      expect((screen.getByLabelText("Название расхода") as HTMLInputElement).value).toBe(
        "Ужин в таверне",
      ),
    );
  });

  it("redirects a non-numeric :tripId to the trip list, not a stuck skeleton (FRESH-FRONTEND-1)", async () => {
    renderAt("/trips/abc/balances");

    // TripLayout guards a non-numeric :tripId (NaN would disable the queries -> permanent skeleton)
    // and <Navigate>s to /trips, which renders the TripsPage (subtitle «Все ваши поездки») — never
    // the «Балансы» trip-home that would hang on a never-resolving skeleton.
    expect(await screen.findByText("Все ваши поездки")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Балансы" })).not.toBeInTheDocument();
  });
});
