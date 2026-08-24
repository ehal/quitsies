"""The OpenAPI document tells the truth about /api/shopping/ and the invitation endpoints.

Round-3 of the 2026-08 review, finding 2. CLAUDE.md calls the generated schema «the contract three
surfaces read» — the telegram bot and the iOS client are to be BUILT from it — and on this half of
the surface it was fiction:

  * every one of the eight shopping operations inherited ``ShoppingListWriteSerializer`` from the
    viewset, so the document said a checkout takes and returns ``{name, is_alcohol}`` when it
    actually takes a receipt and answers ``{expense, list, new_list}``; three operations that
    answer 201 were documented as 200 only;
  * the four invitation ``APIView``s could not be guessed at all («unable to guess serializer …
    Ignoring view for now») — 19 of the generator's remaining errors — so MEMBER-02, the whole
    join flow, was ABSENT from the document a client would be generated from.

Three kinds of assertion here, and the second is the one that keeps working:

  1. a GENERATION gate — zero warnings and zero errors attributable to ``apps/shopping`` or
     ``apps/trips``. It stays scoped to those two apps for the sake of a failure message that
     names the app; the WHOLE-schema version now lives next door in
     tests/backend/test_expenses_review_fixes.py, which stopped filtering to ``apps/expenses``
     once these two were clean. (The filters existed because a global assertion in either file
     would have failed on the other's account and been muted — which is how the error count
     reached 42 in the first place.)
  2. a CONFORMANCE gate — for each documented operation, call the real endpoint and compare the
     KEYS of the live JSON against the properties of the schema component it points at, plus the
     status code against the documented ones. A schema can be error-free and still lie; this is
     what catches a service dict growing a field (``expense_status`` did, days ago) while the
     documented shape stays behind.
  3. one COST gate — ``expense_status`` is read through a forward FK once per card, so the browse
     screen is only one query because ``get_queryset`` joins ``expense``. Right-by-accident is
     what the review kept finding; section 4 makes it right-on-purpose.

Round 3 added two more, both aimed at things the GENERATION gate is structurally blind to:

  4. the DELETE BODIES (section 2b) — three routes 400 without ``{"reason": ...}`` and documented
     ``request=None``, because drf-spectacular refuses a request body on any method outside
     PUT/PATCH/POST and refuses it SILENTLY: the annotation is swallowed with no warning, so a
     zero-complaint document can still tell a generated client that the one call which corrects
     wrongly recorded money takes nothing. Section 2b asks the document AND the running server.
  5. the DIALECT (section 5) — whether the nullability spelling in the body matches the OpenAPI
     version in the header. Nothing in the generator checks that the two agree.

All UNMARKED (sqlite-fast) per CLAUDE.md.
"""

import pytest
from apps.shopping.services import add_items, create_list, set_item_checked
from apps.trips.models import Person
from apps.trips.services import create_invitation, create_trip

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

LISTS = "/api/shopping/lists/"
ITEMS = "/api/shopping/items/"


# --------------------------------------------------------------------------- #
# Schema helpers — resolve a documented operation down to its property names.
# --------------------------------------------------------------------------- #
@pytest.fixture(scope="module")
def schema():
    from drf_spectacular.generators import SchemaGenerator

    return SchemaGenerator().get_schema(request=None, public=True)


def _deref(schema, node):
    """Follow ``$ref`` / a single-branch ``allOf`` until a real object is in hand."""
    hops = 0
    while isinstance(node, dict) and ("$ref" in node or "allOf" in node):
        hops += 1
        assert hops < 10, f"cyclic $ref while resolving {node}"
        if "$ref" in node:
            name = node["$ref"].rsplit("/", 1)[-1]
            node = schema["components"]["schemas"][name]
        else:
            (node,) = node["allOf"]
    return node


def _documented_properties(schema, path, method, status):
    """The property NAMES the document promises for one operation's response body."""
    body = schema["paths"][path][method]["responses"][str(status)]
    node = _deref(schema, body["content"]["application/json"]["schema"])
    if node.get("type") == "array":
        node = _deref(schema, node["items"])
    return set(node["properties"])


