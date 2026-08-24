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

/**
 * The composite-write response, chosen by what the request actually carried (Ф2).
 *
 * The real endpoint answers create AND edit with the same enriched `_serialize_expense_result`
 * shape, and since Ф2 that shape ALWAYS carries `personal_items` (echoed from the stored dish
 * rows) plus `breakdown.personal_component` — `[]` / `"0.00"` on a bill with no dishes. So does
 * this handler: a body with no `personal_items` gets the dishless Taverna bill back, a body WITH
 * them gets the three-layer one (108.00 + 54.00 + 24.40 == 186.40), and the rows themselves are
 * echoed VERBATIM from the request, `title` defaulted to `""` exactly as the serializer does.
 *
 * Echoing the request's rows rather than the fixture's is what makes the form testable: a test
 * can assert the dish it typed came back. The COMPONENTS stay the fixture's, because they are
 * the server's arithmetic and nothing here is allowed to do money math — which means a test that
 * posts amounts other than the flagship ones must override this handler, or it will read a
 * breakdown that does not describe the bill it sent.
 */
async function compositeWriteResponse(request: Request) {
  const body = ((await request.json().catch(() => null)) ?? {}) as {
    personal_items?: { person: number; title?: string; amount: string }[];
  };
  const dishes = body.personal_items ?? [];
  if (dishes.length === 0) return greek.tavernaDetail;
  return {
    ...greek.tavernaWithDishDetail,
    personal_items: dishes.map((row) => ({
      person: row.person,
      title: row.title ?? "", // the request may omit the label; the echo never does
      amount: row.amount,
    })),
  };
}

