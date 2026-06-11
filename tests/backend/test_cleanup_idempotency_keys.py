"""Coverage for the cleanup_idempotency_keys management command (SCALE-IDEMPOTENCY-GC).

Runs on the sqlite-fast default (NOT gated behind @pytest.mark.postgres) — the command is plain
ORM filtering/deletion with no JSONB/constraint fidelity at stake.

The four behaviors proven:
  1. TTL boundary  — a 31-day-old key is deleted; a 1-day-old key survives (default --days 30).
  2. --dry-run     — an old key is reported but NOT deleted (count unchanged).
  3. --days 0      — deletes everything older than now.
  4. No cascade    — deleting a key leaves its referenced Expense row intact (FK points key->expense,
                     on_delete=PROTECT, so the key delete never touches the ledger).
"""

from datetime import timedelta
from io import StringIO

import pytest
from apps.expenses.models import Expense, IdempotencyKey
from django.core.management import call_command
from django.utils import timezone

from tests.backend.factories import ExpenseFactory

pytestmark = pytest.mark.django_db


def _make_key(key, age_days):
    """Create an IdempotencyKey for a fresh Expense, then force its created_at age_days in the past.

    ``created_at`` is ``auto_now_add`` so it is set to now() on create; we rewrite it with a bulk
    ``.update()`` (which bypasses auto_now_add) to simulate an aged row.
    """
    expense = ExpenseFactory()
    row = IdempotencyKey.objects.create(
        trip=expense.trip, key=key, expense=expense, payload_hash="x" * 64
    )
    aged = timezone.now() - timedelta(days=age_days)
    IdempotencyKey.objects.filter(pk=row.pk).update(created_at=aged)
    return row, expense


def test_ttl_boundary_deletes_old_keeps_recent():
    """Default --days 30: a 31-day-old key is deleted; a 1-day-old key survives."""
    old, _old_exp = _make_key("old", age_days=31)
    recent, _recent_exp = _make_key("recent", age_days=1)

    call_command("cleanup_idempotency_keys")

    assert not IdempotencyKey.objects.filter(pk=old.pk).exists()
    assert IdempotencyKey.objects.filter(pk=recent.pk).exists()


def test_dry_run_reports_but_deletes_nothing():
    """--dry-run reports the would-delete count without removing any row."""
    old, _old_exp = _make_key("old", age_days=31)
    out = StringIO()

    call_command("cleanup_idempotency_keys", "--dry-run", stdout=out)

    assert "[dry-run]" in out.getvalue()
    assert IdempotencyKey.objects.filter(pk=old.pk).exists()  # nothing deleted


def test_days_zero_deletes_everything_older_than_now():
    """--days 0 deletes every key older than now (even a 1-day-old row)."""
    a, _ = _make_key("a", age_days=1)
    b, _ = _make_key("b", age_days=31)

    call_command("cleanup_idempotency_keys", days=0)

    assert not IdempotencyKey.objects.filter(pk__in=[a.pk, b.pk]).exists()


def test_delete_does_not_cascade_to_expense():
    """Deleting a stale key leaves its referenced Expense intact (no cascade to the ledger)."""
    old, expense = _make_key("old", age_days=31)

    call_command("cleanup_idempotency_keys")

    assert not IdempotencyKey.objects.filter(pk=old.pk).exists()
    assert Expense.objects.filter(pk=expense.pk).exists()  # the ledger row survives