def _documented_statuses(schema, path, method):
    return set(schema["paths"][path][method]["responses"])


def _documented_request(schema, path, method):
    """The request body one operation promises, dereferenced. ``None`` when it documents none."""
    body = schema["paths"][path][method].get("requestBody")
    if body is None:
        return None
    return _deref(schema, body["content"]["application/json"]["schema"])


def _allows_null(schema, node):
    """Does this node admit ``null`` in the dialect THIS document declares — and only that one?

    3.0 spells it ``nullable: true`` beside the type. 3.1 DELETED that keyword and spells it
    ``type: [..., "null"]`` (or a ``null`` branch of a ``oneOf``). Accepting either spelling
    whatever the header says would be the comfortable choice and a useless one: a leftover
    ``nullable`` in a 3.1 document is not a nullable field, it is an unknown annotation a 3.1
    reader ignores — so the field reads as a REQUIRED STRING. Strictness here is the entire
    value of the caller below.
    """
    if schema["openapi"].startswith("3.0"):
        return node.get("nullable") is True
    declared = node.get("type")
    if isinstance(declared, list) and "null" in declared:
        return True
    return any(
        branch.get("type") == "null" for branch in node.get("oneOf", []) if isinstance(branch, dict)
    )


def _base_type(node):
    """The node's non-null type, in either dialect (``"string"`` from ``["string", "null"]``)."""
    declared = node.get("type")
    if isinstance(declared, list):
        rest = [t for t in declared if t != "null"]
        return rest[0] if len(rest) == 1 else declared
    return declared


def _assert_body_matches(schema, path, method, resp):
    """The live body carries EXACTLY the documented keys, and its status is documented."""
    assert str(resp.status_code) in _documented_statuses(schema, path, method), (
        f"{method.upper()} {path} answered {resp.status_code}, "
        f"documented: {sorted(_documented_statuses(schema, path, method))}"
    )
    documented = _documented_properties(schema, path, method, resp.status_code)
    body = resp.json()
    rows = body if isinstance(body, list) else [body]
    assert rows, f"{method.upper()} {path} returned nothing to compare"
    for row in rows:
        assert set(row) == documented, (
            f"{method.upper()} {path} {resp.status_code}: live keys {sorted(set(row))} != "
            f"documented {sorted(documented)}"
        )


# --------------------------------------------------------------------------- #
# Builders (mirroring test_shopping_checkout.py's roster).
# --------------------------------------------------------------------------- #
def _trip_with_roster(owner):
    trip = create_trip(name="Греция", created_by=owner)
    zhenya = Person.objects.create(trip=trip, display_name="Женя", user=owner)
    galya = Person.objects.create(trip=trip, display_name="Галя", settled_by=zhenya)
    return trip, {"zhenya": zhenya, "galya": galya}


def _stocked_list(trip, owner):
    shopping_list = create_list(trip=trip, actor=owner, name="Супермаркет")
    rows = add_items(
        shopping_list=shopping_list,
        actor=owner,
        items=[{"title": t, "is_alcohol": False} for t in ("Хлеб", "Фета", "Кофе")],
    )
    set_item_checked(item=rows[0], actor=owner, is_checked=True)
    return shopping_list, rows


# --------------------------------------------------------------------------- #
# 1. The generation gate.
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("app", ["shopping", "trips"])
def test_the_app_generates_without_a_warning_or_an_error(app):
    """Every line the generator collects is a lie in the published document."""
    from drf_spectacular.drainage import GENERATOR_STATS
    from drf_spectacular.generators import SchemaGenerator

    GENERATOR_STATS.reset()
    with GENERATOR_STATS.silence():
        SchemaGenerator().get_schema(request=None, public=True)
    marker_posix = "apps/" + app
    marker_win = "apps" + chr(92) + app
    ours = sorted(
        line
        for line in list(GENERATOR_STATS._warn_cache) + list(GENERATOR_STATS._error_cache)
        if marker_posix in line or marker_win in line
    )
    GENERATOR_STATS.reset()
    assert ours == [], "\n".join(ours)


