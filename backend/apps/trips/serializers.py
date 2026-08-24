"""Trip-domain serializers — explicit fields only (mass-assignment guard).

Every serializer here declares an EXPLICIT ``fields`` list and NEVER ``fields = "__all__"``
(RESEARCH Security Domain V5 / threat T-02-19). Server-set fields (``created_by``,
``status``, and a Person's ``trip``) are read-only so a client cannot mass-assign them to
forge ownership, undelete a row, or move a Person into another trip.

Money/currency convention: amounts are serialized as STRINGS on the wire
(``COERCE_DECIMAL_TO_STRING = True`` from 02-01) so the client never float-parses them
(Pitfall 1). There are no money fields in this layer yet (expenses are Phase 3); the
convention is documented here so Phase-3 serializers follow it.
"""

from rest_framework import serializers

from apps.accounts.services import photo_url_for
from apps.common.constants import ALLOWED_CURRENCIES
from domain.errors import DomainValidationError

from .models import Invitation, Person, Trip
from .services import validate_overlay


class TripSerializer(serializers.ModelSerializer):
    """Serialize a Trip.

    ``currency`` defaults to ``"EUR"`` server-side (TRIP-01); ``created_by`` and ``status``
    are server-set and therefore read-only (a client must not be able to forge the creator
    or undelete via the API). The viewset's ``perform_create`` sets ``created_by`` from the
    request user via the ``create_trip`` service.
    """

    #: ISO-4217 allowlist (WR-05), the single shared source (TRIP-4) — RESTRICTED to 2-minor-unit
    #: codes because the v1 money path is hardcoded to exponent 2 (a 0/3-decimal code like JPY would
    #: be split on the wrong scale). The allowlist also closes the junk-code path (``"XXX"``/``"123"``
    #: previously passed the length-only check). Extend via the shared constant as data-driven
    #: minor_units lands (IN-01).
    _ALLOWED_CURRENCIES = ALLOWED_CURRENCIES

    class Meta:
        model = Trip
        # EXPLICIT fields — never "__all__" (T-02-19 mass-assignment guard).
        fields = ["id", "name", "currency", "status", "created_at"]
        read_only_fields = ["id", "status", "created_at"]

    def validate_name(self, value):
        """Reject whitespace-only / blank names (IN-04 data-quality guard)."""
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Trip name must not be blank.")
        return name

    def validate_currency(self, value):
        """Validate an ISO-4217 currency CODE against a known allowlist (WR-05).

        Normalises to upper-case, then requires 3 alphabetic chars AND membership of the
        known-currency allowlist — so ``"XXX"``, ``"123"``, ``"€€€"`` no longer slip through
        the old length-only check and store a junk code on a Trip (Pitfall 13).
        """
        code = (value or "EUR").upper()
        if len(code) != 3 or not code.isalpha():
            raise serializers.ValidationError("Currency must be a 3-letter ISO-4217 code.")
        if code not in self._ALLOWED_CURRENCIES:
            raise serializers.ValidationError(f"Unsupported currency code: {code}.")
        return code


class PersonSerializer(serializers.ModelSerializer):
    """Serialize a Person (trip participant).

    ``trip`` is set from the scoped/creation context, NOT client-writable — a client must
    not be able to move a Person into a trip they don't belong to (T-02-19). The target trip
    is resolved server-side by the viewset (membership-checked) and handed to the serializer
    via ``context["trip"]`` on create. ``user`` is nullable (managed login-less person,
    MEMBER-01); ``settled_by`` is the payer overlay self-FK (null == self-settling, CC-21).
    ``status`` is server-set (soft-delete).

    THE OVERLAY GUARD (CR-01): DRF ``ModelSerializer.save()`` does NOT call
    ``Model.clean()``/``full_clean()``, so the same-trip + single-level invariants on
    ``settled_by`` would otherwise never run on the API write path. ``validate()`` below
    re-runs the service-layer ``validate_overlay()`` against the *scoped* trip on BOTH create
    and update (PATCH/PUT), translating the engine's ``DomainValidationError`` into a DRF 400
    so a bad reference is never persisted.

    ``photo_url`` (Ф4) IS THE WHOLE PHOTO CASCADE. Every screen in the SPA resolves a participant
    the same way — id -> this row -> name — so hanging the photo on the same row makes it appear
    on balances, shares, chips, the roster and the reports at once, without any of those screens
    learning that photos exist. It reads through ``person.user``: a managed participant (no
    account) has no photo BY CONSTRUCTION, which is the product rule («никто не назначает чужие
    лица»), and the moment that participant is claimed — or accepts an invite — the same
    expression starts returning the claimer's photo for every historical row that references
    them (Ф4 §P4), with no backfill and no migration.

    N+1 WARNING: this traverses ``person.user``, so any queryset feeding this serializer must
    ``select_related("user")`` — ``PersonViewSet.queryset`` does, and a new caller that forgets
    turns one roster fetch into one query per participant.
    """

    photo_url = serializers.SerializerMethodField()

    class Meta:
        model = Person
        # EXPLICIT fields — never "__all__".
        fields = ["id", "trip", "display_name", "user", "settled_by", "status", "photo_url"]
        # ``user`` is READ-ONLY (MEMBER-02). It used to be writable, which meant any member could
        # POST/PATCH an arbitrary registered account onto a Person in their own trip — attaching a
        # stranger to your roster with no consent from that account. That is exactly what CR-03
        # forbade on the guided-setup path (see the comment in apps.expenses.services.setup_trip);
        # the flat Person endpoint simply never got the same treatment. The account link is now set
        # ONLY by ``services.claim_person`` (you may claim yourself) or by accepting an invitation
        # (you consent by accepting) — both of which attach the REQUESTING user and nobody else.
        read_only_fields = ["id", "trip", "user", "status", "photo_url"]

    def get_photo_url(self, obj) -> str | None:
        """The linked account's auth-gated photo URL, or ``None`` (no account / no photo).

        Annotated for the same reason as its twin on ``UserDetailsSerializer``: the schema is the
        contract three surfaces read, and an unhinted method field is documented as a plain
        non-nullable string.
        """
        return photo_url_for(obj.user) if obj.user_id else None

    def validate_display_name(self, value):
        """Reject whitespace-only / blank display names (IN-04 data-quality guard)."""
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Display name must not be blank.")
        return name

    def _resolved_trip(self):
        """The trip this Person belongs to / will belong to.

        On update it is the existing instance's trip (``trip`` is read-only — a Person can
        never be moved between trips via the API). On create it is the membership-checked
        trip the viewset placed in ``context["trip"]``.
        """
        if self.instance is not None:
            return self.instance.trip
        return self.context["trip"]

    def validate(self, attrs):
        """Enforce the same-trip + single-level payer-overlay invariants on every write.

        ``settled_by`` may be supplied (create / PATCH that changes it) or omitted (PATCH of
        another field — keep the stored payer). We build a transient ``Person`` carrying the
        resolved trip and the candidate payer and run the service-layer ``validate_overlay``
        — the SAME guard the model/service tiers use — so the same-trip, no-self-pointer, and
        no-chain rules are identical across layers. A failure is mapped to a DRF 400 keyed on
        ``settled_by`` (never a 500, never a persisted bad reference).
        """
        trip = self._resolved_trip()

        if "settled_by" in attrs:
            payer = attrs["settled_by"]
        elif self.instance is not None:
            payer = self.instance.settled_by
        else:
            payer = None  # create with no settled_by -> self-settling (default self, CC-21).

        # A transient (unsaved) Person is enough for validate_overlay: it only reads
        # ``settled_by`` and ``trip_id``/``pk``. Using ``self.instance.pk`` (when updating)
        # lets the no-self-pointer check fire if a client PATCHes settled_by to itself.
        probe = Person(
            pk=self.instance.pk if self.instance is not None else None,
            trip=trip,
            settled_by=payer,
        )
        try:
            validate_overlay(probe)
        except DomainValidationError as exc:
            raise serializers.ValidationError({"settled_by": str(exc)}) from exc

        return attrs


