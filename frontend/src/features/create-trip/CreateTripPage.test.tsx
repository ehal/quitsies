// CreateTripPage.test.tsx — proves the load-bearing create-trip contracts (RTL + MSW + user-event):
//
//   1. Happy path: fill name + currency + two participant names, set one participant's payer via the
//      «оплата через» select, submit → the MSW handler receives POST /api/trips/setup/ with EXACTLY
//      {name, currency, participants:[{display_name, settled_by_index?}]} and NO `user` key; then the
//      success Toast «Поездка создана» shows and the app navigates to /trips/:newId (sentinel).
//   2. Draft-kept-on-5xx: a 500 from /trips/setup/ keeps the typed draft (name + participant names
//      stay in the inputs) and shows the retryable «Не удалось создать поездку» banner — NO navigation.
//
// The default draft seeds two blank participant rows, so the test only types names into them and
// points the 2nd at the 1st via the select (settled_by_index = 0). A fresh QueryClient per render
// isolates the mutation/['trips'] cache; the MemoryRouter carries a /trips/:tripId sentinel to
// observe the success navigation without a real jsdom navigation.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { CreateTripPage } from "./CreateTripPage";

function renderCreate() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/trips/new"]}>
        <Routes>
          <Route path="/trips/new" element={<CreateTripPage />} />
          <Route path="/trips/:tripId" element={<div>TRIP HOME</div>} />
          <Route path="/trips" element={<div>TRIPS LIST</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Fill the trip name + two participant names; optionally point participant 2 at participant 1. */
async function fillForm(
  user: ReturnType<typeof userEvent.setup>,
  { linkSecondToFirst = false }: { linkSecondToFirst?: boolean } = {},
) {
  await user.type(screen.getByLabelText("Название"), "Greek Islands");

  const nameInputs = screen.getAllByLabelText("Имя участника");
  expect(nameInputs.length).toBeGreaterThanOrEqual(2);
  await user.type(nameInputs[0], "Женя");
  await user.type(nameInputs[1], "Галя");

  if (linkSecondToFirst) {
    // The 2nd row's payer select now offers "→ Женя" (the only OTHER self-payer) at index 0.
    const selects = screen.getAllByLabelText("Оплата через — за кого считается этот человек");
    await user.selectOptions(selects[1], "0");
  }
}

describe("CreateTripPage — submit", () => {
  it("POSTs the real setup payload (participants[].display_name + settled_by_index, NO user) and navigates + toasts", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/trips/setup/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            trip: { id: 777, name: "Greek Islands", currency: "EUR", status: "active" },
            persons: [
              { id: 1, display_name: "Женя", user: null, settled_by: null },
              { id: 2, display_name: "Галя", user: null, settled_by: 1 },
            ],
            // THE FOUR CATEGORIES `setup_trip` REALLY SEEDS, each with its Ф6 `kind` — «Еда» and
            // «Магазин» plain, «Экскурсия» booking, «Жильё» stay (_DEFAULT_CATEGORIES). This test
            // only reads the request body, so a thinner mock costs nothing HERE; it costs later,
            // when someone copies it. One row with no `kind` (zod defaults it to "plain") is the
            // shape that made the shared handler teach «создали поездку → сразу завели бронь» the
            // opposite of production, and CreateTripPage seeds this very array into
            // `queryKeys.tripCategories(tripId)` for the add-expense form to read.
            categories: [
              { id: greek.CATEGORY_IDS.food, name: "Food", supports_alcohol: true, kind: "plain" },
              {
                id: greek.CATEGORY_IDS.store,
                name: "Store",
                supports_alcohol: false,
                kind: "plain",
              },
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
        );
      }),
    );

    renderCreate();
    await fillForm(user, { linkSecondToFirst: true });
    await user.click(screen.getByRole("button", { name: "Создать поездку" }));

    // The success toast «Поездка создана» fires first (before the deferred navigation)…
    expect(await screen.findByText("Поездка создана")).toBeInTheDocument();
    // …then the app navigates to the new trip (the /trips/:id sentinel renders).
    expect(await screen.findByText("TRIP HOME")).toBeInTheDocument();

    // The body is EXACTLY the setup shape.
    await waitFor(() => expect(captured).not.toBeNull());
    const body = captured as unknown as {
      name: string;
      currency: string;
      participants: { display_name: string; settled_by_index?: number; user?: unknown }[];
    };
    expect(body.name).toBe("Greek Islands");
    expect(body.currency).toBe("EUR");
    expect(body.participants).toEqual([
      { display_name: "Женя" }, // self-settling → settled_by_index OMITTED
      { display_name: "Галя", settled_by_index: 0 }, // rolls up to Женя (index 0)
    ]);
    // No managed/invite account field is ever sent (CR-03).
    const json = JSON.stringify(body);
    expect(json).not.toMatch(/"user"|"invite"|"settlesVia"/);
  });

  it("keeps the typed draft and shows a retryable banner on a 5xx (no navigation)", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/trips/setup/", () => new HttpResponse(null, { status: 500 })),
    );

    renderCreate();
    await fillForm(user);
    await user.click(screen.getByRole("button", { name: "Создать поездку" }));

    // The retryable error surfaces…
    expect(await screen.findByText("Не удалось создать поездку")).toBeInTheDocument();
    // …we did NOT navigate (the trip-home sentinel never rendered)…
    expect(screen.queryByText("TRIP HOME")).not.toBeInTheDocument();
    // …and the typed draft is KEPT (name + participant names still in their inputs).
    expect(screen.getByLabelText("Название")).toHaveValue("Greek Islands");
    const nameInputs = screen.getAllByLabelText("Имя участника");
    expect(nameInputs[0]).toHaveValue("Женя");
    expect(nameInputs[1]).toHaveValue("Галя");
  });
});

