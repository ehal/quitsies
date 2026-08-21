"""Expense serializers — the flat composite WRITE + the READ serializer (+ status flag).

The validation split is LOCKED (03-RESEARCH lines 416-418):

  * the SERIALIZER (here) checks SHAPE/TYPES + SAME-TRIP ids (the CR-01 cross-trip-reference
    class, the highest-value new threat T-03-12) + ALCOHOL COHERENCE (alcohol lines require a
    category that ``supports_alcohol`` — Pitfall 4b, a clean 400 rather than a silent engine
    drop);
  * the ENGINE (via ``apps.expenses.services``) checks the ARITHMETIC (Σpayments==total,
    alcohol-with-no-drinker, no-participants, negative-total, …) and surfaces it as a
    ``400 {code, detail}`` through the Plan-01 global handler.

So this module deliberately carries NO arithmetic guard (no ``sum(``, no ``Σ``, no
``PAYMENTS_SUM``) — duplicating the engine's arithmetic here would create two sources of
truth that drift (CLAUDE.md "Duplicating split/netting logic").

WRITE is a plain ``serializers.Serializer`` (NOT ``ModelSerializer``, NOT writable-nested —
Pattern 6): a single flat composite payload the view hands straight to ``create_expense`` /
``edit_expense`` as ``**validated_data``. READ is a ``ModelSerializer`` with EXPLICIT
``fields`` (never ``__all__`` — T-02-19 mass-assignment guard); ``trip`` / ``created_by`` /
``status`` are server-set and therefore read-only. Money serializes as STRINGS on the wire
automatically via ``COERCE_DECIMAL_TO_STRING = True`` (base.py) — never hand-``str()``.
"""

from django.urls import reverse
from rest_framework import serializers

from apps.common.constants import ALLOWED_CURRENCIES
from apps.trips.models import Category
from domain.errors import (
    NEGATIVE_TOTAL,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PERSONAL_ITEM_NOT_POSITIVE,
    DomainValidationError,
)

from .models import Expense, ReceiptPhoto, Settlement


# --------------------------------------------------------------------------- #
# Nested composite fields (plain Serializers — shape/type only).
# --------------------------------------------------------------------------- #
class _ParticipationField(serializers.Serializer):
    """One participation row: ``person`` ate and/or drank (independent — FOOD-01/02)."""

    person = serializers.IntegerField()
    ate = serializers.BooleanField(default=True)
    drank = serializers.BooleanField(default=False)


class _AlcoholLineField(serializers.Serializer):
    """One alcohol line: by ``volume`` (litres) or by ``item`` (count) — FOOD-03.

    ``qty`` carries ``decimal_places=4`` for by-volume litres; the engine resolves the
    component (the by-item whole-number check is the ENGINE's — ALCOHOL_LINE_INVALID).
    """

    kind = serializers.ChoiceField(choices=["volume", "item"])
    unit_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    qty = serializers.DecimalField(max_digits=12, decimal_places=4)


class _PaymentField(serializers.Serializer):
    """One payer's contribution (1..N per expense — PAY-01/PAY-02)."""

    payer = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)

    def validate_amount(self, value):
        """Reject a NEGATIVE payment amount at the HTTP boundary (CR-01), mirroring the
        ``ExpenseWriteSerializer.validate_total`` guard.

        ``amount < 0`` is a pure FIELD-domain / data-quality guard, NOT engine arithmetic that
        needs resolved components — so the serializer is the right layer. Without it a negative
        amount would persist FIRST in ``_create_expense_atomic`` (persist-then-validate) and trip
        the model's ``ck_payment_amount_nonneg`` DB CHECK during ``Payment.objects.create()``,
        surfacing as an unhandled 500 + stack-trace leak (T-03-01) BEFORE the engine's own
        ``PAYMENT_AMOUNT_NOT_POSITIVE`` guard (``split.py``) could run — and the SAME hole exists
        on the edit path (``edit_expense`` also persists children before re-validating, WR-03).
        Raising ``DomainValidationError(PAYMENT_AMOUNT_NOT_POSITIVE)`` here yields the SAME uniform
        ``{code, detail}`` 400 the engine path produces (the global handler catches it from
        ``is_valid(raise_exception=True)``), so the rejection matrix's ``code`` assertion stays
        uniform. We guard only ``< 0`` (the DB-CHECK window): a ZERO line and a sum-mismatch are
        still the ENGINE's to reject (``PAYMENT_AMOUNT_NOT_POSITIVE`` / ``PAYMENTS_SUM_MISMATCH``),
        which keeps the validation split intact (no arithmetic duplication) while making the engine
        code the single uniform answer for a non-positive amount. This is defense-in-depth
        (serializer 400 / DB CHECK / engine guard all reject a negative amount).
        """
        if value < 0:
            raise DomainValidationError(
                PAYMENT_AMOUNT_NOT_POSITIVE,
                "each payment amount must be > 0",
            )
        return value


