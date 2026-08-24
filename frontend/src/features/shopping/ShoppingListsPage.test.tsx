// ShoppingListsPage.test.tsx — «Покупки» (Ф5 Л1).
//
// What the browse screen has to get right: the progress on each card, the presence line, the
// archived list collapsing to a link at the expense it became — and the two states a screen like
// this most often gets wrong, an empty trip and a failed load.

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
import { ShoppingListsPage } from "./ShoppingListsPage";
import { freshness, presenceSentence } from "./listMeta";

function renderLists() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/shopping`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="shopping" element={<ShoppingListsPage />} />
                    <Route path="shopping/:listId" element={<div>список открыт</div>} />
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

describe("ShoppingListsPage", () => {
  it("shows every list with its progress", async () => {
    renderLists();
    expect(await screen.findByText("Супермаркет")).toBeInTheDocument();
    // «7 из 12» — bought out of total, derived from the card counts, never from a client tally.
    expect(screen.getByText("7 из 12")).toBeInTheDocument();
    expect(screen.getByText("0 из 4")).toBeInTheDocument();
  });

  it("says who is in a list right now", async () => {
    renderLists();
    expect(await screen.findByText(/Толя и Вика сейчас в списке/)).toBeInTheDocument();
  });

  it("tags the alcohol list", async () => {
    renderLists();
    await screen.findByText("Винный магазин");
    expect(screen.getByText("алкоголь")).toBeInTheDocument();
  });

  it("collapses an archived list to a line that links to the expense it became", async () => {
    renderLists();
    // «Рынок» is BOTH an archived list and a still-offered preset (a checked-out list should not
    // stop you making a new one), so the query names the archived LINE specifically.
    const row = (await screen.findByRole("link", { name: /Рынок/ })) as HTMLAnchorElement;
    expect(row.getAttribute("href")).toBe(
      `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.market}`,
    );
    expect(within(row).getByText(/архив/)).toBeInTheDocument();
    expect(within(row).getByText(/расход создан/)).toBeInTheDocument();
  });

  it("puts the total unbought count in the subtitle", async () => {
    renderLists();
    // 5 open on «Супермаркет» + 4 on «Винный магазин»; the archived list contributes nothing.
    expect(await screen.findByText(/9 пунктов ждут покупки/)).toBeInTheDocument();
  });

  it("agrees the verb with the count, not just the noun", async () => {
    server.use(
      http.get("*/api/shopping/lists/", () =>
        HttpResponse.json([{ ...greek.shoppingListCards[0], total_count: 3, open_count: 1 }]),
      ),
    );
    renderLists();
    // «1 пункт ждёт» — a template that only inflects the noun would say «1 пункт ждут».
    expect(await screen.findByText(/1 пункт ждёт покупки/)).toBeInTheDocument();
  });

  it("opens a list when a card is tapped", async () => {
    const user = userEvent.setup();
    renderLists();
    await user.click(await screen.findByText("Супермаркет"));
    expect(await screen.findByText("список открыт")).toBeInTheDocument();
  });

  it("creates a list from a preset chip and goes straight into it", async () => {
    const user = userEvent.setup();
    renderLists();
    await user.click(await screen.findByRole("button", { name: "Аптека" }));
    expect(await screen.findByText("список открыт")).toBeInTheDocument();
  });

  it("invites you to make the first list when the trip has none", async () => {
    server.use(http.get("*/api/shopping/lists/", () => HttpResponse.json([])));
    renderLists();
    expect(await screen.findByText("Списков пока нет")).toBeInTheDocument();
    // …and the presets are still offered, so the empty state is not a dead end.
    expect(screen.getByRole("button", { name: "Супермаркет" })).toBeInTheDocument();
  });

  it("does not offer a preset for a list that already exists", async () => {
    renderLists();
    await screen.findByText("Супермаркет");
    // Tapping it would make a SECOND «Супермаркет», and from then on nobody knows which one to
    // put the olives in. «Аптека» has no list yet, so it is still on offer.
    expect(screen.queryByRole("button", { name: "Супермаркет" })).toBeNull();
    expect(screen.getByRole("button", { name: "Аптека" })).toBeInTheDocument();
    // An ARCHIVED list does not block its preset — checking one out is exactly when you want
    // to start the next one.
    expect(screen.getByRole("button", { name: "Рынок" })).toBeInTheDocument();
  });

  it("a failed load says so instead of showing an empty screen", async () => {
    server.use(
      http.get("*/api/shopping/lists/", () => new HttpResponse(null, { status: 500 })),
    );
    renderLists();
    // An empty shopping screen reads as «всё куплено» — the failure has to occupy that space.
    expect(await screen.findByText("Не получилось загрузить")).toBeInTheDocument();
    expect(screen.queryByText("Списков пока нет")).toBeNull();
  });

  it("never prints the server's English at a shopper when a create is refused", async () => {
    // The engine's sentences are written for a log, in English, and some of them carry money in
    // raw minor units. `domainMessage` maps the CODE — the part that is a contract — and an
    // unmapped code degrades to this screen's own true Russian line, never to the raw `detail`.
    server.use(
      http.post("*/api/shopping/lists/", () =>
        HttpResponse.json(
          { code: "SHOPPING_SOME_FUTURE_RULE", detail: "trip 4001 already has 20 lists" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderLists();

    await user.type(await screen.findByLabelText("Своё имя списка"), "Пляж");
    await user.click(screen.getByRole("button", { name: /Новый список/ }));

    expect(await screen.findByText(/Не удалось создать список/)).toBeInTheDocument();
    expect(screen.queryByText(/already has 20 lists/)).toBeNull();
  });

  it("«Новый список» stays disabled until a name is typed", async () => {
    const user = userEvent.setup();
    renderLists();
    const cta = await screen.findByRole("button", { name: /Новый список/ });
    expect(cta).toBeDisabled();
    await user.type(screen.getByLabelText("Своё имя списка"), "Пляж");
    await waitFor(() => expect(cta).toBeEnabled());
  });
});

describe("presenceSentence", () => {
  const persons = greek.persons;

  it("names one person", () => {
    expect(presenceSentence([greek.PERSON_IDS.tolya], persons)).toBe("Толя сейчас в списке");
  });

  it("joins two with «и»", () => {
    expect(presenceSentence([greek.PERSON_IDS.tolya, greek.PERSON_IDS.vika], persons)).toBe(
      "Толя и Вика сейчас в списке",
    );
  });

  it("joins three with commas and a final «и»", () => {
    expect(
      presenceSentence(
        [greek.PERSON_IDS.tolya, greek.PERSON_IDS.vika, greek.PERSON_IDS.yulya],
        persons,
      ),
    ).toBe("Толя, Вика и Юля сейчас в списке");
  });

  it("says nothing when nobody is there", () => {
    expect(presenceSentence([], persons)).toBeNull();
  });

  it("drops an id the roster cannot name rather than printing «#12»", () => {
    expect(presenceSentence([999], persons)).toBeNull();
  });
});

describe("freshness", () => {
  const now = new Date("2026-08-22T12:00:00.000Z");

  it("reads «только что» inside the first minute", () => {
    expect(freshness("2026-08-22T11:59:30.000Z", now)).toBe("обновлено только что");
  });

  it("counts minutes for the first hour", () => {
    expect(freshness("2026-08-22T11:35:00.000Z", now)).toBe("обновлено 25 мин назад");
  });

  it("falls back to the day label beyond an hour", () => {
    expect(freshness("2026-08-20T09:00:00.000Z", now)).toMatch(/^обновлено /);
    expect(freshness("2026-08-20T09:00:00.000Z", now)).not.toMatch(/мин назад/);
  });

  it("does not print a negative age when a clock is skewed", () => {
    expect(freshness("2026-08-22T12:05:00.000Z", now)).toBe("обновлено только что");
  });
});

describe("freshness — the wire carries an INSTANT, the label is a CALENDAR DAY", () => {
  // `updated_at` / `archived_at` are UTC instants (the server runs on UTC), and the day labels
  // compare CALENDAR days. Reading the day straight off the front of the ISO string prints the UTC
  // day, which in Athens — the trip this app exists for — is the previous day all night.
  const originalTz = process.env.TZ;

  afterEach(() => {
    process.env.TZ = originalTz;
    vi.useRealTimers();
  });

  it("calls a list touched at 02:00 in Athens «Сегодня», not «Вчера»", () => {
    process.env.TZ = "Europe/Athens";
    // 21 Aug 23:00 UTC is already 22 Aug, 02:00 in Athens.
    const now = new Date("2026-08-22T06:00:00.000Z"); // 09:00 the same local morning
    expect(freshness("2026-08-21T23:00:00.000Z", now)).toBe("обновлено Сегодня");
  });

  it("does not push an evening in New York into tomorrow", () => {
    process.env.TZ = "America/New_York";
    // West of Greenwich the error flips sign: 23 Aug 00:30 UTC is 22 Aug, 20:30 in New York, so
    // the UTC day printed off the string is TOMORROW.
    const now = new Date("2026-08-23T03:00:00.000Z"); // 23:00 the same local evening
    expect(freshness("2026-08-23T00:30:00.000Z", now)).toBe("обновлено Сегодня");
  });
});

describe("the archived line's «куплено …» day", () => {
  const originalTz = process.env.TZ;

  afterEach(() => {
    process.env.TZ = originalTz;
    vi.useRealTimers();
  });

  it("dates a checkout by the shopper's calendar day, not by UTC", async () => {
    process.env.TZ = "Europe/Athens";
    // The till was closed at 02:00 on 22 August in Athens; the server recorded 21 Aug 23:00 UTC.
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2026-08-22T06:00:00.000Z") });
    server.use(
      http.get("*/api/shopping/lists/", () =>
        HttpResponse.json([
          { ...greek.shoppingListCards[2], archived_at: "2026-08-21T23:00:00.000Z" },
        ]),
      ),
    );
    renderLists();

    const row = await screen.findByRole("link", { name: /Рынок/ });
    expect(within(row).getByText(/куплено Сегодня/)).toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// The bill an archived list became can be DELETED afterwards (voided receipt, personal charge) —
// which is why the server ships `expense_status` next to `expense`, and why the card reads it.
// The card must SAY the bill is gone, and must still LEAD there: `retrieve` serves a soft-deleted
// expense (200, `status: "disabled"`), the detail screen draws the tombstone, and its «Восстановить»
// is the only way back. Killing the link here cut the person off from that one door.
// --------------------------------------------------------------------------- //
describe("an archived list whose expense was deleted", () => {
  function withDeletedExpense() {
    server.use(
      http.get("*/api/shopping/lists/", () =>
        HttpResponse.json([
          { ...greek.shoppingListCards[2], expense_status: "disabled" },
        ]),
      ),
    );
  }

  it("still leads to the expense — the tombstone card is where it is restored", async () => {
    withDeletedExpense();
    renderLists();
    const row = (await screen.findByRole("link", { name: /Рынок/ })) as HTMLAnchorElement;
    expect(row.getAttribute("href")).toBe(
      `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.market}`,
    );
  });

  it("says where the link goes instead of «расход создан»", async () => {
    withDeletedExpense();
    renderLists();
    expect(await screen.findByText(/расход удалён · открыть и вернуть/)).toBeInTheDocument();
    expect(screen.queryByText(/расход создан/)).toBeNull();
  });

  it("is not a link when the list was closed by hand — there is no expense at all", async () => {
    server.use(
      http.get("*/api/shopping/lists/", () =>
        HttpResponse.json([
          {
            ...greek.shoppingListCards[2],
            expense: null,
            expense_status: null,
          },
        ]),
      ),
    );
    renderLists();
    expect(await screen.findByText(/куплено/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Рынок/ })).toBeNull();
  });

  it("still links while the expense is alive", async () => {
    server.use(
      http.get("*/api/shopping/lists/", () =>
        HttpResponse.json([{ ...greek.shoppingListCards[2], expense_status: "active" }]),
      ),
    );
    renderLists();
    const row = (await screen.findByRole("link", { name: /Рынок/ })) as HTMLAnchorElement;
    expect(row.getAttribute("href")).toBe(
      `/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.market}`,
    );
  });
});
