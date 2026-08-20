"""Two defects a full-project review confirmed on 2026-08-20, pinned so they cannot come back.

Both are cases where a guard existed and did not cover what its comment claimed.
"""

import datetime
import io

import pytest
from PIL import Image

from apps.expenses.models import Expense
from apps.expenses.services import MAX_RECEIPT_PIXELS
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

TODAY = datetime.date.today().isoformat()


def _trip(owner):
    trip = create_trip(name="Greek Island", created_by=owner)
    Category.objects.create(trip=trip, name="Еда", supports_alcohol=True)
    return trip


# =========================================================================== #
# 1. The idempotency hash ignored `title`.
# =========================================================================== #
def test_a_retry_that_only_fixes_the_title_is_a_conflict_not_a_silent_replay(api_client):
    """Same key + a corrected title -> 409, not a 200 that reports success and changes nothing.

    UX-08's title is persisted but was left out of the payload hash, so a same-key resubmit that
    corrected only the name matched the stored hash and REPLAYED the original expense. The screen
    keeps the idempotency key alive across a failed attempt, so this is the ordinary retry path:
    the user fixes «Таверна» to «Таверна у порта», the app answers «Расход добавлен», and the name
    is unchanged. Every other payload change already produced the key-reuse conflict; this one
    silently did not.
    """
    owner = UserFactory()
    trip = _trip(owner)
    category = Category.objects.get(trip=trip)
    person = Person.objects.create(trip=trip, display_name="Женя")
    api_client.force_authenticate(user=owner)

    body = {
        "trip": trip.id,
        "category": category.id,
        "title": "Таверна",
        "date": TODAY,
        "total": "30.00",
        "participations": [{"person": person.id, "ate": True, "drank": False}],
        "alcohol": [],
        "payments": [{"payer": person.id, "amount": "30.00"}],
    }
    key = "retry-key-1"
    first = api_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY=key)
    assert first.status_code == 201, first.content

    # An IDENTICAL resubmit is still a replay — the dedupe must keep working.
    replay = api_client.post("/api/expenses/", body, format="json", HTTP_IDEMPOTENCY_KEY=key)
    assert replay.status_code == 200, replay.content

    corrected = {**body, "title": "Таверна у порта"}
    resp = api_client.post("/api/expenses/", corrected, format="json", HTTP_IDEMPOTENCY_KEY=key)
    assert resp.status_code == 409, resp.content
    assert resp.json()["code"] == "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"
    # And nothing was written under the wrong name.
    assert Expense.objects.filter(trip=trip, title="Таверна у порта").count() == 0
    assert Expense.objects.filter(trip=trip).count() == 1


# =========================================================================== #
# 2. The decompression-bomb guard had a ~179-megapixel hole.
# =========================================================================== #
def _flat_png(width, height):
    """A single-colour PNG — the cheapest possible decompression bomb."""
    buf = io.BytesIO()
    Image.new("RGB", (width, height), (255, 255, 255)).save(buf, format="PNG")
    return buf.getvalue()


def test_a_small_file_with_enormous_dimensions_is_refused_before_decoding():
    """A tiny PNG that expands past the pixel cap is rejected — the byte cap cannot bound this.

    The guard relied on Pillow raising DecompressionBombError, but Pillow only RAISES above 2x
    MAX_IMAGE_PIXELS and merely WARNS between 1x and 2x — decoding the whole image on the way. On
    the installed Pillow that left ~179 megapixels reachable inside the 10 MB byte cap, because a
    flat-colour PNG compresses by three orders of magnitude. On a €6/mo VPS shared with Postgres
    that is a memory-exhaustion DoS, not a theoretical one.

    Uses dimensions just over the receipt cap rather than a real bomb: the check reads the parsed
    header, so it does not matter how big the test image actually is — and the test stays fast.
    """
    from django.core.files.uploadedfile import SimpleUploadedFile

    from apps.expenses.services import RECEIPT_INVALID_IMAGE, sanitize_image
    from domain.errors import DomainValidationError

    side = int(MAX_RECEIPT_PIXELS**0.5) + 200  # comfortably over the cap, cheap to generate
    raw = _flat_png(side, side)
    assert len(raw) < 1_000_000, "the point is that the BYTE cap does not catch this"

    upload = SimpleUploadedFile("bomb.png", raw, content_type="image/png")
    with pytest.raises(DomainValidationError) as exc:
        sanitize_image(upload)
    assert exc.value.code == RECEIPT_INVALID_IMAGE


def test_a_normal_phone_photo_is_still_accepted():
    """The positive control: the cap must not reject a real receipt.

    40 megapixels is ~8000x5000 — far beyond any phone. A guard that also blocked ordinary uploads
    would just move the failure somewhere less visible.
    """
    from django.core.files.uploadedfile import SimpleUploadedFile

    from apps.expenses.services import sanitize_image

    upload = SimpleUploadedFile("receipt.png", _flat_png(1200, 1600), content_type="image/png")
    cleaned = sanitize_image(upload)
    assert cleaned is not None
