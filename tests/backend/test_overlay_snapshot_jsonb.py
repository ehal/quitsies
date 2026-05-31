"""Deferred Postgres jsonb-fidelity test for ``Expense.overlay_snapshot`` (Pitfall 6).

``pytestmark = pytest.mark.postgres`` — skipped on the default sqlite-fast run (the planning DB
strategy) and exercised against the Docker/CI Postgres where ``JSONField`` maps to native
``jsonb`` (03-VALIDATION Manual-Only Verifications). It proves the per-expense overlay snapshot —
a list of ``[person_id, payer_id]`` 2-int arrays — round-trips through jsonb BYTE-FAITHFULLY: the
array-of-pairs shape (NOT a ``{person: payer}`` dict) avoids the jsonb int-vs-str-key trap, where
a Postgres jsonb object would coerce integer keys to strings (Pitfall 6).

The PURE capture/restore correctness (``_overlay_from_snapshot(_capture_overlay_snapshot(...))``
reconstructs a valid overlay) is covered UNMARKED on sqlite-fast in test_balances_reports_api.py —
this file adds ONLY the storage-layer fidelity proof, exactly as test_audit.py defers the
before/after jsonb round-trip behind the same marker.

Analog: ``tests/backend/test_audit.py::test_audit_before_after_jsonb``.
"""

import datetime

import pytest

from apps.expenses.models import Expense
from apps.expenses.services import _capture_overlay_snapshot, _overlay_from_snapshot
from apps.trips.models import Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.postgres


@pytest.mark.django_db
def test_overlay_snapshot_jsonb_round_trip():
    """A stored Expense.overlay_snapshot round-trips through Postgres jsonb byte-faithfully.

    Builds a non-trivial overlay (two dependents rolling up onto one payer), captures the snapshot
    (a list of ``[person_id, payer_id]`` pairs), persists it on an Expense, reloads from the DB,
    and asserts the reloaded value EQUALS the captured value — int element types preserved (no
    str-key coercion), order preserved. The array-of-pairs shape is what makes this hold on jsonb.
    """
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    food = trip.categories.create(name="Food", supports_alcohol=True)
    payer = Person.objects.create(trip=trip, display_name="Payer")
    Person.objects.create(trip=trip, display_name="Dep1", settled_by=payer)
    Person.objects.create(trip=trip, display_name="Dep2", settled_by=payer)

    snapshot = _capture_overlay_snapshot(trip)
    # Two non-null pairs captured (both dependents -> payer); a real, non-trivial overlay.
    assert len(snapshot) == 2
    assert all(isinstance(pair, list) and len(pair) == 2 for pair in snapshot)

    expense = Expense.objects.create(
        trip=trip, category=food, date=datetime.date.today(), total="30.00",
        overlay_snapshot=snapshot, created_by=owner,
    )

    reloaded = Expense.objects.get(pk=expense.pk)
    # Byte-faithful jsonb round-trip: same pairs, same int element types, same order.
    assert reloaded.overlay_snapshot == snapshot
    assert all(isinstance(pid, int) and isinstance(payer_id, int) for pid, payer_id in reloaded.overlay_snapshot)

    # And the reloaded snapshot still reconstructs a usable overlay (the end-to-end guarantee).
    overlay = _overlay_from_snapshot(reloaded.overlay_snapshot)
    for pid, payer_id in snapshot:
        assert overlay.resolve(pid) == payer_id