class _PersonalItemField(serializers.Serializer):
    """One participant's own dish on a shared bill (Ф2 «Отдельные блюда»).

    ``person`` names the OWNER — the wire key mirrors ``_ParticipationField.person`` rather than
    the brief's prose "member_id", so the whole composite payload keeps ONE name for a person id
    (participations use ``person``, payments use ``payer`` because a payer is a different role).

    ``title`` is DISPLAY-ONLY (decision D1) and exists on this boundary + the ORM row only: the
    engine DTO ``domain.PersonalItemInput`` carries ``person_id`` + ``amount_minor`` and nothing
    else, so a label can never perturb a split. Optional and blank-able — «Отдельно: Юля» is a
    placeholder the user may erase.

    This field carries NO arithmetic. ``personal + alcohol <= total`` is the ENGINE's
    ``PERSONAL_EXCEEDS_TOTAL``, and an owner with no participation row is the engine's
    ``PERSONAL_ITEM_UNKNOWN_PERSON`` — duplicating either here would create exactly the two
    sources of truth this module's docstring forbids.
    """

    person = serializers.IntegerField()
    title = serializers.CharField(
        max_length=120, required=False, allow_blank=True, default="", trim_whitespace=True
    )
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)

    def validate_amount(self, value):
        """Reject a NEGATIVE dish amount at the HTTP boundary — mirrors ``_PaymentField``.

        Exactly the same hole as the payment one: ``_create_expense_atomic`` persists the child
        rows BEFORE the engine call (persist-then-validate under ``atomic()``), so a negative
        amount would trip the model's ``ck_personalitem_amount_nonneg`` DB CHECK during
        ``PersonalItem.objects.create()`` and surface as an unhandled ``IntegrityError`` -> 500 +
        stack-trace leak (T-03-01), BEFORE the engine's own ``PERSONAL_ITEM_NOT_POSITIVE`` could
        run — and the SAME hole exists on the edit path (``edit_expense`` also persists children
        before re-validating, WR-03). Raising ``DomainValidationError`` with the ENGINE's code
        keeps the rejection matrix uniform: a client sees ``PERSONAL_ITEM_NOT_POSITIVE`` whether
        the amount was negative (caught here) or zero (caught by the engine — the DB CHECK is
        ``>= 0``, so a zero dish INSERTs happily and only the engine rejects it).
        """
        if value < 0:
            raise DomainValidationError(
                PERSONAL_ITEM_NOT_POSITIVE,
                "each dish amount must be > 0",
            )
        return value


