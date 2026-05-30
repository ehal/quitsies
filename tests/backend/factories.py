"""factory_boy factories for the backend test suite.

``UserFactory`` builds a real ``accounts.User`` with a hashed password (via a
post-generation ``set_password`` hook) so the 02-02 login tests can authenticate with the
known password ``"pw"``.

The Trip/Membership/Person/Category factories are concrete as of 02-03 (the trips models
now exist). ``PersonFactory`` defaults ``settled_by=None`` (self-settling, CC-21); pass a
same-trip Person to model a "1 payer + N dependents" overlay.
"""

import factory
from django.contrib.auth import get_user_model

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
