// TripSettingsPage.test.tsx — «Настройки поездки» (UX-05 + UX-10).
//
// The create-trip wizard promises «можно поменять позже в настройках»; this screen is that later.
// What is proven here is the set of things that were previously impossible from the UI at all:
// adding a seventh person mid-trip, fixing a mistyped name, re-pointing «кто за кого платит»,
// renaming the trip, and owning the category list.
//
// The two refusals matter as much as the successes, because both are cases where the server is
// protecting the ledger and a bare English 400 would read as a bug: removing a payer who still has
// dependents, and turning a category's alcohol gate off once bills are filed under it. Each must
// surface as its own plain-Russian explanation.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { TripSettingsPage } from "./TripSettingsPage";

function renderSettings() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/settings`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="settings" element={<TripSettingsPage />} />
                    {/* A sentinel for the one in-app link this screen carries. It renders only
                        when a CLIENT-SIDE transition happens: a bare <a href> is a document
                        navigation, which jsdom does not perform, so the sentinel staying absent
                        is exactly the full-reload regression. */}
                    <Route path="members" element={<div>MEMBERS SCREEN</div>} />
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

/** The section whose heading is `name`. Every query is scoped to one: a participant's name also
 *  appears in the payer <select> options, so an unscoped getByText("Женя") matches several nodes. */
function section(name: string): HTMLElement {
  return screen.getByRole("heading", { name }).closest("section") as HTMLElement;
}

/** A row in `section` whose title is `title` (scoped, so select options never collide with it). */
function row(sectionName: string, title: string): HTMLElement {
  const host = section(sectionName);
  const titleEl = within(host)
    .getAllByText(title)
    .find((el) => el.classList.contains("row-title") || el.closest(".row-title") !== null);
  if (!titleEl) throw new Error(`no row titled ${title} in section ${sectionName}`);
  return titleEl.closest(".row") as HTMLElement;
}

/** Wait until the roster has rendered (the persons query resolved). */
async function waitForRoster() {
  await waitFor(() => expect(row("Участники", "Женя")).toBeTruthy());
}

/** Wait until the categories query has resolved. */
async function waitForCategories() {
  await waitFor(() => expect(row("Категории", "Паром")).toBeTruthy());
}

describe("TripSettingsPage — participants (UX-05)", () => {
  it("shows each participant's payer overlay in words", async () => {
    renderSettings();
    await waitForRoster();

    // «Галя» settles via «Женя» in the Greek fixture — the overlay is the single most confusing
    // part of the model, so the roster spells it out rather than showing a raw field.
    const roster = section("Участники");
    // Phrased without a gendered pronoun: «за него платит» / «платит сам за себя» were rendered
    // under women's names too, and the app has no way to know a participant's gender.
    expect(within(roster).getAllByText("оплата через: Женя").length).toBeGreaterThan(0);
    expect(within(roster).getAllByText("платит за себя").length).toBeGreaterThan(0);
  });

  it("adds a participant mid-trip", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/persons/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            id: 901,
            trip: greek.TRIP_ID,
            display_name: "Костя",
            user: null,
            settled_by: null,
            status: "active",
          },
          { status: 201 },
        );
      }),
    );
    renderSettings();
    await waitForRoster();

    await user.type(screen.getByLabelText("Имя", { selector: "#s-new-person" }), "Костя");
    await user.click(screen.getByRole("button", { name: "Добавить участника" }));

    expect(await screen.findByText("Участник добавлен")).toBeInTheDocument();
    await waitFor(() => expect(captured).not.toBeNull());
    // `trip` travels in the BODY — the server resolves it through the caller's memberships.
    expect(captured).toMatchObject({
      trip: greek.TRIP_ID,
      display_name: "Костя",
      settled_by: null,
    });
  });

  it("renames a participant", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/persons/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...greek.persons[0], display_name: "Евгений" });
      }),
    );
    renderSettings();
    await waitForRoster();

    const zhenyaRow = row("Участники", "Женя");
    await user.click(within(zhenyaRow).getByRole("button", { name: "Изменить" }));

    const input = screen.getByLabelText("Имя", { selector: `#s-person-${greek.PERSON_IDS.zhenya}` });
    await user.clear(input);
    await user.type(input, "Евгений");
    await user.click(screen.getByRole("button", { name: "Сохранить имя" }));

    expect(await screen.findByText("Изменения сохранены")).toBeInTheDocument();
    expect(captured).toMatchObject({ display_name: "Евгений" });
  });

  it("explains PAYER_IN_LEDGER in Russian — the «Оплата через» refusal, verbatim from the server", async () => {
    // THE LIVE DEFECT. `apps/trips/services.py::assert_payer_not_in_ledger` is a code Ф-trips added
    // late (PAYER_IN_LEDGER), and no map on the client knew it — so `handleError`'s second link,
    // `?? ui.detail`, printed the ENGLISH sentence below to a Russian-speaking user, on the one
    // screen where the select had already snapped back and nothing said what to do next.
    const SERVER_ENGLISH =
      "This participant already appears in recorded expenses or transfers while settling for " +
      "themselves, so they can no longer be moved onto someone else's wallet.";
    const user = userEvent.setup();
    server.use(
      http.patch("*/api/persons/:id/", () =>
        HttpResponse.json({ code: "PAYER_IN_LEDGER", detail: SERVER_ENGLISH }, { status: 400 }),
      ),
    );
    renderSettings();
    await waitForRoster();

    // Женя settles for themselves; re-pointing them at Толя is precisely the NULL -> payer move
    // the guard refuses once the ledger names them.
    const zhenyaRow = row("Участники", "Женя");
    await user.click(within(zhenyaRow).getByRole("button", { name: "Изменить" }));
    await user.selectOptions(
      screen.getByLabelText("Оплата через", {
        selector: `#s-person-payer-${greek.PERSON_IDS.zhenya}`,
      }),
      String(greek.PERSON_IDS.tolya),
    );

    expect(
      await screen.findByText(/перевести его на чужой кошелёк больше нельзя/i),
    ).toBeInTheDocument();
    // The move is refused for the rest of the trip, so the message has to leave a way forward.
    expect(screen.getByText(/переводом на экране балансов/i)).toBeInTheDocument();
    // And the wire text never reaches the screen — not even a fragment of it.
    expect(screen.queryByText(/already appears in recorded expenses/i)).not.toBeInTheDocument();
  });

  it("asks before removing anyone — the tap that used to empty the roster now opens a question", async () => {
    // «Убрать» fired the DELETE on the tap itself. One mis-tap on a phone stood between a full
    // roster and an empty one, and an empty roster is not cosmetic: the expense form then has
    // nobody left to charge. The server refuses to remove anyone the ledger already names
    // (PERSON_IN_LEDGER), so the taps that DO go through are exactly the ones nothing else catches.
    const user = userEvent.setup();
    let deleted: string | null = null;
    server.use(
      http.delete("*/api/persons/:id/", ({ params }) => {
        deleted = String(params.id);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderSettings();
    await waitForRoster();

    await user.click(within(row("Участники", "Женя")).getByRole("button", { name: "Убрать" }));

    // The question NAMES the person — a confirm the reader cannot check against what they tapped
    // is not a confirm. The name sits in the BODY, in the nominative: the heading would need the
    // accusative («Убрать Женю»), and nothing in this app declines a name a human typed.
    const sheet = await screen.findByRole("dialog");
    expect(
      within(sheet).getByRole("heading", { name: "Убрать участника из поездки?" }),
    ).toBeInTheDocument();
    expect(within(sheet).getByText("Женя")).toBeInTheDocument();
    expect(deleted).toBeNull();

    await user.click(within(sheet).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(deleted).toBeNull();
    expect(row("Участники", "Женя")).toBeTruthy();

    // Confirming is the only path to the DELETE — and the confirm carries a DIFFERENT word from
    // the row that opened it, so this click cannot be the row’s own button found twice.
    await user.click(within(row("Участники", "Женя")).getByRole("button", { name: "Убрать" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Убрать из поездки",
      }),
    );

    expect(await screen.findByText("Участник убран")).toBeInTheDocument();
    expect(deleted).toBe(String(greek.PERSON_IDS.zhenya));
  });

  it("falls back to RUSSIAN, never to the server's sentence, for a code no map knows yet", async () => {
    // The chain's last link. A code neither map has an entry for used to degrade to `ui.detail`;
    // it now degrades to a true-but-vague Russian sentence, so the leak cannot come back through
    // the next domain code the backend adds.
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/persons/:id/", () =>
        HttpResponse.json(
          { code: "SOME_FUTURE_GUARD", detail: "a brand new English refusal" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();

    const zhenyaRow = row("Участники", "Женя");
    await user.click(within(zhenyaRow).getByRole("button", { name: "Убрать" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Убрать из поездки" }),
    );

    expect(
      await screen.findByText("Действие не выполнено — обновите страницу и попробуйте ещё раз."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/brand new English refusal/i)).not.toBeInTheDocument();
  });

  it("explains PAYER_HAS_DEPENDENTS instead of surfacing a raw 400", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/persons/:id/", () =>
        HttpResponse.json(
          { code: "PAYER_HAS_DEPENDENTS", detail: "Cannot disable a payer that still has dependents" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();

    const zhenyaRow = row("Участники", "Женя");
    await user.click(within(zhenyaRow).getByRole("button", { name: "Убрать" }));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Убрать из поездки" }),
    );

    // The server is protecting the ledger: money would keep rolling onto a person the roster can
    // no longer name. Say what to do about it, in Russian.
    expect(
      await screen.findByText(/сначала переведите их на себя или на другого плательщика/i),
    ).toBeInTheDocument();
  });
});

describe("TripSettingsPage — categories (UX-10)", () => {
  it("lists the trip's ACTIVE categories with their alcohol setting", async () => {
    renderSettings();
    await waitForRoster();

    await waitForCategories();
    expect(within(row("Категории", "Еда")).getByText("со счёта можно пить")).toBeInTheDocument();
    expect(within(row("Категории", "Паром")).getByText("без алкоголя")).toBeInTheDocument();
  });

  it("shows a REMOVED category separately, as a record rather than something to edit", async () => {
    renderSettings();
    await waitForRoster();

    await waitForCategories();
    const taxiRow = row("Категории", "Такси");
    expect(within(taxiRow).getByText("убрана")).toBeInTheDocument();
    // No edit/remove controls on a tombstone — there is nothing left to change about it.
    expect(within(taxiRow).queryByRole("button")).toBeNull();
  });

  it("adds a category, carrying the alcohol flag the user chose", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/categories/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          { id: 900, name: "Жильё", supports_alcohol: false, status: "active" },
          { status: 201 },
        );
      }),
    );
    renderSettings();
    await waitForRoster();

    await user.type(screen.getByLabelText("Название", { selector: "#s-new-cat" }), "Жильё");
    await user.click(screen.getByRole("button", { name: "Добавить категорию" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured).toMatchObject({
      trip: greek.TRIP_ID,
      name: "Жильё",
      supports_alcohol: false,
    });
  });

  // ── Ф6 «тип расходов» (Category.kind) ─────────────────────────────────────
  //
  // `kind` is the SECOND semantic choice a category carries, on a different axis from the alcohol
  // gate: it decides whether the expense form offers a price, a deadline, dates, an address and a
  // refundable deposit at all (`supportsBooking`/`supportsStay` read this flag and nothing else).
  // The server has always accepted it on create AND on patch; the app never sent it, so every
  // category a real trip invented — «Апартаменты Наксос», «Вилла Ханья» — was born `plain` and the
  // whole booking block was unreachable for it, with no way back from inside the app.

  it("adds a category with the ENTRY SHAPE the user chose, not just a name", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/categories/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          { id: 901, name: "Апартаменты Наксос", supports_alcohol: false, kind: "stay", status: "active" },
          { status: 201 },
        );
      }),
    );
    renderSettings();
    await waitForRoster();

    await user.type(
      screen.getByLabelText("Название", { selector: "#s-new-cat" }),
      "Апартаменты Наксос",
    );
    await user.selectOptions(screen.getByLabelText("Тип расходов", { selector: "#s-new-cat-kind" }), "stay");
    await user.click(screen.getByRole("button", { name: "Добавить категорию" }));

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured).toMatchObject({
      trip: greek.TRIP_ID,
      name: "Апартаменты Наксос",
      supports_alcohol: false,
      kind: "stay",
    });
  });

  it("promotes an existing category to a booking — the only way back once one was created plain", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/categories/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          id: greek.CATEGORY_IDS.ferry,
          name: "Паром",
          supports_alcohol: false,
          kind: "booking",
          status: "active",
        });
      }),
    );
    renderSettings();
    await waitForRoster();
    await waitForCategories();

    await user.click(within(row("Категории", "Паром")).getByRole("button", { name: "Изменить" }));
    await user.selectOptions(
      screen.getByLabelText("Тип расходов", { selector: `#s-cat-kind-${greek.CATEGORY_IDS.ferry}` }),
      "booking",
    );

    await waitFor(() => expect(captured).not.toBeNull());
    expect(captured).toMatchObject({ kind: "booking" });
  });

  it("names each category's entry shape in the list, so the current one is visible at all", async () => {
    renderSettings();
    await waitForRoster();
    await waitForCategories();

    // «Жильё» is seeded `stay`, «Экскурсии» `booking`, «Паром» plain — and until now the screen
    // showed the same sub-line for all three.
    expect(within(row("Категории", "Жильё")).getByText(/бронь, даты и залог/)).toBeInTheDocument();
    expect(within(row("Категории", "Экскурсии")).getByText(/бронь с предоплатой/)).toBeInTheDocument();
  });

  it("explains CATEGORY_KIND_LOCKED in Russian — the demotion the server refuses", async () => {
    const user = userEvent.setup();
    server.use(
      http.patch("*/api/categories/:id/", () =>
        HttpResponse.json(
          { code: "CATEGORY_KIND_LOCKED", detail: "Bookings are already filed under this category" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();
    await waitForCategories();

    await user.click(within(row("Категории", "Жильё")).getByRole("button", { name: "Изменить" }));
    await user.selectOptions(
      screen.getByLabelText("Тип расходов", { selector: `#s-cat-kind-${greek.CATEGORY_IDS.housing}` }),
      "plain",
    );

    expect(
      await screen.findByText(/уже есть брони.*цена, даты и залог/i),
    ).toBeInTheDocument();
  });

  it("refuses a duplicate name with the server's reason, in Russian", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/categories/", () =>
        HttpResponse.json(
          { code: "CATEGORY_NAME_TAKEN", detail: "A category with this name already exists" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();

    await user.type(screen.getByLabelText("Название", { selector: "#s-new-cat" }), "Еда");
    await user.click(screen.getByRole("button", { name: "Добавить категорию" }));

    expect(
      await screen.findByText("Категория с таким названием в поездке уже есть."),
    ).toBeInTheDocument();
  });

  it("explains CATEGORY_ALCOHOL_LOCKED — the one edit that would rewrite history", async () => {
    const user = userEvent.setup();
    server.use(
      http.patch("*/api/categories/:id/", () =>
        HttpResponse.json(
          { code: "CATEGORY_ALCOHOL_LOCKED", detail: "Expenses are already filed" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();

    await waitForCategories();
    const foodRow = row("Категории", "Еда");
    await user.click(within(foodRow).getByRole("button", { name: "Изменить" }));
    await user.click(screen.getByLabelText("Со счёта можно пить", { selector: `#s-cat-alc-${greek.CATEGORY_IDS.food}` }));

    // `supports_alcohol` is read LIVE by the engine on every balance recompute, so turning it off
    // would re-split closed bills. The message has to say that, not just "400".
    expect(
      await screen.findByText(/доли в прошлых счетах пересчитались бы задним числом/i),
    ).toBeInTheDocument();
  });

  it("refuses to remove the last category with an actionable message", async () => {
    const user = userEvent.setup();
    server.use(
      http.delete("*/api/categories/:id/", () =>
        HttpResponse.json(
          { code: "CATEGORY_LAST_ACTIVE", detail: "A trip must keep at least one category" },
          { status: 400 },
        ),
      ),
    );
    renderSettings();
    await waitForRoster();

    await waitForCategories();
    const ferryRow = row("Категории", "Паром");
    await user.click(within(ferryRow).getByRole("button", { name: "Убрать" }));

    expect(await screen.findByText(/Сначала добавьте другую/i)).toBeInTheDocument();
  });
});

describe("TripSettingsPage — the trip itself", () => {
  it("renames the trip but never offers to change its currency", async () => {
    const user = userEvent.setup();
    let captured: Record<string, unknown> | null = null;
    server.use(
      http.patch("*/api/trips/:id/", async ({ request }) => {
        captured = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...greek.trip, name: "Наксос" });
      }),
    );
    renderSettings();
    await waitForRoster();

    await user.type(screen.getByLabelText("Название", { selector: "#s-trip-name" }), "Наксос");
    await user.click(screen.getByRole("button", { name: "Переименовать" }));

    expect(await screen.findByText("Название поездки обновлено")).toBeInTheDocument();
    expect(captured).toEqual({ name: "Наксос" });
    // The currency is the scale every stored amount was split on — it is stated, never editable.
    expect(screen.queryByLabelText("Валюта")).toBeNull();
  });
});

describe("TripSettingsPage — the link out to «Участники»", () => {
  it("navigates inside the SPA instead of reloading the document", async () => {
    // The roster card points at the invite screen from the middle of a sentence. Written as a
    // bare <a href> it was a full document navigation: React torn down, the app booted from zero
    // with an empty cache — and on a dead mobile connection, the browser's error page instead of
    // a running app, because there is deliberately no service worker.
    const user = userEvent.setup();
    renderSettings();
    await waitForRoster();

    await user.click(screen.getByRole("link", { name: "создайте приглашение" }));

    expect(await screen.findByText("MEMBERS SCREEN")).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 9 — the three "add/rename" buttons are live, and say why when refused  //
// --------------------------------------------------------------------------- //
describe("TripSettingsPage — buttons that look pressable because they are", () => {
  it("keeps «Переименовать», «Добавить участника» and «Добавить категорию» enabled on an empty form", async () => {
    renderSettings();
    await waitForRoster();

    for (const name of ["Переименовать", "Добавить участника", "Добавить категорию"]) {
      expect(screen.getByRole("button", { name })).toBeEnabled();
    }
  });

  it("answers an empty name on the field instead of by refusing to look pressable", async () => {
    let posted = 0;
    server.use(
      http.post("*/api/persons/", () => {
        posted += 1;
        return HttpResponse.json({}, { status: 201 });
      }),
    );

    const user = userEvent.setup();
    renderSettings();
    await waitForRoster();

    await user.click(screen.getByRole("button", { name: "Добавить участника" }));

    expect(await screen.findByText("Введите имя участника.")).toBeInTheDocument();
    // Nothing left the client — the guard moved, it did not disappear.
    expect(posted).toBe(0);

    // …and typing clears the message, so it never outlives the problem.
    await user.type(screen.getByLabelText("Имя", { selector: "#s-new-person" }), "Костя");
    expect(screen.queryByText("Введите имя участника.")).toBeNull();
  });

  it("still submits normally once the field has a name", async () => {
    const bodies: unknown[] = [];
    server.use(
      http.post("*/api/persons/", async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(
          {
            id: 999,
            trip: greek.TRIP_ID,
            display_name: "Костя",
            user: null,
            settled_by: null,
            status: "active",
          },
          { status: 201 },
        );
      }),
    );

    const user = userEvent.setup();
    renderSettings();
    await waitForRoster();

    await user.type(screen.getByLabelText("Имя", { selector: "#s-new-person" }), "Костя");
    await user.click(screen.getByRole("button", { name: "Добавить участника" }));

    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ display_name: "Костя" });
  });
});
