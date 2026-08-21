"""Ledger models — the persistence layer the Phase-3 service maps to the pure engine.

Six trip-scoped, soft-deletable models (:class:`apps.common.models.SoftDeleteModel`
supplies ``status`` + the ``objects``/``all_objects`` dual managers — disabling flips
``status`` to ``disabled`` via the audit service ``disable()``; nothing is hard-deleted):

* :class:`Expense` — one bill: category, the user's ``date``, the ``total``, and the
  per-expense ``overlay_snapshot`` frozen at creation (CC-23 — a later live ``settled_by``
  change never rewrites historical balances).
* :class:`Payment` / :class:`Participation` / :class:`AlcoholLine` / :class:`PersonalItem` —
  the child rows the Wave-2 service mapper iterates as ``expense.payments.all()`` /
  ``expense.participations.all()`` / ``expense.alcohol_lines.all()`` /
  ``expense.personal_items.all()`` (the ``related_name``s are load-bearing — 03-RESEARCH
  Pattern 1).
* :class:`Settlement` — a direct payer→payer transfer (SETTLE-01), folded into balances
  post-engine.

MONEY (CLAUDE.md THE CRITICAL SECTION): every money field is
``DecimalField(max_digits=12, decimal_places=2)`` (EUR major units) — NEVER ``FloatField``
(the #1 banned antipattern); the DB itself then rejects over-precise EUR values. Decimal↔
integer-minor-unit conversion is a Phase-3 service concern via ``domain.money`` — this layer
only stores Decimals. ``AlcoholLine.qty`` is a ``DecimalField`` (litres or count), NOT
integer/float — the engine's ``AlcoholLineInput.qty`` is ``Decimal`` (CC-47b).

``AlcoholLine.kind`` values are exactly ``"volume"``/``"item"`` to match ``AlcoholMode`` in
``domain/types.py`` (the service maps ``kind`` → ``AlcoholMode`` by string equality).
"""

from django.conf import settings
from django.core.files.storage import storages
from django.db import models

from apps.common.models import SoftDeleteModel
from apps.trips.models import Trip


def _receipt_storage():
    # Callable so the alias re-resolves per access (honors @override_settings in tests — Pitfall 3).
    return storages["receipts"]


class Expense(SoftDeleteModel):
    """One shared bill (EXP-01). Trip-scoped + soft-deletable."""

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="expenses")
    category = models.ForeignKey(
        "trips.Category", on_delete=models.PROTECT, related_name="expenses"
    )
    # A short human label for the bill — «Таверна у порта», «Паром на Наксос» (UX-08).
    # Optional and blank by default so it is a purely additive migration and nothing existing
    # breaks. Its absence was a real navigability failure, not a cosmetic one: every history row
    # read «Еда · 2026-08-20 · €120.00», so after a week of a 6-person trip there was no way to
    # find "that dinner at the taverna", no way to tell two identical-looking rows apart, and a
    # duplicate entry was invisible. NOT the audit reason and NOT a note on the split — just the
    # name of the bill.
    title = models.CharField(max_length=120, blank=True, default="")
    # The user's bill date (A7 — distinct from the server ``created_at`` audit timestamp).
    date = models.DateField()
    total = models.DecimalField(max_digits=12, decimal_places=2)  # EUR major units (never float)
    # [[person_id, payer_id], ...] frozen AS-OF creation/edit (CC-23 snapshot, Pattern 2).
    # A JSON array of 2-int arrays avoids the jsonb int-vs-str-key trap (Pitfall 6).
    overlay_snapshot = models.JSONField(default=list)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="expenses"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # Marks a record undone straight from the write toast («Отменить», Ф2 §9): the expense is
    # soft-deleted with the system reason AND hidden from the history feed, because a row the
    # user un-did one second after writing it is noise, not history. Its audit trace survives
    # untouched — ``disable()`` still writes the append-only AuditLogEntry with actor + reason,
    # so the undo is recoverable and accountable, just not rendered in the feed.
    #
    # An ORDINARY soft-delete leaves this False and keeps appearing in the feed struck-through
    # with a restore button (``ExpenseViewSet.get_queryset`` uses ``all_objects`` for ``list``
    # exactly so it can) — only the ``list`` action excludes ``hidden_from_feed=True``. One
    # additive boolean, no join, no N+1 (decision D3).
    hidden_from_feed = models.BooleanField(default=False)

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_expense_trip")]
        constraints = [
            # total >= 0 (negative totals are rejected by the engine too — NEGATIVE_TOTAL;
            # the DB check is the belt-and-braces tamper guard, T-03-02). Django 5.1+ uses
            # ``condition=`` (NOT ``check=``) — mirror trips.Person's ck constraint.
            models.CheckConstraint(
                condition=models.Q(total__gte=0), name="ck_expense_total_nonneg"
            ),
        ]

    def __str__(self):
        return f"Expense #{self.pk} {self.total} @ {self.trip}"