# --------------------------------------------------------------------------- #
# 2. Conformance — shopping.
# --------------------------------------------------------------------------- #
def test_create_and_browse_lists_match_the_documented_card(schema, authenticated_client, user):
    trip, _people = _trip_with_roster(user)

    created = authenticated_client.post(
        LISTS, {"trip": trip.id, "name": "Супермаркет", "is_alcohol": False}, format="json"
    )
    assert created.status_code == 201, created.content
    _assert_body_matches(schema, LISTS, "post", created)

    browsed = authenticated_client.get(LISTS, {"trip": trip.id})
    _assert_body_matches(schema, LISTS, "get", browsed)


def test_the_card_documents_expense_status(schema):
    """Ф5/Ф6 added ``expense_status`` to the card days before this gate existed; a shape declared
    once and never revisited is exactly how the document drifts back into fiction."""
    card = schema["components"]["schemas"]["ShoppingListCard"]["properties"]
    assert "expense_status" in card
    assert "expense_status" in schema["components"]["schemas"]["ShoppingListDetail"]["properties"]


def test_list_detail_and_patch_match_the_documented_detail(schema, authenticated_client, user):
    trip, _people = _trip_with_roster(user)
    shopping_list, _rows = _stocked_list(trip, user)
    detail_path = "/api/shopping/lists/{id}/"

    got = authenticated_client.get(f"{LISTS}{shopping_list.id}/")
    _assert_body_matches(schema, detail_path, "get", got)
    # ... and the rows inside it are the documented row shape, not a second dialect.
    item_props = set(schema["components"]["schemas"]["ShoppingListItem"]["properties"])
    assert set(got.json()["items"][0]) == item_props

    patched = authenticated_client.patch(
        f"{LISTS}{shopping_list.id}/", {"name": "Рынок"}, format="json"
    )
    _assert_body_matches(schema, detail_path, "patch", patched)


def test_add_items_and_presence_match_their_documented_shapes(
    schema, authenticated_client, user
):
    trip, _people = _trip_with_roster(user)
    shopping_list = create_list(trip=trip, actor=user, name="Супермаркет")

    added = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/items/",
        {"items": [{"title": "Оливки"}, {"title": "Вода"}]},
        format="json",
    )
    assert added.status_code == 201, added.content
    _assert_body_matches(schema, "/api/shopping/lists/{id}/items/", "post", added)

    beat = authenticated_client.post(f"{LISTS}{shopping_list.id}/presence/", {}, format="json")
    _assert_body_matches(schema, "/api/shopping/lists/{id}/presence/", "post", beat)


def test_patching_a_row_matches_the_documented_row(schema, authenticated_client, user):
    trip, _people = _trip_with_roster(user)
    _shopping_list, rows = _stocked_list(trip, user)

    resp = authenticated_client.patch(
        f"{ITEMS}{rows[1].id}/", {"is_checked": True}, format="json"
    )
    _assert_body_matches(schema, "/api/shopping/items/{id}/", "patch", resp)


def test_checkout_matches_the_documented_result(schema, authenticated_client, user):
    """The operation the old document lied about hardest: ``ShoppingListWrite`` in both directions
    for a call that takes a receipt and answers with three objects."""
    trip, people = _trip_with_roster(user)
    shopping_list, rows = _stocked_list(trip, user)
    path = "/api/shopping/lists/{id}/checkout/"

    resp = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/checkout/",
        {"total": "64.30", "payer": people["zhenya"].id, "item_ids": [rows[0].id]},
        format="json",
    )
    assert resp.status_code == 201, resp.content
    _assert_body_matches(schema, path, "post", resp)

    body = resp.json()
    detail_props = set(schema["components"]["schemas"]["ShoppingListDetail"]["properties"])
    assert set(body["list"]) == detail_props
    assert set(body["new_list"]) == detail_props, "the carry-over list is the same shape"
    # The nested expense used to be a free ``DictField`` — "the expenses surface owns its shape" —
    # which no conformance check could ever contradict. It points at that surface's own component
    # now, so the checkout's biggest key is held to the same standard as its two smaller ones.
    expense_props = set(schema["components"]["schemas"]["ExpenseDetail"]["properties"])
    assert set(body["expense"]) == expense_props, (
        f"the checkout's nested expense carries {sorted(set(body['expense']))}, "
        f"ExpenseDetail documents {sorted(expense_props)}"
    )
    assert "$ref" in schema["components"]["schemas"]["ShoppingCheckoutResult"]["properties"][
        "expense"
    ].get("allOf", [{}])[0], "the nested expense went back to being a free-form object"


