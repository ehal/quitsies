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
// The pinned-reminder banners are separate and unconditional — a pin whose day has come is
// somebody's deliberate «напомнить всем», and collapsing those would defeat the point.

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

      {pins.map((pin) => (
        <Banner
          key={pin.message}
          kind="info"
          title={pin.text}
          action={
            <Button
              as="button"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/trips/${tripId}/expenses/${pin.expense}`)}
            >
              Открыть
            </Button>
          }
        >
          {[pin.expense_title, pin.pinned_by ? `закрепил ${pin.pinned_by}` : null]
            .filter(Boolean)
            .join(" · ")}
        </Banner>
      ))}
    </>
  );
}

export default BookingReminders;
