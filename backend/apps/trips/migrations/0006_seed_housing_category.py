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

REVERSE deliberately only un-kinds — it flips both back to ``"plain"`` and leaves the «Жильё» rows
standing. Deleting them would be a HARD delete of user-visible categories in a project whose first
rule is that nothing is ever hard-deleted, and by the time anyone unwinds this migration a real
booking may already be filed under one (the FK is PROTECT, so the delete would fail anyway — but
loudly, halfway through, which is worse than not trying).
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
    """Reverse: return both seeds to ``kind="plain"``. The «Жильё» ROWS stay (see the header)."""
    Category = apps.get_model("trips", "Category")
    Category.objects.filter(name__in=(EXCURSION, HOUSING)).update(kind="plain")


class Migration(migrations.Migration):
    dependencies = [("trips", "0005_category_kind")]

    operations = [migrations.RunPython(seed_housing_and_kinds, unkind)]
