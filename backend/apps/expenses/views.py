"""Expense DRF viewset — the THIN composite surface over ``apps.expenses.services``.

The view is deliberately thin (CLAUDE.md "thin views -> fat services -> pure engine"): it
resolves the membership-scoped trip, validates SHAPE/IDS/COHERENCE via ``ExpenseWriteSerializer``,
then hands ``**validated_data`` to the service. ALL arithmetic + persistence + audit live in the
service; a service-raised ``DomainValidationError`` is mapped to ``400 {code, detail}`` by the
Plan-01 global handler — so there is NO ``try/except`` here for arithmetic (the ONE narrow
exception is mapping the soft-delete/restore guard codes to HTTP 409, which the global 400
handler cannot do).

This module does NOT import the ``domain/`` engine (the ``single-engine-importer`` import-linter
contract forbids it — only ``services.py`` may); it calls ``services.create_expense`` /
``edit_expense`` / ``disable_expense`` / ``restore_expense`` and the module-level
``serialize_expense_result`` (which lives in ``services.py`` and owns the engine call).

The IDOR spine is copied VERBATIM from the Phase-2 trips viewset:

  * ``TripScopedQuerysetMixin`` scopes ``get_queryset()`` by trip membership — the LIST-scope
    IDOR fix (object perms do NOT cover lists — Pitfall 10); a non-member gets ``[]`` on the
    list and ``404`` on a detail/write of another trip's expense.
  * ``permission_classes = [IsAuthenticated, IsTripMember]`` — 401 for unauth, object-perm for
    detail/write. Any trip MEMBER (not just the owner) may add/edit (MEMBER-02).
  * ``_scoped_trip()`` resolves the create-target trip from the payload/query through the user's
    memberships, 404ing a foreign/missing/malformed trip BEFORE any insert (the CR-02 write-hole
    fix + EXPENSES-API-1 malformed-id 404). It CACHES on ``self._scoped_trip_cache`` so the
    membership query runs at most ONCE per request (``create()`` is the sole caller on these two
    viewsets — there is no ``get_serializer_context`` override here; EXPENSES-API-3).
  * ``get_object`` is NOT overridden without ``check_object_permissions`` (DRF #5232).
"""

from django.db.models import Q
from django.http import FileResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, extend_schema, extend_schema_view
from rest_framework import serializers
from rest_framework import status as http_status
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.parsers import MultiPartParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.settings import api_settings
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from apps.common.mixins import (
    AuditedDeleteAutoSchema,
    AuditReasonSerializer,
    SoftDeleteDestroyMixin,
    TripScopedQuerysetMixin,
)
from apps.common.permissions import IsTripMember
from apps.common.queryparams import coerce_trip_pk_or_404, parse_optional_trip_filter
from apps.trips.models import Category, Trip
from apps.trips.services import (
    assert_not_last_active_category,
    create_category,
    update_category,
)
from domain.errors import DomainValidationError

from .models import Expense, ExpenseMessage, ReceiptPhoto, Settlement
from .pagination import LedgerCursorPagination
from .serializers import (
    BookingCancelSerializer,
    BookingSettleSerializer,
    CategorySerializer,
    ExpenseCreateRequestSerializer,
    ExpenseDetailSerializer,
    ExpenseDisableSerializer,
    ExpenseEditRequestSerializer,
    ExpenseMessageSerializer,
    ExpenseMessageWriteSerializer,
    ExpenseReadSerializer,
    ExpenseWriteSerializer,
    MessagePinSerializer,
    ReceiptReadSerializer,
    ReceiptUploadSerializer,
    SettlementSerializer,
    TripSetupSerializer,
)
from .services import (
    ALREADY_DISABLED,
    BOOKING_CLOSED,
    DEPOSIT_ALREADY_RETURNED,
    assert_alcohol_flag_removable,
    assert_category_kind_demotable,
    IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
    NOT_DISABLED,
    attach_receipt,
    cancel_booking,
    compute_trip_balances,
    compute_trip_reminders,
    compute_trip_reports,
    create_expense,
    create_settlement,
    detach_receipt,
    disable_expense,
    disable_settlement,
    edit_expense,
    pin_message,
    post_message,
    restore_expense,
    restore_settlement,
    return_deposit,
    serialize_expense_result,
    settle_booking,
    setup_trip,
    unpin_message,
)

#: The guard codes the service raises that are CONFLICTS, not bad requests (the view maps them to
#: HTTP 409 instead of the global 400 handler): the soft-delete/restore re-state guards (CC-71)
#: and an Idempotency-Key reused for a different payload (G1). Every OTHER ``DomainValidationError``
#: still falls through to the 400 handler.
_CONFLICT_CODES = frozenset(
    {
        ALREADY_DISABLED,
        NOT_DISABLED,
        IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
        # Ф6: a booking already settled/cancelled, or a deposit already returned. Both are
        # "somebody got there first" — the same reading as a re-delete, and the same 409, so two
        # members tapping «Внести остаток» at once see a conflict rather than a validation error.
        BOOKING_CLOSED,
        DEPOSIT_ALREADY_RETURNED,
    }
)


#: The ``Idempotency-Key`` header, documented ONCE and reused by all three money-writing POSTs
#: (composite create, ``booking/settle``, ``POST /api/settlements/``). The document is what the
#: Telegram bot and the iOS client get built from, and the two newer routes were shipped without
#: dedupe at all — so the header now has to be visible on every route that takes it, in the same
#: words, or a generated client will keep sending duplicates on retry.
_IDEMPOTENCY_KEY_PARAMETER = OpenApiParameter(
    name="Idempotency-Key",
    type=str,
    location=OpenApiParameter.HEADER,
    required=False,
    description=(
        "Optional per-trip dedupe key (G3). Resubmitting with the SAME key and the SAME payload "
        "replays the original object and returns HTTP 200 with the identical body — nothing is "
        "written twice. Reusing the key with a DIFFERENT payload returns HTTP 409 "
        "(IDEMPOTENCY_KEY_PAYLOAD_MISMATCH)."
    ),
)


def _conflict_or_reraise(exc):
    """Map a soft-delete/restore guard code to a 409 Response; re-raise everything else.

    ``ALREADY_DISABLED`` / ``NOT_DISABLED`` (CC-71) and the Ф6 booking-state guards are conflicts,
    returned as a 409 ``{code, detail}`` body (mirroring the global handler's shape). Any OTHER
    ``DomainValidationError`` (e.g. ``REASON_REQUIRED`` on a blank reason) is re-raised so the
    Plan-01 global handler maps it to 400 — the view never swallows a non-conflict error. Shared
    by ``ExpenseViewSet`` and ``SettlementViewSet`` (the lifecycle is identical).
    """
    if exc.code in _CONFLICT_CODES:
        return Response(
            {"code": exc.code, "detail": str(exc)},
            status=http_status.HTTP_409_CONFLICT,
        )
    raise exc


def _wants_feed_hidden(raw):
    """Coerce the DELETE body's OPTIONAL ``hide_from_feed`` to a bool — totally, never raising.

    Sent only by the write toast's «Отменить» (Ф2 §9, decision D3). A JSON client sends a real
    ``true``/``false``; a form-encoded one sends the string. Anything else — absent, null,
    garbage — means "do not hide", which is the SAFE default: the failure mode of a mis-parse is
    then a struck-through tombstone that should have vanished (visible, self-correcting, one tap
    from being deleted properly) rather than a 400 that aborts the undo and leaves the expense
    ACTIVE on the ledger. This flag is presentation, not money — it never gets to fail a delete.
    """
    if isinstance(raw, bool):
        return raw
    return isinstance(raw, str) and raw.strip().lower() in {"true", "1"}


def _wants_hidden_included(raw):
    """Coerce the LIST query param ``?include_hidden=`` to a bool — same TOTAL coercion.

    Deliberately the same parser as ``_wants_feed_hidden``: both are presentation flags whose
    mis-parse must degrade to the SAFE default (``False`` = today's feed) rather than raise.
    Query params always arrive as strings, so ``?include_hidden=1`` / ``=true`` are the real
    inputs; the bool branch just keeps the function total for a direct call.
    """
    return _wants_feed_hidden(raw)


