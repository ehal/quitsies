// BookingForm.test.tsx — the Ф6 half of the expense form (Э1 / Ж1), RTL + MSW + user-event.
//
// The one thing this section has to get right is what the SUM FIELD MEANS. Everything below is a
// consequence of it:
//
//   * a plain category never sees the block at all (no disabled state — the question is not asked);
//   * turning «Предоплата» on relabels the field «Цена брони», hides the payer step (there is one
//     payment and the block already asks who made it) and renames the CTA;
//   * the POSTed body records the DEPOSIT as `total`, with the price in `booking.full_price` —
//     which is the whole «в балансы идёт только внесённое» promise, expressed as a payload;
//   * a stay adds dates, an address, a listing and a deposit that is not split.
//
// REWRITTEN AT THE Ф2/Ф6 MERGE, NOT REWRITTEN IN SPIRIT. Every assertion below still asserts what
// it did on the A→H survey; only the CONTROLS it reaches for changed, because the v2 form replaced
// them. Four vocabulary moves, and nothing else:
//
//   1. the category tiles are `role="radio"` inside a `radiogroup`, not bare buttons;
//   2. the title field is «Название расхода», not «Название (необязательно)»;
//   3. «Кто платил?» is not a heading any more — the payer section is a fact row whose accessible
//      name starts «Платил …», so "the payer step is hidden" is now "that row is ABSENT" (v2 drops
//      the section entirely rather than rendering it invisible, which is the stronger claim);
//   4. the CTA reads «Записать €240.00» / «Записать бронь · внесено €50.00», not «Добавить расход».
//
// And one assertion DELETED rather than moved: `setPayerAmount`. The v2 primary payer is elastic
// («чек − Σ соплательщиков»), so a single-payer bill needs no payer interaction at all — typing
// the amount into the payer row was compensating for a mirror the old form had and v2 does not.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { SessionProvider } from "../../app/SessionProvider";
import { AddExpensePage, EditExpensePage } from "./AddExpensePage";

