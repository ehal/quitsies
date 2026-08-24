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
from drf_spectacular.utils import extend_schema_field
from rest_framework import serializers

from apps.common.constants import ALLOWED_CURRENCIES
from apps.common.mixins import AuditReasonSerializer
from apps.trips.models import Category
from domain.errors import (
    NEGATIVE_TOTAL,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PERSONAL_ITEM_NOT_POSITIVE,
    STAY_DATES_INVALID,
    DomainValidationError,
)

from .exceptions import BOOKING_NOT_ALLOWED, STAY_NOT_ALLOWED
from .models import Booking, Expense, ExpenseMessage, ReceiptPhoto, Settlement


class _BookingUnstated:
    """The value of ``booking`` when the request said NOTHING about it (Ф6).

    THREE MEANINGS, and until this existed the wire could only express two. ``booking: {...}`` is
    "this is the booking"; ``booking: null`` is "remove the booking"; and an ABSENT ``booking`` key
    is "I have no opinion about the booking" — which is what every client that predates Ф6, and
    every client that simply is not a booking client (the Telegram bot, a curl fixing a typo in the
    title), sends on an otherwise perfectly ordinary edit. The field used to carry
    ``default=None``, which collapsed the third meaning into the second: silence WAS a delete
    order, and ``_apply_booking`` executed it against a real row.

    Falsy on purpose, so the coherence checks in ``ExpenseWriteSerializer.validate`` (``if
    booking:``) read it as "no block to check" without needing to know it exists. The service is
    where the distinction is acted on — see ``services._apply_booking``.
    """

    __slots__ = ()

    def __repr__(self):  # pragma: no cover - debugging aid only
        return "BOOKING_UNSTATED"

    def __bool__(self):
        return False


#: Singleton sentinel — compare with ``is``, never ``==`` (see :class:`_BookingUnstated`).
BOOKING_UNSTATED = _BookingUnstated()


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
    # Ф6 — WHEN this contribution was handed over. Optional and nullable, so every pre-Ф6 client
    # keeps working unchanged. A booking is the reason it exists: its deposit and its remainder are
    # paid on different days, and an edit of such an expense (a full replace) has to be able to send
    # the recorded dates back or they are silently flattened onto the expense's own date.
    paid_on = serializers.DateField(required=False, allow_null=True)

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


#: URL schemes an ``href`` must never carry. The listing link is rendered as a real anchor on the
#: card, so a stored ``javascript:`` (or ``data:`` document, or the legacy IE ``vbscript:``) is a
#: stored-XSS delivery mechanism aimed at every member of the trip who opens that expense. React
#: escapes text, not hrefs — this is the layer that has to say no.
_UNSAFE_URL_SCHEMES = ("javascript:", "data:", "vbscript:", "file:")


class BookingSummarySerializer(serializers.Serializer):
    """The three-field booking summary ``ExpenseReadSerializer.booking`` returns — SCHEMA ONLY.

    It is never instantiated to serialize anything: ``get_booking`` builds the dict by hand off a
    prefetched reverse OneToOne, and putting a serializer in that loop would cost a per-row object
    for no gain. This class exists so ``@extend_schema_field`` has a shape to name, because the
    generated OpenAPI document is what the Telegram bot and the iOS client will be BUILT from —
    and until this existed it told them ``booking`` was a required, non-nullable ``string``, which
    describes neither the ``null`` an ordinary bill carries nor the object a booking does.

    KEEP IT IN STEP WITH ``get_booking``. Two shapes, one contract; the schema test asserts the
    field is a nullable object, but only a reader keeps the KEYS honest.
    """

    # CharField + help_text rather than ChoiceField ON PURPOSE. A ChoiceField mints a named enum
    # COMPONENT, and "status" is already spoken for by several models — spectacular resolves the
    # clash by inventing names like ``StatusA59Enum``, which is a worse document than a documented
    # string. The values are listed here instead, and they come from ``Booking`` either way.
    status = serializers.CharField(
        help_text=", ".join(v for v, _ in Booking.BOOKING_STATUS_CHOICES)
    )
    cancel_outcome = serializers.CharField(
        allow_null=True,
        help_text=(
            ", ".join(v for v, _ in Booking.OUTCOME_CHOICES)
            + "; null unless the booking was cancelled"
        ),
    )
    full_price = serializers.DecimalField(max_digits=12, decimal_places=2)