@extend_schema_view(
    list=extend_schema(
        parameters=[
            OpenApiParameter(
                name="include_hidden",
                type=bool,
                location=OpenApiParameter.QUERY,
                required=False,
                description=(
                    "Also return expenses the REQUESTING USER hid via a toast undo "
                    "(DELETE with hide_from_feed). Never exposes another member's hidden "
                    "rows — the group feed is identical with or without it. Defaults to false."
                ),
            )
        ]
    )
)
class ExpenseViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD + composite create + cursor history + breakdown detail + disable/restore.

    ``trip_lookup`` is the mixin default (``trip__memberships__user``) — Expense has a ``trip``
    FK, so the default scopes the LIST by membership (the IDOR fix). The READ serializer drives
    list/detail; the composite WRITE serializer validates create/edit payloads.

    ``serializer_class`` is the LIST serializer and nothing more. Every other operation on this
    viewset names its own request and response through ``@extend_schema``, because an un-annotated
    method INHERITS this one — which is how the composite money path came to be documented as
    taking and returning the flat history row in both directions (round-2 finding 7). If you add
    an operation here, annotate it.
    """

    queryset = Expense.objects.all()
    serializer_class = ExpenseReadSerializer
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = LedgerCursorPagination
    #: So ``destroy`` can document the ``{reason}`` body it REQUIRES — the generator drops a
    #: request body on DELETE unless the schema class says otherwise (see the class's docstring).
    schema = AuditedDeleteAutoSchema()

    # ----------------------------------------------------------------------- #
    # Trip resolution + queryset scoping (the IDOR spine).
    # ----------------------------------------------------------------------- #
    def _scoped_trip(self):
        """Resolve the create-target trip from the request, membership-checked (cached).

        The client names ``trip`` in the payload (create) or the ``trip`` query param (list);
        we look it up through the trips the requesting user is a member of, so a foreign/unknown
        trip 404s before any insert (CR-02 write-hole fix). A missing ``trip`` also 404s. Cached
        on the instance so the lookup runs ONCE per request despite ``get_serializer_context``
        and ``create`` both needing it.
        """
        if not hasattr(self, "_scoped_trip_cache"):
            # Missing/malformed ``trip`` -> 404 "you must name a valid trip" (EXPENSES-API-1):
            # ``coerce_trip_pk_or_404`` raises Http404 on None/''/non-int, so a non-numeric value
            # no longer reaches ``get_object_or_404(..., pk="abc")`` as an uncaught ValueError 500.
            trip_id = coerce_trip_pk_or_404(
                self.request.data.get("trip") or self.request.query_params.get("trip")
            )
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(),
                pk=trip_id,
            )
        return self._scoped_trip_cache

    #: Actions that must SEE disabled rows in their scoped queryset. ``list`` is the history feed
    #: (active + disabled, flagged). ``restore`` operates BY DEFINITION on a disabled expense, so
    #: it must resolve one (else ``get_object`` 404s before ``restore_expense`` can run). ``destroy``
    #: must resolve a disabled expense too, so a RE-disable returns the CC-71 409 conflict rather
    #: than a 404 (a 404 would wrongly hide an existing-but-disabled expense from its own member).
    #:
    #: ``retrieve`` IS IN THE SET, and it is the newest member. A soft-deleted expense is not gone —
    #: it is a TOMBSTONE the group is meant to be able to look at and restore, and the card is
    #: written for exactly that (a struck-through head, a who-deleted/reason banner, «Восстановить»
    #: instead of «Удалить»). With ``retrieve`` on the ACTIVE-only manager that whole branch was
    #: unreachable code, and the two paths that reach it — deleting an expense from its own card,
    #: and «Отменить бронь · Вернули», which soft-deletes as its refund — answered the user a red
    #: «Расход не найден» over the row they had just acted on. Note that the WRITE detail actions
    #: (``update``/``partial_update`` and every booking/message action) stay on the ACTIVE-only
    #: manager: you may READ a tombstone, never edit, settle or comment on one.
    #:
    #: ``list`` additionally EXCLUDES ``hidden_from_feed=True`` (decision D3) — see
    #: ``get_queryset``. That filter is scoped to ``list`` ALONE, so ``retrieve``/``restore``/
    #: ``destroy`` keep resolving an undone row by id.
    _ALL_OBJECTS_ACTIONS = frozenset({"list", "retrieve", "restore", "destroy"})

    def get_queryset(self):
        """Scope by trip membership; some actions see disabled rows (``all_objects``), others not.

        ``list`` / ``retrieve`` / ``restore`` / ``destroy`` use ``all_objects`` (they must resolve a
        disabled expense — the history flag, the tombstone card with its restore control, the
        restore target, and the re-disable 409 guard respectively); ``update`` and every write
        ACTION use the default ``objects`` manager (ACTIVE only) so a soft-deleted expense 404s on
        edit/settle/cancel/comment. Membership scoping is applied in EVERY branch, so a non-member
        still gets ``[]``/404 — the IDOR guarantee holds regardless of manager (the ``all_objects``
        branch never widens visibility beyond the user's own trips).
        """
        base = Expense.all_objects if self.action in self._ALL_OBJECTS_ACTIONS else Expense.objects
        qs = base.filter(trip__memberships__user=self.request.user).distinct()
        if self.action in {"list", "retrieve"}:
            # D3: a record undone straight from the write toast leaves the feed entirely. THE READ
            # ACTIONS ONLY — ``restore``/``destroy`` must still RESOLVE such a row by id (else a
            # restore would 404, and a re-delete would 404 instead of the CC-71 409), and an
            # ORDINARY soft-delete leaves the flag False so its tombstone keeps rendering
            # struck-through with its restore button. The column is NOT NULL with a
            # False default, so excluding True is exactly filtering on False; no join, no
            # extra query, no N+1. The audit trace is untouched by any of this — it is
            # simply not readable by any client (there is no audit read API at all).
            #
            # ``retrieve`` JOINED THIS FILTER WHEN IT JOINED ``_ALL_OBJECTS_ACTIONS``, and it had
            # to. Opening the detail to disabled rows is about TOMBSTONES — the struck-through card
            # with its «Восстановить» — and an undone row is the one soft-delete that is explicitly
            # NOT a tombstone: D3 authorised it to leave every surface a client can see. Without
            # this line the manager switch would have quietly handed «Отменить» back the visibility
            # it was designed to remove, addressable by id by any member of the trip.
            #
            # ...WHICH IS EXACTLY WHY ``?include_hidden=1`` EXISTS. ``restore_expense`` clears
            # the flag correctly, but with the row gone from ``list``, 404ing on ``retrieve``
            # (disabled) and unreadable in the audit log, nothing could REACH it once the
            # 5-second toast unmounted — «Отменить» would be a one-tap permanently destructive
            # action on a phone. The escape hatch is scoped as narrowly as the hide itself: it
            # re-admits ONLY rows the requesting user created, so the GROUP feed is byte-identical
            # with or without the param and one member can never use it to read another's undone
            # bills. Default stays exclusion; no UI consumes this yet (Ф2 ships no screen for it)
            # — it exists so the data is recoverable rather than orphaned. It now works on
            # ``retrieve`` as well, which is what finally makes it lead somewhere: the author can
            # list their undone rows AND open one.
            hidden = Q(hidden_from_feed=True)
            if _wants_hidden_included(self.request.query_params.get("include_hidden")):
                hidden &= ~Q(created_by=self.request.user)
            qs = qs.exclude(hidden)
        # ADDITIVE ?trip= narrowing (mirrors CategoryViewSet): a user in ≥2 trips sees only the
        # requested trip's expenses. The membership scope above stays the IDOR guard; the manager
        # switch is untouched. A non-integer ?trip= is a clean 400 (parse_optional_trip_filter),
        # never a 500. Detail actions normally carry no ?trip=, but if one is appended the same
        # additive narrowing applies harmlessly (it cannot widen past the membership scope).
        trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
        if trip_id is not None:
            qs = qs.filter(trip_id=trip_id)
        # ``ExpenseReadSerializer.payers`` walks ``expense.payments`` for every row it renders
        # (UX-11). Without this prefetch the history feed would issue one extra query PER ROW;
        # with it, one query for the whole page. The prefetch goes through Payment's default
        # (active-only) manager — exactly what the serializer reads.
        #
        # ``booking`` (Ф6) is a reverse OneToOne, so it JOINs rather than prefetches — and it has to
        # be here for the same reason: ``get_booking`` touches it on every row, and without the
        # select_related that is one query per row plus a ``DoesNotExist`` round-trip for every
        # ordinary bill in the feed.
        return qs.select_related("booking").prefetch_related("payments")

    # NOTE (EXPENSES-API-3): no get_serializer_context override — create() builds the WRITE
    # serializer explicitly with context={"trip": trip}, and list/retrieve's ExpenseReadSerializer
    # does not consume ctx["trip"], so a create-branch here would be dead code.

    # ----------------------------------------------------------------------- #
    # Composite create (EXP-01 / PAY-01,02 / FOOD-01..04 / AUDIT-01).
    # ----------------------------------------------------------------------- #
    # The document is what the Telegram bot and the iOS client get BUILT from, and this is the
    # route that records money. Request and response are named SEPARATELY because they are not the
    # same shape and never were: the body is the guided composite payload plus ``trip``, the answer
    # is the ten-key detail ``serialize_expense_result`` builds. Both statuses are listed — a
    # replay answers 200, which the inherited documentation never mentioned.
    @extend_schema(
        request=ExpenseCreateRequestSerializer,
        responses={201: ExpenseDetailSerializer, 200: ExpenseDetailSerializer},
        parameters=[_IDEMPOTENCY_KEY_PARAMETER],
    )
    def create(self, request, *args, **kwargs):
        """Validate the composite payload + call ``create_expense`` -> 201 fresh / 200 replay.

        The serializer checks shape/ids/coherence; the engine (inside the service) checks the
        arithmetic and raises ``DomainValidationError`` -> 400 via the global handler.
        ``Idempotency-Key`` dedupes a duplicate composite POST within the trip (G1/G2): an
        identical resubmit replays the original expense as ``200`` (``created=False``); a fresh
        create is ``201`` (``created=True``); a same-key/different-payload resubmit is a ``409``
        conflict (``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH``, routed via ``_conflict_or_reraise`` — every
        other ``DomainValidationError`` still falls through to the 400 handler).
        """
        trip = self._scoped_trip()
        s = ExpenseWriteSerializer(data=request.data, context={"trip": trip})
        s.is_valid(raise_exception=True)
        try:
            result, created = create_expense(
                trip=trip,
                actor=request.user,
                idempotency_key=request.headers.get("Idempotency-Key"),
                **self._service_kwargs(trip, s.validated_data),
            )
        except DomainValidationError as exc:
            # An Idempotency-Key payload mismatch is a 409; arithmetic codes re-raise -> 400.
            return _conflict_or_reraise(exc)
        status_code = (
            http_status.HTTP_201_CREATED if created else http_status.HTTP_200_OK
        )
        return Response(result, status=status_code)

    # ----------------------------------------------------------------------- #
    # Breakdown detail.
    # ----------------------------------------------------------------------- #
    @extend_schema(responses={200: ExpenseDetailSerializer})
    def retrieve(self, request, *args, **kwargs):
        """Return the scoped expense's read fields + the full per-payer breakdown + balances.

        ``serialize_expense_result`` (in services.py — the sole engine importer) builds the
        ``{expense, breakdown, balances}`` shape; money is serialized as decimal strings (CC-38).
        ``get_object`` 404s a NON-MEMBER via the scoped queryset.

        A SOFT-DELETED expense is returned, with ``expense.status == "disabled"`` — see
        ``_ALL_OBJECTS_ACTIONS``. Its ``balances`` are the trip's, and it contributes nothing to
        them: ``compute_trip_balances`` folds the ACTIVE ledger, so the tombstone's own shares are
        already zero everywhere. That is what lets the card render «Расход скрыт» honestly instead
        of showing a member an access error over their own deleted bill.
        """
        expense = self.get_object()
        return Response(serialize_expense_result(expense))

    # ----------------------------------------------------------------------- #
    # Edit (audited = version history) — full composite replace + a required reason.
    # ----------------------------------------------------------------------- #
    @extend_schema(
        request=ExpenseEditRequestSerializer,
        responses={200: ExpenseDetailSerializer},
        description=(
            "Edit an expense: a FULL composite replace plus a required, non-blank ``reason`` "
            "(stored on the append-only audit entry with the actor). The answer is the same "
            "ten-key detail a create returns, recomputed."
        ),
    )
    def update(self, request, *args, **kwargs):
        """Edit an expense via ``edit_expense`` (full composite + reason). PUT and PATCH alike.

        The composite edit is a full replace (the service hard-replaces child rows); both PUT and
        PATCH validate the full ``ExpenseWriteSerializer`` payload. A blank reason -> the service
        raises ``AUDIT_ACTOR_REASON_REQUIRED`` -> 400 via the global handler.

        The ONE ``try`` here is the same narrow one ``create``/``destroy``/``restore`` carry:
        ``_apply_booking`` refuses an edit that would rewrite an ALREADY-RETURNED deposit, and
        that is a state conflict («кто-то уже отметил залог возвращённым»), not a malformed
        payload — so it gets the 409 the double-tap on «Вернули» gets, from the same frozenset.
        Every arithmetic/validation code still re-raises to the global 400 handler.
        """
        expense = self.get_object()
        s = ExpenseWriteSerializer(data=request.data, context={"trip": expense.trip})
        s.is_valid(raise_exception=True)
        try:
            result = edit_expense(
                expense=expense,
                actor=request.user,
                reason=request.data.get("reason", ""),
                **self._service_kwargs(expense.trip, s.validated_data),
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(result, status=http_status.HTTP_200_OK)

    @extend_schema(
        request=ExpenseEditRequestSerializer,
        responses={200: ExpenseDetailSerializer},
        description=(
            "PATCH IS NOT A PARTIAL UPDATE. The composite edit is a full replace and this route "
            "delegates to PUT, so every field the PUT body requires is required here too, "
            "``reason`` included — an omitted list is read as «this bill has none», not as «leave "
            "it alone». The generator splits PATCH bodies into an all-optional ``Patched…`` "
            "component regardless of what the route declares; this sentence is the correction, "
            "and PUT is the shape to build against."
        ),
    )
    def partial_update(self, request, *args, **kwargs):
        # The composite edit is a full replace; PATCH delegates to the same full-validate path.
        return self.update(request, *args, **kwargs)

    # ----------------------------------------------------------------------- #
    # Soft-delete (DELETE with reason) — re-disable -> 409.
    # ----------------------------------------------------------------------- #
    @extend_schema(request=ExpenseDisableSerializer, responses={204: None})
    def destroy(self, request, *args, **kwargs):
        """Soft-delete via ``disable_expense`` (reason + actor, append-only audit) -> 204.

        Re-disabling an already-disabled expense raises ``ALREADY_DISABLED`` — mapped to HTTP
        409 (a conflict, not a bad request). A blank reason raises ``REASON_REQUIRED`` -> 400 via
        the global handler (every non-conflict ``DomainValidationError`` is re-raised, NOT
        swallowed, so the 400 handler still sees it).

        The body carries the free-text ``reason`` (unchanged — there is NO reason enum; the
        toast's «отменено сразу после записи» is just a client-supplied constant string) and,
        OPTIONALLY, ``hide_from_feed: true`` (decision D3), which additionally drops the row
        out of the history feed. Omitted/false = today's behaviour exactly: the tombstone
        stays in the feed, struck through, restorable.

        THE FLAG IS A REQUEST, NOT A COMMAND. This action is guarded only by
        ``IsAuthenticated + IsTripMember``, so any member can send it about any expense in the
        trip; ``disable_expense`` re-establishes the narrow thing D3 actually authorised (the
        AUTHOR's own record, inside ``UNDO_HIDE_WINDOW``) and silently DOWNGRADES anything else
        to an ordinary visible soft-delete. The view stays thin on purpose: the rule is a ledger
        rule (it decides what the group can still see), so it lives with the write, not with the
        parsing — and both other callers of the service inherit it for free.
        """
        expense = self.get_object()
        reason = request.data.get("reason", "")
        try:
            disable_expense(
                expense=expense,
                actor=request.user,
                reason=reason,
                hide_from_feed=_wants_feed_hidden(request.data.get("hide_from_feed")),
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(status=http_status.HTTP_204_NO_CONTENT)

    # ----------------------------------------------------------------------- #
    # Restore (POST /{id}/restore/) — restore of an active expense -> 409.
    # ----------------------------------------------------------------------- #
    # ``request=AuditReasonSerializer``: a restore takes ``{reason}`` and nothing else. Inheriting
    # the viewset's serializer documented the whole expense row as the body — an invitation to send
    # back the object the client is trying to restore, and no mention of the one field that is
    # actually required (finding 13).
    @extend_schema(request=AuditReasonSerializer, responses={200: ExpenseReadSerializer})
    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """Re-enable a disabled expense via ``restore_expense`` (action="enable" audit).

        Restoring an expense that is not disabled raises ``NOT_DISABLED`` -> 409. A restore is an
        accountable action (it re-activates a ledger row and changes balances), so an omitted/blank
        reason raises ``AUDIT_ACTOR_REASON_REQUIRED`` -> 400 — symmetric with disable
        (ACCOUNTS-AUDIT-COMMON-2). Returns the restored expense's read representation.
        """
        expense = self.get_object()
        try:
            restore_expense(
                expense=expense, actor=request.user, reason=request.data.get("reason", "")
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        expense.refresh_from_db()
        return Response(ExpenseReadSerializer(expense).data, status=http_status.HTTP_200_OK)

    # ----------------------------------------------------------------------- #
    # Ф6 — the booking actions (Э2 «Внести остаток», Э4 «Отменить», Ж2 «Вернули залог»)
    # and the card's discussion thread. THIN, like every action above: resolve the
    # membership-scoped expense, validate the body, hand it to the service. All of the
    # locking, arithmetic and audit lives there; a ``BOOKING_*`` conflict code becomes a
    # 409 via ``_conflict_or_reraise`` and everything else falls through to the 400 handler.
    #
    # The expense is resolved through ``get_object()``, so these routes inherit the whole IDOR
    # spine unchanged: a non-member 404s, and (because none of these actions is in
    # ``_ALL_OBJECTS_ACTIONS``) a soft-deleted expense 404s too — you cannot settle or comment
    # on a bill that has been removed from the ledger.
    # ----------------------------------------------------------------------- #
    # AN ``@action`` WITH NO SCHEMA INHERITS THE VIEWSET'S ``serializer_class``, which documented
    # every one of these routes as taking AND returning ``ExpenseRead`` — a body no client should
    # ever send and a shape none of them returns. The document is what the Telegram bot and the iOS
    # client get built from, so each action names its own request and its own response here.
    #
    # The three booking actions all answer ``serialize_expense_result`` — the SAME ten-key detail
    # create/retrieve/update answer — so they name ``ExpenseDetailSerializer`` rather than the
    # placeholder «an object» they carried while no component described that shape.
    @extend_schema(
        request=BookingSettleSerializer,
        responses={200: ExpenseDetailSerializer},
        parameters=[_IDEMPOTENCY_KEY_PARAMETER],
    )
    @action(detail=True, methods=["post"], url_path="booking/settle")
    def booking_settle(self, request, pk=None):
        """Record one more payment against the booking; returns the recomputed expense detail.

        ANY trip member may do this — the brief is explicit («внести остаток» доступен любому) —
        and the payer is asked rather than assumed, so the money lands on the right wallet.

        This route writes real money, so it honours ``Idempotency-Key`` exactly as the composite
        create does (finding 21): an identical resubmit replays the same expense detail with NO
        second Payment, and the same key over a different body is a 409. The status code stays
        200 either way — a settle has always answered 200, and a replay is not a different
        outcome to the caller.
        """
        expense = self.get_object()
        s = BookingSettleSerializer(data=request.data, context={"trip": expense.trip})
        s.is_valid(raise_exception=True)
        try:
            result = settle_booking(
                expense=expense,
                actor=request.user,
                idempotency_key=request.headers.get("Idempotency-Key"),
                amount=s.validated_data["amount"],
                # `get_object_or_404`, not `.get()`: the serializer proved the id is one of the
                # trip's ACTIVE people, but a removal between that check and this line would
                # otherwise be an unhandled DoesNotExist -> 500 + stack trace (T-03-01).
                payer=get_object_or_404(expense.trip.persons, id=s.validated_data["payer"]),
                # No date given -> today. The payment DID happen, and dating it to the expense's
                # own day would put the remainder on the day the booking was made.
                paid_on=s.validated_data.get("paid_on") or timezone.localdate(),
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(result, status=http_status.HTTP_200_OK)

    @extend_schema(request=BookingCancelSerializer, responses={200: ExpenseDetailSerializer})
    @action(detail=True, methods=["post"], url_path="booking/cancel")
    def booking_cancel(self, request, pk=None):
        """Cancel the booking as refunded or burned (both audited, both with a required reason)."""
        expense = self.get_object()
        s = BookingCancelSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        try:
            result = cancel_booking(
                expense=expense,
                actor=request.user,
                outcome=s.validated_data["outcome"],
                reason=s.validated_data["reason"],
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(result, status=http_status.HTTP_200_OK)

    # ``request=None``: a one-tap fact takes no body at all. Documenting one invited clients to
    # invent a payload for it.
    @extend_schema(request=None, responses={200: ExpenseDetailSerializer})
    @action(detail=True, methods=["post"], url_path="booking/deposit-return")
    def booking_deposit_return(self, request, pk=None):
        """Mark the refundable deposit as returned — a fact, not a money movement (see the service)."""
        expense = self.get_object()
        try:
            result = return_deposit(expense=expense, actor=request.user)
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(result, status=http_status.HTTP_200_OK)

    # Two verbs, two contracts: GET reads the whole thread, POST adds one message and answers
    # with the created row (201). Stacked ``methods=``-scoped decorators are how spectacular takes
    # a multi-verb action.
    @extend_schema(
        methods=["GET"], responses={200: ExpenseMessageSerializer(many=True)}
    )
    @extend_schema(
        methods=["POST"],
        request=ExpenseMessageWriteSerializer,
        responses={201: ExpenseMessageSerializer},
    )
    # ``pagination_class=None`` is not decoration: the viewset paginates (cursor history), so
    # without it the SCHEMA advertised a paginated envelope for a route that returns a bare array —
    # the docstring's "not paginated, deliberately" written down where a generated client reads it.
    @action(
        detail=True, methods=["get", "post"], url_path="messages", pagination_class=None
    )
    def messages(self, request, pk=None):
        """The expense's discussion thread: GET the whole thread, POST one message.

        Not paginated, deliberately: a thread hangs off ONE expense and is read whole on the card,
        so a cursor envelope would buy nothing and cost the client a second shape to parse. The
        1000-character cap on a message plus the natural size of "notes about one booking" keep the
        payload small; if a trip ever proves otherwise, adding pagination here is additive.
        """
        expense = self.get_object()
        if request.method == "POST":
            body = ExpenseMessageWriteSerializer(data=request.data)
            body.is_valid(raise_exception=True)
            message = post_message(
                expense=expense, actor=request.user, text=body.validated_data["text"]
            )
            return Response(
                ExpenseMessageSerializer(message, context=self._thread_context(expense)).data,
                status=http_status.HTTP_201_CREATED,
            )
        thread = expense.messages.all()
        return Response(
            ExpenseMessageSerializer(
                thread, many=True, context=self._thread_context(expense)
            ).data
        )

    @extend_schema(request=MessagePinSerializer, responses=ExpenseMessageSerializer)
    @action(detail=True, methods=["post"], url_path="messages/pin")
    def messages_pin(self, request, pk=None):
        """Pin a message as the expense's ONE dated reminder — or unpin it with ``pin_at: null``.

        The message id is checked against THIS expense's own thread rather than looked up globally:
        without that, a member of trip A could pin a message belonging to trip B by naming its id
        (the expense is membership-scoped, the message id was not). ``expense.messages`` is the
        active-only related manager, so a soft-deleted message 404s here as well.
        """
        expense = self.get_object()
        body = MessagePinSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        message = get_object_or_404(expense.messages, pk=body.validated_data["message"])
        pin_at = body.validated_data.get("pin_at")
        if pin_at is None:
            unpin_message(message=message, actor=request.user)
        else:
            pin_message(message=message, actor=request.user, pin_at=pin_at)
        message.refresh_from_db()
        return Response(
            ExpenseMessageSerializer(message, context=self._thread_context(expense)).data
        )

    def _thread_context(self, expense):
        """Build the user->Person map the message serializer renders bubbles from (ONE query).

        The thread is written by users and displayed as participants; resolving that per message
        would be a query per bubble. Built here, once, and handed to the serializer as context.
        """
        return {
            "persons_by_user": {
                person.user_id: person
                for person in expense.trip.persons.all()
                if person.user_id is not None
            }
        }

    # ----------------------------------------------------------------------- #
    # Helpers.
    # ----------------------------------------------------------------------- #
    def _service_kwargs(self, trip, validated_data):
        """Adapt validated_data to the ``create_expense``/``edit_expense`` kwargs.

        ``ExpenseWriteSerializer`` carries ``category`` as an INT id (already validated same-trip
        by the serializer); the service expects a ``Category`` instance (it assigns
        ``Expense.objects.create(category=...)``). Resolve it from the scoped trip's categories.
        ``participations`` / ``alcohol`` / ``payments`` / ``personal_items`` are plain dict lists
        the service iterates.

        NOTE: this adapter ENUMERATES the service kwargs rather than splatting
        ``dict(validated_data)``, so a new serializer field does NOT reach the service on its own.
        ``personal_items`` (Ф2) therefore needs the explicit line below — without it the field
        validates, the client sees a 201, and the dishes are silently dropped on the floor.
        """
        data = dict(validated_data)
        # The serializer validated the category is in the trip, but it is re-resolved here via the
        # ACTIVE-only manager: if it were soft-disabled in the window between validate and now (or a
        # stale id slips through), .get() would raise Category.DoesNotExist -> unhandled 500. Map it
        # to a clean 400 instead (EXP-5). Currently latent (categories have no v1 disable surface).
        try:
            category = trip.categories.get(id=data.pop("category"))
        except Category.DoesNotExist:
            raise serializers.ValidationError({"category": "category not found in this trip."})
        return {
            "category": category,
            "date": data["date"],
            "total": data["total"],
            "title": data.get("title", ""),
            "participations": data["participations"],
            "alcohol": data.get("alcohol", []),
            "payments": data["payments"],
            "personal_items": data.get("personal_items", []),
            # Ф6 — the prepayment overlay, or None. On an EDIT, None genuinely means "remove the
            # booking" (the composite edit is a full replace), which is why the serializer marks the
            # field ``allow_null`` rather than merely optional.
            "booking": data.get("booking"),
        }


# =========================================================================== #
# Plan 04 — Settlement lifecycle viewset + the recompute-on-read balances singleton.
# (Appended after ExpenseViewSet; the IDOR spine + 409 carve-out are copied from it.)
# =========================================================================== #
class SettlementViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over Settlements (create / history list / soft-delete / restore) — SETTLE-01/02.

    Mirrors ``ExpenseViewSet`` (the IDOR spine + the 409 carve-out): ``trip_lookup`` is the
    mixin default (``trip__memberships__user``) — Settlement has a ``trip`` FK, so the LIST is
    membership-scoped (a non-member gets ``[]``); ``IsTripMember`` 404s a non-member on
    detail/write; ``IsAuthenticated`` 401s an unauth request.

    A settlement is a direct payer->payer transfer with NO engine input — ``create()`` validates
    the same-trip payer references (CR-01) and persists via ``create_settlement``; the balance
    fold (the A2 sign) lives in ``compute_trip_balances`` and is exercised through ``BalancesView``.
    """

    queryset = Settlement.objects.all()
    serializer_class = SettlementSerializer
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = LedgerCursorPagination
    #: Same reason as on ``ExpenseViewSet``: the DELETE here REQUIRES a ``{reason}`` body, and the
    #: generator will not document one for a DELETE unless the schema class allows it.
    schema = AuditedDeleteAutoSchema()
    # A settlement is create + soft-delete + restore only — there is NO edit path (no
    # edit_settlement service; mirrors the create+disable+restore lifecycle). update()/
    # partial_update() are NOT overridden, so DRF's default would run SettlementSerializer WITHOUT
    # the create-time context["trip"], raising KeyError -> 500. Drop PUT/PATCH so an (unsupported)
    # settlement edit is a clean 405, never a 500 (FRESH-BACKEND, round 2).
    http_method_names = ["get", "post", "delete", "head", "options", "trace"]

    #: Actions that must SEE disabled rows (mirrors ExpenseViewSet): ``list`` is the history feed
    #: (active + disabled, flagged); ``restore`` targets a disabled settlement BY DEFINITION;
    #: ``destroy`` must resolve a disabled settlement so a RE-disable returns the CC-71 409 rather
    #: than a 404 that would wrongly hide an existing-but-disabled row from its own member.
    _ALL_OBJECTS_ACTIONS = frozenset({"list", "restore", "destroy"})

    def _scoped_trip(self):
        """Resolve the create-target trip from the request, membership-checked (cached).

        Identical to ``ExpenseViewSet._scoped_trip``: the client names ``trip`` in the payload
        (create) or the ``trip`` query param (list); we look it up through the user's memberships
        so a foreign/unknown trip 404s before any insert (CR-02 write-hole fix). Cached so the
        membership query runs ONCE per request despite ``get_serializer_context`` + ``create``.
        """
        if not hasattr(self, "_scoped_trip_cache"):
            # Missing/malformed ``trip`` -> 404 "you must name a valid trip" (EXPENSES-API-1):
            # ``coerce_trip_pk_or_404`` raises Http404 on None/''/non-int, so a non-numeric value
            # no longer reaches ``get_object_or_404(..., pk="abc")`` as an uncaught ValueError 500.
            trip_id = coerce_trip_pk_or_404(
                self.request.data.get("trip") or self.request.query_params.get("trip")
            )
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(),
                pk=trip_id,
            )
        return self._scoped_trip_cache

    def get_queryset(self):
        """Scope by trip membership; ``list``/``restore``/``destroy`` see disabled rows.

        ``all_objects`` for the history-flag / restore-target / re-disable-guard actions, the
        default ``objects`` (ACTIVE only) otherwise. Membership scoping is applied in EVERY branch
        so a non-member still gets ``[]``/404 — IDOR holds regardless of manager (the ``all_objects``
        branch never widens visibility beyond the user's own trips).
        """
        base = (
            Settlement.all_objects
            if self.action in self._ALL_OBJECTS_ACTIONS
            else Settlement.objects
        )
        qs = base.filter(trip__memberships__user=self.request.user).distinct()
        # ADDITIVE ?trip= narrowing (mirrors CategoryViewSet): a user in ≥2 trips sees only the
        # requested trip's settlements. The membership scope above stays the IDOR guard; the manager
        # switch is untouched. A non-integer ?trip= is a clean 400 (parse_optional_trip_filter),
        # never a 500. Detail actions normally carry no ?trip=, but if one is appended the same
        # additive narrowing applies harmlessly (it cannot widen past the membership scope).
        trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
        if trip_id is not None:
            qs = qs.filter(trip_id=trip_id)
        return qs

    # NOTE (EXPENSES-API-3): no get_serializer_context override — create() builds the serializer
    # explicitly with context={"trip": trip}, so a create-branch here would be dead code.

    # 201 AND 200: an idempotent replay answers 200 with the ORIGINAL settlement, which the
    # default (201-only) documentation never mentioned — a strict generated client treats the
    # replay as an unexpected status and can conclude the transfer failed. Same fix as on the
    # composite create next door.
    @extend_schema(
        parameters=[_IDEMPOTENCY_KEY_PARAMETER],
        responses={201: SettlementSerializer, 200: SettlementSerializer},
    )
    def create(self, request, *args, **kwargs):
        """Validate the settlement payload + call ``create_settlement`` -> 201 fresh / 200 replay.

        The serializer checks the same-trip payer references (CR-01) + ``from_payer != to_payer``;
        the service persists + audits atomically. Returns the created settlement's representation.

        ``Idempotency-Key`` dedupes the transfer (finding 41): the same key with the same body
        replays the ORIGINAL settlement as a 200 and records nothing new; the same key with a
        different body is a 409 (``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH``, routed through
        ``_conflict_or_reraise`` like every other conflict on this viewset).
        """
        trip = self._scoped_trip()
        s = SettlementSerializer(data=request.data, context={"trip": trip})
        s.is_valid(raise_exception=True)
        try:
            settlement, created = create_settlement(
                trip=trip,
                actor=request.user,
                idempotency_key=request.headers.get("Idempotency-Key"),
                from_payer=s.validated_data["from_payer"],
                to_payer=s.validated_data["to_payer"],
                amount=s.validated_data["amount"],
                date=s.validated_data["date"],
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        status_code = (
            http_status.HTTP_201_CREATED if created else http_status.HTTP_200_OK
        )
        return Response(SettlementSerializer(settlement).data, status=status_code)

    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def destroy(self, request, *args, **kwargs):
        """Soft-delete via ``disable_settlement`` (reason + actor, append-only audit) -> 204.

        Re-disabling an already-disabled settlement raises ``ALREADY_DISABLED`` -> 409 (a
        conflict, not a bad request). A blank reason raises ``REASON_REQUIRED`` -> 400 via the
        global handler (every non-conflict ``DomainValidationError`` is re-raised, NOT swallowed).
        """
        settlement = self.get_object()
        reason = request.data.get("reason", "")
        try:
            disable_settlement(settlement=settlement, actor=request.user, reason=reason)
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(status=http_status.HTTP_204_NO_CONTENT)

    @extend_schema(request=AuditReasonSerializer, responses={200: SettlementSerializer})
    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """Re-enable a disabled settlement via ``restore_settlement`` (action="enable" audit).

        Restoring a settlement that is not disabled raises ``NOT_DISABLED`` -> 409. A restore is
        accountable, so an omitted/blank reason raises ``AUDIT_ACTOR_REASON_REQUIRED`` -> 400 —
        symmetric with disable (ACCOUNTS-AUDIT-COMMON-2). Returns the restored representation.
        """
        settlement = self.get_object()
        try:
            restore_settlement(
                settlement=settlement,
                actor=request.user,
                reason=request.data.get("reason", ""),
            )
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        settlement.refresh_from_db()
        return Response(SettlementSerializer(settlement).data, status=http_status.HTTP_200_OK)


class BalancesView(APIView):
    """``GET /api/trips/{trip_id}/balances/`` — recompute who-owes-whom on EVERY read.

    A singleton-per-trip read (not a CRUD collection), so an ``APIView`` mounted at a nested
    ``path()`` with a ``trip_id`` kwarg (Pitfall 8 — the CONTEXT nested URL shape with no new
    dependency). TWO independent membership layers guard it (WR-01):

      * ``IsTripMember.has_permission`` resolves the ``trip_id`` kwarg and asserts membership
        BEFORE ``get()`` runs — a REAL enforcement layer (this ``APIView`` never calls
        ``check_object_permissions``, so the object-perm hook alone would be a no-op here);
      * ``get()`` ALSO resolves the trip membership-scoped
        (``Trip.objects.filter(memberships__user=request.user)``), so a non-member 404s.

    The two agree (a non-member is rejected either way) and neither is load-bearing alone — a
    refactor dropping one is still caught by the other (T-03-17).

    ``compute_trip_balances`` recomputes from the ACTIVE ledger (no stored/mutable balance column
    — CC-67/CC-25), feeding each expense's FROZEN ``overlay_snapshot`` into the engine and folding
    ACTIVE settlements in post-engine (the A2 sign). Money is returned as decimal strings (CC-38).
    """

    permission_classes = [IsAuthenticated, IsTripMember]

    # The response is a recomputed money DOCUMENT, not a model — it has no serializer and never
    # will (see the docstring). Naming it as a free-form object is the honest schema: it stops the
    # generator "ignoring the view for now", which is how this endpoint came to be documented with
    # no response body at all, and it does not pretend to a shape the client could validate.
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request, trip_id):
        trip = get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )
        return Response(compute_trip_balances(trip))


class RemindersView(APIView):
    """``GET /api/trips/{trip_id}/reminders/`` — what the balances screen must say besides balances.

    Ф6 (Э3 / Ж2). Two lists, both recomputed on read like everything else in this API: bookings
    still waiting for their remainder, and pinned messages whose day has come.

    A SEPARATE endpoint rather than two more keys on ``/balances/`` — deliberately. That payload is
    embedded verbatim in EVERY create/edit/settle response (``serialize_expense_result``), so a
    reminders list bolted onto it would be recomputed and shipped on every single write, and a
    banner that is stale for one render costs nothing while a heavier write path costs every user
    every time. It is also the honest separation: balances are the ledger's answer, reminders are
    the app nudging you, and the balances screen degrades correctly when only the nudge fails.

    The membership spine is copied VERBATIM from ``BalancesView``: ``IsTripMember.has_permission``
    resolves the ``trip_id`` kwarg before ``get()`` runs, AND ``get()`` re-resolves the trip through
    the caller's memberships — two independent layers, neither load-bearing alone (T-03-17).
    """

    permission_classes = [IsAuthenticated, IsTripMember]

    # A recomputed DOCUMENT with no serializer behind it — named as a free-form object so the
    # generator documents the route instead of ignoring the view (see BalancesView).
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request, trip_id):
        trip = get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )
        return Response(compute_trip_reminders(trip))


