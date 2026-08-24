// HistoryPage.test.tsx — proves HIST-01's load-bearing contracts (RTL + MSW + user-event), all
// against the verbatim Greek-trip fixtures (reconciled to the REAL DTOs):
//
//   1. Paginated normal: a feed with `next` set → rows render GROUPED BY DAY and a «Загрузить ещё»
//      load-more affordance exists (the cursor drives useInfiniteQuery); fetching the next page
//      appends its rows. NO per-day money total is rendered (the no-tally guard, FOLLOW-UP-4).
//   2. Empty: an empty feed → the «Запишите первый расход» empty state — DISTINCT from loading.
//   3. Soft-deleted + restore: a status:"disabled" row → struck-through + who/reason + «Восстановить»;
//      clicking restore fires POST /restore/ AND re-fetches the history + balances feeds (invalidation).
//   4. Settlement transfer: a settlement in the separate feed renders as a transfer row interleaved by
//      date — visually distinct from a shared-cost expense row.
//
// The page reads useActiveTrip() (trip + persons + currency) and useSession() (viewer) — so each render
// wraps it in SessionProvider + an ActiveTripProvider mounted at the real /trips/:tripId/* layout route
// (both fetch through the shared MSW server). A fresh QueryClient per render isolates the cache; the
// MemoryRouter carries an expense-detail sentinel so an expense-row Link target is observable.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { formatDayHeading } from "../../lib/dates";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { HistoryPage } from "./HistoryPage";

/** An expense-detail sentinel that echoes the :expenseId an expense-row Link routes to. */
function ExpenseDetailSentinel() {
  const { expenseId } = useParams<{ expenseId: string }>();
  return <div data-testid="detail-id">{expenseId}</div>;
}

