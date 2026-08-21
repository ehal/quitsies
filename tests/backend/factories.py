"""factory_boy factories for the backend test suite.

``UserFactory`` builds a real ``accounts.User`` with a hashed password (via a
post-generation ``set_password`` hook) so the 02-02 login tests can authenticate with the
known password ``"pw"``.

The Trip/Membership/Person/Category factories are concrete as of 02-03 (the trips models
now exist). ``PersonFactory`` defaults ``settled_by=None`` (self-settling, CC-21); pass a
same-trip Person to model a "1 payer + N dependents" overlay.
"""

import datetime
import io
from decimal import Decimal

import factory
from apps.expenses.models import (
    AlcoholLine,
    Expense,
    Participation,
    Payment,
    PersonalItem,
    ReceiptPhoto,
    Settlement,
)
from apps.trips.models import Category, Membership, Person, Trip
from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from PIL import Image

User = get_user_model()


# --------------------------------------------------------------------------- #
# Image helpers (Phase 4 receipts) — Pillow-generated in-memory bytes; no fixtures on disk.
# Source: 04-RESEARCH §Code Examples (verified in-env 2026-05-31).
# --------------------------------------------------------------------------- #
def make_image(fmt="PNG", size=(8, 8), color=(0, 128, 255), with_exif=False):
    """Return the bytes of a tiny valid PNG/JPEG/WEBP/GIF image.

    When ``with_exif and fmt == "JPEG"`` the image carries two EXIF tags (Model +
    DateTimeOriginal) so the EXIF-strip test has metadata to prove it strips.
    """
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    if with_exif and fmt == "JPEG":
        exif = Image.Exif()
        exif[0x0110] = "TestCamera"
        exif[0x9003] = "2020:01:01 12:00:00"
        img.save(buf, format=fmt, exif=exif)
    else:
        img.save(buf, format=fmt)
    return buf.getvalue()


def make_upload(fmt="PNG", name="receipt.png", content_type="image/png", **kw):
    """Wrap ``make_image`` bytes in a ``SimpleUploadedFile`` for a multipart POST."""
    return SimpleUploadedFile(name, make_image(fmt=fmt, **kw), content_type=content_type)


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


class PersonalItemFactory(factory.django.DjangoModelFactory):
    """One participant's own dish on a shared bill (Ф2 «Отдельные блюда»).

    Same shape as the three sibling child factories: ``trip`` mirrors ``expense.trip`` and the
    owning ``person`` is built in that same trip, so a factory-built item is never cross-trip.
    ``title`` is display-only (D1) and defaults blank — the money path never reads it.
    """

    class Meta:
        model = PersonalItem

    expense = factory.SubFactory(ExpenseFactory)
    trip = factory.SelfAttribute("expense.trip")
    person = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..expense.trip"))
    title = ""
    amount = Decimal("10.00")


class SettlementFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = Settlement

    trip = factory.SubFactory(TripFactory)
    from_payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..trip"))
    to_payer = factory.SubFactory(PersonFactory, trip=factory.SelfAttribute("..trip"))
    created_by = factory.SubFactory(UserFactory)
    amount = Decimal("10.00")
    date = factory.LazyFunction(datetime.date.today)


class ReceiptPhotoFactory(factory.django.DjangoModelFactory):
    class Meta:
        model = ReceiptPhoto

    # No ``trip`` field — the model derives it via the ``expense.trip`` property.
    expense = factory.SubFactory(ExpenseFactory)
    uploaded_by = factory.SubFactory(UserFactory)
    file = factory.django.FileField(data=make_image(), filename="receipt.png")
