"""Model-level gates for the Ф2 ledger additions (migration 0008).

Two additive changes, both proved here at the persistence layer — below the service, below the
API, so a regression is attributed to the schema rather than to whatever is calling it:

* :class:`PersonalItem` — the 4th child relation. One participant's own dish on a shared bill,
  charged wholly to its owner instead of split. What matters at this layer is that it behaves
  like every sibling child: soft-deletable through the dual managers, trip-carrying, reachable
  as ``expense.personal_items`` (the ``related_name`` the service prefetches), and floored at
  zero by a DB CHECK.
* ``Expense.hidden_from_feed`` — the toast-undo flag (decision D3). What matters here is that it
  defaults False, so every pre-0008 expense keeps its current feed behaviour, and that it is
  INDEPENDENT of ``status``: an ordinary soft-delete must not set it.

All assertions are UNMARKED (sqlite-fast) — persistence/constraint checks, never gated behind
``@pytest.mark.postgres`` (the CLAUDE.md correctness rule). sqlite enforces CHECK constraints, so
the non-negative guard is genuinely exercised here and not merely declared.
"""

from decimal import Decimal

import pytest
from apps.audit.models import AuditLogEntry
from apps.audit.services import disable
from apps.expenses.models import (
    AlcoholLine,
    Expense,
    Participation,
    Payment,
    PersonalItem,
    Settlement,
)
from apps.trips.models import Trip
from django.db import IntegrityError, transaction

from tests.backend.factories import (
    ExpenseFactory,
    PersonalItemFactory,
    PersonFactory,
    SettlementFactory,
)

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# PersonalItem — the 4th child relation
# --------------------------------------------------------------------------- #
def test_all_six_ledger_models_are_soft_deletable():
    """PersonalItem joins the dual-manager contract every other ledger model already keeps.

    Extends the five-model scaffold gate to six. A ledger row that could be hard-deleted would
    break the soft-delete-only rule the whole audit design rests on.
    """
    for model in (Expense, Payment, Participation, AlcoholLine, PersonalItem, Settlement):
        manager_names = {m.name for m in model._meta.local_managers} | {
            m.name for m in model._meta.managers
        }
        assert "objects" in manager_names, model.__name__
        assert "all_objects" in manager_names, model.__name__
        assert hasattr(model, "Status"), model.__name__


def test_personal_item_soft_delete_manager(user):
    """``disable()`` hides a PersonalItem from ``objects`` but keeps it in ``all_objects``.

    Exercised through the real audit primitive (not a raw ``status`` write) so the append-only
    AuditLogEntry with actor + reason is proved to be reachable for this model too.
    """
    item = PersonalItemFactory(amount=Decimal("24.40"), title="Отдельно: Юля")

    disable(item, actor=user, reason="dish was on the wrong bill")

    assert item.id not in set(PersonalItem.objects.values_list("id", flat=True))
    assert item.id in set(PersonalItem.all_objects.values_list("id", flat=True))
    assert PersonalItem.all_objects.get(id=item.id).status == PersonalItem.Status.DISABLED
    assert AuditLogEntry.objects.filter(
        target_type="expenses.personalitem", target_id=item.id, action="disable"
    ).exists()


def test_personal_item_amount_check_constraint():
    """A negative amount is rejected by the DB itself (``ck_personalitem_amount_nonneg``).

    Belt-and-braces behind the engine's ``PERSONAL_ITEM_NOT_POSITIVE`` and the serializer's
    boundary check (T-03-02): money that got past both layers still cannot land in the ledger.
    Mirrors ``ck_expense_total_nonneg`` / ``ck_payment_amount_nonneg``.
    """
    expense = ExpenseFactory()
    person = PersonFactory(trip=expense.trip)

    with pytest.raises(IntegrityError), transaction.atomic():
        PersonalItem.objects.create(
            expense=expense, trip=expense.trip, person=person, amount=Decimal("-0.01")
        )

    assert PersonalItem.all_objects.count() == 0


def test_personal_item_constraint_and_index_are_named_as_the_migration_created_them():
    """Pin the constraint/index names 0008 shipped — renaming one silently drops it on migrate."""
    meta = PersonalItem._meta
    assert {c.name for c in meta.constraints} == {"ck_personalitem_amount_nonneg"}
    assert {i.name for i in meta.indexes} == {"idx_personalitem_trip"}


