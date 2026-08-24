"""Shopping DRF views — thin over ``apps.shopping.services``.

The IDOR spine is copied verbatim from the expense viewset: ``TripScopedQuerysetMixin`` scopes
every queryset by trip membership (DRF object permissions do NOT cover list endpoints — Pitfall
10), ``IsTripMember`` enforces the object level, and the create path resolves its target trip
THROUGH the user's memberships so a foreign trip 404s before any insert.

THE POLLING CONTRACT (Л2 «чужие галочки видны через ~1–2 с»): there is no WebSocket/SSE
infrastructure in this stack — it is WSGI + gunicorn with no channel layer and no Redis — so the
brief's fallback is what ships: the client polls the list detail every 2 seconds, and this view
answers with a strong ``ETag`` over the exact payload. An unchanged list is then a 304 with no
body, which is what makes a 2-second poll cheap enough to leave running on six phones.
"""

import hashlib
import json

from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers
from rest_framework import status as http_status
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.common.mixins import (
    AuditedDeleteAutoSchema,
    AuditReasonSerializer,
    TripScopedQuerysetMixin,
)
from apps.common.permissions import IsTripMember
from apps.common.queryparams import coerce_trip_pk_or_404, parse_optional_trip_filter
# The composite answer ``create_expense`` returns — see ``ShoppingCheckoutResultSchema``. Imported
# for its SHAPE only (it is never instantiated to serialize anything here); the money still travels
# through apps.expenses.services, which stays the sole engine importer.
from apps.expenses.serializers import ExpenseDetailSerializer
from apps.trips.models import Trip
from domain.errors import DomainValidationError

from .models import ListItem, ShoppingList
from .serializers import (
    CheckoutSerializer,
    ItemBulkAddSerializer,
    ItemPatchSerializer,
    ShoppingListPatchSerializer,
    ShoppingListWriteSerializer,
)
# The two service functions whose names would be SHADOWED by the @action methods below are
# imported under explicit aliases. Python resolves the bare name inside a method to the module
# global (a class body is not an enclosing scope), so the unaliased form works — but it reads as a
# recursive call, and that is not something a reviewer should have to re-derive.
from .services import (
    LIST_ALREADY_ARCHIVED,
    LIST_GONE,
    add_items as add_items_to_list,
    checkout as checkout_list,
    create_list,
    disable_item,
    disable_list,
    heartbeat,
    present_person_ids,
    present_person_ids_by_list,
    serialize_item,
    serialize_list,
    serialize_list_detail,
    set_item_checked,
    update_item,
    update_list,
)

# =========================================================================== #
# READ SHAPES — documentation-only serializers (finding 2).
# =========================================================================== #
# Every read on this surface is a plain dict built by ``services.serialize_*`` rather than a
# serializer, for the reason apps/shopping/serializers.py states: a list card is a computed view
# (progress, presence, freshness), not a model row. That is a fine runtime decision and a terrible
# CONTRACT decision, because drf-spectacular then falls back to ``serializer_class`` and documents
# all eight operations here as taking AND returning ``ShoppingListWrite`` — a body of
# ``{name, is_alcohol}`` for a checkout that actually answers ``{expense, list, new_list}``, and a
# 200 where three of them answer 201. CLAUDE.md calls the generated document the contract the bot
# and the iOS client are built from, so the shapes below MIRROR the service dicts field for field.
#
# They are declared here, next to the views that reference them, deliberately: serializers.py is
# explicitly the WRITE-validation module ("Reads are NOT serializers"), and nothing here is ever
# instantiated to serialize anything — they exist only so ``@extend_schema`` has something true to
# point at. Keep them in step with ``services.serialize_list`` / ``serialize_item``; the schema
# gate in tests/backend/test_schema_shopping_trips.py fails when they drift.


def _list_card_fields():
    """The ``serialize_list`` shape (Л1 card). A factory — every serializer needs its OWN field
    instances, and the detail shape below reuses these plus ``items``."""
    return {
        "id": serializers.IntegerField(),
        "trip": serializers.IntegerField(),
        "name": serializers.CharField(max_length=80),
        "is_alcohol": serializers.BooleanField(),
        "state": serializers.ChoiceField(choices=["active", "archived"]),
        "archived_at": serializers.DateTimeField(allow_null=True),
        # The expense this list became at checkout, and whether that bill is still alive — NULL
        # when it never became one (``expense_status`` is "active" / "disabled" otherwise).
        "expense": serializers.IntegerField(allow_null=True),
        "expense_status": serializers.ChoiceField(
            choices=["active", "disabled"], allow_null=True
        ),
        "total_count": serializers.IntegerField(),
        "open_count": serializers.IntegerField(),
        "updated_at": serializers.DateTimeField(),
        #: Person ids of the OTHER members currently looking at the list (never the viewer).
        "present": serializers.ListField(child=serializers.IntegerField()),
    }


