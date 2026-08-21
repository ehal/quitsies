"""Service-layer tests for ``apps.expenses.services`` — the ORM<->engine bridge.

These exercise the SOLE engine-importer module directly (not the HTTP layer — that is
Wave 3-4). They pin the load-bearing correctness guarantees:

* **composite create** — one atomic write persists expense + children + audit and returns the
  engine-computed breakdown (Task 1).
* **CC-23 frozen snapshot** — mutating a participating Person's live ``settled_by`` after an
  expense is recorded does NOT change that expense's recomputed balances; the overlay is read
  from the frozen ``overlay_snapshot``, never live state (Task 1 — REQUIRED, 03-RESEARCH:298).
* **rejection passthrough** — a domain rejection (``PAYMENTS_SUM_MISMATCH``) rolls back the
  whole atomic write: NOTHING persists (Task 1).
* **overlay reconstruction** — a snapshot with a duplicate person_id raises
  ``OVERLAY_DUPLICATE_PERSON`` on restore (Task 1).
* **edit audited / soft-delete reopens pair / re-disable+restore guards** (Task 2).
* **idempotency replay / cross-trip scope / no-key** (Task 3).

All assertions run UNMARKED on sqlite-fast — a correctness check is NEVER gated behind
``@pytest.mark.postgres`` (CLAUDE.md rule). The JSONB-fidelity of the stored snapshot is a
separate ``@pytest.mark.postgres`` concern deferred to a later wave.
"""

from decimal import Decimal

import pytest
from django.test import override_settings

from apps.audit.models import AuditLogEntry
from apps.expenses import services
from apps.expenses.models import (
    AlcoholLine,
    Expense,
    IdempotencyKey,
    Participation,
    Payment,
)
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from domain.errors import (
    OVERLAY_DUPLICATE_PERSON,
    PAYMENTS_SUM_MISMATCH,
    DomainValidationError,
)
from tests.backend.factories import UserFactory, make_upload

pytestmark = pytest.mark.django_db


# --------------------------------------------------------------------------- #
# Fixtures / builders
# --------------------------------------------------------------------------- #
def _trip_with_people(*, n_people=3, supports_alcohol=True):
    """Create a trip (owner Membership via create_trip), a category, and ``n_people`` persons.

    Returns ``(owner, trip, category, [persons])``. Persons self-settle by default (CC-21).
    """
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    category = Category.objects.create(
        trip=trip, name="Food", supports_alcohol=supports_alcohol
    )
    people = [
        Person.objects.create(trip=trip, display_name=f"P{i}") for i in range(n_people)
    ]
    return owner, trip, category, people


def _participation(person, *, ate=True, drank=False):
    return {"person": person.id, "ate": ate, "drank": drank}


def _payment(person, amount):
    return {"payer": person.id, "amount": Decimal(amount)}


# --------------------------------------------------------------------------- #
# Task 1: composite create + CC-23 frozen snapshot + rejection passthrough
# --------------------------------------------------------------------------- #
def test_composite_create_persists_all_rows_and_returns_breakdown():
    """create_expense persists 1 Expense + 3 Participation + 1 Payment + 1 audit, atomically,
    and returns a breakdown whose per_individual sums to the total minor units."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people

    result, created = services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(p) for p in (a, b, c)],
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )
    # A fresh create returns created=True (the G2 flag the view turns into 201).
    assert created is True

    # All rows persisted (all-or-nothing).
    assert Expense.objects.filter(trip=trip).count() == 1
    expense = Expense.objects.get(trip=trip)
    assert Participation.objects.filter(expense=expense).count() == 3
    assert Payment.objects.filter(expense=expense).count() == 1
    # One create audit entry written.
    assert (
        AuditLogEntry.objects.filter(
            target_type="expenses.expense", target_id=expense.id, action="create"
        ).count()
        == 1
    )

    # The returned breakdown's per_individual conserves the total (INV-1): 30.00 over 3 eaters.
    per_individual = result["breakdown"]["per_individual"]
    assert {row["amount"] for row in per_individual} == {"10.00"}
    assert sum(Decimal(row["amount"]) for row in per_individual) == Decimal("30.00")
    # Money is serialized as exact decimal STRINGS (CC-38), never float/number.
    assert all(isinstance(row["amount"], str) for row in per_individual)


def test_overlay_snapshot_frozen_under_live_settled_by_change():
    """CC-23 (REQUIRED): mutating a participating Person's live settled_by after the expense
    is recorded must NOT change that expense's recomputed balances — the overlay is read from
    the frozen snapshot, never live state."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people  # all self-settling at create time

    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(p) for p in (a, b, c)],
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )

    before = services.compute_trip_balances(trip)

    # A LEGAL Phase-2 reconfigure: b now settles through a (a same-trip self-settling payer).
    b.settled_by = a
    b.save(update_fields=["settled_by"])

    after = services.compute_trip_balances(trip)

    # Byte-identical: the frozen snapshot (all self-settling) drives the roll-up, not the new
    # live overlay. If balances read live settled_by, b's share would roll onto a and differ.
    assert after == before


