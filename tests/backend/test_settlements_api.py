"""Settlement lifecycle API + the recompute-on-read balances endpoint (SETTLE-01/02).

End-to-end proof of the four Plan-04 Task-1 behaviors, all UNMARKED (sqlite-fast — these are
correctness + security assertions that MUST run on every default ``pytest``, the same precedent
as test_expenses_idor.py):

  * SETTLE-01/02 (settlement reduces the edge): payer A owes B exactly X via an expense; ``POST
    /api/settlements/`` "A paid B X" (member); ``GET /api/trips/{id}/balances/`` shows the A<->B
    edge cleared; the settlement appears in ``GET /api/settlements/?trip=<id>`` history.
  * balances recompute-on-read: after a settlement AND after soft-deleting an expense, balances
    reflect the CURRENT active ledger (no stale stored value).
  * settlement soft-delete (CC-67): ``DELETE /api/settlements/{id}/`` with a reason disables it
    (contributes 0 — the edge re-opens), still visible flagged in history; re-DELETE -> 409.
  * IDOR (T-03-17/18): a non-member gets ``[]`` on the list, 404 on detail/write, 401 unauth; a
    settlement referencing a payer from another trip -> 400 (same-trip CR-01 guard).
"""

import datetime

import pytest

from apps.expenses.models import Expense, Participation, Payment, Settlement
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers — a trip where payer A owes B exactly X (B paid the whole bill, both ate).
# --------------------------------------------------------------------------- #
def _trip_a_owes_b(owner, total="40.00"):
    """Build a trip with two self-settling payers A, B where A owes B exactly total/2.

    B pays the whole ``total`` for a bill both A and B ate equally, so A's share rolls up to A
    and B is the sole creditor -> a single A->B edge of ``total/2`` (the canonical "one person
    paid, split evenly" case). Returns ``(trip, cat, a, b, expense)``.
    """
    trip = create_trip(name="Greek Island", created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    b = Person.objects.create(trip=trip, display_name="B")
    expense = Expense.objects.create(
        trip=trip, category=cat, date=datetime.date.today(), total=total,
        overlay_snapshot=[], created_by=owner,
    )
    Payment.objects.create(expense=expense, trip=trip, payer=b, amount=total)
    Participation.objects.create(expense=expense, trip=trip, person=a, ate=True, drank=False)
    Participation.objects.create(expense=expense, trip=trip, person=b, ate=True, drank=False)
    return trip, cat, a, b, expense


def _edge_between(balances, p, q):
    """Return the (debtor, creditor, amount) edge between p and q in a balances payload, or None."""
    for edge in balances["edges"]:
        if {edge["debtor"], edge["creditor"]} == {p.id, q.id}:
            return edge
    return None


# --------------------------------------------------------------------------- #
# SETTLE-01/02 — record a settlement, it reduces the edge end-to-end + appears in history
# --------------------------------------------------------------------------- #
def test_settlement_clears_the_edge_end_to_end(api_client):
    """A owes B 20; POST 'A paid B 20'; the A<->B balance edge clears; it's in history."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    # Before: A owes B exactly 20.00.
    before = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    edge = _edge_between(before, a, b)
    assert edge is not None
    assert edge["debtor"] == a.id and edge["creditor"] == b.id
    assert edge["amount"] == "20.00"

    # Record "A paid B 20.00".
    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "20.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    settlement_id = resp.json()["id"]
    # Money is a STRING on the wire (CC-38), and server-set fields are correct.
    assert isinstance(resp.json()["amount"], str)
    assert resp.json()["trip"] == trip.id
    assert resp.json()["status"] == "active"
    assert resp.json()["created_by"] == owner.id

    # After: the A<->B edge is gone (the debt is settled).
    after = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert _edge_between(after, a, b) is None

    # The settlement appears in the history list.
    history = api_client.get(f"/api/settlements/?trip={trip.id}")
    assert history.status_code == 200
    ids = [row["id"] for row in history.json()["results"]]
    assert settlement_id in ids


def test_over_settlement_flips_the_edge(api_client):
    """A owes B 20; 'A paid B 25' -> B now owes A 5 (the A2 over-settle flip, end-to-end)."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "25.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 201, resp.content

    after = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    edge = _edge_between(after, a, b)
    assert edge is not None
    # Now B owes A 5.00 (the direction flipped).
    assert edge["debtor"] == b.id and edge["creditor"] == a.id
    assert edge["amount"] == "5.00"


# --------------------------------------------------------------------------- #
# Recompute-on-read — balances reflect the CURRENT active ledger (no stale stored value)
# --------------------------------------------------------------------------- #
def test_balances_recompute_after_settlement_and_expense_softdelete(api_client):
    """After a settlement AND a soft-deleted expense, balances reflect the live active ledger."""
    owner = UserFactory()
    trip, _cat, a, b, expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    # Settle half of it: 'A paid B 10' -> A still owes B 10.
    api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    mid = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    edge = _edge_between(mid, a, b)
    assert edge["debtor"] == a.id and edge["creditor"] == b.id and edge["amount"] == "10.00"

    # Soft-delete the expense -> its leg drops out; only the settlement remains, so the sign
    # flips (A has now "paid" B 10 against a now-empty bill -> B owes A 10) — recompute-on-read,
    # never a stale stored balance (CC-67 re-opens the netted pair from the dropped leg).
    api_client.delete(f"/api/expenses/{expense.id}/", {"reason": "wrong bill"}, format="json")
    after = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    edge2 = _edge_between(after, a, b)
    assert edge2 is not None
    assert edge2["debtor"] == b.id and edge2["creditor"] == a.id and edge2["amount"] == "10.00"


# --------------------------------------------------------------------------- #
# Settlement soft-delete — contributes 0, still flagged in history, re-DELETE -> 409
# --------------------------------------------------------------------------- #
def test_settlement_softdelete_contributes_zero_and_flagged_in_history(api_client):
    """DELETE a settlement -> it contributes 0 (edge re-opens), still visible flagged; re-DELETE 409."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    # Settle fully, then soft-delete the settlement.
    created = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "20.00", "date": TODAY},
        format="json",
    ).json()
    sid = created["id"]

    # Edge cleared while the settlement is active.
    assert _edge_between(api_client.get(f"/api/trips/{trip.id}/balances/").json(), a, b) is None

    # Soft-delete with a reason.
    deleted = api_client.delete(f"/api/settlements/{sid}/", {"reason": "entered twice"}, format="json")
    assert deleted.status_code == 204

    # The edge RE-OPENS (the disabled settlement contributes 0 — recompute-on-read).
    reopened = _edge_between(api_client.get(f"/api/trips/{trip.id}/balances/").json(), a, b)
    assert reopened is not None
    assert reopened["debtor"] == a.id and reopened["creditor"] == b.id and reopened["amount"] == "20.00"

    # Still visible in the history list, flagged disabled.
    history = api_client.get(f"/api/settlements/?trip={trip.id}").json()["results"]
    row = next(r for r in history if r["id"] == sid)
    assert row["status"] == "disabled"

    # A re-DELETE of the already-disabled settlement is a 409 conflict (CC-71), not a 404.
    again = api_client.delete(f"/api/settlements/{sid}/", {"reason": "again"}, format="json")
    assert again.status_code == 409
    assert again.json()["code"] == "ALREADY_DISABLED"


def test_settlement_delete_requires_reason(api_client):
    """A DELETE with a blank reason -> 400 REASON_REQUIRED (accountability), not a 409/204."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=owner)
    sid = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "20.00", "date": TODAY},
        format="json",
    ).json()["id"]

    resp = api_client.delete(f"/api/settlements/{sid}/", {"reason": "   "}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "REASON_REQUIRED"


def test_settlement_restore_reenables(api_client):
    """POST /{id}/restore/ re-enables a disabled settlement; restore-of-active -> 409 NOT_DISABLED."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=owner)
    sid = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "20.00", "date": TODAY},
        format="json",
    ).json()["id"]

    # Restoring an ACTIVE settlement is a 409 (it is not disabled).
    assert api_client.post(f"/api/settlements/{sid}/restore/", {"reason": "x"}, format="json").status_code == 409

    # Disable then restore -> active again, edge clears once more.
    api_client.delete(f"/api/settlements/{sid}/", {"reason": "oops"}, format="json")
    restored = api_client.post(f"/api/settlements/{sid}/restore/", {"reason": "undo"}, format="json")
    assert restored.status_code == 200
    assert restored.json()["status"] == "active"
    assert _edge_between(api_client.get(f"/api/trips/{trip.id}/balances/").json(), a, b) is None


# --------------------------------------------------------------------------- #
# IDOR (T-03-17/18) — non-member [] / 404 / 401; cross-trip payer -> 400
# --------------------------------------------------------------------------- #
def test_nonmember_gets_empty_settlement_list(api_client):
    """A non-member gets [] on the settlement list (the list-view IDOR check — Pitfall 10)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount="10.00",
        date=datetime.date.today(), created_by=owner,
    )
    api_client.force_authenticate(user=outsider)
    resp = api_client.get(f"/api/settlements/?trip={trip.id}")
    assert resp.status_code == 200
    assert resp.json()["results"] == []