class _BookingField(serializers.Serializer):
    """The Ф6 booking block: the full price, the deadline, and (for a stay) the roof and the deposit.

    Shape/field-domain validation ONLY, exactly like its sibling nested fields. The two things that
    are NOT checked here are deliberate:

    * ``full_price >= sum(payments)`` is ARITHMETIC over the resolved total, so it belongs to the
      service (``remaining_minor`` -> ``BOOKING_OVERPAID``), the same way ``Σpayments == total``
      belongs to the engine. Duplicating it here would be the two-sources-of-truth mistake this
      module's header exists to prevent.
    * whether the CATEGORY may carry a booking at all is a cross-field question, so it lives in
      ``ExpenseWriteSerializer.validate`` beside the same check for alcohol.

    What IS checked here is everything a DB CHECK would otherwise turn into a 500: a negative price
    or deposit, half a pair of stay dates, a check-out that is not after the check-in, and a hostile
    URL scheme.
    """

    full_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    due_date = serializers.DateField(required=False, allow_null=True)

    check_in = serializers.DateField(required=False, allow_null=True)
    check_out = serializers.DateField(required=False, allow_null=True)
    address = serializers.CharField(
        max_length=255, required=False, allow_blank=True, default="", trim_whitespace=True
    )
    listing_url = serializers.CharField(
        max_length=500, required=False, allow_blank=True, default="", trim_whitespace=True
    )

    deposit_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )
    deposit_holder = serializers.IntegerField(required=False, allow_null=True)

    def validate_full_price(self, value):
        """Reject a negative price at the boundary with the engine's stable code.

        Without it the value reaches ``Booking.objects.create`` and trips
        ``ck_booking_full_price_nonneg`` as an unhandled IntegrityError -> 500 + stack trace
        (T-03-01) — the identical hole ``validate_total`` closes for the expense total.
        """
        if value < 0:
            raise DomainValidationError(
                NEGATIVE_TOTAL, "a booking's full price must be >= 0"
            )
        return value

    def validate_deposit_amount(self, value):
        """Same guard for the refundable deposit (``ck_booking_deposit_nonneg``)."""
        if value is not None and value < 0:
            raise DomainValidationError(
                NEGATIVE_TOTAL, "a refundable deposit must be >= 0"
            )
        return value

    def validate_listing_url(self, value):
        """Refuse a scheme that would make the card's link execute something (see the note above).

        The probe lower-cases and strips EVERY character at or below ``U+0020`` before comparing —
        the whole C0 control block plus the space, not merely the characters Python calls
        whitespace. That set is not a guess: it is what an HTML parser removes from an ``href``
        before resolving it (leading C0 + space are stripped, and tabs/newlines are removed
        anywhere), so it is exactly the set an attacker can hide inside a scheme and still be
        handed a live URL by the client. ``"".join(x.split())`` — the previous probe — covers only
        ``\\t\\n\\v\\f\\r`` and ``\\x1c-\\x1f``, which left ``\\x01-\\x08`` and ``\\x0e-\\x1b`` as a
        working bypass: ``"\\tjavascript:…"`` was a 400 and the byte-for-byte equally dangerous
        ``"\\x01javascript:…"`` was a 201. (``\\x00`` never reaches here — DRF's ``CharField``
        installs ``ProhibitNullCharactersValidator`` ahead of this method.)

        The value is STORED as typed (minus the outer trim): the rejection is about what may be
        stored at all, not about silently rewriting what someone entered.

        Everything else is accepted verbatim — the mockup's scheme-less
        «booking.com/villa-chania-old-town» is exactly what people paste, and rejecting it would be
        a validation failure over a decoration. That is also why this stays a DENY-list of schemes
        rather than an allow-list: an allow-list would have to decide that ``example.com:8080/x``
        (which a URL parser reads as the scheme ``example.com``) is not a scheme, and getting that
        wrong rejects a link that works today.
        """
        cleaned = (value or "").strip()
        probe = "".join(ch for ch in cleaned.lower() if ord(ch) > 0x20)
        if probe.startswith(_UNSAFE_URL_SCHEMES):
            raise serializers.ValidationError("This kind of link is not allowed.")
        return cleaned

    def validate(self, attrs):
        """Cross-field: the stay dates are a PAIR, and check-out comes after check-in.

        Both mirror ``Booking``'s CHECK constraints so a bad pair is a clean 400 rather than an
        IntegrityError 500, and the date order carries the engine's ``STAY_DATES_INVALID`` code so
        the client sees the same code whichever layer catches it.
        """
        check_in = attrs.get("check_in")
        check_out = attrs.get("check_out")
        if (check_in is None) != (check_out is None):
            raise serializers.ValidationError(
                {"check_out": "check-in and check-out must be given together."}
            )
        if check_in is not None and check_out <= check_in:
            raise DomainValidationError(
                STAY_DATES_INVALID, "check-out must be after check-in."
            )
        return attrs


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
    # Ф6 — the optional prepayment overlay, and the ONE field of this full-replace payload whose
    # absence is NOT the same as ``null``. ``allow_null`` says «remove the booking» out loud;
    # omitting the key says «I have no opinion about the booking», which is what every non-booking
    # client sends. There is deliberately NO ``default`` here: a default would put one of the two
    # meanings in the other's mouth (it used to be ``default=None``, and silence really did delete
    # the row). ``validate()`` fills the absent case with :data:`BOOKING_UNSTATED` instead, so the
    # service receives all three meanings distinctly.
    booking = _BookingField(required=False, allow_null=True)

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
        3. BOOKING COHERENCE (Ф6, the same shape as 2): a ``booking`` block requires a category
           whose ``kind`` supports one, stay fields require a ``stay`` category, and a
           ``deposit_holder`` must be a person of THIS trip (the CR-01 class again).
        4. BOOKING INTENT (Ф6): the one field whose ABSENCE differs from ``null`` is marked as
           such with :data:`BOOKING_UNSTATED`, so the service can tell «remove the booking» from
           «this request has no opinion about the booking». Not a check — a disambiguation.

        Arithmetic (Σpayments==total, alcohol>0 needs a drinker, alcohol+personal<=total,
        full_price>=paid, …) is the ENGINE's/service's job and is deliberately NOT checked here.
        In particular there is NO sum over ``personal_items``: ``PERSONAL_EXCEEDS_TOTAL`` is the
        engine's, and re-deriving it here would be the two-sources-of-truth drift the module
        docstring forbids.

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
        booking = attrs.get("booking")
        # One fetch for both coherence checks (the id is already proven to be this trip's).
        category = trip.categories.get(id=attrs["category"]) if (attrs.get("alcohol") or booking) else None

        if attrs.get("alcohol") and not category.supports_alcohol:
            raise serializers.ValidationError(
                {"alcohol": "category does not support alcohol."}
            )

        # --- 3. Booking coherence (Ф6) — same shape as the alcohol gate, same reasoning. ---
        if booking:
            if not category.supports_booking:
                raise DomainValidationError(
                    BOOKING_NOT_ALLOWED,
                    "this category does not take bookings; the expense total would stop "
                    "meaning what the bill cost.",
                )
            stay_fields = (
                booking.get("check_in"),
                booking.get("check_out"),
                booking.get("address"),
                booking.get("listing_url"),
                booking.get("deposit_amount"),
                booking.get("deposit_holder"),
            )
            if any(field for field in stay_fields) and not category.supports_stay:
                raise DomainValidationError(
                    STAY_NOT_ALLOWED,
                    "this category is not a stay; dates, address, listing and deposit do not "
                    "apply to it.",
                )
            holder = booking.get("deposit_holder")
            if holder is not None and holder not in valid_person_ids:
                raise serializers.ValidationError(
                    {"booking": f"deposit holder {holder} does not belong to this trip."}
                )
            # A deposit is an amount held BY someone — half of that pair is unrenderable («Залог
            # €200.00 · висит на …?»), and an orphan holder is a name attached to nothing.
            if (booking.get("deposit_amount") is None) != (holder is None):
                raise serializers.ValidationError(
                    {"booking": "a deposit needs both an amount and the person holding it."}
                )

        # --- 4. Ф6 — say which of the two absences this is (see ``BOOKING_UNSTATED``). ---
        # The field carries no ``default``, so an omitted key is simply not in ``attrs`` here,
        # while an explicit ``booking: null`` is present-and-None. The view splats ``attrs``
        # through ``dict.get("booking")`` on its way to the service, which would flatten the two
        # back together — so the distinction is materialised as a value before it leaves.
        if "booking" not in attrs:
            attrs["booking"] = BOOKING_UNSTATED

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

    ``booking`` (Ф6) is a THREE-FIELD summary (status / outcome / full price) or ``None``; see
    ``get_booking`` for why the feed cannot render a booking row honestly without it.

    ``payers`` (UX-11) is the ONE addition the history list needed: a row could not answer "who
    paid for this?" — the most common question while scrolling the feed — without opening the
    detail. It is a list of PERSON IDS (never names, never amounts): the client already resolves
    ids to display names everywhere else, and putting an amount on a list row would invite a
    client-side tally. Additive and always present, so a row created before the field existed
    still parses; an empty list simply means the row has no payment children.
    """

    payers = serializers.SerializerMethodField()
    booking = serializers.SerializerMethodField()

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
            "booking",
            "created_by",
            "created_at",
        ]
        # Output-only serializer -> every field read-only (IN-03 mass-assignment hardening).
        read_only_fields = fields

    @extend_schema_field(BookingSummarySerializer(allow_null=True))
    def get_booking(self, obj):
        """A THREE-FIELD booking summary, or ``None`` — the least the feed needs to not lie (Ф6).

        A booking row's ``total`` is what has been PAID, not what the thing costs, so a feed that
        showed «Катамаран · €50.00» beside four ordinary bills would be quietly telling the user the
        catamaran cost fifty euros. And a cancelled-but-burned booking stays in the feed as a real
        €50 expense that nobody is going on — «Катамаран (отменено)» — which is a fact the row can
        only state if it knows the status.

        Deliberately NOT the full booking block: the remainder, the projection, the nights and the
        deposit are card material, and computing them per row would put a per-head division and a
        date subtraction inside the history feed's loop. Status + price + outcome is exactly what
        the row renders and nothing more.

        Reads the prefetched reverse OneToOne (``ExpenseViewSet.get_queryset`` selects it), so the
        feed stays one query for the bookings rather than one per row.
        """
        booking = getattr(obj, "booking", None)
        if booking is None:
            return None
        return {
            "status": booking.status,
            "cancel_outcome": booking.cancel_outcome or None,
            "full_price": str(booking.full_price),
        }

    @extend_schema_field(serializers.ListField(child=serializers.IntegerField()))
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

    def get_url(self, obj) -> str:
        """Return the AUTH-GATED endpoint URL, NEVER the raw storage/media file path.

        The ``-> str`` is LOAD-BEARING FOR THE SCHEMA, not decoration: without it drf-spectacular
        cannot resolve a ``SerializerMethodField`` and silently falls back to ``string`` — which
        happens to be right here and was wrong for both fields on ``ExpenseReadSerializer``. It is
        annotated anyway so the generator emits no warning to be muted next to the ones that mattered
        (``apps.accounts.serializers.get_photo_url`` set the precedent).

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

    ``kind`` (Ф6) is the second such choice, on a different axis: it decides which ENTRY SHAPE the
    category uses — a plain bill, a booking with a prepayment, or a stay that adds dates, an address
    and a refundable deposit. Writable for the same reason ``supports_alcohol`` is: a trip that
    files its villa under «Дом у моря» must be able to say that it is a stay, and inferring it from
    the name is the closed-vocabulary coupling UX-10 removed.
    """

    class Meta:
        model = Category
        # EXPLICIT fields — never "__all__" (T-02-19). Must equal the frontend Category zod schema.
        fields = ["id", "name", "supports_alcohol", "kind", "status"]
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


# --------------------------------------------------------------------------- #
# Ф6 — the three booking ACTION bodies (Э2 «Внести остаток», Э4 «Отменить», Ж2 «Вернули залог»).
#
# Each is a plain ``Serializer``: the view hands ``validated_data`` to the matching service, which
# owns the lock, the arithmetic guard and the audit. They validate SHAPE + SAME-TRIP references
# only — the "can this booking still be acted on?" question is the service's, because answering it
# correctly requires the row lock.
# --------------------------------------------------------------------------- #
class BookingSettleSerializer(serializers.Serializer):
    """«Внести остаток» — how much, from whom, and (optionally) on what day.

    ``payer`` is REQUIRED and deliberately not defaulted to the person who put down the deposit:
    on a real trip the remainder is very often paid by somebody else, and silently crediting the
    deposit-payer would move real money onto the wrong wallet — the one class of error this product
    exists to prevent. The card's mini-form asks, which is why the field has no default here.
    """

    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    payer = serializers.IntegerField()
    #: Defaults to the server's today in the service when omitted; the form pre-fills it.
    paid_on = serializers.DateField(required=False, allow_null=True)

    def validate_amount(self, value):
        """A settlement must move money. Zero is a no-op that would still write an audit row.

        ``> 0`` rather than ``>= 0``: the engine rejects a zero Payment line
        (``PAYMENT_AMOUNT_NOT_POSITIVE``) after the row is written, and a negative one would trip
        ``ck_payment_amount_nonneg`` as a 500. Raising the engine's own code here makes both a
        clean, uniform 400 before anything is persisted.
        """
        if value <= 0:
            raise DomainValidationError(
                PAYMENT_AMOUNT_NOT_POSITIVE, "the amount paid must be greater than zero"
            )
        return value

    def validate_payer(self, value):
        """Same-trip payer (CR-01) — resolved against the view-supplied scoped trip."""
        trip = self.context["trip"]
        if not trip.persons.filter(id=value).exists():
            raise serializers.ValidationError("payer does not belong to this trip.")
        return value


class BookingCancelSerializer(serializers.Serializer):
    """«Отменить бронь» — which outcome, and why.

    The reason is MANDATORY and non-blank. Cancelling is the one booking action that destroys value
    for the whole group (either the money comes back and every share vanishes, or it does not and
    everyone eats a share of the loss), so it is accountable in the same way a delete is — the
    server writes an audited ``edit`` and, for a refund, a ``disable`` on top.
    """

    outcome = serializers.ChoiceField(choices=[Booking.OUTCOME_REFUNDED, Booking.OUTCOME_BURNED])
    reason = serializers.CharField(max_length=500, trim_whitespace=True)

    def validate_reason(self, value):
        """Reject a whitespace-only reason before the audit primitive does, with a field message.

        ``write_audit`` would refuse it too (``AUDIT_ACTOR_REASON_REQUIRED``), but as a generic
        code with no field attached — and this sheet has exactly one text input to point at.
        """
        reason = (value or "").strip()
        if not reason:
            raise serializers.ValidationError("A reason is required to cancel a booking.")
        return reason


# --------------------------------------------------------------------------- #
# Ф6 — the discussion thread (Ж2): one READ shape, one write body, one pin body.
# --------------------------------------------------------------------------- #
class ExpenseMessageSerializer(serializers.ModelSerializer):
    """A thread message for the card — output-only, with the two names the bubble needs.

    EXPLICIT ``fields`` (never ``__all__`` — T-02-19) and every field read-only: ``author``,
    ``expense`` and ``pinned_by`` are server-set, and a client that could mass-assign ``author``
    could put words in another member's mouth.

    ``author_person`` is the ONE derived field, and it is what makes the bubble render: the thread
    is written by USERS, but the trip speaks in PARTICIPANTS — the avatar's duet colour, the name
    over the bubble and «закрепил Женя» are all keyed by ``Person.id``. Resolving it server-side
    keeps the client from having to reverse a user->person map it would otherwise need to build on
    every render. ``None`` for an author who has not claimed a participant (a trip owner who only
    watches), and the client falls back to a neutral avatar rather than inventing a name.
    """

    author_person = serializers.SerializerMethodField()
    author_name = serializers.SerializerMethodField()

    class Meta:
        model = ExpenseMessage
        fields = [
            "id",
            "expense",
            "author",
            "author_person",
            "author_name",
            "text",
            "created_at",
            "pin_at",
            "pinned_by",
            "status",
        ]
        read_only_fields = fields

    def _person(self, obj):
        """The trip Person this message's author claimed, or None.

        Reads ``context["persons_by_user"]`` — a map the VIEW builds ONCE per request. Looking the
        person up per message would be one query per bubble, and a thread is the one place on the
        card with an unbounded number of rows.
        """
        return (self.context.get("persons_by_user") or {}).get(obj.author_id)

    # ``-> int | None`` / ``-> str | None`` are LOAD-BEARING FOR THE SCHEMA: without them
    # drf-spectacular cannot resolve a ``SerializerMethodField`` and defaults it to a required
    # ``string``, which is exactly wrong for a message written by someone who is not (or is no
    # longer) a person on this trip — both keys are genuinely null there.
    def get_author_person(self, obj) -> int | None:
        person = self._person(obj)
        return person.id if person else None

    def get_author_name(self, obj) -> str | None:
        person = self._person(obj)
        return person.display_name if person else None


class ExpenseMessageWriteSerializer(serializers.Serializer):
    """The «Написать…» body — just the text; author, expense and trip are server-set."""

    text = serializers.CharField(max_length=1000, trim_whitespace=True)

    def validate_text(self, value):
        """No empty bubbles. ``trim_whitespace`` already strips, so this catches the all-space case."""
        text = (value or "").strip()
        if not text:
            raise serializers.ValidationError("A message cannot be empty.")
        return text


class MessagePinSerializer(serializers.Serializer):
    """«Закрепить напоминанием» — which message, and when it should start showing.

    ``pin_at`` is nullable and that is the UNPIN: one endpoint, two meanings, because "remove the
    reminder" is the same user gesture reversed and a second route would duplicate the membership
    scoping for no gain. The ``message`` id is validated against the EXPENSE in the view (it has the
    scoped expense; this serializer does not).
    """

    message = serializers.IntegerField()
    pin_at = serializers.DateTimeField(required=False, allow_null=True)


# --------------------------------------------------------------------------- #
# THE COMPOSITE EXPENSE CONTRACT — schema only (round-2 finding 7).
#
# ``ExpenseViewSet.serializer_class`` is the READ serializer, and an un-annotated method inherits
# it, so ``create`` / ``retrieve`` / ``update`` were documented as taking AND returning the flat
# history row: a body no client may send (no ``participations``, no ``payments``) and a shape none
# of them returns (no ``breakdown``, no ``balances`` — the numbers the card exists for). Round 1
# fixed exactly this for the five ``@action`` routes and left the money path itself. These classes
# are what the CRUD methods point at instead.
#
# EVERY class below is SCHEMA ONLY, in the sense ``BookingSummarySerializer`` established: none is
# ever instantiated to validate or to render. The write path still validates with
# ``ExpenseWriteSerializer``; the read path is still built by hand in
# ``services.serialize_expense_result``, which is where the money is turned into exact decimal
# strings. Two shapes, one contract — and the conformance test
# (``TestTheCompositeExpenseRoutesTellTheTruth``) compares the KEYS of a live response against the
# properties documented here on every run, so the two cannot drift silently the way the
# hand-written dict and the document did.
# --------------------------------------------------------------------------- #
class ExpenseCreateRequestSerializer(ExpenseWriteSerializer):
    """``POST /api/expenses/`` — the composite payload PLUS the trip it belongs to.

    ``trip`` is not a field of ``ExpenseWriteSerializer`` because the view resolves it through the
    requesting user's memberships before the serializer runs (``_scoped_trip`` — the CR-02
    write-hole guard), reading it straight off ``request.data``. It is nevertheless part of the
    BODY a client must send: omit it and the create is a 404, not a validation error. So it is
    documented here, where a generated client can see it.
    """

    trip = serializers.IntegerField(
        help_text=(
            "The trip this expense belongs to. Resolved through the requesting user's "
            "memberships: an unknown or foreign trip is a 404 before anything is written."
        )
    )


class ExpenseEditRequestSerializer(ExpenseWriteSerializer):
    """``PUT``/``PATCH /api/expenses/{id}/`` — the composite payload PLUS the audit reason.

    The edit is a FULL REPLACE (the service hard-replaces the child rows), and ``PATCH`` delegates
    to the same path — so «partial» is a lie the generator tells structurally, not one this
    serializer can fix: it emits an all-optional ``Patched…`` variant for PATCH no matter what is
    declared here. The operation description says so in words on both methods.

    ``reason`` is required for the same reason it is on every audited write: the edit rewrites
    recorded money and the audit entry has a NOT-NULL reason column. A blank one is a 400
    (``AUDIT_ACTOR_REASON_REQUIRED``).
    """

    reason = serializers.CharField(
        max_length=500,
        help_text=(
            "Why the expense is being edited. REQUIRED and non-blank — it is stored on the "
            "append-only audit entry with the actor. A blank reason is a 400."
        ),
    )


class ExpenseDisableSerializer(AuditReasonSerializer):
    """``DELETE /api/expenses/{id}/`` — the audited soft-delete body (finding 13).

    The shared ``{reason}`` plus the one flag this delete alone accepts. INHERITED rather than
    re-declared, and not only to avoid repeating the field: ``AuditedDeleteAutoSchema`` documents a
    DELETE body only when it IS an audit-reason body, so the inheritance is what makes this one
    appear in the document at all. SCHEMA ONLY, like its parent — ``destroy`` parses
    ``request.data`` itself and the audit primitive is what refuses a blank reason.
    """

    hide_from_feed = serializers.BooleanField(
        required=False,
        default=False,
        help_text=(
            "Optional. True drops the row out of the history feed entirely instead of leaving a "
            "struck-through tombstone — the write toast's «Отменить». Honoured only for the "
            "AUTHOR's own record inside the undo window; anything else is silently downgraded to "
            "an ordinary visible soft-delete."
        ),
    )


class _PersonAmountSerializer(serializers.Serializer):
    """One ``{person, amount}`` row of a breakdown list. Amount is an exact decimal STRING."""

    person = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)


class _PayerAmountSerializer(serializers.Serializer):
    """One ``{payer, amount}`` row. ``payer`` is a PAYER NODE — a dependent's share is rolled up."""

    payer = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)