def test_the_expense_a_checkout_creates_documents_its_shopping_block(
    schema, authenticated_client, user
):
    """«Что купили» is the receipt's trust anchor without OCR — and it travels inside the EXPENSE
    detail, whose shape the document described as ``ExpenseRead`` (a flat row with no such key)
    until round-2 finding 7. It is a component now, so the block a checkout produces can be
    compared against it here, where the checkout that produces it already lives."""
    trip, people = _trip_with_roster(user)
    shopping_list, rows = _stocked_list(trip, user)

    checkout = authenticated_client.post(
        f"{LISTS}{shopping_list.id}/checkout/",
        {"total": "64.30", "payer": people["zhenya"].id, "item_ids": [rows[0].id]},
        format="json",
    )
    assert checkout.status_code == 201, checkout.content
    expense_id = checkout.json()["expense"]["expense"]["id"]

    detail = authenticated_client.get(f"/api/expenses/{expense_id}/")
    _assert_body_matches(schema, "/api/expenses/{id}/", "get", detail)

    block = detail.json()["shopping"]
    assert block is not None, "an expense born of a checkout must name the list it came from"
    documented = schema["components"]["schemas"]["ExpenseShoppingComposition"]["properties"]
    assert set(block) == set(documented)
    row_props = set(_deref(schema, documented["items"]["items"])["properties"])
    assert set(block["items"][0]) == row_props


def test_soft_deletes_answer_the_documented_204(schema, authenticated_client, user):
    trip, _people = _trip_with_roster(user)
    shopping_list, rows = _stocked_list(trip, user)

    dropped_row = authenticated_client.delete(
        f"{ITEMS}{rows[2].id}/", {"reason": "не понадобилось"}, format="json"
    )
    assert str(dropped_row.status_code) in _documented_statuses(
        schema, "/api/shopping/items/{id}/", "delete"
    )
    dropped_list = authenticated_client.delete(
        f"{LISTS}{shopping_list.id}/", {"reason": "дубль"}, format="json"
    )
    assert str(dropped_list.status_code) in _documented_statuses(
        schema, "/api/shopping/lists/{id}/", "delete"
    )


# --------------------------------------------------------------------------- #
# 2b. The DELETE bodies these three routes REQUIRE (round-3, findings 10 + 11).
# --------------------------------------------------------------------------- #
# All three soft-delete 400 without ``{"reason": ...}`` and all three documented ``request=None``
# — a POSITIVE claim that they take no body. Three docstrings blamed OpenAPI ("no slot for a
# DELETE body"); the slot exists and drf-spectacular is what declined to fill it, for any method
# outside PUT/PATCH/POST, SILENTLY — no warning, so section 1's generation gate cannot see it.
# ``AuditedDeleteAutoSchema`` lifts that refusal for an audit-reason body, and this is what keeps
# the lift wired: drop the ``schema =`` line or revert an ``@extend_schema`` and the body vanishes
# from the document again without a single complaint from the generator.
_AUDITED_DELETES = [
    ("/api/shopping/lists/{id}/", "the list soft-delete"),
    ("/api/shopping/items/{id}/", "the row soft-delete"),
    ("/api/trips/{trip_id}/invitations/{id}/", "the invite revoke"),
]


