"""pytest-django fixtures for the backend suite.

``api_client`` is a bare DRF APIClient; ``user`` creates a real User via UserFactory;
``authenticated_client`` is force-authenticated as ``user`` (the real cookie-login path
is exercised in 02-02). DB-touching fixtures depend on pytest-django's ``db`` fixture.
"""

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from tests.backend.factories import UserFactory


@pytest.fixture(autouse=True)
def _reset_throttle_cache():
    """Clear the (LocMemCache-backed) DRF throttle history between tests (CONFIG-INFRA-1).

    Throttle counters live in the default cache and persist across tests within a process run, so
    without this the per-IP auth-endpoint scopes would accumulate across the suite and spuriously
    429 later tests. Clearing before each test gives every test a fresh throttle budget.
    """
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def api_client():
    """A bare DRF test client (unauthenticated)."""
    return APIClient()


@pytest.fixture
def user(db):
    """A persisted User with password ``"pw"`` (see UserFactory)."""
    return UserFactory()


@pytest.fixture
def authenticated_client(api_client, user):
    """An APIClient force-authenticated as ``user``.

    Force-auth bypasses the cookie-JWT flow (validated separately in 02-02); it is the
    standard way to test authorization/queryset-scoping without re-issuing tokens.
    """
    api_client.force_authenticate(user=user)
    return api_client