def _item_fields():
    """The ``serialize_item`` shape — one row."""
    return {
        "id": serializers.IntegerField(),
        "list": serializers.IntegerField(),
        "title": serializers.CharField(max_length=120),
        "qty_text": serializers.CharField(max_length=32, allow_blank=True),
        "is_alcohol": serializers.BooleanField(),
        "added_by_person": serializers.IntegerField(allow_null=True),
        #: WHO REWROTE it — a second fact beside the first author, never a replacement for it
        #: (``ListItem.edited_by``). NULL on a row nobody has rewritten.
        "edited_by_person": serializers.IntegerField(allow_null=True),
        "is_checked": serializers.BooleanField(),
        "checked_by_person": serializers.IntegerField(allow_null=True),
        "checked_at": serializers.DateTimeField(allow_null=True),
        #: The authoritative timestamp of the tick's state (see ``ItemPatchSerializer``).
        "state_at": serializers.DateTimeField(),
    }


# Built ONCE and reused: ``type()``-ing a second class under an already-registered component name
# is how a schema grows two different definitions of the same thing.
ShoppingListItemSchema = type("ShoppingListItem", (serializers.Serializer,), _item_fields())
ShoppingListCardSchema = type("ShoppingListCard", (serializers.Serializer,), _list_card_fields())
ShoppingListDetailSchema = type(
    "ShoppingListDetail",
    (serializers.Serializer,),
    {**_list_card_fields(), "items": ShoppingListItemSchema(many=True)},
)
ShoppingListCreateSchema = type(
    "ShoppingListCreate",
    (serializers.Serializer,),
    {
        # The view resolves the trip from the BODY (falling back to ``?trip=``) and 404s without
        # one — so a client built from a schema that omitted it could not create a list at all.
        "trip": serializers.IntegerField(),
        "name": serializers.CharField(max_length=80),
        "is_alcohol": serializers.BooleanField(required=False, default=False),
    },
)
ShoppingPresenceSchema = type(
    "ShoppingPresence",
    (serializers.Serializer,),
    {"present": serializers.ListField(child=serializers.IntegerField())},
)
ShoppingCheckoutResultSchema = type(
    "ShoppingCheckoutResult",
    (serializers.Serializer,),
    {
        # The very body POST /api/expenses/ returns. It used to be declared a free ``DictField``
        # with the excuse that "the expenses surface owns its shape" — true, and beside the point:
        # that surface now NAMES the shape (``ExpenseDetailSerializer``, round-2 finding 7), so
        # pointing at the component costs one import and buys the checkout the same conformance
        # gate every other key here has. A free object can never be wrong and so can never be
        # checked; ``$ref: ExpenseDetail`` goes red the day the two drift.
        "expense": ExpenseDetailSerializer(
            help_text="The ten-key composite detail POST /api/expenses/ returns."
        ),
        "list": ShoppingListDetailSchema(),
        "new_list": ShoppingListDetailSchema(
            allow_null=True, help_text="The carry-over list, or null when nothing was left over."
        ),
    },
)


#: Service codes that are CONFLICTS rather than bad requests (mirrors ``expenses.views``).
_CONFLICT_CODES = frozenset({LIST_ALREADY_ARCHIVED, LIST_GONE})


def _conflict_or_reraise(exc):
    """Map a checkout conflict to 409; re-raise everything else for the global 400 handler."""
    if exc.code in _CONFLICT_CODES:
        return Response(
            {"code": exc.code, "detail": str(exc)}, status=http_status.HTTP_409_CONFLICT
        )
    raise exc


def _etag_for(payload) -> str:
    """A strong ETag over the exact JSON the client would receive.

    Hashing the SERIALIZED payload (rather than, say, ``updated_at``) means the tag changes when
    and only when the bytes change — including presence, which has no row of its own to timestamp.
    """
    blob = json.dumps(payload, sort_keys=True, separators=(",", ":"))
    return '"' + hashlib.sha256(blob.encode("utf-8")).hexdigest() + '"'


