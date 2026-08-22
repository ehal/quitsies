"""Ф6 booking arithmetic — the remainder, the projection, the nights, and the two calendars.

The phase brief names four things that MUST be proven on pure logic:

  * shares from the payments (partial / full payment, and the recompute between them),
  * a burned deposit's loss distribution and a refund's reversal,
  * nights from dates (boundaries, one night, a month change) and «осталось N дней»,
  * a pin's active reminder on a date.

The first two are ledger-level facts that live in ``split_expense`` + the soft-delete path and are
proven in ``tests/backend/test_bookings_api.py`` (they need an Expense with rows); this module owns
the third and fourth, plus the two money readings that only a booking has: what is still owed, and
what the bill WOULD divide into once it is paid in full.
"""

from datetime import date, datetime, timedelta, timezone

import pytest

from domain import (
    BOOKING_OVERPAID,
    NEGATIVE_TOTAL,
    STAY_DATES_INVALID,
    DomainValidationError,
    days_left,
    nights_between,
    per_head_nominal,
    per_night_minor,
    projected_per_head_minor,
    reminder_is_due,
    remaining_minor,
)


# --------------------------------------------------------------------------- #
# remaining_minor — the €240/€50 booking's «остаток €190.00».
# --------------------------------------------------------------------------- #
class TestRemainingMinor:
    def test_the_brief_case(self):
        """€240 booked with a €50 deposit leaves €190 (the Э1/Э2 headline figure)."""
        assert remaining_minor(24000, 5000) == 19000

    def test_paid_in_full_is_zero_not_an_error(self):
        """Exactly paid == no remainder — this is the ``status="paid"`` reading, not a rejection."""
        assert remaining_minor(24000, 24000) == 0

    def test_nothing_paid_yet_is_the_whole_price(self):
        assert remaining_minor(24000, 0) == 24000

    def test_zero_price_zero_paid(self):
        """A comped booking (€0.00) is degenerate but legal — it owes nothing."""
        assert remaining_minor(0, 0) == 0

    def test_overpayment_is_rejected_not_clamped(self):
        """Paying past the price is BOOKING_OVERPAID — a clamp would hide a mistyped amount."""
        with pytest.raises(DomainValidationError) as exc:
            remaining_minor(24000, 24001)
        assert exc.value.code == BOOKING_OVERPAID

    def test_negative_price_is_rejected(self):
        with pytest.raises(DomainValidationError) as exc:
            remaining_minor(-1, 0)
        assert exc.value.code == NEGATIVE_TOTAL

    def test_negative_paid_is_rejected(self):
        with pytest.raises(DomainValidationError) as exc:
            remaining_minor(24000, -1)
        assert exc.value.code == NEGATIVE_TOTAL


# --------------------------------------------------------------------------- #
# projected_per_head_minor — «После полной оплаты · по €40.00».
# --------------------------------------------------------------------------- #
class TestProjectedPerHead:
    def test_the_brief_case_divides_evenly(self):
        """€240 over the trip's six people is exactly €40.00 each — no «~» needed."""
        assert projected_per_head_minor(24000, 6) == 4000

    def test_uneven_projection_is_the_largest_share(self):
        """An uneven price projects the LARGEST share, exactly as a real component does."""
        # 5000 / 6 = 833.33… -> the distribution is 834 x2 + 833 x4, and the nominal is the 834.
        assert projected_per_head_minor(5000, 6) == 834

    def test_it_is_the_same_primitive_as_a_real_component(self):
        """Same numbers in, same number out — the projected and live lines cannot disagree."""
        for component, members in ((24000, 6), (5000, 6), (13240, 6), (1, 3)):
            assert projected_per_head_minor(component, members) == per_head_nominal(
                component, members
            )

    def test_nobody_sharing_yields_zero(self):
        """An empty layer has no per-head reading; the caller omits the line rather than «€0.00»."""
        assert projected_per_head_minor(24000, 0) == 0

    def test_negative_price_is_rejected_by_the_primitive(self):
        with pytest.raises(DomainValidationError) as exc:
            projected_per_head_minor(-1, 6)
        assert exc.value.code == NEGATIVE_TOTAL


# --------------------------------------------------------------------------- #
# nights_between — «6 ночей», and every boundary that off-by-one hides in.
# --------------------------------------------------------------------------- #
class TestNightsBetween:
    def test_the_brief_case_is_six_nights_not_seven_days(self):
        """20.08 -> 26.08 is SIX nights: you leave on the morning of the 26th."""
        assert nights_between(date(2026, 8, 20), date(2026, 8, 26)) == 6

    def test_one_night(self):
        assert nights_between(date(2026, 8, 20), date(2026, 8, 21)) == 1

    def test_across_a_month_boundary(self):
        """31.08 -> 02.09 is two nights — the count is calendar days, not a day-of-month delta."""
        assert nights_between(date(2026, 8, 31), date(2026, 9, 2)) == 2

    def test_across_a_year_boundary(self):
        assert nights_between(date(2026, 12, 30), date(2027, 1, 2)) == 3

    def test_across_a_leap_day(self):
        """28.02 -> 01.03 is TWO nights in a leap year (the 29th exists) and one otherwise."""
        assert nights_between(date(2028, 2, 28), date(2028, 3, 1)) == 2
        assert nights_between(date(2026, 2, 28), date(2026, 3, 1)) == 1

    def test_a_long_stay(self):
        assert nights_between(date(2026, 8, 1), date(2026, 9, 30)) == 60

    def test_same_day_is_rejected(self):
        """Zero nights is not a stay — the per-night division would be by zero."""
        with pytest.raises(DomainValidationError) as exc:
            nights_between(date(2026, 8, 20), date(2026, 8, 20))
        assert exc.value.code == STAY_DATES_INVALID

    def test_reversed_dates_are_rejected(self):
        with pytest.raises(DomainValidationError) as exc:
            nights_between(date(2026, 8, 26), date(2026, 8, 20))
        assert exc.value.code == STAY_DATES_INVALID