export const handlers = [
  // --- Auth ---------------------------------------------------------------- //
  http.get("*/api/auth/user/", () => HttpResponse.json(greek.user)),
  http.post("*/api/auth/login/", () => HttpResponse.json(greek.jwt)),
  http.post("*/api/auth/logout/", () => new HttpResponse(null, { status: 200 })),
  http.post("*/api/auth/token/refresh/", () => HttpResponse.json({ access: "refreshed" })),
  http.post("*/api/auth/registration/", () => HttpResponse.json(greek.jwt, { status: 201 })),
  // Ф4 — the profile surface. All three return the FULL user object, mirroring the real endpoints
  // (the SPA repaints from the response instead of re-fetching).
  http.patch("*/api/auth/user/", async ({ request }) => {
    const body = (await request.json()) as { display_name?: string };
    return HttpResponse.json({ ...greek.user, display_name: body.display_name ?? "" });
  }),
  http.post("*/api/auth/user/photo/", () =>
    HttpResponse.json({ ...greek.user, photo_url: "/api/users/42/photo/?v=fresh0000000" }),
  ),
  http.delete("*/api/auth/user/photo/", () =>
    HttpResponse.json({ ...greek.user, photo_url: null }),
  ),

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
        // EXACTLY the four keys `setup_trip` returns per person — no `photo_url`: the setup body
        // is built by hand in the service, not by PersonSerializer, and a mock that invents a key
        // teaches the next reader a shape the server does not have.
        persons: greek.persons.map((p) => ({
          id: p.id,
          display_name: p.display_name,
          user: p.user,
          settled_by: p.settled_by,
        })),
        // FOUR categories, each with its Ф6 `kind` — mirroring `_DEFAULT_CATEGORIES` («Еда» and
        // «Магазин» plain, «Экскурсия» booking, «Жильё» stay). This is NOT decoration: CreateTripPage
        // seeds this very array into `queryKeys.tripCategories(tripId)`, and the add-expense form
        // reads that cache as its fallback source. Three rows with no `kind` (zod then defaults them
        // to "plain") made the path «создали поездку → сразу завели бронь» prove the OPPOSITE of
        // production — a green test showing no booking block where the real server offers one.
        categories: [
          { id: greek.CATEGORY_IDS.food, name: "Food", supports_alcohol: true, kind: "plain" },
          { id: greek.CATEGORY_IDS.store, name: "Store", supports_alcohol: false, kind: "plain" },
          {
            id: greek.CATEGORY_IDS.excursion,
            name: "Excursion",
            supports_alcohol: false,
            kind: "booking",
          },
          {
            id: greek.CATEGORY_IDS.housing,
            name: "Housing",
            supports_alcohol: false,
            kind: "stay",
          },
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
  // Ф6 — the reminders singleton. Registered beside balances/reports and BEFORE the generic
  // `*/api/trips/:id/` route, which would otherwise swallow it (MSW resolves in order).
  // The EMPTY payload by default — see `remindersNone` for why the exception is not the default.
  http.get("*/api/trips/:id/reminders/", () => HttpResponse.json(greek.remindersNone)),
  http.get("*/api/trips/:id/reports/", () => HttpResponse.json(greek.reports)),
  http.get("*/api/trips/:id/", () => HttpResponse.json(greek.trip)),
  // SCALE-PAGINATION: /trips/ and /persons/ now return the {next,previous,results} page envelope.
  http.get("*/api/trips/", () =>
    HttpResponse.json({ next: null, previous: null, results: [greek.trip] }),
  ),
  http.get("*/api/persons/", () =>
    HttpResponse.json({ next: null, previous: null, results: greek.persons }),
  ),
  // GET /api/categories/?trip= — a PLAIN array (not paginated); the real per-trip category list
  // (06-03), including tombstones so history can still name them (UX-10).
  http.get("*/api/categories/", () => HttpResponse.json(greek.categories)),
  // UX-10 write surface. The detail routes are registered BEFORE the collection POST so MSW's
  // registration-order resolution picks the right one.
  http.patch("*/api/categories/:id/", async ({ params, request }) => {
    const patch = (await request.json()) as Partial<{ name: string; supports_alcohol: boolean }>;
    const existing = greek.categories.find((c) => c.id === Number(params.id))!;
    return HttpResponse.json({ ...existing, ...patch });
  }),
  http.delete("*/api/categories/:id/", () => new HttpResponse(null, { status: 204 })),
  http.post("*/api/categories/", async ({ request }) => {
    const body = (await request.json()) as { name: string; supports_alcohol: boolean };
    return HttpResponse.json(
      { id: 900, name: body.name, supports_alcohol: body.supports_alcohol, status: "active" },
      { status: 201 },
    );
  }),
  // UX-05 write surface — participants + the trip rename. `*/api/persons/:id/claim/` is already
  // registered above, and MSW resolves in registration order, so it still wins for that path.
  http.patch("*/api/persons/:id/", async ({ params, request }) => {
    const patch = (await request.json()) as Partial<{
      display_name: string;
      settled_by: number | null;
    }>;
    const existing = greek.persons.find((p) => p.id === Number(params.id))!;
    return HttpResponse.json({ ...existing, ...patch });
  }),
  http.delete("*/api/persons/:id/", () => new HttpResponse(null, { status: 204 })),
  http.post("*/api/persons/", async ({ request }) => {
    const body = (await request.json()) as { display_name: string; settled_by: number | null };
    return HttpResponse.json(
      {
        id: 901,
        trip: greek.TRIP_ID,
        display_name: body.display_name,
        user: null,
        settled_by: body.settled_by ?? null,
        status: "active",
        // A just-created participant is managed (no account), so it cannot have a photo.
        photo_url: null,
      },
      { status: 201 },
    );
  }),
  http.patch("*/api/trips/:id/", async ({ request }) => {
    const body = (await request.json()) as { name: string };
    return HttpResponse.json({ ...greek.trip, name: body.name });
  }),

  // --- Expenses (specific sub-routes before the :id route) ----------------- //
  // Ф6 — the booking actions + the thread. ALL registered before `*/api/expenses/:id/`, which is a
  // single-segment pattern that would otherwise never let these multi-segment routes match.
  //
  // The three booking actions return the SAME enriched detail the real server returns (the
  // catamaran, settled), so a test asserting on the post-action card is asserting against the
  // shape the client actually parses rather than a bespoke stub.
  http.post("*/api/expenses/:id/booking/settle/", () =>
    HttpResponse.json({
      ...greek.catamaranBookingDetail,
      expense: { ...greek.catamaranBookingDetail.expense, total: "240.00" },
      booking: {
        ...greek.catamaranBookingDetail.booking!,
        status: "paid" as const,
        paid: "240.00",
        remaining: "0.00",
      },
    }),
  ),
  http.post("*/api/expenses/:id/booking/cancel/", async ({ request }) => {
    const body = (await request.json()) as { outcome: "refunded" | "burned" };
    return HttpResponse.json({
      ...greek.catamaranBookingDetail,
      expense: {
        ...greek.catamaranBookingDetail.expense,
        // «Вернули» soft-deletes the expense; «сгорела» leaves it active with the loss split.
        status: body.outcome === "refunded" ? ("disabled" as const) : ("active" as const),
      },
      booking: {
        ...greek.catamaranBookingDetail.booking!,
        status: "cancelled" as const,
        cancel_outcome: body.outcome,
      },
    });
  }),
  http.post("*/api/expenses/:id/booking/deposit-return/", () =>
    HttpResponse.json({
      ...greek.villaStayDetail,
      booking: {
        ...greek.villaStayDetail.booking!,
        deposit: { amount: "200.00", holder: greek.PERSON_IDS.tolya, returned_at: "2026-08-26T10:00:00Z" },
      },
    }),
  ),
  http.post("*/api/expenses/:id/messages/pin/", async ({ request }) => {
    const body = (await request.json()) as { message: number; pin_at: string | null };
    const target = greek.villaMessages.find((m) => m.id === body.message) ?? greek.villaMessages[0];
    return HttpResponse.json({ ...target, pin_at: body.pin_at, pinned_by: body.pin_at ? 42 : null });
  }),
  http.get("*/api/expenses/:id/messages/", () => HttpResponse.json(greek.villaMessages)),
  http.post("*/api/expenses/:id/messages/", async ({ request }) => {
    const body = (await request.json()) as { text: string };
    return HttpResponse.json(
      {
        id: 699,
        expense: greek.EXPENSE_IDS.villa,
        author: greek.user.id,
        author_person: greek.PERSON_IDS.zhenya,
        author_name: "Женя",
        text: body.text,
        created_at: "2026-08-22T10:00:00Z",
        pin_at: null,
        pinned_by: null,
        status: "active",
      },
      { status: 201 },
    );
  }),
  http.post("*/api/expenses/:id/restore/", () => {
    const restored = { ...greek.expenseRows.find((e) => e.status === "disabled")!, status: "active" };
    return HttpResponse.json(restored, { status: 200 });
  }),
  http.post("*/api/expenses/:id/receipts/", () => HttpResponse.json(greek.receipt, { status: 201 })),
  http.get("*/api/expenses/:id/", () => HttpResponse.json(greek.tavernaDetail)),
  http.put("*/api/expenses/:id/", async ({ request }) =>
    HttpResponse.json(await compositeWriteResponse(request)),
  ),
  http.delete("*/api/expenses/:id/", () => new HttpResponse(null, { status: 204 })),
  http.post("*/api/expenses/", async ({ request }) =>
    HttpResponse.json(await compositeWriteResponse(request), { status: 201 }),
  ),
  http.get("*/api/expenses/", () => HttpResponse.json(greek.historyPage)),

  // --- Settlements --------------------------------------------------------- //
  http.post("*/api/settlements/:id/restore/", () =>
    HttpResponse.json(greek.settlements[0], { status: 200 }),
  ),
  http.post("*/api/settlements/", () => HttpResponse.json(greek.settlements[0], { status: 201 })),
  // UX-06: the audited soft-delete of a wrongly recorded transfer (204, no body).
  http.delete("*/api/settlements/:id/", () => new HttpResponse(null, { status: 204 })),
  http.get("*/api/settlements/", () => HttpResponse.json(greek.settlementsPage)),

  // --- Ф5 shopping --------------------------------------------------------- //
  // The sub-routes are registered BEFORE `lists/:id/` so MSW's registration-order resolution
  // picks them (the same ordering rule the expense routes above follow).
  http.post("*/api/shopping/lists/:id/presence/", () =>
    HttpResponse.json({ present: greek.shoppingListCards[0].present }),
  ),
  http.post("*/api/shopping/lists/:id/items/", async ({ request }) => {
    const body = (await request.json()) as {
      items: { title: string; qty_text?: string; is_alcohol?: boolean }[];
    };
    return HttpResponse.json(
      body.items.map((row, index) => ({
        id: 7900 + index,
        list: greek.SHOPPING_LIST_IDS.supermarket,
        title: row.title,
        qty_text: row.qty_text ?? "",
        is_alcohol: row.is_alcohol ?? false,
        added_by_person: null,
        edited_by_person: null,
        is_checked: false,
        checked_by_person: null,
        checked_at: null,
        state_at: "2026-08-22T10:00:00.000Z",
      })),
      { status: 201 },
    );
  }),
  // The checkout READS ITS BODY. A handler that answers the same canned payload whatever it is
  // sent cannot fail when the client posts the wrong thing, so «what went on the receipt» and
  // «who paid» were untestable through it by construction — the shape of hole that let the Ф2/Ф3
  // dish list ship dead with both branches green. Everything below is derived from the request:
  // the archived list holds exactly the rows that were bought, the leftovers become the carry-over
  // list (and `null` when there are none), and the bill carries the typed total and the shopper's
  // day. Tests that want a specific answer still override it with `server.use`.
  http.post("*/api/shopping/lists/:id/checkout/", async ({ params, request }) => {
    const body = (await request.json()) as {
      total: string;
      payer: number;
      item_ids: number[];
      alcohol_total?: string | null;
      alcohol_persons?: number[];
      date?: string;
    };
    const source =
      Number(params.id) === greek.SHOPPING_LIST_IDS.wine ? greek.wineDetail : greek.supermarketDetail;
    const bought = source.items.filter((row) => body.item_ids.includes(row.id));
    const leftover = source.items.filter((row) => !body.item_ids.includes(row.id));
    const archivedAt = "2026-08-22T10:00:00.000Z";
    return HttpResponse.json(
      {
        expense: {
          ...greek.tavernaDetail,
          expense: {
            ...greek.tavernaDetail.expense,
            total: body.total,
            date: body.date ?? greek.tavernaDetail.expense.date,
          },
        },
        list: {
          ...source,
          state: "archived",
          archived_at: archivedAt,
          expense: greek.EXPENSE_IDS.taverna,
          // The bill it just minted is alive — the card draws its arrow off this, not off `expense`.
          expense_status: "active",
          items: bought,
          total_count: bought.length,
          open_count: 0,
          present: [],
        },
        new_list:
          leftover.length === 0
            ? null
            : {
                ...source,
                id: 799,
                name: `${source.name} · 22.08`,
                state: "active",
                archived_at: null,
                expense: null,
                expense_status: null,
                items: leftover.map((row) => ({ ...row, list: 799 })),
                total_count: leftover.length,
                open_count: leftover.filter((row) => !row.is_checked).length,
                present: [],
              },
      },
      { status: 201 },
    );
  }),
  http.get("*/api/shopping/lists/:id/", ({ params }) =>
    HttpResponse.json(
      Number(params.id) === greek.SHOPPING_LIST_IDS.wine
        ? greek.wineDetail
        : greek.supermarketDetail,
    ),
  ),
  http.patch("*/api/shopping/lists/:id/", () => HttpResponse.json(greek.supermarketDetail)),
  http.delete("*/api/shopping/lists/:id/", () => new HttpResponse(null, { status: 204 })),
  http.get("*/api/shopping/lists/", () => HttpResponse.json(greek.shoppingListCards)),
  http.post("*/api/shopping/lists/", async ({ request }) => {
    const body = (await request.json()) as { name: string; is_alcohol?: boolean };
    return HttpResponse.json(
      {
        id: 799,
        trip: greek.TRIP_ID,
        name: body.name,
        is_alcohol: body.is_alcohol ?? false,
        state: "active",
        archived_at: null,
        expense: null,
        total_count: 0,
        open_count: 0,
        updated_at: "2026-08-22T10:00:00.000Z",
        present: [],
      },
      { status: 201 },
    );
  }),
  http.patch("*/api/shopping/items/:id/", async ({ params, request }) => {
    const patch = (await request.json()) as { is_checked?: boolean; state_at?: string };
    const existing = greek.supermarketItems.find((row) => row.id === Number(params.id))!;
    const checked = patch.is_checked ?? existing.is_checked;
    return HttpResponse.json({
      ...existing,
      is_checked: checked,
      checked_by_person: checked ? greek.PERSON_IDS.zhenya : null,
      checked_at: checked ? (patch.state_at ?? existing.state_at) : null,
      state_at: patch.state_at ?? existing.state_at,
    });
  }),
  http.delete("*/api/shopping/items/:id/", () => new HttpResponse(null, { status: 204 })),

  // --- Receipts (auth-gated serve) ----------------------------------------- //
  http.get("*/api/receipts/:id/", () =>
    HttpResponse.json(greek.receipt), // metadata stand-in; the real endpoint streams bytes
  ),
];

/** The shared MSW server for the Vitest suite (lifecycle wired in src/test/setup.ts). */
export const server = setupServer(...handlers);