def test_nonmember_404_on_settlement_detail_and_writes(api_client):
    """A non-member gets 404 on detail / DELETE / restore of another trip's settlement."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    s = Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount="10.00",
        date=datetime.date.today(), created_by=owner,
    )
    api_client.force_authenticate(user=outsider)

    assert api_client.get(f"/api/settlements/{s.id}/").status_code == 404
    assert api_client.delete(f"/api/settlements/{s.id}/", {"reason": "hijack"}, format="json").status_code == 404
    assert api_client.post(f"/api/settlements/{s.id}/restore/", {"reason": "x"}, format="json").status_code == 404
    # The balances singleton 404s a non-member too (T-03-17).
    assert api_client.get(f"/api/trips/{trip.id}/balances/").status_code == 404

    s.refresh_from_db()
    assert s.status == "active"


def test_nonmember_cannot_create_settlement_in_foreign_trip(api_client):
    """A non-member POSTing a settlement into a foreign trip gets 404 — never a cross-trip create."""
    owner = UserFactory()
    outsider = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 404, resp.content
    assert Settlement.objects.filter(trip=trip).count() == 0


def test_unauthenticated_401_on_settlement_routes(api_client):
    """An unauthenticated request to any settlement / balances route is 401."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    s = Settlement.objects.create(
        trip=trip, from_payer=a, to_payer=b, amount="10.00",
        date=datetime.date.today(), created_by=owner,
    )
    assert api_client.get(f"/api/settlements/?trip={trip.id}").status_code == 401
    assert api_client.get(f"/api/settlements/{s.id}/").status_code == 401
    assert api_client.post("/api/settlements/", {}, format="json").status_code == 401
    assert api_client.delete(f"/api/settlements/{s.id}/").status_code == 401
    assert api_client.get(f"/api/trips/{trip.id}/balances/").status_code == 401


