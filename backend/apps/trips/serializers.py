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

from .models import Person, Trip


class TripSerializer(serializers.ModelSerializer):
    """Serialize a Trip.

    ``currency`` defaults to ``"EUR"`` server-side (TRIP-01); ``created_by`` and ``status``
    are server-set and therefore read-only (a client must not be able to forge the creator
    or undelete via the API). The viewset's ``perform_create`` sets ``created_by`` from the
    request user via the ``create_trip`` service.
    """

    class Meta:
        model = Trip
        # EXPLICIT fields — never "__all__" (T-02-19 mass-assignment guard).
        fields = ["id", "name", "currency", "status", "created_at"]
        read_only_fields = ["id", "status", "created_at"]

    def validate_currency(self, value):
        """ISO-4217 codes are 3 uppercase letters; normalise/validate length."""
        code = (value or "EUR").upper()
        if len(code) != 3:
            raise serializers.ValidationError("Currency must be a 3-letter ISO-4217 code.")
        return code


class PersonSerializer(serializers.ModelSerializer):
    """Serialize a Person (trip participant).

    ``trip`` is set from the scoped/creation context, NOT client-writable — a client must
    not be able to move a Person into a trip they don't belong to (T-02-19). ``user`` is
    nullable (managed login-less person, MEMBER-01); ``settled_by`` is the payer overlay
    self-FK (null == self-settling, CC-21). ``status`` is server-set (soft-delete).
    """

    class Meta:
        model = Person
        # EXPLICIT fields — never "__all__".
        fields = ["id", "trip", "display_name", "user", "settled_by", "status"]
        read_only_fields = ["id", "trip", "status"]