class Payment(SoftDeleteModel):
    """One payer's contribution to an expense (1..N per expense — PAY-01/PAY-02)."""

    expense = models.ForeignKey(Expense, on_delete=models.PROTECT, related_name="payments")
    payer = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="payments"
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    # Carry trip_id so the trip-scoped queryset / IsTripMember work uniformly across children.
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="payments")

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_payment_trip")]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(amount__gte=0), name="ck_payment_amount_nonneg"
            ),
        ]

    def __str__(self):
        return f"Payment #{self.pk} {self.amount} by {self.payer_id}"


class Participation(SoftDeleteModel):
    """One person's participation in an expense (FOOD-01/FOOD-02).

    ``ate`` and ``drank`` are independent (mirrors ``ParticipationInput``): a person may be
    neither, either, or both.
    """

    expense = models.ForeignKey(
        Expense, on_delete=models.PROTECT, related_name="participations"
    )
    person = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="participations"
    )
    ate = models.BooleanField(default=True)
    drank = models.BooleanField(default=False)
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="participations")

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_participation_trip")]

    def __str__(self):
        return f"Participation #{self.pk} person={self.person_id} ate={self.ate} drank={self.drank}"


class AlcoholLine(SoftDeleteModel):
    """A single alcohol line on a food bill (FOOD-03).

    ``kind`` values MUST be exactly ``"volume"``/``"item"`` to match ``AlcoholMode`` in
    domain/types.py. ``qty`` is ``Decimal`` (litres for by-volume, count for by-item) —
    NEVER integer/float (CC-47b); wider ``decimal_places=4`` carries by-volume litres.
    """

    KIND_CHOICES = [("volume", "Volume"), ("item", "Item")]

    expense = models.ForeignKey(
        Expense, on_delete=models.PROTECT, related_name="alcohol_lines"
    )
    kind = models.CharField(max_length=8, choices=KIND_CHOICES)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    qty = models.DecimalField(max_digits=12, decimal_places=4)  # litres or count (Decimal)
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="alcohol_lines")

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_alcoholline_trip")]

    def __str__(self):
        return f"AlcoholLine #{self.pk} {self.kind} {self.unit_price}x{self.qty}"


class PersonalItem(SoftDeleteModel):
    """One participant's own dish on a shared bill (Ф2 «Отдельные блюда»).

    The 4th child relation. A personal item is part of the bill ``total`` but is NOT split:
    ``amount`` is charged wholly to ``person`` (and thence to that person's settling payer via
    the overlay), while the remaining ``total − alcohol − Σ personal`` is the shared food that
    the eaters divide. The flagship case: Юля did not eat the shared meze but ordered her own
    €24.40 dish — she pays exactly that, the other five split €108.00, and the two drinkers
    split €54.00 of wine: 108.00 + 24.40 + 54.00 == 186.40.

    ``related_name="personal_items"`` is load-bearing — the Phase-3 service mapper prefetches
    and iterates ``expense.personal_items.all()`` exactly as it does the three sibling children
    (03-RESEARCH Pattern 1).

    ``title`` is DISPLAY-ONLY and never enters the money path (decision D1): the engine DTO
    ``domain.PersonalItemInput`` carries ``person_id`` + ``amount_minor`` and nothing else, so
    a label can never perturb a split. It lives here and in the serializer only.

    MONEY: ``amount`` is a ``DecimalField(max_digits=12, decimal_places=2)`` like every sibling
    money field — never float. The engine additionally rejects a non-positive amount
    (``PERSONAL_ITEM_NOT_POSITIVE``) and an owner with no participation row
    (``PERSONAL_ITEM_UNKNOWN_PERSON``); the DB CHECK below is the belt-and-braces tamper guard
    (T-03-02), mirroring ``ck_expense_total_nonneg``.
    """

    expense = models.ForeignKey(
        Expense, on_delete=models.PROTECT, related_name="personal_items"
    )
    person = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="personal_items"
    )
    # Display-only label — «Отдельно: Юля» (D1). Optional/blank so the row is valid without it.
    title = models.CharField(max_length=120, blank=True, default="")
    amount = models.DecimalField(max_digits=12, decimal_places=2)  # EUR major units (never float)
    # Carry trip_id so the trip-scoped queryset / IsTripMember work uniformly across children.
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="personal_items")

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_personalitem_trip")]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(amount__gte=0), name="ck_personalitem_amount_nonneg"
            ),
        ]

    def __str__(self):
        return f"PersonalItem #{self.pk} {self.amount} for person={self.person_id}"