@pytest.mark.parametrize("path,label", _AUDITED_DELETES)
def test_the_audited_delete_documents_the_reason_it_refuses_to_work_without(schema, path, label):
    node = _documented_request(schema, path, "delete")
    assert node is not None, f"{label}: DELETE {path} documents no body at all"
    assert "reason" in node["properties"], node
    assert "reason" in node.get("required", []), (
        f"{label}: the reason is documented OPTIONAL, and omitting it is a 400"
    )


def test_the_documented_delete_body_is_the_one_the_three_servers_enforce(
    schema, authenticated_client, user
):
    """A named field is worth nothing if it is not the field that works.

    Each route is called TWICE: once with the documented field absent (must be the 400 the
    document's absence used to hide) and once with it present (must be the documented 204). Purely
    schema-side assertions would keep passing if someone renamed the body field in the view.
    """
    trip, people = _trip_with_roster(user)
    shopping_list, rows = _stocked_list(trip, user)
    invitation, _raw = create_invitation(trip=trip, created_by=user, person=None)

    field = "reason"
    for path, url in (
        ("/api/shopping/items/{id}/", f"{ITEMS}{rows[2].id}/"),
        ("/api/shopping/lists/{id}/", f"{LISTS}{shopping_list.id}/"),
        (
            "/api/trips/{trip_id}/invitations/{id}/",
            f"/api/trips/{trip.id}/invitations/{invitation.id}/",
        ),
    ):
        assert field in _documented_request(schema, path, "delete")["properties"]

        refused = authenticated_client.delete(url, {}, format="json")
        assert refused.status_code == 400, (
            f"DELETE {path} accepted a body without «{field}»: {refused.content}"
        )
        assert refused.json()["code"] == "REASON_REQUIRED", refused.json()

        accepted = authenticated_client.delete(url, {field: "передумали"}, format="json")
        assert accepted.status_code == 204, accepted.content
        assert str(accepted.status_code) in _documented_statuses(schema, path, "delete")


def test_the_lift_stays_narrow_on_these_three_views():
    """It documents a DELETE body ONLY when that body is the audit reason.

    Without the narrowing, the next DELETE added to one of these viewsets and left un-annotated
    would inherit ``serializer_class`` — ``ShoppingListWrite`` / ``ItemPatch`` — and be documented
    as taking the whole ROW. That is finding 2's defect re-entering through a route that simply
    said nothing, so the guard is asserted here and not only next door in the expenses file.
    """
    from apps.common.mixins import AuditedDeleteAutoSchema
    from apps.shopping.serializers import ItemPatchSerializer, ShoppingListWriteSerializer

    for row_serializer in (ShoppingListWriteSerializer(), ItemPatchSerializer()):
        inspector = AuditedDeleteAutoSchema()
        inspector.method = "DELETE"
        inspector.get_request_serializer = lambda s=row_serializer: s
        assert inspector._get_request_body() is None


def test_the_invitation_serializer_itself_types_a_missing_participant_as_null():
    """The SOURCE of the invite row, not the schema-only subclass that wrapped it.

    ``person_display_name`` is a ``SerializerMethodField``; an unannotated one is typed a
    NON-nullable ``string`` with a generation warning, i.e. the document promises "always a
    name" for a field that is ``null`` on every invite minted without a participant. Ф7 papered
    over that with an annotated override on ``apps/trips/views.InvitationReadSerializer`` — which
    kept the published document honest only for as long as every future reader of the invite row
    remembered to go through that subclass. This pins the parent in ``apps/trips/serializers.py``
    directly, by generating a document for a throwaway view that uses it unwrapped: annotate the
    method and this passes with the field nullable and no complaint; drop the annotation and it
    fails on both counts, whatever the subclass says.
    """
    from apps.trips.serializers import InvitationSerializer
    from django.urls import path
    from drf_spectacular.drainage import GENERATOR_STATS
    from drf_spectacular.generators import SchemaGenerator
    from drf_spectacular.utils import extend_schema
    from rest_framework.views import APIView

    class _InvitationProbeView(APIView):
        @extend_schema(responses={200: InvitationSerializer})
        def get(self, request):  # pragma: no cover — only ever read by the generator
            raise NotImplementedError

    GENERATOR_STATS.reset()
    with GENERATOR_STATS.silence():
        probe = SchemaGenerator(
            patterns=[path("__probe__/invitation/", _InvitationProbeView.as_view())]
        ).get_schema(request=None, public=True)
    complaints = sorted(
        list(GENERATOR_STATS._warn_cache) + list(GENERATOR_STATS._error_cache)
    )
    GENERATOR_STATS.reset()

    assert complaints == [], "\n".join(complaints)
    prop = probe["components"]["schemas"]["Invitation"]["properties"]["person_display_name"]
    # Nullability is asked in the dialect the probe DECLARES — the claim is about the field, not
    # about which of the two spellings the project's ``OAS_VERSION`` happens to be on today.
    assert _allows_null(probe, prop), prop
    assert _base_type(prop) == "string", prop