class ReportsView(APIView):
    """``GET /api/trips/{trip_id}/reports/`` — spend-by-category + spend-by-payer (RPT-01/02).

    Mirrors ``BalancesView`` (WR-01): TWO real membership layers — ``IsTripMember.has_permission``
    resolves the ``trip_id`` kwarg and asserts membership before ``get()`` runs, AND ``get()``
    resolves the trip membership-scoped so a non-member 404s (T-03-17). Neither is a no-op; the
    two agree. ``compute_trip_reports`` aggregates from the ACTIVE ledger (a soft-deleted expense
    is excluded from both aggregations); money is returned as decimal strings (CC-38).
    """

    permission_classes = [IsAuthenticated, IsTripMember]

    # The response is a recomputed money DOCUMENT, not a model — it has no serializer and never
    # will (see the docstring). Naming it as a free-form object is the honest schema: it stops the
    # generator "ignoring the view for now", which is how this endpoint came to be documented with
    # no response body at all, and it does not pretend to a shape the client could validate.
    @extend_schema(responses=OpenApiTypes.OBJECT)
    def get(self, request, trip_id):
        trip = get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )
        return Response(compute_trip_reports(trip))


class TripSetupView(APIView):
    """``POST /api/trips/setup/`` — the guided trip-setup endpoint (TRIP-02; the
    managed-participant clause of MEMBER-02 — inviting a REGISTERED user is a separate
    consented invite/link-token endpoint, deferred per CR-03).

    Unlike the other Plan-04 views this is a CREATE that builds a BRAND-NEW trip owned by the
    requester, so ``permission_classes = [IsAuthenticated]`` ONLY (there is no pre-existing trip
    to be a member of — ``IsTripMember`` would be nonsensical here; the new trip's owner Membership
    is created by ``create_trip`` inside ``setup_trip``).

    ``setup_trip`` configures the trip + participants + payer overlay + currency + the three
    default categories atomically; a chain/cross-trip overlay raises ``OVERLAY_INVALID`` ->
    400 via the Plan-01 global handler, rolling the whole setup back (nothing persisted).
    """

    permission_classes = [IsAuthenticated]

    @extend_schema(request=TripSetupSerializer, responses=OpenApiTypes.OBJECT)
    def post(self, request):
        s = TripSetupSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        result = setup_trip(actor=request.user, **s.validated_data)
        return Response(result, status=http_status.HTTP_201_CREATED)