def test_payments_mismatch_rolls_back_entire_write():
    """A domain rejection (Sigma payments != total) raises PAYMENTS_SUM_MISMATCH and persists
    NOTHING — the atomic block rolls back the expense + children + audit."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people

    with pytest.raises(DomainValidationError) as exc_info:
        services.create_expense(
            trip=trip,
            actor=owner,
            category=category,
            date="2026-05-31",
            total=Decimal("30.00"),
            participations=[_participation(p) for p in (a, b, c)],
            alcohol=[],
            payments=[_payment(a, "25.00")],  # 25 != 30 -> mismatch
        )

    assert exc_info.value.code == PAYMENTS_SUM_MISMATCH
    # NOTHING persisted (rollback) — check the all-inclusive manager so a soft-deleted row
    # would still be caught.
    assert Expense.all_objects.filter(trip=trip).count() == 0
    assert Payment.all_objects.filter(trip=trip).count() == 0
    assert Participation.all_objects.filter(trip=trip).count() == 0
    assert (
        AuditLogEntry.objects.filter(target_type="expenses.expense").count() == 0
    )


def test_overlay_from_snapshot_rejects_duplicate_person():
    """Reconstructing a PayerOverlay from a snapshot with a duplicate person_id raises
    OVERLAY_DUPLICATE_PERSON (PayerOverlay.__post_init__ guard, surfaced on restore)."""
    snapshot = [[1, 2], [1, 3]]  # person 1 mapped twice
    with pytest.raises(DomainValidationError) as exc_info:
        services._overlay_from_snapshot(snapshot)
    assert exc_info.value.code == OVERLAY_DUPLICATE_PERSON


# --------------------------------------------------------------------------- #
# Task 2: edit (audited) + soft-delete reopens pair + re-disable/restore guards
# --------------------------------------------------------------------------- #
def _create_simple_expense(owner, trip, category, eaters, payer, total="30.00"):
    """Helper: create an expense split equally over ``eaters``, paid wholly by ``payer``."""
    return services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal(total),
        participations=[_participation(p) for p in eaters],
        alcohol=[],
        payments=[_payment(payer, total)],
    )


def test_edit_audited_recaptures_snapshot_and_reflects_new_numbers():
    """CC-26: edit_expense updates the expense + replaces child rows in one atomic txn, writes
    an edit audit (before/after), re-captures the overlay snapshot, and the next
    compute_trip_balances reflects the new numbers."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people
    _create_simple_expense(owner, trip, category, [a, b, c], a, total="30.00")
    expense = Expense.objects.get(trip=trip)

    # Edit: change total to 60.00, paid by b now, split over a+b only.
    services.edit_expense(
        expense=expense,
        actor=owner,
        reason="fix total and payer",
        category=category,
        date="2026-05-31",
        total=Decimal("60.00"),
        participations=[_participation(a), _participation(b)],
        alcohol=[],
        payments=[_payment(b, "60.00")],
    )

    expense.refresh_from_db()
    assert expense.total == Decimal("60.00")
    # Child rows replaced: 2 participations now, 1 payment by b.
    assert Participation.objects.filter(expense=expense).count() == 2
    payment = Payment.objects.get(expense=expense)
    assert payment.payer_id == b.id and payment.amount == Decimal("60.00")
    # An edit audit (before/after) was written.
    assert AuditLogEntry.objects.filter(
        target_type="expenses.expense", target_id=expense.id, action="edit"
    ).exists()

    # Balances reflect the new numbers: b paid 60, a+b owe 30 each -> a owes b 30.
    balances = services.compute_trip_balances(trip)
    edges = balances["edges"]
    assert len(edges) == 1
    assert edges[0] == {"debtor": a.id, "creditor": b.id, "amount": "30.00"}


