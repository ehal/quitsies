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

from rest_framework import serializers

from domain.errors import NEGATIVE_TOTAL, DomainValidationError

from .models import Expense, Settlement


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


# --------------------------------------------------------------------------- #
# Composite WRITE serializer (create + edit) — the guided flat payload (EXP-01).
# --------------------------------------------------------------------------- #
class ExpenseWriteSerializer(serializers.Serializer):
    """Validate the guided composite expense payload (shape/types + same-trip + coherence).

    The view supplies the membership-scoped trip via ``context["trip"]`` (mirroring
    ``PersonViewSet.get_serializer_context``); ``validate()`` asserts every ``category`` /
    ``participations[].person`` / ``payments[].payer`` id belongs to THAT trip (the CR-01
    same-trip guard) and that alcohol lines are only present when the category supports them.
    ``validated_data`` (nested lists of plain dicts + Decimals) is handed straight to the
    ``create_expense`` / ``edit_expense`` service as ``**validated_data``.
    """

    category = serializers.IntegerField()
    date = serializers.DateField()
    total = serializers.DecimalField(max_digits=12, decimal_places=2)
    participations = _ParticipationField(many=True)
    alcohol = _AlcoholLineField(many=True, required=False, default=list)
    payments = _PaymentField(many=True)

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

        1. SAME-TRIP ids (CR-01 / T-03-12): the ``category`` and every ``person``/``payer``
           id must belong to the scoped trip — a foreign id is a 400, never a cross-trip
           create. Mirrors how trips/serializers.py validates ``settled_by`` against the
           scoped trip.
        2. ALCOHOL COHERENCE (Pitfall 4b): if any ``alcohol`` line is present, the resolved
           category must ``supports_alcohol`` — else a clean 400 (not a silent engine drop).

        Arithmetic (Σpayments==total, alcohol>0 needs a drinker, …) is the ENGINE's job and is
        deliberately NOT checked here.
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

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19). ``trip`` / ``created_by`` / ``status``
    are server-set and read-only (a client must not mass-assign ownership, undelete, or move
    an expense between trips). ``status`` is EXPOSED so the SPA flags a disabled row in the
    history feed (Pattern 7). ``total`` serializes as a STRING via
    ``COERCE_DECIMAL_TO_STRING = True`` (never hand-``str()``).
    """

    class Meta:
        model = Expense
        fields = ["id", "trip", "category", "date", "total", "status", "created_by", "created_at"]
        read_only_fields = ["id", "trip", "status", "created_by", "created_at"]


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

    def validate(self, attrs):
        """Same-trip ``from_payer``/``to_payer`` (CR-01) + ``from_payer != to_payer`` (T-03-18).

        Arithmetic (the amount sign, the balance fold) is NOT this layer's job — the ledger fold
        in ``compute_trip_balances`` owns it. This is purely the cross-trip reference + degenerate
        self-transfer data-quality guard, mirroring ``ExpenseWriteSerializer.validate``'s same-trip
        person/payer checks.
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

        return attrs