class ExpenseHeadSerializer(serializers.Serializer):
    """The ``expense`` block: the row itself, as the composite endpoints return it.

    Deliberately NOT ``ExpenseReadSerializer``: this shape is built by hand in
    ``serialize_expense_result`` and carries seven keys, where the feed row carries eleven
    (``payers``, ``booking``, ``created_by``, ``created_at`` are the feed's, not the card's).
    """

    id = serializers.IntegerField()
    trip = serializers.IntegerField()
    category = serializers.IntegerField()
    title = serializers.CharField(
        allow_blank=True,
        help_text='The bill’s short label; "" when unnamed, never null.',
    )
    date = serializers.DateField()
    total = serializers.DecimalField(max_digits=12, decimal_places=2)
    # CharField, not ChoiceField: a ChoiceField mints a named enum component and "status" is
    # already spoken for several times over — the generator resolves the clash by inventing names
    # like ``StatusA59Enum``, which is a worse document than a documented string (the reasoning
    # ``BookingSummarySerializer`` wrote down first).
    status = serializers.CharField(help_text="active, disabled")


class ExpenseBreakdownSerializer(serializers.Serializer):
    """The ``breakdown`` block — the engine's answer, already rounded and already netted.

    Every amount is an exact decimal STRING (CC-38); the client displays them and never does
    money arithmetic of its own. ``per_individual`` is keyed by PERSON, the three ``per_payer_*``
    lists by PAYER NODE (a dependent's share rolled up onto the wallet that settles for them),
    and they are not interchangeable.
    """

    per_individual = _PersonAmountSerializer(many=True)
    per_payer_charge = _PayerAmountSerializer(many=True)
    per_payer_balance = _PayerAmountSerializer(many=True)
    per_payer_paid = _PayerAmountSerializer(
        many=True, help_text="What each WALLET fronted — not the raw payment rows."
    )
    food_component = serializers.DecimalField(max_digits=12, decimal_places=2)
    alcohol_component = serializers.DecimalField(max_digits=12, decimal_places=2)
    personal_component = serializers.DecimalField(max_digits=12, decimal_places=2)
    food_per_eater = serializers.DecimalField(
        max_digits=12,
        decimal_places=2,
        allow_null=True,
        help_text="Display-only per-head nominal; null when nobody shares the layer.",
    )
    alcohol_per_drinker = serializers.DecimalField(
        max_digits=12, decimal_places=2, allow_null=True
    )