def test_cross_trip_payer_reference_400(api_client):
    """A settlement whose to_payer belongs to T2 -> 400 (same-trip CR-01 guard), nothing persisted."""
    member = UserFactory()
    trip_a, _cat, a, _b, _expense = _trip_a_owes_b(member)
    trip_b = create_trip(name="B", created_by=member)  # same member owns both -> fully authorized.
    b_foreign = Person.objects.create(trip=trip_b, display_name="B-foreign")
    api_client.force_authenticate(user=member)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip_a.id, "from_payer": a.id, "to_payer": b_foreign.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "from_payer" in resp.json()
    assert Settlement.objects.filter(trip=trip_a).count() == 0


def test_self_settlement_rejected_400(api_client):
    """from_payer == to_payer -> 400 (a self-transfer is degenerate), nothing persisted."""
    owner = UserFactory()
    trip, _cat, a, _b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": a.id, "amount": "10.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "to_payer" in resp.json()
    assert Settlement.objects.filter(trip=trip).count() == 0


def test_negative_settlement_amount_400_not_500(api_client):
    """CR-02: a NEGATIVE settlement amount -> clean 400, NOT a 500, nothing persisted.

    Settlements have no engine validation, so the ``ck_settlement_amount_nonneg`` DB CHECK was the
    ONLY defense and could only surface as an unhandled IntegrityError -> 500 + stack-trace leak
    (T-03-01). The serializer ``validate_amount`` guard rejects ``amount < 0`` BEFORE the persist.
    """
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "-10.00", "date": TODAY},
        format="json",
    )
    assert resp.status_code == 400, resp.content
    assert "amount" in resp.json()
    assert Settlement.objects.filter(trip=trip).count() == 0


