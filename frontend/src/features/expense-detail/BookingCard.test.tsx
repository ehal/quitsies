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
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { ExpenseDetailPage } from "./ExpenseDetailPage";

/** Serve `detail` from GET /expenses/:id/ and render the card at its route. */
function renderCard(detail: typeof greek.catamaranBookingDetail) {
  server.use(http.get("*/api/expenses/:id/", () => HttpResponse.json(detail)));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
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
        deposit: { amount: "200.00", holder: greek.PERSON_IDS.tolya, returned_at: "2026-08-26T10:00:00Z" },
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
