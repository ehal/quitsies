"""Booking arithmetic: what a prepaid booking still owes, and how a stay divides into nights.

Ф6 adds one thing to the ledger that no earlier phase had: an expense whose RECORDED total is
deliberately smaller than the thing it buys. A €240 catamaran booked with a €50 deposit is €50 of
real money that has left someone's wallet and €190 that has not — and the whole product promise is
that balances answer "who owes whom" about MONEY THAT MOVED, never about an intention to pay.

So the split engine is untouched: the ``Expense.total`` of a booking IS the sum of its payments,
exactly as for every other bill, and ``split_expense`` divides that and only that. The full price
lives beside it on the booking record, and everything the screens say about it — the remaining
amount, the projected per-head share «после полной оплаты», the nights a stay lasts, the days left
until the deadline — is computed HERE, in the engine, and travels to the client as server strings.
None of it is ever summed into a balance.

Why these six functions and not a client-side subtraction:

* ``remaining_minor`` is a money subtraction, and the client is forbidden from doing money math
  (CLAUDE.md §5). It also has to be the place that REJECTS an over-payment, because a negative
  remainder rendered as «остаток −€10.00» would be the ledger quietly admitting it lost track.
* ``projected_per_head_minor`` answers «после полной оплаты · по €40.00» — the same per-head
  DISPLAY nominal ``per_head_nominal`` computes for a real component, applied to a price nobody has
  paid yet. It reuses that primitive rather than dividing again (one division primitive, CC-29).
* ``nights_between`` / ``per_night_minor`` turn «Заезд 20.08 / Выезд 26.08» into «6 ночей ·
  €120.00/ночь». Nights are a COUNT (no money), the per-night figure is money and so is a nominal.
* ``days_left`` feeds «осталось 4 дня» on the balances reminder. A calendar-day difference, not a
  duration: both ends are plain ``date`` values, so no timezone, no DST, no instant arithmetic.
* ``reminder_is_due`` decides whether a pinned chat message has reached its appointed moment and
  should surface as a banner on everyone's balances screen.

Everything is integer minor units + ``datetime.date`` — no ``Decimal`` division, no binary float
(CC-47b), no hardcoded scale (the caller converts through ``to_minor``/``from_minor``).
"""

from __future__ import annotations

from datetime import date, datetime

from domain.errors import (
    BOOKING_OVERPAID,
    NEGATIVE_TOTAL,
    STAY_DATES_INVALID,
    DomainValidationError,
)
from domain.split import per_head_nominal


def remaining_minor(full_price_minor: int, paid_minor: int) -> int:
    """What is still unpaid on a booking, in integer minor units.

    ``full_price - paid``, with both ends defended:

    * a negative ``full_price_minor`` or ``paid_minor`` is ``NEGATIVE_TOTAL`` — the same rejection
      ``split_expense`` makes, for the same reason (a negative price is not "a refund", it is a bad
      write that would invert every downstream reading);
    * ``paid > full_price`` is ``BOOKING_OVERPAID`` rather than a clamp to zero. Clamping would let
      a mistyped «внести остаток» silently record more money against a booking than the booking is
      worth, and the card would go on displaying a tidy «оплачено» over a total that no longer
      matches the price it claims to have paid.

    A booking paid EXACTLY in full returns ``0`` — that is the "no remainder left" reading the
    caller turns into ``status="paid"``, and it is deliberately not an error.
    """
    if full_price_minor < 0:
        raise DomainValidationError(
            NEGATIVE_TOTAL,
            f"a booking's full price must be >= 0 (got {full_price_minor})",
        )
    if paid_minor < 0:
        raise DomainValidationError(
            NEGATIVE_TOTAL,
            f"a booking's paid amount must be >= 0 (got {paid_minor})",
        )
    if paid_minor > full_price_minor:
        raise DomainValidationError(
            BOOKING_OVERPAID,
            f"a booking cannot be paid beyond its full price "
            f"(paid {paid_minor} > price {full_price_minor})",
        )
    return full_price_minor - paid_minor


