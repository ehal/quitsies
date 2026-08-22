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

# --------------------------------------------------------------------------- #
# Ф6 — the two WRITE-SURFACE coherence codes, raised by ``serializers.py``.
#
# Every other service guard code is defined in ``services.py`` beside the function that raises it.
# These two cannot be: the serializer raises them, and ``services.py`` already imports
# ``serializers.ReceiptReadSerializer`` at module scope, so ``serializers -> services`` would close
# an import cycle. This module is the natural third place — it is what the codes are FOR (the global
# handler below turns any ``DomainValidationError`` into its ``{code, detail}`` 400) and it imports
# nothing from either side.
# --------------------------------------------------------------------------- #

#: a ``booking`` block arrived for a category whose ``kind`` is "plain". The prepayment pattern
#: changes what the expense's ``total`` MEANS — it stops being "the bill" and becomes "what has been
#: paid so far" — so accepting one silently on a food bill would leave a €50 dinner whose card claims
#: €190 is still owed on it. Mirrors the alcohol coherence guard (Pitfall 4b). -> HTTP 400.
BOOKING_NOT_ALLOWED = "BOOKING_NOT_ALLOWED"

#: stay fields (check-in/out, address, listing, deposit) arrived for a category whose ``kind`` is not
#: "stay". Same class of guard: an excursion with a check-out date renders «6 ночей» on a boat trip.
#: -> HTTP 400.
STAY_NOT_ALLOWED = "STAY_NOT_ALLOWED"


def custom_exception_handler(exc, context):
    if isinstance(exc, DomainValidationError):
        return Response(
            {"code": exc.code, "detail": str(exc)},
            status=http_status.HTTP_400_BAD_REQUEST,
        )
    return drf_default_handler(exc, context)  # everything else -> DRF default
