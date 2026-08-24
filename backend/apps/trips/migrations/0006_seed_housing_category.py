"""Give every EXISTING trip the Ф6 entry shapes: «Жильё» as a fourth default, «Экскурсия» bookable.

``0005`` added ``Category.kind`` with ``default="plain"``, which is right for a brand-new row and
wrong for the two seeds Ф6 gives new meaning to. New trips get the corrected seeds from
``apps.expenses.services._DEFAULT_CATEGORIES``; trips that already exist would otherwise be stuck
with a lodging bill filed under «Магазин» and an excursion that cannot take a deposit — the exact
gap the brief closes («миграция добавляет её существующим поездкам»).

Two forward steps, both idempotent so a re-run (or a partially applied earlier attempt) is a no-op:

1. every ACTIVE category named «Экскурсия» becomes ``kind="booking"`` — it gains the prepayment
   pattern and loses nothing, because ``kind`` drives which FIELDS the form offers, never any money
   path (see the note on ``Category.kind``);
2. every trip WITHOUT an active «Жильё» gets one, ``kind="stay"``. The skip is not politeness: the
   partial ``uq_category_trip_name_active`` constraint would reject a second active row with that
   name, and a trip that already invented its own «Жильё» must keep the one it configured.

REVERSE un-kinds «Экскурсия» ONLY, and leaves every «Жильё» row exactly as it stands — kind and
all. Deleting those rows would be a HARD delete of user-visible categories in a project whose first
rule is that nothing is ever hard-deleted, and by the time anyone unwinds this migration a real
booking may already be filed under one (the FK is PROTECT, so the delete would fail anyway — but
loudly, halfway through, which is worse than not trying).

And because the rows survive, un-kinding them is NOT REVERSIBLE: step 2 skips any trip that already
has an active «Жильё», so the next forward pass — the reapply half of a release rollback — walks
straight past the rows it just demoted and leaves them ``plain`` forever. Every existing trip then
reads ``supports_stay == False``: the form stops offering check-in/check-out, the address, the link
and the deposit, and a villa already filed under it can no longer be edited at all
(``BOOKING_NOT_ALLOWED``), while trips created afterwards get ``stay`` from ``_DEFAULT_CATEGORIES``
and the fleet splits in two without a single error message. «Экскурсия» does not have this problem
— step 1 re-promotes any active plain one, so it round-trips by construction.

Healing it from the forward side instead (promote every active «Жильё» to ``stay``) was rejected:
it would overwrite the kind of a «Жильё» a trip deliberately configured plain, which is precisely
what the step-2 skip exists to protect. Leaving the reverse alone costs nothing — the rows are
already there — and makes forward -> reverse -> forward the identity. Covered by
``tests/backend/test_trip_migrations.py``, which the ordinary suite cannot cover: it builds its
database from an EMPTY schema, where both branches of this migration are no-ops.
"""

from django.db import migrations

#: The two seed names this migration knows about. They are matched verbatim because that is what
#: ``_DEFAULT_CATEGORIES`` wrote — this is a one-off correction of rows THIS codebase created, not
#: a general name-based classifier (which is precisely what ``kind`` exists to avoid).
EXCURSION = "Экскурсия"
HOUSING = "Жильё"


def seed_housing_and_kinds(apps, schema_editor):
    Category = apps.get_model("trips", "Category")
    Trip = apps.get_model("trips", "Trip")

    # 1. The existing excursion seed becomes bookable (Э1-Э4).
    Category.objects.filter(name=EXCURSION, status="active", kind="plain").update(kind="booking")

    # 2. A fourth default category for every trip that does not already have an active one.
    trips_with_housing = set(
        Category.objects.filter(name=HOUSING, status="active").values_list("trip_id", flat=True)
    )
    Category.objects.bulk_create(
        [
            Category(trip_id=trip_id, name=HOUSING, supports_alcohol=False, kind="stay")
            for trip_id in Trip.objects.values_list("id", flat=True)
            if trip_id not in trips_with_housing
        ]
    )


def unkind(apps, schema_editor):
    """Reverse: undo step 1 only — «Жильё» is left untouched, rows AND kind (see the header).

    Mirrors step 1 exactly (ACTIVE + the kind step 1 wrote), so it demotes what the forward pass
    could have promoted and nothing else. A tombstoned «Экскурсия» is invisible to the app anyway,
    and an active one the forward pass never saw (already ``booking``, or ``stay``) is not this
    migration's to move.
    """
    Category = apps.get_model("trips", "Category")
    Category.objects.filter(name=EXCURSION, status="active", kind="booking").update(kind="plain")


class Migration(migrations.Migration):
    dependencies = [("trips", "0005_category_kind")]

    operations = [migrations.RunPython(seed_housing_and_kinds, unkind)]