def test_mass_assignment_ignored_on_settlement(api_client):
    """A POST forging created_by/status is ignored — created_by is the request user, status active."""
    owner = UserFactory()
    other = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/settlements/",
        {
            "trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": "10.00", "date": TODAY,
            "created_by": other.id, "status": "disabled",  # forged server-set fields.
        },
        format="json",
    )
    assert resp.status_code == 201, resp.content
    s = Settlement.objects.get(id=resp.json()["id"])
    assert s.created_by_id == owner.id
    assert s.status == "active"


# --------------------------------------------------------------------------- #
# Server-side ?trip= list filtering — a two-trip user gets only the requested trip's settlements
# --------------------------------------------------------------------------- #
def test_settlement_list_trip_filter_isolates_to_requested_trip(api_client):
    """A user in BOTH trip A and B gets ONLY A's settlements on GET /api/settlements/?trip=A.

    Before the additive ?trip= narrowing the list was scoped by membership alone, so a multi-trip
    user saw every trip's settlements. The membership scope (IDOR guard) is preserved — the filter
    only narrows within the user's own trips.
    """
    owner = UserFactory()
    trip_a, _cat_a, a_a, b_a, _exp_a = _trip_a_owes_b(owner, total="40.00")
    trip_b, _cat_b, a_b, b_b, _exp_b = _trip_a_owes_b(owner, total="40.00")
    s_a = Settlement.objects.create(
        trip=trip_a, from_payer=a_a, to_payer=b_a, amount="10.00",
        date=datetime.date.today(), created_by=owner,
    )
    s_b = Settlement.objects.create(
        trip=trip_b, from_payer=a_b, to_payer=b_b, amount="10.00",
        date=datetime.date.today(), created_by=owner,
    )
    api_client.force_authenticate(user=owner)

    resp = api_client.get(f"/api/settlements/?trip={trip_a.id}")
    assert resp.status_code == 200, resp.content
    ids = {row["id"] for row in resp.json()["results"]}
    assert s_a.id in ids
    assert s_b.id not in ids


# --------------------------------------------------------------------------- #
# Idempotency on POST /api/settlements/ (review finding 41)
#
# A settlement is the most literal money row in the app — «А отдал Б €20» — and it had NO dedupe
# whatsoever: a double tap or one retried request after a timeout recorded the transfer twice and
# quietly wiped a debt that was only half paid. Unlike every other deduped write, its replayable
# target is not an Expense, which is why ``IdempotencyKey`` grew a nullable ``settlement`` FK
# (migration 0009) instead of the transfer being wedged into the expense column.
# --------------------------------------------------------------------------- #
def _post_settlement(client, trip, a, b, *, amount="20.00", key=None, date=TODAY):
    return client.post(
        "/api/settlements/",
        {"trip": trip.id, "from_payer": a.id, "to_payer": b.id, "amount": amount, "date": date},
        format="json",
        **({"HTTP_IDEMPOTENCY_KEY": key} if key else {}),
    )


