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

import contextlib
from decimal import Decimal

import pytest
from django.core.files.storage import InMemoryStorage

from apps.audit.models import AuditLogEntry
from apps.expenses import services
from apps.expenses.models import (
    AlcoholLine,
    Expense,
    IdempotencyKey,
    Participation,
    Payment,
    PersonalItem,
    ReceiptPhoto,
    Settlement,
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

@contextlib.contextmanager
def _inmemory_receipt_storage():
    """Point ``ReceiptPhoto.file`` at a fresh in-memory store for the duration of the block.

    THE FIELD, NOT THE ``STORAGES`` SETTING. ``FileField.__init__`` resolves its callable storage
    once at import and keeps the instance, so ``override_settings(STORAGES=...)`` — which is what
    this block used to do — never reached the field, and ``attach_receipt`` wrote real bytes into
    ``backend/media/receipts`` every time this test ran. See
    ``apps.expenses.models._receipt_storage`` and the fixture in ``test_receipts_api.py``.
    """
    field = ReceiptPhoto._meta.get_field("file")
    previous = field.storage
    field.storage = InMemoryStorage()
    try:
        yield
    finally:
        field.storage = previous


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
    # expense's own date already answers "when". Review-3 widened it again with `recorded_by`: the
    # ACCOUNT that filed the row, as distinct from `payer`, the WALLET it credits — «Внести
    # остаток» lets any member name any payer, so those two are genuinely different facts and only
    # the second was ever visible. Asserted as the whole row so a future field is caught here
    # rather than silently sailing past a subset check.
    assert {
        "payer": a.id,
        "amount": "30.00",
        "paid_on": None,
        "recorded_by": {"user": owner.id, "name": None},
    } in result["payments"]

    # 4. alcohol_lines echo the stored line; unit_price + qty are STRINGS (CC-38 / CC-47b). qty is a
    #    4-dp DecimalField -> "1.0000" (cosmetic width; the frontend qty is z.string()).
    assert len(result["alcohol_lines"]) == 1
    line = result["alcohol_lines"][0]
    assert line["kind"] == "item"
    assert line["unit_price"] == "6.00"
    assert isinstance(line["qty"], str)
    assert Decimal(line["qty"]) == Decimal("1")

    # 5. receipt is None at create time (no ReceiptPhoto exists yet), and the review-3 list it is
    #    now the head of is empty. The two never disagree — the singular field is DERIVED.
    assert result["receipt"] is None
    assert result["receipts"] == []

    # --- receipt lifecycle: attach -> present, detach -> null (RCPT-02) ---
    expense = Expense.objects.get(trip=trip)
    with _inmemory_receipt_storage():
        # attach a tiny valid in-memory PNG (the Phase-4 image-bytes helper — no new bytes authored).
        services.attach_receipt(
            expense=expense, actor=owner, uploaded_file=make_upload(name="r.png")
        )
        attached = services._serialize_expense_result(expense)
        # receipt now carries the FULL ReceiptRead shape: an id + the auth-gated receipt-detail url.
        assert attached["receipt"] is not None
        assert attached["receipt"]["id"] is not None
        assert "/api/receipts/" in attached["receipt"]["url"]
        # ...and it is exactly the head of the list (review-3 findings 17/25).
        assert attached["receipts"] == [attached["receipt"]]

        # detach (soft-delete) -> the ACTIVE manager no longer surfaces it -> receipt is None again.
        receipt = expense.receipts.get(pk=attached["receipt"]["id"])
        services.detach_receipt(receipt=receipt, actor=owner, reason="wrong photo")
        detached = services._serialize_expense_result(expense)
        assert detached["receipt"] is None
        assert detached["receipts"] == []


# --------------------------------------------------------------------------- #
# Ф2 (phase 2) — personal line items at the SERVICE layer.
#
# These pin the four edits in ``services.py`` where a miss is silent rather than loud: the
# ORM->DTO mapping (a dropped dish makes money vanish), the edit hard-replace (an orphan dish
# inflates one person's share forever), the audit child snapshot (a dish-only edit destroys the
# prior split with no recoverable trace — the EXP-2 regression through a new door), and the
# idempotency payload hash (a corrected resubmit replays the ORIGINAL bill and reports success).
# All UNMARKED (sqlite-fast) — correctness assertions (CLAUDE.md rule).
# --------------------------------------------------------------------------- #
def _dish(person, amount, title=""):
    return {"person": person.id, "title": title, "amount": Decimal(amount)}


def _greek_couples():
    """3 married couples, one spouse settling for the pair — the project's first economic subject.

    Returns ``(owner, trip, category, people)`` where ``people`` maps display name -> Person.
    Женя / Толя / Тимофей are self-settling payer NODES; Аня / Оля / Юля roll up onto them.
    """
    owner = UserFactory()
    trip = create_trip(name="Greek Island", created_by=owner)
    category = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    zhenya = Person.objects.create(trip=trip, display_name="Женя")
    tolya = Person.objects.create(trip=trip, display_name="Толя")
    timofey = Person.objects.create(trip=trip, display_name="Тимофей")
    people = {
        "Женя": zhenya,
        "Толя": tolya,
        "Тимофей": timofey,
        "Аня": Person.objects.create(trip=trip, display_name="Аня", settled_by=zhenya),
        "Оля": Person.objects.create(trip=trip, display_name="Оля", settled_by=tolya),
        "Юля": Person.objects.create(trip=trip, display_name="Юля", settled_by=timofey),
    }
    return owner, trip, category, people


def test_dish_charges_owners_payer_node():
    """THE flagship couples case: Юля's own €24.40 dish lands ENTIRELY on Тимофей's payer node.

    108.00 shared food over the five eaters (21.60 each) + 54.00 alcohol over the two drinkers
    (27.00 each) + Юля's exact 24.40 == 186.40. Roll-up is plain integer addition onto the
    settling payer, so the dish arrives WHOLE — never re-rounded, never diluted across the couple.
    """
    owner, trip, category, p = _greek_couples()

    result, created = services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-08-21",
        total=Decimal("186.40"),
        participations=[
            _participation(p["Женя"], ate=True, drank=True),
            _participation(p["Аня"], ate=True),
            _participation(p["Толя"], ate=True, drank=True),
            _participation(p["Оля"], ate=True),
            _participation(p["Тимофей"], ate=True),
            _participation(p["Юля"], ate=False),  # she ate none of the shared meze
        ],
        alcohol=[{"kind": "item", "unit_price": Decimal("54.00"), "qty": Decimal("1")}],
        personal_items=[_dish(p["Юля"], "24.40", "Отдельно: Юля")],
        payments=[_payment(p["Женя"], "100.00"), _payment(p["Толя"], "86.40")],
    )
    assert created is True

    breakdown = result["breakdown"]
    assert breakdown["food_component"] == "108.00"
    assert breakdown["alcohol_component"] == "54.00"
    assert breakdown["personal_component"] == "24.40"

    individual = {row["person"]: row["amount"] for row in breakdown["per_individual"]}
    assert individual[p["Юля"].id] == "24.40"          # the dish, and nothing else
    assert individual[p["Тимофей"].id] == "21.60"      # his own share of the shared food
    assert sum(Decimal(v) for v in individual.values()) == Decimal("186.40")

    charge = {row["payer"]: row["amount"] for row in breakdown["per_payer_charge"]}
    # 21.60 (Тимофей's food) + 24.40 (Юля's dish, WHOLE) — the flagship assertion.
    assert charge[p["Тимофей"].id] == "46.00"
    assert p["Юля"].id not in charge  # a dependent holds no balance of her own
    assert sum(Decimal(v) for v in charge.values()) == Decimal("186.40")

    # And the trip nets: Тимофей owes Женя 29.80 and Толя 16.20.
    edges = {(e["debtor"], e["creditor"]): e["amount"] for e in result["balances"]["edges"]}
    assert edges == {
        (p["Тимофей"].id, p["Женя"].id): "29.80",
        (p["Тимофей"].id, p["Толя"].id): "16.20",
    }


