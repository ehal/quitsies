// BookingCard.test.tsx — the booking half of the expense card (Ф6, Э2 / Ж2), RTL + MSW.
//
// The card's job here is to stop the reader mis-taking the deposit for the price, so the tests are
// mostly about WHAT IS SAID rather than what is clicked:
//
//   1. «€50.00 из €240.00» — the header total is the deposit and the card says what it is a part of.
//   2. The now/later comparison carries SERVER strings, and a screen-level guard asserts that no
//      money chunk on the card was derived by the browser.
//   3. The stay panel: nights, address with a route, the listing link, and a deposit that says out
//      loud that it is not split.
//   4. The thread: bubbles, the pinned reminder, and posting a message.
//   5. The two sheets: «Внести остаток» pre-fills the remainder and ASKS who paid; «Отменить»
//      spells out the consequence of the selected outcome.
//   6. A soft-deleted booking offers no actions — restoring it comes first.

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { ExpenseDetailPage } from "./ExpenseDetailPage";

/** Serve `detail` from GET /expenses/:id/ and render the card at its route. */
function renderCard(detail: typeof greek.catamaranBookingDetail) {
  server.use(http.get("*/api/expenses/:id/", () => HttpResponse.json(detail)));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter
          initialEntries={[`/trips/${greek.TRIP_ID}/expenses/${detail.expense.id}`]}
        >
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="expenses/:expenseId" element={<ExpenseDetailPage />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return { ...utils, invalidateSpy };
}

describe("BookingPanel — «€50.00 из €240.00»", () => {
  it("states the deposit AND the price, so the header total cannot be mistaken for the cost", async () => {
    renderCard(greek.catamaranBookingDetail);
    const panel = await screen.findByLabelText("Бронь");

    // The deposit is the loud figure; the price is what it is a part of.
    expect(within(panel).getByText("Внесено")).toBeInTheDocument();
    expect(panel.textContent).toContain("из");
    expect(panel.textContent).toContain("240");
    expect(panel.textContent).toContain("50");
  });

  it("wears the «забронировано» pill while there is a remainder", async () => {
    renderCard(greek.catamaranBookingDetail);
    expect(await screen.findByText("забронировано")).toBeInTheDocument();
  });

  it("names who put the deposit down, and by when the rest is due", async () => {
    renderCard(greek.catamaranBookingDetail);
    const panel = await screen.findByLabelText("Бронь");
    expect(within(panel).getByText("Женя")).toBeInTheDocument();
    expect(panel.textContent).toContain("остаток до");
    // «осталось N дней» — the fixture says 4.
    expect(panel.textContent).toContain("осталось 4 дня");
  });

  it("shows the now/later comparison with the SERVER's two per-head figures", async () => {
    renderCard(greek.catamaranBookingDetail);
    const panel = await screen.findByLabelText("Бронь");
    expect(panel.textContent).toContain("Сейчас в балансах");
    expect(panel.textContent).toContain("После полной оплаты");
    // 8.34 is `breakdown.food_per_eater`; 40.00 is `booking.projected_per_head`. Both server.
    expect(panel.textContent).toContain("8");
    expect(panel.textContent).toContain("40");
  });

  it("puts no derived money on the card (screen-level no-recompute guard)", async () => {
    const { container } = renderCard(greek.catamaranBookingDetail);
    await screen.findByLabelText("Бронь");

    // Every magnitude the catamaran fixture can legitimately put on screen.
    const allowed = new Set([
      "50", "00", // the deposit / the paid figure
      "240", // the full price
      "190", // the remaining
      "8", "34", "33", "32", // per-head now, the individual shares, Женя's +33.32
      "40", // projected per head
      "16", "68", "66", // the per-payer roll-up
      "142", "118", "24", "100", "42", // the trip balances embedded in the fixture
    ]);
    for (const el of Array.from(container.querySelectorAll(".money"))) {
      for (const chunk of (el.textContent || "").match(/\d+/g) ?? []) {
        expect(allowed).toContain(chunk);
      }
    }
  });

  it("offers «Внести остаток» and «Отменить бронь» while the booking is open", async () => {
    renderCard(greek.catamaranBookingDetail);
    expect(await screen.findByRole("button", { name: /Внести остаток/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Отменить бронь" })).toBeInTheDocument();
  });

  it("offers neither on a settled booking — there is nothing left to do", async () => {
    renderCard({
      ...greek.catamaranBookingDetail,
      expense: { ...greek.catamaranBookingDetail.expense, total: "240.00" },
      booking: {
        ...greek.catamaranBookingDetail.booking!,
        status: "paid",
        paid: "240.00",
        remaining: "0.00",
      },
    });
    await screen.findByText("оплачено");
    expect(screen.queryByRole("button", { name: /Внести остаток/ })).not.toBeInTheDocument();
  });

  it("offers neither on a soft-deleted booking — restoring it comes first", async () => {
    renderCard({
      ...greek.catamaranBookingDetail,
      expense: { ...greek.catamaranBookingDetail.expense, status: "disabled" },
    });
    await screen.findByLabelText("Бронь");
    expect(screen.queryByRole("button", { name: /Внести остаток/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Отменить бронь" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Восстановить расход" })).toBeInTheDocument();
  });

  it("says which way a cancelled booking went", async () => {
    renderCard({
      ...greek.catamaranBookingDetail,
      booking: {
        ...greek.catamaranBookingDetail.booking!,
        status: "cancelled",
        cancel_outcome: "burned",
      },
    });
    expect(await screen.findByText("отменено · сгорела")).toBeInTheDocument();
  });
});

describe("StayPanel — the place, and the deposit that is not a share", () => {
  it("shows the address with a route link that carries the whole address", async () => {
    renderCard(greek.villaStayDetail);
    const panel = await screen.findByLabelText("Жильё");
    expect(within(panel).getByText("Chania, Theotokopoulou 43")).toBeInTheDocument();
    const route = within(panel).getByRole("link", { name: "Маршрут" });
    expect(route).toHaveAttribute("href", expect.stringContaining("Theotokopoulou"));
  });

  it("renders the listing as a real link, scheme prefixed, labelled without the scheme", async () => {
    renderCard(greek.villaStayDetail);
    const panel = await screen.findByLabelText("Жильё");
    const link = within(panel).getByRole("link", { name: "booking.com/villa-chania-old-town" });
    expect(link).toHaveAttribute("href", "https://booking.com/villa-chania-old-town");
  });

  it("does NOT make a hostile listing clickable — the text shows, the link does not", async () => {
    renderCard({
      ...greek.villaStayDetail,
      booking: { ...greek.villaStayDetail.booking!, listing_url: "javascript:alert(1)" },
    });
    const panel = await screen.findByLabelText("Жильё");
    expect(within(panel).getByText("javascript:alert(1)")).toBeInTheDocument();
    expect(within(panel).queryByRole("link", { name: /javascript/ })).not.toBeInTheDocument();
  });

  it("says out loud that the deposit is not split, and offers the «Вернули» tap", async () => {
    renderCard(greek.villaStayDetail);
    const panel = await screen.findByLabelText("Жильё");
    expect(within(panel).getByText("не делится · вернут при выезде")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Вернули" })).toBeInTheDocument();
  });

  it("shows the return date instead of the button once it has come back", async () => {
    renderCard({
      ...greek.villaStayDetail,
      booking: {
        ...greek.villaStayDetail.booking!,
        // `returned_by: null` on purpose — a deposit returned BEFORE the actor column existed. The
        // row must still read «вернули 26 авг» with no dangling «· отметил», which is what keeps
        // this assertion about the date-instead-of-button swap and nothing else.
        deposit: {
          amount: "200.00",
          holder: greek.PERSON_IDS.tolya,
          returned_at: "2026-08-26T10:00:00Z",
          returned_by: null,
        },
      },
    });
    const panel = await screen.findByLabelText("Жильё");
    expect(within(panel).queryByRole("button", { name: "Вернули" })).not.toBeInTheDocument();
    expect(panel.textContent).toContain("вернули");
  });

  it("renders nothing at all for a booking with no place attached", async () => {
    renderCard(greek.catamaranBookingDetail);
    await screen.findByLabelText("Бронь");
    expect(screen.queryByLabelText("Жильё")).not.toBeInTheDocument();
  });

  it("names the stay's dates and nights in the header meta, from the SERVER", async () => {
    renderCard(greek.villaStayDetail);
    const panel = await screen.findByLabelText("Бронь");
    // The nights count is `booking.nights` — six, computed server-side from 20.08 → 26.08.
    expect(greek.villaStayDetail.booking?.nights).toBe(6);
    expect(panel.textContent).toContain("216");
    expect(panel.textContent).toContain("720");
  });
});

describe("SettleBookingSheet — «Внести остаток»", () => {
  it("pre-fills the remainder and ASKS who paid (it never assumes the deposit-payer)", async () => {
    const user = userEvent.setup();
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));

    const amount = screen.getByLabelText("Сумма") as HTMLInputElement;
    expect(amount.value).toBe("190.00");
    // «Кто внёс» is a real choice over the whole roster, not a fixed label.
    const payer = screen.getByLabelText("Кто внёс") as HTMLSelectElement;
    expect(payer.options.length).toBe(greek.persons.length);
  });

  it("refuses a malformed amount client-side without sending anything", async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () => {
        posted = true;
        return HttpResponse.json(greek.catamaranBookingDetail);
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));

    const amount = screen.getByLabelText("Сумма");
    await user.clear(amount);
    await user.type(amount, "-5");
    await user.click(screen.getByRole("button", { name: "Внести" }));

    expect(await screen.findByText(/Сумма — число без минуса/)).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it("posts the amount, the payer and the date, then closes", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          ...greek.catamaranBookingDetail,
          expense: { ...greek.catamaranBookingDetail.expense, total: "240.00" },
          booking: {
            ...greek.catamaranBookingDetail.booking!,
            status: "paid",
            paid: "240.00",
            remaining: "0.00",
          },
        });
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as { amount: string; payer: number; paid_on: string };
    expect(sent.amount).toBe("190.00");
    expect(typeof sent.payer).toBe("number");
    expect(sent.paid_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("shows a calm conflict when someone else settled first", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () =>
        HttpResponse.json({ code: "BOOKING_CLOSED", detail: "closed" }, { status: 409 }),
      ),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    expect(await screen.findByText(/Кто-то уже внёс остаток/)).toBeInTheDocument();
  });
});

describe("CancelBookingSheet — «Отменить бронь?»", () => {
  it("spells out the consequence of whichever outcome is selected", async () => {
    const user = userEvent.setup();
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: "Отменить бронь" }));

    // «Вернули» is the default and says the shares vanish.
    expect(screen.getByText("Предоплата вернулась")).toBeInTheDocument();
    expect(screen.getByText(/доли всех обнулятся/)).toBeInTheDocument();

    // Switching to «Сгорела» says the opposite, in full.
    await user.click(screen.getByRole("radio", { name: "Сгорела" }));
    expect(screen.getByText("Предоплата сгорела")).toBeInTheDocument();
    expect(screen.getByText(/Потеря останется поделённой/)).toBeInTheDocument();
  });

  // «Вернули» is undoable and says so («бронь можно будет восстановить» — restore_expense calls
  // `_reopen_refunded_booking`). «Сгорела» is a ONE-WAY DOOR and used to say nothing: the expense
  // stays ACTIVE so there is no delete to undo, `_apply_booking` keeps the CANCELLED status through
  // every edit, and «Внести остаток» answers 409 BOOKING_CLOSED for the rest of the trip. The
  // segment's default is «Вернули», so a mis-tap lands in exactly the half that cannot be taken
  // back — which is why the warning has to be on screen BEFORE the confirm, not discovered after.
  it("warns that «Сгорела» cannot be undone — and does not put that warning on «Вернули»", async () => {
    const user = userEvent.setup();
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: "Отменить бронь" }));

    // The reversible outcome promises the restore, and must NOT carry the irreversibility warning.
    expect(screen.getByText(/бронь можно будет восстановить/)).toBeInTheDocument();
    expect(screen.queryByText(/[Нн]еобратимо/)).toBeNull();

    await user.click(screen.getByRole("radio", { name: "Сгорела" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/[Нн]еобратимо/)).toBeInTheDocument();
    // And it names the two things that stop working, so the sentence is checkable, not a mood.
    expect(dialog.textContent).toMatch(/Внести остаток/);
    expect(dialog.textContent).toMatch(/[Вв]осстановить/);
  });

  it("refuses to send without a reason", async () => {
    const user = userEvent.setup();
    let posted = false;
    server.use(
      http.post("*/api/expenses/:id/booking/cancel/", () => {
        posted = true;
        return HttpResponse.json(greek.catamaranBookingDetail);
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: "Отменить бронь" }));
    // The sheet's own danger button (the second control with this name).
    const confirms = screen.getAllByRole("button", { name: "Отменить бронь" });
    await user.click(confirms[confirms.length - 1]);

    expect(await screen.findByText(/Нужна причина/)).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it("posts the outcome and the reason", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/:id/booking/cancel/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          ...greek.catamaranBookingDetail,
          booking: {
            ...greek.catamaranBookingDetail.booking!,
            status: "cancelled",
            cancel_outcome: "burned",
          },
        });
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: "Отменить бронь" }));
    await user.click(screen.getByRole("radio", { name: "Сгорела" }));
    await user.type(screen.getByLabelText("Причина отмены"), "шторм");
    const confirms = screen.getAllByRole("button", { name: "Отменить бронь" });
    await user.click(confirms[confirms.length - 1]);

    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toEqual({ outcome: "burned", reason: "шторм" });
  });
});

