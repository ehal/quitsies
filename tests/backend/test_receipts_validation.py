"""Receipt upload validation matrix — the security rejection spec (RED until Waves 2-3).

These tests assert the AUTHORITATIVE server-side validation of an uploaded receipt: content
is sniffed via Pillow's decoded ``Image.format`` (never the filename/Content-Type), the format
is allowlisted to ``{JPEG, PNG, WEBP}``, the size is capped at 10 MB with a clean
``RECEIPT_TOO_LARGE`` 400, decompression bombs are refused, and EXIF/GPS metadata is stripped
from the stored bytes (the testable privacy proof).

Written RED-first (per Nyquist): the upload endpoint (Wave 3) + the ``sanitize_image`` /
``attach_receipt`` service (Wave 2) do not exist yet, so every test here FAILs/ERRORs until
those land. They are the executable spec the Wave 2/3 plans turn green.

ALL assertions are UNMARKED (sqlite-fast) — correctness + security checks that MUST run on
every default ``pytest`` (CLAUDE.md rule; same precedent as test_expenses_idor.py). Storage is
overridden to ``InMemoryStorage`` so uploads never touch disk (relies on the callable-storage
seam — 04-RESEARCH Pitfall 3).
"""

import datetime
import io

import pytest
from apps.expenses.models import Expense, ReceiptPhoto
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image

from tests.backend.factories import UserFactory, make_image, make_upload

pytestmark = pytest.mark.django_db

# In-memory receipt storage so uploads never hit the filesystem (callable-storage seam, Pitfall 3).
_RECEIPTS_INMEMORY = {
    "default": {"BACKEND": "django.core.files.storage.FileSystemStorage"},
    "staticfiles": {"BACKEND": "whitenoise.storage.CompressedManifestStaticFilesStorage"},
    "receipts": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
}


@pytest.fixture(autouse=True)
def _inmemory_receipt_storage():
    """Swap STORAGES['receipts'] to InMemoryStorage for every test in this module.

    Applied via an autouse fixture (not ``pytestmark``, which accepts only pytest marks) so the
    ``setting_changed`` signal resets Django's storages registry and the callable
    ``_receipt_storage()`` re-resolves to the in-memory backend (Pitfall 3).
    """
    with override_settings(STORAGES=_RECEIPTS_INMEMORY):
        yield