def test_build_expense_input_carries_dishes_but_never_their_titles():
    """D1 at the bridge: the DTO the engine receives has ``person_id`` + ``amount_minor`` only.

    A label must not be able to perturb a split (or an ``ExpenseInput`` hash), so ``title`` stops
    at the ORM row and the serializer. This is the mapping edit that, if missed, silently drops
    every dish: the rows persist, the response looks plausible, and the money quietly vanishes.
    """
    owner, trip, category, p = _greek_couples()
    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-08-21",
        total=Decimal("30.00"),
        participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
        alcohol=[],
        personal_items=[_dish(p["Юля"], "12.00", "стейк")],
        payments=[_payment(p["Женя"], "30.00")],
    )
    expense = Expense.objects.get(trip=trip)
    dto = services._build_expense_input(expense, services._exponent_for(trip))

    assert len(dto.personal_items) == 1
    item = dto.personal_items[0]
    assert item.person_id == p["Юля"].id
    assert item.amount_minor == 1200  # integer MINOR units at the boundary — never float
    assert not hasattr(item, "title")
    # The DTO stays hashable/frozen with dishes on board.
    assert hash(dto) == hash(services._build_expense_input(expense, 2))


def test_personal_item_rejection_rolls_back_entire_write():
    """A rejected dish persists NOTHING: the expense, its children and the dish all roll back.

    Persist-then-validate under ``atomic()`` — the dish rows are written BEFORE the engine call,
    so the rollback is what makes the pattern safe.
    """
    owner, trip, category, p = _greek_couples()
    with pytest.raises(DomainValidationError) as exc_info:
        services.create_expense(
            trip=trip,
            actor=owner,
            category=category,
            date="2026-08-21",
            total=Decimal("30.00"),
            participations=[_participation(p["Женя"])],
            alcohol=[],
            # Юля has no participation row on this bill -> her dish's money would VANISH from
            # split_expense's output (it is keyed on participation rows) with no exception.
            personal_items=[_dish(p["Юля"], "12.00")],
            payments=[_payment(p["Женя"], "30.00")],
        )
    assert exc_info.value.code == "PERSONAL_ITEM_UNKNOWN_PERSON"
    assert not Expense.all_objects.filter(trip=trip).exists()
    assert not PersonalItem.all_objects.filter(trip=trip).exists()
    assert not Participation.objects.filter(trip=trip).exists()
    assert not Payment.objects.filter(trip=trip).exists()
    assert not AuditLogEntry.objects.filter(trip=trip, action="create").exists()


