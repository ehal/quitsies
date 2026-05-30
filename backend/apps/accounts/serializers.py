"""Email-only auth serializers (02-02).

These classes are referenced by the verified ``REST_AUTH`` block in
``config/settings/base.py`` (set in 02-01):

    REST_AUTH = {
        ...
        "REGISTER_SERIALIZER": "apps.accounts.serializers.RegisterSerializer",
        "USER_DETAILS_SERIALIZER": "apps.accounts.serializers.UserDetailsSerializer",
    }

``RegisterSerializer`` subclasses dj-rest-auth's allauth-backed registration serializer
and strips ``username`` so the signup surface is ``email`` / ``password1`` / ``password2``
only — matching ``ACCOUNT_SIGNUP_FIELDS = ["email*", "password1*", "password2*"]``. We do
NOT hand-roll registration: allauth still owns email normalization, duplicate detection,
and password validation (RESEARCH "Don't Hand-Roll").

``UserDetailsSerializer`` is a plain ``ModelSerializer`` on the custom email ``User`` with
an explicit ``fields`` list (``id``, ``email``) — never ``fields = "__all__"`` (mass-assignment
guard, T-02-09 / RESEARCH Security Domain V5).
"""

from django.contrib.auth import get_user_model
from dj_rest_auth.registration.serializers import (
    RegisterSerializer as BaseRegisterSerializer,
)
from rest_framework import serializers

User = get_user_model()


class RegisterSerializer(BaseRegisterSerializer):
    """Email-only registration: no ``username`` field is accepted or required.

    The base serializer declares a ``username`` field at class level (required driven by
    allauth's ``SIGNUP_FIELDS``) and references it in ``get_cleaned_data``. We remove the
    field entirely and drop it from the cleaned data so the email-only User (which has no
    username column) is created cleanly by allauth's adapter.
    """

    # Remove the inherited ``username`` field so it is neither accepted nor advertised.
    username = None

    def validate_email(self, email):
        """Reject duplicate emails with a clean 400 (T-02-05).

        The base ``validate_email`` only rejects a *verified* duplicate
        (``EmailAddress.objects.is_verified``). With ``ACCOUNT_EMAIL_VERIFICATION="none"``
        no address is ever marked verified, so a second signup would slip past validation
        and hit the DB ``UNIQUE`` constraint as an uncaught ``IntegrityError`` (HTTP 500).
        We first normalize via the base (allauth ``clean_email``), then explicitly reject
        any email already attached to a User so the duplicate is a 400, not a 500.
        """
        email = super().validate_email(email)
        if email and User.objects.filter(email__iexact=email).exists():
            raise serializers.ValidationError(
                "A user is already registered with this e-mail address.",
            )
        return email

    def get_cleaned_data(self):
        # Base returns {"username": ..., "password1": ..., "email": ...}; drop username so
        # allauth's save_user does not try to set a non-existent field on the User.
        return {
            "email": self.validated_data.get("email", ""),
            "password1": self.validated_data.get("password1", ""),
        }


class UserDetailsSerializer(serializers.ModelSerializer):
    """The authenticated user's representation (``/api/auth/user/``).

    Explicit ``fields`` only — never ``__all__`` — so writable surface cannot leak
    privilege fields (e.g. ``is_staff``/``is_superuser``) via mass assignment.
    """

    class Meta:
        model = User
        fields = ["id", "email"]
        read_only_fields = ["id", "email"]
