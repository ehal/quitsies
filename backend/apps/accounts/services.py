"""Account-level services — the profile photo pipeline (Ф4).

WHY A SERVICE AND NOT A SERIALIZER (CLAUDE.md "thin views -> fat services"): the authoritative
image gate has to be one function that every entry point goes through, testable without HTTP.
``apps.expenses.services.sanitize_image`` is the same idea for receipts, and this module is its
deliberate sibling rather than a reuse of it — the two differ where it matters:

  * a receipt is STORED AS UPLOADED (re-encoded in its original format, full resolution) because
    it is evidence and cropping it would destroy the part of the bill nobody photographed twice;
  * an avatar is STORED AS A DERIVATIVE — square, 512x512, JPEG — because it is decoration, it is
    displayed at 24-96px on every screen in the app, and shipping a 4000x3000 original to a phone
    for a 34px disc is the difference between a list that paints and one that stalls.

That difference is the whole reason ``sanitize_avatar`` exists next to ``sanitize_image`` instead
of calling it: the shared part (cap -> verify -> sniff -> pixel-cap -> decode) is ~15 lines, and
folding avatars into the receipt gate would have made a function whose behaviour depends on a
"what am I?" flag, in the one place in the codebase where a wrong branch means storing a hostile
payload. The security ORDER below is identical on purpose — it is the part worth copying.

AUDIT: deliberately none. ``AuditLogEntry`` is TRIP-scoped (``trip`` is a non-null FK) and is the
tamper-evidence story for the LEDGER — who changed which money and why. An account's photo is not
a ledger fact, has no trip, and inventing one to hang an audit row on would put a non-financial
event into the record whose whole value is that everything in it is financial.
"""

import io
import uuid

from django.core.files.base import ContentFile
from django.urls import reverse
from PIL import Image, UnidentifiedImageError

from domain.errors import DomainValidationError

# --------------------------------------------------------------------------- #
# Error codes — stable strings the global handler maps to a 400 {code, detail}. #
# --------------------------------------------------------------------------- #
#: The upload exceeds MAX_AVATAR_BYTES (checked BEFORE any decode).
AVATAR_TOO_LARGE = "AVATAR_TOO_LARGE"
#: The bytes are not a decodable image, are a decompression bomb, or failed to re-encode.
AVATAR_INVALID_IMAGE = "AVATAR_INVALID_IMAGE"
#: Decodable, but not one of the allowed input formats (sniffed, never from the filename).
AVATAR_UNSUPPORTED_FORMAT = "AVATAR_UNSUPPORTED_FORMAT"

#: Accepted INPUT formats, sniffed from the bytes. The OUTPUT is always JPEG regardless (below).
ALLOWED_AVATAR_FORMATS = {"JPEG", "PNG", "WEBP"}

#: Byte cap, checked first and cheapest. 5 MB matches the number the Ф4 brief puts in front of the
#: user ("ошибка размера (>5MB до ресайза)") so the client-side check and the server's refusal
#: agree — a file the browser accepted must not then be rejected by the API with a different rule.
#: The browser normally re-encodes to ~50 KB before sending; this cap is for everything that is
#: not that browser.
MAX_AVATAR_BYTES = 5 * 1024 * 1024

#: Pixel cap read from the HEADER, before any decode. Lower than the receipt cap (40 MP) on
#: purpose: a receipt may legitimately be a 40 MP scan of a long bill, an avatar is about to be
#: thrown away down to 512x512, so accepting a 40 MP decode would be paying a memory-exhaustion
#: risk for pixels we discard on the next line. 24 MP still admits any phone camera.
MAX_AVATAR_PIXELS = 24_000_000

#: The stored square size and JPEG quality (Ф4 §P2: "ресайз до 512x512, JPEG ~0.85").
AVATAR_SIZE_PX = 512
AVATAR_JPEG_QUALITY = 85