def test_edit_blank_reason_rejected():
    """A blank reason on edit raises AUDIT_ACTOR_REASON_REQUIRED (edit is accountable)."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    _create_simple_expense(owner, trip, category, [a, b], a, total="20.00")
    expense = Expense.objects.get(trip=trip)

    with pytest.raises(DomainValidationError) as exc_info:
        services.edit_expense(
            expense=expense,
            actor=owner,
            reason="   ",  # blank
            category=category,
            date="2026-05-31",
            total=Decimal("20.00"),
            participations=[_participation(a), _participation(b)],
            alcohol=[],
            payments=[_payment(a, "20.00")],
        )
    assert exc_info.value.code == "AUDIT_ACTOR_REASON_REQUIRED"


def test_softdelete_reopens_pair():
    """CC-25/CC-67: disabling one leg drops it from balances (contributes 0) and re-opens the
    previously-netted pair. The disabled expense stays in all_objects (flagged) but is absent
    from objects."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people

    # Expense 1: a pays 20 for a+b -> b owes a 10.
    _create_simple_expense(owner, trip, category, [a, b], a, total="20.00")
    # Expense 2: b pays 20 for a+b -> a owes b 10. Net: the pair cancels (no edge).
    _create_simple_expense(owner, trip, category, [a, b], b, total="20.00")

    netted = services.compute_trip_balances(trip)
    assert netted["edges"] == []  # the two legs cancel

    # Disable expense 2 (b's leg). The pair re-opens: b owes a 10.
    leg2 = Expense.objects.filter(trip=trip).order_by("id").last()
    services.disable_expense(expense=leg2, actor=owner, reason="duplicate")

    reopened = services.compute_trip_balances(trip)
    assert reopened["edges"] == [{"debtor": b.id, "creditor": a.id, "amount": "10.00"}]

    # The disabled expense is hidden from the active manager but visible via all_objects.
    assert not Expense.objects.filter(id=leg2.id).exists()
    assert Expense.all_objects.filter(id=leg2.id).exists()
    assert Expense.all_objects.get(id=leg2.id).status == Expense.Status.DISABLED


def test_re_disable_guarded():
    """CC-71: disabling an already-disabled expense raises ALREADY_DISABLED (view maps to 409);
    disable() itself does not guard — the service does."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    _create_simple_expense(owner, trip, category, [a, b], a, total="20.00")
    expense = Expense.objects.get(trip=trip)

    services.disable_expense(expense=expense, actor=owner, reason="first")
    expense.refresh_from_db()
    with pytest.raises(DomainValidationError) as exc_info:
        services.disable_expense(expense=expense, actor=owner, reason="again")
    assert exc_info.value.code == "ALREADY_DISABLED"


def test_restore_reenables_with_enable_audit():
    """restore_expense flips a disabled expense back to active + writes an action="enable"
    audit; restoring an already-active expense is a guarded no-op (NOT_DISABLED)."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    _create_simple_expense(owner, trip, category, [a, b], a, total="20.00")
    expense = Expense.objects.get(trip=trip)

    services.disable_expense(expense=expense, actor=owner, reason="oops")
    expense.refresh_from_db()

    services.restore_expense(expense=expense, actor=owner, reason="restore it")
    expense.refresh_from_db()
    assert expense.status == Expense.Status.ACTIVE
    assert Expense.objects.filter(id=expense.id).exists()  # back in the active manager
    assert AuditLogEntry.objects.filter(
        target_type="expenses.expense", target_id=expense.id, action="enable"
    ).exists()

    # Restoring an already-active expense is a guarded no-op.
    with pytest.raises(DomainValidationError) as exc_info:
        services.restore_expense(expense=expense, actor=owner, reason="again")
    assert exc_info.value.code == "NOT_DISABLED"


