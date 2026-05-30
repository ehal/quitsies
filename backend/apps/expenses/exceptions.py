"""Global DRF exception handler — maps the engine's typed rejection to HTTP 400.

In Phase 3 the pure ``domain/`` engine raises ``DomainValidationError`` from the SERVICE
(not from a serializer), so the Phase-2 per-serializer ``try/except`` (trips/serializers.py)
cannot catch it. This GLOBAL handler catches ``DomainValidationError`` wherever it surfaces —
the split/netting engine, the audit primitives' ``REASON_REQUIRED`` /
``AUDIT_ACTOR_REASON_REQUIRED``, and overlay reconstruction's ``OVERLAY_DUPLICATE_PERSON`` —
and maps the stable ``.code`` directly to a ``{code, detail}`` 400 body (never string-match).

Everything else delegates to the DRF default handler, so a non-domain error is NOT turned
into a 400 and no raw stack trace leaks to the client (ASVS V7 — T-03-01). Wired in
``REST_FRAMEWORK["EXCEPTION_HANDLER"]``.
"""

from rest_framework import status as http_status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_default_handler

from domain.errors import DomainValidationError


def custom_exception_handler(exc, context):
    if isinstance(exc, DomainValidationError):
        return Response(
            {"code": exc.code, "detail": str(exc)},
            status=http_status.HTTP_400_BAD_REQUEST,
        )
    return drf_default_handler(exc, context)  # everything else -> DRF default
