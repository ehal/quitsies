"""Full CRUD + IDOR + fields matrix for the CATEGORIES surface (EXP-01 / EXP-03 / UX-10).

The executable Nyquist spec for ``/api/categories/`` — the endpoint the SPA fetches to resolve each
trip's REAL category ids + names, and (since UX-10) the endpoint through which a trip owns its own
expense vocabulary. v1 seeded three fixed categories and offered no write surface, so a real trip's
lodging, ferry tickets and taxis all had to be filed under «Магазин» and the reports screen answered
"where did the money go?" with one meaningless bucket.

Mirrors ``test_expenses_idor.py`` / ``test_person_write_api.py`` (the same ``api_client`` /
``UserFactory`` / ``create_trip`` analogs). What is proven here:

READ
  * a MEMBER GETs ``?trip=<id>`` -> 200; each row's keys are EXACTLY
    ``{id, name, supports_alcohol, kind, status}`` (explicit serializer fields, never ``__all__`` —
    T-02-19) and the seeded names are present;
  * a NON-MEMBER / missing ``?trip=`` / foreign trip each get ``[]`` — DRF object perms do NOT
    cover lists (Pitfall 10), so the membership-scoped queryset is the real list-IDOR guard
    (T-06-03);
  * the list carries TOMBSTONED categories too, so an expense filed under a since-removed category
    still resolves its NAME instead of degrading to «#id»;
  * an UNAUTHENTICATED request -> 401 (T-06-05).

WRITE (UX-10)
  * create / rename / flip the alcohol gate / remove, each audited;
  * duplicate name (case-insensitively) -> 400 ``CATEGORY_NAME_TAKEN``; blank name -> 400;
  * naming a FOREIGN or missing ``trip`` on create -> 404 before any insert (the CR-02 write hole);
  * removal is the audited SOFT-delete (blank reason -> 400 ``REASON_REQUIRED``), never a row
    deletion, and the trip's LAST active category cannot be removed (``CATEGORY_LAST_ACTIVE``);
  * turning ``supports_alcohol`` OFF once expenses are filed under the category -> 400
    ``CATEGORY_ALCOHOL_LOCKED`` — THE correctness guard: that flag is read LIVE by the engine on
    every balance recompute (it is not snapshotted per expense the way the payer overlay is), so the
    flip would silently re-split closed bills;
  * a user-created category is a first-class expense target (and rejects alcohol lines unless it
    supports them), while a REMOVED one can no longer receive new expenses.

ALL assertions are UNMARKED (sqlite-fast) — correctness + security checks that MUST run on every
default ``pytest`` (CLAUDE.md rule; same precedent as ``test_expenses_idor.py`` /
``test_isolation.py``).
"""

import datetime

import pytest

from apps.audit.models import AuditLogEntry
from apps.expenses.models import Expense
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _trip_with_categories(owner, name="Greek Island"):
    """A trip owned by ``owner`` seeded with the three default-style categories.

    ``create_trip`` makes the trip + the owner Membership (so ``owner`` is a member); the categories
    are seeded directly, exactly as ``setup_trip`` does for a real trip.
    """
    trip = create_trip(name=name, created_by=owner)
    Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    Category.objects.create(trip=trip, name="Store", supports_alcohol=False)
    Category.objects.create(trip=trip, name="Excursion", supports_alcohol=False)
    return trip


def _post_expense(api_client, trip, category, *, alcohol=None, drank=False):
    """File one minimal expense under ``category`` through the real composite endpoint."""
    person = Person.objects.create(trip=trip, display_name="Женя")
    body = {
        "trip": trip.id,
        "category": category.id,
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": person.id, "ate": True, "drank": drank}],
        "alcohol": alcohol or [],
        "payments": [{"payer": person.id, "amount": "30.00"}],
    }
    return api_client.post("/api/expenses/", body, format="json")


