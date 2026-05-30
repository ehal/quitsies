"""factory_boy factories for the backend test suite.

``UserFactory`` builds a real ``accounts.User`` with a hashed password (via a
post-generation ``set_password`` hook) so the 02-02 login tests can authenticate with the
known password ``"pw"``.

The Trip/Membership/Person/Category factories are concrete as of 02-03 (the trips models
now exist). ``PersonFactory`` defaults ``settled_by=None`` (self-settling, CC-21); pass a
same-trip Person to model a "1 payer + N dependents" overlay.
"""

import datetime
from decimal import Decimal

import factory
from django.contrib.auth import get_user_model

from apps.expenses.models import (
    AlcoholLine,
    Expense,
    Participation,
    Payment,
    Settlement,
)
from apps.trips.models import Category, Membership, Person, Trip

User = get_user_model()


class UserFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = User
        django_get_or_create = ("email",)
        skip_postgeneration_save = True  # we save explicitly in the hook below

    email = factory.Sequence(lambda n: f"user{n}@example.com")

    @factory.post_generation
    def password(obj, create, extracted, **kwargs):
        """Hash a known password so login tests (02-02) authenticate as this user.

        ``extracted`` is the value passed as ``UserFactory(password=...)``; defaults to
        ``"pw"``. ``set_password`` hashes it (Argon2/PBKDF2 — never plaintext, T-02-02);
        we persist when the factory created the row.
        """
        obj.set_password(extracted or "pw")
        if create:
            obj.save()


# --------------------------------------------------------------------------- #
# Trip-scoped factories (concrete as of 02-03).
# --------------------------------------------------------------------------- #
class TripFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Trip

    name = factory.Sequence(lambda n: f"Trip {n}")
    currency = "EUR"
    created_by = factory.SubFactory(UserFactory)


class MembershipFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Membership

    user = factory.SubFactory(UserFactory)
    trip = factory.SubFactory(TripFactory)
    role = "member"


class PersonFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Person

    trip = factory.SubFactory(TripFactory)
    display_name = factory.Sequence(lambda n: f"Person {n}")
    user = None  # MEMBER-01: managed (login-less) person by default
    settled_by = None  # self-settling by default (CC-21)


class CategoryFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Category

    trip = factory.SubFactory(TripFactory)
    name = factory.Sequence(lambda n: f"Category {n}")
    # Default False (matches the model + leaves existing tests unaffected); food tests
    # override to True so the alcohol path is exercisable (Pitfall 4).
    supports_alcohol = False


# --------------------------------------------------------------------------- #
# Ledger factories (Phase 3 — apps.expenses).
#
# ExpenseFactory builds an engine-valid row: an empty overlay_snapshot (a valid snapshot —
# every person self-settles) and a supports_alcohol category so the alcohol path is
# reachable (03-RESEARCH line 717). Child factories carry trip = expense.trip so the
# trip-scoped queryset / IsTripMember work uniformly; money is Decimal, qty is Decimal.
# --------------------------------------------------------------------------- #
class ExpenseFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Expense

    trip = factory.SubFactory(TripFactory)
    category = factory.SubFactory(CategoryFactory, supports_alcohol=True)
    created_by = factory.SubFactory(UserFactory)
    date = factory.LazyFunction(datetime.date.today)
    total = Decimal("30.00")
    overlay_snapshot = factory.LazyFunction(list)  # valid empty snapshot (all self-settling)


class PaymentFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Payment

    expense = factory.SubFactory(ExpenseFactory)
    trip = factory.SelfAttribute("expense.trip")
    payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..expense.trip"))
    amount = Decimal("30.00")


class ParticipationFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Participation

    expense = factory.SubFactory(ExpenseFactory)
    trip = factory.SelfAttribute("expense.trip")
    person = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..expense.trip"))
    ate = True
    drank = False


class AlcoholLineFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = AlcoholLine

    expense = factory.SubFactory(ExpenseFactory)
    trip = factory.SelfAttribute("expense.trip")
    kind = "volume"
    unit_price = Decimal("10.00")
    qty = Decimal("1")


class SettlementFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Settlement

    trip = factory.SubFactory(TripFactory)
    from_payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..trip"))
    to_payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..trip"))
    created_by = factory.SubFactory(UserFactory)
    amount = Decimal("10.00")
    date = factory.LazyFunction(datetime.date.today)