# =========================================================================== #
# Categories (EXP-01 / EXP-03, then UX-10). The SPA fetches a trip's REAL category
# ids + names — the hardcoded SEEDED_CATEGORY_IDS={food:1,store:2,exc:3} guess it used
# to make is gone from the client entirely — and since UX-10 this is a full write
# surface, not the read-only list Phase 6 shipped.
# =========================================================================== #
class CategoryViewSet(
    SoftDeleteDestroyMixin, TripScopedQuerysetMixin, viewsets.ModelViewSet
):
    """``/api/categories/`` — a trip's OWN expense vocabulary (UX-10). Full CRUD, soft-delete only.

    v1 seeded three fixed categories per trip and exposed no mutation surface, so lodging, ferry
    tickets and taxis all landed in «Магазин» and the reports screen answered "where did the money
    go?" with one meaningless bucket. This is now a ``ModelViewSet``: create, rename, flip the
    alcohol gate, and remove (the audited soft-delete, never a row deletion — ``Expense.category``
    is ``on_delete=PROTECT``, so a hard delete is impossible by construction anyway).

    The IDOR spine is copied VERBATIM from ``PersonViewSet``: the membership-scoped queryset is the
    LIST guard (DRF object perms do not cover lists — Pitfall 10), ``_scoped_trip()`` resolves the
    create-target trip through the caller's memberships so a foreign/missing ``trip`` 404s BEFORE
    any insert, and ``trip`` is absent from the serializer so it can never be mass-assigned.

    THE LIST RETURNS TOMBSTONED CATEGORIES TOO (and carries ``status``). An expense filed last week
    under a category the user has since removed still has to render its NAME in history, on the
    detail card and in reports; an active-only list would degrade all three to «#id». The SPA
    filters ``status === "active"`` for the picker. Detail actions stay ACTIVE-only, so editing or
    re-removing a tombstone is a clean 404.

    No ``pagination_class`` on purpose: the client contract is a PLAIN array
    (``CategoryList = z.array(Category)`` in dto.ts), and a copy-pasted paginator would silently
    wrap it in an envelope that fails the zod parse at the boundary.

    This viewset touches ONLY ``trips.Category`` (no engine import) — the ``single-engine-importer``
    import-linter contract stays KEPT.
    """

    # ``all_objects`` so the LIST can carry tombstones (see the class docstring); the membership
    # filter is layered by TripScopedQuerysetMixin and the per-action narrowing by get_queryset.
    queryset = Category.all_objects.all()
    serializer_class = CategorySerializer
    permission_classes = [IsAuthenticated, IsTripMember]

    def get_queryset(self):
        """Membership scope (always) + ``?trip=`` narrowing on LIST + active-only on detail actions.

        ``super().get_queryset()`` is ``TripScopedQuerysetMixin``, which applies
        ``trip__memberships__user`` — the real list-IDOR guard — to EVERY branch. On top of that:

        * LIST: a missing/empty ``?trip=`` returns ``[]`` rather than every trip's categories (the
          SPA always names the trip whose categories it wants); a non-integer ``?trip=`` is a clean
          400 from ``parse_optional_trip_filter``, never a 500 from ``filter(trip_id="abc")``. ALL
          statuses are returned so historical expenses keep resolving their category NAME.
        * detail (retrieve/update/destroy): ACTIVE only, so touching a tombstone 404s.
        """
        qs = super().get_queryset()
        if getattr(self, "action", None) == "list":
            trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
            if trip_id is None:
                return qs.none()
            return qs.filter(trip_id=trip_id)
        return qs.filter(status=Category.Status.ACTIVE)

    def _scoped_trip(self):
        """Resolve the create-target trip from the payload, membership-checked (cached).

        Verbatim the ``PersonViewSet`` pattern: the client names ``trip`` in the body, we look it up
        through the trips the caller is a member of, so a foreign/unknown/missing/malformed ``trip``
        404s before any insert (never a cross-trip create, never a NOT-NULL 500).
        """
        if not hasattr(self, "_scoped_trip_cache"):
            trip_id = coerce_trip_pk_or_404(self.request.data.get("trip"))
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(),
                pk=trip_id,
            )
        return self._scoped_trip_cache

    def perform_create(self, serializer):
        """Delegate to the audited ``create_category`` service and bind the real row for the 201.

        A duplicate name raises ``CATEGORY_NAME_TAKEN`` -> 400 via the global handler, so the user
        gets a stable code instead of the IntegrityError the partial-unique constraint would raise.
        """
        serializer.instance = create_category(
            trip=self._scoped_trip(),
            actor=self.request.user,
            name=serializer.validated_data["name"],
            supports_alcohol=serializer.validated_data.get("supports_alcohol", False),
            kind=serializer.validated_data.get("kind", Category.KIND_PLAIN),
        )

    def perform_update(self, serializer):
        """Rename / flip the alcohol gate via the audited ``update_category`` service.

        THE ONE GUARD THAT MATTERS: turning ``supports_alcohol`` OFF once expenses are filed under
        the category is refused (``CATEGORY_ALCOHOL_LOCKED`` -> 400). The flag is not snapshotted
        per expense the way the payer overlay is — the engine re-reads it on every balance
        recompute — so the flip would silently re-split closed bills, and a drank-only participant
        would make the whole balances endpoint raise ``FOOD_REQUIRES_EATER``. Turning it ON is
        always safe (an expense with no alcohol lines resolves a 0 alcohol component either way).

        THE SECOND GUARD (Ф6): demoting ``kind`` out of booking/stay once bookings exist is refused
        (``CATEGORY_KIND_LOCKED`` -> 400). Nothing stored changes, but the fields those bookings are
        made of stop being offered by the form and drawn by the card. Promoting is always safe.
        """
        category = serializer.instance
        data = serializer.validated_data
        supports_alcohol = data.get("supports_alcohol")
        if supports_alcohol is False and category.supports_alcohol:
            assert_alcohol_flag_removable(category)
        # Ф6's sibling guard: demoting a booking/stay category once bookings are filed under it
        # would hide their price, dates and deposit behind a form that no longer offers the fields.
        kind = data.get("kind")
        if kind is not None:
            assert_category_kind_demotable(category, kind)
        update_category(
            category=category,
            actor=self.request.user,
            name=data.get("name"),
            supports_alcohol=supports_alcohol,
            kind=kind,
        )
        category.refresh_from_db()
        serializer.instance = category

    def perform_destroy(self, instance):
        """Refuse to remove a trip's LAST active category, then delegate to the audited soft-delete.

        Without the guard the add-expense form has no valid choice left, so the trip can no longer
        record a single expense — a dead end reachable with one tap and not undoable from the same
        screen. Mirrors ``PersonViewSet``'s dependents guard and the SPA's own "never exclude the
        last participant" invariant. Removing a category that still HAS expenses is deliberately
        allowed: those expenses keep pointing at the tombstone, whose name the list still returns.
        """
        assert_not_last_active_category(instance)
        super().perform_destroy(instance)


