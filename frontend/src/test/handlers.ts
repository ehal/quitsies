// handlers.ts — MSW 2.x request handlers returning the REAL DTO shapes (the reconciled Greek-trip
// fixtures) for every consumed route. The shared `server` is started/reset/closed by the Vitest
// setup (src/test/setup.ts); individual tests override behavior per-case with `server.use(...)`.
//
// Handler URLs use the `*/api/...` wildcard host because the axios client's baseURL is the relative
// `/api`, which resolves against the jsdom origin — the wildcard matches regardless of that origin.
// More-specific routes (/.../restore/, /.../receipts/) are registered BEFORE the `:id` route so the
// first match wins correctly (MSW resolves in registration order).

import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";

import * as greek from "./fixtures/greek-trip";

export const handlers = [
  // --- Auth ---------------------------------------------------------------- //
  http.get("*/api/auth/user/", () => HttpResponse.json(greek.user)),
  http.post("*/api/auth/login/", () => HttpResponse.json(greek.jwt)),
  http.post("*/api/auth/logout/", () => new HttpResponse(null, { status: 200 })),
  http.post("*/api/auth/token/refresh/", () => HttpResponse.json({ access: "refreshed" })),
  http.post("*/api/auth/registration/", () => HttpResponse.json(greek.jwt, { status: 201 })),

  // --- Trips / persons / setup --------------------------------------------- //
  http.post("*/api/trips/setup/", () =>
    HttpResponse.json(
      {
        trip: {
          id: greek.TRIP_ID,
          name: greek.trip.name,
          currency: greek.trip.currency,
          status: greek.trip.status,
        },
        persons: greek.persons.map((p) => ({
          id: p.id,
          display_name: p.display_name,
          user: p.user,
          settled_by: p.settled_by,
        })),
        categories: [
          { id: greek.CATEGORY_IDS.food, name: "Food", supports_alcohol: true },
          { id: greek.CATEGORY_IDS.store, name: "Store", supports_alcohol: false },
          { id: greek.CATEGORY_IDS.excursion, name: "Excursion", supports_alcohol: false },
        ],
      },
      { status: 201 },
    ),
  ),
  // --- Invitations (MEMBER-02) --------------------------------------------- //
  // Registered BEFORE the generic `*/api/trips/:id/` route below, like balances/reports: MSW
  // resolves in registration order, and `/trips/1/invitations/` would otherwise be swallowed.
  http.get("*/api/trips/:id/invitations/", () => HttpResponse.json(greek.invitations)),
  http.post("*/api/trips/:id/invitations/", () =>
    HttpResponse.json(greek.invitationCreated, { status: 201 }),
  ),
  http.delete("*/api/trips/:id/invitations/:pk/", () => new HttpResponse(null, { status: 204 })),
  // The token travels in the BODY, so these are POSTs with no path parameter (see api/invitations.ts).
  http.post("*/api/invitations/preview/", () => HttpResponse.json(greek.invitePreview)),
  http.post("*/api/invitations/accept/", () => HttpResponse.json(greek.trip)),
  // Claim returns the updated Person, now carrying the caller's user id.
  http.post("*/api/persons/:id/claim/", ({ params }) =>
    HttpResponse.json({
      ...greek.persons.find((p) => p.id === Number(params.id))!,
      user: greek.user.id,
    }),
  ),

  http.get("*/api/trips/:id/balances/", () => HttpResponse.json(greek.balances)),
  http.get("*/api/trips/:id/reports/", () => HttpResponse.json(greek.reports)),
  http.get("*/api/trips/:id/", () => HttpResponse.json(greek.trip)),
  // SCALE-PAGINATION: /trips/ and /persons/ now return the {next,previous,results} page envelope.
  http.get("*/api/trips/", () =>
    HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
  ),
  http.get("*/api/persons/", () =>
    HttpResponse.json({ next: null, previous: null, results: greek.persons }),
  ),
  // GET /api/categories/?trip= — a PLAIN array (not paginated); the real per-trip category list (06-03).
  http.get("*/api/categories/", () => HttpResponse.json(greek.categories)),

  // --- Expenses (specific sub-routes before the :id route) ----------------- //
  http.post("*/api/expenses/:id/restore/", () => {
    const restored = { ...greek.expenseRows.find((e) => e.status === "disabled")!, status: "active" };
    return HttpResponse.json(restored, { status: 200 });
  }),
  http.post("*/api/expenses/:id/receipts/", () => HttpResponse.json(greek.receipt, { status: 201 })),
  http.get("*/api/expenses/:id/", () => HttpResponse.json(greek.tavernaDetail)),
  http.put("*/api/expenses/:id/", () => HttpResponse.json(greek.tavernaDetail)),
  http.delete("*/api/expenses/:id/", () => new HttpResponse(null, { status: 204 })),
  http.post("*/api/expenses/", () => HttpResponse.json(greek.tavernaDetail, { status: 201 })),
  http.get("*/api/expenses/", () => HttpResponse.json(greek.historyPage)),

  // --- Settlements --------------------------------------------------------- //
  http.post("*/api/settlements/:id/restore/", () =>
    HttpResponse.json(greek.settlements[0], { status: 200 }),
  ),
  http.post("*/api/settlements/", () => HttpResponse.json(greek.settlements[0], { status: 201 })),
  // UX-06: the audited soft-delete of a wrongly recorded transfer (204, no body).
  http.delete("*/api/settlements/:id/", () => new HttpResponse(null, { status: 204 })),
  http.get("*/api/settlements/", () => HttpResponse.json(greek.settlementsPage)),

  // --- Receipts (auth-gated serve) ----------------------------------------- //
  http.get("*/api/receipts/:id/", () =>
    HttpResponse.json(greek.receipt), // metadata stand-in; the real endpoint streams bytes
  ),
];

/** The shared MSW server for the Vitest suite (lifecycle wired in src/test/setup.ts). */
export const server = setupServer(...handlers);