def test_personal_item_zero_amount_is_a_db_no_op_and_an_engine_rejection():
    """The CHECK is ``>= 0``, not ``> 0`` — the tighter "> 0" gate is the engine's job.

    Documents the deliberate seam: the DB floors the value (so a stored row can never be
    negative), while ``PERSONAL_ITEM_NOT_POSITIVE`` rejects the meaningless zero-euro dish with a
    stable code and a 400 instead of an unhandled IntegrityError 500.
    """
    item = PersonalItemFactory(amount=Decimal("0.00"))
    assert PersonalItem.objects.get(pk=item.pk).amount == Decimal("0.00")


def test_personal_item_related_name_is_load_bearing():
    """``expense.personal_items`` is the accessor the service prefetches and iterates.

    Renaming it would not fail a type check anywhere — it would just make every dish invisible
    to the money path, which is why the name is asserted rather than assumed.
    """
    expense = ExpenseFactory()
    yulia = PersonFactory(trip=expense.trip)
    PersonalItemFactory(expense=expense, person=yulia, amount=Decimal("24.40"))
    PersonalItemFactory(expense=expense, person=yulia, amount=Decimal("3.60"))

    assert sorted(i.amount for i in expense.personal_items.all()) == [
        Decimal("3.60"),
        Decimal("24.40"),
    ]
    # Multiple items for one person are legal — «Ещё блюдо» is unbounded in the form.
    assert sorted(yulia.personal_items.values_list("amount", flat=True)) == [
        Decimal("3.60"),
        Decimal("24.40"),
    ]


def test_personal_items_reverse_accessor_is_active_only():
    """The reverse relation goes through the ACTIVE-only default manager.

    So a disabled dish disappears from ``expense.personal_items.all()`` — i.e. from the engine
    input — without the service needing to filter on ``status`` itself.
    """
    expense = ExpenseFactory()
    kept = PersonalItemFactory(expense=expense, amount=Decimal("24.40"))
    dropped = PersonalItemFactory(expense=expense, amount=Decimal("9.00"))
    dropped.status = PersonalItem.Status.DISABLED
    dropped.save(update_fields=["status"])

    assert [i.pk for i in expense.personal_items.all()] == [kept.pk]


def test_personal_item_carries_its_trip_like_every_sibling_child():
    """The denormalized ``trip`` FK keeps trip-scoping uniform across all four children."""
    item = PersonalItemFactory()
    assert item.trip_id == item.expense.trip_id
    assert item.person.trip_id == item.trip_id
    assert PersonalItem._meta.get_field("trip").remote_field.model is Trip


def test_personal_item_title_is_optional_and_display_only():
    """``title`` defaults blank and round-trips verbatim — it never enters the money path (D1).

    The engine DTO carries ``person_id`` + ``amount_minor`` only, so a label can never perturb a
    split; it exists so the expense card can say «Отдельно: Юля» instead of an anonymous row.
    """
    blank = PersonalItemFactory()
    labelled = PersonalItemFactory(title="Отдельно: Юля")

    assert blank.title == ""
    assert PersonalItem.objects.get(pk=labelled.pk).title == "Отдельно: Юля"
    assert PersonalItem._meta.get_field("title").max_length == 120
    assert PersonalItem._meta.get_field("title").blank is True


def test_personal_item_amount_is_decimal_never_float():
    """Money is a ``DecimalField(12, 2)`` like every sibling money field — never ``FloatField``."""
    field = PersonalItem._meta.get_field("amount")
    assert field.get_internal_type() == "DecimalField"
    assert (field.max_digits, field.decimal_places) == (12, 2)
    assert isinstance(PersonalItemFactory(amount=Decimal("24.40")).amount, Decimal)


# --------------------------------------------------------------------------- #
# Expense.hidden_from_feed — the toast-undo flag (D3)
# --------------------------------------------------------------------------- #
def test_expense_hidden_from_feed_defaults_false():
    """Every expense — including every row that predates 0008 — stays in the feed by default."""
    expense = ExpenseFactory()
    assert Expense.objects.get(pk=expense.pk).hidden_from_feed is False
    assert Expense._meta.get_field("hidden_from_feed").default is False


def test_hidden_from_feed_is_independent_of_soft_delete_status(user):
    """An ORDINARY soft-delete must NOT hide the row from the feed.

    The history feed renders disabled expenses struck-through with a restore button; only a
    toast-undo sets the flag. Coupling the two would silently delete the restore affordance for
    every ordinary deletion.
    """
    expense = ExpenseFactory()
    disable(expense, actor=user, reason="entered twice")

    reloaded = Expense.all_objects.get(pk=expense.pk)
    assert reloaded.status == Expense.Status.DISABLED
    assert reloaded.hidden_from_feed is False