class Settlement(SoftDeleteModel):
    """A direct payer→payer transfer reducing the pairwise balance (SETTLE-01).

    Folded into ``compute_balances`` as a post-engine signed adjustment (the engine has no
    settlement input). Both ``from_payer`` and ``to_payer`` are ``trips.Person`` payer nodes.
    Trip-scoped + soft-deletable + audited.
    """

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="settlements")
    from_payer = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="settlements_from"
    )
    to_payer = models.ForeignKey(
        "trips.Person", on_delete=models.PROTECT, related_name="settlements_to"
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    date = models.DateField()
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="settlements"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_settlement_trip")]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(amount__gte=0), name="ck_settlement_amount_nonneg"
            ),
        ]

    def __str__(self):
        return f"Settlement #{self.pk} {self.from_payer_id}->{self.to_payer_id} {self.amount}"


class ReceiptPhoto(SoftDeleteModel):
    """An optional receipt photo attached to an expense (RCPT-01 / RCPT-02).

    0..N receipts per expense (multi-page bills). Trip-scoped — the trip is DERIVED via
    ``expense.trip`` (the ``trip`` property below), NOT carried as a column, so the Phase-2
    ``disable()`` / ``write_audit()`` primitives that call ``_trip_of(obj)`` resolve correctly
    without change. Soft-deletable (detach = ``disable()`` + a required reason) and audited
    (upload writes a ``create`` audit entry; detach writes a ``disable`` entry).

    MONEY (CLAUDE.md THE CRITICAL SECTION): Not applicable — receipts carry no money. There is
    deliberately NO money field here (no ``DecimalField``, no minor-unit conversion).
    """

    expense = models.ForeignKey(Expense, on_delete=models.PROTECT, related_name="receipts")
    # Callable storage (re-resolves per access — honors @override_settings(InMemoryStorage) in
    # tests, Pitfall 3); ``upload_to`` keeps the client filename OUT of the storage key root
    # (Django sanitizes the name — the filename never becomes the storage path verbatim).
    file = models.FileField(storage=_receipt_storage, upload_to="%Y/%m/")
    uploaded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="receipt_photos"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["expense"], name="idx_receiptphoto_expense")]

    @property
    def trip(self):
        """Derive the trip via the parent expense (NOT a column).

        Lets ``_trip_of(obj)`` (audit/services.py) and ``write_audit(trip=...)`` / ``disable()``
        resolve the trip uniformly across trip-children without a dedicated ``trip`` FK.
        """
        return self.expense.trip

    def __str__(self):
        return f"ReceiptPhoto #{self.pk} for expense #{self.expense_id}"


class IdempotencyKey(models.Model):
    """Dedupe store for the composite expense-entry POST (A4 / Pitfall 7).

    A plain ``Model`` — NOT a :class:`SoftDeleteModel`: idempotency rows are not user-facing or
    auditable, just an internal ``(trip, key) -> expense`` mapping. The ``UniqueConstraint`` on
    ``(trip, key)`` serializes concurrent double-submits (a racing insert hits the constraint ->
    ``IntegrityError`` -> the service falls back to replaying the now-existing row). The key is
    scoped to the trip, so a replay only ever returns the caller's own trip's expense (closes the
    Idempotency-Key cross-trip replay threat, T-03-08).

    ``payload_hash`` is a stable sha256 hex of the LOGICAL request payload, stored on reserve (G1).
    A replay with the SAME key but a DIFFERENT payload is a client error (the key was reused for a
    different request) -> the service raises ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`` -> HTTP 409. An
    identical payload replays to the same expense. ``max_length=64`` fits a sha256 hex digest.
    """

    trip = models.ForeignKey(
        Trip, on_delete=models.PROTECT, related_name="idempotency_keys"
    )
    key = models.CharField(max_length=255)
    expense = models.ForeignKey(
        Expense, on_delete=models.PROTECT, related_name="idempotency_keys"
    )
    #: sha256 hex of the canonical logical payload (G1); compared on replay to detect key reuse.
    payload_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["trip", "key"], name="uq_idempotency_trip_key"
            )
        ]
        indexes = [
            # The TTL garbage collector's only predicate is ``created_at__lt`` (see
            # ``cleanup_idempotency_keys``), and until this index existed that meant a full scan of
            # a table designed to grow without bound. Cheap to add, and it is the one query that
            # runs unattended on a schedule with nobody watching it get slower.
            models.Index(fields=["created_at"], name="idx_idem_created_at"),
        ]

    def __str__(self):
        return f"IdempotencyKey {self.key!r} -> expense #{self.expense_id}"