# --------------------------------------------------------------------------- #
# Task 3: Idempotency-Key dedupe (replay / cross-trip scope / no-key)
# --------------------------------------------------------------------------- #
def _create_kwargs(owner, category, eaters, payer, total="30.00"):
    return dict(
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal(total),
        participations=[_participation(p) for p in eaters],
        alcohol=[],
        payments=[_payment(payer, total)],
    )


def test_idempotency_replay_returns_same_expense():
    """Two create_expense calls with the SAME key + identical payload in the same trip create
    exactly ONE Expense; the second returns the SAME expense (re-serialized), not a duplicate."""
    owner, trip, category, people = _trip_with_people(n_people=3)
    a, b, c = people
    kwargs = _create_kwargs(owner, category, [a, b, c], a)

    first, first_created = services.create_expense(trip=trip, idempotency_key="abc", **kwargs)
    second, second_created = services.create_expense(trip=trip, idempotency_key="abc", **kwargs)

    # Exactly one expense persisted (the second was a replay).
    assert Expense.objects.filter(trip=trip).count() == 1
    # Same expense identity returned both times.
    assert first["expense"]["id"] == second["expense"]["id"]
    # G2: the first call CREATED (201), the replay did NOT (200).
    assert first_created is True
    assert second_created is False


def test_idempotency_key_scoped_to_trip():
    """The same key "abc" in a DIFFERENT trip creates a SEPARATE expense (unique is on
    (trip, key), and a replay never crosses trips — T-03-08)."""
    owner1, trip1, cat1, people1 = _trip_with_people(n_people=2)
    a1, b1 = people1
    owner2, trip2, cat2, people2 = _trip_with_people(n_people=2)
    a2, b2 = people2

    r1, _ = services.create_expense(
        trip=trip1, idempotency_key="abc", **_create_kwargs(owner1, cat1, [a1, b1], a1, "20.00")
    )
    r2, _ = services.create_expense(
        trip=trip2, idempotency_key="abc", **_create_kwargs(owner2, cat2, [a2, b2], a2, "20.00")
    )

    assert Expense.objects.filter(trip=trip1).count() == 1
    assert Expense.objects.filter(trip=trip2).count() == 1
    # Distinct expenses — the key did NOT collide across trips.
    assert r1["expense"]["id"] != r2["expense"]["id"]
    assert r2["expense"]["trip"] == trip2.id


def test_no_idempotency_key_creates_two_expenses():
    """Two calls WITHOUT a key create two expenses (back-compat with the Task-1 behavior)."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    kwargs = _create_kwargs(owner, category, [a, b], a, "20.00")

    services.create_expense(trip=trip, **kwargs)
    services.create_expense(trip=trip, **kwargs)

    assert Expense.objects.filter(trip=trip).count() == 2


# --------------------------------------------------------------------------- #
# Part B (G1/G5): payload-hash 409 mismatch, order-insensitive hash, and the race-replay path
# --------------------------------------------------------------------------- #
def test_idempotency_payload_hash_is_order_insensitive():
    """The canonical hash (G1) ignores row ORDER: the same logical payload with participations /
    payments listed in a different order hashes IDENTICALLY (so a reorder replays, never 409)."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people

    h1 = services._idempotency_payload_hash(
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(a), _participation(b)],
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )
    h2 = services._idempotency_payload_hash(
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(b), _participation(a)],  # reversed order
        alcohol=[],
        payments=[_payment(a, "30.00")],
    )
    assert h1 == h2

    # A genuinely different amount changes the hash.
    h3 = services._idempotency_payload_hash(
        category=category,
        date="2026-05-31",
        total=Decimal("40.00"),  # different total
        participations=[_participation(a), _participation(b)],
        alcohol=[],
        payments=[_payment(a, "40.00")],
    )
    assert h3 != h1


