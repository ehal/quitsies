"""Phase-3 Wave-0 scaffold gates for the new ``apps.expenses`` app.

Proves the persistence + foundation spine is sound before the service/API land:

* Task 1 — ``apps.expenses`` is installed, migrations are fully generated (nothing
  un-generated), an Expense round-trips through the dual soft-delete managers, and
  ``Category.supports_alcohol`` round-trips with a ``False`` default. The "EVERY ledger model
  is soft-deletable" gate now lives with the model suite
  (``test_expenses_models.py::test_all_six_ledger_models_are_soft_deletable``) so it grows
  when the ledger does — Ф2's ``PersonalItem`` was the sixth.
* Task 2 — the global ``DomainValidationError -> 400 {code, detail}`` exception handler
  maps domain errors and delegates everything else to the DRF default; the cursor
  paginator has a deterministic ordering.

All assertions are UNMARKED (sqlite-fast) — these are pure-logic / persistence checks, never
gated behind ``@pytest.mark.postgres`` (the CLAUDE.md correctness rule). JSONB-fidelity of
``overlay_snapshot`` is a separate ``@pytest.mark.postgres`` concern for a later Wave.
"""

import datetime
import subprocess
import sys
from decimal import Decimal

import pytest
from django.conf import settings
from rest_framework import status as http_status
from rest_framework.exceptions import NotFound

from apps.audit.services import disable
from apps.expenses.exceptions import custom_exception_handler
from apps.expenses.models import Expense
from apps.expenses.pagination import LedgerCursorPagination
from apps.trips.models import Category, Trip
from domain.errors import PAYMENTS_SUM_MISMATCH, DomainValidationError

pytestmark = pytest.mark.django_db


def _trip(user):
    return Trip.objects.create(name="Greek Island", created_by=user)


# --------------------------------------------------------------------------- #
# Task 1: app installed + migrations complete + models + Category flag
# --------------------------------------------------------------------------- #
def test_expenses_app_installed():
    """``apps.expenses`` is wired into INSTALLED_APPS."""
    assert "apps.expenses" in settings.INSTALLED_APPS


def test_migrations_fully_generated():
    """``makemigrations --check --dry-run`` exits 0 — no un-generated migrations.

    Run from backend/ (where manage.py + the apps live) in a subprocess so the gate matches
    the phase verification command exactly.
    """
    # settings.BASE_DIR already resolves to backend/ (where manage.py + the apps live).
    result = subprocess.run(
        [sys.executable, "manage.py", "makemigrations", "--check", "--dry-run"],
        cwd=str(settings.BASE_DIR),
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, (
        f"un-generated migrations detected:\n{result.stdout}\n{result.stderr}"
    )


def test_expense_create_and_get(user):
    """An Expense can be created and re-fetched via the default active manager."""
    trip = _trip(user)
    category = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    expense = Expense.objects.create(
        trip=trip,
        category=category,
        date=datetime.date.today(),
        total=Decimal("30.00"),
        overlay_snapshot=[],
        created_by=user,
    )
    assert Expense.objects.get(pk=expense.pk).total == Decimal("30.00")


# NOTE (Ф2): the "every ledger model is soft-deletable" gate USED to live here as
# ``test_all_five_models_are_soft_deletable``. Ф2's migration 0007 added a SIXTH ledger model
# (``PersonalItem``), and the check moved with it, to
# ``tests/backend/test_expenses_models.py::test_all_six_ledger_models_are_soft_deletable``,
# alongside the rest of the 0007 model gates. It is NOT duplicated here: a five-model copy would
# keep passing while the sixth model went unchecked — a test whose name promises "every ledger
# model" and quietly means "the ones that existed in Phase 3" is worse than no test at all.


def test_category_supports_alcohol_roundtrip_and_default(user):
    """``supports_alcohol=True`` round-trips; the field defaults to ``False``."""
    trip = _trip(user)
    food = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    store = Category.objects.create(trip=trip, name="Store")  # default

    assert Category.objects.get(pk=food.pk).supports_alcohol is True
    assert Category.objects.get(pk=store.pk).supports_alcohol is False


def test_disable_hides_expense_from_active_manager(user):
    """``disable()`` hides an Expense from ``objects`` but keeps it in ``all_objects``.

    Exercises the SoftDeleteModel dual-manager inheritance through the real audit primitive
    Phase-3 endpoints will call (the soft-delete-as-set-membership foundation, CC-25/CC-67).
    """
    trip = _trip(user)
    category = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    expense = Expense.objects.create(
        trip=trip,
        category=category,
        date=datetime.date.today(),
        total=Decimal("30.00"),
        overlay_snapshot=[],
        created_by=user,
    )
    disable(expense, actor=user, reason="entered twice")

    active_ids = set(Expense.objects.values_list("id", flat=True))
    all_ids = set(Expense.all_objects.values_list("id", flat=True))
    assert expense.id not in active_ids  # hidden by the default manager
    assert expense.id in all_ids  # still visible for history (flagged disabled)
    assert Expense.all_objects.get(id=expense.id).status == Expense.Status.DISABLED


# --------------------------------------------------------------------------- #
# Task 2: exception handler + cursor pagination
# --------------------------------------------------------------------------- #
def test_handler_maps_domain_error_to_400():
    """A DomainValidationError surfaces as 400 ``{code, detail}`` (the stable .code mapped)."""
    exc = DomainValidationError(PAYMENTS_SUM_MISMATCH, "payments must sum to total")
    response = custom_exception_handler(exc, {})

    assert response is not None
    assert response.status_code == http_status.HTTP_400_BAD_REQUEST
    assert response.data == {
        "code": "PAYMENTS_SUM_MISMATCH",
        "detail": "payments must sum to total",
    }


def test_handler_delegates_non_domain_error_to_drf_default():
    """A plain DRF exception falls through to the DRF default handler (here: 404)."""
    response = custom_exception_handler(NotFound("nope"), {})

    assert response is not None
    assert response.status_code == http_status.HTTP_404_NOT_FOUND


def test_handler_returns_none_for_unhandled_exception():
    """A non-DRF, non-domain exception returns None (DRF default -> a real 500), never a 400.

    This proves the handler does NOT swallow unexpected errors into a misleading 400 / leak a
    stack trace as a domain rejection (T-03-01).
    """
    assert custom_exception_handler(ValueError("boom"), {}) is None


def test_ledger_cursor_pagination_is_deterministic():
    """The history paginator orders by (-date, -id) with page_size 50 (cursor needs a
    strict, unique order; -id is the deterministic tiebreaker)."""
    assert LedgerCursorPagination.ordering == ("-date", "-id")
    assert LedgerCursorPagination.page_size == 50