def projected_per_head_minor(full_price_minor: int, members: int) -> int:
    """The per-head DISPLAY nominal the booking WOULD divide into once fully paid.

    «После полной оплаты · от €240.00 — по €40.00». This is the one number on the booking card
    that describes money nobody has spent yet, which is exactly why it is computed in the engine
    and labelled as a projection everywhere it is shown: it is never summed, never netted, and
    never reaches a balance.

    Delegates to :func:`domain.split.per_head_nominal` — the SAME primitive the real per-eater
    figure uses — so the projected line and the live line can never disagree about how a component
    divides. ``0`` when nobody shares it (the caller omits the line rather than quoting €0.00).
    """
    return per_head_nominal(full_price_minor, members)


def nights_between(check_in: date, check_out: date) -> int:
    """How many nights a stay covers — ``check_out - check_in`` in whole calendar days.

    A stay from the 20th to the 26th is SIX nights, not seven days: you sleep there on the 20th,
    21st, 22nd, 23rd, 24th and 25th, and leave on the morning of the 26th. That off-by-one is the
    whole reason this is a named function with tests instead of a subtraction at three call sites.

    Both ends are plain ``datetime.date`` values (calendar days, never instants), so the count is
    immune to timezones and DST, and it crosses month and year boundaries by construction.

    Raises:
        DomainValidationError: ``STAY_DATES_INVALID`` when ``check_out <= check_in``. Zero nights
            is not a stay, and a negative count would divide the price into a negative per-night
            figure.
    """
    nights = (check_out - check_in).days
    if nights <= 0:
        raise DomainValidationError(
            STAY_DATES_INVALID,
            f"check-out must be after check-in (got {check_in} -> {check_out}, {nights} nights)",
        )
    return nights


def per_night_minor(total_minor: int, nights: int) -> int:
    """The per-night DISPLAY nominal: «выходит €120.00/ночь».

    The same reading as a per-head share, over nights instead of people — so it goes through the
    same primitive rather than inventing a second division. Like every nominal it is display-only:
    a stay's shares come from ``split_expense`` over the people, never from this figure times
    anything.

    ``0`` for a zero/negative night count — the caller has already rejected such a stay via
    :func:`nights_between`, and returning 0 here keeps the primitive total rather than adding a
    second place that raises for the same fact.
    """
    return per_head_nominal(total_minor, nights)


def days_left(due: date, today: date) -> int:
    """Whole calendar days from ``today`` until ``due`` — «осталось 4 дня».

    Positive while the deadline is ahead, ``0`` on the day itself, NEGATIVE once it has passed. The
    sign is the point: an overdue booking must read «просрочено на 2 дня», and collapsing it to
    zero would let a deadline that slipped last week keep saying «сегодня» forever.

    Plain calendar-day subtraction on two ``date`` values — no instants, no timezone, no DST.
    """
    return (due - today).days


def reminder_is_due(pin_at: datetime, now: datetime) -> bool:
    """Has a pinned reminder's appointed moment arrived? — «напомнит всем 26.08 в 9:00».

    A pin is a message someone chose to resurface on a date, and it is shown as a banner on the
    balances screen from that moment ONWARDS, not only on the day itself. «Выезд до 15:00, ключи —
    в бокс у двери» that stops being shown at midnight on the 26th is a reminder that disappears
    exactly when it starts mattering; the pin stays until a person unpins it.

    Both arguments must be comparable ``datetime`` values — either both naive or both aware.
    Django hands this ``timezone.now()`` and a stored ``DateTimeField`` (both aware under
    ``USE_TZ=True``), so the comparison is well-defined at the one real call site; the engine takes
    them as given rather than inventing a timezone of its own (that is squarely a Django concern
    and this package is Django-free).
    """
    return pin_at <= now