def sanitize_avatar(uploaded_file):
    """THE authoritative gate: bytes in, a square 512x512 metadata-free JPEG out.

    The ORDER is the security contract (mirrors ``sanitize_image``) — do NOT reorder:

    1. **Size cap FIRST**, before a single byte is decoded, so a hostile multi-GB upload costs
       nothing (``AVATAR_TOO_LARGE``).
    2. **verify()** proves the bytes are a real decodable image. It CONSUMES the stream, so the
       image must be re-opened from ``raw`` afterwards (``AVATAR_INVALID_IMAGE``).
    3. **Re-open + sniff**: ``im.format`` is what Pillow actually parsed. The client filename and
       Content-Type are NEVER consulted — that is the content-type-spoof / polyglot defense
       (``AVATAR_UNSUPPORTED_FORMAT``).
    4. **Pixel cap from the header**, before decoding: the byte cap does not bound pixels at all
       (a flat-colour PNG compresses three orders of magnitude), and Pillow's own bomb guard only
       RAISES above 2x MAX_IMAGE_PIXELS while merely warning below it — after decoding the whole
       thing on the way.
    5. **Force decode**, now bounded, with Pillow's bomb error kept as the backstop for a header
       that lies.
    6. **Center-crop to a square, resize to 512x512, re-encode as JPEG** passing NO metadata
       argument — which is what strips EXIF/GPS (Pillow only carries metadata forward when it is
       handed some explicitly). The stored bytes are therefore always freshly encoded by us: no
       original is retained, and any polyglot payload is destroyed rather than merely refused.

    THE CROP IS THE SERVER'S, NOT THE CLIENT'S. The browser does its own center-crop so the user
    sees the exact frame before uploading, but a client-side crop is a preview and nothing more —
    the bot, the mobile app and curl all reach this same function, and every one of them gets the
    same square. Both crops use the same rule (see ``center_square_box``), so the preview and the
    stored image agree.

    Returns:
        bytes: the re-encoded 512x512 JPEG.

    Raises:
        DomainValidationError: ``AVATAR_TOO_LARGE`` / ``AVATAR_INVALID_IMAGE`` /
            ``AVATAR_UNSUPPORTED_FORMAT`` — each mapped to a 400 by the global handler.
    """
    # 1. Byte cap first (cheapest guard, before anything is read into Pillow).
    if uploaded_file.size > MAX_AVATAR_BYTES:
        raise DomainValidationError(AVATAR_TOO_LARGE, "file exceeds 5 MB")

    raw = uploaded_file.read()

    # 2. verify() proves decodability and leaves the image unusable (hence the re-open below).
    try:
        Image.open(io.BytesIO(raw)).verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(AVATAR_INVALID_IMAGE, "not a decodable image") from exc

    # 3. Re-open and sniff the DECODED format against the allowlist (never the filename).
    im = Image.open(io.BytesIO(raw))
    if im.format not in ALLOWED_AVATAR_FORMATS:
        raise DomainValidationError(
            AVATAR_UNSUPPORTED_FORMAT, f"format {im.format} not allowed"
        )

    # 4. Pixel cap from the already-parsed header — costs nothing, bounds the decode below.
    width, height = im.size
    if width * height > MAX_AVATAR_PIXELS:
        raise DomainValidationError(
            AVATAR_INVALID_IMAGE,
            f"image is {width}x{height}; avatars are capped at {MAX_AVATAR_PIXELS} pixels",
        )

    # 5. Force the full decode (now bounded); Pillow's bomb error backstops a lying header.
    try:
        im.load()
    except (OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(AVATAR_INVALID_IMAGE, "image failed to decode") from exc

    # 6. Square-crop -> resize -> JPEG. RGB first: JPEG cannot encode alpha or a palette, and a
    #    transparent PNG would otherwise raise here instead of simply losing its transparency.
    try:
        if im.mode != "RGB":
            im = im.convert("RGB")
        im = im.crop(center_square_box(im.width, im.height))
        im = im.resize((AVATAR_SIZE_PX, AVATAR_SIZE_PX), Image.LANCZOS)
        out = io.BytesIO()
        # No `exif=`/`icc_profile=` argument -> Pillow writes none (the metadata strip).
        im.save(out, format="JPEG", quality=AVATAR_JPEG_QUALITY)
    except (OSError, ValueError, KeyError) as exc:
        raise DomainValidationError(AVATAR_INVALID_IMAGE, "image could not be re-encoded") from exc
    return out.getvalue()


def center_square_box(width, height):
    """The ``(left, top, right, bottom)`` box of the largest centered square in a WxH image.

    Pure arithmetic, no Pillow — so the rule the server crops by is a testable function rather
    than a line buried in the pipeline, and the frontend's ``centerSquareBox`` can be pinned to
    the same expectations. Floor division on the offset means an odd leftover pixel is dropped
    from the RIGHT/BOTTOM, which is arbitrary but has to be decided somewhere and stated once.
    """
    side = min(width, height)
    left = (width - side) // 2
    top = (height - side) // 2
    return (left, top, left + side, top + side)


def set_user_photo(*, user, uploaded_file):
    """Replace ``user.photo`` with the sanitized derivative of ``uploaded_file``.

    The gate runs FIRST, so a rejected upload leaves the previous photo untouched — replacing a
    good photo with nothing because the new file was corrupt is a worse outcome than the error.

    The stored NAME is server-generated (``avatar-<uuid4>.jpg``): the client filename never
    reaches the storage key (path-traversal defense), and a fresh random name per upload is also
    what makes the cache-busting query in ``photo_url_for`` change — a stable name would leave
    every already-loaded ``<img>`` in the app showing the old face until a hard reload.

    The OLD file is deleted after the new one is committed to the row. Order matters: delete-then-
    write would, on a storage failure halfway, leave a user row pointing at a file that no longer
    exists (a broken avatar everywhere), whereas write-then-delete leaves at worst an orphaned
    file — invisible, and cheap.
    """
    clean = sanitize_avatar(uploaded_file)
    previous = user.photo.name or ""

    # ``FileField.save(save=False)`` writes the BYTES to storage and sets the field in memory; the
    # row is written on the next line. A filesystem write is not part of a DB transaction, so if
    # that row write fails the file would survive as an orphan pointing at nothing — the same
    # window ``attach_receipt`` closes for receipts, closed the same way.
    user.photo.save(f"avatar-{uuid.uuid4().hex}.jpg", ContentFile(clean), save=False)
    written = user.photo.name
    try:
        user.save(update_fields=["photo"])
    except Exception:
        user.photo.storage.delete(written)
        user.photo = previous  # leave the in-memory instance agreeing with the row
        raise

    if previous and previous != written:
        user.photo.storage.delete(previous)
    return user


def clear_user_photo(*, user):
    """Drop the photo (back to the Ф1 duet fallback). A no-op when there is none.

    ``storage.delete`` is idempotent, and the row is cleared even if the file was already gone —
    a missing file must not leave the account permanently pointing at it.
    """
    previous = user.photo.name or ""
    if not previous:
        return user
    user.photo = ""
    user.save(update_fields=["photo"])
    user.photo.storage.delete(previous)
    return user


def photo_url_for(user):
    """The AUTH-GATED serve URL for a user's photo, or ``None`` when there is no photo.

    NEVER a storage path: there is no public MEDIA_URL route (base.py says so and means it), and
    the only reader is ``UserPhotoView``, which checks that the requester shares a trip with this
    account. Every serializer that exposes a photo goes through this one function so that gate
    cannot be routed around by a new endpoint that builds its own URL.

    The ``?v=`` suffix is cache-busting, taken from the random stored filename: the URL is keyed
    on the USER id (stable, and the only thing a Person row knows), so without it a replaced photo
    would keep showing the old bytes out of the HTTP cache for as long as the browser felt like
    it. It is not a secret and is not checked on read — it exists to change.
    """
    # ``user`` may be None (a Person whose account row was deleted — the FK is SET_NULL), and an
    # empty FileField is falsy, so both "no account" and "no photo" answer the same way.
    photo = getattr(user, "photo", None)
    if not photo:
        return None
    stem = photo.name.rsplit("/", 1)[-1].rsplit(".", 1)[0]
    return f"{reverse('user-photo', args=[user.pk])}?v={stem[-12:]}"


def revoke_all_sessions(user) -> int:
    """Blacklist every outstanding refresh token for ``user``. Returns how many were newly killed.

    THE UNIT IS THE REFRESH TOKEN, not "the session", because that is the only thing the server
    actually holds. ``OutstandingToken`` is written on every login and every rotation (SimpleJWT's
    ``token_blacklist`` app, which this project already installs for real logout), so the set below
    is every credential that could still MINT access for this account — across phones, laptops and
    the Telegram in-app browser alike.

    Already-blacklisted rows are counted out rather than re-inserted: ``ROTATE_REFRESH_TOKENS`` +
    ``BLACKLIST_AFTER_ROTATION`` mean a busy account accumulates dozens of spent tokens, and a
    return value of "47 sessions ended" for one phone and one laptop would be a number that
    frightens without informing.

    EXPIRED ROWS ARE SKIPPED for the same reason — they cannot mint anything, so blacklisting them
    is bookkeeping, not security, and it would inflate the count with tokens that died on their own.

    NOT AUDITED, consistent with the rest of this module: ``AuditLogEntry`` is TRIP-scoped (its
    ``trip`` FK is non-null) and this is an account-level act with no trip in sight.
    """
    from django.utils import timezone
    from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken

    revoked = 0
    live = OutstandingToken.objects.filter(user=user, expires_at__gt=timezone.now())
    for token in live.iterator():
        _, created = BlacklistedToken.objects.get_or_create(token=token)
        if created:
            revoked += 1
    return revoked
