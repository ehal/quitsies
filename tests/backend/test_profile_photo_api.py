"""Profile name + photo — the Ф4 backend contract (gate, endpoints, ACL, cascade).

What this module pins, and why each one is here rather than "obviously fine":

  * **The gate** (``services.sanitize_avatar``) — byte cap, format sniff, pixel cap, and the fact
    that what gets STORED is always a 512x512 metadata-free JPEG regardless of what was sent. The
    client also crops and resizes, but the client is one of three surfaces and the only one we do
    not control; the server's derivative is the guarantee.
  * **The crop rule** (``center_square_box``) — pure arithmetic, pinned in both orientations plus
    the odd-leftover case, because the frontend has a twin of this function and a silent
    disagreement between them means the preview lies about what will be stored.
  * **The ACL** — you may read a photo that is yours or that belongs to someone you share a trip
    with; anything else is a 404 (never a 403, which would confirm the account exists).
  * **The cascade (Ф4 §P3/P4)** — ``PersonSerializer.photo_url`` is the whole feature: a managed
    participant has no photo by construction, and CLAIMING one makes the claimer's photo appear on
    every historical row that references that participant, with no backfill.

ALL assertions are UNMARKED (sqlite-fast) — these are correctness + authorization checks, which
CLAUDE.md forbids gating behind the postgres marker.

STORAGE ISOLATION — read this before copying the receipt tests' version of it. Those override
``STORAGES`` and believe the ``FileField``'s callable storage re-resolves; it does not.
``FileField.__init__`` calls the callable once, at import, and keeps the instance, so
``override_settings(STORAGES=...)`` never reaches an already-defined field and the receipt suite
has been writing real bytes into ``backend/media/receipts`` all along. The fixture below swaps the
FIELD's ``storage`` attribute instead, which is the thing the writes actually go through — so
these tests are hermetic, and the assertions about a replaced file being deleted are about an
in-memory store rather than about whatever the last run left on disk.
"""

import io

import pytest
from apps.accounts.services import (
    AVATAR_INVALID_IMAGE,
    AVATAR_SIZE_PX,
    AVATAR_TOO_LARGE,
    AVATAR_UNSUPPORTED_FORMAT,
    center_square_box,
    sanitize_avatar,
)
from apps.trips.models import Membership, Person
from apps.trips.services import create_trip
from django.contrib.auth import get_user_model
from django.core.files.storage import InMemoryStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from domain.errors import DomainValidationError
from PIL import Image
from rest_framework.test import APIClient

from tests.backend.factories import UserFactory, make_image

pytestmark = pytest.mark.django_db

@pytest.fixture(autouse=True)
def _isolated_avatar_storage(monkeypatch):
    """Point ``User.photo`` at a fresh in-memory store for the duration of one test.

    The FIELD, not the ``STORAGES`` setting — see the module docstring. A NEW ``InMemoryStorage``
    per test also means no upload survives into the next one, which is what lets the
    "replacing a photo deletes the old file" assertion mean something.
    """
    field = get_user_model()._meta.get_field("photo")
    monkeypatch.setattr(field, "storage", InMemoryStorage())
    yield


def _upload(fmt="JPEG", size=(800, 600), name="me.jpg", content_type="image/jpeg", **kw):
    """A multipart-ready image upload of the given format/size."""
    return SimpleUploadedFile(name, make_image(fmt=fmt, size=size, **kw), content_type=content_type)


def _as(user=None):
    """A client of its OWN — the ``authenticated_client`` fixture mutates ``api_client`` in place
    and returns the same object, so asking it for a second viewer (or for an anonymous one) would
    quietly re-authenticate the client the test already used."""
    client = APIClient()
    if user is not None:
        client.force_authenticate(user=user)
    return client


def _shared_trip(owner, guest):
    """A trip ``owner`` created that ``guest`` is also a member of, with a Person for each."""
    trip = create_trip(name="Greek Island", created_by=owner)
    Membership.objects.create(user=guest, trip=trip, role="member")
    return trip