# =========================================================================== #
# READ
# =========================================================================== #
def test_member_sees_categories_with_explicit_fields(api_client):
    """A member GETs ``?trip=<id>`` -> 200; rows are EXACTLY ``{id,name,supports_alcohol,kind,status}``.

    The positive control (catches a blanket-deny bug) + the field-contract assertion: the serializer
    exposes ONLY the four explicit fields (never ``__all__`` — T-02-19), matching the frontend
    ``Category`` zod schema, and ``supports_alcohol`` is carried through (it drives the alcohol
    branch in the add-expense survey AND the engine's ``is_food``).
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 200, resp.content
    rows = resp.json()
    assert {row["name"] for row in rows} >= {"Food", "Store", "Excursion"}
    for row in rows:
        # Ф6 added `kind` — the entry SHAPE (plain / booking / stay), the second per-category
        # choice after `supports_alcohol`. Still an explicit field list, never `__all__`.
        assert set(row) == {"id", "name", "supports_alcohol", "kind", "status"}
    food = next(r for r in rows if r["name"] == "Food")
    assert food["supports_alcohol"] is True
    assert food["status"] == "active"


def test_list_is_ordered_by_id(api_client):
    """The list order is STABLE (``Meta.ordering = ["id"]``), not DB-dependent.

    Once the list is user-managed the picker's tiles must not reshuffle between requests — a
    reordering grid is the kind of thing that makes someone tap the wrong category.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    ids = [row["id"] for row in api_client.get(f"/api/categories/?trip={trip.id}").json()]
    assert ids == sorted(ids)


def test_non_member_gets_empty(api_client):
    """A NON-MEMBER GETs ``?trip=<owner's trip>`` -> 200 with body ``[]`` (never a leak).

    DRF object perms do NOT run on lists (Pitfall 10); the empty body must come from the
    membership-scoped queryset (``trip__memberships__user``) — the real list-IDOR guard (T-06-03).
    """
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=outsider)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 200
    assert resp.json() == []


def test_missing_trip_param_gets_empty(api_client):
    """A member GETs ``/api/categories/`` with NO ``?trip=`` -> 200 with body ``[]``.

    A missing ``?trip=`` returns ``[]`` rather than listing every trip's categories — the SPA always
    names the trip whose categories it wants (the "you must name a trip" contract).
    """
    owner = UserFactory()
    _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.get("/api/categories/")
    assert resp.status_code == 200
    assert resp.json() == []


def test_foreign_trip_gets_empty(api_client):
    """A member of trip A GETs ``?trip=<trip B owned by someone else>`` -> ``[]`` (T-06-03)."""
    owner_a = UserFactory()
    owner_b = UserFactory()
    _trip_with_categories(owner_a, name="A")
    trip_b = _trip_with_categories(owner_b, name="B")
    api_client.force_authenticate(user=owner_a)

    resp = api_client.get(f"/api/categories/?trip={trip_b.id}")
    assert resp.status_code == 200
    assert resp.json() == []


def test_unauthenticated_is_401(api_client):
    """An UNAUTHENTICATED GET -> 401 (``IsAuthenticated`` runs before the queryset — T-06-05)."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)

    resp = api_client.get(f"/api/categories/?trip={trip.id}")
    assert resp.status_code == 401


# =========================================================================== #
# CREATE
# =========================================================================== #
def test_member_creates_category(api_client):
    """A member POSTs a new category -> 201, it appears in the list, and a ``create`` audit exists.

    The whole point of UX-10: «Жильё», «Паром» and «Такси» stop being «Магазин».
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        "/api/categories/",
        {"trip": trip.id, "name": "Паром", "supports_alcohol": False},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    body = resp.json()
    assert body["name"] == "Паром"
    assert body["supports_alcohol"] is False
    assert body["status"] == "active"

    created = Category.objects.get(pk=body["id"])
    assert created.trip_id == trip.id
    assert AuditLogEntry.objects.filter(
        trip=trip, action="create", target_type="trips.category", target_id=created.pk
    ).exists()

    names = {row["name"] for row in api_client.get(f"/api/categories/?trip={trip.id}").json()}
    assert "Паром" in names