# =========================================================================== #
# Phase 4 — receipt photos (RCPT-01 attach / RCPT-02 serve + detach). THIN views
# over the 04-02 service: the upload view parses the multipart file + resolves the
# membership-scoped expense (404 not 403) then calls ``attach_receipt``; the detail
# view streams via ``FileResponse`` on GET and detaches (soft-delete) on DELETE. ALL
# image validation / persist / audit lives in ``services.py`` — the views never import
# the engine (single-engine-importer KEPT) and never reimplement the security gate.
# =========================================================================== #
class ReceiptUploadThrottle(UserRateThrottle):
    """Per-user rate limit on receipt uploads — the most expensive authenticated request there is.

    WHY THIS PATH AND NOT ONLY THE AVATAR. A receipt is allowed 10 MB and 40 megapixels against
    the avatar's 5 MB and 24, and — unlike the avatar, which is downscaled to 512×512 BEFORE it is
    re-encoded — ``sanitize_image`` re-encodes a receipt at FULL resolution in its ORIGINAL format.
    Measured at each endpoint's own limits, one receipt upload costs 1.3× an avatar for a flat
    6300×6300 PNG and 6.7× for the same image as WebP: 5.46 s of CPU and roughly 710 MB of peak
    RSS for a 69 KB request. The target box is 2 vCPU / 4 GB running three gunicorn workers next
    to Postgres, so three concurrent uploads of a tiny file are an OOM. The project's stated
    principle ("no global UserRateThrottle — but throttle the expensive authenticated path")
    therefore applies here at least as strongly as to the avatar.

    ``settings/base.py`` now says the same thing next to the two rates, with the same numbers —
    keep the two in step. (It used to say the avatar was the heavyweight; this docstring was
    written to argue with that sentence and outlived it.)

    The rate is read from ``DEFAULT_THROTTLE_RATES["receipt"]`` when the deployment defines one and
    otherwise falls back to the avatar's order of magnitude. The fallback is deliberate rather than
    an ``ImproperlyConfigured``: a missing key must not be able to turn the limit OFF silently,
    which is exactly the failure mode this class exists to end.
    """

    scope = "receipt"

    #: Twelve a minute — the same order as the avatar scope. Nobody attaches a dozen photos a
    #: minute to one bill; an attacker needs far more than that for the load to matter.
    FALLBACK_RATE = "12/min"

    def get_rate(self):
        return api_settings.DEFAULT_THROTTLE_RATES.get(self.scope) or self.FALLBACK_RATE


