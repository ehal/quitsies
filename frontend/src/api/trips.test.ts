// trips.test.ts — the category WRITE surface, and the setup response the add-expense form reads.
//
// ONE THING IS PROVEN HERE, FROM BOTH ENDS: `Category.kind` (Ф6) has to survive the round trip.
// It decides which ENTRY SHAPE the expense form offers — a plain bill, a booking with a
// prepayment, or a stay that adds check-in/out, an address and a refundable deposit — and it is
// the ONLY thing that decides it (`supportsBooking`/`supportsStay` read the flag, never the name).
//
//   1. WRITE. `createCategory`/`updateCategory` must put `kind` ON THE WIRE. The server accepts it
//      on both POST and PATCH (`CategorySerializer.fields` carries it, `read_only_fields` does
//      not), and DRF silently ignores what is not in the body — so a wrapper that never sends the
//      key makes every user-created category `plain` FOREVER, and the whole Ф6 block unreachable
//      for a trip that files its villa under «Апартаменты Наксос».
//   2. READ. The MSW handler for `POST /api/trips/setup/` is not decoration: `CreateTripPage`
//      seeds its `categories` straight into `queryKeys.tripCategories(tripId)`, and the form reads
//      that cache as its fallback source. A mock that answers without `kind` (zod then defaults it
//      to "plain") lets a green test prove the OPPOSITE of production — «создали поездку → завели
//      бронь» would find no booking block, and nobody would learn anything from it.

import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import * as greek from "../test/fixtures/greek-trip";
import { server } from "../test/handlers";
import { supportsBooking, supportsStay } from "./dto";
import { createCategory, setupTrip, updateCategory } from "./trips";

describe("the category write surface carries Ф6 `kind`", () => {
  it("createCategory PUTS `kind` in the body — a stay category is creatable from the app", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/categories/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          { id: 900, name: "Апартаменты Наксос", supports_alcohol: false, kind: "stay", status: "active" },
          { status: 201 },
        );
      }),
    );

    const created = await createCategory({
      trip: greek.TRIP_ID,
      name: "Апартаменты Наксос",
      supports_alcohol: false,
      kind: "stay",
    });

    expect(body).toMatchObject({ trip: greek.TRIP_ID, name: "Апартаменты Наксос", kind: "stay" });
    expect(supportsStay(created)).toBe(true);
  });

  it("updateCategory PATCHes `kind` — a category created plain can still be promoted", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/categories/:id/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          id: greek.CATEGORY_IDS.ferry,
          name: "Паром",
          supports_alcohol: false,
          kind: "booking",
          status: "active",
        });
      }),
    );

    const updated = await updateCategory(greek.CATEGORY_IDS.ferry, { kind: "booking" });

    expect(body).toEqual({ kind: "booking" });
    expect(supportsBooking(updated)).toBe(true);
  });
});

describe("the setup response mirrors the server's four seeded categories", () => {
  it("carries `kind`, so «создали поездку → завели бронь» is exercised, not faked", async () => {
    const result = await setupTrip({
      name: "Наксос",
      currency: "EUR",
      participants: [{ display_name: "Женя" }],
    });

    // The server seeds FOUR (services._DEFAULT_CATEGORIES): «Еда»/«Магазин» plain, «Экскурсия»
    // booking, «Жильё» stay. A mock with three plain rows is a different product.
    expect(result.categories).toHaveLength(4);
    expect(result.categories.filter(supportsBooking)).toHaveLength(2); // booking + stay
    expect(result.categories.filter(supportsStay)).toHaveLength(1);
  });
});
