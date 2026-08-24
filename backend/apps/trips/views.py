"""Trip-scoped DRF viewsets — the access-control spine (AUTH-04, TRIP-04).

Every viewset here mixes in :class:`apps.common.mixins.TripScopedQuerysetMixin` (scopes
``get_queryset()`` by trip membership — the IDOR fix that covers LIST endpoints, which DRF
object permissions do NOT — RESEARCH Pattern 3 / Pitfall 10) and sets
``permission_classes = [IsAuthenticated, IsTripMember]`` (the default
``IsAuthenticated`` from 02-01 makes unauthenticated requests 401; ``IsTripMember`` covers
detail/write object access).

``get_object`` is deliberately NOT overridden: the scoped queryset already 404s non-members
on detail/write, and overriding ``get_object`` without calling
``self.check_object_permissions`` would skip the object permission (DRF #5232). If a future
override is ever added, it MUST call ``self.check_object_permissions(request, obj)``.
"""

from django.db import transaction
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework import status as http_status
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.services import disable
from apps.common.mixins import (
    AuditedDeleteAutoSchema,
    AuditReasonSerializer,
    SoftDeleteDestroyMixin,
    TripScopedQuerysetMixin,
)
from apps.common.permissions import IsTripMember, assert_trip_owner, is_trip_owner
from apps.common.queryparams import coerce_trip_pk_or_404, parse_optional_trip_filter
from domain.errors import DomainValidationError

from .models import Invitation, Person, Trip
from .pagination import TripListPagination
from .serializers import (
    InvitationCreateSerializer,
    InvitationPreviewSerializer,
    InvitationSerializer,
    InvitationTokenSerializer,
    PersonSerializer,
    TripSerializer,
)
from .services import _UNSET as _UNSET_SETTLED_BY
from .services import (
    NOT_DISABLED,
    PAYER_HAS_DEPENDENTS,
    accept_invitation,
    claim_person,
    create_invitation,
    create_person,
    create_trip,
    rename_trip,
    resolve_invitation,
    restore_trip,
    unclaim_person,
    update_person,
)


def _not_disabled_is_a_409(exc):
    """Map ``NOT_DISABLED`` to a 409 ``{code, detail}``; re-raise anything else.

    The local twin of ``apps.expenses.views._conflict_or_reraise`` — same body shape, same status,
    same rule that a NON-conflict ``DomainValidationError`` (a blank reason, say) is re-raised so
    the global handler still turns it into its 400. It is duplicated rather than imported because
    ``apps.trips`` must not depend on ``apps.expenses`` (the dependency runs the other way), and
    eleven lines of view glue is a cheaper price than that edge.
    """
    if exc.code == NOT_DISABLED:
        return Response(
            {"code": exc.code, "detail": str(exc)},
            status=http_status.HTTP_409_CONFLICT,
        )
    raise exc