def test_repeated_settlement_under_one_key_records_the_transfer_once(api_client):
    """A owes B €20; the same POST arrives twice under one key -> ONE row, and B is not overpaid."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    first = _post_settlement(api_client, trip, a, b, key="tap-1")
    assert first.status_code == 201, first.content
    second = _post_settlement(api_client, trip, a, b, key="tap-1")
    # 200, not 201: the transfer was not created a second time (the same reading the composite
    # expense create has always had).
    assert second.status_code == 200, second.content
    assert second.json()["id"] == first.json()["id"]

    assert Settlement.objects.filter(trip=trip).count() == 1
    # THE MONEY: the €20 debt is cleared, NOT flipped to «B owes A €20» by a phantom second €20.
    after = api_client.get(f"/api/trips/{trip.id}/balances/").json()
    assert _edge_between(after, a, b) is None


def test_settlement_without_a_key_still_records_both_transfers(api_client):
    """Dedupe is the header, and two keyless €20 transfers are two real transfers.

    Pinned deliberately: a future change that starts collapsing keyless duplicates would be
    erasing money someone actually handed over in two instalments.
    """
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    assert _post_settlement(api_client, trip, a, b, amount="10.00").status_code == 201
    assert _post_settlement(api_client, trip, a, b, amount="10.00").status_code == 201
    assert Settlement.objects.filter(trip=trip).count() == 2


def test_the_same_settlement_key_over_a_different_amount_is_a_conflict(api_client):
    """«Fix the amount and tap again» must not replay the original — it is a different transfer."""
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    assert _post_settlement(api_client, trip, a, b, amount="20.00", key="tap-2").status_code == 201
    clash = _post_settlement(api_client, trip, a, b, amount="25.00", key="tap-2")
    assert clash.status_code == 409
    assert clash.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    assert Settlement.objects.filter(trip=trip).count() == 1


def test_a_settlement_key_pointing_at_a_deleted_transfer_is_a_conflict(api_client):
    """Replaying a tombstone would answer «paid» over a transfer that no longer counts.

    Same rule the expense replay already keeps: the row is loaded through ``select_related`` (so
    the ACTIVE-only manager does not hide it), the deletion is noticed, and the caller is told to
    rotate the key rather than handed a 200 about money that is back on the books.
    """
    owner = UserFactory()
    trip, _cat, a, b, _expense = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    created = _post_settlement(api_client, trip, a, b, key="tap-3")
    assert created.status_code == 201
    settlement_id = created.json()["id"]
    assert api_client.delete(
        f"/api/settlements/{settlement_id}/", {"reason": "записали дважды"}, format="json"
    ).status_code == 204

    replay = _post_settlement(api_client, trip, a, b, key="tap-3")
    assert replay.status_code == 409
    assert replay.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    # The debt is genuinely back, and the rejected replay did not re-create the transfer.
    assert Settlement.objects.filter(trip=trip).count() == 0
    assert _edge_between(api_client.get(f"/api/trips/{trip.id}/balances/").json(), a, b) is not None


def test_a_settlement_key_does_not_replay_across_trips(api_client):
    """The key is scoped to the trip (T-03-08), so the same string in trip 2 is a fresh request."""
    owner = UserFactory()
    trip_one, _c1, a1, b1, _e1 = _trip_a_owes_b(owner, total="40.00")
    trip_two, _c2, a2, b2, _e2 = _trip_a_owes_b(owner, total="40.00")
    api_client.force_authenticate(user=owner)

    assert _post_settlement(api_client, trip_one, a1, b1, key="shared").status_code == 201
    # Same key, other trip: a NEW transfer, not a cross-trip replay of the first trip's row.
    other = _post_settlement(api_client, trip_two, a2, b2, key="shared")
    assert other.status_code == 201
    assert other.json()["trip"] == trip_two.id
    assert Settlement.objects.filter(trip=trip_one).count() == 1
    assert Settlement.objects.filter(trip=trip_two).count() == 1
