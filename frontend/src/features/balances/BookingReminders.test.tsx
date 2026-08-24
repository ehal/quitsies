// BookingReminders.test.tsx — the booking banners on the balances screen (Ф6, Э3).
//
// Two behaviours worth pinning, and they pull in opposite directions:
//
//   ONE open booking gets the FULL banner — the amount, the date, how far along, how many days —
//   because that is a specific thing one person can go and do something about.
//   SEVERAL collapse into a single line with a SERVER-computed total, because a stack of amber
//   banners above the actual balances turns the home screen into a notification centre and buries
//   the answer it exists to give.
//
// Pins are bounded the same way and for the same reason — one open, the rest counted on one line —
// because nothing on the server limits how many are due at once.
//
// Everything else here is the same no-recompute rule the rest of the SPA lives under: the collapsed
// total is `outstanding_total` off the wire, never a sum of the rows.

import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "../../test/handlers";
import * as greek from "../../test/fixtures/greek-trip";
import { SessionProvider } from "../../app/SessionProvider";
import { ActiveTripProvider } from "../../app/ActiveTripProvider";
import { BalancesPage } from "./BalancesPage";
import type { RemindersT } from "../../api/dto";

function renderBalances(reminders: RemindersT) {
  server.use(http.get("*/api/trips/:id/reminders/", () => HttpResponse.json(reminders)));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/balances`]}>
          <Routes>
            <Route
              path="/trips/:tripId/*"
              element={
                <ActiveTripProvider>
                  <Routes>
                    <Route path="balances" element={<BalancesPage />} />
                  </Routes>
                </ActiveTripProvider>
              }
            />
            <Route path="/trips/:tripId/history" element={<div>HISTORY</div>} />
          </Routes>
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
}

describe("BookingReminders — one open booking", () => {
  it("names the booking, the remainder and the deadline", async () => {
    renderBalances(greek.reminders);
    const banner = await screen.findByText(/Бронь «Катамаран»/);
    expect(banner.textContent).toContain("остаток");
    expect(banner.textContent).toContain("190");
  });

  it("says how far along it is and how long is left", async () => {
    renderBalances(greek.reminders);
    await screen.findByText(/Бронь «Катамаран»/);
    const body = screen.getByText(/в балансах пока только предоплата/);
    expect(body.textContent).toContain("внесено");
    expect(body.textContent).toContain("50");
    expect(body.textContent).toContain("240");
    expect(body.textContent).toContain("осталось 4 дня");
  });

  it("offers «Внести», which goes to the booking's own card", async () => {
    renderBalances(greek.reminders);
    expect(await screen.findByRole("button", { name: "Внести" })).toBeInTheDocument();
  });

  it("says «просрочено» rather than «осталось» once the deadline has passed", async () => {
    renderBalances({
      ...greek.reminders,
      bookings: [{ ...greek.reminders.bookings[0], days_left: -2 }],
    });
    await screen.findByText(/Бронь «Катамаран»/);
    expect(screen.getByText(/просрочено на 2 дня/)).toBeInTheDocument();
  });

  it("says «сегодня последний день» on the day itself", async () => {
    renderBalances({
      ...greek.reminders,
      bookings: [{ ...greek.reminders.bookings[0], days_left: 0 }],
    });
    await screen.findByText(/Бронь «Катамаран»/);
    expect(screen.getByText(/сегодня последний день/)).toBeInTheDocument();
  });
});

describe("BookingReminders — several open bookings", () => {
  it("collapses into ONE line carrying the SERVER's total", async () => {
    renderBalances(greek.remindersTwoBookings);
    const line = await screen.findByText(/ждут остатка/);
    expect(line.textContent).toContain("2");
    // 694.00 = outstanding_total off the wire — NOT 190 + 504 added up in the browser.
    expect(line.textContent).toContain("694");
    // …and the individual bookings are NOT each given their own banner.
    expect(screen.queryByText(/Бронь «Катамаран»/)).not.toBeInTheDocument();
  });

  it("adds no money the fixture did not send (no-recompute guard)", async () => {
    const { container } = renderBalances(greek.remindersTwoBookings);
    await screen.findByText(/ждут остатка/);
    const allowed = new Set([
      "694", "00", // outstanding_total
      "142", "50", "24", "118", "100", "42", "18", // the balances fixture (per_payer + edges)
    ]);
    for (const el of Array.from(container.querySelectorAll(".money"))) {
      for (const chunk of (el.textContent || "").match(/\d+/g) ?? []) {
        expect(allowed).toContain(chunk);
      }
    }
  });
});

describe("BookingReminders — pinned reminders", () => {
  it("shows a due pin as its own banner, naming who pinned it", async () => {
    renderBalances(greek.remindersTwoBookings);
    expect(
      await screen.findByText("Выезд до 15:00, ключи — в бокс у двери"),
    ).toBeInTheDocument();
    expect(screen.getByText(/закрепил Женя/)).toBeInTheDocument();
  });

  it("is not collapsed with the bookings — a pin is somebody's deliberate «напомнить всем»", async () => {
    renderBalances(greek.remindersTwoBookings);
    await screen.findByText(/ждут остатка/);
    expect(screen.getByText("Выезд до 15:00, ключи — в бокс у двери")).toBeInTheDocument();
  });

  // A pin stays due «от того момента и ДАЛЬШЕ, пока его не снимут» (domain/booking.reminder_is_due)
  // and there is one per expense, so a trip that pins a note on each of its bookings has as many
  // due pins as it has bookings — with nothing on the server capping the array. Mapped
  // unconditionally, that turns the screen that answers «кто кому должен» into a feed and pushes
  // the answer below the fold.
  it("keeps ONE pin open and collapses the rest into a single line", async () => {
    const base = greek.remindersTwoBookings.pins[0];
    renderBalances({
      ...greek.remindersTwoBookings,
      pins: [
        { ...base, message: 601, text: "Мусор выносят по вторникам", pin_at: "2026-08-18T09:00:00Z" },
        { ...base, message: 602, text: "Залог вернут наличными", pin_at: "2026-08-22T09:00:00Z" },
        { ...base, message: 603, text: "Выезд до 15:00, ключи — в бокс у двери", pin_at: "2026-08-26T09:00:00Z" },
      ],
    });

    // The one whose moment came LAST is the one worth the room (server order is `pin_at` asc).
    expect(
      await screen.findByText("Выезд до 15:00, ключи — в бокс у двери"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Мусор выносят по вторникам")).toBeNull();
    expect(screen.queryByText("Залог вернут наличными")).toBeNull();

    // …and the other two are accounted for, not silently dropped.
    expect(screen.getByText("Ещё 2 напоминания")).toBeInTheDocument();
  });

  it("counts the collapsed pins in the right Russian form", async () => {
    const base = greek.remindersTwoBookings.pins[0];
    renderBalances({
      ...greek.remindersTwoBookings,
      pins: [
        { ...base, message: 601, text: "Мусор выносят по вторникам" },
        { ...base, message: 602, text: "Выезд до 15:00, ключи — в бокс у двери" },
      ],
    });

    expect(await screen.findByText("Ещё 1 напоминание")).toBeInTheDocument();
  });

  it("shows no collapsed line when there is only one pin", async () => {
    renderBalances(greek.remindersTwoBookings);
    await screen.findByText("Выезд до 15:00, ключи — в бокс у двери");
    expect(screen.queryByText(/Ещё \d+ напоминани/)).toBeNull();
  });
});

describe("BookingReminders — nothing outstanding", () => {
  it("renders no banner at all, and the balances read exactly as before", async () => {
    renderBalances(greek.remindersNone);
    await screen.findByLabelText(/вам должны 142/);
    expect(screen.queryByText(/ждут остатка/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Бронь «/)).not.toBeInTheDocument();
  });

  it("a FAILED reminders fetch costs the banner, never the balances", async () => {
    server.use(
      http.get("*/api/trips/:id/reminders/", () => new HttpResponse(null, { status: 500 })),
    );
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <SessionProvider>
          <MemoryRouter initialEntries={[`/trips/${greek.TRIP_ID}/balances`]}>
            <Routes>
              <Route
                path="/trips/:tripId/*"
                element={
                  <ActiveTripProvider>
                    <Routes>
                      <Route path="balances" element={<BalancesPage />} />
                    </Routes>
                  </ActiveTripProvider>
                }
              />
            </Routes>
          </MemoryRouter>
        </SessionProvider>
      </QueryClientProvider>,
    );
    // The screen that answers «кто кому должен» renders in full.
    expect(await screen.findByLabelText(/вам должны 142/)).toBeInTheDocument();
    expect(screen.queryByText(/ждут остатка/)).not.toBeInTheDocument();
  });
});