# --------------------------------------------------------------------------- #
# 3. Conformance — the invitation flow (MEMBER-02), absent from the document entirely.
# --------------------------------------------------------------------------- #
def test_minting_and_listing_invites_match_the_documented_shapes(
    schema, authenticated_client, user
):
    trip, people = _trip_with_roster(user)
    path = "/api/trips/{trip_id}/invitations/"
    url = f"/api/trips/{trip.id}/invitations/"

    minted = authenticated_client.post(url, {"person": people["galya"].id}, format="json")
    assert minted.status_code == 201, minted.content
    _assert_body_matches(schema, path, "post", minted)
    # The two fields that exist ONLY in this response, and nowhere else on the surface.
    assert minted.json()["token"]
    assert minted.json()["invite_path"] == f"/invite/{minted.json()['token']}"

    listed = authenticated_client.get(url)
    _assert_body_matches(schema, path, "get", listed)
    # The listing deliberately does NOT carry the token — the document must not promise one.
    assert "token" not in _documented_properties(schema, path, "get", 200)


def test_revoking_an_invite_answers_the_documented_204(schema, authenticated_client, user):
    trip, _people = _trip_with_roster(user)
    invitation, _raw = create_invitation(trip=trip, created_by=user, person=None)

    resp = authenticated_client.delete(
        f"/api/trips/{trip.id}/invitations/{invitation.id}/",
        {"reason": "передумали"},
        format="json",
    )
    assert str(resp.status_code) in _documented_statuses(
        schema, "/api/trips/{trip_id}/invitations/{id}/", "delete"
    )


def test_preview_and_accept_match_the_documented_shapes(schema, api_client, user):
    trip, people = _trip_with_roster(user)
    _invitation, raw = create_invitation(trip=trip, created_by=user, person=people["galya"])

    # Preview is the one PUBLIC endpoint — unauthenticated on purpose.
    previewed = api_client.post("/api/invitations/preview/", {"token": raw}, format="json")
    assert previewed.status_code == 200, previewed.content
    _assert_body_matches(schema, "/api/invitations/preview/", "post", previewed)

    joiner = UserFactory(email="joiner@example.com")
    api_client.force_authenticate(user=joiner)
    accepted = api_client.post("/api/invitations/accept/", {"token": raw}, format="json")
    assert accepted.status_code == 200, accepted.content
    _assert_body_matches(schema, "/api/invitations/accept/", "post", accepted)