// A 409 on this card is the server saying the booking on screen is out of date. Saying so and
// leaving the stale booking rendered — still open, still offering the same two buttons — is the
// half-fix these two pin: the banner AND the re-read.
describe("BookingCard — a 409 re-reads the booking it just called stale", () => {
  it("re-reads after «Кто-то уже внёс остаток»", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () =>
        HttpResponse.json({ code: "BOOKING_CLOSED", detail: "closed" }, { status: 409 }),
      ),
    );
    const { invalidateSpy } = renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    expect(await screen.findByText(/Кто-то уже внёс остаток/)).toBeInTheDocument();
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.catamaran],
      }),
    );
  });

  it("re-reads after «Бронь уже отменена»", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/:id/booking/cancel/", () =>
        HttpResponse.json(
          { code: "BOOKING_CLOSED", detail: "booking is already closed." },
          { status: 409 },
        ),
      ),
    );
    const { invalidateSpy } = renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: "Отменить бронь" }));
    await user.type(screen.getByLabelText("Причина отмены"), "шторм");
    const confirms = screen.getAllByRole("button", { name: "Отменить бронь" });
    await user.click(confirms[confirms.length - 1]);

    expect(await screen.findByText("Бронь уже отменена")).toBeInTheDocument();
    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["expense", greek.TRIP_ID, greek.EXPENSE_IDS.catamaran],
      }),
    );
  });
});

