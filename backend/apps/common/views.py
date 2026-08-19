"""Operational endpoints — infrastructure, not trip domain.

``GET /api/healthz/`` is the liveness+readiness probe consumed by two independent watchers:

  * the ``web`` container healthcheck in ``docker-compose.prod.yml`` — ``restart: unless-stopped``
    only reacts to a process EXIT, so without a healthcheck a gunicorn worker wedged on a dead
    DB connection stays "running" and the site is down for the rest of the trip;
  * the external uptime monitor, which is the only thing that can report a dead HOST.

Pointing either watcher at ``/`` would be theatre: nginx serves the SPA shell straight off disk
and stays 200 while Postgres is gone. This probe therefore touches the database.

It is the ONLY unauthenticated route in the API surface, so it is deliberately austere: no
version, no settings, no counts, no trip data — one word about the process and one about the DB.
Authentication is disabled outright (an expired/garbage ``tbp-access`` cookie must not turn the
probe into a 401) and throttling is removed (a monitor polling every 30s must never be the
request that exhausts an anon bucket).
"""

import logging

from django.db import connection
from django.utils.decorators import method_decorator
from django.views.decorators.cache import never_cache
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import status as http_status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

logger = logging.getLogger(__name__)


@method_decorator(never_cache, name="dispatch")
class HealthzView(APIView):
    """``GET /api/healthz/`` — 200 when this worker can reach Postgres, 503 when it cannot.

    ``never_cache`` matters because the response travels through two proxies (nginx, Caddy); a
    cached 200 would keep reporting health after the database died.

    The 503 branch logs at ERROR *before* returning: with the explicit stderr LOGGING config in
    ``config.settings.base`` that line is the operator's only breadcrumb for why the container
    started failing its healthcheck at 03:00 while nobody was watching.
    """

    authentication_classes: list = []
    permission_classes = [AllowAny]
    throttle_classes: list = []

    @extend_schema(
        summary="Liveness + database readiness probe",
        auth=[],
        responses={
            200: OpenApiTypes.OBJECT,
            503: OpenApiTypes.OBJECT,
        },
    )
    def get(self, request):
        try:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1")
                cursor.fetchone()
        except Exception:  # noqa: BLE001 — any driver/connection failure is "not ready"
            # exc_info so the driver error itself (not just "unavailable") reaches the log.
            logger.exception("healthz: database probe failed")
            return Response(
                {"status": "error", "database": "unavailable"},
                status=http_status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({"status": "ok", "database": "ok"})