# --------------------------------------------------------------------------- #
# Helper — a trip owned by ``owner`` with one persisted expense (mirror test_expenses_idor.py).
# --------------------------------------------------------------------------- #
def _trip_with_expense(owner, name="Greek Island"):
    """Build a trip owned by ``owner`` with one valid persisted expense + participant."""
    trip = create_trip(name=name, created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    a = Person.objects.create(trip=trip, display_name="A")
    expense = Expense.objects.create(
        trip=trip,
        category=cat,
        date=datetime.date.today(),
        total="30.00",
        overlay_snapshot=[],
        created_by=owner,
    )
    from apps.expenses.models import Participation, Payment

    Payment.objects.create(expense=expense, trip=trip, payer=a, amount="30.00")
    Participation.objects.create(expense=expense, trip=trip, person=a, ate=True, drank=False)
    return trip, cat, a, expense


def _upload_url(expense):
    return f"/api/expenses/{expense.id}/receipts/"


# --------------------------------------------------------------------------- #
# Sniff allowlist — non-image bytes / disallowed format / header-lie-sniffed
# --------------------------------------------------------------------------- #
def test_non_image_rejected(api_client):
    """A ``.png``-named non-image -> 400 RECEIPT_INVALID_IMAGE, nothing saved."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    bogus = SimpleUploadedFile("receipt.png", b"not an image", content_type="image/png")
    resp = api_client.post(_upload_url(expense), {"file": bogus}, format="multipart")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "RECEIPT_INVALID_IMAGE"
    assert ReceiptPhoto.objects.count() == 0  # nothing persisted


def test_disallowed_format_rejected(api_client):
    """A real GIF (decodable but NOT in {JPEG,PNG,WEBP}) -> 400 RECEIPT_UNSUPPORTED_FORMAT."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    gif = SimpleUploadedFile("receipt.gif", make_image(fmt="GIF"), content_type="image/gif")
    resp = api_client.post(_upload_url(expense), {"file": gif}, format="multipart")
    assert resp.status_code == 400, resp.content
    assert resp.json()["code"] == "RECEIPT_UNSUPPORTED_FORMAT"
    assert ReceiptPhoto.objects.count() == 0


def test_format_sniffed_not_from_header(api_client):
    """JPEG bytes under a ``.png`` name + ``image/png`` header -> ACCEPTED (sniffed JPEG ok).

    Proves the validator trusts the DECODED format (Pillow ``Image.format``), not the
    attacker-controlled filename/Content-Type.
    """
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    lying = make_upload(fmt="JPEG", name="x.png", content_type="image/png")
    resp = api_client.post(_upload_url(expense), {"file": lying}, format="multipart")
    assert resp.status_code == 201, resp.content
    assert ReceiptPhoto.objects.count() == 1


# --------------------------------------------------------------------------- #
# Size cap — a >10 MB upload is a clean 400 RECEIPT_TOO_LARGE (never a 500)
# --------------------------------------------------------------------------- #
def test_oversize_rejected(api_client):
    """A >10 MB upload -> clean 400 RECEIPT_TOO_LARGE with a {code, detail} body, nothing saved."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    # 10 MB + 1 byte of payload, named/typed as a PNG; the SERVICE-level cap owns the rejection
    # (DATA_UPLOAD_MAX_MEMORY_SIZE is 11 MB so the request reaches the view first — Pitfall 2).
    huge = SimpleUploadedFile(
        "receipt.png", b"x" * (10 * 1024 * 1024 + 1), content_type="image/png"
    )
    resp = api_client.post(_upload_url(expense), {"file": huge}, format="multipart")
    assert resp.status_code == 400, resp.content
    body = resp.json()
    assert body["code"] == "RECEIPT_TOO_LARGE"
    assert "detail" in body  # a clean {code, detail} 400, not an opaque 500
    assert ReceiptPhoto.objects.count() == 0


# --------------------------------------------------------------------------- #
# Decompression bomb — a small image whose pixel count exceeds a lowered cap is refused
# --------------------------------------------------------------------------- #
def test_decompression_bomb_rejected(api_client, monkeypatch):
    """With ``MAX_IMAGE_PIXELS`` lowered, a small image over the cap -> 400, never an OOM."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    # 8x8 = 64 pixels > the lowered 10-pixel cap -> Pillow's DecompressionBombError fires on load.
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 10)
    bomb = make_upload(fmt="PNG", name="bomb.png", content_type="image/png")
    resp = api_client.post(_upload_url(expense), {"file": bomb}, format="multipart")
    assert resp.status_code == 400, resp.content
    assert ReceiptPhoto.objects.count() == 0


# --------------------------------------------------------------------------- #
# EXIF strip — the stored bytes carry ZERO EXIF entries (the privacy proof)
# --------------------------------------------------------------------------- #
def test_exif_is_stripped(api_client):
    """A JPEG uploaded WITH EXIF -> 201; the STORED bytes have 0 EXIF entries (privacy)."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    with_exif = make_upload(
        fmt="JPEG", name="r.jpg", content_type="image/jpeg", with_exif=True
    )
    resp = api_client.post(_upload_url(expense), {"file": with_exif}, format="multipart")
    assert resp.status_code == 201, resp.content

    receipt = ReceiptPhoto.objects.get(pk=resp.json()["id"])
    stored = receipt.file.open("rb").read()
    assert len(dict(Image.open(io.BytesIO(stored)).getexif())) == 0