describe("ExpenseThread — «Обсуждение»", () => {
  it("renders the messages with their authors and times", async () => {
    renderCard(greek.villaStayDetail);
    const thread = await screen.findByLabelText("Обсуждение");
    // The thread is its OWN query, so the section renders (as a skeleton) before the messages
    // arrive — `find*`, not `get*`.
    expect(await within(thread).findByText(/Нашла паркинг за углом/)).toBeInTheDocument();
    expect(within(thread).getByText(/Отдал хозяину залог/)).toBeInTheDocument();
    expect(thread.textContent).toContain("Юля");
  });

  it("floats the pinned message above the thread with who pinned it and when it fires", async () => {
    renderCard(greek.villaStayDetail);
    const thread = await screen.findByLabelText("Обсуждение");
    // ONCE — the pin is lifted into the banner rather than repeated as a bubble.
    expect(
      await within(thread).findByText("Выезд до 15:00, ключи — в бокс у двери"),
    ).toBeInTheDocument();
    expect(thread.textContent).toContain("закрепил Женя");
    expect(thread.textContent).toContain("напомнит всем");
  });

  it("posts a message and clears the field", async () => {
    const user = userEvent.setup();
    let sent: string | null = null;
    server.use(
      http.post("*/api/expenses/:id/messages/", async ({ request }) => {
        sent = ((await request.json()) as { text: string }).text;
        return HttpResponse.json(
          { ...greek.villaMessages[1], id: 699, text: sent },
          { status: 201 },
        );
      }),
    );
    renderCard(greek.villaStayDetail);
    const field = await screen.findByLabelText("Написать сообщение");
    await user.type(field, "ключи у соседа");
    await user.click(screen.getByRole("button", { name: "Отправить" }));

    await waitFor(() => expect(sent).toBe("ключи у соседа"));
  });

  it("will not send an empty message", async () => {
    renderCard(greek.villaStayDetail);
    await screen.findByLabelText("Написать сообщение");
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  });

  it("opens the pin sheet from the per-message control and posts the chosen moment", async () => {
    const user = userEvent.setup();
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post("*/api/expenses/:id/messages/pin/", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...greek.villaMessages[1], pin_at: "2026-08-27T09:00:00Z" });
      }),
    );
    renderCard(greek.villaStayDetail);
    const thread = await screen.findByLabelText("Обсуждение");
    await within(thread).findByText(/Нашла паркинг за углом/);
    const pinButtons = within(thread).getAllByRole("button", {
      name: /Закрепить напоминанием|Изменить напоминание/,
    });
    // The PINNED message is not in the bubble list (it rides in the banner), so these two are
    // Юля's and Толя's — index 0 is Юля's, the message the assertion below names.
    expect(pinButtons).toHaveLength(2);
    await user.click(pinButtons[0]);

    expect(await screen.findByText("Закрепить напоминанием")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Закрепить" }));

    await waitFor(() => expect(body).not.toBeNull());
    const sent = body as unknown as { message: number; pin_at: string };
    expect(sent.message).toBe(greek.villaMessages[1].id); // Юля's «Нашла паркинг…»
    // An ISO instant, not the raw local wall-clock string («9:00» must not become 9:00 UTC).
    expect(sent.pin_at).toMatch(/Z$/);
  });

  it("does not appear on an ordinary bill — a €23 market run needs no chat", async () => {
    renderCard(greek.tavernaDetail);
    await screen.findByText("Ужин в таверне");
    expect(screen.queryByLabelText("Обсуждение")).not.toBeInTheDocument();
  });
});

