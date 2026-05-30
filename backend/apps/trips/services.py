"""Trip service-layer primitives — overlay validation + atomic trip creation.

``validate_overlay`` is the service-tier acyclic guard that complements ``Person.clean()``
(model-tier validation, Pattern 2): it walks the single-level payer graph and raises the
engine's ``DomainValidationError`` (stable code ``OVERLAY_INVALID``) — the same error
contract the Phase-3 service layer maps to HTTP 400 — keeping validation codes consistent
across the domain and persistence layers.

``create_trip`` creates the Trip + its owner Membership in one ``transaction.atomic()`` so a
trip is never left without an owner (Pitfall 11 — partial multi-row write).
"""

from django.db import transaction

from domain.errors import DomainValidationError

from .models import Membership, Trip

#: settled_by points outside the trip, or forms a chain/cycle (single-level only). The
#: service-tier mirror of Person.clean()'s overlay checks; mapped to HTTP 400 in Phase 3.
OVERLAY_INVALID = "OVERLAY_INVALID"


def validate_overlay(person):
    """Validate a Person's live payer overlay: same-trip + single-level (acyclic).

    Mirrors ``domain.PayerOverlay.resolve`` semantics: ``settled_by is None`` means
    self-settling and is always valid. A set payer must belong to the same trip and be
    itself self-settling (no chains, no cycles). Raises ``DomainValidationError`` with
    code ``OVERLAY_INVALID`` otherwise.
    """
    payer = person.settled_by
    if payer is None:
        return  # self-settling — always valid (CC-21).

    if payer.trip_id != person.trip_id:
        raise DomainValidationError(
            OVERLAY_INVALID,
            "settled_by must reference a Person in the same trip.",
        )

    # A person cannot settle for themselves via an explicit self-pointer.
    if payer.pk == person.pk:
        raise DomainValidationError(
            OVERLAY_INVALID,
            "settled_by must not point at the person themselves (use null for self-settling).",
        )

    # Single-level: the payer must itself be self-settling. A payer that points anywhere
    # other than null/itself is a chain (and walking it could reveal a cycle).
    if payer.settled_by_id not in (None, payer.pk):
        raise DomainValidationError(
            OVERLAY_INVALID,
            "Payer chains are not allowed — the overlay is single-level (CC-23).",
        )


@transaction.atomic
def create_trip(*, name, created_by, currency="EUR"):
    """Create a Trip and its owner Membership atomically.

    Wrapped in ``transaction.atomic()`` so the trip is never persisted without an owner
    Membership (the trip-scoped access through-model). Returns the Trip.
    """
    trip = Trip.objects.create(name=name, currency=currency, created_by=created_by)
    Membership.objects.create(user=created_by, trip=trip, role="owner")
    return trip