def test_edit_replaces_personal_items():
    """PINS the hard-replace: the OLD dish rows are gone and the NEW ones are present.

    Missing the delete leaves an orphan dish on every edit — silently inflating one person's share
    forever. Missing the recreate silently drops the dishes the client just sent.
    """
    owner, trip, category, p = _greek_couples()
    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[
            _participation(p["Женя"]),
            _participation(p["Тимофей"]),
            _participation(p["Юля"], ate=False),
        ],
        alcohol=[],
        personal_items=[_dish(p["Юля"], "10.00", "салат")],
        payments=[_payment(p["Женя"], "40.00")],
    )
    expense = Expense.objects.get(trip=trip)
    original_ids = set(PersonalItem.objects.filter(expense=expense).values_list("id", flat=True))
    assert len(original_ids) == 1

    result = services.edit_expense(
        expense=expense,
        actor=owner,
        reason="Юля взяла другое блюдо, и Тимофей тоже",
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[
            _participation(p["Женя"]),
            _participation(p["Тимофей"], ate=False),
            _participation(p["Юля"], ate=False),
        ],
        alcohol=[],
        personal_items=[_dish(p["Юля"], "14.00", "рыба"), _dish(p["Тимофей"], "6.00", "суп")],
        payments=[_payment(p["Женя"], "40.00")],
    )

    rows = PersonalItem.objects.filter(expense=expense)
    assert rows.count() == 2  # replaced wholesale, not appended
    assert not set(rows.values_list("id", flat=True)) & original_ids  # the old row is GONE
    # No tombstoned orphan either — the children are hard-replaced like every sibling.
    assert PersonalItem.all_objects.filter(expense=expense).count() == 2
    assert {(r.person_id, r.amount, r.title) for r in rows} == {
        (p["Юля"].id, Decimal("14.00"), "рыба"),
        (p["Тимофей"].id, Decimal("6.00"), "суп"),
    }
    assert result["breakdown"]["personal_component"] == "20.00"
    assert result["breakdown"]["food_component"] == "20.00"  # 40.00 − 20.00, over Женя alone

    # And an edit back to NO dishes leaves nothing behind.
    services.edit_expense(
        expense=expense,
        actor=owner,
        reason="все ели общее",
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[
            _participation(p["Женя"]),
            _participation(p["Тимофей"]),
            _participation(p["Юля"]),
        ],
        alcohol=[],
        payments=[_payment(p["Женя"], "40.00")],
    )
    assert PersonalItem.all_objects.filter(expense=expense).count() == 0


