"""Trip + Membership + Category model behavior (TRIP-01, MEMBER scaffolding).

These exercise the durable tenant boundary: a Trip defaults its currency to EUR,
Membership is the unique (user, trip) through-model, and Category is trip-scoped and
soft-deletable. Money/currency is an ISO-4217 code on the Trip — no hardcoded symbol.
"""

import pytest
from django.db import IntegrityError

from apps.trips.models import Category, Membership, Trip
from apps.trips.services import create_trip

pytestmark = pytest.mark.django_db


def test_create_trip_default_eur(user):
    """TRIP-01: a Trip created with only a name stores currency='EUR' (default)."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    assert trip.currency == "EUR"
    assert trip.name == "Greek Island"
    assert trip.created_by_id == user.id


def test_trip_currency_is_iso_code(user):
    """Currency is a 3-char ISO-4217 code field (not a symbol)."""
    trip = Trip.objects.create(name="Tokyo", currency="JPY", created_by=user)
    assert trip.currency == "JPY"
    assert Trip._meta.get_field("currency").max_length == 3


def test_membership_user_trip_unique(user):
    """Membership (user, trip) is unique — the through-model for trip-scoped access."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    Membership.objects.create(user=user, trip=trip, role="owner")
    with pytest.raises(IntegrityError):
        Membership.objects.create(user=user, trip=trip, role="member")


def test_create_trip_service_makes_owner_membership(user):
    """create_trip() creates the Trip + an owner Membership atomically."""
    trip = create_trip(name="Greek Island", created_by=user)
    assert trip.currency == "EUR"
    assert Membership.objects.filter(trip=trip, user=user, role="owner").exists()


def test_category_is_trip_scoped(user):
    """Category carries trip_id and is creatable per trip."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    cat = Category.objects.create(trip=trip, name="Food")
    assert cat.trip_id == trip.id


def test_trip_is_soft_deletable(user):
    """Trip subclasses SoftDeleteModel — it has a status field defaulting to active."""
    trip = Trip.objects.create(name="Greek Island", created_by=user)
    assert trip.status == Trip.Status.ACTIVE