# --------------------------------------------------------------------------- #
# The crop rule — pure, and mirrored in frontend/src/lib/photo.ts.
# --------------------------------------------------------------------------- #
class TestCenterSquareBox:
    def test_landscape_crops_the_sides(self):
        assert center_square_box(800, 600) == (100, 0, 700, 600)

    def test_portrait_crops_top_and_bottom(self):
        assert center_square_box(600, 800) == (0, 100, 600, 700)

    def test_square_is_untouched(self):
        assert center_square_box(512, 512) == (0, 0, 512, 512)

    def test_odd_leftover_drops_the_extra_pixel_on_the_far_side(self):
        # 101 - 100 = 1 spare column; floor division keeps it on the RIGHT. Arbitrary, but it has
        # to be decided somewhere and both implementations must decide the same way.
        assert center_square_box(101, 100) == (0, 0, 100, 100)

    def test_box_is_always_square_and_inside_the_image(self):
        for w, h in [(1, 1), (3, 7), (1920, 1080), (17, 4000)]:
            left, top, right, bottom = center_square_box(w, h)
            assert right - left == bottom - top == min(w, h)
            assert 0 <= left and 0 <= top and right <= w and bottom <= h


# --------------------------------------------------------------------------- #
# The gate — order of guards + the stored derivative.
# --------------------------------------------------------------------------- #
class TestSanitizeAvatar:
    def test_produces_a_square_512_jpeg_from_a_landscape_source(self):
        out = sanitize_avatar(_upload(size=(800, 600)))
        im = Image.open(io.BytesIO(out))
        assert im.format == "JPEG"
        assert im.size == (AVATAR_SIZE_PX, AVATAR_SIZE_PX)

    def test_a_small_source_is_still_normalised_to_512(self):
        """Upscaling is deliberate: every consumer may assume one stored size."""
        im = Image.open(io.BytesIO(sanitize_avatar(_upload(size=(64, 64)))))
        assert im.size == (AVATAR_SIZE_PX, AVATAR_SIZE_PX)

    def test_png_with_alpha_is_accepted_and_flattened(self):
        buf = io.BytesIO()
        Image.new("RGBA", (300, 300), (10, 20, 30, 128)).save(buf, format="PNG")
        upload = SimpleUploadedFile("a.png", buf.getvalue(), content_type="image/png")
        im = Image.open(io.BytesIO(sanitize_avatar(upload)))
        assert im.format == "JPEG" and im.mode == "RGB"

    def test_oversized_file_is_rejected_before_any_decode(self):
        big = SimpleUploadedFile("big.jpg", b"x" * (5 * 1024 * 1024 + 1), content_type="image/jpeg")
        with pytest.raises(DomainValidationError) as exc:
            sanitize_avatar(big)
        assert exc.value.code == AVATAR_TOO_LARGE

    def test_non_image_bytes_are_rejected(self):
        with pytest.raises(DomainValidationError) as exc:
            sanitize_avatar(SimpleUploadedFile("x.jpg", b"not an image", content_type="image/jpeg"))
        assert exc.value.code == AVATAR_INVALID_IMAGE

    def test_a_disallowed_format_is_rejected_by_the_SNIFF_not_the_filename(self):
        """A GIF renamed .jpg with an image/jpeg content type is still a GIF."""
        gif = SimpleUploadedFile("me.jpg", make_image(fmt="GIF"), content_type="image/jpeg")
        with pytest.raises(DomainValidationError) as exc:
            sanitize_avatar(gif)
        assert exc.value.code == AVATAR_UNSUPPORTED_FORMAT

    def test_exif_is_stripped(self):
        src = _upload(fmt="JPEG", size=(400, 400), with_exif=True)
        assert Image.open(io.BytesIO(src.read())).getexif(), "fixture must actually carry EXIF"
        src.seek(0)
        out = Image.open(io.BytesIO(sanitize_avatar(src)))
        assert not out.getexif()