def test_edit_audit_before_after_carries_personal_items():
    """PINS ``_serialize_children``: a DISH-ONLY edit must leave a recoverable before/after trace.

    A dish is the one child that can move a lot of money while ``total``, ``participations``,
    ``payments`` and ``alcohol`` all stay byte-identical. Without the dish rows in the audit
    snapshot, this edit writes an IDENTICAL before/after and destroys the prior split with no way
    to reconstruct it (EXP-2) — the exact regression ``_serialize_children`` exists to prevent.
    """
    owner, trip, category, p = _greek_couples()
    services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
        alcohol=[],
        personal_items=[_dish(p["Юля"], "10.00", "салат")],
        payments=[_payment(p["Женя"], "40.00")],
    )
    expense = Expense.objects.get(trip=trip)

    services.edit_expense(
        expense=expense,
        actor=owner,
        reason="блюдо стоило дороже",
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),          # unchanged
        participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
        alcohol=[],                      # unchanged
        personal_items=[_dish(p["Юля"], "18.00", "салат")],  # the ONLY difference
        payments=[_payment(p["Женя"], "40.00")],             # unchanged
    )

    entry = AuditLogEntry.objects.get(
        target_type="expenses.expense", target_id=expense.id, action="edit"
    )
    before_children = entry.before["_children"]
    after_children = entry.after["_children"]

    # Every OTHER child list is identical — the dish list is the only thing that moved.
    assert before_children["payments"] == after_children["payments"]
    assert before_children["participations"] == after_children["participations"]
    assert before_children["alcohol_lines"] == after_children["alcohol_lines"]
    assert before_children["personal_items"] != after_children["personal_items"]

    # The prior split is fully reconstructable from the append-only log.
    assert before_children["personal_items"] == [
        {"person_id": p["Юля"].id, "title": "салат", "amount": "10.00"}
    ]
    assert after_children["personal_items"] == [
        {"person_id": p["Юля"].id, "title": "салат", "amount": "18.00"}
    ]
    # Money in the audit is an exact decimal STRING (CC-38), jsonb-safe on both backends.
    assert isinstance(after_children["personal_items"][0]["amount"], str)
    # Without the dish rows the two snapshots would be indistinguishable — prove they would.
    assert entry.before != entry.after