class ShoppingListViewSet(TripScopedQuerysetMixin, viewsets.GenericViewSet):
    """Lists: browse (Л1), open (Л2), create/rename, soft-delete, add rows, heartbeat, checkout."""

    queryset = ShoppingList.objects.all()
    permission_classes = [IsAuthenticated, IsTripMember]
    serializer_class = ShoppingListWriteSerializer
    #: So ``destroy`` can document the ``{reason}`` body it REQUIRES — drf-spectacular drops a
    #: request body on DELETE unless the schema class says otherwise (``AuditedDeleteAutoSchema``).
    schema = AuditedDeleteAutoSchema()

    def get_queryset(self):
        """Membership-scoped (the IDOR guard) + the additive ``?trip=`` narrowing.

        ``expense`` is joined because every card reports whether the bill it became is still
        alive; without the join Л1 would issue one extra query per archived list.
        """
        qs = super().get_queryset().select_related("trip", "expense")
        trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
        if trip_id is not None:
            qs = qs.filter(trip_id=trip_id)
        return qs

    def _scoped_trip(self):
        """Resolve the target trip through the caller's memberships (cached per request)."""
        if not hasattr(self, "_scoped_trip_cache"):
            trip_id = coerce_trip_pk_or_404(
                self.request.data.get("trip") or self.request.query_params.get("trip")
            )
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(), pk=trip_id
            )
        return self._scoped_trip_cache

    # ----------------------------------------------------------------------- #
    # Л1 — the browse screen.
    # ----------------------------------------------------------------------- #
    @extend_schema(
        parameters=[
            OpenApiParameter(
                "trip",
                int,
                location=OpenApiParameter.QUERY,
                required=True,
                description="The trip whose lists to return. Absent or unparseable -> 404.",
            )
        ],
        responses={200: ShoppingListCardSchema(many=True)},
    )
    def list(self, request, *args, **kwargs):
        """Every list of one trip, newest first, each with its progress + presence.

        Deliberately NOT paginated: a trip has a handful of lists, and the nav badge is the SUM of
        their open counts — a paged answer would make the badge quietly wrong.
        """
        trip = self._scoped_trip()
        lists = list(self.get_queryset().filter(trip=trip).prefetch_related("items"))
        # ONE presence query for the whole page. Filtering a prefetched `presence` manager per row
        # would re-query anyway, so the prefetch is not the fix — the bulk lookup is.
        presence = present_person_ids_by_list(lists, exclude_user=request.user)
        payload = [
            serialize_list(
                shopping_list,
                counts=(
                    len(shopping_list.items.all()),
                    sum(1 for item in shopping_list.items.all() if not item.is_checked),
                ),
                present=presence.get(shopping_list.id, ()),
            )
            for shopping_list in lists
        ]
        return Response(payload)

    @extend_schema(
        request=ShoppingListCreateSchema,
        responses={201: ShoppingListCardSchema},
    )
    def create(self, request, *args, **kwargs):
        """A new list on a trip the caller belongs to. 201 with the fresh (empty) card."""
        trip = self._scoped_trip()
        s = ShoppingListWriteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        shopping_list = create_list(trip=trip, actor=request.user, **s.validated_data)
        return Response(
            serialize_list(shopping_list, counts=(0, 0)), status=http_status.HTTP_201_CREATED
        )

    # ----------------------------------------------------------------------- #
    # Л2 — one list, polled.
    # ----------------------------------------------------------------------- #
    @extend_schema(responses={200: ShoppingListDetailSchema, 304: None})
    def retrieve(self, request, *args, **kwargs):
        """The list + every row + who else is looking at it, with a conditional-GET ETag."""
        shopping_list = self.get_object()
        payload = serialize_list_detail(shopping_list, viewer=request.user)
        etag = _etag_for(payload)
        # PRIVATE: the payload is per-viewer (presence excludes you), so it must never be reused
        # for another reader. `no-cache` is the conditional-GET contract, not "do not store" — the
        # client MAY keep it, it just has to revalidate, which is exactly what the poll does.
        headers = {"ETag": etag, "Cache-Control": "private, no-cache"}
        if request.headers.get("If-None-Match") == etag:
            return Response(status=http_status.HTTP_304_NOT_MODIFIED, headers=headers)
        return Response(payload, headers=headers)

    @extend_schema(
        request=ShoppingListPatchSerializer, responses={200: ShoppingListDetailSchema}
    )
    def partial_update(self, request, *args, **kwargs):
        """Rename a list / flip its alcohol default. Answers with the full detail shape."""
        shopping_list = self.get_object()
        s = ShoppingListPatchSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        update_list(shopping_list=shopping_list, actor=request.user, **s.validated_data)
        return Response(serialize_list_detail(shopping_list, viewer=request.user))

    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def destroy(self, request, *args, **kwargs):
        """Audited soft-delete — never a hard delete. Send ``{"reason": "..."}``; a blank
        one is a 400 (``REASON_REQUIRED``).

        That body IS in the document. The comment this replaces said OpenAPI has no slot for a
        DELETE body; it has one — drf-spectacular is what declined to fill it, silently, for any
        method outside PUT/PATCH/POST. ``AuditedDeleteAutoSchema`` on the viewset lifts exactly
        that refusal, so a client generated from the schema is told about the reason it cannot
        omit."""
        shopping_list = self.get_object()
        disable_list(
            shopping_list=shopping_list,
            actor=request.user,
            reason=request.data.get("reason", ""),
        )
        return Response(status=http_status.HTTP_204_NO_CONTENT)

    @extend_schema(
        request=ItemBulkAddSerializer, responses={201: ShoppingListItemSchema(many=True)}
    )
    @action(detail=True, methods=["post"], url_path="items")
    def add_items(self, request, pk=None):
        """Bulk quick-add: «строка = пункт» arrives as one action, not N."""
        shopping_list = self.get_object()
        s = ItemBulkAddSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        rows = [
            # `is_alcohol: None` means "inherit the list default" — resolved in the service, so
            # the inheritance rule lives in exactly one place.
            {k: v for k, v in row.items() if not (k == "is_alcohol" and v is None)}
            for row in s.validated_data["items"]
        ]
        created = add_items_to_list(
            shopping_list=shopping_list, actor=request.user, items=rows
        )
        return Response(
            [serialize_item(item) for item in created], status=http_status.HTTP_201_CREATED
        )

    @extend_schema(request=None, responses={200: ShoppingPresenceSchema})
    @action(detail=True, methods=["post"])
    def presence(self, request, pk=None):
        """Heartbeat: «Толя и Вика сейчас в списке». Returns the current presence, so one call
        both announces the viewer and tells them who else is there."""
        shopping_list = self.get_object()
        heartbeat(shopping_list=shopping_list, user=request.user)
        return Response(
            {"present": present_person_ids(shopping_list, exclude_user=request.user)}
        )

    @extend_schema(
        request=CheckoutSerializer,
        responses={201: ShoppingCheckoutResultSchema, 409: None},
    )
    @action(detail=True, methods=["post"])
    def checkout(self, request, pk=None):
        """Л4 «Мы на кассе» — one transaction: expense + composition + carry-over + archive."""
        shopping_list = self.get_object()
        s = CheckoutSerializer(data=request.data, context={"trip": shopping_list.trip})
        s.is_valid(raise_exception=True)
        data = s.validated_data
        try:
            result = checkout_list(
                shopping_list=shopping_list,
                actor=request.user,
                total=data["total"],
                payer_id=data["payer"],
                item_ids=data["item_ids"],
                alcohol_total=data.get("alcohol_total"),
                alcohol_person_ids=data.get("alcohol_persons", []),
                title=data.get("title", ""),
                date=data.get("date"),
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(
            {
                "expense": result["expense"],
                "list": serialize_list_detail(result["list"], viewer=request.user),
                "new_list": (
                    serialize_list_detail(result["new_list"], viewer=request.user)
                    if result["new_list"]
                    else None
                ),
            },
            status=http_status.HTTP_201_CREATED,
        )


class ListItemViewSet(TripScopedQuerysetMixin, viewsets.GenericViewSet):
    """One row: the tick (with its offline clock), its text, and its audited removal."""

    queryset = ListItem.objects.all()
    permission_classes = [IsAuthenticated, IsTripMember]
    serializer_class = ItemPatchSerializer
    #: Same reason as on the list viewset: this DELETE requires a ``{reason}`` body, and the
    #: generator will not document one for a DELETE unless the schema class allows it.
    schema = AuditedDeleteAutoSchema()

    def get_queryset(self):
        return super().get_queryset().select_related("shopping_list", "trip")

    @extend_schema(request=ItemPatchSerializer, responses={200: ShoppingListItemSchema})
    def partial_update(self, request, *args, **kwargs):
        """Tick / untick a row (with its offline clock) and/or edit its text."""
        item = self.get_object()
        s = ItemPatchSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        data = s.validated_data
        if "is_checked" in data:
            item = set_item_checked(
                item=item,
                actor=request.user,
                is_checked=data["is_checked"],
                state_at=data.get("state_at"),
            )
        text_fields = {k: data[k] for k in ("title", "qty_text", "is_alcohol") if k in data}
        if text_fields:
            item = update_item(item=item, actor=request.user, **text_fields)
        return Response(serialize_item(item))

    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def destroy(self, request, *args, **kwargs):
        """Audited soft-delete of one row. Send ``{"reason": "..."}``; a blank one is a 400
        (``REASON_REQUIRED``) — documented, like the list endpoint's DELETE next door."""
        item = self.get_object()
        disable_item(item=item, actor=request.user, reason=request.data.get("reason", ""))
        return Response(status=http_status.HTTP_204_NO_CONTENT)
