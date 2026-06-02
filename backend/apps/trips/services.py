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

#: an attempt to disable (soft-delete) a payer Person that still has ACTIVE dependents (TRIPS-1).
#: Disabling it would leave those dependents pointing at a tombstoned, roster-invisible payer node
#: that the ledger still charges — re-home/self-settle each dependent first. The view maps this to
#: HTTP 400 via the global handler (same contract as OVERLAY_INVALID). Symmetric to the demote
#: guard that already lives in Person.clean()/validate_overlay (a payer-with-dependents may neither
#: be demoted via PATCH nor disabled via DELETE without first re-homing its dependents).
PAYER_HAS_DEPENDENTS = "PAYER_HAS_DEPENDENTS"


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

    # TRIP-2 — the SYMMETRIC, downward check the add-dependent path missed: a person who is
    # becoming a dependent must not THEMSELVES still have dependents, or the live graph becomes a
    # 2-level chain (their_dependents -> person -> payer). Reachable by demoting an existing payer
    # (PATCH a payer-with-dependents to settle via someone else): without this the single-level
    # invariant is silently broken and PayerOverlay.resolve (which does NOT chain) mis-settles the
    # ledger. ``dependents`` is the ACTIVE-only reverse manager (tombstones don't count); guard
    # ``person.pk`` first — a not-yet-saved Person has no dependents.
    if person.pk and person.dependents.exists():
        raise DomainValidationError(
            OVERLAY_INVALID,
            "A payer that still has dependents cannot settle via someone else "
            "(that would create a payer chain — the overlay is single-level).",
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