class ExpenseParticipationSerializer(serializers.Serializer):
    """One stored who-ate-and-who-drank row, echoed back (never inferred from the shares)."""

    person = serializers.IntegerField()
    ate = serializers.BooleanField()
    drank = serializers.BooleanField()


class ActorRefSerializer(serializers.Serializer):
    """WHO did a thing: the account id, plus the best name the trip can put to it.

    The ledger's actors are ``User`` accounts; everything a card renders is named after a
    ``Person``. Those are not the same set (a member may hold a login and no roster row, and a
    managed person has no login at all), so an actor travels as both: ``user``, always true, and
    ``name``, which is the roster's ``display_name`` when the account is on the roster, the
    account's own otherwise, and ``null`` when neither exists. NEVER the e-mail address — that is
    not exposed to other members anywhere in this API. KEEP IN STEP WITH ``services._actor_ref``.
    """

    user = serializers.IntegerField()
    name = serializers.CharField(
        allow_null=True, help_text="Roster name, else the account's own, else null."
    )


class ExpensePaymentSerializer(serializers.Serializer):
    """One stored payment row: who handed money over, how much, and (bookings) on what day."""

    payer = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    paid_on = serializers.DateField(
        allow_null=True, help_text="Null on an ordinary bill — the expense's own date answers it."
    )
    # ``payer`` is the WALLET; this is the ACCOUNT that filed the row, and they genuinely differ —
    # «Внести остаток» is open to any member and asks who to credit. Null for a payment recorded
    # before the column existed (review-3 finding 8).
    recorded_by = ActorRefSerializer(
        allow_null=True, help_text="Who entered this row; null if it predates the field."
    )