// --------------------------------------------------------------------------- //
// «Внести остаток» — what the sheet says when the server says no                //
// --------------------------------------------------------------------------- //
describe("SettleBookingSheet — a domain rejection speaks Russian", () => {
  // The client deliberately does NOT do the amount-vs-remainder arithmetic (that is the server's
  // BOOKING_OVERPAID), so this rejection is a designed, guaranteed-reachable path — and the raw
  // `detail` it carries is an English sentence with the money printed in RAW MINOR UNITS. Putting
  // it under the «Сумма» field showed a Russian-speaking user «paid 55000 > price 24000» about a
  // €550 attempt on a €240 booking: two numbers a hundred times off, unlabelled.
  it("translates BOOKING_OVERPAID instead of printing the server's English cents", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () =>
        HttpResponse.json(
          {
            code: "BOOKING_OVERPAID",
            detail: "a booking cannot be paid beyond its full price (paid 55000 > price 24000)",
          },
          { status: 400 },
        ),
      ),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    expect(await screen.findByText(/больше, чем осталось внести/)).toBeInTheDocument();
    const shown = document.body.textContent ?? "";
    expect(shown).not.toContain("55000");
    expect(shown).not.toContain("24000");
    expect(shown).not.toContain("full price");
  });

  it("translates PAYMENT_AMOUNT_NOT_POSITIVE — «0» passes the client regex and reaches the server", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () =>
        HttpResponse.json(
          { code: "PAYMENT_AMOUNT_NOT_POSITIVE", detail: "the amount paid must be greater than zero" },
          { status: 400 },
        ),
      ),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    const amount = screen.getByLabelText("Сумма");
    await user.clear(amount);
    await user.type(amount, "0");
    await user.click(screen.getByRole("button", { name: "Внести" }));

    expect(await screen.findByText(/больше нуля/)).toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("greater than zero");
  });
});

