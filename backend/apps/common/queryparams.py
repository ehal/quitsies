"""Shared, single-sourced parsing of the ``?trip=`` / ``trip`` id from a request.

Both helpers turn a malformed client value into a clean HTTP error instead of letting the
raw string reach an integer FK filter / pk lookup, where Django's ``int(value)`` coercion
raises an uncaught ``ValueError`` -> HTTP 500 (EXPENSES-API-1 / TRIPS-2). Kept in
``apps.common`` so the three list viewsets and the create-path ``_scoped_trip`` resolvers
share ONE implementation and cannot drift.
"""

from django.http import Http404
from rest_framework.exceptions import ValidationError


def parse_optional_trip_filter(raw, field="trip"):
    """Coerce an OPTIONAL ``?trip=`` list-filter value to ``int``.

    ``None``/empty -> ``None`` (no narrowing — the membership scope stays the IDOR guard); a
    non-integer value -> a DRF ``ValidationError`` (uniform 400 via the global handler's
    delegation to the DRF default), never a 500 from ``filter(trip_id="abc")``.
    """
    if raw is None or raw == "":
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise ValidationError({field: "must be an integer trip id."}) from None


def coerce_trip_pk_or_404(raw):
    """Coerce a REQUIRED create-target ``trip`` id to ``int``, else ``Http404``.

    A missing (``None``) or malformed (non-integer) value 404s — "you must name a valid trip"
    — honoring the ``_scoped_trip`` contract that a missing/foreign/unknown trip is a 404 BEFORE
    any insert, rather than a 500 from ``get_object_or_404(..., pk="abc")``.
    """
    try:
        return int(raw)
    except (TypeError, ValueError):
        raise Http404("a valid trip id is required") from None
