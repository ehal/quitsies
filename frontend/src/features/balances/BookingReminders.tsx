// BookingReminders.tsx — the two banners the balances screen owes a group with open bookings
// (Ф6, Э3 / Ж2).
//
// «Невнесённый остаток виден там, где смотрят деньги» — that sentence from the mockup is the whole
// justification. A booking's remainder is not a balance (nobody owes it to anybody yet), so it can
// never appear in the ledger below; but it IS money the group has to find before a date, and the
// balances screen is the one place people look when they think about trip money.
//
// ONE booking gets the full banner: what is left, by when, how far along, how many days. SEVERAL
// collapse into a single line — «2 брони ждут остатка — €340» — because a stack of four amber
// banners above the actual balances turns the screen into a notification centre and buries the
// answer it exists to give. The collapsed line's total is a SERVER string (`outstanding_total`):
// adding up the remainders client-side to render it would be exactly the money math the SPA bans.
//
// PINS GET THE SAME TREATMENT, for the same reason. A pin whose day has come is somebody's
// deliberate «напомнить всем», so one of them is shown in full — but a pin is shown «от того
// момента и ДАЛЬШЕ, пока его не снимут» (domain/booking.reminder_is_due), and there is one per
// expense: nothing on the server bounds how many are due at once, and this used to map the whole
// array unconditionally. A trip that pins a note on each of its bookings would push the balances
// themselves below the fold — the exact failure the collapsed booking line exists to prevent.
// The one kept open is the LAST row, i.e. the one whose moment came most recently: the server
// orders pins by `pin_at` ascending, and a reminder that surfaced today outranks one that
// surfaced three weeks ago and was never unpinned.

import { useNavigate } from "react-router-dom";

import { Banner, Button, Money } from "../../components";
import { deadlineWords, formatDayCompact } from "../../lib/dates";
import { pluralRu } from "../../lib/plural";
import type { RemindersT } from "../../api/dto";

export interface BookingRemindersProps {
  reminders: RemindersT;
  tripId: number;
  currency: string;
  minorUnits: number;
}

export function BookingReminders({
  reminders,
  tripId,
  currency,
  minorUnits,
}: BookingRemindersProps) {
  const navigate = useNavigate();
  const { bookings, pins } = reminders;
  if (bookings.length === 0 && pins.length === 0) return null;

  const single = bookings.length === 1 ? bookings[0] : null;
  // The pin kept in full — see the header note on why it is the last row and not the first.
  const newestPin = pins.length > 0 ? pins[pins.length - 1] : null;

  return (
    <>
      {single ? (
        <Banner
          kind="info"
          title={
            <>
              Бронь «{single.title || single.category_name}»: остаток{" "}
              <Money value={single.remaining} currency={currency} minorUnits={minorUnits} />
              {single.due_date ? ` до ${formatDayCompact(single.due_date)}` : ""}
            </>
          }
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/expenses/${single.expense}`)}
            >
              Внести
            </Button>
          }
        >
          {/* Amounts go through <Money> even inside a sentence — a bare server string renders as
              «50.00», and the one screen where a number without its currency is acceptable is
              nowhere. */}
          внесено <Money value={single.paid} currency={currency} minorUnits={minorUnits} /> из{" "}
          <Money value={single.full_price} currency={currency} minorUnits={minorUnits} />
          {deadlineWords(single.days_left) ? ` · ${deadlineWords(single.days_left)}` : ""}
          {" · в балансах пока только предоплата"}
        </Banner>
      ) : null}

      {bookings.length > 1 ? (
        <Banner
          kind="info"
          title={
            <>
              {bookings.length} {pluralRu(bookings.length, "бронь", "брони", "броней")} ждут
              остатка —{" "}
              <Money
                value={reminders.outstanding_total}
                currency={currency}
                minorUnits={minorUnits}
              />
            </>
          }
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/history`)}
            >
              Показать
            </Button>
          }
        >
          В балансах пока только внесённое. Откройте историю, чтобы внести остаток по любой из них.
        </Banner>
      ) : null}

      {newestPin ? (
        <Banner
          kind="info"
          title={newestPin.text}
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/expenses/${newestPin.expense}`)}
            >
              Открыть
            </Button>
          }
        >
          {[newestPin.expense_title, newestPin.pinned_by ? `закрепил ${newestPin.pinned_by}` : null]
            .filter(Boolean)
            .join(" · ")}
        </Banner>
      ) : null}

      {pins.length > 1 ? (
        <Banner
          kind="info"
          title={`Ещё ${pins.length - 1} ${pluralRu(
            pins.length - 1,
            "напоминание",
            "напоминания",
            "напоминаний",
          )}`}
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/history`)}
            >
              Показать
            </Button>
          }
        >
          Они закреплены на карточках расходов — откройте историю, чтобы прочитать их.
        </Banner>
      ) : null}
    </>
  );
}

export default BookingReminders;