class ReceiptUploadView(APIView):
    """``POST /api/expenses/{expense_id}/receipts/`` — attach a receipt (multipart, RCPT-01).

    THIN view (CLAUDE.md "thin views -> fat services"): it parses the multipart ``file``, resolves
    the target expense MEMBERSHIP-SCOPED so a foreign/unknown ``expense_id`` is ``404`` BEFORE any
    byte is read (T-04-12 / Pitfall 6 — existence never leaked, nothing persisted), then hands the
    file to ``attach_receipt``. The authoritative image gate (size/verify/sniff/bomb/EXIF) lives in
    the service; a ``RECEIPT_*`` ``DomainValidationError`` surfaces as a uniform ``400 {code, detail}``
    via the Plan-01 global handler — so there is NO ``try/except`` here (mirrors the no-arithmetic-
    try/except rule of ``ExpenseViewSet``). ``uploaded_by``/``status`` are server-set by the service,
    so a forged form field is ignored (T-04-15).

    ``permission_classes = [IsAuthenticated]`` ONLY: there is no ``trip_id`` kwarg for
    ``IsTripMember`` to resolve, so the membership-scoped expense lookup IS the real IDOR guard
    (a non-member 404s, not 403).

    ``throttle_classes`` REPLACES the global pair for this view (see ``ReceiptUploadThrottle`` for
    why this path needs one at all). Nothing is lost by dropping ``AnonRateThrottle`` here:
    permissions run before throttles, so an unauthenticated caller is already a 401, and
    ``ScopedRateThrottle`` was a no-op on a view that declared no scope — which was the bug.
    """

    parser_classes = [MultiPartParser]
    permission_classes = [IsAuthenticated]
    throttle_classes = [ReceiptUploadThrottle]

    @extend_schema(
        request={"multipart/form-data": ReceiptUploadSerializer},
        responses=ReceiptReadSerializer,
    )
    def post(self, request, expense_id):
        """Resolve the scoped expense (404 if foreign) -> validate the file field -> attach.

        The expense is resolved through the requesting user's memberships so a foreign/unknown
        ``expense_id`` is ``404`` before the file is touched (nothing processed/persisted —
        T-04-12). ``ReceiptUploadSerializer`` only proves a ``file`` field is present (a missing
        file -> ``400`` from ``is_valid``); the AUTHORITATIVE validation is inside ``attach_receipt``.
        The ``201`` body carries ``ReceiptReadSerializer`` data so the auth-gated ``url`` is returned.
        """
        expense = get_object_or_404(
            Expense.objects.filter(trip__memberships__user=request.user).distinct(),
            pk=expense_id,
        )
        s = ReceiptUploadSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        receipt = attach_receipt(
            expense=expense,
            actor=request.user,
            uploaded_file=s.validated_data["file"],
        )
        return Response(
            ReceiptReadSerializer(receipt).data, status=http_status.HTTP_201_CREATED
        )