# --------------------------------------------------------------------------- #
# Composite WRITE serializer (create + edit) — the guided flat payload (EXP-01).
# --------------------------------------------------------------------------- #
class ExpenseWriteSerializer(serializers.Serializer):
    """Validate the guided composite expense payload (shape/types + same-trip + coherence).

    The view supplies the membership-scoped trip via ``context["trip"]`` (mirroring
    ``PersonViewSet.get_serializer_context``); ``validate()`` asserts every ``category`` /
    ``participations[].person`` / ``payments[].payer`` / ``personal_items[].person`` id belongs
    to THAT trip (the CR-01 same-trip guard) and that alcohol lines are only present when the
    category supports them.
    ``validated_data`` (nested lists of plain dicts + Decimals) is handed straight to the
    ``create_expense`` / ``edit_expense`` service as ``**validated_data``.
    """

    category = serializers.IntegerField()
    date = serializers.DateField()
    total = serializers.DecimalField(max_digits=12, decimal_places=2)
    # UX-08 — the bill's short human label. Optional, so every existing client keeps working;
    # trimmed rather than rejected when blank, because a nameless bill is a legitimate choice.
    title = serializers.CharField(
        max_length=120, required=False, allow_blank=True, default="", trim_whitespace=True
    )
    participations = _ParticipationField(many=True)
    alcohol = _AlcoholLineField(many=True, required=False, default=list)
    payments = _PaymentField(many=True)
    # Ф2 — optional, so every pre-Ф2 client keeps working unchanged: an omitted key validates to
    # ``[]``, which the service persists as no rows and the engine sees as the DTO's empty-tuple
    # default. The composite edit is a FULL replace, so an omitted key on PUT/PATCH means "this
    # bill has no dishes" — the same semantics ``alcohol`` already has.
    personal_items = _PersonalItemField(many=True, required=False, default=list)

    def validate_total(self, value):
        """Reject a negative total at the HTTP boundary with the engine's stable code.

        ``total < 0`` is a pure FIELD-domain / data-quality guard (the same class as the
        blank-name guard) — NOT engine arithmetic that needs resolved components — so the
        serializer is the right layer. Without it, a negative total would persist FIRST in
        ``create_expense`` (persist-then-validate) and trip the model's ``ck_expense_total_nonneg``
        DB CHECK, surfacing as an unhandled 500 + stack-trace leak (T-03-01) BEFORE the engine's
        own ``NEGATIVE_TOTAL`` guard could run. Raising ``DomainValidationError(NEGATIVE_TOTAL)``
        here yields the SAME uniform ``{code, detail}`` 400 the engine path produces (the global
        handler catches it from ``is_valid(raise_exception=True)``), keeping the rejection matrix's
        ``resp.json()["code"]`` assertion uniform. This is defense-in-depth (serializer 400 / DB
        CHECK / engine guard all enforce ``total >= 0``), not arithmetic duplication.
        """
        if value < 0:
            raise DomainValidationError(
                NEGATIVE_TOTAL,
                "expense total must be >= 0; model a refund as a separate entry, not a negative split",
            )
        return value

    def validate(self, attrs):
        """Non-arithmetic data-quality checks ONLY (the validation split is locked).

        1. SAME-TRIP ids (CR-01 / T-03-12): the ``category`` and every ``person``/``payer``/
           dish-owner id must belong to the scoped trip — a foreign id is a 400, never a
           cross-trip create. Mirrors how trips/serializers.py validates ``settled_by`` against
           the scoped trip.
        2. ALCOHOL COHERENCE (Pitfall 4b): if any ``alcohol`` line is present, the resolved
           category must ``supports_alcohol`` — else a clean 400 (not a silent engine drop).

        Arithmetic (Σpayments==total, alcohol>0 needs a drinker, alcohol+personal<=total, …) is
        the ENGINE's job and is deliberately NOT checked here. In particular there is NO sum over
        ``personal_items``: ``PERSONAL_EXCEEDS_TOTAL`` is the engine's, and re-deriving it here
        would be the two-sources-of-truth drift the module docstring forbids.

        Personal items are deliberately NOT gated on ``category.supports_alcohol`` either: a dish
        is honoured on EVERY category (decision D2), because a silently dropped dish makes money
        vanish from the split with no exception. The alcohol coherence check in 2 has no analogue.
        """
        trip = self.context["trip"]

        # --- 1. Same-trip id guards (CR-01). Query the scoped trip's own sets. ---
        valid_person_ids = set(trip.persons.values_list("id", flat=True))
        valid_category_ids = set(trip.categories.values_list("id", flat=True))

        if attrs["category"] not in valid_category_ids:
            raise serializers.ValidationError(
                {"category": "category does not belong to this trip."}
            )

        foreign_persons = [
            row["person"]
            for row in attrs["participations"]
            if row["person"] not in valid_person_ids
        ]
        if foreign_persons:
            raise serializers.ValidationError(
                {"participations": f"person(s) {foreign_persons} do not belong to this trip."}
            )

        foreign_payers = [
            row["payer"]
            for row in attrs["payments"]
            if row["payer"] not in valid_person_ids
        ]
        if foreign_payers:
            raise serializers.ValidationError(
                {"payments": f"payer(s) {foreign_payers} do not belong to this trip."}
            )

        # Ф2 — the SAME cross-trip guard for a dish owner. Without it a foreign person id reaches
        # ``PersonalItem.objects.create(person_id=...)`` and persists a cross-trip child row (the
        # T-03-12 class), and the engine's own ``PERSONAL_ITEM_UNKNOWN_PERSON`` would not catch it
        # cleanly for the caller — a foreign id is a 400 about the WRONG TRIP, not about a missing
        # participation row. Note this is the CROSS-TRIP check only: an in-trip person with no
        # participation row is deliberately left to the engine (``PERSONAL_ITEM_UNKNOWN_PERSON``),
        # because that is an arithmetic-shape question about THIS expense, not a data-quality one.
        foreign_dish_owners = [
            row["person"]
            for row in attrs.get("personal_items", [])
            if row["person"] not in valid_person_ids
        ]
        if foreign_dish_owners:
            raise serializers.ValidationError(
                {
                    "personal_items": (
                        f"person(s) {foreign_dish_owners} do not belong to this trip."
                    )
                }
            )

        # --- 2. Alcohol coherence (Pitfall 4b) — reject cleanly, never silently drop. ---
        if attrs.get("alcohol"):
            category = trip.categories.get(id=attrs["category"])
            if not category.supports_alcohol:
                raise serializers.ValidationError(
                    {"alcohol": "category does not support alcohol."}
                )

        return attrs