# --------------------------------------------------------------------------- #
# 4. The join the card shape depends on (``expense_status``).
# --------------------------------------------------------------------------- #
def test_the_browse_screen_costs_the_same_no_matter_how_many_lists_became_bills(
    authenticated_client, user
):
    """``expense_status`` is read through a forward FK, once PER CARD — an N+1 unless joined.

    ``serialize_list`` calls ``_expense_status``, which touches ``shopping_list.expense.status``.
    ``ShoppingListViewSet.get_queryset`` joins ``expense`` and that is the only reason Л1 is one
    query for the page instead of one per archived list; nothing asserted it, so the join was a
    line anybody could "tidy away" while every test stayed green. The review has twice caught
    behaviour that was right by accident — this pins it.

    Counted as a DELTA, not an absolute: the third checkout must not cost a query more than the
    first. An absolute number would break on any unrelated middleware or savepoint change and get
    relaxed to meaninglessness; the delta is the actual claim (constant in the number of cards).
    """
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    trip, people = _trip_with_roster(user)

    def _browse():
        with CaptureQueriesContext(connection) as captured:
            resp = authenticated_client.get(LISTS, {"trip": trip.id})
        assert resp.status_code == 200, resp.content
        return resp, len(captured)

    def _one_more_bill(n):
        shopping_list, rows = _stocked_list(trip, user)
        resp = authenticated_client.post(
            f"{LISTS}{shopping_list.id}/checkout/",
            {"total": f"1{n}.00", "payer": people["zhenya"].id, "item_ids": [rows[0].id]},
            format="json",
        )
        assert resp.status_code == 201, resp.content

    _one_more_bill(1)
    first_resp, one_bill = _browse()

    _one_more_bill(2)
    _one_more_bill(3)
    third_resp, three_bills = _browse()

    # The cards really are reporting a live bill each — otherwise the count proves nothing.
    def _with_a_bill(resp):
        return [card for card in resp.json() if card["expense"] is not None]

    assert len(_with_a_bill(first_resp)) == 1
    assert len(_with_a_bill(third_resp)) == 3
    assert {card["expense_status"] for card in _with_a_bill(third_resp)} == {"active"}

    assert three_bills == one_bill, (
        "the browse screen re-queries per archived list: "
        f"{one_bill} queries for one bill, {three_bills} for three — "
        "ShoppingListViewSet.get_queryset lost its select_related('expense')"
    )


# --------------------------------------------------------------------------- #
# 5. The document's declared OAS version and the dialect it actually speaks (finding 13).
# --------------------------------------------------------------------------- #
def test_the_page_links_are_documented_nullable_in_the_dialect_the_document_declares(
    schema, authenticated_client, user
):
    """``next``/``previous`` are ``null`` on the last page — in whatever spelling the header claims.

    This is the gate that stands in the way of a one-line ``OAS_VERSION: "3.1.0"`` bump, and it is
    deliberately in the way. 3.1 DELETES the ``nullable`` keyword in favour of
    ``type: ["string", "null"]``, and drf-spectacular 0.28 converts only what passes through
    ``plumbing.append_meta``. DRF builds the paginated envelope itself
    (``pagination.get_paginated_response_schema`` hardcodes ``'nullable': True``) and the generator
    copies that dict through untouched — so after the bump these four components would carry a
    keyword 3.1 does not define, i.e. they would document ``next`` as a REQUIRED STRING while the
    API answers ``null``. That is exactly the "``booking`` is a non-nullable string" defect this
    review round already paid to fix, bought back on four more components.

    So: the bump is not free, and it is not blocked by anything in a route. Whoever takes it must
    also carry the pagination envelope across (a postprocessing hook, or a newer drf-spectacular),
    and this test is what tells them — at which point teaching ``_allows_null`` the new spelling is
    already done and this passes on its own.

    The live half is what makes it more than a spelling check: ``/api/trips/`` really does answer
    ``next: null``, so the documented node has to admit it.
    """
    _trip, _people = _trip_with_roster(user)
    listed = authenticated_client.get("/api/trips/")
    assert listed.status_code == 200, listed.content
    assert listed.json()["next"] is None, "no page 2 to document nullability against"

    paginated = {
        name: component
        for name, component in schema["components"]["schemas"].items()
        if name.startswith("Paginated")
    }
    # PaginatedTripList and PaginatedPersonList are this file's own surface; the other two ride
    # along because the defect would be identical and the fix is one setting for all of them.
    assert paginated, "no paginated component to check — did TripListPagination disappear?"
    offenders = [
        f"{name}.{field} = {component['properties'][field]}"
        for name, component in sorted(paginated.items())
        for field in ("next", "previous")
        if not _allows_null(schema, component["properties"][field])
    ]
    assert offenders == [], (
        "documented non-nullable but live null, under openapi "
        f"{schema['openapi']}:\n" + "\n".join(offenders)
    )