def test_idempotency_payload_hash_includes_personal_items():
    """PINS the payload hash (the sharpest silent bug in the feature).

    A same-key resubmit that only corrects a dish MUST hash differently — otherwise it matches the
    stored hash, replays the ORIGINAL expense, and the app cheerfully reports success while the
    wrong number stands. The hash is still ORDER-insensitive, so a mere reorder still replays.
    """
    owner, trip, category, p = _greek_couples()
    common = dict(
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
        alcohol=[],
        payments=[_payment(p["Женя"], "40.00")],
    )

    no_dish = services._idempotency_payload_hash(**common)
    with_dish = services._idempotency_payload_hash(
        **common, personal_items=[_dish(p["Юля"], "10.00", "салат")]
    )
    repriced = services._idempotency_payload_hash(
        **common, personal_items=[_dish(p["Юля"], "12.00", "салат")]
    )
    reowned = services._idempotency_payload_hash(
        **common, personal_items=[_dish(p["Женя"], "10.00", "салат")]
    )
    retitled = services._idempotency_payload_hash(
        **common, personal_items=[_dish(p["Юля"], "10.00", "рыба")]
    )

    # Every logically-different payload hashes differently.
    assert len({no_dish, with_dish, repriced, reowned, retitled}) == 5

    # An omitted key and an explicit empty list are the SAME logical payload (back-compat).
    assert services._idempotency_payload_hash(**common, personal_items=[]) == no_dish

    # Row ORDER is still irrelevant — a reorder replays, never 409s.
    two_a = services._idempotency_payload_hash(
        **common,
        personal_items=[_dish(p["Юля"], "10.00", "салат"), _dish(p["Женя"], "5.00", "суп")],
    )
    two_b = services._idempotency_payload_hash(
        **common,
        personal_items=[_dish(p["Женя"], "5.00", "суп"), _dish(p["Юля"], "10.00", "салат")],
    )
    assert two_a == two_b


def test_dishes_survive_the_idempotent_replay_unchanged():
    """A same-key/same-payload resubmit replays the SAME expense with its dishes intact — one
    expense, one dish row, an identical ``expense`` + ``breakdown`` half of the body."""
    owner, trip, category, p = _greek_couples()
    kwargs = dict(
        actor=owner,
        category=category,
        date="2026-08-21",
        total=Decimal("40.00"),
        participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
        alcohol=[],
        personal_items=[_dish(p["Юля"], "10.00", "салат")],
        payments=[_payment(p["Женя"], "40.00")],
    )
    first, first_created = services.create_expense(trip=trip, idempotency_key="k", **kwargs)
    second, second_created = services.create_expense(trip=trip, idempotency_key="k", **kwargs)

    assert first_created is True and second_created is False
    assert Expense.objects.filter(trip=trip).count() == 1
    assert PersonalItem.objects.filter(trip=trip).count() == 1
    assert first["expense"] == second["expense"]
    assert first["breakdown"] == second["breakdown"]
    assert first["personal_items"] == second["personal_items"]


def test_balances_fold_prefetches_dishes_instead_of_n_plus_one():
    """PINS the prefetch: the balances fold costs a CONSTANT number of queries no matter how many
    dish-bearing expenses the ledger holds.

    ``_build_expense_input`` now iterates ``expense.personal_items`` for EVERY active expense, so
    without ``personal_items`` in ``prefetch_related`` the single hottest read path in the app
    (every balances GET, and the tail of every create/edit/retrieve response) grows one extra
    query per bill. A count comparison rather than a fixed number, so the assertion survives any
    unrelated query-plan change elsewhere.
    """
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    owner, trip, category, p = _greek_couples()

    def _add_bill():
        services.create_expense(
            trip=trip,
            actor=owner,
            category=category,
            date="2026-08-21",
            total=Decimal("40.00"),
            participations=[_participation(p["Женя"]), _participation(p["Юля"], ate=False)],
            alcohol=[],
            personal_items=[_dish(p["Юля"], "10.00", "салат")],
            payments=[_payment(p["Женя"], "40.00")],
        )

    def _count():
        with CaptureQueriesContext(connection) as ctx:
            services.compute_trip_balances(trip)
        return len(ctx)

    _add_bill()
    one_bill = _count()
    _add_bill()
    _add_bill()
    three_bills = _count()

    assert Expense.objects.filter(trip=trip).count() == 3
    assert PersonalItem.objects.filter(trip=trip).count() == 3
    assert three_bills == one_bill, (
        f"balances fold went from {one_bill} to {three_bills} queries for 3 bills instead of 1 — "
        "personal_items is missing from prefetch_related"
    )

    # The same guarantee for the reports fold, which shares the mapper.
    def _reports_count():
        with CaptureQueriesContext(connection) as ctx:
            services.compute_trip_reports(trip)
        return len(ctx)

    reports_three = _reports_count()
    _add_bill()
    assert _reports_count() == reports_three