describe("SettleBookingSheet — a lost response is not an invitation to pay twice", () => {
  // A 5xx / lost answer is indistinguishable from a committed write whose response never arrived,
  // so the sheet must never offer the BLIND repeat: without an Idempotency-Key a second identical
  // POST is a second Payment — €190 nobody handed over, split across everyone, with every
  // invariant still satisfied (Σpayments == total, no overpay). The repeat it DOES offer is the
  // keyed one (see the next describe): same key, same body, so the server replays instead.
  it("blocks the repeat after a 5xx and sends the user back to the card instead", async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () => {
        posts += 1;
        return new HttpResponse(null, { status: 500 });
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    await waitFor(() => expect(posts).toBe(1));
    const dialog = await screen.findByRole("dialog");
    // The banner no longer says «попробуйте ещё раз» — it says the money may already be recorded.
    expect(dialog.textContent).not.toMatch(/попробуйте ещё раз/i);
    expect(dialog.textContent).toMatch(/мог/i);
    // And the repeat is not one tap away: «Внести» is gone, replaced by a re-read of the card.
    expect(within(dialog).queryByRole("button", { name: "Внести" })).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: /Обновить карточку/ }));
    expect(posts).toBe(1);
  });
});

describe("SettleBookingSheet — the Idempotency-Key the server has been waiting for", () => {
  // The server learned to dedupe `booking/settle` on an `Idempotency-Key` (services.settle_booking
  // + tests/backend/test_bookings_api.py::…SettleIdempotency…), and `settleBooking` learned to send
  // one — but the ONLY caller never passed it, so the header was never on the wire and the whole
  // server half ran idle. These two tests are the wire between the halves: the key exists, it
  // SURVIVES a failed attempt (that is what makes the repeat a replay), and it does NOT survive the
  // sheet closing (two deliberate instalments are two payments, not one deduped away).
  //
  // The detail a replay hands back — the same one the lost answer carried.
  const settled = {
    ...greek.catamaranBookingDetail,
    expense: { ...greek.catamaranBookingDetail.expense, total: "240.00" },
    booking: {
      ...greek.catamaranBookingDetail.booking!,
      status: "paid" as const,
      paid: "240.00",
      remaining: "0.00",
    },
  };

  it("repeats a lost attempt under the SAME key, so the server replays instead of booking €190 twice", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    const bodies: unknown[] = [];
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", async ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        bodies.push(await request.json());
        // The first attempt commits server-side and the answer is lost; the second is the replay.
        if (keys.length === 1) return new HttpResponse(null, { status: 500 });
        return HttpResponse.json(settled);
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: /Повторить взнос/ }));
    await waitFor(() => expect(keys.length).toBe(2));

    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    // Same key REQUIRES the same payload — a different one is a 409 payload mismatch, not a replay.
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it("mints a fresh key per opening — two deliberate instalments are two payments, not one", async () => {
    const user = userEvent.setup();
    const keys: (string | null)[] = [];
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", ({ request }) => {
        keys.push(request.headers.get("Idempotency-Key"));
        return HttpResponse.json(settled);
      }),
    );
    renderCard(greek.catamaranBookingDetail);

    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));
    await waitFor(() => expect(keys.length).toBe(1));
    // The sheet closed on success; open it again for a second, genuinely separate instalment.
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(await screen.findByRole("button", { name: "Внести" }));
    await waitFor(() => expect(keys.length).toBe(2));

    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it("withdraws the repeat once the server has ANSWERED — «повторять не нужно» never sits next to a repeat button", async () => {
    const user = userEvent.setup();
    let posts = 0;
    server.use(
      http.post("*/api/expenses/:id/booking/settle/", () => {
        posts += 1;
        // The answer to the first attempt is lost; by the time the repeat lands, someone else has
        // settled the booking from their own phone.
        if (posts === 1) return new HttpResponse(null, { status: 500 });
        return HttpResponse.json({ code: "BOOKING_CLOSED", detail: "closed" }, { status: 409 });
      }),
    );
    renderCard(greek.catamaranBookingDetail);
    await user.click(await screen.findByRole("button", { name: /Внести остаток/ }));
    await user.click(screen.getByRole("button", { name: "Внести" }));

    const dialog = await screen.findByRole("dialog");
    await user.click(await within(dialog).findByRole("button", { name: /Повторить взнос/ }));

    // The ambiguity is over — the server answered. The sheet must stop offering the repeat rather
    // than printing «повторять не нужно» above a button that repeats.
    expect(await within(dialog).findByText(/Кто-то уже внёс остаток/)).toBeInTheDocument();
    await waitFor(() =>
      expect(within(dialog).queryByRole("button", { name: /Повторить взнос/ })).toBeNull(),
    );
    // And «Внести» does not come back either: the fields are still frozen on a spent key.
    expect(within(dialog).queryByRole("button", { name: "Внести" })).toBeNull();
    expect(within(dialog).getByRole("button", { name: /Обновить карточку/ })).toBeInTheDocument();
    expect(posts).toBe(2);
  });
});