# --------------------------------------------------------------------------- #
# The "me" surface — GET/PATCH the profile, POST/DELETE the photo.
# --------------------------------------------------------------------------- #
class TestProfileEndpoint:
    def test_user_details_carries_the_profile_fields(self, authenticated_client, user):
        body = authenticated_client.get("/api/auth/user/").json()
        assert set(body) == {"id", "email", "display_name", "photo_url"}
        assert body["display_name"] == ""
        assert body["photo_url"] is None

    def test_display_name_is_patchable_and_trimmed(self, authenticated_client, user):
        res = authenticated_client.patch(
            "/api/auth/user/", {"display_name": "  Женя Смирнов "}, format="json"
        )
        assert res.status_code == 200
        assert res.json()["display_name"] == "Женя Смирнов"
        user.refresh_from_db()
        assert user.display_name == "Женя Смирнов"

    def test_display_name_may_be_cleared(self, authenticated_client, user):
        user.display_name = "Женя"
        user.save(update_fields=["display_name"])
        res = authenticated_client.patch("/api/auth/user/", {"display_name": ""}, format="json")
        assert res.status_code == 200 and res.json()["display_name"] == ""

    def test_email_and_privilege_fields_are_not_writable(self, authenticated_client, user):
        original = user.email
        res = authenticated_client.patch(
            "/api/auth/user/",
            {"email": "attacker@example.com", "is_staff": True, "is_superuser": True},
            format="json",
        )
        assert res.status_code == 200
        user.refresh_from_db()
        assert user.email == original
        assert user.is_staff is False and user.is_superuser is False

    def test_upload_sets_the_photo_and_returns_its_gated_url(self, authenticated_client, user):
        res = authenticated_client.post(
            "/api/auth/user/photo/", {"file": _upload()}, format="multipart"
        )
        assert res.status_code == 200
        url = res.json()["photo_url"]
        assert url.startswith(f"/api/users/{user.pk}/photo/?v=")
        user.refresh_from_db()
        assert user.photo.name
        # What is STORED is the derivative, not the 800x600 original.
        assert Image.open(io.BytesIO(user.photo.read())).size == (AVATAR_SIZE_PX, AVATAR_SIZE_PX)

    def test_upload_without_a_file_is_a_400(self, authenticated_client):
        res = authenticated_client.post("/api/auth/user/photo/", {}, format="multipart")
        assert res.status_code == 400

    def test_a_rejected_upload_leaves_the_previous_photo_intact(self, authenticated_client, user):
        authenticated_client.post("/api/auth/user/photo/", {"file": _upload()}, format="multipart")
        user.refresh_from_db()
        kept = user.photo.name

        bad = SimpleUploadedFile("x.jpg", b"not an image", content_type="image/jpeg")
        res = authenticated_client.post(
            "/api/auth/user/photo/", {"file": bad}, format="multipart"
        )
        assert res.status_code == 400
        assert res.json()["code"] == AVATAR_INVALID_IMAGE
        user.refresh_from_db()
        assert user.photo.name == kept

    def test_replacing_a_photo_changes_the_url_and_drops_the_old_file(
        self, authenticated_client, user
    ):
        first = authenticated_client.post(
            "/api/auth/user/photo/", {"file": _upload()}, format="multipart"
        ).json()["photo_url"]
        user.refresh_from_db()
        old_name, storage = user.photo.name, user.photo.storage

        second = authenticated_client.post(
            "/api/auth/user/photo/", {"file": _upload(size=(400, 900))}, format="multipart"
        ).json()["photo_url"]

        # The cache-buster must move, or every already-painted <img> keeps the old face.
        assert first != second
        assert not storage.exists(old_name), "the replaced file should not linger in storage"

    def test_delete_clears_the_photo_and_is_idempotent(self, authenticated_client, user):
        authenticated_client.post("/api/auth/user/photo/", {"file": _upload()}, format="multipart")
        user.refresh_from_db()
        old_name, storage = user.photo.name, user.photo.storage

        res = authenticated_client.delete("/api/auth/user/photo/")
        assert res.status_code == 200 and res.json()["photo_url"] is None
        assert not storage.exists(old_name)

        again = authenticated_client.delete("/api/auth/user/photo/")
        assert again.status_code == 200 and again.json()["photo_url"] is None

    def test_photo_endpoints_require_authentication(self, db):
        anon = _as()
        assert anon.post("/api/auth/user/photo/", {}, format="multipart").status_code == 401
        assert anon.delete("/api/auth/user/photo/").status_code == 401