class TripViewSet(SoftDeleteDestroyMixin, TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over the requesting user's trips only — plus the owner-gated remove/restore pair.

    ``perform_create`` delegates to the ``create_trip`` service so a new trip and its OWNER
    Membership are created atomically (TRIP-01/TRIP-04) — the creator is never left without
    membership of their own trip, and that Membership is what ``perform_destroy`` and ``restore``
    below now read.

    ``get_queryset`` is overridden rather than inherited from ``TripScopedQuerysetMixin`` (see it
    for why); the mixin stays in the bases because it is this project's stated pairing with
    ``IsTripMember`` and because ``trip_lookup`` documents the scope path in one place. The
    membership filter it stands for is applied in every branch of the override.
    """

    # ``queryset``/``trip_lookup`` are kept as the declared contract (and are what a reader greps
    # for), but the live scoping is ``get_queryset`` below, which has to pick a manager per action.
    queryset = Trip.objects.all().order_by("id")
    serializer_class = TripSerializer
    trip_lookup = "memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = TripListPagination  # {next,previous,results} envelope (page_size 50)

    #: The ONE action that must resolve a DISABLED trip: ``restore`` operates on one by definition,
    #: so with the active-only manager ``get_object`` would 404 before ``restore_trip`` could run.
    #: Everything else — list, retrieve, update, destroy — stays on the active-only manager, so a
    #: disabled trip is still invisible and a re-DELETE still 404s. Mirrors
    #: ``ExpenseViewSet._ALL_OBJECTS_ACTIONS``, and like it the widening touches STATUS only: the
    #: membership filter is applied in the same expression, so a stranger still gets [] / 404.
    _ALL_OBJECTS_ACTIONS = frozenset({"restore"})

    def get_queryset(self):
        """Membership scope (the IDOR guard), with ``restore`` alone seeing disabled rows.

        This deliberately does not go through ``TripScopedQuerysetMixin``: the mixin filters
        ``self.queryset``, which is bound to ONE manager, and the restore action needs the other
        one. The membership filter is spelled out here so it is impossible to take the
        ``all_objects`` branch without it — the same shape ``ExpenseViewSet`` uses.
        """
        base = (
            Trip.all_objects
            if getattr(self, "action", None) in self._ALL_OBJECTS_ACTIONS
            else Trip.objects
        )
        return (
            base.filter(memberships__user=self.request.user).distinct().order_by("id")
        )

    def perform_destroy(self, instance):
        """Disabling a trip is the OWNER's call — the first line in this codebase to READ the role.

        ``Membership.role`` has carried "owner"/"member" since 02-03 and was never consulted, so
        one ``DELETE /api/trips/{id}/`` from ANY member returned 204 and took the trip away from
        everyone in it: their list empties, ``/balances/`` 404s, and no expense can be filed
        against it any more. Nothing was destroyed (the delete has always been the audited
        soft-delete), but nothing could be brought back either until ``restore`` below existed.

        A member gets 403, not 404: they have already passed the membership-scoped queryset, so
        the trip's existence is not a secret from them — see ``assert_trip_owner``. A non-member
        never reaches this line.
        """
        assert_trip_owner(self.request.user, instance)
        super().perform_destroy(instance)

    # ----------------------------------------------------------------------- #
    # Restore (POST /{id}/restore/) — the inverse of the DELETE above.
    # ----------------------------------------------------------------------- #
    # ``request=AuditReasonSerializer``: a restore takes ``{reason}`` and nothing else. Inheriting
    # the viewset's serializer would document the whole Trip row as the body and never mention the
    # one field that is actually required (the same fix ``ExpenseViewSet.restore`` carries).
    @extend_schema(request=AuditReasonSerializer, responses={200: TripSerializer})
    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        """Bring a disabled trip back, owner-only, audited ``enable``.

        Restoring a trip that is not disabled raises ``NOT_DISABLED`` -> 409 (guarded no-op,
        symmetric with the expense and settlement restores). A blank reason is a 400
        ``AUDIT_ACTOR_REASON_REQUIRED`` and the status flip rolls back with it — re-activating a
        trip is exactly as accountable as removing one.
        """
        trip = self.get_object()
        assert_trip_owner(request.user, trip)
        try:
            restore_trip(trip=trip, actor=request.user, reason=request.data.get("reason", ""))
        except DomainValidationError as exc:
            return _not_disabled_is_a_409(exc)
        trip.refresh_from_db()
        return Response(TripSerializer(trip).data, status=http_status.HTTP_200_OK)

    def perform_create(self, serializer):
        trip = create_trip(
            name=serializer.validated_data["name"],
            created_by=self.request.user,
            currency=serializer.validated_data.get("currency", "EUR"),
        )
        # Bind the created instance so DRF serializes the real row in the 201 response.
        serializer.instance = trip

    def perform_update(self, serializer):
        """Rename through the audited service instead of DRF's bare ``serializer.save()``.

        The trip name is what every screen, every invite preview and every shared link calls this
        ledger. A rename that leaves no trace is the one change nobody can later reconstruct — and
        this path had no caller at all until the trip-settings screen shipped.
        """
        trip = serializer.instance
        rename_trip(
            trip=trip,
            actor=self.request.user,
            name=serializer.validated_data.get("name", trip.name),
        )
        trip.refresh_from_db()
        serializer.instance = trip


class PersonViewSet(SoftDeleteDestroyMixin, TripScopedQuerysetMixin, viewsets.ModelViewSet):
    """CRUD over Persons belonging to the requesting user's trips only.

    ``trip_lookup = "trip__memberships__user"`` (the mixin default) scopes by the Person's
    trip membership. A non-member sees ``[]`` on the list and 404 on a detail of another
    trip's Person.

    CREATE (CR-02): ``trip`` is read-only in the serializer (a client must not mass-assign a
    Person into an arbitrary trip — RESEARCH Pattern 3 IDOR write hole). The target trip is
    taken from the request payload's ``trip`` but resolved through the membership-scoped
    queryset, so a non-member who names a foreign ``trip`` gets a 404 (never a successful
    cross-trip create, never the old NOT-NULL 500). ``perform_create`` then binds ``trip``
    server-side. The resolved trip is also handed to the serializer via ``get_serializer_context``
    so the overlay guard (CR-01) validates ``settled_by`` against the correct trip on create.
    """

    # Deterministic default ordering so page boundaries are stable; get_queryset() below layers the
    # membership scope + the additive ?trip= narrowing on top (order_by survives a later .filter()).
    # ``select_related("user")`` because ``PersonSerializer.photo_url`` reads ``person.user``
    # (Ф4): without it a six-participant roster fetch is seven queries, and it grows with the
    # trip. Deterministic default ordering so page boundaries are stable.
    queryset = Person.objects.select_related("user").order_by("id")
    serializer_class = PersonSerializer
    trip_lookup = "trip__memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]
    pagination_class = TripListPagination  # {next,previous,results} envelope (page_size 50)

    def get_queryset(self):
        """Membership scope (IDOR guard) + an ADDITIVE ``?trip=`` narrowing (mirrors CategoryViewSet).

        ``super().get_queryset()`` resolves to ``TripScopedQuerysetMixin`` (``SoftDeleteDestroyMixin``
        defines no ``get_queryset``), keeping the membership scope as the IDOR guard in EVERY branch.
        When the ``?trip=`` query param is present we narrow by ``trip_id`` so a user who belongs to
        ≥2 trips sees only the requested trip's Persons (the participant-leak fix); without it the
        scope is unchanged. The filter carries no ``?trip=`` on pk-based detail actions
        (retrieve/update/destroy/restore), so it is a no-op there.
        """
        qs = super().get_queryset()
        # A non-integer ?trip= is a clean 400 (parse_optional_trip_filter), never a 500 from
        # filter(trip_id="abc"); a missing/empty value leaves the membership scope unchanged (TRIPS-2).
        trip_id = parse_optional_trip_filter(self.request.query_params.get("trip"))
        if trip_id is not None:
            qs = qs.filter(trip_id=trip_id)
        return qs

    def _scoped_trip(self):
        """Resolve the create-target trip from the request, membership-checked (cached).

        The client specifies ``trip`` in the payload; we look it up through the trips the
        requesting user is a member of, so a foreign/unknown ``trip`` 404s before any insert.
        A missing ``trip`` also 404s (you must name the trip you are adding a Person to). The
        result is cached on the instance so the lookup runs once per request despite
        ``get_serializer_context`` and ``perform_create`` both needing it.
        """
        if not hasattr(self, "_scoped_trip_cache"):
            # Missing/malformed ``trip`` -> 404 (TRIPS-2): coerce_trip_pk_or_404 raises Http404 on
            # None/''/non-int, so a non-numeric ``trip`` no longer 500s in get_object_or_404(pk=...).
            trip_id = coerce_trip_pk_or_404(self.request.data.get("trip"))
            self._scoped_trip_cache = get_object_or_404(
                Trip.objects.filter(memberships__user=self.request.user).distinct(),
                pk=trip_id,
            )
        return self._scoped_trip_cache

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        # On create the serializer needs the resolved trip both to bind it and to validate
        # settled_by against the right trip (CR-01). On update, trip comes from the instance.
        # Guarded by getattr(request) so drf-spectacular schema generation (no request) is safe.
        if getattr(self, "action", None) == "create" and getattr(self, "request", None) is not None:
            ctx["trip"] = self._scoped_trip()
        return ctx

    def perform_create(self, serializer):
        # ``trip`` is read-only in the serializer; the membership-checked trip is bound server-side
        # by the service, which also writes the ``create`` audit row (DRF's bare ``serializer.save``
        # left none — see the note above ``create_person``).
        serializer.instance = create_person(
            trip=self._scoped_trip(),
            actor=self.request.user,
            display_name=serializer.validated_data["display_name"],
            settled_by=serializer.validated_data.get("settled_by"),
        )

    def perform_update(self, serializer):
        """Rename / re-point the payer overlay through the audited service.

        Both changes are exactly what a group argues about after the fact — a rename changes whose
        name is on every past expense, and ``settled_by`` decides who future bills roll up onto —
        so both need to be answerable from the audit log. The serializer has already re-run
        ``validate_overlay``, so this only persists and records.
        """
        person = serializer.instance
        data = serializer.validated_data
        update_person(
            person=person,
            actor=self.request.user,
            display_name=data.get("display_name"),
            # Absent means "leave it alone"; present-and-null means "settles for themselves".
            settled_by=data["settled_by"] if "settled_by" in data else _UNSET_SETTLED_BY,
        )
        person.refresh_from_db()
        serializer.instance = person

    def perform_destroy(self, instance):
        """Refuse to disable a payer with ACTIVE dependents, or anyone still in the ACTIVE ledger.

        THE WHOLE THING IS ONE TRANSACTION, AND THE ROW IS LOCKED FIRST (review-3 finding 18).
        Both guards below are check-then-act: they ask "does the ledger name this person?", and the
        answer was read outside any transaction while ``disable()`` opened its own afterwards. Two
        requests arriving together — «записать счёт» naming Оля, and «убрать Олю» — could therefore
        both pass: the delete reads a ledger that does not mention her yet, the create writes a
        Participation charging her a share, and the trip is left with an ACTIVE expense whose share
        belongs to somebody the roster no longer has. That is exactly the state
        ``assert_person_not_in_ledger`` exists to make impossible, reached by timing rather than by
        logic. Re-reading the row ``select_for_update()`` inside one atomic block closes the window
        on the deploy target: an FK insert takes a KEY SHARE lock on the person row it references,
        which this FOR UPDATE conflicts with, so the two requests serialise instead of interleaving.
        On sqlite-fast the lock is a no-op — what is testable there is that the check and the flip
        now happen in ONE transaction, which is what the test next door pins.

        ``validate_overlay``/``Person.clean`` already block *demoting* a payer-with-dependents on
        the PATCH path; this is the symmetric DELETE guard. Disabling such a payer would leave its
        active dependents pointing at a now-disabled, roster-invisible payer node that the ledger
        still rolls charges onto — money attributed to a person the UI/balances/reports can no
        longer name, breaking the core "who owes whom" guarantee. Re-home or self-settle each
        dependent first. ``dependents`` is the ACTIVE-only reverse manager (tombstones excluded).
        The ``DomainValidationError`` maps to a clean 400 via the global handler (same contract as
        ``OVERLAY_INVALID``); only then do we delegate to the audited soft-delete.
        """
        # UX-05 made this one tap away on the settings screen, which turned a latent hole into a
        # reachable one: the roster is active-only but the LEDGER is not, so a removed participant
        # keeps appearing in the balances as a bare id, and the edit screen — which rebuilds
        # participation from the active roster — would silently drop their share from any bill
        # edited afterwards and re-split it over whoever remains. Imported locally because
        # apps.trips must not import apps.expenses at module scope.
        from apps.expenses.services import assert_person_not_in_ledger

        with transaction.atomic():
            # ``all_objects``: the row is active by construction (the scoped queryset found it),
            # but a guard must not depend on the manager that fetched its argument.
            locked = Person.all_objects.select_for_update().get(pk=instance.pk)
            if locked.dependents.exists():
                raise DomainValidationError(
                    PAYER_HAS_DEPENDENTS,
                    "Cannot disable a payer that still has dependents; "
                    "re-home or self-settle each dependent first.",
                )
            assert_person_not_in_ledger(locked)
            super().perform_destroy(locked)

    @action(detail=True, methods=["post"])
    def claim(self, request, pk=None):
        """``POST /api/persons/{id}/claim/`` — "this participant is me" (MEMBER-02).

        The ONLY route that SETS ``Person.user`` (``unclaim`` below is the only one that clears
        it), and it can only ever attach the CALLING account: consent is structural, not
        checked. This replaces the old writable ``user`` serializer field, which let any member
        attach a stranger's account to their roster.

        Membership is enforced by the scoped queryset behind ``get_object`` (a non-member 404s
        before this body runs). ``claim_person`` refuses a participant someone else already
        occupies, and refuses a caller who already occupies a different participant in the same
        trip — both as 400s carrying a stable code, via the global handler.

        Beyond bookkeeping this is what makes the personal balance render at all: the SPA
        resolves "you" as ``persons.find(p => p.user === userId)``, and guided setup creates
        every Person unlinked, so before this endpoint existed that lookup could never match.
        """
        person = self.get_object()
        claim_person(person=person, user=request.user)
        person.refresh_from_db()
        return Response(PersonSerializer(person).data, status=http_status.HTTP_200_OK)

    @extend_schema(request=None, responses={200: PersonSerializer})
    @action(detail=True, methods=["post"])
    def unclaim(self, request, pk=None):
        """``POST /api/persons/{id}/unclaim/`` — «это всё-таки не я» (review-3 finding 15).

        The undo ``claim`` shipped without. ``Person.user`` was set by ``claim_person`` or by
        accepting an invite and cleared by NOTHING, so tapping the wrong face on the roster bound
        that participant to your account for the rest of the trip — and a claimed participant that
        the ledger already names cannot be removed either, so the mistake had no exit at all.

        WHO MAY: the account currently holding the claim (undo your own mis-tap), or the trip
        OWNER (the escape hatch for when the holder cannot or will not undo it — the first role
        check on the person surface, and the reason the role exists). Any other member gets 403;
        a non-member 404s on the scoped queryset before this body runs, as everywhere else. It
        takes no body: the audit reason is supplied by the service, exactly as the claim's is.

        Idempotent on an already-free participant (200, nothing written), mirroring
        ``claim_person``'s no-op when you claim what you already hold.

        It does NOT touch Membership: releasing the participant slot says who is who on the
        roster, not who may see the trip. Removing a member is a different operation, and one this
        API still does not have.
        """
        person = self.get_object()
        if (
            person.user_id is not None
            and person.user_id != request.user.pk
            and not is_trip_owner(request.user, person.trip)
        ):
            raise PermissionDenied(
                "Only the person holding this participant, or the trip owner, can release it."
            )
        unclaim_person(person=person, actor=request.user)
        person.refresh_from_db()
        return Response(PersonSerializer(person).data, status=http_status.HTTP_200_OK)


# =========================================================================== #
# INVITATION SCHEMA SHAPES (finding 2).
# =========================================================================== #
# The four invitation endpoints are plain ``APIView``s, so drf-spectacular cannot guess anything
# about them: each one was an "unable to guess serializer ... Ignoring view for now" error, which
# means they were ABSENT from the generated document — and MEMBER-02 is exactly the flow a
# telegram-bot or iOS client built from that document has to implement. The declarations below say
# what the handlers actually answer with. They live here rather than in serializers.py because
# they exist only for the schema; nothing instantiates them to serialize a response.


class InvitationReadSerializer(InvitationSerializer):
    """The pending-invite row as the GET returns it.

    It exists ONLY to carry a return annotation on ``person_display_name``. The field is a
    ``SerializerMethodField`` on the parent, and an unannotated one is typed ``string`` in the
    document with a generation warning — which would say "always a name" about a field that is
    ``null`` for every invite minted without a participant attached. Annotating the parent method
    is the better fix and belongs to whoever next edits ``trips/serializers.py``; until then this
    keeps the lie out of the contract without reaching into another module.
    """

    def get_person_display_name(self, obj) -> str | None:
        return super().get_person_display_name(obj)


class InvitationCreatedSerializer(InvitationReadSerializer):
    """The POST response: the pending-invite row PLUS the two fields that exist only in it.

    The raw token is returned exactly once, in this body, and is never stored or accepted in a
    URL — so it is here and in no other shape on the surface.
    """

    token = serializers.CharField(
        read_only=True, help_text="The raw single-use token. Returned once, here, and never again."
    )
    invite_path = serializers.CharField(
        read_only=True, help_text="The FRONTEND route to share, i.e. /invite/{token}."
    )

    class Meta(InvitationReadSerializer.Meta):
        fields = InvitationReadSerializer.Meta.fields + ["token", "invite_path"]
        read_only_fields = fields


class TripInvitationsView(APIView):
    """``/api/trips/{trip_id}/invitations/`` — list pending invites (GET) or mint one (POST).

    Membership is enforced twice, deliberately, exactly as ``BalancesView`` does it (WR-01):
    ``IsTripMember.has_permission`` resolves the ``trip_id`` kwarg and 404s a non-member before
    the handler runs, AND the handler re-resolves the trip through the membership-scoped
    queryset. Neither is load-bearing alone; a refactor dropping one is still caught by the
    other, and both agree on 404 so a stranger never learns the trip exists.
    """

    permission_classes = [IsAuthenticated, IsTripMember]

    def _scoped_trip(self, request, trip_id):
        return get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )

    @extend_schema(responses={200: InvitationReadSerializer(many=True)})
    def get(self, request, trip_id):
        """Pending invites only.

        Revoked ones are excluded by the ACTIVE-only default manager (revocation is the audited
        soft-delete); accepted ones are excluded here, because a consumed single-use link is
        history rather than something the inviter can act on.
        """
        trip = self._scoped_trip(request, trip_id)
        pending = (
            Invitation.objects.filter(trip=trip, accepted_at__isnull=True)
            .select_related("person")
            .order_by("-created_at", "-id")
        )
        # The READ subclass, so the class that runs is the class the schema documents.
        return Response(InvitationReadSerializer(pending, many=True).data)

    @extend_schema(
        request=InvitationCreateSerializer,
        responses={201: InvitationCreatedSerializer},
    )
    def post(self, request, trip_id):
        """Mint a single-use invite. The raw token is in THIS response and nowhere else, ever.

        ``invite_path`` is the SPA route the inviter shares; the token is a path segment of the
        FRONTEND url only — the API itself never accepts it in a url, so it never reaches an
        access log (see ``InvitationTokenSerializer``).
        """
        trip = self._scoped_trip(request, trip_id)
        body = InvitationCreateSerializer(data=request.data)
        body.is_valid(raise_exception=True)

        person = None
        person_id = body.validated_data.get("person")
        if person_id is not None:
            # Scoped to THIS trip: naming another trip's person 404s rather than leaking that it
            # exists (create_invitation re-checks the same invariant as a service-tier guard).
            person = get_object_or_404(Person.objects.filter(trip=trip), pk=person_id)

        invitation, raw_token = create_invitation(
            trip=trip, created_by=request.user, person=person
        )
        data = InvitationReadSerializer(invitation).data
        data["token"] = raw_token
        data["invite_path"] = f"/invite/{raw_token}"
        return Response(data, status=http_status.HTTP_201_CREATED)


class TripInvitationDetailView(APIView):
    """``DELETE /api/trips/{trip_id}/invitations/{pk}/`` — revoke a pending invite.

    Revocation is the project's audited soft-delete, not a row removal: the invite flips to
    disabled with an actor and a required reason, and the ACTIVE-only manager then makes the
    token indistinguishable from one that never existed. A blank reason is a 400
    (``REASON_REQUIRED``), symmetric with every other DELETE in this codebase.
    """

    permission_classes = [IsAuthenticated, IsTripMember]
    #: So the DELETE below can document the ``{reason}`` it REQUIRES. drf-spectacular drops a
    #: request body on any method outside PUT/PATCH/POST — silently, without a warning the schema
    #: gate could catch — and :class:`AuditedDeleteAutoSchema` lifts that for an audit-reason body
    #: only. An ``APIView`` takes the attribute exactly as the three soft-delete viewsets do.
    schema = AuditedDeleteAutoSchema()

    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def delete(self, request, trip_id, pk):
        """Revoke a pending invite. Send ``{"reason": "..."}``; a blank reason is a 400
        (``REASON_REQUIRED``).

        The comment this replaces called ``request=None`` "the honest declaration" because OpenAPI
        supposedly has no slot for a DELETE body. It has one, and 3.0 consumers were the only
        caveat; what dropped the body was the generator, not the spec. So the reason a revoke
        cannot omit is now IN the contract the bot and the iOS client are built from."""
        trip = get_object_or_404(
            Trip.objects.filter(memberships__user=request.user).distinct(), pk=trip_id
        )
        invitation = get_object_or_404(Invitation.objects.filter(trip=trip), pk=pk)
        disable(invitation, actor=request.user, reason=request.data.get("reason", ""))
        return Response(status=http_status.HTTP_204_NO_CONTENT)


class InvitationPreviewView(APIView):
    """``POST /api/invitations/preview/`` — what a logged-out link-holder is shown.

    The one genuinely PUBLIC endpoint in the domain surface, so it is built defensively:

      * ``authentication_classes = []`` — no cookie is read, so no CSRF machinery applies and a
        stale/garbage auth cookie cannot turn a valid link into a 401;
      * ``AllowAny`` means DRF's permission check no longer short-circuits before throttling, so
        ``AnonRateThrottle`` genuinely binds here (it does not on the rest of the API, where
        ``IsAuthenticated`` 401s first) — plus the tighter ``invitation`` scope below;
      * the token arrives in the BODY, so it is never written to an access log;
      * every failure is the single ``INVITATION_INVALID`` code, so this cannot be used as an
        oracle to distinguish revoked from expired from never-existed.
    """

    authentication_classes: list = []
    permission_classes = [AllowAny]
    throttle_scope = "invitation"

    @extend_schema(
        request=InvitationTokenSerializer,
        responses={200: InvitationPreviewSerializer},
    )
    def post(self, request):
        """What the link shows a logged-out holder. Every failure is one 400 code."""
        body = InvitationTokenSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        invitation = resolve_invitation(body.validated_data["token"])
        return Response(
            InvitationPreviewSerializer(
                {
                    "trip_name": invitation.trip.name,
                    "currency": invitation.trip.currency,
                    "person_display_name": (
                        invitation.person.display_name if invitation.person_id else None
                    ),
                    "expires_at": invitation.expires_at,
                }
            ).data
        )


class InvitationAcceptView(APIView):
    """``POST /api/invitations/accept/`` — the consent boundary (MEMBER-02 / CR-03).

    Authenticated on purpose: the Membership is created by the INVITEE's own request, which is
    what makes this consented rather than the unsolicited account-linking CR-03 forbade. The
    SPA sends a logged-out visitor through registration first and returns them here.
    """

    permission_classes = [IsAuthenticated]
    throttle_scope = "invitation"

    @extend_schema(request=InvitationTokenSerializer, responses={200: TripSerializer})
    def post(self, request):
        """Consume the token and join the trip. Answers with the trip the caller just joined."""
        body = InvitationTokenSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        trip = accept_invitation(raw_token=body.validated_data["token"], user=request.user)
        return Response(TripSerializer(trip).data, status=http_status.HTTP_200_OK)