# --------------------------------------------------------------------------- #
# READ serializer — explicit fields, server-set fields read-only, status flagged.
# --------------------------------------------------------------------------- #
class ExpenseReadSerializer(serializers.ModelSerializer):
    """Serialize an Expense row for list/detail.

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19). This serializer is OUTPUT-ONLY (it drives
    list / detail / restore representations; the WRITE path is the bespoke composite
    ``ExpenseWriteSerializer`` + ``create_expense``/``edit_expense``), so ALL fields are read-only
    (IN-03): a future maintainer wiring this into a generic ``ModelViewSet.update`` must NOT be
    able to mutate ``category``/``date``/``total`` directly, bypassing the engine/audit path. A
    client must also never mass-assign ownership, undelete, or move an expense between trips.
    ``status`` is EXPOSED so the SPA flags a disabled row in the history feed (Pattern 7).
    ``total`` serializes as a STRING via ``COERCE_DECIMAL_TO_STRING = True`` (never hand-``str()``).

    ``payers`` (UX-11) is the ONE addition the history list needed: a row could not answer "who
    paid for this?" — the most common question while scrolling the feed — without opening the
    detail. It is a list of PERSON IDS (never names, never amounts): the client already resolves
    ids to display names everywhere else, and putting an amount on a list row would invite a
    client-side tally. Additive and always present, so a row created before the field existed
    still parses; an empty list simply means the row has no payment children.
    """

    payers = serializers.SerializerMethodField()

    class Meta:
        model = Expense
        fields = [
            "id",
            "trip",
            "category",
            "title",
            "date",
            "total",
            "status",
            "payers",
            "created_by",
            "created_at",
        ]
        # Output-only serializer -> every field read-only (IN-03 mass-assignment hardening).
        read_only_fields = fields

    def get_payers(self, obj):
        """The ids of the people who fronted this bill, ascending (deterministic order).

        Reads ``obj.payments`` — the related manager is the soft-delete-filtered default, so a
        tombstoned payment never surfaces. ``ExpenseViewSet`` prefetches this relation on the
        list action, so the feed stays one query for the payments rather than one per row.
        """
        return sorted({payment.payer_id for payment in obj.payments.all()})