def test_idempotency_same_key_different_payload_raises_mismatch():
    """G1: reusing a key with a DIFFERENT payload raises IDEMPOTENCY_KEY_PAYLOAD_MISMATCH and
    creates no second expense."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people

    services.create_expense(
        trip=trip, idempotency_key="k", **_create_kwargs(owner, category, [a], a, "20.00")
    )
    with pytest.raises(DomainValidationError) as exc_info:
        services.create_expense(
            trip=trip, idempotency_key="k",
            **_create_kwargs(owner, category, [a, b], b, "40.00"),  # different payload, same key
        )
    assert exc_info.value.code == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    assert Expense.objects.filter(trip=trip).count() == 1
    assert Expense.objects.get(trip=trip).total == Decimal("20.00")


def test_idempotency_race_rolls_back_duplicate_and_replays_winner(monkeypatch):
    """G5 (simultaneous double-submit): when a concurrent submit reserved the (trip, key) row
    FIRST, the racing create rolls its duplicate back (the unique constraint -> _IdempotencyRace)
    and replays the WINNER — ONE expense, no orphan duplicate.

    sqlite-fast has no real concurrency, so the race is simulated deterministically: the WINNER
    expense + its IdempotencyKey row (same payload hash) are pre-created, then ``_idempotency_lookup``
    is patched to return ``None`` on its FIRST call (the fast-path replay, as if the winner had not
    yet committed) and the real row thereafter. The racing ``create_expense`` therefore skips the
    fast path, persists a DUPLICATE expense, hits the unique constraint on reserve, rolls the
    duplicate back, and replays the committed winner.
    """
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    kwargs = _create_kwargs(owner, category, [a, b], a, "20.00")

    # The WINNER: a committed expense + its idempotency row, with the SAME payload hash the racing
    # request will compute (so the replay matches rather than 409ing).
    winner_result, _ = services.create_expense(trip=trip, **kwargs)  # no key yet
    winner = Expense.objects.get(id=winner_result["expense"]["id"])
    winner_hash = services._idempotency_payload_hash(
        category=category,
        date="2026-05-31",
        total=Decimal("20.00"),
        participations=kwargs["participations"],
        alcohol=[],
        payments=kwargs["payments"],
    )
    IdempotencyKey.objects.create(trip=trip, key="race", expense=winner, payload_hash=winner_hash)

    assert Expense.objects.filter(trip=trip).count() == 1  # only the winner so far

    # Patch the lookup so the FIRST call (fast-path) misses, simulating "winner not yet visible".
    real_lookup = services._idempotency_lookup
    calls = {"n": 0}

    def flaky_lookup(t, key):
        calls["n"] += 1
        if calls["n"] == 1:
            return None  # fast-path replay sees nothing -> proceeds to the atomic create
        return real_lookup(t, key)

    monkeypatch.setattr(services, "_idempotency_lookup", flaky_lookup)

    result, created = services.create_expense(trip=trip, idempotency_key="race", **kwargs)

    # The racing create rolled its duplicate back and replayed the winner: still ONE expense, and
    # the result identity is the WINNER (no orphan duplicate committed). created=False (a replay).
    assert Expense.all_objects.filter(trip=trip).count() == 1
    assert result["expense"]["id"] == winner.id
    assert created is False


# --------------------------------------------------------------------------- #
# Plan 06-02: enriched detail — components-as-strings + input rows + receipt
#             null -> present -> null (HIST-02 / RCPT-02).
#
# The SINGLE shared service shape (_serialize_expense_result, used by create/edit/retrieve/replay)
# must carry breakdown.food_component/alcohol_component as decimal STRINGS (off the Plan 06-01
# engine breakdown), the who-ate/drank/paid INPUT rows echoed from the STORED children (never
# derived from shares — Pitfall 5), and the FULL ReceiptRead receipt for the ACTIVE receipt (or
# None). All UNMARKED (sqlite-fast) — these are correctness assertions (CLAUDE.md rule).
# --------------------------------------------------------------------------- #

#: Swap STORAGES['receipts'] to InMemoryStorage so attach_receipt never touches the filesystem
#: (the callable-storage seam, 04-RESEARCH Pitfall 3 — mirrors test_receipts_api.py).
_RECEIPTS_INMEMORY = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
    "receipts": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
}


def test_detail_carries_components_rows_and_receipt():
    """The enriched detail (Plan 06-02) carries food/alcohol components as STRINGS, the
    participations/payments/alcohol_lines INPUT rows, and the receipt null -> present -> null
    lifecycle (full ReceiptRead shape with the auth-gated receipt-detail url)."""
    owner, trip, category, people = _trip_with_people(n_people=3, supports_alcohol=True)
    a, b, c = people

    # Total 30.00 = food 24.00 + a 6.00 by-item alcohol line. All three eat AND drink so the split
    # is valid (a positive alcohol component requires >= 1 drinker — domain.split guard), and the
    # clean component split holds: food 2400 over 3 eaters, alcohol 600 over 3 drinkers.
    result, created = services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("30.00"),
        participations=[_participation(p, ate=True, drank=True) for p in (a, b, c)],
        alcohol=[{"kind": "item", "unit_price": Decimal("6.00"), "qty": Decimal("1")}],
        payments=[_payment(a, "30.00")],
    )
    assert created is True

    # 1. Components are NESTED in breakdown and are exact decimal STRINGS (CC-38), never floats.
    breakdown = result["breakdown"]
    assert breakdown["food_component"] == "24.00"
    assert breakdown["alcohol_component"] == "6.00"
    assert isinstance(breakdown["food_component"], str)
    assert isinstance(breakdown["alcohol_component"], str)
    # food + alcohol == total (INV-2) holds on the serialized strings too.
    assert Decimal(breakdown["food_component"]) + Decimal(breakdown["alcohol_component"]) == Decimal(
        "30.00"
    )

    # 2. participations echo the STORED rows (ids + ate/drank booleans) — NOT derived from shares.
    assert {"person": a.id, "ate": True, "drank": True} in result["participations"]
    assert len(result["participations"]) == 3

    # 3. payments echo the stored payer rows; amount is a STRING (CC-38), field name "payer".
    # Ф6 widened the echoed payment row with `paid_on` — NULL for an ordinary bill, where the
    # expense's own date already answers "when". Asserted as the whole row so a future field is
    # caught here rather than silently sailing past a subset check.
    assert {"payer": a.id, "amount": "30.00", "paid_on": None} in result["payments"]

    # 4. alcohol_lines echo the stored line; unit_price + qty are STRINGS (CC-38 / CC-47b). qty is a
    #    4-dp DecimalField -> "1.0000" (cosmetic width; the frontend qty is z.string()).
    assert len(result["alcohol_lines"]) == 1
    line = result["alcohol_lines"][0]
    assert line["kind"] == "item"
    assert line["unit_price"] == "6.00"
    assert isinstance(line["qty"], str)
    assert Decimal(line["qty"]) == Decimal("1")

    # 5. receipt is None at create time (no ReceiptPhoto exists yet).
    assert result["receipt"] is None

    # --- receipt lifecycle: attach -> present, detach -> null (RCPT-02) ---
    expense = Expense.objects.get(trip=trip)
    with override_settings(STORAGES=_RECEIPTS_INMEMORY):
        # attach a tiny valid in-memory PNG (the Phase-4 image-bytes helper — no new bytes authored).
        services.attach_receipt(
            expense=expense, actor=owner, uploaded_file=make_upload(name="r.png")
        )
        attached = services._serialize_expense_result(expense)
        # receipt now carries the FULL ReceiptRead shape: an id + the auth-gated receipt-detail url.
        assert attached["receipt"] is not None
        assert attached["receipt"]["id"] is not None
        assert "/api/receipts/" in attached["receipt"]["url"]

        # detach (soft-delete) -> the ACTIVE manager no longer surfaces it -> receipt is None again.
        receipt = expense.receipts.get(pk=attached["receipt"]["id"])
        services.detach_receipt(receipt=receipt, actor=owner, reason="wrong photo")
        detached = services._serialize_expense_result(expense)
        assert detached["receipt"] is None