# --------------------------------------------------------------------------- #
# per_night_minor — «выходит €120.00/ночь».
# --------------------------------------------------------------------------- #
class TestPerNight:
    def test_the_brief_case(self):
        """€720 over 6 nights is exactly €120.00/night (the Ж1 hint)."""
        assert per_night_minor(72000, 6) == 12000

    def test_uneven_price_takes_the_largest_share(self):
        # 10000 / 7 = 1428.57… -> 1429 is the largest share of the distribution.
        assert per_night_minor(10000, 7) == 1429

    def test_zero_nights_yields_zero_rather_than_raising_twice(self):
        """``nights_between`` already rejects a zero-night stay; this stays total."""
        assert per_night_minor(72000, 0) == 0


# --------------------------------------------------------------------------- #
# days_left — «осталось 4 дня», and the overdue sign that must survive.
# --------------------------------------------------------------------------- #
class TestDaysLeft:
    def test_the_brief_case(self):
        """Recorded on the 21st with a deadline of the 25th: «осталось 4 дня»."""
        assert days_left(date(2026, 8, 25), date(2026, 8, 21)) == 4

    def test_the_day_itself_is_zero(self):
        assert days_left(date(2026, 8, 25), date(2026, 8, 25)) == 0

    def test_tomorrow_is_one(self):
        assert days_left(date(2026, 8, 25), date(2026, 8, 24)) == 1

    def test_overdue_is_negative_not_clamped(self):
        """A deadline that slipped must read as slipped — clamping would freeze it at «сегодня»."""
        assert days_left(date(2026, 8, 25), date(2026, 8, 27)) == -2

    def test_across_a_month_boundary(self):
        assert days_left(date(2026, 9, 2), date(2026, 8, 31)) == 2


# --------------------------------------------------------------------------- #
# reminder_is_due — which pin is the active reminder on a given date.
# --------------------------------------------------------------------------- #
class TestReminderIsDue:
    #: «напомнит всем 26.08 в 9:00» (Ж2), as an aware instant — what Django stores under USE_TZ.
    PIN_AT = datetime(2026, 8, 26, 9, 0, tzinfo=timezone.utc)

    def test_before_the_appointed_moment_it_is_not_due(self):
        assert reminder_is_due(self.PIN_AT, self.PIN_AT - timedelta(seconds=1)) is False

    def test_the_day_before_it_is_not_due(self):
        """A pin set for the 26th must not surface on the 25th — that is the point of a date."""
        assert reminder_is_due(self.PIN_AT, datetime(2026, 8, 25, 23, 59, tzinfo=timezone.utc)) is False

    def test_earlier_the_same_day_it_is_not_due(self):
        """The pin carries a TIME as well as a date («в 9:00»), and 08:59 is not yet 09:00."""
        assert reminder_is_due(self.PIN_AT, datetime(2026, 8, 26, 8, 59, tzinfo=timezone.utc)) is False

    def test_exactly_at_the_appointed_moment_it_is_due(self):
        assert reminder_is_due(self.PIN_AT, self.PIN_AT) is True

    def test_later_the_same_day_it_is_due(self):
        assert reminder_is_due(self.PIN_AT, datetime(2026, 8, 26, 18, 0, tzinfo=timezone.utc)) is True

    def test_it_stays_due_after_the_day_passes(self):
        """A reminder that vanishes at midnight disappears exactly when it starts mattering."""
        assert reminder_is_due(self.PIN_AT, datetime(2026, 9, 1, 0, 0, tzinfo=timezone.utc)) is True

    def test_the_active_pin_on_a_date_is_the_one_whose_moment_has_come(self):
        """Given several candidate pins, only those already due surface as a banner."""
        now = datetime(2026, 8, 26, 10, 0, tzinfo=timezone.utc)
        pins = {
            "checkout": datetime(2026, 8, 26, 9, 0, tzinfo=timezone.utc),
            "keys": datetime(2026, 8, 27, 9, 0, tzinfo=timezone.utc),
            "deposit": datetime(2026, 8, 20, 9, 0, tzinfo=timezone.utc),
        }
        due = {name for name, at in pins.items() if reminder_is_due(at, now)}
        assert due == {"checkout", "deposit"}
