"""Trip-scoped queryset mixin — the IDOR defense.

DRF object permissions are NOT applied to list endpoints (verified DRF behavior,
Pitfall 3/10), so scoping ``get_queryset()`` by trip membership is the only correct
enforcement point for list views. A non-member therefore gets an empty list on a list
endpoint and a 404 on a detail endpoint — never another trip's data. Pair this mixin
with :class:`apps.common.permissions.IsTripMember` on every domain viewset (AUTH-04 /
TRIP-04). The concrete wiring against the Trip/Membership models (02-03) is exercised
in 02-04's isolation tests.

Also hosts :class:`SoftDeleteDestroyMixin` — the shared "DELETE means audited soft-delete"
override every trip-scoped ``ModelViewSet`` mixes in (Trip, Person, Category) — together with the
two pieces that make that DELETE *documentable*: :class:`AuditReasonSerializer` (the ``{reason}``
body every audited delete/restore requires) and :class:`AuditedDeleteAutoSchema` (the schema class
that lets a DELETE operation carry a request body at all).
"""

from drf_spectacular.openapi import AutoSchema
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework import status as http_status
from rest_framework.response import Response

from apps.audit.services import disable


class AuditReasonSerializer(serializers.Serializer):
    """The body EVERY audited soft-delete and restore requires: one non-blank ``reason``.

    SCHEMA ONLY — like ``BookingSummarySerializer`` next door, this class is never instantiated to
    validate anything. The views read ``request.data.get("reason", "")`` and hand it to the audit
    primitive, which raises ``REASON_REQUIRED`` / ``AUDIT_ACTOR_REASON_REQUIRED`` on a blank one;
    routing the field through a serializer here would change that stable ``{code, detail}`` 400
    into a DRF field-error envelope for every existing client. So this describes the contract, it
    does not enforce it — and the test next to it
    (``test_the_documented_delete_body_is_the_one_the_server_actually_enforces``) is what keeps
    the description and the enforcement in step.

    Why it matters: CLAUDE.md calls the generated document the contract THREE surfaces read, and a
    generated client's ``delete(id)`` has nowhere to put a reason it was never told about — so the
    one operation that exists to correct wrongly recorded money answers it 400 forever.
    """

    reason = serializers.CharField(
        max_length=500,
        help_text=(
            "Why the row is being disabled/restored. REQUIRED and non-blank: a blank or absent "
            "reason is a 400 with code REASON_REQUIRED (AUDIT_ACTOR_REASON_REQUIRED on restore). "
            "It is stored on the append-only audit entry together with the actor."
        ),
    )


class AuditedDeleteAutoSchema(AutoSchema):
    """An ``AutoSchema`` that will document a DELETE's request body. Nothing else changes.

    drf-spectacular refuses one outright — ``_get_request_body`` opens with "only unsafe methods
    can have a body" and returns ``None`` for anything that is not PUT/PATCH/POST — so an
    ``@extend_schema(request=AuditReasonSerializer)`` on a ``destroy`` is accepted, generates no
    complaint, and is then silently dropped from the document. That is how ten DELETE operations
    came to document no body while every one of them 400s without ``{"reason": ...}``, and why two
    sibling views concluded in a comment that "OpenAPI has no slot for a DELETE body". OpenAPI has
    a slot; the generator declined to fill it.

    The caveat, stated honestly because the document is a contract: OAS 3.0.3 (what this project
    emits) says a ``requestBody`` on a method whose body RFC 7231 leaves undefined — DELETE is one
    — *shall be ignored by consumers*, and OAS 3.1 lifts that. So this is a best-effort
    declaration: Swagger UI and the mainstream client generators do render and send it, a strict
    3.0 consumer may not. Documenting the body a client MUST send strictly dominates documenting
    nothing at all, and if the project ever moves to ``OAS_VERSION: 3.1.0`` this stops being
    best-effort — no route has to change for that to happen.

    Applied per view (``schema = AuditedDeleteAutoSchema()``) rather than as
    ``DEFAULT_SCHEMA_CLASS``, so the exception is visible exactly where it is taken. Combining it
    with ``@extend_schema`` on the method is safe: the generator re-arranges the class hierarchy
    when a view carries a custom schema class (``SchemaGenerator.create_view``), so the decorator's
    ``request=`` and this override both survive.

    NARROW ON PURPOSE — it lifts the guard ONLY for an :class:`AuditReasonSerializer` body. An
    un-annotated method inherits the viewset's ``serializer_class``, so a blanket lift would make
    the next DELETE added to one of these viewsets document the ROW serializer as its request body:
    the very defect this class exists to repair, re-introduced by a route that simply forgot to
    say anything. A DELETE that needs some other body is a deliberate decision, and whoever takes
    it can widen this check and say why.
    """

    def _get_request_body(self, direction="request"):
        if self.method != "DELETE":
            return super()._get_request_body(direction)
        declared = self.get_request_serializer()
        declared = declared if isinstance(declared, type) else type(declared)
        if not (
            isinstance(declared, type) and issubclass(declared, AuditReasonSerializer)
        ):
            return None
        # Borrow POST's body-building path for the one method the guard excludes. ``self.method``
        # is a plain per-operation attribute the generator sets before each call, and it is
        # restored immediately — nothing downstream of this call reads it.
        self.method = "POST"
        try:
            return super()._get_request_body(direction)
        finally:
            self.method = "DELETE"


class TripScopedQuerysetMixin:
    """Scope a DRF viewset's queryset to trips the requesting user is a member of.

    ``trip_lookup`` is the ORM path from the model to the membership's user. It defaults
    to ``"trip__memberships__user"`` for trip-child models (Person, Category, ...) and is
    overridden to ``"memberships__user"`` on the Trip viewset itself.
    """

    trip_lookup = "trip__memberships__user"

    def get_queryset(self):
        qs = super().get_queryset()
        return qs.filter(**{self.trip_lookup: self.request.user}).distinct()


class SoftDeleteDestroyMixin:
    """Route a viewset's DELETE through the audited soft-delete primitive, never a hard delete.

    A plain ``ModelViewSet`` wires DELETE to ``DestroyModelMixin`` -> ``instance.delete()``, a true
    row removal — violating the project's "soft-delete only; every disable writes an append-only
    AuditLogEntry with actor + required reason" rule (TRIP-1). This override flips ``status`` ->
    disabled and writes the disable audit row via :func:`apps.audit.services.disable`, returning
    204. A blank reason raises ``REASON_REQUIRED`` -> 400 via the global handler. An
    already-disabled row is hidden by the active-only scoped queryset, so a re-DELETE simply 404s.

    Lives in ``common`` because three viewsets need it (Trip, Person, Category) across two apps —
    an ``apps.expenses`` viewset importing a private mixin out of ``apps.trips.views`` would be a
    view-layer cross-app dependency for no reason.

    The ``schema`` attribute rides along for the same reason the override does: the required
    ``{reason}`` body is a property of THIS delete, so all three viewsets inherit both the
    behaviour and its documentation from one place. It affects the generated document only.
    """

    schema = AuditedDeleteAutoSchema()

    def perform_destroy(self, instance):
        disable(
            instance,
            actor=self.request.user,
            reason=self.request.data.get("reason", ""),
        )

    @extend_schema(request=AuditReasonSerializer, responses={204: None})
    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        self.perform_destroy(instance)  # REASON_REQUIRED propagates -> 400 (global handler)
        return Response(status=http_status.HTTP_204_NO_CONTENT)