class ExpenseAlcoholLineSerializer(serializers.Serializer):
    """One stored alcohol line, echoed back."""

    kind = serializers.CharField()
    unit_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    qty = serializers.DecimalField(max_digits=12, decimal_places=2)


class ExpensePersonalItemSerializer(serializers.Serializer):
    """One stored personal dish, echoed back."""

    person = serializers.IntegerField()
    title = serializers.CharField(allow_blank=True)
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)


class _BookingDepositSerializer(serializers.Serializer):
    """The refundable deposit: how much, who is holding it, and whether it came back."""

    amount = serializers.DecimalField(max_digits=12, decimal_places=2)
    holder = serializers.IntegerField(allow_null=True)
    returned_at = serializers.DateTimeField(
        allow_null=True, help_text="Null while the deposit is still out."
    )
    # WHO claimed it back (review-3 finding 16). Any member can assert a returned deposit in one
    # tap, and it is the one money fact nobody watched happen, so the claim carries a name. Null
    # while the deposit is still out — and for a return recorded before this field existed.
    returned_by = ActorRefSerializer(
        allow_null=True, help_text="Who marked it returned; null while it is still out."
    )


class BookingDetailSerializer(serializers.Serializer):
    """The ``booking`` block (Ф6), or ``null`` on an ordinary bill.

    Every derived reading is computed on the SERVER and travels as a string: the client is
    forbidden from dividing money. KEEP IN STEP WITH ``services._serialize_booking``.
    """

    status = serializers.CharField(
        help_text=", ".join(v for v, _ in Booking.BOOKING_STATUS_CHOICES)
    )
    cancel_outcome = serializers.CharField(
        allow_null=True,
        help_text=", ".join(v for v, _ in Booking.OUTCOME_CHOICES)
        + "; null unless the booking was cancelled",
    )
    full_price = serializers.DecimalField(max_digits=12, decimal_places=2)
    paid = serializers.DecimalField(
        max_digits=12, decimal_places=2, help_text="What has actually been handed over so far."
    )
    remaining = serializers.DecimalField(max_digits=12, decimal_places=2)
    due_date = serializers.DateField(allow_null=True)
    days_left = serializers.IntegerField(
        allow_null=True, help_text="Signed, so an overdue deadline reads as overdue."
    )
    projected_per_head = serializers.DecimalField(
        max_digits=12, decimal_places=2, allow_null=True
    )
    check_in = serializers.DateField(allow_null=True)
    check_out = serializers.DateField(allow_null=True)
    nights = serializers.IntegerField(allow_null=True)
    per_night = serializers.DecimalField(max_digits=12, decimal_places=2, allow_null=True)
    address = serializers.CharField(allow_blank=True)
    listing_url = serializers.CharField(allow_blank=True)
    deposit = _BookingDepositSerializer(
        allow_null=True, help_text="The refundable deposit, or null when there is none."
    )


