// ShoppingListPage.test.tsx — one list (Ф5 Л2/Л3/Л4).
//
// The mechanics worth testing here are the ones that only exist because of how this screen is
// used: the tick that shows before the network answers, the 1.5-second grace before a ticked row
// leaves its place, the quick-add that turns lines into rows and asks about the wine, and the
// checkout that refuses to run without a payer.
//
// Timers: the grace period is real wall-clock, so the two tests that care about it drive vitest's
// fake timers and advance them explicitly rather than waiting.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { forgetListCache } from "../../api/shopping";
import { ShoppingListPage, MOVE_DELAY_MS } from "./ShoppingListPage";
import { localDay } from "./CheckoutSheet";

const LIST_ID = greek.SHOPPING_LIST_IDS.supermarket;

function renderList(listId: number = LIST_ID) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/shopping/${listId}`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="shopping" element={<div>к спискам</div>} />
                    <Route path="shopping/:listId" element={<ShoppingListPage />} />
                    <Route path="expenses/:expenseId" element={<div>карточка расхода</div>} />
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

/** The row buttons, in DOM order — the partition under test is an ORDER, not a set. */
function rowNames(): string[] {
  return screen
    .getAllByRole("checkbox")
    .map((el) => el.textContent?.replace(/\s+/g, " ").trim() ?? "");
}

beforeEach(() => {
  window.localStorage.clear();
  // The conditional-GET cache is module state; a tag left by a previous test would make the next
  // one's first read a 304 against a payload that test never saw.
  forgetListCache(LIST_ID);
  forgetListCache(greek.SHOPPING_LIST_IDS.wine);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ShoppingListPage — the rows", () => {
  it("splits the list into open rows and the basket", async () => {
    renderList();
    await screen.findByText("Оливки");

    // 5 open, 7 in the basket (the Л2 mockup's own numbers).
    expect(screen.getByRole("heading", { name: /В корзине · 7/ })).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(12);

    const open = rowNames().slice(0, 5);
    expect(open[0]).toContain("Оливки");
    expect(open.join(" ")).not.toContain("Хлеб"); // already in the basket
  });

  it("shows the quantity next to the name, as text", async () => {
    renderList();
    expect(await screen.findByText("2 кг")).toBeInTheDocument();
    expect(screen.getAllByText("×2").length).toBeGreaterThanOrEqual(1);
  });

  it("flags the alcohol rows", async () => {
    renderList();
    await screen.findByText("Вино розовое");
    expect(screen.getAllByText("алко").length).toBe(2); // «Вино розовое» + «Пиво»
  });

  it("says who is in the list right now", async () => {
    renderList();
    expect(await screen.findByText(/Толя и Вика сейчас в списке/)).toBeInTheDocument();
  });

  it("a bad list id shows a banner instead of a blank page", async () => {
    renderList(Number.NaN);
    expect(await screen.findByText("Список не найден")).toBeInTheDocument();
  });

  it("a failed load says so", async () => {
    server.use(
      http.get("*/api/shopping/lists/:id/", () => new HttpResponse(null, { status: 500 })),
    );
    renderList();
    expect(await screen.findByText("Не получилось загрузить")).toBeInTheDocument();
  });
});

describe("ShoppingListPage — ticking", () => {
  it("flips the box immediately, before the server answers", async () => {
    // A request that never resolves: the tick still has to be visible.
    server.use(http.patch("*/api/shopping/items/:id/", () => new Promise(() => {})));
    const user = userEvent.setup();
    renderList();

    const olives = await screen.findByRole("checkbox", { name: /Оливки/ });
    expect(olives).toHaveAttribute("aria-checked", "false");
    await user.click(olives);
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
  });

  it("holds the ticked row in place for ~1.5s, then lets it move", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    server.use(http.patch("*/api/shopping/items/:id/", () => new Promise(() => {})));
    renderList();

    await screen.findByRole("checkbox", { name: /Оливки/ });
    await user.click(screen.getByRole("checkbox", { name: /Оливки/ }));

    // Immediately after the tap the row is still first — «не ловя ускакавшую строку».
    await waitFor(() => expect(rowNames()[0]).toContain("Оливки"));
    expect(screen.getByRole("heading", { name: /В корзине · 7/ })).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(MOVE_DELAY_MS + 50);
    await waitFor(() => expect(rowNames()[0]).not.toContain("Оливки"));
    expect(screen.getByRole("heading", { name: /В корзине · 8/ })).toBeInTheDocument();
  });

  it("a second tap inside the window puts the row back without it ever moving", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    server.use(http.patch("*/api/shopping/items/:id/", () => new Promise(() => {})));
    renderList();

    await screen.findByRole("checkbox", { name: /Оливки/ });
    await user.click(screen.getByRole("checkbox", { name: /Оливки/ }));
    await vi.advanceTimersByTimeAsync(300);
    await user.click(screen.getByRole("checkbox", { name: /Оливки/ }));

    await vi.advanceTimersByTimeAsync(MOVE_DELAY_MS + 50);
    expect(rowNames()[0]).toContain("Оливки");
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("heading", { name: /В корзине · 7/ })).toBeInTheDocument();
  });

  it("keeps the focus on the row after it moves to the basket", async () => {
    // The row crosses a container boundary when the grace expires, so React unmounts it in the
    // open list and mounts a NEW node in the basket. Without handing the focus over, every tick
    // drops the focus onto <body>: a keyboard or a screen reader loses its place in the list after
    // each of the twenty rows, which is the whole screen.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    server.use(http.patch("*/api/shopping/items/:id/", () => new Promise(() => {})));
    renderList();

    const olives = await screen.findByRole("checkbox", { name: /Оливки/ });
    olives.focus();
    await user.click(olives);
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: /Оливки/ }));

    await vi.advanceTimersByTimeAsync(MOVE_DELAY_MS + 50);
    await waitFor(() => expect(rowNames()[0]).not.toContain("Оливки"));
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: /Оливки/ }));
  });

  it("keeps the focus on the row after it moves back out of the basket", async () => {
    // Symmetric: unticking sends the row the other way across the same boundary.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    server.use(http.patch("*/api/shopping/items/:id/", () => new Promise(() => {})));
    renderList();

    const bread = await screen.findByRole("checkbox", { name: /Хлеб/ });
    bread.focus();
    await user.click(bread);

    await vi.advanceTimersByTimeAsync(MOVE_DELAY_MS + 50);
    await waitFor(() => expect(rowNames().slice(0, 6).join(" ")).toContain("Хлеб"));
    expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: /Хлеб/ }));
  });

  it("does not flicker back when the poll in flight still says the row was unticked", async () => {
    // The GET keeps returning the PRE-tick payload (the default handler does exactly that), so if
    // an acknowledged tap were simply dropped from the queue the row would flip back on the next
    // 2-second poll — a visible flicker after every single tick.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderList();

    await screen.findByRole("checkbox", { name: /Оливки/ });
    await user.click(screen.getByRole("checkbox", { name: /Оливки/ }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );

    // Two full poll cycles later, the tick is still there.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("a successful tick never raises the offline note", async () => {
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
        "aria-checked",
        "true",
      ),
    );
    expect(screen.queryByText(/Нет сети/)).toBeNull();
  });

  it("a tap that LOSES a race leaves the row where it was, not parked in the basket", async () => {
    // Someone else changed this row AFTER my tap: the server's clock is newer, so my tick loses
    // (which is correct) — and the row must stay in the section it was in rather than sliding to
    // the basket on a checkbox that is not ticked.
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          items: greek.supermarketItems.map((row) =>
            row.id === 7001 ? { ...row, state_at: "2030-01-01T00:00:00.000Z" } : row,
          ),
        }),
      ),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderList();

    await screen.findByRole("checkbox", { name: /Оливки/ });
    await user.click(screen.getByRole("checkbox", { name: /Оливки/ }));

    await vi.advanceTimersByTimeAsync(500);
    expect(rowNames()[0]).toContain("Оливки");
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByRole("heading", { name: /В корзине · 7/ })).toBeInTheDocument();
  });

  it("keeps a tick made with no network and says it is waiting", async () => {
    server.use(http.patch("*/api/shopping/items/:id/", () => HttpResponse.error()));
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    expect(await screen.findByText(/Нет сети/)).toBeInTheDocument();
    // The tick is still on screen — the tap was not lost, just not sent yet.
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // …and it is persisted, so closing the tab in a dead zone does not drop it.
    expect(window.localStorage.getItem(`quitsies.shopping.queue.${LIST_ID}`)).toContain("7001");
  });

  it("sends the queued tick when the network comes back", async () => {
    // The acceptance criterion, end to end: «офлайн-галочки доезжают после восстановления сети».
    let patches = 0;
    let online = false;
    server.use(
      http.patch("*/api/shopping/items/:id/", async ({ params, request }) => {
        if (!online) return HttpResponse.error();
        patches += 1;
        const body = (await request.json()) as { is_checked: boolean; state_at: string };
        const existing = greek.supermarketItems.find((row) => row.id === Number(params.id))!;
        return HttpResponse.json({
          ...existing,
          is_checked: body.is_checked,
          checked_by_person: greek.PERSON_IDS.zhenya,
          checked_at: body.state_at,
          state_at: body.state_at,
        });
      }),
    );

    const user = userEvent.setup();
    renderList();
    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    expect(await screen.findByText(/Нет сети/)).toBeInTheDocument();
    expect(patches).toBe(0);

    online = true;
    window.dispatchEvent(new Event("online"));

    await waitFor(() => expect(patches).toBe(1));
    await waitFor(() => expect(screen.queryByText(/Нет сети/)).toBeNull());
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  // ── the three ways a queued tick used to be stranded forever ──────────────
  //
  // `online` fires only on an offline→online TRANSITION. Every failure mode below leaves the
  // browser's own online flag true the whole time, so that event never comes — and it used to be
  // the only thing in the codebase that could re-send a tap. The banner meanwhile promises «уйдут,
  // когда связь вернётся», which made the promise false in exactly the cases it was written for.

  /** One PATCH handler that can be switched between "the gateway is down" and "healthy". */
  function tickHandler(state: { down: boolean; sent: { id: number; checked: boolean }[] }) {
    return http.patch("*/api/shopping/items/:id/", async ({ params, request }) => {
      if (state.down) return new HttpResponse(null, { status: 502 });
      const body = (await request.json()) as { is_checked: boolean; state_at: string };
      state.sent.push({ id: Number(params.id), checked: body.is_checked });
      const existing = greek.supermarketItems.find((row) => row.id === Number(params.id))!;
      return HttpResponse.json({
        ...existing,
        is_checked: body.is_checked,
        checked_by_person: greek.PERSON_IDS.zhenya,
        checked_at: body.state_at,
        state_at: body.state_at,
      });
    });
  }

  /** Seed the queue the way a tab that died in a dead zone would have left it. */
  function seedQueue(at = "2026-08-22T10:00:00.000Z") {
    window.localStorage.setItem(
      `quitsies.shopping.queue.${LIST_ID}`,
      JSON.stringify([{ itemId: 7001, isChecked: true, at }]),
    );
  }

  it("sends a tick restored from localStorage on mount, with no `online` event at all", async () => {
    // The tab was closed in the supermarket with the tap still queued; the phone is back on wifi
    // an hour later, so it was ALREADY online when the list opened and no transition happens. The
    // row renders ticked from the overlay either way — if nothing sends it, the screen is asserting
    // a fact the server has never heard of, and the other five phones show the row as open.
    seedQueue();
    const state = { down: false, sent: [] as { id: number; checked: boolean }[] };
    server.use(tickHandler(state));

    renderList();
    await screen.findByRole("checkbox", { name: /Оливки/ });

    await waitFor(() => expect(state.sent).toEqual([{ id: 7001, checked: true }]));

    // …ONCE. The flush hangs off every list read, and a delivered entry lingers in the queue for a
    // poll or two by design (the restamp that stops the row flickering back), so without the
    // attempt bookkeeping this would become one PATCH every two seconds for as long as the screen
    // is open. Three poll cycles is enough to see that happen.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(state.sent).toHaveLength(1);
  }, 20_000);

  it("never sends a tick the PREVIOUS account left on this device", async () => {
    // localStorage is per device. Signing out sweeps the queue and so does signing in — but a tab
    // that dies between the tap and the sign-out runs neither, and what is left on the disk is the
    // previous person's unsent tap. Delivering it now would write THIS person's name onto it: the
    // row's avatar is the record of who put the olives in the basket.
    window.localStorage.setItem(
      `quitsies.shopping.queue.${LIST_ID}`,
      JSON.stringify([
        { itemId: 7001, isChecked: true, at: "2026-08-22T10:00:00.000Z", owner: 999 },
      ]),
    );
    const state = { down: false, sent: [] as { id: number; checked: boolean }[] };
    server.use(tickHandler(state));

    renderList();
    const row = await screen.findByRole("checkbox", { name: /Оливки/ });

    // Three poll cycles — every one of them flushes, and none of them may carry this entry.
    await new Promise((resolve) => setTimeout(resolve, 6_000));
    expect(state.sent).toEqual([]);
    // Nor is it drawn: the row shows what the server says, which is that nobody has ticked it.
    expect(row).toHaveAttribute("aria-checked", "false");
  }, 20_000);

  it("says «Нет сети» again when the restored tick still cannot be sent", async () => {
    // The other half of the same mount: if the network is still dead, the person must not be shown
    // a ticked row with no warning on it. Before, the mount reset the flag and sent nothing, so a
    // stranded tap became silent the moment the screen was reopened.
    seedQueue();
    const state = { down: true, sent: [] as { id: number; checked: boolean }[] };
    server.use(tickHandler(state));

    renderList();
    await screen.findByRole("checkbox", { name: /Оливки/ });
    expect(await screen.findByText(/Нет сети/)).toBeInTheDocument();
  });

  it("retries a tick lost to a 502 on the next successful poll, with no `online` event", async () => {
    // The basement of a Greek supermarket: the radio is associated, the data is not moving, and
    // `navigator.onLine` stays true — or nginx answers 502 through a deploy. Either way the retry
    // has to hang off proof that the network works, and a list read that came back IS that proof.
    const state = { down: true, sent: [] as { id: number; checked: boolean }[] };
    server.use(tickHandler(state));
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    expect(await screen.findByText(/Нет сети/)).toBeInTheDocument();
    expect(state.sent).toEqual([]);

    state.down = false; // the gateway comes back; the browser never left the online state

    await waitFor(() => expect(state.sent).toEqual([{ id: 7001, checked: true }]), {
      timeout: 8_000,
    });
    await waitFor(() => expect(screen.queryByText(/Нет сети/)).toBeNull());
    expect(screen.getByRole("checkbox", { name: /Оливки/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  }, 15_000);

  it("does not re-send a tick the group has already overruled", async () => {
    // The retry must not become a resurrection machine. Someone else changed this row AFTER the
    // stranded tap, so the server's clock wins and the entry is retired — re-sending it on every
    // poll would undo their change instead.
    seedQueue("2026-08-21T09:00:01.000Z"); // one second after the fixture's state_at
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          items: greek.supermarketItems.map((row) =>
            row.id === 7001 ? { ...row, state_at: "2030-01-01T00:00:00.000Z" } : row,
          ),
        }),
      ),
    );
    const state = { down: false, sent: [] as { id: number; checked: boolean }[] };
    server.use(tickHandler(state));

    renderList();
    await screen.findByRole("checkbox", { name: /Оливки/ });
    await waitFor(() =>
      expect(window.localStorage.getItem(`quitsies.shopping.queue.${LIST_ID}`)).toBeNull(),
    );
    expect(state.sent).toEqual([]);
  });

  it("drops a REJECTED tick and says why, instead of retrying it forever", async () => {
    // The `detail` is the SERVER's sentence — English, written for a log. It must not reach the
    // screen: the code is the contract, and lib/errors holds the Russian for it.
    server.use(
      http.patch("*/api/shopping/items/:id/", () =>
        HttpResponse.json(
          {
            code: "SHOPPING_LIST_ARCHIVED_READONLY",
            detail: "shopping list is archived and read-only",
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    expect(await screen.findByText(/Список уже закрыт чеком/)).toBeInTheDocument();
    expect(screen.queryByText(/archived and read-only/)).toBeNull();
    await waitFor(() =>
      expect(window.localStorage.getItem(`quitsies.shopping.queue.${LIST_ID}`)).toBeNull(),
    );
  });

  it("says something true in Russian when the rejection code is one it has never seen", async () => {
    server.use(
      http.patch("*/api/shopping/items/:id/", () =>
        HttpResponse.json(
          { code: "SHOPPING_SOME_FUTURE_RULE", detail: "row 7001 violates rule 42" },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderList();

    await user.click(await screen.findByRole("checkbox", { name: /Оливки/ }));
    expect(await screen.findByText(/Не удалось отметить пункт/)).toBeInTheDocument();
    // Not the engine string, and above all not the raw row id — an unmapped code is a line to add
    // to DOMAIN_MESSAGES, not a licence to print English at a shopper.
    expect(screen.queryByText(/violates rule 42/)).toBeNull();
  });
});

describe("ShoppingListPage — quick add", () => {
  it("turns lines into rows and parses the quantities", async () => {
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "молоко ×2{enter}помидоры 1 кг{enter}кофе молотый");

    const preview = screen.getByLabelText("Что добавится");
    expect(within(preview).getByText("Молоко")).toBeInTheDocument();
    expect(within(preview).getByText("×2")).toBeInTheDocument();
    expect(within(preview).getByText("1 кг")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Добавить 3 пункта" })).toBeEnabled();
  });

  it("offers the alcohol flag for a line that looks like wine, and never sets it alone", async () => {
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "вино белое");
    expect(await screen.findByText(/похоже на алкоголь/)).toBeInTheDocument();
    // Nothing is flagged until a person answers.
    expect(within(screen.getByLabelText("Что добавится")).queryByText("алко")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Да, алко" }));
    expect(within(screen.getByLabelText("Что добавится")).getByText("алко")).toBeInTheDocument();
  });

  it("asks once for a batch of similar lines", async () => {
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "вино белое{enter}пиво{enter}узо");
    expect(await screen.findByRole("button", { name: "Пометить все 3" })).toBeInTheDocument();
  });

  it("«Нет» stops asking without flagging anything", async () => {
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "вино белое");
    await user.click(await screen.findByRole("button", { name: "Нет" }));

    expect(screen.queryByText(/похоже на алкоголь/)).toBeNull();
    expect(within(screen.getByLabelText("Что добавится")).queryByText("алко")).toBeNull();
  });

  it("keeps what was typed when the add fails", async () => {
    server.use(
      http.post("*/api/shopping/lists/:id/items/", () => new HttpResponse(null, { status: 500 })),
    );
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "молоко ×2{enter}помидоры 1 кг");
    await user.click(screen.getByRole("button", { name: "Добавить 2 пункта" }));

    // Eight lines typed in a shop are gone for good if a failed request clears the box.
    expect(await screen.findByText(/Сервер не ответил/)).toBeInTheDocument();
    expect(box).toHaveValue("молоко ×2\nпомидоры 1 кг");
    expect(screen.getByRole("button", { name: "Добавить 2 пункта" })).toBeEnabled();
  });

  it("speaks Russian when the list was closed at the till while these lines were being typed", async () => {
    // Two phones, one list: А closes it with a receipt, Б taps «Добавить» in the same second. The
    // server refuses with SHOPPING_LIST_ARCHIVED_READONLY — a code DOMAIN_MESSAGES already has a
    // line for — and the screen used to print the engine's own English sentence instead.
    server.use(
      http.post("*/api/shopping/lists/:id/items/", () =>
        HttpResponse.json(
          {
            code: "SHOPPING_LIST_ARCHIVED_READONLY",
            detail: "this list is archived; it records what an expense contained and cannot change.",
          },
          { status: 400 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderList();

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "молоко");
    await user.click(screen.getByRole("button", { name: "Добавить" }));

    expect(await screen.findByText(/Список уже закрыт чеком/)).toBeInTheDocument();
    expect(screen.queryByText(/this list is archived/)).toBeNull();
    // The typed lines survive — a refusal is not a reason to empty the box (already pinned above
    // for the network case; the domain case must behave the same).
    expect(box).toHaveValue("молоко");
  });

  it("asks nothing on an «алкоголь» list — everything there is alcohol already", async () => {
    const user = userEvent.setup();
    renderList(greek.SHOPPING_LIST_IDS.wine);

    const box = await screen.findByLabelText(/Добавить в/);
    await user.type(box, "вино белое");
    expect(screen.queryByText(/похоже на алкоголь/)).toBeNull();
    expect(within(screen.getByLabelText("Что добавится")).getByText("алко")).toBeInTheDocument();
  });
});

describe("ShoppingListPage — checkout", () => {
  async function openCheckout() {
    const user = userEvent.setup();
    renderList();
    await screen.findByText("Оливки");
    await user.click(screen.getByRole("button", { name: /Мы на кассе/ }));
    await screen.findByRole("dialog", { name: "Мы на кассе" });
    return user;
  }

  /** The seven ticked rows of the fixture, in list order — exactly what the basket holds. */
  const BASKET_IDS = greek.supermarketItems
    .filter((row) => row.is_checked)
    .map((row) => row.id);

  /** The two chip rows name the SAME people for different reasons — always scope to one. */
  const payers = () => within(screen.getByRole("group", { name: "Кто платил на кассе" }));
  const drinkers = () => within(screen.getByRole("group", { name: "На кого покупался" }));

  it("refuses to create anything without a sum and a payer", async () => {
    const user = await openCheckout();
    const cta = screen.getByRole("button", { name: /Создать расход/ });
    expect(cta).toBeDisabled();

    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    expect(screen.getByRole("button", { name: /Создать расход/ })).toBeDisabled();

    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Создать расход/ })).toBeEnabled(),
    );
  });

  it("never pre-selects a payer", async () => {
    await openCheckout();
    // «Плательщика спрашиваем всегда» — a default here is a guess about money.
    for (const chip of payers().getAllByRole("switch")) {
      expect(chip).toHaveAttribute("aria-checked", "false");
    }
  });

  it("collects the alcohol rows out of the basket by itself", async () => {
    await openCheckout();
    // «Пиво ×6» is the one ticked alcohol row; «Вино розовое» is not in the basket yet.
    expect(screen.getByText(/Пиво ×6 — помечен в списке/)).toBeInTheDocument();
    expect(screen.queryByText(/Вино розовое — помечен/)).toBeNull();
  });

  it("lets a receipt record alcohol even when nothing on the list was flagged", async () => {
    // This basket has no flagged row, so the block is not shown by default — and it used to be the
    // ONLY place to type the sum, which made a bottle nobody flagged unrecordable.
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          items: greek.supermarketItems.map((row) => ({ ...row, is_alcohol: false })),
        }),
      ),
    );
    const user = await openCheckout();
    expect(screen.queryByLabelText("Сумма алкоголя")).toBeNull();

    await user.click(screen.getByRole("button", { name: "В чеке был алкоголь" }));
    await user.type(screen.getByLabelText("Сумма алкоголя"), "9.60");
    expect(await screen.findByText("Укажите, на кого покупался алкоголь")).toBeInTheDocument();
  });

  it("keeps a typed alcohol sum visible after its last flagged row is dropped at the till", async () => {
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма алкоголя"), "9.60");

    // Drop «Пиво» — the only flagged row in the basket.
    await user.click(screen.getByRole("button", { name: /Купленное/ }));
    const sheet = screen.getByRole("dialog", { name: "Мы на кассе" });
    await user.click(within(sheet).getByRole("checkbox", { name: /Пиво/ }));

    // The block must not vanish with a value in it that would still be sent.
    expect(screen.getByLabelText("Сумма алкоголя")).toHaveValue("9.60");
  });

  it("refuses an alcohol sum bigger than the receipt", async () => {
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "10.00");
    await user.type(screen.getByLabelText("Сумма алкоголя"), "99.00");
    await user.click(payers().getByRole("switch", { name: "Вика" }));

    expect(await screen.findByText("Алкоголь не может быть больше чека")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Создать расход/ })).toBeDisabled();
  });

  it("refuses alcohol with nobody to drink it", async () => {
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.type(screen.getByLabelText("Сумма алкоголя"), "9.60");
    await user.click(payers().getByRole("switch", { name: "Вика" }));

    expect(await screen.findByText("Укажите, на кого покупался алкоголь")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Создать расход/ })).toBeDisabled();

    // Naming even one person unblocks it — the guard is about the empty set, not a quorum.
    await user.click(drinkers().getByRole("switch", { name: "Женя" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Создать расход/ })).toBeEnabled(),
    );
  });

  it("says what will happen to the rows that were not bought", async () => {
    await openCheckout();
    expect(screen.getByText(/5 некупленных пунктов переедут/)).toBeInTheDocument();
    expect(screen.getByText(/этот уйдёт в архив/)).toBeInTheDocument();
  });

  it("counts the carry-over in Russian, not in template Russian", async () => {
    const user = await openCheckout();
    await user.click(screen.getByRole("button", { name: /Купленное/ }));
    const sheet = screen.getByRole("dialog", { name: "Мы на кассе" });

    // 5 → 6 → 7 leftovers as rows are dropped at the till; 2–4 takes «пункта», not «пунктов»,
    // and 1 takes the singular verb.
    for (const title of ["Хлеб", "Фета", "Сыр фета"]) {
      const row = within(sheet).queryByRole("checkbox", { name: new RegExp(title) });
      if (row) await user.click(row);
    }
    expect(await screen.findByText(/некупленных пунктов переедут/)).toBeInTheDocument();
  });

  it("lets you drop a row at the till, and the sentence updates", async () => {
    const user = await openCheckout();
    await user.click(screen.getByRole("button", { name: /Купленное/ }));

    const sheet = screen.getByRole("dialog", { name: "Мы на кассе" });
    await user.click(within(sheet).getByRole("checkbox", { name: /Хлеб/ }));

    expect(await screen.findByText(/6 некупленных пунктов переедут/)).toBeInTheDocument();
  });

  it("summarises the bill under the CTA, with the alcohol sum as money", async () => {
    const user = await openCheckout();
    // Before any alcohol is named, the line says only what is certain.
    expect(screen.getByText(/Магазин · участвуют все 6/)).toBeInTheDocument();
    expect(screen.queryByText(/алкоголь/)).toBeNull();

    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.type(screen.getByLabelText("Сумма алкоголя"), "9.60");
    await user.click(drinkers().getByRole("switch", { name: "Женя" }));
    await user.click(drinkers().getByRole("switch", { name: "Толя" }));

    const sub = await screen.findByText(/алкоголь/);
    // The amount is rendered by <Money> (currency symbol included), not pasted into a template.
    expect(sub.querySelector(".money")).not.toBeNull();
    expect(sub.textContent?.replace(/\s+/g, " ")).toMatch(/алкоголь .*9.*60 на двоих/);
  });

  it("creates the expense and opens its card", async () => {
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            expense: greek.tavernaDetail,
            list: { ...greek.supermarketDetail, state: "archived", expense: greek.EXPENSE_IDS.taverna },
            new_list: null,
          },
          { status: 201 },
        );
      }),
    );

    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await user.click(screen.getByRole("button", { name: /Создать расход/ }));

    expect(await screen.findByText("карточка расхода")).toBeInTheDocument();
    // The SHOPPER's calendar day. A server in UTC would file a receipt bought late in the evening
    // in Athens under yesterday, and the card would say «Вчера» next to a bill still in your hand.
    expect(sent!.date).toBe(localDay());
    expect(sent!.total).toBe("64.30");
    expect(sent!.alcohol_total).toBeNull();
    // WHOSE money this was. `payer` is the only field that decides which wallet the receipt lands
    // in, every balance in the trip follows from it, and the server cannot check it for us — any
    // member of the trip is a legal payer. Вика was the chip that was tapped at the till.
    expect(sent!.payer).toBe(greek.PERSON_IDS.vika);
    // WHAT was on the receipt. These ids are frozen into the archived list; everything else on the
    // list is what moves to the carry-over list. Sending the whole list instead of the basket
    // would silently buy five things nobody bought and create no carry-over at all.
    expect(sent!.item_ids).toEqual(BASKET_IDS);
  });

  it("leaves a row dropped at the till out of the receipt, so it carries over instead", async () => {
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(
          {
            expense: greek.tavernaDetail,
            list: {
              ...greek.supermarketDetail,
              state: "archived",
              expense: greek.EXPENSE_IDS.taverna,
            },
            new_list: null,
          },
          { status: 201 },
        );
      }),
    );

    const user = await openCheckout();
    await user.click(screen.getByRole("button", { name: /Купленное/ }));
    const sheet = screen.getByRole("dialog", { name: "Мы на кассе" });
    // «Хлеб» was ticked in the aisle and then put back at the till.
    await user.click(within(sheet).getByRole("checkbox", { name: /Хлеб/ }));

    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await user.click(screen.getByRole("button", { name: /Создать расход/ }));

    expect(await screen.findByText("карточка расхода")).toBeInTheDocument();
    expect(sent!.item_ids).toEqual(BASKET_IDS.filter((id) => id !== 7007));
    expect(sent!.payer).toBe(greek.PERSON_IDS.vika);
  });

  it("offers a named way out, and taking it creates nothing", async () => {
    // Ф7: this is the longest sheet in the app, and on a phone it fills the screen — the scrim it
    // used to be dismissed by can be entirely covered. Every other sheet in the project has an
    // «Отмена»; this one was the exception.
    let posted = 0;
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", () => {
        posted += 1;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    const user = await openCheckout();
    const sheet = screen.getByRole("dialog", { name: "Мы на кассе" });
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));

    await user.click(within(sheet).getByRole("button", { name: "Отмена" }));

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Мы на кассе" })).toBeNull());
    expect(posted).toBe(0);
    expect(screen.queryByText("карточка расхода")).toBeNull();
  });

  it("tells the two checkout conflicts apart — only one of them has a bill to open", async () => {
    // views.py::_CONFLICT_CODES holds exactly two codes and they mean opposite things:
    // ALREADY_ARCHIVED — somebody at the same till got there first and a bill EXISTS; GONE — the
    // list was removed between the resolve and this tap and NOTHING was recorded. Both used to
    // print «расход по нему создан», which on this one sends a person hunting through the history
    // for a bill that was never written.
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", () =>
        HttpResponse.json({ code: "SHOPPING_LIST_GONE", detail: "the list is gone" }, { status: 409 }),
      ),
    );
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await user.click(screen.getByRole("button", { name: /Создать расход/ }));

    expect(
      await screen.findByText("Этот список удалили, пока вы были на кассе — расход не создан."),
    ).toBeInTheDocument();
    // No «Открыть расход»: there is nothing to open, and offering it is the whole harm.
    expect(screen.queryByRole("button", { name: "Открыть расход" })).toBeNull();
    expect(screen.queryByText(/расход по нему создан/)).toBeNull();
  });

  it("re-opening after «Отмена» starts from an empty receipt, not the abandoned one", async () => {
    // The cancel must not become a way to leave a stale total sitting next to a fresh receipt —
    // the single most expensive mistake this screen could invite.
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(screen.getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Мы на кассе" })).toBeNull());

    await user.click(screen.getByRole("button", { name: /Мы на кассе/ }));
    await screen.findByRole("dialog", { name: "Мы на кассе" });
    expect(screen.getByLabelText("Сумма по чеку")).toHaveValue("");
  });

  it("speaks Russian when the checkout itself is refused — not the engine's own sentence", async () => {
    // A 400 domain refusal from the till (here: nothing ticked by the time the POST landed,
    // because the other phone un-ticked the basket). DOMAIN_MESSAGES has the line; the sheet used
    // to print `detail` verbatim.
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", () =>
        HttpResponse.json(
          {
            code: "SHOPPING_CHECKOUT_NO_ITEMS",
            detail: "nothing was bought — there is no receipt to record.",
          },
          { status: 400 },
        ),
      ),
    );
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await user.click(screen.getByRole("button", { name: /Создать расход/ }));

    expect(await screen.findByText(/Нечего проводить/)).toBeInTheDocument();
    expect(screen.queryByText(/there is no receipt to record/)).toBeNull();
  });

  it("a list someone else already checked out is a conflict, not a second expense", async () => {
    server.use(
      http.post("*/api/shopping/lists/:id/checkout/", () =>
        HttpResponse.json(
          { code: "SHOPPING_LIST_ALREADY_ARCHIVED", detail: "list already archived" },
          { status: 409 },
        ),
      ),
    );
    const user = await openCheckout();
    await user.type(screen.getByLabelText("Сумма по чеку"), "64.30");
    await user.click(payers().getByRole("switch", { name: "Вика" }));
    await user.click(screen.getByRole("button", { name: /Создать расход/ }));

    expect(await screen.findByText(/Список уже закрыт/)).toBeInTheDocument();
    expect(screen.queryByText("карточка расхода")).toBeNull();
  });
});

describe("ShoppingListPage — an archived list", () => {
  beforeEach(() => {
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          state: "archived",
          archived_at: "2026-08-21T11:00:00.000Z",
          expense: greek.EXPENSE_IDS.market,
        }),
      ),
    );
  });

  it("says it is a record, offers the expense, and cannot be edited", async () => {
    renderList();
    expect(await screen.findByText("Список в архиве")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Открыть расход" })).toBeInTheDocument();
    // No quick-add, no checkout, and every row is inert.
    expect(screen.queryByLabelText(/Добавить в/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Мы на кассе/ })).toBeNull();
    for (const row of screen.getAllByRole("checkbox")) expect(row).toBeDisabled();
  });
});

// --------------------------------------------------------------------------- //
// Л2, the same rule as the card on Л1: the bill an archived list became can be deleted — and the
// expense screen serves that tombstone (200 + `status: "disabled"` + «Восстановить»). So the
// banner keeps its control, and the sentence under it says what is on the other side.
// --------------------------------------------------------------------------- //
describe("ShoppingListPage — an archived list whose expense was deleted", () => {
  function archivedWith(expenseStatus: string | null) {
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          state: "archived",
          archived_at: "2026-08-21T11:00:00.000Z",
          expense: greek.EXPENSE_IDS.market,
          expense_status: expenseStatus,
        }),
      ),
    );
  }

  it("leads to the deleted expense's card — that is where «Восстановить» lives", async () => {
    const user = userEvent.setup();
    archivedWith("disabled");
    renderList();
    expect(await screen.findByText("Список в архиве")).toBeInTheDocument();
    expect(screen.getByText(/расхода, который был удалён/)).toBeInTheDocument();
    // The control names the tombstone rather than promising a live bill — and it navigates.
    await user.click(screen.getByRole("button", { name: "Открыть удалённый расход" }));
    expect(await screen.findByText("карточка расхода")).toBeInTheDocument();
  });

  it("still offers it while the expense is alive", async () => {
    archivedWith("active");
    renderList();
    expect(await screen.findByRole("button", { name: "Открыть расход" })).toBeInTheDocument();
    expect(screen.queryByText(/который был удалён/)).toBeNull();
  });

  it("offers nothing when the list was closed without an expense", async () => {
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          state: "archived",
          archived_at: "2026-08-21T11:00:00.000Z",
          expense: null,
          expense_status: null,
        }),
      ),
    );
    renderList();
    expect(await screen.findByText("Список в архиве")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Открыть/ })).toBeNull();
  });
});

// --------------------------------------------------------------------------- //
// Who added it vs who rewrote it — two faces, never one replacing the other.
// --------------------------------------------------------------------------- //
describe("a rewritten row keeps its first author and names the editor", () => {
  /** Serve the supermarket list with one row rewritten by somebody. */
  function rewrittenBy(editor: number | null) {
    server.use(
      http.get("*/api/shopping/lists/:id/", () =>
        HttpResponse.json({
          ...greek.supermarketDetail,
          items: greek.supermarketItems.map((row) =>
            row.id === 7001 ? { ...row, edited_by_person: editor } : row,
          ),
        }),
      ),
    );
  }

  it("draws BOTH faces: «добавил Юля» stays, «поправил Толя» is added beside it", async () => {
    // The rule this screen inherits from the money surface: the first author of a record stays
    // visible forever and the editor is a SECOND fact. The row used to be re-signed by whoever
    // touched it last, so Юля — who really did put «Оливки» on the list — vanished from it.
    rewrittenBy(greek.PERSON_IDS.tolya);
    renderList();

    const row = await screen.findByRole("checkbox", { name: /Оливки/ });
    expect(within(row).getByLabelText("добавил Юля")).toBeInTheDocument();
    expect(within(row).getByLabelText("поправил Толя")).toBeInTheDocument();
  });

  it("draws one face when nobody has rewritten it", async () => {
    rewrittenBy(null);
    renderList();

    const row = await screen.findByRole("checkbox", { name: /Оливки/ });
    expect(within(row).getByLabelText("добавил Юля")).toBeInTheDocument();
    expect(within(row).queryByLabelText(/^поправил/)).toBeNull();
  });

  it("does not repeat the author's own face when the author edits their own row", async () => {
    // The server records the rewrite either way — it is true, and the audit row behind it names
    // the actor. But «поправил Юля» under «добавил Юля» answers a question nobody asked, and the
    // row has three avatar slots at most before the tick is pushed out.
    rewrittenBy(greek.PERSON_IDS.yulya);
    renderList();

    const row = await screen.findByRole("checkbox", { name: /Оливки/ });
    expect(within(row).getByLabelText("добавил Юля")).toBeInTheDocument();
    expect(within(row).queryByLabelText(/^поправил/)).toBeNull();
  });
});