function renderForm() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/expenses/new`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/new" element={<AddExpensePage />} />
                    <Route path="balances" element={<div>BALANCES HOME</div>} />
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

/** Pick a category tile by its visible name (the tiles ARE the trip's fetched categories). */
async function pickCategory(user: ReturnType<typeof userEvent.setup>, name: string) {
  // The radiogroup renders EMPTY while the list is in flight, so the wait has to be on the tile
  // itself, not on its container.
  const tile = await screen.findByRole("radio", { name: new RegExp(name) });
  await user.click(tile);
}

/** The roster has resolved — the «Участвуют все 6» fact row only renders once it has. */
async function waitForRoster() {
  await screen.findByRole("button", { name: /Участвуют/ });
}

/** The payer section as v2 renders it: a fact row reading «Платил Женя · вся сумма €240.00». */
function payerRow() {
  return screen.queryByRole("button", { name: /^Платил/ });
}

/** Turn the «Предоплата» disclosure on. */
async function enablePrepayment(user: ReturnType<typeof userEvent.setup>) {
  const group = await screen.findByRole("group", { name: "Предоплата" });
  await user.click(within(group).getByRole("button", { name: "Да" }));
}

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
});

describe("the booking block is asked for, or not asked at all", () => {
  it("is absent for a plain category — not disabled, ABSENT", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Магазин");
    expect(screen.queryByRole("group", { name: "Предоплата" })).not.toBeInTheDocument();
  });

  it("appears for a booking category, closed, with the ordinary payer step still on screen", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Экскурсии");
    expect(await screen.findByRole("group", { name: "Предоплата" })).toBeInTheDocument();
    // Closed → the form is ordinary, exactly as the brief says.
    expect(screen.getByText("Сумма по чеку")).toBeInTheDocument();
    expect(payerRow()).toBeInTheDocument();
  });

  it("adds the stay's own fields only for a stay category", async () => {
    const user = userEvent.setup();
    renderForm();

    await pickCategory(user, "Экскурсии");
    expect(screen.queryByLabelText("Заезд")).not.toBeInTheDocument();

    await pickCategory(user, "Жильё");
    expect(await screen.findByLabelText("Заезд")).toBeInTheDocument();
    expect(screen.getByLabelText("Выезд")).toBeInTheDocument();
    expect(screen.getByLabelText("Адрес")).toBeInTheDocument();
    expect(screen.getByLabelText("Ссылка на объявление")).toBeInTheDocument();
  });
});

describe("turning «Предоплата» on changes what the sum field means", () => {
  it("relabels it «Цена брони» and hides the payer step", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "50.00");

    expect(await screen.findByLabelText("Цена брони")).toBeInTheDocument();
    expect(screen.queryByLabelText("Сумма по чеку")).not.toBeInTheDocument();
    // «Платил …» is gone: «Кто внёс» in the block IS that question now. v2 drops the section
    // rather than hiding it — absent, not invisible.
    expect(payerRow()).not.toBeInTheDocument();
  });

  it("goes back to «Сумма по чеку» once the deposit covers the whole price", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "240.00");

    // Paid in full is a bill, not a booking — and the label says so.
    expect(await screen.findByLabelText("Сумма по чеку")).toBeInTheDocument();
    expect(screen.getByText(/Оплачено целиком/)).toBeInTheDocument();
  });

  it("echoes what is left, and warns when the deposit exceeds the price", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await enablePrepayment(user);

    const paid = screen.getByLabelText("Внесено сейчас");
    await user.type(paid, "50.00");
    // The echo line, not the «Оплатить остаток до» label above it.
    expect(await screen.findByText(/внести сможет любой участник/)).toBeInTheDocument();

    await user.clear(paid);
    await user.type(paid, "300.00");
    expect(await screen.findByText(/Внесено больше цены брони/)).toBeInTheDocument();
  });

  it("names the deposit on the submit button", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "50.00");

    const buttons = await screen.findAllByRole("button", { name: /Записать бронь · внесено/ });
    expect(buttons.length).toBeGreaterThan(0);
    expect(screen.getAllByText(/в балансы идёт только внесённое/).length).toBeGreaterThan(0);
  });
});

describe("the POSTed body records the deposit, not the price", () => {
  it("sends total = «Внесено», the single payment, and booking.full_price = the price", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.catamaranBookingDetail, { status: 201 });
      }),
    );

    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await user.type(screen.getByLabelText("Название расхода"), "Катамаран");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "50.00");
    await user.selectOptions(screen.getByLabelText("Кто внёс"), String(greek.PERSON_IDS.zhenya));
    await user.click(screen.getAllByRole("button", { name: /Записать бронь/ })[0]);

    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as {
      total: string;
      payments: { payer: number; amount: string; paid_on?: string }[];
      booking: { full_price: string; due_date: string | null };
    };
    // THE PHASE, as a payload: the ledger gets the €50, the €240 rides alongside.
    expect(sent.total).toBe("50.00");
    expect(sent.payments).toEqual([
      { payer: greek.PERSON_IDS.zhenya, amount: "50.00", paid_on: expect.any(String) },
    ]);
    expect(sent.booking.full_price).toBe("240.00");
  });

  it("refuses to submit without «Кто внёс»", async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post("*/api/expenses/", () => {
        posted = true;
        return HttpResponse.json(greek.catamaranBookingDetail, { status: 201 });
      }),
    );

    renderForm();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "50.00");
    await user.selectOptions(screen.getByLabelText("Кто внёс"), "");
    await user.click(screen.getAllByRole("button", { name: /Записать бронь/ })[0]);

    expect(await screen.findByText("Выберите, кто внёс.")).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it("sends no booking block at all when the disclosure was never opened", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );

    renderForm();
    await waitForRoster();
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await user.click(screen.getAllByRole("button", { name: /^Записать/ })[0]);

    await waitFor(() => expect(body).not.toBeNull());
    expect((body as unknown as Record<string, unknown>).booking).toBeUndefined();
  });

  it("clears a half-filled booking when the category is switched to a plain one", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.tavernaDetail, { status: 201 });
      }),
    );

    renderForm();
    await waitForRoster();
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await user.type(screen.getByLabelText("Адрес"), "Chania");
    // Switch away: the hidden block must not be submitted behind the user's back.
    await pickCategory(user, "Магазин");
    await user.click(screen.getAllByRole("button", { name: /^Записать/ })[0]);

    await waitFor(() => expect(body).not.toBeNull());
    expect((body as unknown as Record<string, unknown>).booking).toBeUndefined();
  });
});

describe("the stay's own fields", () => {
  it("counts the nights and the price per night as the dates are typed", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Сумма по чеку"), "720.00");
    await user.type(screen.getByLabelText("Заезд"), "2026-08-20");
    await user.type(screen.getByLabelText("Выезд"), "2026-08-26");

    // «6 ночей · выходит €120.00/ночь» — six nights, not seven days.
    const hint = await screen.findByText(/6 ночей/);
    expect(hint.textContent).toContain("120");
  });

  it("offers «Маршрут» once an address is typed", async () => {
    const user = userEvent.setup();
    renderForm();
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Адрес"), "Chania, Theotokopoulou 43");

    const route = await screen.findByRole("link", { name: "Маршрут" });
    expect(route).toHaveAttribute("href", expect.stringContaining("Theotokopoulou"));
  });

  it("keeps the refundable deposit behind an unchecked box, and sends it when ticked", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(greek.villaStayDetail, { status: 201 });
      }),
    );

    renderForm();
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Сумма по чеку"), "720.00");
    await enablePrepayment(user);
    await user.type(screen.getByLabelText("Внесено сейчас"), "216.00");
    await user.selectOptions(screen.getByLabelText("Кто внёс"), String(greek.PERSON_IDS.tolya));

    // Unchecked by default — a deposit is a rare thing.
    const box = screen.getByRole("checkbox", { name: /Возвращаемый залог/ });
    expect(box).not.toBeChecked();
    await user.click(box);
    await user.type(screen.getByLabelText("Сумма залога"), "200.00");
    await user.selectOptions(screen.getByLabelText("У кого залог"), String(greek.PERSON_IDS.tolya));

    await user.click(screen.getAllByRole("button", { name: /Записать бронь/ })[0]);
    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as {
      total: string;
      booking: { deposit_amount: string; deposit_holder: number };
    };
    // The deposit rides in the BOOKING and nowhere near the total that gets split.
    expect(sent.total).toBe("216.00");
    expect(sent.booking.deposit_amount).toBe("200.00");
    expect(sent.booking.deposit_holder).toBe(greek.PERSON_IDS.tolya);
  });

  it("refuses a check-out that is not after the check-in", async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post("*/api/expenses/", () => {
        posted = true;
        return HttpResponse.json(greek.villaStayDetail, { status: 201 });
      }),
    );

    renderForm();
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Сумма по чеку"), "720.00");
    await user.type(screen.getByLabelText("Заезд"), "2026-08-26");
    await user.type(screen.getByLabelText("Выезд"), "2026-08-20");
    await user.click(screen.getAllByRole("button", { name: /^Записать/ })[0]);

    expect(await screen.findByText("Выезд должен быть позже заезда.")).toBeInTheDocument();
    expect(posted).toBe(false);
  });
});

// --------------------------------------------------------------------------- //
// THE UNTOUCHED SAVE. This is the merge's money defect, pinned.                 //
// --------------------------------------------------------------------------- //

/**
 * A part-paid villa: the deposit went down on the 21st, the remainder on the 25th, by two
 * DIFFERENT people. €500 of a €720 booking is recorded; the ledger total is the €500.
 *
 * Built here rather than in the fixture file because the two-payment shape is the entire point of
 * this test and has to be readable beside the assertion.
 */
const partPaidVilla = {
  ...greek.villaStayDetail,
  expense: { ...greek.villaStayDetail.expense, total: "500.00" },
  payments: [
    { payer: greek.PERSON_IDS.zhenya, amount: "216.00", paid_on: "2026-08-21" },
    { payer: greek.PERSON_IDS.tolya, amount: "284.00", paid_on: "2026-08-25" },
  ],
  booking: { ...greek.villaStayDetail.booking!, paid: "500.00", remaining: "220.00" },
};

function renderEditVilla() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter
          initialEntries={[`/trips/${greek.TRIP_ID}/expenses/${greek.EXPENSE_IDS.villa}/edit`]}
        >
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/:expenseId/edit" element={<EditExpensePage />} />
                    <Route path="expenses/:expenseId" element={<div>DETAIL</div>} />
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

describe("an untouched save of a part-paid booking rewrites NOTHING", () => {
  beforeEach(() => {
    server.use(http.get("*/api/expenses/:id/", () => HttpResponse.json(partPaidVilla)));
  });

  it("carries every payment back with its OWN recorded day, and keeps the recorded total", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(partPaidVilla);
      }),
    );

    renderEditVilla();
    // Hydrated: the SUM FIELD carries the PRICE, not the €500 that is actually recorded.
    await waitFor(() =>
      expect(screen.getByLabelText("Цена брони")).toHaveValue("720.00"),
    );
    // …and the recorded payments are shown as a FACT, with no field to retype them in.
    expect(screen.getByText(/Уже внесено/)).toBeInTheDocument();

    // TOUCH NOTHING. Save.
    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    await user.type(screen.getByLabelText("Причина правки"), "проверка");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as {
      total: string;
      payments: { payer: number; amount: string; paid_on?: string }[];
      booking: { full_price: string };
    };

    // THE WHOLE POINT. A composite edit is a FULL REPLACE: without `PayerRow.paidOn` threaded
    // through hydrate → the reducer → `payerAmounts` → `toPayload`, both of these would come back
    // with no `paid_on` at all and the server would re-date them to the expense's own day —
    // silently collapsing «внёс Женя · 21.08 / внёс Толя · 25.08» into one date, with a green
    // suite and no error anywhere. If this assertion ever goes red, that is what broke.
    expect(sent.payments).toEqual([
      { payer: greek.PERSON_IDS.zhenya, amount: "216.00", paid_on: "2026-08-21" },
      { payer: greek.PERSON_IDS.tolya, amount: "284.00", paid_on: "2026-08-25" },
    ]);
    // The ledger keeps the €500 it recorded; the €720 stays the booking's price. The client never
    // added the two payments up to get there — it sent back the total the server gave it.
    expect(sent.total).toBe("500.00");
    expect(sent.booking.full_price).toBe("720.00");
  });

  it("keeps the booking when the edit only fixes the title", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.put("*/api/expenses/:id/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(partPaidVilla);
      }),
    );

    renderEditVilla();
    await waitFor(() => expect(screen.getByLabelText("Цена брони")).toHaveValue("720.00"));

    const title = screen.getByLabelText("Название расхода");
    await user.clear(title);
    await user.type(title, "Вилла");

    await user.click(screen.getAllByRole("button", { name: "Сохранить изменения" })[0]);
    await user.type(screen.getByLabelText("Причина правки"), "название");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as {
      title: string;
      booking: { check_in: string; check_out: string; address: string; deposit_amount: string };
    };
    expect(sent.title).toBe("Вилла");
    // `bookingActive` is true for an expense that ALREADY has a booking, whatever the disclosure
    // says — otherwise a title fix would quietly delete the dates, the address and the deposit.
    expect(sent.booking.check_in).toBe("2026-08-20");
    expect(sent.booking.check_out).toBe("2026-08-26");
    expect(sent.booking.address).toBe("Chania, Theotokopoulou 43");
    expect(sent.booking.deposit_amount).toBe("200.00");
  });
});