class _ShoppingRowSerializer(serializers.Serializer):
    """One row that went through the till, as the checkout archived it."""

    id = serializers.IntegerField()
    title = serializers.CharField()
    qty_text = serializers.CharField(allow_blank=True)
    is_alcohol = serializers.BooleanField()


class ExpenseShoppingCompositionSerializer(serializers.Serializer):
    """The ``shopping`` block (Ф5): the archived list this expense came from, or ``null``."""

    list = serializers.IntegerField()
    list_name = serializers.CharField()
    state = serializers.CharField(help_text="active, archived")
    items = _ShoppingRowSerializer(many=True)


class _BalanceRowSerializer(serializers.Serializer):
    """One payer node's signed standing: negative owes, positive is owed."""

    payer = serializers.IntegerField()
    balance = serializers.DecimalField(max_digits=12, decimal_places=2)


class _BalanceEdgeSerializer(serializers.Serializer):
    """One netted pairwise debt — «кто кому сколько», already minimised."""

    debtor = serializers.IntegerField()
    creditor = serializers.IntegerField()
    amount = serializers.DecimalField(max_digits=12, decimal_places=2)


class TripBalancesSerializer(serializers.Serializer):
    """The ``balances`` block — «кто кому сколько», recomputed over the ACTIVE ledger on EVERY read.

    NOT part of the idempotency guarantee: a replayed create legitimately returns a different
    ``balances`` than the original if the ledger moved on. Only ``expense`` and ``breakdown`` are
    byte-stable across a replay.
    """

    per_payer = _BalanceRowSerializer(many=True)
    edges = _BalanceEdgeSerializer(many=True)