def test_create_trims_and_rejects_blank_name(api_client):
    """A whitespace-only name -> 400 (IN-04 data-quality guard), and a padded name is trimmed.

    A blank category renders as an empty picker tile and an empty cell in every history row —
    unusable, and impossible to tell apart from the next blank one.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    blank = api_client.post("/api/categories/", {"trip": trip.id, "name": "   "}, format="json")
    assert blank.status_code == 400
    assert "name" in blank.json()

    padded = api_client.post(
        "/api/categories/", {"trip": trip.id, "name": "  Такси "}, format="json"
    )
    assert padded.status_code == 201, padded.content
    assert padded.json()["name"] == "Такси"


def test_create_duplicate_name_is_400_case_insensitively(api_client):
    """Two ACTIVE categories may not share a name (case-insensitively) -> ``CATEGORY_NAME_TAKEN``.

    Two live «Такси» make a history row's category unreadable (which one is this bill in?) and split
    the reports into two bars meaning the same thing. The service check must fire BEFORE the
    partial-unique DB constraint so the client sees a stable code, not an IntegrityError 500.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post("/api/categories/", {"trip": trip.id, "name": "food"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "CATEGORY_NAME_TAKEN"
    assert Category.objects.filter(trip=trip).count() == 3  # nothing persisted


def test_create_reuses_a_removed_categorys_name(api_client):
    """A REMOVED category's name is free again — the unique constraint is partial (active only).

    Its tombstone still names the historical expenses that point at it, which is why the row stays
    and only the uniqueness is scoped to active rows.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)
    store = Category.objects.get(trip=trip, name="Store")

    gone = api_client.delete(
        f"/api/categories/{store.id}/", {"reason": "не пригодилась"}, format="json"
    )
    assert gone.status_code == 204, gone.content

    again = api_client.post("/api/categories/", {"trip": trip.id, "name": "Store"}, format="json")
    assert again.status_code == 201, again.content
    assert again.json()["id"] != store.id


def test_create_into_a_foreign_trip_is_404(api_client):
    """Naming a trip the caller is NOT a member of 404s BEFORE any insert (the CR-02 write hole).

    ``trip`` is not a serializer field at all: the target is resolved through the caller's
    memberships, so a foreign id can never become a cross-trip create.
    """
    owner_a = UserFactory()
    owner_b = UserFactory()
    _trip_with_categories(owner_a, name="A")
    trip_b = _trip_with_categories(owner_b, name="B")
    api_client.force_authenticate(user=owner_a)

    resp = api_client.post(
        "/api/categories/", {"trip": trip_b.id, "name": "Взлом"}, format="json"
    )
    assert resp.status_code == 404
    assert not Category.objects.filter(trip=trip_b, name="Взлом").exists()


@pytest.mark.parametrize("bad_trip", [None, "", "abc", 999999])
def test_create_with_missing_or_malformed_trip_is_404(api_client, bad_trip):
    """A missing / empty / non-numeric / unknown ``trip`` is a clean 404, never a 500.

    ``coerce_trip_pk_or_404`` is what stops ``get_object_or_404(pk="abc")`` from raising ValueError.
    """
    owner = UserFactory()
    _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)

    payload = {"name": "Такси"}
    if bad_trip is not None:
        payload["trip"] = bad_trip
    resp = api_client.post("/api/categories/", payload, format="json")
    assert resp.status_code == 404


def test_unauthenticated_create_is_401(api_client):
    """An UNAUTHENTICATED POST -> 401 (``IsAuthenticated`` runs first)."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)

    resp = api_client.post("/api/categories/", {"trip": trip.id, "name": "X"}, format="json")
    assert resp.status_code == 401


# =========================================================================== #
# UPDATE
# =========================================================================== #
def test_member_renames_category(api_client):
    """PATCH renames a category -> 200, the new name is stored, and an ``edit`` audit is written."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/categories/{store.id}/", {"name": "Продукты"}, format="json")
    assert resp.status_code == 200, resp.content
    assert resp.json()["name"] == "Продукты"
    store.refresh_from_db()
    assert store.name == "Продукты"
    assert AuditLogEntry.objects.filter(
        trip=trip, action="edit", target_type="trips.category", target_id=store.pk
    ).exists()


def test_rename_onto_an_existing_name_is_400(api_client):
    """Renaming onto a sibling's name -> ``CATEGORY_NAME_TAKEN``; the old name survives."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/categories/{store.id}/", {"name": "Food"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "CATEGORY_NAME_TAKEN"
    store.refresh_from_db()
    assert store.name == "Store"


def test_rename_to_its_own_name_is_a_noop(api_client):
    """Re-submitting the same name is accepted and writes NO audit row.

    An audit entry that records no change is noise in the one log that has to stay readable.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(f"/api/categories/{store.id}/", {"name": "Store"}, format="json")
    assert resp.status_code == 200, resp.content
    assert not AuditLogEntry.objects.filter(
        action="edit", target_type="trips.category", target_id=store.pk
    ).exists()


def test_alcohol_flag_can_be_turned_on(api_client):
    """Turning ``supports_alcohol`` ON is always safe, even with expenses already filed.

    An expense with no alcohol lines resolves a 0 alcohol component either way, so history does not
    move — the flag only ever opens a door that was closed.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)
    assert _post_expense(api_client, trip, store).status_code == 201

    resp = api_client.patch(
        f"/api/categories/{store.id}/", {"supports_alcohol": True}, format="json"
    )
    assert resp.status_code == 200, resp.content
    store.refresh_from_db()
    assert store.supports_alcohol is True


def test_alcohol_flag_off_without_expenses_is_allowed(api_client):
    """A category with NO expenses may still have the flag corrected — the guard is not a lock."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    food = Category.objects.get(trip=trip, name="Food")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/categories/{food.id}/", {"supports_alcohol": False}, format="json"
    )
    assert resp.status_code == 200, resp.content
    food.refresh_from_db()
    assert food.supports_alcohol is False


def test_alcohol_flag_off_with_expenses_is_400(api_client):
    """THE correctness guard: the flag cannot be turned off once expenses exist.

    ``supports_alcohol`` becomes ``ExpenseInput.is_food``, which the engine re-reads on EVERY
    balance recompute — unlike the payer overlay it is not frozen per expense. Turning it off would
    collapse an existing bill's alcohol component to 0 and move those shares from the drinkers to
    the eaters, silently rewriting a closed bill; a drank-only participant would make the whole
    balances endpoint raise ``FOOD_REQUIRES_EATER`` and the "who owes whom" screen stop loading.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    food = Category.objects.get(trip=trip, name="Food")
    api_client.force_authenticate(user=owner)
    created = _post_expense(
        api_client,
        trip,
        food,
        alcohol=[{"kind": "volume", "unit_price": "10.00", "qty": "1"}],
        drank=True,
    )
    assert created.status_code == 201, created.content

    resp = api_client.patch(
        f"/api/categories/{food.id}/", {"supports_alcohol": False}, format="json"
    )
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "CATEGORY_ALCOHOL_LOCKED"
    food.refresh_from_db()
    assert food.supports_alcohol is True

    # The guard's whole purpose: balances still compute.
    balances = api_client.get(f"/api/trips/{trip.id}/balances/")
    assert balances.status_code == 200, balances.content


def test_alcohol_flag_guard_counts_tombstoned_expenses(api_client):
    """A SOFT-DELETED expense still locks the flag — it can be restored, and would come back
    mis-split."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    food = Category.objects.get(trip=trip, name="Food")
    api_client.force_authenticate(user=owner)
    created = _post_expense(api_client, trip, food)
    assert created.status_code == 201, created.content
    expense_id = created.json()["expense"]["id"]
    assert (
        api_client.delete(
            f"/api/expenses/{expense_id}/", {"reason": "ошибка ввода"}, format="json"
        ).status_code
        == 204
    )

    resp = api_client.patch(
        f"/api/categories/{food.id}/", {"supports_alcohol": False}, format="json"
    )
    assert resp.status_code == 400
    assert resp.json()["code"] == "CATEGORY_ALCOHOL_LOCKED"


def test_non_member_cannot_update_a_foreign_category(api_client):
    """A non-member PATCHing another trip's category -> 404 (scoped queryset, not 403)."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=outsider)

    resp = api_client.patch(f"/api/categories/{store.id}/", {"name": "Взлом"}, format="json")
    assert resp.status_code == 404
    store.refresh_from_db()
    assert store.name == "Store"


def test_trip_cannot_be_reassigned_by_patch(api_client):
    """``trip`` is not a writable field — naming another trip in a PATCH body is ignored.

    Even when the caller is a member of BOTH trips, a category can never be moved between them
    (T-02-19 mass-assignment guard).
    """
    owner = UserFactory()
    trip_a = _trip_with_categories(owner, name="A")
    trip_b = _trip_with_categories(owner, name="B")
    store = Category.objects.get(trip=trip_a, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.patch(
        f"/api/categories/{store.id}/", {"trip": trip_b.id, "name": "Продукты"}, format="json"
    )
    assert resp.status_code == 200, resp.content
    store.refresh_from_db()
    assert store.trip_id == trip_a.id


# =========================================================================== #
# DELETE (audited soft-delete)
# =========================================================================== #
def test_delete_is_a_soft_delete_and_the_row_survives_in_the_list(api_client):
    """DELETE flips ``status`` and writes a ``disable`` audit — the row is NEVER removed.

    It also stays in the LIST (flagged ``disabled``) so an expense filed under it keeps rendering
    its NAME in history / on the detail card instead of degrading to «#id».
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(
        f"/api/categories/{store.id}/", {"reason": "лишняя категория"}, format="json"
    )
    assert resp.status_code == 204, resp.content
    store.refresh_from_db()
    assert store.status == Category.Status.DISABLED
    assert AuditLogEntry.objects.filter(
        trip=trip, action="disable", target_type="trips.category", target_id=store.pk
    ).exists()

    rows = api_client.get(f"/api/categories/?trip={trip.id}").json()
    row = next(r for r in rows if r["id"] == store.id)
    assert row["status"] == "disabled"
    assert row["name"] == "Store"


def test_delete_without_a_reason_is_400(api_client):
    """A blank reason -> 400 ``REASON_REQUIRED``; the category stays active (accountability)."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)

    resp = api_client.delete(f"/api/categories/{store.id}/", {"reason": "  "}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "REASON_REQUIRED"
    store.refresh_from_db()
    assert store.status == Category.Status.ACTIVE


def test_cannot_delete_the_last_active_category(api_client):
    """Removing the trip's LAST active category -> 400 ``CATEGORY_LAST_ACTIVE``.

    Otherwise the add-expense form has no valid choice left and the trip can no longer record a
    single expense — a dead end reachable with one tap and not undoable from the same screen.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)
    keep = Category.objects.get(trip=trip, name="Food")
    for cat in Category.objects.filter(trip=trip).exclude(pk=keep.pk):
        assert (
            api_client.delete(
                f"/api/categories/{cat.id}/", {"reason": "чистка"}, format="json"
            ).status_code
            == 204
        )

    resp = api_client.delete(f"/api/categories/{keep.id}/", {"reason": "чистка"}, format="json")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "CATEGORY_LAST_ACTIVE"
    keep.refresh_from_db()
    assert keep.status == Category.Status.ACTIVE


def test_re_deleting_a_tombstone_is_404(api_client):
    """Detail actions are ACTIVE-only, so a second DELETE of the same category 404s."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)
    assert (
        api_client.delete(
            f"/api/categories/{store.id}/", {"reason": "лишняя"}, format="json"
        ).status_code
        == 204
    )

    again = api_client.delete(
        f"/api/categories/{store.id}/", {"reason": "лишняя"}, format="json"
    )
    assert again.status_code == 404


def test_non_member_cannot_delete_a_foreign_category(api_client):
    """A non-member DELETEing another trip's category -> 404 and nothing changes."""
    owner = UserFactory()
    outsider = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=outsider)

    resp = api_client.delete(f"/api/categories/{store.id}/", {"reason": "x"}, format="json")
    assert resp.status_code == 404
    store.refresh_from_db()
    assert store.status == Category.Status.ACTIVE


# =========================================================================== #
# The ledger seam — a user-created category is a first-class expense target
# =========================================================================== #
def test_expense_can_be_filed_under_a_user_created_category(api_client):
    """A category the user invented accepts an expense and splits exactly like «Магазин» did.

    This is the whole payoff of UX-10 and it needs ZERO engine change: ``supports_alcohol=False``
    already means "plain split over the eaters".
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)
    ferry = Category.objects.create(trip=trip, name="Паром", supports_alcohol=False)

    resp = _post_expense(api_client, trip, ferry)
    assert resp.status_code == 201, resp.content
    assert resp.json()["expense"]["category"] == ferry.id
    assert Expense.objects.filter(trip=trip, category=ferry).count() == 1


def test_alcohol_lines_rejected_on_a_user_created_non_alcohol_category(api_client):
    """Alcohol lines on a category that does not support them -> a clean 400 (Pitfall 4b)."""
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    api_client.force_authenticate(user=owner)
    ferry = Category.objects.create(trip=trip, name="Паром", supports_alcohol=False)

    resp = _post_expense(
        api_client, trip, ferry, alcohol=[{"kind": "item", "unit_price": "5.00", "qty": "2"}]
    )
    assert resp.status_code == 400, resp.content
    assert "alcohol" in resp.json()


def test_expense_cannot_be_filed_under_a_removed_category(api_client):
    """A tombstoned category is no longer a valid expense target -> 400, nothing persists.

    The serializer resolves candidates through ``trip.categories`` (the ACTIVE-only manager), so a
    removed category is simply not in this trip's vocabulary any more.
    """
    owner = UserFactory()
    trip = _trip_with_categories(owner)
    store = Category.objects.get(trip=trip, name="Store")
    api_client.force_authenticate(user=owner)
    assert (
        api_client.delete(
            f"/api/categories/{store.id}/", {"reason": "лишняя"}, format="json"
        ).status_code
        == 204
    )

    resp = _post_expense(api_client, trip, store)
    assert resp.status_code == 400, resp.content
    assert not Expense.objects.filter(trip=trip, category=store).exists()
