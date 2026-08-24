"""Round-trip test for the trips data migrations — forward, reverse, forward again.

The suite builds its database by applying every migration to an EMPTY schema, so a data
migration's two branches never execute against real rows: ``trips.0006`` runs on a database with
zero trips and is a no-op in both directions there. That is the exact blind spot that let the
release-rollback path (``migrate trips 0005`` -> fix -> ``migrate trips``) silently strip
``kind="stay"`` off «Жильё» in EVERY existing trip.

So these tests do what the suite cannot: build the pre-0006 world with the HISTORICAL models
(``project_state(...).apps`` — the same registry ``RunPython`` hands the migration, where
``objects`` is a plain manager and NOT the active-only ``SoftDeleteManager``), then drive the
migration functions themselves forward -> backward -> forward and assert the world CONVERGES.

The property under test is circularity, not idempotency: a second forward pass on its own was
always a no-op, and that is what the migration's docstring claimed. What it did not say is that
the pair rollback+reapply is not the identity — and that pair is what a rollback IS.
"""

import importlib

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

_MIGRATION = importlib.import_module("apps.trips.migrations.0006_seed_housing_category")

HOUSING = _MIGRATION.HOUSING
EXCURSION = _MIGRATION.EXCURSION


def _historical_apps():
    """The model registry as of ``trips.0005`` — what ``RunPython`` passes the migration."""
    executor = MigrationExecutor(connection)
    return executor.loader.project_state(("trips", "0005_category_kind")).apps


def _kinds(apps, trip_id):
    """``{(name, status): kind}`` for one trip — the whole observable state of this migration."""
    Category = apps.get_model("trips", "Category")
    return {
        (c.name, c.status): c.kind
        for c in Category.objects.filter(trip_id=trip_id).order_by("id")
    }


@pytest.fixture
def world():
    """Four trips in the pre-0006 world, each one a different case for step 2.

    * ``a`` — the ordinary pre-Ф6 trip: three seeds, no «Жильё» at all;
    * ``b`` — a trip that invented its OWN «Жильё» and deliberately left it plain;
    * ``c`` — a trip whose «Жильё» is a tombstone (the partial unique index frees the name);
    * ``d`` — a trip created AFTER the migration, seeded by ``_DEFAULT_CATEGORIES`` with
      «Жильё» kind=stay and «Экскурсия» kind=booking already correct. The migration never
      touched it, so nothing it does may touch it either.
    """
    apps = _historical_apps()
    Trip = apps.get_model("trips", "Trip")
    Category = apps.get_model("trips", "Category")
    user = UserFactory()

    trips = {}
    for key in ("a", "b", "c", "d"):
        trips[key] = Trip.objects.create(name=key, currency="EUR", created_by_id=user.id)

    def seed(trip, rows):
        for name, kind, status in rows:
            Category.objects.create(
                trip=trip, name=name, supports_alcohol=(name == "Еда"), kind=kind, status=status
            )

    pre = [("Еда", "plain", "active"), ("Магазин", "plain", "active"),
           ("Экскурсия", "plain", "active")]
    seed(trips["a"], pre)
    seed(trips["b"], pre + [(HOUSING, "plain", "active")])
    seed(trips["c"], pre + [(HOUSING, "plain", "disabled")])
    seed(trips["d"], [("Еда", "plain", "active"), ("Магазин", "plain", "active"),
                      ("Экскурсия", "booking", "active"), (HOUSING, "stay", "active")])
    return apps, trips


def test_forward_seeds_housing_and_promotes_excursion(world):
    """Baseline: the forward step still does what it was written to do."""
    apps, trips = world
    _MIGRATION.seed_housing_and_kinds(apps, None)

    assert _kinds(apps, trips["a"].id) == {
        ("Еда", "active"): "plain",
        ("Магазин", "active"): "plain",
        ("Экскурсия", "active"): "booking",
        (HOUSING, "active"): "stay",
    }
    # A trip that configured its own «Жильё» keeps the one it configured (documented skip).
    assert _kinds(apps, trips["b"].id)[(HOUSING, "active")] == "plain"
    # A tombstoned «Жильё» does not block the seed — the active row is created beside it.
    assert _kinds(apps, trips["c"].id)[(HOUSING, "active")] == "stay"
    assert _kinds(apps, trips["c"].id)[(HOUSING, "disabled")] == "plain"


def test_forward_reverse_forward_is_the_identity(world):
    """THE regression: rollback + reapply must land on exactly the post-forward state.

    Before the fix «Экскурсия» came back (its forward filter is ``kind="plain"``, so the reverse
    fed it right back in) while «Жильё» stayed ``plain`` FOREVER — step 2 skips any trip that
    already has an active «Жильё» and never looks at its kind. Category.supports_stay then reads
    False for every existing trip: the form drops the dates/address/deposit fields and a bill
    already filed under it can no longer be edited (BOOKING_NOT_ALLOWED).
    """
    apps, trips = world
    _MIGRATION.seed_housing_and_kinds(apps, None)
    after_first = {key: _kinds(apps, trip.id) for key, trip in trips.items()}

    _MIGRATION.unkind(apps, None)
    _MIGRATION.seed_housing_and_kinds(apps, None)

    after_cycle = {key: _kinds(apps, trip.id) for key, trip in trips.items()}
    assert after_cycle == after_first


def test_reverse_leaves_housing_rows_alone(world):
    """Reverse may not strip ``stay`` off «Жильё» rows — it cannot restore them afterwards.

    It cannot tell a row IT created from one ``_DEFAULT_CATEGORIES`` seeded for a trip made after
    the migration (trip ``d``), nor from one a user promoted by hand. Un-kinding all three is the
    lossy half of the round trip; the rows stay standing either way (nothing is hard-deleted), so
    leaving their kind alone is what makes the reverse recoverable.
    """
    apps, trips = world
    _MIGRATION.seed_housing_and_kinds(apps, None)
    _MIGRATION.unkind(apps, None)

    assert _kinds(apps, trips["a"].id)[(HOUSING, "active")] == "stay"
    assert _kinds(apps, trips["d"].id)[(HOUSING, "active")] == "stay"
    # «Экскурсия» IS reversible — the forward step re-promotes any active plain one — so the
    # reverse does return it.
    assert _kinds(apps, trips["a"].id)[("Экскурсия", "active")] == "plain"
    assert _kinds(apps, trips["d"].id)[("Экскурсия", "active")] == "plain"


def test_forward_never_overwrites_a_trips_own_plain_housing(world):
    """The other half of the fix: healing «Жильё» by promoting every active row is NOT the fix.

    Trip ``b`` chose plain. Two full cycles must leave that choice exactly where the user put it.
    """
    apps, trips = world
    for _ in range(2):
        _MIGRATION.seed_housing_and_kinds(apps, None)
        _MIGRATION.unkind(apps, None)
    _MIGRATION.seed_housing_and_kinds(apps, None)

    assert _kinds(apps, trips["b"].id)[(HOUSING, "active")] == "plain"
    # ...and exactly ONE active «Жильё» — no duplicate row slipped past the skip.
    Category = apps.get_model("trips", "Category")
    assert Category.objects.filter(
        trip_id=trips["b"].id, name=HOUSING, status="active"
    ).count() == 1
