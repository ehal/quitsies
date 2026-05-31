"""Custom email-login User.

``AbstractBaseUser`` + ``PermissionsMixin`` with email as the unique identifier and
no username (Pattern 1). ``AUTH_USER_MODEL = "accounts.User"`` is set in settings and
this model owns accounts' ``0001_initial`` migration so the custom user is never set
late (Pitfall 2 / T-02-03). Password hashing is delegated to Django's ``set_password``
via the UserManager — no plaintext is ever stored (T-02-02).
"""

from django.contrib.auth.models import AbstractBaseUser, PermissionsMixin
from django.db import models

from .managers import UserManager


class User(AbstractBaseUser, PermissionsMixin):
    email = models.EmailField(unique=True)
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
