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
import { AddExpensePage } from "./AddExpensePage";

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
  const tile = await screen.findByRole("button", { name: new RegExp(name) });
  await user.click(tile);
}

/**
 * Set the single payer row's amount.
 *
 * Needed only on the NON-booking paths: the form mirrors the typed total into an untouched sole
 * payer row, but the mirror is off once the roster reseeds mid-entry, and the existing
 * happy-submit test sets it explicitly for exactly that reason.
 */
async function setPayerAmount(user: ReturnType<typeof userEvent.setup>, amount: string) {
  const field = screen.getByLabelText("Сумма плательщика");
  await user.clear(field);
  await user.type(field, amount);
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
    expect(screen.getByText("Кто платил?")).toBeVisible();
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
    // «Кто платил?» is hidden: «Кто внёс» in the block IS that question now.
    expect(screen.getByText("Кто платил?").closest("section")).not.toBeVisible();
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
    await user.type(screen.getByLabelText("Название (необязательно)"), "Катамаран");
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
    await waitFor(() => expect(screen.getByLabelText("Сумма плательщика")).toBeInTheDocument());
    await pickCategory(user, "Экскурсии");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await setPayerAmount(user, "240.00");
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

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
    await waitFor(() => expect(screen.getByLabelText("Сумма плательщика")).toBeInTheDocument());
    await pickCategory(user, "Жильё");
    await user.type(screen.getByLabelText("Сумма по чеку"), "240.00");
    await user.type(screen.getByLabelText("Адрес"), "Chania");
    // Switch away: the hidden block must not be submitted behind the user's back.
    await pickCategory(user, "Магазин");
    await setPayerAmount(user, "240.00");
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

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
    await user.click(screen.getAllByRole("button", { name: "Добавить расход" })[0]);

    expect(await screen.findByText("Выезд должен быть позже заезда.")).toBeInTheDocument();
    expect(posted).toBe(false);
  });
});