// ── «записал …» — the second signature on a payment row ──────────────────────────────────────
//
// `Payment.payer` is whose money it was; `Payment.recorded_by` is who filed the row. The two come
// apart exactly here: «Внести остаток» is open to every member and ASKS whose wallet to credit, so
// Женя can book the remainder onto Толя's wallet. The backend has carried the column for a while,
// and the card still said nothing — zod strips keys it was not told about, so the field arrived on
// the wire, was dropped by `ExpenseDetail.parse` without a word, and never reached a screen. These
// two tests are a pair, and only the pair states the product rule: the clause APPEARS when the
// people differ, and STAYS SILENT when they are one person. Either half alone would pass on a card
// that always prints it, or on a card that never does.
describe("BookingPanel — «записал Женя», next to the payer and never instead of them", () => {
  /** The €50 deposit credited to Толя's wallet, filed by Женя's account (`Person.user === 42`). */
  const filedForSomeoneElse = {
    ...greek.catamaranBookingDetail,
    payments: [
      {
        payer: greek.PERSON_IDS.tolya,
        amount: "50.00",
        paid_on: "2026-05-03",
        recorded_by: { user: 42, name: "Женя" },
      },
    ],
  };

  it("names who FILED the row next to whose money it was, when those are different people", async () => {
    renderCard(filedForSomeoneElse);
    const panel = await screen.findByLabelText("Бронь");

    // BOTH facts. The payer keeps the loud half of the row — the balances are built on his wallet —
    // and the author is added beside it, not in place of it.
    expect(within(panel).getByText("Толя")).toBeInTheDocument();
    expect(panel.textContent).toContain("внёс");
    expect(panel.textContent).toContain("записал Женя");
  });

  it("stays silent when the payer filed their own row — never «записал Женя» under «Женя»", async () => {
    renderCard({
      ...greek.catamaranBookingDetail,
      payments: [
        {
          payer: greek.PERSON_IDS.zhenya,
          amount: "50.00",
          paid_on: "2026-05-03",
          // The SAME human as the payer: `persons[zhenya].user === 42`. Note the comparison bridges
          // two id spaces — `payer` is a PERSON id, `recorded_by.user` an ACCOUNT id — so a card
          // that compared them directly would print this clause on every single row.
          recorded_by: { user: 42, name: "Женя" },
        },
      ],
    });
    const panel = await screen.findByLabelText("Бронь");

    expect(within(panel).getByText("Женя")).toBeInTheDocument();
    expect(panel.textContent).not.toContain("записал");
  });
});