describe("CreateTripPage — validation + structure", () => {
  it("shows the name-required error and does NOT fire the request when name is blank", async () => {
    const user = userEvent.setup();
    let calls = 0;
    server.use(
      http.post("*/api/trips/setup/", () => {
        calls += 1;
        return HttpResponse.json({ trip: {}, persons: [], categories: [] }, { status: 201 });
      }),
    );

    renderCreate();
    // Type only participant names (leave the trip name blank) then submit.
    const nameInputs = screen.getAllByLabelText("Имя участника");
    await user.type(nameInputs[0], "Женя");
    await user.click(screen.getByRole("button", { name: "Создать поездку" }));

    expect(await screen.findByText("Введите название поездки")).toBeInTheDocument();
    expect(calls).toBe(0); // client-side shape gate stopped the submit
  });

  it("renders the live structural payer preview (no money) and groups a dependent under its payer", async () => {
    const user = userEvent.setup();
    renderCreate();
    await fillForm(user, { linkSecondToFirst: true });

    // The preview shows the payer node «Женя» as a Плательщик and «Галя» rolled up under it.
    const previewFoot = screen.getByText(/Балансы сводятся к/);
    expect(previewFoot).toBeInTheDocument();
    expect(screen.getAllByText("Плательщик · свой кошелёк").length).toBeGreaterThanOrEqual(1);
    // "оплата через Женя" appears in the dependent row of the preview.
    expect(screen.getByText(/оплата через Женя/)).toBeInTheDocument();

    // The preview carries NO money element (structural only).
    expect(document.querySelector(".money")).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 8 — the add-person button has a NAME, not two labels glued together    //
// --------------------------------------------------------------------------- //
describe("CreateTripPage — accessibility of the add-person control", () => {
  it("is announced as «Добавить человека», not «Добавить человекабез аккаунта»", () => {
    renderCreate();

    // The accessible name is exact — a screen reader used to read the visible «без аккаунта»
    // suffix straight onto the end of the label with no separator between them.
    const button = screen.getByRole("button", { name: "Добавить человека" });
    expect(button).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /человекабез/ })).toBeNull();

    // The suffix is still on screen — it was removed from the NAME, not from the interface.
    expect(screen.getByText("без аккаунта")).toBeInTheDocument();
  });

  it("still adds a participant row when pressed", async () => {
    const user = userEvent.setup();
    renderCreate();

    const before = screen.getAllByLabelText("Имя участника").length;
    await user.click(screen.getByRole("button", { name: "Добавить человека" }));
    expect(screen.getAllByLabelText("Имя участника")).toHaveLength(before + 1);
  });
});