# --------------------------------------------------------------------------- #
# Review findings 21/41 — the two money writes that had NO dedupe, under the RACE.
#
# The single-caller behaviour is proved end to end at the API layer (test_bookings_api.py ::
# TestSettleIdempotency and test_settlements_api.py). What has to be proved HERE, at the service
# layer, is the property the API cannot show on sqlite-fast: when a concurrent identical submit
# reserved the (trip, key) row first, the losing transaction rolls back WHOLE — no orphan second
# Payment, no orphan second Settlement — and the winner is replayed. That is the entire reason the
# reservation is the last statement inside the atomic block rather than a step before it.
# --------------------------------------------------------------------------- #
def _lookup_missing_once(monkeypatch):
    """Make the FIRST ``_idempotency_lookup`` miss, as if the winner had not committed yet.

    The same deterministic stand-in for real concurrency the composite-create race test uses:
    sqlite-fast runs one connection, so the interleaving is simulated rather than raced.
    """
    real_lookup = services._idempotency_lookup
    calls = {"n": 0}

    def flaky_lookup(t, key):
        calls["n"] += 1
        return None if calls["n"] == 1 else real_lookup(t, key)

    monkeypatch.setattr(services, "_idempotency_lookup", flaky_lookup)


def test_settle_booking_race_rolls_back_the_duplicate_payment_and_replays_the_winner(monkeypatch):
    """The loser of a settle race commits NO second Payment and the total does not move twice."""
    owner, trip, category, people = _trip_with_people(n_people=2)
    a, b = people
    category.kind = Category.KIND_BOOKING
    category.save(update_fields=["kind"])

    created, _ = services.create_expense(
        trip=trip,
        actor=owner,
        category=category,
        date="2026-05-31",
        total=Decimal("50.00"),
        participations=[_participation(a), _participation(b)],
        alcohol=[],
        payments=[_payment(a, "50.00")],
        booking={"full_price": Decimal("240.00")},
    )
    expense = Expense.objects.get(id=created["expense"]["id"])

    # The WINNER's settle: committed, and its (trip, key) row reserved.
    services.settle_booking(
        expense=expense, actor=owner, amount=Decimal("50.00"), payer=b, idempotency_key="race"
    )
    expense.refresh_from_db()
    assert expense.total == Decimal("100.00")
    assert Payment.objects.filter(expense=expense).count() == 2

    # The LOSER: same key, same payload, but the fast-path replay misses (winner "not yet
    # visible"), so it does the whole write and only then hits unique(trip, key).
    _lookup_missing_once(monkeypatch)
    result = services.settle_booking(
        expense=expense, actor=owner, amount=Decimal("50.00"), payer=b, idempotency_key="race"
    )

    expense.refresh_from_db()
    # THE MONEY: still ONE instalment. A rolled-back-but-committed duplicate would read 150.00.
    assert expense.total == Decimal("100.00")
    assert Payment.objects.filter(expense=expense).count() == 2
    assert result["expense"]["total"] == "100.00"
    # And no second audit row claiming the money moved again.
    assert AuditLogEntry.objects.filter(
        target_type="expenses.expense", target_id=expense.id, action="edit"
    ).count() == 1


def test_create_settlement_race_rolls_back_the_duplicate_transfer_and_replays_the_winner(monkeypatch):
    """The loser of a settlement race commits NO second Settlement, and replays the winner's row."""
    owner, trip, _category, people = _trip_with_people(n_people=2)
    a, b = people

    winner, created = services.create_settlement(
        trip=trip,
        actor=owner,
        from_payer=a,
        to_payer=b,
        amount=Decimal("20.00"),
        date="2026-05-31",
        idempotency_key="race",
    )
    assert created is True

    _lookup_missing_once(monkeypatch)
    replayed, created_again = services.create_settlement(
        trip=trip,
        actor=owner,
        from_payer=a,
        to_payer=b,
        amount=Decimal("20.00"),
        date="2026-05-31",
        idempotency_key="race",
    )

    assert created_again is False
    assert replayed.pk == winner.pk
    assert Settlement.all_objects.filter(trip=trip).count() == 1