def test_hidden_from_feed_survives_a_reload_when_set(user):
    """The undo hide is persisted state, not a client-session filter — it survives a reload."""
    expense = ExpenseFactory()
    expense.hidden_from_feed = True
    expense.save(update_fields=["hidden_from_feed"])
    disable(expense, actor=user, reason="отменено сразу после записи")

    reloaded = Expense.all_objects.get(pk=expense.pk)
    assert reloaded.hidden_from_feed is True
    assert reloaded.status == Expense.Status.DISABLED
    # The audit trace survives the hide — invisible in the feed, still accountable.
    assert AuditLogEntry.objects.filter(
        target_type="expenses.expense", target_id=expense.pk, action="disable"
    ).get().reason == "отменено сразу после записи"


# --------------------------------------------------------------------------- #
# Migration 0008 is additive
# --------------------------------------------------------------------------- #
def test_migration_0008_is_additive_for_existing_expenses():
    """An expense written before 0008 is still fully valid after it — no RunPython needed.

    "Pre-0008" is modelled the only way it can be at runtime: an expense with no PersonalItem
    rows at all. Its ``personal_items`` is empty, which the service maps to the empty tuple that
    is ``ExpenseInput.personal_items``' own default — so the bill re-splits to byte-identical
    shares — and ``hidden_from_feed`` is False, so it keeps its current feed behaviour.
    """
    legacy = ExpenseFactory(total=Decimal("186.40"))

    assert list(legacy.personal_items.all()) == []
    assert legacy.hidden_from_feed is False
    assert Expense.objects.filter(pk=legacy.pk).exists()

    # And a new expense on the same trip carrying a dish does not disturb it.
    PersonalItemFactory(amount=Decimal("24.40"))
    assert list(Expense.objects.get(pk=legacy.pk).personal_items.all()) == []


# --------------------------------------------------------------------------- #
# Migration 0009 — IdempotencyKey grows a second target (review findings 21/41)
#
# The dedupe table was built when the composite expense POST was the only money write that had a
# key. Two other money writes shipped without one, and one of them (the payer→payer transfer)
# has no expense to point at — so the FK had to stop being mandatory. These gates hold the two
# properties that make that safe: the row must name EXACTLY one target, and every row written
# before 0009 must still be valid without a data migration.
# --------------------------------------------------------------------------- #
def test_idempotency_key_requires_exactly_one_target(user):
    """A key with no target, or with both, is refused by the DB — not merely by the service.

    Nullable columns invite both mistakes. A targetless row would be reserved against nothing and
    would blow up on replay; a double-targeted one has no answer to «which object do I hand back?».
    sqlite enforces CHECK constraints, so this runs unmarked on the default suite.
    """
    from apps.expenses.models import IdempotencyKey

    expense = ExpenseFactory(total=Decimal("50.00"))
    settlement = SettlementFactory(trip=expense.trip)

    with pytest.raises(IntegrityError):
        with transaction.atomic():
            IdempotencyKey.objects.create(
                trip=expense.trip, key="no-target", expense=None, payload_hash="x" * 64
            )

    with pytest.raises(IntegrityError):
        with transaction.atomic():
            IdempotencyKey.objects.create(
                trip=expense.trip,
                key="both-targets",
                expense=expense,
                settlement=settlement,
                payload_hash="x" * 64,
            )

    # And each single target on its own is accepted.
    a = IdempotencyKey.objects.create(
        trip=expense.trip, key="expense-only", expense=expense, payload_hash="a" * 64
    )
    b = IdempotencyKey.objects.create(
        trip=expense.trip, key="settlement-only", settlement=settlement, payload_hash="b" * 64
    )
    assert a.settlement_id is None
    assert b.expense_id is None


def test_migration_0009_is_additive_for_existing_idempotency_rows():
    """A key written before 0009 (expense set, no settlement column) is still valid after it.

    That is the whole reason the CHECK is «exactly one» rather than a new mandatory shape: every
    stored row already satisfies the left arm of it, so the constraint validated against the live
    table without a RunPython, and an in-flight retry still replays instead of 409-ing (the
    expense payload hash function was deliberately left untouched).
    """
    from apps.expenses.models import IdempotencyKey

    expense = ExpenseFactory(total=Decimal("186.40"))
    legacy = IdempotencyKey.objects.create(
        trip=expense.trip, key="written-before-0009", expense=expense, payload_hash="c" * 64
    )

    reloaded = IdempotencyKey.objects.get(pk=legacy.pk)
    assert reloaded.expense_id == expense.pk
    assert reloaded.settlement_id is None
    assert "expense #" in str(reloaded)