class ReceiptDetailView(APIView):
    """``GET/DELETE /api/receipts/{pk}/`` — serve (RCPT-02) or detach (soft-delete) a receipt.

    The ONLY read path for a receipt (there is NO public ``MEDIA_URL`` route — 04-01); ``GET``
    streams the stored bytes via ``FileResponse`` and ``DELETE`` soft-deletes via ``detach_receipt``.
    Each method resolves the receipt MEMBERSHIP-SCOPED (``expense__trip__memberships__user``) so a
    non-member / unknown id is ``404`` (existence never leaked — T-04-11 / Pitfall 5, never 403/200);
    an unauthenticated request is ``401`` before any resolution.

    ``GET`` uses ``ReceiptPhoto.objects`` (ACTIVE only) so a detached receipt 404s on read; ``DELETE``
    uses ``ReceiptPhoto.all_objects`` so a RE-detach of an already-disabled receipt RESOLVES the row
    and returns the CC-71 ``409`` (a ``404`` would wrongly hide an existing-but-disabled receipt from
    its own member) — mirrors ``ExpenseViewSet._ALL_OBJECTS_ACTIONS``. Membership scoping is applied
    in BOTH branches, so IDOR holds regardless of manager.

    ``permission_classes = [IsAuthenticated]`` ONLY: there is no ``trip_id`` kwarg for
    ``IsTripMember``; the membership-scoped queryset is the real guard (404 not 403).
    """

    permission_classes = [IsAuthenticated]
    #: The DELETE here is the audited soft-delete like every other, so it too must be able to
    #: document the ``{reason}`` it requires (see ``AuditedDeleteAutoSchema``).
    schema = AuditedDeleteAutoSchema()

    #: Map the SERVER-generated stored extension (set by ``attach_receipt`` from the SNIFFED
    #: ``Image.format`` — never the client filename) to the served ``Content-Type`` (WR-02). We do
    #: NOT use ``mimetypes.guess_type`` here: it returns ``(None, None)`` for ``.webp`` on this
    #: platform, so a WEBP receipt would be served with no/incorrect type. Deriving the type from the
    #: known allowlisted format keeps JPEG/PNG/WEBP all correct and self-consistent with the sniff.
    _CONTENT_TYPE_BY_EXT = {
        "jpeg": "image/jpeg",
        "jpg": "image/jpeg",
        "png": "image/png",
        "webp": "image/webp",
    }

    @extend_schema(responses={200: OpenApiTypes.BINARY})
    def get(self, request, pk):
        """Stream the receipt bytes (RCPT-02). Non-member/unknown id -> 404 (existence never leaked)."""
        receipt = get_object_or_404(
            ReceiptPhoto.objects.filter(
                expense__trip__memberships__user=request.user
            ).distinct(),
            pk=pk,
        )
        # Derive the Content-Type from the SERVER-set stored extension (WR-02) — the file name was
        # generated by attach_receipt from the sniffed format (receipt.jpeg/png/webp), so the
        # extension is trustworthy here. Fall back to a generic octet-stream for any unexpected
        # extension rather than mis-typing it.
        name = receipt.file.name or ""
        ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
        content_type = self._CONTENT_TYPE_BY_EXT.get(ext, "application/octet-stream")

        # v1: stream the bytes from the FileSystemStorage seam. The S3 future branch — return a
        # signed URL — is RESERVED, not implemented in v1 (storage backend is a settings-only swap).
        resp = FileResponse(receipt.file.open("rb"), content_type=content_type)
        # Defense-in-depth for inline user content (WR-03): an explicit Content-Disposition with a
        # SERVER-generated filename (never the client's), and X-Content-Type-Options: nosniff so a
        # content-sniffing browser cannot reinterpret an attacker-influenced image as another type
        # when served same-origin to an authenticated session. (The bytes are already Pillow-re-
        # encoded, neutralizing polyglots; this is the belt-and-braces layer. The project also sets
        # SECURE_CONTENT_TYPE_NOSNIFF=True globally — base.py.)
        resp["Content-Disposition"] = f'inline; filename="receipt-{receipt.id}.{ext or "bin"}"'
        resp["X-Content-Type-Options"] = "nosniff"
        return resp

    # ``request=None`` was a positive claim that this DELETE takes no body — and it takes a
    # REQUIRED one, the same ``{reason}`` every audited delete takes (finding 13).
    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def delete(self, request, pk):
        """Soft-delete via ``detach_receipt`` (reason + actor, append-only disable audit) -> 204.

        Resolves through ``all_objects`` (membership-scoped) so a re-detach of an already-disabled
        receipt 409s rather than 404s. ``detach_receipt`` raises ``ALREADY_DISABLED`` on a re-detach
        (-> 409 via ``_conflict_or_reraise``) and ``REASON_REQUIRED`` on a blank reason (re-raised ->
        400 via the global handler) — the exact ``SettlementViewSet.destroy`` shape.
        """
        receipt = get_object_or_404(
            ReceiptPhoto.all_objects.filter(
                expense__trip__memberships__user=request.user
            ).distinct(),
            pk=pk,
        )
        reason = request.data.get("reason", "")
        try:
            detach_receipt(receipt=receipt, actor=request.user, reason=reason)
        except DomainValidationError as exc:
            return _conflict_or_reraise(exc)
        return Response(status=http_status.HTTP_204_NO_CONTENT)
