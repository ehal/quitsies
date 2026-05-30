"""factory_boy factories for the backend test suite.

``UserFactory`` builds a real ``accounts.User`` with a hashed password (via
``PostGenerationMethodCall("set_password", ...)``) so the 02-02 login tests can
authenticate with the known password ``"pw"``.

The Trip/Membership/Person/Category factories are stubs for later waves — the
concrete models land in 02-03. They use string ``Meta.model`` references so this
module imports in Wave 0 (before those models exist); do not build/assert on them
until 02-03 wires the models.
"""

import factory
from django.contrib.auth import get_user_model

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
# Stub factories — wired in 02-03 when the trips models exist.
#
# They are declared ``abstract`` so factory_boy does NOT resolve the (not-yet-existing)
# trips models at import time; 02-03 will give each a concrete ``Meta.model`` and fields.
# The intended target is recorded in ``_target_model`` for documentation. Do NOT build or
# assert on these until 02-03.
# --------------------------------------------------------------------------- #
class TripFactory(factory.django.DjangoModelFactory):
    _target_model = "trips.Trip"  # wired in 02-03

    class Meta:
        abstract = True


class MembershipFactory(factory.django.DjangoModelFactory):
    _target_model = "trips.Membership"  # wired in 02-03

    class Meta:
        abstract = True


class PersonFactory(factory.django.DjangoModelFactory):
    _target_model = "trips.Person"  # wired in 02-03

    class Meta:
        abstract = True


class CategoryFactory(factory.django.DjangoModelFactory):
    _target_model = "trips.Category"  # wired in 02-03

    class Meta:
        abstract = True
