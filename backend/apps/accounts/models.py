"""Custom email-login User.

``AbstractBaseUser`` + ``PermissionsMixin`` with email as the unique identifier and
no username (Pattern 1). ``AUTH_USER_MODEL = "accounts.User"`` is set in settings and
this model owns accounts' ``0001_initial`` migration so the custom user is never set
late (Pitfall 2 / T-02-03). Password hashing is delegated to Django's ``set_password``
via the UserManager — no plaintext is ever stored (T-02-02).
"""

from django.contrib.auth.models import AbstractBaseUser, PermissionsMixin
from django.core.files.storage import storages
from django.db import models

from .managers import UserManager


def _avatar_storage():
    """The ``avatars`` storage alias, as a callable — for the MIGRATION, not for tests.

    ``FileField.__init__`` invokes a callable storage ONCE, at field definition, and keeps the
    resulting instance (Django 5.2, ``db/models/fields/files.py``); it holds the callable only for
    ``deconstruct()``. So the real payoff is that the migration serialises
    ``apps.accounts.models._avatar_storage`` rather than a frozen FileSystemStorage bound to
    whatever ``AVATARS_ROOT`` happened to be on the machine that generated it — the storage
    backend stays a settings-only swap (S3 later), exactly as ``STORAGES`` intends.

    What it does NOT do is make ``@override_settings(STORAGES=...)`` reach this field: the field
    resolved its storage at import, long before any test ran. Tests that must not touch the disk
    therefore swap the FIELD's storage directly — see the ``_isolated_avatar_storage`` fixture in
    tests/backend/test_profile_photo_api.py. ``apps.expenses.models._receipt_storage`` now says the
    same thing on its own field, and every receipt test patches it that way, so the receipt suite is
    hermetic too — an older version of this paragraph accused it of writing real bytes into
    ``backend/media/receipts``, which stopped being true when that fixture landed.
    """
    return storages["avatars"]


class User(AbstractBaseUser, PermissionsMixin):
    email = models.EmailField(unique=True)
    #: How the person wants to be called (Ф4 — the profile screen's «Имя»). Blank by default because
    #: registration is email-only (allauth ``ACCOUNT_SIGNUP_FIELDS``) and back-filling a name from
    #: the local-part would be inventing one. Every read surface falls back to the e-mail, so an
    #: empty value is a valid, permanent state — never a migration to "fix" later.
    #: NOT the same thing as ``Person.display_name``: that is who a participant is IN ONE TRIP and
    #: is set by whoever built the roster; this is the account holder naming themselves.
    display_name = models.CharField(max_length=120, blank=True, default="")
    #: The profile photo (Ф4). Private storage + an auth-gated serve view, exactly like a receipt:
    #: there is no public MEDIA_URL route, so the only read path is ``UserPhotoView``, which checks
    #: that the viewer shares a trip with this account. Blank == no photo (the avatar falls back to
    #: the Ф1 duet). The stored bytes are always a server-re-encoded 512x512 JPEG — see
    #: ``services.sanitize_avatar``; the client's own crop is a preview, never the guarantee.
    photo = models.FileField(
        storage=_avatar_storage, upload_to="", blank=True, default=""
    )
    is_active = models.BooleanField(default=True)
    is_staff = models.BooleanField(default=False)
    date_joined = models.DateTimeField(auto_now_add=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []  # email is USERNAME_FIELD, so it is implicitly required

    def save(self, *args, **kwargs):
        # AUTH-4: lowercase the WHOLE email before persisting. The DB unique constraint is
        # case-sensitive, but registration/login compare case-insensitively (allauth), so storing
        # "User@x.com" and "user@x.com" as distinct rows is a latent duplicate-account / login-
        # ambiguity hole. ``normalize_email`` only lowercases the domain — lowercase the full
        # address here so every persistence path (manager, allauth adapter, admin) is consistent.
        if self.email:
            self.email = self.email.lower()
        super().save(*args, **kwargs)

    def __str__(self):
        return self.email