# --------------------------------------------------------------------------- #
# The read gate — yours, or a trip-mate's; anything else does not exist.
# --------------------------------------------------------------------------- #
class TestPhotoServeAcl:
    def _give_photo(self, client, user):
        client.post("/api/auth/user/photo/", {"file": _upload()}, format="multipart")
        user.refresh_from_db()
        return f"/api/users/{user.pk}/photo/"

    def test_owner_can_read_their_own(self, authenticated_client, user):
        url = self._give_photo(authenticated_client, user)
        res = authenticated_client.get(url)
        assert res.status_code == 200
        assert res["Content-Type"] == "image/jpeg"
        assert res["X-Content-Type-Options"] == "nosniff"
        assert "private" in res["Cache-Control"]

    def test_a_trip_mate_can_read_it(self, authenticated_client, user):
        url = self._give_photo(authenticated_client, user)
        mate = UserFactory()
        _shared_trip(user, mate)
        assert _as(mate).get(url).status_code == 200

    def test_a_stranger_gets_404_not_403(self, authenticated_client, user):
        url = self._give_photo(authenticated_client, user)
        assert _as(UserFactory()).get(url).status_code == 404

    def test_an_account_with_no_photo_is_404(self, authenticated_client, user):
        assert authenticated_client.get(f"/api/users/{user.pk}/photo/").status_code == 404

    def test_unauthenticated_is_401(self, authenticated_client, user):
        url = self._give_photo(authenticated_client, user)
        assert _as().get(url).status_code == 401

    def test_a_member_of_another_trip_is_still_a_stranger(self, authenticated_client, user):
        """Sharing the APP is not sharing a TRIP — the scope is per-trip, not per-installation."""
        url = self._give_photo(authenticated_client, user)
        outsider = UserFactory()
        create_trip(name="Someone else's trip", created_by=outsider)
        assert _as(outsider).get(url).status_code == 404


# --------------------------------------------------------------------------- #
# The cascade — the roster row is what every screen reads a participant from.
# --------------------------------------------------------------------------- #
class TestPersonPhotoCascade:
    def test_a_managed_participant_has_no_photo(self, authenticated_client, user):
        trip = create_trip(name="Greek Island", created_by=user)
        Person.objects.create(trip=trip, display_name="Галя")
        rows = authenticated_client.get(f"/api/persons/?trip={trip.id}").json()["results"]
        assert [r["photo_url"] for r in rows] == [None]

    def test_claiming_a_participant_lights_up_every_row_that_references_them(
        self, authenticated_client, user
    ):
        """Ф4 §P4: no backfill — the photo is read THROUGH the account link, so the claim is it."""
        trip = create_trip(name="Greek Island", created_by=user)
        person = Person.objects.create(trip=trip, display_name="Маша")
        authenticated_client.post("/api/auth/user/photo/", {"file": _upload()}, format="multipart")

        before = authenticated_client.get(f"/api/persons/{person.id}/").json()
        assert before["photo_url"] is None

        claim = authenticated_client.post(f"/api/persons/{person.id}/claim/")
        assert claim.status_code == 200

        after = authenticated_client.get(f"/api/persons/{person.id}/").json()
        assert after["photo_url"] == f"/api/users/{user.pk}/photo/?v={user.photo.name[-16:-4]}"

    def test_photo_url_is_read_only_on_the_person_write_surface(self, authenticated_client, user):
        trip = create_trip(name="Greek Island", created_by=user)
        person = Person.objects.create(trip=trip, display_name="Галя")
        res = authenticated_client.patch(
            f"/api/persons/{person.id}/",
            {"display_name": "Галина", "photo_url": "/evil.png"},
            format="json",
        )
        assert res.status_code == 200
        assert res.json()["photo_url"] is None

    def test_the_roster_does_not_grow_a_query_per_participant(self, authenticated_client, user):
        """``select_related("user")`` — the guard against the N+1 ``photo_url`` opened up."""
        from django.test.utils import CaptureQueriesContext
        from django.db import connection

        trip = create_trip(name="Greek Island", created_by=user)
        for name in ("Женя", "Галя", "Толя", "Вика", "Тимофей", "Юля"):
            Person.objects.create(trip=trip, display_name=name)

        with CaptureQueriesContext(connection) as ctx:
            res = authenticated_client.get(f"/api/persons/?trip={trip.id}")
        assert res.status_code == 200 and len(res.json()["results"]) == 6
        # Membership check + count + page: a handful, and crucially not one per participant.
        assert len(ctx.captured_queries) < 8, [q["sql"] for q in ctx.captured_queries]