class ExpenseDetailSerializer(serializers.Serializer):
    """The composite answer of ``create`` / ``retrieve`` / ``update`` and of every booking action.

    Eleven top-level keys, built by ``services.serialize_expense_result``. The three the document
    used to omit entirely are the reason the endpoint exists: ``breakdown`` (who owes what for
    THIS bill), ``balances`` (who owes whom across the trip) and the echoed input rows.
    """

    expense = ExpenseHeadSerializer()
    breakdown = ExpenseBreakdownSerializer()
    participations = ExpenseParticipationSerializer(many=True)
    payments = ExpensePaymentSerializer(many=True)
    alcohol_lines = ExpenseAlcoholLineSerializer(many=True)
    personal_items = ExpensePersonalItemSerializer(many=True)
    # EVERY active receipt, newest first — RCPT-01 is 0..N (a multi-page bill), and publishing one
    # of them hid the rest (review-3 findings 17/25). ``receipt`` is the HEAD of this list, kept
    # because every existing client parses it.
    receipts = ReceiptReadSerializer(many=True)
    receipt = ReceiptReadSerializer(allow_null=True)
    booking = BookingDetailSerializer(allow_null=True)
    shopping = ExpenseShoppingCompositionSerializer(allow_null=True)
    balances = TripBalancesSerializer()