# --------------------------------------------------------------------------- #
# Settlement serializer (create + history) — explicit fields, same-trip payer guard (CR-01).
# --------------------------------------------------------------------------- #
class SettlementSerializer(serializers.ModelSerializer):
    """Serialize + validate a Settlement ("from_payer paid to_payer amount").

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19). ``trip`` / ``status`` / ``created_by``
    are server-set and read-only (a client must not mass-assign ownership, undelete, or move a
    settlement between trips — T-03-21). ``status`` is EXPOSED so the SPA flags a disabled
    settlement in the history feed. ``amount`` serializes as a STRING via
    ``COERCE_DECIMAL_TO_STRING = True`` (base.py) — never hand-``str()``.

    THE SAME-TRIP GUARD (CR-01 / T-03-18): the view supplies the membership-scoped trip via
    ``context["trip"]`` (mirroring ``ExpenseViewSet``); ``validate()`` asserts both
    ``from_payer`` and ``to_payer`` belong to THAT trip and that they are DISTINCT — a cross-trip
    payer reference or a self-settlement is a clean 400, never a persisted bad row. (DRF
    ``PrimaryKeyRelatedField`` resolves the ids to ``Person`` instances first; the cross-trip
    membership of those instances is what we assert here.)
    """

    class Meta:
        model = Settlement
        # EXPLICIT fields — never "__all__" (T-02-19 mass-assignment guard).
        fields = ["id", "trip", "from_payer", "to_payer", "amount", "date", "status", "created_by", "created_at"]
        read_only_fields = ["id", "trip", "status", "created_by", "created_at"]

    def validate_amount(self, value):
        """Reject a NEGATIVE settlement amount at the HTTP boundary (CR-02).

        A settlement has NO engine validation whatsoever (it is folded post-engine in
        ``compute_trip_balances``), so the ``ck_settlement_amount_nonneg`` DB CHECK is the ONLY
        other line of defense — and it can ONLY express itself as an unhandled ``IntegrityError``
        -> 500 + stack-trace leak (T-03-01) when ``Settlement.objects.create(amount=...)`` runs in
        ``create_settlement``. This field-domain guard turns ``amount < 0`` into a clean 400 BEFORE
        any persist, mirroring the same-trip payer guards this serializer already does. (A negative
        transfer "A paid B -10" is also a malformed transfer that would invert the A2 fold sign if
        the CHECK were ever relaxed.) We reject ``< 0`` only — a zero settlement is a harmless no-op
        edge that contributes 0 to the fold, so it is not rejected here.
        """
        if value < 0:
            raise serializers.ValidationError("settlement amount must be >= 0.")
        return value

    def validate(self, attrs):
        """Same-trip ``from_payer``/``to_payer`` (CR-01) + ``from_payer != to_payer`` (T-03-18).

        Arithmetic (the amount sign, the balance fold) is NOT this layer's job — the ledger fold
        in ``compute_trip_balances`` owns it. This is purely the cross-trip reference + degenerate
        self-transfer data-quality guard, mirroring ``ExpenseWriteSerializer.validate``'s same-trip
        person/payer checks. (The non-negative amount guard is ``validate_amount`` above — CR-02.)
        """
        trip = self.context["trip"]
        valid_person_ids = set(trip.persons.values_list("id", flat=True))

        from_payer = attrs["from_payer"]
        to_payer = attrs["to_payer"]

        foreign = [
            p.id for p in (from_payer, to_payer) if p.id not in valid_person_ids
        ]
        if foreign:
            raise serializers.ValidationError(
                {"from_payer": f"payer(s) {foreign} do not belong to this trip."}
            )

        if from_payer.id == to_payer.id:
            raise serializers.ValidationError(
                {"to_payer": "from_payer and to_payer must be different people."}
            )

        # EXPENSES-SERVICES-1: a settlement names self-settling PAYER NODES only. A dependent
        # (settled_by != null) does not hold its own balance — the debt sits on its payer node —
        # so a transfer keyed on a dependent would credit the wrong node and never cancel the real
        # debt. Reject it at the boundary so the compute_trip_balances fold (which keys settlements
        # in the resolved-payer-node space) is correct by construction for every NEW settlement.
        dependents = [
            p.id for p in (from_payer, to_payer) if p.settled_by_id is not None
        ]
        if dependents:
            raise serializers.ValidationError(
                {
                    "from_payer": (
                        f"payer(s) {dependents} settle via someone else and are not settling "
                        "payers; record the transfer against their payer node instead."
                    )
                }
            )

        return attrs


