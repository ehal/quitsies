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
every default ``pytest`` (CLAUDE.md rule; same precedent as test_expenses_idor.py).

STORAGE ISOLATION — the fixture below patches ``ReceiptPhoto.file``'s ``storage`` ATTRIBUTE, not
the ``STORAGES`` setting. ``FileField.__init__`` resolves its callable storage once at import and
keeps the instance, so ``override_settings(STORAGES=...)`` — which is what this file used to do —
never reached the field, and these uploads were landing as real bytes in ``backend/media/receipts``
on every run. See ``apps.expenses.models._receipt_storage``.
"""

import datetime
import io

import pytest
from apps.expenses.models import Expense, ReceiptPhoto
from apps.trips.models import Category, Person
from apps.trips.services import create_trip
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.files.storage import InMemoryStorage
from PIL import Image

from tests.backend.factories import UserFactory, make_image, make_upload

pytestmark = pytest.mark.django_db

@pytest.fixture(autouse=True)
def _inmemory_receipt_storage(monkeypatch):
    """Point ``ReceiptPhoto.file`` at a fresh in-memory store for every test in this module.

    The FIELD, not the ``STORAGES`` setting — see the module docstring.
    """
    field = ReceiptPhoto._meta.get_field("file")
    monkeypatch.setattr(field, "storage", InMemoryStorage())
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


# --------------------------------------------------------------------------- #
# WEBP accept path (WR-02) — WEBP is allowlisted but was never exercised by a test
# --------------------------------------------------------------------------- #
def test_webp_accepted(api_client):
    """A real WEBP upload -> 201; the stored file is named ``*.webp`` (the unexercised accept path).

    WEBP is one of the three ``ALLOWED_RECEIPT_FORMATS`` and ``attach_receipt`` derives the stored
    extension as ``fmt.lower()`` -> ``receipt.webp``, but no prior test uploaded a WEBP — so the
    WEBP ``ContentFile`` / extension branch was unverified (WR-02).
    """
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    resp = api_client.post(
        _upload_url(expense),
        {"file": make_upload(fmt="WEBP", name="r.webp", content_type="image/webp")},
        format="multipart",
    )
    assert resp.status_code == 201, resp.content
    receipt = ReceiptPhoto.objects.get(pk=resp.json()["id"])
    assert receipt.file.name.endswith(".webp")  # server-set extension from the sniffed format


def test_webp_serve_roundtrips_with_correct_content_type(api_client):
    """WEBP upload -> serve GET round-trips: 200, byte-identical, Content-Type image/webp (WR-02/03).

    ``mimetypes.guess_type("receipt.webp")`` returns ``(None, None)`` on this platform, so the serve
    Content-Type MUST be derived from the known/sniffed format — proven here for WEBP end-to-end.
    Also asserts the WR-03 hardening headers (Content-Disposition inline + nosniff).
    """
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    rid = api_client.post(
        _upload_url(expense),
        {"file": make_upload(fmt="WEBP", name="r.webp", content_type="image/webp")},
        format="multipart",
    ).json()["id"]
    stored = ReceiptPhoto.objects.get(pk=rid).file.open("rb").read()

    resp = api_client.get(f"/api/receipts/{rid}/")
    assert resp.status_code == 200
    served = b"".join(resp.streaming_content) if resp.streaming else resp.content
    assert served == stored
    assert resp["Content-Type"] == "image/webp"  # NOT (None) — derived from the format, not mimetypes
    assert resp["X-Content-Type-Options"] == "nosniff"  # WR-03 defense-in-depth
    assert resp["Content-Disposition"].startswith("inline;")  # WR-03 explicit disposition


def test_jpeg_png_serve_content_types(api_client):
    """JPEG and PNG serve with their correct Content-Type + nosniff header (WR-02/03 regression net)."""
    owner = UserFactory()
    _trip, _cat, _a, expense = _trip_with_expense(owner)
    api_client.force_authenticate(user=owner)

    for fmt, name, ct, expected in (
        ("JPEG", "r.jpg", "image/jpeg", "image/jpeg"),
        ("PNG", "r.png", "image/png", "image/png"),
    ):
        rid = api_client.post(
            _upload_url(expense),
            {"file": make_upload(fmt=fmt, name=name, content_type=ct)},
            format="multipart",
        ).json()["id"]
        resp = api_client.get(f"/api/receipts/{rid}/")
        assert resp.status_code == 200
        assert resp["Content-Type"] == expected
        assert resp["X-Content-Type-Options"] == "nosniff"


# --------------------------------------------------------------------------- #
# CR-01 — a failed DB write inside attach_receipt leaves NO orphaned file on storage
#
# These two tests assert on the ACTUAL storage the FileField uses, NOT the module's
# InMemoryStorage and NOT a registry lookup. Two facts force this (both verified in-env):
#   * Django's ``FileField`` resolves a CALLABLE storage exactly ONCE, at field instantiation
#     (model import) — it caches the instance in ``field.storage`` and only keeps the callable for
#     deconstruct(). The ``setting_changed`` signal resets the storages REGISTRY but never rebinds an
#     already-instantiated FileField, so an ``override_settings(STORAGES=...)`` does NOT redirect the
#     field's writes (the file lands in the import-time storage regardless).
#   * InMemoryStorage never participates in DB-transaction rollback AND the registry hands back a
#     DIFFERENT instance than the field captured — so a registry walk is a false pass.
# We therefore (a) read the field's real storage via ``ReceiptPhoto._meta.get_field("file").storage``
# (the SAME instance used for both the write and the cleanup), and (b) assert on the DELTA of files
# under its location (the field's storage is a real FileSystemStorage and accumulates litter across
# the suite, so an absolute "== []" would be wrong — a before/after delta is robust). This satisfies
# the review's "assert on storage contents, not just ReceiptPhoto.objects.count" requirement.
# Verified RED against a no-cleanup attach_receipt: the failure-path test fails (+1 orphan) without
# the fix; GREEN with it (delta 0).
# --------------------------------------------------------------------------- #
def _receipt_field_storage():
    """The storage instance the ``ReceiptPhoto.file`` FileField actually writes through."""
    return ReceiptPhoto._meta.get_field("file").storage


def _files_under(storage, prefix=""):
    """Every stored file (recursively) under ``storage``, by storage KEY.

    Walks the ``Storage`` API (``listdir``) rather than ``os.walk`` over a ``location``, so it
    answers for the ``InMemoryStorage`` the autouse fixture installs as well as for a real
    filesystem one. The disk-only version silently returned ``set()`` for an in-memory store —
    which would have turned "no orphan was left behind" into an assertion that always holds.
    """
    try:
        dirs, files = storage.listdir(prefix)
    except (FileNotFoundError, NotImplementedError, OSError):
        return set()
    join = lambda name: f"{prefix}/{name}" if prefix else name  # noqa: E731
    found = {join(f) for f in files}
    for d in dirs:
        found |= _files_under(storage, join(d))
    return found


def _build_expense_with_member(owner, name="Greek Island"):
    """A trip owned by ``owner`` + one valid persisted expense (the attach_receipt target)."""
    from apps.trips.services import create_trip
    from apps.trips.models import Category, Person
    from apps.expenses.models import Participation, Payment

    trip = create_trip(name=name, created_by=owner)
    cat = Category.objects.create(trip=trip, name="Food", supports_alcohol=True)
    person = Person.objects.create(trip=trip, display_name="A")
    expense = Expense.objects.create(
        trip=trip, category=cat, date=datetime.date.today(), total="30.00",
        overlay_snapshot=[], created_by=owner,
    )
    Payment.objects.create(expense=expense, trip=trip, payer=person, amount="30.00")
    Participation.objects.create(expense=expense, trip=trip, person=person, ate=True, drank=False)
    return expense


def test_attach_receipt_failed_db_write_leaves_no_orphan_file(api_client, monkeypatch):
    """If a step AFTER the storage write raises inside the atomic block, NO orphaned file remains.

    CR-01: ``ReceiptPhoto.objects.create(file=...)`` writes the bytes to storage AND inserts the
    row, but a filesystem write does NOT roll back with the DB transaction. We force the post-write
    ``write_audit`` to raise (the documented partial-failure scenario) and assert that BOTH the DB
    has no row AND the storage gained NO new file — proving ``attach_receipt`` deletes the
    just-written bytes on rollback. The assertion is on STORAGE CONTENTS (the file-set delta on the
    field's real storage), not just ``ReceiptPhoto.objects.count`` (which passes even with an orphan).
    """
    from apps.expenses import services

    owner = UserFactory()
    expense = _build_expense_with_member(owner)
    storage = _receipt_field_storage()
    before = _files_under(storage)

    # Force the post-write audit to blow up (an IntegrityError-class failure mid-transaction).
    def _boom(*args, **kwargs):
        raise RuntimeError("simulated audit failure after the file was written")

    monkeypatch.setattr(services, "write_audit", _boom)

    upload = make_upload(fmt="PNG", name="r.png", content_type="image/png")
    with pytest.raises(RuntimeError):
        services.attach_receipt(expense=expense, actor=owner, uploaded_file=upload)

    # The DB row rolled back AND the written bytes were cleaned up — no NEW file on storage.
    assert ReceiptPhoto.all_objects.filter(expense=expense).count() == 0
    orphans = _files_under(storage) - before
    assert orphans == set(), f"orphaned receipt file(s) left after rollback: {orphans}"


def test_attach_receipt_success_persists_file_on_storage(api_client):
    """Positive control: on the SUCCESS path the bytes ARE persisted (cleanup is conditional).

    Proves the CR-01 failure-path test above is meaningful — the storage write is real and only the
    FAILURE path deletes it; a successful attach adds exactly one new file and one active row.
    """
    from apps.expenses import services

    owner = UserFactory()
    expense = _build_expense_with_member(owner)
    storage = _receipt_field_storage()
    before = _files_under(storage)

    upload = make_upload(fmt="PNG", name="r.png", content_type="image/png")
    receipt = services.attach_receipt(expense=expense, actor=owner, uploaded_file=upload)

    assert ReceiptPhoto.objects.filter(pk=receipt.pk, status="active").exists()
    added = _files_under(storage) - before
    assert len(added) == 1, f"expected exactly one new file on the happy path, got {added}"
