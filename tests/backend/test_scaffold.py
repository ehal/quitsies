"""Wave-0 scaffold gates.

These prove the structural spine is sound before any concrete domain models exist:
settings load with the custom user, the User hashes passwords on the email-login path,
the soft-delete default manager filters to active rows, and the import-linter domain
purity contract still holds after backend/ was added.
"""

import subprocess
import sys
from unittest import mock

import pytest
from django.conf import settings
from django.contrib.auth import get_user_model

from apps.common.managers import ACTIVE_STATUS, SoftDeleteManager
from apps.common.mixins import TripScopedQuerysetMixin  # noqa: F401  (import smoke)
from apps.common.models import SoftDeleteModel
from apps.common.permissions import IsTripMember  # noqa: F401  (import smoke)

User = get_user_model()


def test_settings_load():
    """The custom email user is the configured AUTH_USER_MODEL."""
    assert settings.AUTH_USER_MODEL == "accounts.User"


def test_user_model_email_login(db):
    """create_user hashes the password and the model is email-only (no username)."""
    user = User.objects.create_user(email="Alice@Example.com", password="s3cret-pw")

    assert User.USERNAME_FIELD == "email"
    assert not hasattr(user, "username")
    # Email normalized to FULL lowercase by User.save (AUTH-4 — the DB unique constraint is
    # case-sensitive but registration/login compare case-insensitively, so the whole address is
    # lowercased to make the constraint effectively case-insensitive — not just the domain).
    assert user.email == "alice@example.com"
    # Password is hashed, not stored plaintext (T-02-02).
    assert user.password != "s3cret-pw"
    assert user.check_password("s3cret-pw") is True


def test_default_manager_hides_disabled():
    """SoftDeleteManager.get_queryset filters to active rows; the active literal is the
    single source of truth shared with SoftDeleteModel.Status.ACTIVE.

    A concrete soft-delete model (Person/Trip) lands in 02-03; the full behavioral test
    runs there. In Wave 0 we assert the manager filters on status=active and that the
    two model managers are configured as designed.
    """
    # The manager's active-status literal matches the model's enum value.
    assert ACTIVE_STATUS == SoftDeleteModel.Status.ACTIVE.value == "active"

    # get_queryset() filters the base queryset to active rows.
    manager = SoftDeleteManager()
    base_qs = mock.Mock()
    with mock.patch.object(
        SoftDeleteManager, "get_queryset", wraps=manager.get_queryset
    ):
        with mock.patch(
            "django.db.models.Manager.get_queryset", return_value=base_qs
        ):
            manager.get_queryset()
    base_qs.filter.assert_called_once_with(status="active")

    # SoftDeleteModel is abstract with the dual-manager contract. Managers are not
    # attribute-accessible on an abstract model, so inspect the declared local managers.
    assert SoftDeleteModel._meta.abstract is True
    managers = {m.name: m for m in SoftDeleteModel._meta.local_managers}
    assert isinstance(managers["objects"], SoftDeleteManager)  # active-only default
    assert type(managers["all_objects"]).__name__ == "Manager"  # escape hatch (all rows)


def test_user_factory_sets_known_password(db):
    """UserFactory produces a user whose check_password('pw') is True (login tests, 02-02)."""
    from tests.backend.factories import UserFactory

    user = UserFactory()
    assert user.check_password("pw") is True


@pytest.mark.parametrize("deprecated", [
    "ACCOUNT_AUTHENTICATION_METHOD",
    "ACCOUNT_EMAIL_REQUIRED",
    "ACCOUNT_USERNAME_REQUIRED",
])
def test_no_deprecated_allauth_settings(deprecated):
    """allauth 65.x deprecated keys must not be configured (Pitfall 1)."""
    assert not hasattr(settings, deprecated)


def test_importlinter_domain_purity_kept():
    """The canonical phase gate: domain purity contract still KEPT after backend/ exists.

    Run import-linter via its CLI callable in a subprocess (console scripts are not on
    PATH in this environment). Exit 0 == all contracts kept.

    NOTE (Phase 3): ``.importlinter`` now also roots the ``apps`` package (the
    single-engine-importer contract spans ``apps.expenses.*``), which lives under
    ``backend/``. The child must therefore have ``backend/`` on its import path
    (``sys.path.insert(0, "backend")``) — mirroring pytest's ``pythonpath = ["backend"]`` and
    ``manage.py``. Without it the linter cannot find the ``apps`` root package.
    """
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; sys.path.insert(0, 'backend'); "
            "from importlinter.cli import lint_imports; sys.exit(lint_imports())",
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, (
        f"import-linter reported a broken contract:\n{result.stdout}\n{result.stderr}"
    )
    assert "domain purity KEPT" in result.stdout