# --------------------------------------------------------------------------- #
# Guided trip-setup serializer (TRIP-02) — a plain Serializer (NOT ModelSerializer): the view
# hands validated_data to setup_trip, which builds the trip + persons + overlay + categories.
# --------------------------------------------------------------------------- #
class _SetupParticipantField(serializers.Serializer):
    """One participant in the guided setup: a display name + an optional payer index.

    Guided setup creates ONLY managed (login-less) Persons (MEMBER-01) — it deliberately carries
    NO ``user`` field (CR-03). Accepting a raw ``user`` id here let any authenticated requester
    silently attach an ARBITRARY existing account to a trip they own (unsolicited membership
    injection — an authz/consent gap), and a non-existent id raised a foreign-key 500. Linking a
    REGISTERED user to a trip is a separate, consented account-linking step (the documented
    invite/link-token flow, MEMBER-02), NOT a side effect of trip creation. See the CR-03 note in
    ``setup_trip`` for the full rationale.

    ``settled_by_index`` is an index INTO the participants list — the payer this participant rolls
    up onto (the overlay), validated for range here and for same-trip/acyclic in ``setup_trip`` via
    ``validate_overlay``.
    """

    # max_length mirrors Person.display_name (varchar(120)) so an over-length name is a clean 400
    # at the HTTP boundary on EVERY backend — not a Postgres DataError -> 500 on INSERT (TRIP-3;
    # sqlite-fast does not enforce varchar length, which masked the gap locally).
    display_name = serializers.CharField(max_length=120)
    settled_by_index = serializers.IntegerField(required=False, allow_null=True)

    def validate_display_name(self, value):
        """Reject whitespace-only / blank display names (mirrors the trips blank-name guard)."""
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Display name must not be blank.")
        return name


class TripSetupSerializer(serializers.Serializer):
    """Validate the guided trip-setup payload (TRIP-02): name + currency + participants.

    A plain ``serializers.Serializer`` (NOT a ``ModelSerializer``) — ``validated_data`` (name,
    currency, a list of participant dicts) is handed straight to the ``setup_trip`` service, which
    creates the trip + persons + overlay + default categories atomically. Currency is validated
    against the same ISO-4217 allowlist as ``TripSerializer`` (a junk code can never mislead the
    Phase-3 minor-unit conversion — Pitfall 13). ``settled_by_index`` range is checked here; the
    same-trip/acyclic overlay guard is the service's ``validate_overlay`` (a chain -> 400 rollback).
    """

    #: The single shared allowlist (TRIP-4) — same source as TripSerializer, so they can no longer
    #: drift, and RESTRICTED to 2-minor-unit codes the hardcoded exponent-2 money path can handle.
    _ALLOWED_CURRENCIES = ALLOWED_CURRENCIES

    # max_length mirrors Trip.name (varchar(200)) so an over-length name is a clean 400 rather
    # than a Postgres DataError -> 500 on INSERT (TRIP-3).
    name = serializers.CharField(max_length=200)
    currency = serializers.CharField(required=False, default="EUR")
    participants = _SetupParticipantField(many=True)

    def validate_name(self, value):
        """Reject whitespace-only / blank trip names (IN-04 data-quality guard)."""
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Trip name must not be blank.")
        return name

    def validate_currency(self, value):
        """Validate an ISO-4217 currency CODE against the known allowlist (WR-05 / Pitfall 13)."""
        code = (value or "EUR").upper()
        if len(code) != 3 or not code.isalpha():
            raise serializers.ValidationError("Currency must be a 3-letter ISO-4217 code.")
        if code not in self._ALLOWED_CURRENCIES:
            raise serializers.ValidationError(f"Unsupported currency code: {code}.")
        return code

    def validate_participants(self, value):
        """At least one participant, and every ``settled_by_index`` in range + not self-pointing.

        The range/self checks are pure shape validation (an out-of-range index is a 400 here, not a
        500 in the service); the same-trip + single-level acyclic overlay rules are enforced in
        ``setup_trip`` via ``validate_overlay`` (the canonical guard).
        """
        if not value:
            raise serializers.ValidationError("At least one participant is required.")
        n = len(value)
        for i, participant in enumerate(value):
            idx = participant.get("settled_by_index")
            if idx is None:
                continue
            if idx < 0 or idx >= n:
                raise serializers.ValidationError(
                    f"settled_by_index {idx} is out of range (0..{n - 1})."
                )
            if idx == i:
                raise serializers.ValidationError(
                    "settled_by_index must not point at the participant themselves "
                    "(omit it for self-settling)."
                )
        return value


