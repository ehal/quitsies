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

from apps.common.constants import ALLOWED_CURRENCIES
from domain.errors import DomainValidationError

from .models import Person, Trip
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
    """

    class Meta:
        model = Person
        # EXPLICIT fields — never "__all__".
        fields = ["id", "trip", "display_name", "user", "settled_by", "status"]
        read_only_fields = ["id", "trip", "status"]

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