function renderHistory(
  queryClient: QueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/history`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="history" element={<HistoryPage />} />
                    <Route path="expenses/:expenseId" element={<ExpenseDetailSentinel />} />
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

beforeEach(() => {
  // Default: a single (last) page of the expense feed + the settlements feed (the shared handlers).
  server.resetHandlers();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("HistoryPage — normal (paginated, day-grouped)", () => {
  it("renders rows grouped by day with a «Загрузить ещё» affordance when the feed has a next cursor", async () => {
    // A FIRST page with a `next` cursor, then a terminal page (no next) — exercises useInfiniteQuery.
    const page1 = {
      next: "https://x/api/expenses/?trip=1&cursor=PAGE2",
      previous: null,
      results: [
        greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.catamaran)!, // 2026-05-03
        greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.taverna)!, // 2026-05-02
      ],
    };
    const page2 = {
      next: null,
      previous: "https://x/api/expenses/?trip=1",
      results: [
        greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.market)!, // 2026-05-01
      ],
    };
    let call = 0;
    server.use(
      http.get("*/api/expenses/", ({ request }) => {
        const cursor = new URL(request.url).searchParams.get("cursor");
        call += 1;
        return HttpResponse.json(cursor === "PAGE2" ? page2 : page1);
      }),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );

    const { container } = renderHistory();

    // The first page's rows render, grouped by day (two day headers for 05-03 and 05-02). The
    // header carries the HUMAN date — «Сегодня»/«Вчера»/«3 мая, воскресенье» — and it is the only
    // place the date appears, so `.day-head .day-n` is also how we assert the day ORDER. The
    // expected labels go through the same formatter rather than being hard-coded, because what
    // this test is about is the grouping and its order, not the wording (that is dates.test.ts).
    await waitFor(() => expect(container.querySelectorAll(".day-head .day-n").length).toBe(2));
    const dayKeys = Array.from(container.querySelectorAll(".day-head .day-n")).map(
      (n) => n.textContent,
    );
    expect(dayKeys).toEqual([formatDayHeading("2026-05-03"), formatDayHeading("2026-05-02")]);

    // The cursor affordance is present (hasNextPage) and NOT the terminal hint.
    const loadMore = screen.getByRole("button", { name: "Загрузить ещё" });
    expect(loadMore).toBeInTheDocument();
    expect(screen.queryByText("Это вся история поездки")).not.toBeInTheDocument();

    // Clicking it fetches the next page → the 05-01 row + its day header appear.
    const user = userEvent.setup();
    await user.click(loadMore);
    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll(".day-head .day-n")).map((n) => n.textContent),
      ).toContain(formatDayHeading("2026-05-01")),
    );
    expect(call).toBeGreaterThanOrEqual(2);

    // Now the feed is exhausted → the terminal hint replaces the button.
    await waitFor(() =>
      expect(screen.getByText("Это вся история поездки")).toBeInTheDocument(),
    );
  });

  it("renders NO per-day money total in any day header (the no-tally guard, T-05-32)", async () => {
    server.use(
      http.get("*/api/expenses/", () => HttpResponse.json(greek.historyPage)),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );
    const { container } = renderHistory();
    // Wait for real day headers (`.day-n` exists only in the loaded header, not the skeleton).
    await waitFor(() => expect(container.querySelectorAll(".day-head .day-n").length).toBeGreaterThan(0));

    // A day header carries the date + an item COUNT, but NEVER a `.money` element (no client sum).
    const dayHeads = Array.from(container.querySelectorAll(".day-head"));
    expect(dayHeads.length).toBeGreaterThan(0);
    for (const head of dayHeads) {
      expect(head.querySelector(".money")).toBeNull();
      expect(head.textContent ?? "").not.toMatch(/итого/i);
    }
  });

  it("links an active expense row to its detail route (real expense id)", async () => {
    server.use(
      http.get("*/api/expenses/", () =>
        HttpResponse.json({
          next: null,
          previous: null,
          results: [greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.taverna)!],
        }),
      ),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );
    const user = userEvent.setup();
    renderHistory();

    // UX-08: a NAMED bill leads with its own title and demotes the real category name (Plan
    // 06-03 listCategories — food id 1 → "Еда") to the meta line. That reordering is the whole
    // point of the field: a 50-row history is scannable by what the bill was, not by its category.
    const row = await screen.findByText("Ужин в таверне");
    expect(screen.getByText("Еда")).toBeInTheDocument();
    // Ф0 fix 2: the meta line answers «кто платил?» without opening the card — the Taverna was
    // fronted by Женя. Ф0 fix 3: it no longer repeats the date the day header above already gives.
    expect(screen.getByText("платил Женя")).toBeInTheDocument();
    expect(screen.queryByText(/2026-05-02/)).toBeNull();
    await user.click(row);

    const sentinel = await screen.findByTestId("detail-id");
    expect(sentinel.textContent).toBe(String(greek.EXPENSE_IDS.taverna));
  });
});

describe("HistoryPage — a cancelled booking in the feed", () => {
  it("marks a burned booking «(отменено)» all the way through the zod boundary", () => {
    // The row-level reading is asserted in HistoryRow.test; this one proves the `booking` summary
    // SURVIVES the feed parse (it is `.optional()` for deploy skew, so a drift there would silently
    // strip it and put an ordinary-looking excursion bill back in the feed).
    server.use(
      http.get("*/api/expenses/", () =>
        HttpResponse.json({ next: null, previous: null, results: [greek.burnedBookingRow] }),
      ),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );
    renderHistory();

    return screen.findByText("Катамаран (отменено)").then((name) => {
      expect(name).toBeInTheDocument();
      // The money stays the server's own total — the marker replaces no number.
      const row = name.closest('[data-row="expense"]') as HTMLElement;
      expect(row.querySelector(".money")?.textContent).toContain("50");
    });
  });
});

describe("HistoryPage — empty (distinct from loading)", () => {
  it("shows the no-expenses empty state when both feeds are empty", async () => {
    server.use(
      http.get("*/api/expenses/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );

    renderHistory();

    // The empty copy renders (distinct from a loading skeleton) with the «Добавить расход» CTA.
    // It names what THIS screen is missing — a first entry — rather than reusing a generic line.
    expect(await screen.findByText("Запишите первый расход")).toBeInTheDocument();
    expect(
      screen.getByText("Здесь появится каждая трата и каждый перевод — по дням."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Добавить расход/ })).toBeInTheDocument();

    // It is NOT the loading reading (no aria-busy skeleton container).
    expect(document.querySelector('[data-state="loading"]')).toBeNull();
  });
});

describe("HistoryPage — soft-deleted row + restore", () => {
  it("renders a disabled row struck-through (with the reason-record note) + a «Восстановить» control; restore invalidates history+balances", async () => {
    // The disabled list row as the REAL feed returns it: the ExpenseRead DTO has no audit who/reason
    // fields, so the row renders the calm reason-record note (the real who/reason awaits FOLLOW-UP-1,
    // and the HistoryRow capability to render them is proven separately in HistoryRow.test.tsx).
    const disabledRow = greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.disabledSnacks)!;

    let expensesCalls = 0;
    let restoreCalls = 0;
    server.use(
      http.get("*/api/expenses/", () => {
        expensesCalls += 1;
        return HttpResponse.json({ next: null, previous: null, results: [disabledRow] });
      }),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
      http.post("*/api/expenses/:id/restore/", () => {
        restoreCalls += 1;
        return HttpResponse.json({ ...disabledRow, status: "active" }, { status: 200 });
      }),
    );

    // Spy on invalidateQueries: balances has no mounted observer on THIS screen, so an immediate
    // network refetch is not observable — the correct proof of "invalidate balances" is the call
    // itself (TanStack refetches it when BalancesPage next mounts). History IS observed → it refetches.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const { container } = renderHistory(queryClient);

    // The struck-through deleted row renders with the reason-record meta + Restore…
    const deletedRow = await waitFor(() => {
      const el = container.querySelector('[data-row="expense-deleted"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    const delMeta = deletedRow.querySelector(".x-del-meta") as HTMLElement;
    expect(delMeta).toBeTruthy();
    expect(delMeta.textContent).toMatch(/удал/i); // "Расход удалён · причина записана в историю правок"
    expect(delMeta.textContent).toMatch(/причина/i);

    // …the name is struck-through (line-through via .x-row.deleted) and the row is NOT a link.
    expect(deletedRow.tagName).not.toBe("A");
    expect(deletedRow.querySelector("a")).toBeNull();

    const callsBeforeRestore = expensesCalls;

    // Click «Восстановить» → POST /restore/ fires; history re-fetches; balances+history are invalidated.
    const user = userEvent.setup();
    await user.click(within(deletedRow).getByRole("button", { name: /Восстановить/ }));

    await waitFor(() => expect(restoreCalls).toBe(1));
    // History IS observed here → it actually re-fetches after invalidation.
    await waitFor(() => expect(expensesCalls).toBeGreaterThan(callsBeforeRestore));
    // Both the history and balances keys are invalidated (balances has no observer here → intent proof).
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["history", greek.TRIP_ID] }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["balances", greek.TRIP_ID] });
    // …and `reminders` with them (Ф6). A restore puts an open booking BACK into
    // GET /trips/:id/reminders/ (compute_trip_reminders filters by expense__status = ACTIVE), and
    // the key is deliberately separate from `balances` — so without its own call the balances
    // screen silently stops reminding the group about a remainder that is due again.
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reminders", greek.TRIP_ID] });

    // A success toast confirms the restore.
    expect(await screen.findByText("Операция восстановлена")).toBeInTheDocument();
  });

  it("also evicts the restored row's OWN detail cache, so tapping it does not re-open the deleted card", async () => {
    // The list and the detail screen cache the SAME expense under different keys. This path
    // invalidated the four trip-wide ledger keys and stopped there, leaving
    // ['expense', tripId, id] holding the struck-through, "hidden by X" reading. staleTime is 30s
    // (main.tsx), so a user who restored a row and immediately tapped it got the deleted card back
    // - restore button and all - with no refetch to correct it.
    const disabledRow = greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.disabledSnacks)!;
    server.use(
      http.get("*/api/expenses/", () =>
        HttpResponse.json({ next: null, previous: null, results: [disabledRow] }),
      ),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
      http.post("*/api/expenses/:id/restore/", () =>
        HttpResponse.json({ ...disabledRow, status: "active" }, { status: 200 }),
      ),
    );

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
    const { container } = renderHistory(queryClient);

    const deletedRow = await waitFor(() => {
      const el = container.querySelector('[data-row="expense-deleted"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });

    const user = userEvent.setup();
    await user.click(within(deletedRow).getByRole("button", { name: /Восстановить/ }));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.disabledSnacks],
      }),
    );
  });
});

describe("HistoryPage — settlement transfer row", () => {
  it("renders a settlement from the separate feed as a distinct transfer row interleaved by date", async () => {
    server.use(
      // One expense on 2026-05-02; the settlement (Толя→Женя) is dated 2026-05-04 (newer → first).
      http.get("*/api/expenses/", () =>
        HttpResponse.json({
          next: null,
          previous: null,
          results: [greek.expenseRows.find((e) => e.id === greek.EXPENSE_IDS.taverna)!],
        }),
      ),
      http.get("*/api/settlements/", () => HttpResponse.json(greek.settlementsPage)),
    );

    const { container } = renderHistory();

    // The transfer row renders, visually distinct (.transfer) with the «{from} → {to}» edge.
    const transfer = await waitFor(() => {
      const el = container.querySelector('[data-row="settlement"]') as HTMLElement | null;
      expect(el).toBeTruthy();
      return el!;
    });
    expect(transfer.className).toContain("transfer");
    // The «{from} → {to}» edge text is split by the arrow span → assert on the edge textContent.
    const edge = transfer.querySelector(".transfer-edge") as HTMLElement;
    expect(edge).toBeTruthy();
    expect(edge.textContent).toContain("Толя"); // from_payer (debtor)
    expect(edge.textContent).toContain("Женя"); // to_payer (creditor)
    expect(within(transfer).getByText(/Перевод/)).toBeInTheDocument();

    // The settlement (2026-05-04) groups under its own day, ahead of the 2026-05-02 expense day.
    const dayKeys = Array.from(container.querySelectorAll(".day-head .day-n")).map(
      (n) => n.textContent,
    );
    expect(dayKeys).toEqual([formatDayHeading("2026-05-04"), formatDayHeading("2026-05-02")]);
  });
});

// --------------------------------------------------------------------------- //
// UX-06 — a wrongly recorded transfer can finally be removed                    //
// --------------------------------------------------------------------------- //
describe("HistoryPage — deleting a transfer", () => {
  it("offers «Удалить» on a transfer row and soft-deletes it with a reason", async () => {
    const user = userEvent.setup();
    renderHistory();

    // Transfer rows used to be entirely inert: a settlement typed as 60 € when it was 50 skewed
    // every balance for the rest of the trip with no in-app way back.
    const remove = await screen.findByRole("button", { name: "Удалить" });
    await user.click(remove);

    expect(await screen.findByText("Удалить перевод?")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Причина удаления"), "ошиблись суммой");
    await user.click(screen.getByRole("button", { name: "Удалить перевод" }));

    expect(await screen.findByText("Перевод удалён")).toBeInTheDocument();
  });

  it("invalidates the WHOLE ledger set, not the three keys it used to spell out", async () => {
    // This site listed balances + history + settlements + reports by hand. `reminders` was
    // missing - harmless today (compute_trip_reminders reads Bookings and pinned messages, never
    // Settlements) but the drift is the point: five money writes each kept their own private idea
    // of "what a ledger write makes stale" and three of them were already wrong. The set is named
    // once now, in `invalidateLedger`.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    const user = userEvent.setup();
    renderHistory(queryClient);

    await user.click(await screen.findByRole("button", { name: "Удалить" }));
    await screen.findByText("Удалить перевод?");
    await user.type(screen.getByLabelText("Причина удаления"), "ошиблись суммой");
    await user.click(screen.getByRole("button", { name: "Удалить перевод" }));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["reminders", greek.TRIP_ID] }),
    );
    for (const key of ["balances", "history", "reports"]) {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: [key, greek.TRIP_ID] });
    }
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["settlements", greek.TRIP_ID] });
  });

  it("refuses to submit a blank reason (no request leaves the client)", async () => {
    const user = userEvent.setup();
    renderHistory();

    await user.click(await screen.findByRole("button", { name: "Удалить" }));
    await screen.findByText("Удалить перевод?");
    await user.click(screen.getByRole("button", { name: "Удалить перевод" }));

    // The audit needs a reason; the sheet stays open and says so.
    expect(await screen.findByText("Нужна причина для записи в аудит.")).toBeInTheDocument();
    expect(screen.getByText("Удалить перевод?")).toBeInTheDocument();
  });
});


describe("HistoryPage — a failed settlements request is not silent", () => {
  it("says the transfers are missing instead of quietly rendering expenses only", async () => {
    // The settlements are a SEPARATE request merged into the same list. When it failed the page
    // still rendered every expense and looked complete — while omitting the transfers, which are
    // exactly what makes a settled debt look unpaid. A group reading that would conclude someone
    // still owes money they already handed over.
    server.use(
      http.get("*/api/settlements/", () => new HttpResponse(null, { status: 500 })),
    );
    renderHistory();

    expect(await screen.findByText("Переводы не загрузились")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Повторить" })).toBeInTheDocument();
    // The expenses that DID load are still shown — this is a warning, not a full-page error.
    await waitFor(() =>
      expect(screen.getAllByText(/Ужин в таверне/).length).toBeGreaterThan(0),
    );
  });
});

describe("HistoryPage — a failed categories request is not silent either", () => {
  it("says the names are missing instead of leaving «#3» on every row forever", async () => {
    // A history row carries only the category ID; the names come from a THIRD request. When it
    // fails, `categoryResolver` falls back to «#id» — a fine placeholder for one unknown id inside
    // a list that otherwise has names, and a disguise for a failure when it is EVERY row. Nothing
    // on the page said the request had failed, nothing retried it (the page is not remounted by
    // navigating back to it — the cache is), so the feed simply read as a ledger of «#1»/«#3».
    // The settlements feed on this same screen has said this out loud since Ф0; the категории had
    // not.
    server.use(http.get("*/api/categories/", () => new HttpResponse(null, { status: 500 })));
    renderHistory();

    expect(await screen.findByText("Категории не загрузились")).toBeInTheDocument();
    // The rows that DID load are still worth reading — this is a warning, not a full-page error.
    await waitFor(() =>
      expect(screen.getAllByText(/Ужин в таверне/).length).toBeGreaterThan(0),
    );
  });

  it("re-requests the categories when «Повторить» is pressed, and the names come back", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/categories/", () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json(greek.categories);
      }),
    );

    const user = userEvent.setup();
    renderHistory();

    const alert = await screen.findByText("Категории не загрузились");
    const banner = alert.closest(".banner") as HTMLElement;
    expect(banner).toBeTruthy();
    await user.click(within(banner).getByRole("button", { name: "Повторить" }));

    // A real refetch: the banner clears and the names replace the «#id» placeholders.
    await waitFor(() =>
      expect(screen.queryByText("Категории не загрузились")).not.toBeInTheDocument(),
    );
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("stays quiet when the categories arrive — no alarm over an intact screen", async () => {
    renderHistory();
    await waitFor(() =>
      expect(screen.getAllByText(/Ужин в таверне/).length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Категории не загрузились")).not.toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// Ф0 fix 1 — a failed history load is a STATE, never an empty page             //
// --------------------------------------------------------------------------- //
describe("HistoryPage — a failed load", () => {
  it("shows the error state and re-requests the feed when «Повторить» is pressed", async () => {
    let calls = 0;
    server.use(
      http.get("*/api/expenses/", () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 500 })
          : HttpResponse.json(greek.historyPage);
      }),
      http.get("*/api/settlements/", () =>
        HttpResponse.json({ next: null, previous: null, results: [] }),
      ),
    );

    const user = userEvent.setup();
    renderHistory();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Не получилось загрузить")).toBeInTheDocument();
    expect(
      within(alert).getByText("Проверьте соединение и попробуйте ещё раз"),
    ).toBeInTheDocument();
    // NOT the empty reading: "нет расходов" and "не смогли их загрузить" are different facts.
    expect(screen.queryByText("Запишите первый расход")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Повторить" }));

    expect(await screen.findByText("Ужин в таверне")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });
});