# --------------------------------------------------------------------------- #
# Receipt serializers (RCPT-01/02) — multipart upload IN / auth-gated URL OUT.
# --------------------------------------------------------------------------- #
class ReceiptUploadSerializer(serializers.Serializer):
    """The multipart receipt-upload body — a single binary ``file`` field.

    A PLAIN ``serializers.Serializer`` (NOT a ``ModelSerializer``), mirroring the write-side
    composite serializers in this app (``ExpenseWriteSerializer`` / ``TripSetupSerializer``):
    the view hands the validated ``file`` to ``services.attach_receipt``. The AUTHORITATIVE
    validation (verify / sniff / size cap / bomb guard / EXIF strip) lives in
    ``services.sanitize_image`` — NOT here — so it is single-sourced and fully testable; this
    serializer only asserts a file is present.

    The Wave-3 view documents the multipart body inline via
    ``@extend_schema(request={"multipart/form-data": ReceiptUploadSerializer})`` — the global
    ``COMPONENT_SPLIT_REQUEST`` is deliberately NOT enabled (04-RESEARCH A5).
    """

    # Binary upload; the authoritative validation is services.sanitize_image, not this serializer.
    file = serializers.FileField()


class ReceiptReadSerializer(serializers.ModelSerializer):
    """Serialize a ReceiptPhoto for the upload 201 body + the read endpoint (output-only).

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19) and ALL fields read-only (IN-03 mass-
    assignment hardening): a client must never mass-assign ``uploaded_by`` / ``status`` /
    ``expense``. ``status`` is exposed so the SPA flags a disabled (detached) receipt in the
    feed; the ``url`` points at the MEMBERSHIP-GATED read endpoint, never at storage.
    """

    url = serializers.SerializerMethodField()

    class Meta:
        model = ReceiptPhoto
        fields = ["id", "expense", "url", "status", "uploaded_by", "created_at"]
        # Output-only serializer -> every field read-only (IN-03 mass-assignment hardening).
        read_only_fields = fields

    def get_url(self, obj):
        """Return the AUTH-GATED endpoint URL, NEVER the raw storage/media file path.

        The Wave-3 serve route MUST be ``name="receipt-detail"`` — this ``reverse`` call is
        load-bearing (T-04-09: the storage URL must never leak past the membership gate).
        """
        return reverse("receipt-detail", args=[obj.id])


# --------------------------------------------------------------------------- #
# Category serializer (EXP-01 / EXP-03, then UX-10) — a trip's categories, read AND write.
# --------------------------------------------------------------------------- #
class CategorySerializer(serializers.ModelSerializer):
    """Serialize a trip ``Category`` for ``/api/categories/`` (read AND write — UX-10).

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19 mass-assignment guard). Only ``name`` and
    ``supports_alcohol`` are writable; ``id`` and ``status`` are server-set, and ``trip`` is not a
    field at all — the target trip is resolved server-side through the membership-scoped queryset
    (``CategoryViewSet._scoped_trip``), exactly as on ``PersonViewSet``, so a client can never
    mass-assign a category into a trip it does not belong to (the CR-02 write-hole pattern).

    ``status`` is EXPOSED on the read because the list returns tombstoned categories too: an
    expense filed last week under a category the user has since removed still has to render its
    name in history/detail/reports, and the client filters ``status === "active"`` for the picker.

    ``supports_alcohol`` is the ONE field the ENGINE reads (it becomes ``ExpenseInput.is_food`` —
    Pitfall 4), which is why it is a user-visible choice rather than something inferred from the
    name: it decides whether the bill may carry an alcohol sub-split at all.
    """

    class Meta:
        model = Category
        # EXPLICIT fields — never "__all__" (T-02-19). Must equal the frontend Category zod schema.
        fields = ["id", "name", "supports_alcohol", "status"]
        read_only_fields = ["id", "status"]

    def validate_name(self, value):
        """Reject whitespace-only / blank names (IN-04 data-quality guard, as on Trip/Person).

        A blank category name would render as an empty chip in the picker and an empty cell in
        every history row — unusable, and impossible to tell apart from the next blank one.
        """
        name = (value or "").strip()
        if not name:
            raise serializers.ValidationError("Category name must not be blank.")
        return name