class InvitationSerializer(serializers.ModelSerializer):
    """Read representation of a PENDING invite, for the inviter's management list.

    Carries no token — the raw token exists exactly once, in the create response, and only its
    SHA-256 is stored (see ``Invitation``). ``person_display_name`` is denormalised in so the
    UI can say "invite for Галя" without a second round-trip to the persons list.
    """

    # A method field, not source="person.display_name": DRF asserts you may not combine
    # read_only with default, and without a default the traversal raises on a null person.
    person_display_name = serializers.SerializerMethodField()

    # THE RETURN ANNOTATION IS LOAD-BEARING, NOT DECORATION — and it is a comment, not a
    # docstring, because drf-spectacular publishes a method field's docstring as the property's
    # description and this rationale is for us, not for the contract. The annotation is what the
    # generator reads to type the field; without it it warns and defaults the property to a
    # NON-nullable ``string``, i.e. the document would promise "always a name" about a field that
    # is ``null`` for every invite minted without a participant — and a strictly generated bot or
    # iOS client rejects the whole listing on the first such row.
    def get_person_display_name(self, obj) -> str | None:
        return obj.person.display_name if obj.person_id else None

    class Meta:
        model = Invitation
        # EXPLICIT fields — never "__all__". token_hash is deliberately absent: it is useless to
        # a client and its presence in a response body is a needless invitation to log it.
        fields = [
            "id",
            "person",
            "person_display_name",
            "created_at",
            "expires_at",
            "accepted_at",
        ]
        read_only_fields = fields


class InvitationCreateSerializer(serializers.Serializer):
    """The create body: an optional ``person`` to bind the invite to.

    A plain ``Serializer`` (not a ModelSerializer) because every other field on ``Invitation``
    is server-set — token, expiry, creator, trip. Letting a ModelSerializer near this row would
    mean listing four read-only fields to protect what the client should not be able to name at
    all. The ``person`` id is resolved against the membership-scoped trip by the view.
    """

    person = serializers.IntegerField(required=False, allow_null=True)


class InvitationTokenSerializer(serializers.Serializer):
    """The body of preview/accept — the raw token.

    THE TOKEN TRAVELS IN A BODY, NOT A URL, ON PURPOSE. The shareable link
    (``https://<host>/invite/<token>``) is a FRONTEND route; the SPA reads the token out of its
    own address bar and posts it here. Had the API taken it as a path segment, every invite
    token would be written verbatim into the gunicorn access log and the nginx/Caddy logs — a
    live credential sitting in plaintext on disk and in any log shipper, for the lifetime of the
    retention policy. This costs one unRESTful POST-for-a-read and buys that away.
    """

    token = serializers.CharField(max_length=128, trim_whitespace=True)


class InvitationPreviewSerializer(serializers.Serializer):
    """What an ANONYMOUS holder of a valid token is told, before they register or log in.

    Deliberately minimal, and deliberately excludes the inviter's identity: the caller here is
    unauthenticated by definition, and an e-mail address is personal data that a leaked link
    would otherwise hand to whoever found it. The trip name and the participant slot are what a
    person needs to decide whether the link is meant for them.
    """

    trip_name = serializers.CharField()
    currency = serializers.CharField()
    person_display_name = serializers.CharField(allow_null=True)
    expires_at = serializers.DateTimeField()
