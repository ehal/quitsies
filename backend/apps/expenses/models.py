"""Ledger models — the persistence layer the Phase-3 service maps to the pure engine.

Trip-scoped, soft-deletable models (:class:`apps.common.models.SoftDeleteModel` supplies
``status`` + the ``objects``/``all_objects`` dual managers — disabling flips ``status`` to
``disabled`` via the audit service ``disable()``; nothing is hard-deleted). The two exceptions
are :class:`IdempotencyKey` and :class:`Booking`, and each says in its own docstring why it is a
plain ``Model``:

* :class:`Expense` — one bill: category, the user's ``date``, the ``total``, and the
  per-expense ``overlay_snapshot`` frozen at creation and never rewritten afterwards, only
  extended with names it did not have (CC-23 — a later live ``settled_by`` change never rewrites
  historical balances, and neither does an edit).
* :class:`Payment` / :class:`Participation` / :class:`AlcoholLine` / :class:`PersonalItem` —
  the child rows the Wave-2 service mapper iterates as ``expense.payments.all()`` /
  ``expense.participations.all()`` / ``expense.alcohol_lines.all()`` /
  ``expense.personal_items.all()`` (the ``related_name``s are load-bearing — 03-RESEARCH
  Pattern 1).
* :class:`Settlement` — a direct payer→payer transfer (SETTLE-01), folded into balances
  post-engine.
* :class:`Booking` / :class:`ExpenseMessage` — Ф6. A booking is the FULL price of something held
  with a deposit, kept deliberately OUTSIDE the ledger (the expense still records only what was
  actually paid); a message is one line of the card's discussion thread, optionally pinned as a
  dated reminder. See each class for why they are shaped that way.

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
    """Resolve the ``receipts`` storage alias at FIELD-CONSTRUCTION time (see the warning below).

    A callable is still the right thing to pass: ``FileField.deconstruct()`` keeps the callable
    rather than the resolved instance, so a migration does not freeze a backend into its state.

    WHAT IT DOES **NOT** DO — and the comment that used to sit here claimed the opposite, which
    cost the test suite 2000 stray files on disk: it does NOT re-resolve per access.
    ``FileField.__init__`` calls the callable ONCE, when the class body is executed at import, and
    keeps the returned instance for the life of the process. So
    ``@override_settings(STORAGES=...)`` in a test NEVER reaches this field — the swap happens
    long after the field has its storage — and every "in-memory" receipt test was writing real
    bytes into ``backend/media/receipts``. A test that wants an isolated store must patch the
    FIELD's ``storage`` attribute (``monkeypatch.setattr(field, "storage", InMemoryStorage())``),
    which is what the writes actually go through; ``tests/backend/test_receipts_api.py`` shows the
    fixture.
    """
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
    # [[person_id, payer_id], ...] frozen AS-OF CREATION (CC-23 snapshot, Pattern 2). An edit may
    # only APPEND a person the bill has never named — every pair already here is permanent, or a
    # title fix would re-resolve recorded money through today's «кто за кого платит» graph (it did;
    # see ``services._extend_overlay_snapshot``).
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
    # Ф6 — WHEN this particular contribution was handed over. Optional and null by default, so the
    # migration is purely additive and every payment recorded before Ф6 stays valid.
    #
    # It exists because a booking is the first expense whose payments do NOT all happen on the
    # expense's own ``date``: the €50 deposit goes down on the 21st and the €190 remainder on the
    # 25th, and the card has to say «предоплату внёс Женя · 21.08» and then «остаток внёс Толя ·
    # 25.08». Falling back to ``expense.date`` would date both to the day the booking was made and
    # quietly erase the only fact that makes a part-paid booking legible. NULL means "no separate
    # date recorded" — the reader falls back to the expense date, which is exactly right for an
    # ordinary one-shot bill.
    paid_on = models.DateField(null=True, blank=True)
    # WHO FILED THIS ROW — the account, not the wallet (review-3 finding 8).
    #
    # ``payer`` is whose money it was; this is who told the app about it, and until now the two
    # were indistinguishable on every surface. «Внести остаток» is open to ANY member and ASKS for
    # the payer rather than assuming the caller, so Женя can book €190 onto Толя's wallet — money
    # Толя may never have handed over — and a ``Payment`` row carrying only ``payer`` recorded that
    # as though Толя had entered it himself. The audit log did carry the actor all along
    # (``_audit_booking_edit``), so nothing was ever untraceable; but the audit log has NO read
    # endpoint, so the fact was unreachable by the six people it exists for. This column is what
    # puts it on the card.
    #
    # NULLABLE, so the migration is purely additive and every payment recorded before this stays
    # valid — an unknown author is an honest "we did not record it then", never a guess.
    #
    # AN EDIT RE-STAMPS IT, deliberately. ``edit_expense`` replaces the child rows wholesale, so the
    # row that exists after an edit was asserted by the editor: the answer to «кто это записал» is
    # the last person who stood behind it. The earlier authors are not lost — every edit's audit
    # entry carries the previous ``_children`` snapshot, actor and reason.
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="payments_recorded",
        null=True,
        blank=True,
    )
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
    # Callable storage — resolved ONCE at import and kept (see ``_receipt_storage``; it does NOT
    # honour ``@override_settings(STORAGES=...)``, whatever an older comment here promised).
    # ``upload_to`` keeps the client filename OUT of the storage key root (Django sanitizes the
    # name — the filename never becomes the storage path verbatim).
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
    """Dedupe store for the money-writing POSTs (A4 / Pitfall 7).

    A plain ``Model`` — NOT a :class:`SoftDeleteModel`: idempotency rows are not user-facing or
    auditable, just an internal ``(trip, key) -> target`` mapping. The ``UniqueConstraint`` on
    ``(trip, key)`` serializes concurrent double-submits (a racing insert hits the constraint ->
    ``IntegrityError`` -> the service falls back to replaying the now-existing row). The key is
    scoped to the trip, so a replay only ever returns the caller's own trip's row (closes the
    Idempotency-Key cross-trip replay threat, T-03-08).

    THE TARGET IS ONE OF TWO THINGS, never both and never neither. It started as a mandatory FK to
    :class:`Expense` because the composite expense POST was the only deduped write; the two other
    money-writing POSTs (``booking/settle`` and ``POST /api/settlements/``) then shipped with no
    dedupe at all, and two identical taps really did book the same €50 twice. ``booking/settle``
    rejoins the existing shape unchanged — its replayable result IS an expense — so only the
    direct payer→payer transfer needed a second target column:

      * ``expense``  — the composite create AND ``booking/settle`` (the settle replays the
        recomputed expense detail, which is exactly what the endpoint returns);
      * ``settlement`` — ``POST /api/settlements/``.

    Both columns are nullable and a ``CHECK`` enforces exactly one of them (``ck_idempotency_one_
    target``). That keeps every pre-existing row valid as written (expense set, settlement NULL)
    while making the new path expressible — the migration is purely additive.

    ``payload_hash`` is a stable sha256 hex of the LOGICAL request payload, stored on reserve (G1).
    A replay with the SAME key but a DIFFERENT payload is a client error (the key was reused for a
    different request) -> the service raises ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`` -> HTTP 409. An
    identical payload replays to the same target. ``max_length=64`` fits a sha256 hex digest. Each
    write path hashes its own ``kind`` marker into the payload, so the same key sent to two
    different endpoints can never hash-collide into a wrong-shaped replay — it is a 409.
    """

    trip = models.ForeignKey(
        Trip, on_delete=models.PROTECT, related_name="idempotency_keys"
    )
    key = models.CharField(max_length=255)
    expense = models.ForeignKey(
        Expense,
        on_delete=models.PROTECT,
        related_name="idempotency_keys",
        null=True,
        blank=True,
    )
    settlement = models.ForeignKey(
        Settlement,
        on_delete=models.PROTECT,
        related_name="idempotency_keys",
        null=True,
        blank=True,
    )
    #: sha256 hex of the canonical logical payload (G1); compared on replay to detect key reuse.
    payload_hash = models.CharField(max_length=64)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["trip", "key"], name="uq_idempotency_trip_key"
            ),
            # Exactly one target. Without this the nullable columns would quietly allow a
            # targetless row (a key reserved against nothing, replaying as a crash) or a
            # double-targeted one (which of the two does the caller get back?).
            models.CheckConstraint(
                condition=(
                    models.Q(expense__isnull=False, settlement__isnull=True)
                    | models.Q(expense__isnull=True, settlement__isnull=False)
                ),
                name="ck_idempotency_one_target",
            ),
        ]
        indexes = [
            # The TTL garbage collector's only predicate is ``created_at__lt`` (see
            # ``cleanup_idempotency_keys``), and until this index existed that meant a full scan of
            # a table designed to grow without bound. Cheap to add, and it is the one query that
            # runs unattended on a schedule with nobody watching it get slower.
            models.Index(fields=["created_at"], name="idx_idem_created_at"),
        ]

    def __str__(self):
        target = (
            f"expense #{self.expense_id}"
            if self.expense_id is not None
            else f"settlement #{self.settlement_id}"
        )
        return f"IdempotencyKey {self.key!r} -> {target}"


class Booking(models.Model):
    """The prepayment overlay on an expense (Ф6, Э1-Э4 / Ж1-Ж2) — a full price the ledger ignores.

    THE ONE IDEA THIS MODEL EXISTS FOR: balances are about money that MOVED. A €240 catamaran held
    with a €50 deposit is €50 of real spending and €190 of intention, so the ``Expense`` records
    €50 — its ``total`` is the sum of its payments exactly as for every other bill, and
    ``split_expense`` divides that and nothing else. The €240 lives HERE, beside the ledger rather
    than inside it, and every screen reading derived from it (the remainder, the projected per-head
    share, «осталось N дней») is a DISPLAY figure that never reaches a balance.

    That is why this is a separate table and not four columns on ``Expense``: an expense with a
    ``full_price`` column would be one careless ``sum(full_price)`` away from a reports screen that
    contradicts the ledger, and the whole correctness claim rests on there being exactly one number
    that means "what this bill cost the group".

    A PLAIN ``Model``, NOT a :class:`~apps.common.models.SoftDeleteModel`, deliberately:

    * it is a 1:1 satellite of the expense, so the expense's own soft-delete already governs its
      visibility — a disabled booking expense contributes 0 to balances and its booking goes with
      it. A second independent ``status`` would let the two disagree ("active booking on a deleted
      expense"), which is a state nothing in the product can render;
    * every mutation here is audited against the EXPENSE (``write_audit(target=expense)``), because
      that is what actually changed as far as the ledger is concerned — «внести остаток» adds a
      Payment and moves the total, «отменить» hides or keeps the expense. The append-only trail the
      brief asks for («след в истории правок») is therefore the expense's own edit history, with
      the booking fields carried in the before/after snapshot.

    ``trip`` is DERIVED via ``expense.trip`` (the property below), not carried as a column — the
    same choice :class:`ReceiptPhoto` makes for the same reason: one owner, no way for the two to
    drift, and ``apps.audit.services._trip_of`` resolves it without a dedicated FK.

    MONEY (CLAUDE.md THE CRITICAL SECTION): ``full_price`` and ``deposit_amount`` are
    ``DecimalField(max_digits=12, decimal_places=2)`` (EUR major units) — never ``FloatField``.
    Minor-unit conversion happens at the service seam via ``domain.money``, never here.
    """

    STATUS_BOOKED = "booked"
    STATUS_PAID = "paid"
    STATUS_CANCELLED = "cancelled"
    BOOKING_STATUS_CHOICES = [
        (STATUS_BOOKED, "Booked (partly paid)"),
        (STATUS_PAID, "Paid in full"),
        (STATUS_CANCELLED, "Cancelled"),
    ]

    #: How a cancelled booking's money ended up. «Вернули» reverses it (the expense is soft-deleted,
    #: so every share drops to zero and the deposit returns to whoever fronted it); «сгорела» keeps
    #: the expense standing, so the loss stays split across the people who were going — which is the
    #: honest outcome, and the reason cancellation needs two buttons rather than one.
    OUTCOME_REFUNDED = "refunded"
    OUTCOME_BURNED = "burned"
    OUTCOME_CHOICES = [
        (OUTCOME_REFUNDED, "Refunded to the payer"),
        (OUTCOME_BURNED, "Burned (loss stays split)"),
    ]

    expense = models.OneToOneField(Expense, on_delete=models.PROTECT, related_name="booking")
    #: What the whole thing costs — NOT what has been paid. ``expense.total`` is the paid side.
    full_price = models.DecimalField(max_digits=12, decimal_places=2)
    #: «Оплатить остаток до» — optional; drives the balances reminder and «осталось N дней».
    due_date = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=9, choices=BOOKING_STATUS_CHOICES, default=STATUS_BOOKED
    )
    #: Set together with ``status="cancelled"``; blank otherwise (see the paired CHECK below).
    cancel_outcome = models.CharField(
        max_length=8, choices=OUTCOME_CHOICES, blank=True, default=""
    )

    # --- Stay fields (category kind "stay" only — Ж1/Ж2) --------------------------------------- #
    #: Both set or both null: half a stay has no nights and no per-night figure to show.
    check_in = models.DateField(null=True, blank=True)
    check_out = models.DateField(null=True, blank=True)
    address = models.CharField(max_length=255, blank=True, default="")
    #: The listing the group booked from. A plain CharField, not URLField: the mockup's
    #: «booking.com/villa-chania-old-town» has no scheme, and refusing to store what the user
    #: pasted would be a validation failure over a decoration. The SERIALIZER is where a hostile
    #: value is neutralised (a javascript:/data: scheme is rejected there — an address bar is not
    #: the only thing an unchecked href can drive).
    listing_url = models.CharField(max_length=500, blank=True, default="")

    # --- Refundable deposit (stay only) --------------------------------------------------------- #
    #: NOT part of the split and NOT part of ``expense.total``: it is money that sits with the
    #: landlord and comes back. It "hangs" on the person who fronted it and is settled by a single
    #: «вернули» tap, which is why it is three columns here rather than a Payment row — a Payment
    #: would land in the ledger and be divided over the group, which is precisely wrong.
    deposit_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    deposit_holder = models.ForeignKey(
        "trips.Person",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="deposits_held",
    )
    deposit_returned_at = models.DateTimeField(null=True, blank=True)
    #: WHO said so. «Вернули» is one tap, open to every member, and it settles the single largest
    #: money fact of the trip that nobody watched happen — the €200 is not in the ledger, so no
    #: balance moves and no arithmetic can contradict a wrong claim. The claimant was recorded here
    #: from day one and reached no screen at all (review-3 finding 16); ``_serialize_booking`` now
    #: publishes it as ``deposit.returned_by``, so the card can name whoever pressed it.
    deposit_returned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="deposits_returned",
    )

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(full_price__gte=0), name="ck_booking_full_price_nonneg"
            ),
            models.CheckConstraint(
                condition=models.Q(deposit_amount__isnull=True)
                | models.Q(deposit_amount__gte=0),
                name="ck_booking_deposit_nonneg",
            ),
            # A cancelled booking must say HOW it was cancelled, and a live one must not claim an
            # outcome. The two columns are one fact; a row carrying half of it makes «что стало с
            # предоплатой?» unanswerable, and that question is the entire point of the Э4 sheet.
            models.CheckConstraint(
                condition=(
                    (models.Q(status="cancelled") & ~models.Q(cancel_outcome=""))
                    | (~models.Q(status="cancelled") & models.Q(cancel_outcome=""))
                ),
                name="ck_booking_cancel_outcome_pair",
            ),
            # Both stay dates or neither: one date alone yields no nights and no per-night price,
            # so the «6 ночей · €120.00/ночь» line would have to render half-blank.
            models.CheckConstraint(
                condition=(
                    models.Q(check_in__isnull=True, check_out__isnull=True)
                    | models.Q(check_in__isnull=False, check_out__isnull=False)
                ),
                name="ck_booking_stay_dates_pair",
            ),
            # Check-out strictly after check-in (the engine's STAY_DATES_INVALID, at the DB).
            models.CheckConstraint(
                condition=(
                    models.Q(check_in__isnull=True)
                    | models.Q(check_out__gt=models.F("check_in"))
                ),
                name="ck_booking_checkout_after_checkin",
            ),
            # A returned deposit must have been a deposit in the first place — a return timestamp
            # with no amount is a reversal of nothing.
            models.CheckConstraint(
                condition=(
                    models.Q(deposit_returned_at__isnull=True)
                    | models.Q(deposit_amount__isnull=False)
                ),
                name="ck_booking_return_needs_deposit",
            ),
        ]

    @property
    def trip(self):
        """Derive the trip via the parent expense (NOT a column) — see :class:`ReceiptPhoto`."""
        return self.expense.trip

    def __str__(self):
        return f"Booking #{self.pk} {self.status} {self.full_price} on expense #{self.expense_id}"


class ExpenseMessage(SoftDeleteModel):
    """One message in an expense's discussion thread, optionally pinned as a dated reminder (Ж2).

    «Обсуждение» is the first thing in this product that is not money, and it earns its place on
    the card for a specific reason: the facts a group needs about a booked villa — the check-out
    time, where the keys go, that the deposit was handed over in cash — have nowhere else to live.
    They are not an audit reason (that explains a correction), not a bill title, and not a note on
    a split. Before this they lived in a chat app where nobody could find them next to the booking
    they were about.

    THE PIN is what turns a message into a reminder: ``pin_at`` is the moment it should start
    surfacing as a banner on EVERYONE's balances screen («напомнит всем 26.08 в 9:00»). Exactly one
    message per expense may be pinned at a time — enforced by the partial UniqueConstraint below,
    not merely by the service clearing the previous pin, because two banners for one booking is a
    state the balances screen has no layout for and a race between two members is exactly how you
    would get there.

    Soft-deletable like everything else in this ledger (DEL-01): a message someone regrets is
    hidden with an actor and a reason, never erased. The partial unique index is scoped to ACTIVE
    rows so a deleted pinned message frees the slot for a new pin.
    """

    expense = models.ForeignKey(Expense, on_delete=models.PROTECT, related_name="messages")
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="expense_messages")
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="expense_messages"
    )
    #: The message body. A CharField (not TextField) with a hard cap: the bubble is a phone-width
    #: card element, and an unbounded field is an easy way to make one member's paste unreadable
    #: for everyone else.
    text = models.CharField(max_length=1000)
    created_at = models.DateTimeField(auto_now_add=True)
    #: When set, this message IS the expense's active pinned reminder (see the class docstring).
    pin_at = models.DateTimeField(null=True, blank=True)
    pinned_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="pinned_expense_messages",
    )

    class Meta:
        # Oldest first: a thread reads top-to-bottom, and the card renders it in that order.
        ordering = ["created_at", "id"]
        indexes = [
            models.Index(fields=["expense"], name="idx_expmsg_expense"),
            models.Index(fields=["trip"], name="idx_expmsg_trip"),
        ]
        constraints = [
            # ONE active pin per expense (see the class docstring). PARTIAL — scoped to pinned +
            # active rows — so unpinned messages are unconstrained and a soft-deleted pin frees the
            # slot.
            models.UniqueConstraint(
                fields=["expense"],
                condition=models.Q(pin_at__isnull=False, status="active"),
                name="uq_expensemessage_one_active_pin",
            ),
            # ``pinned_by`` and ``pin_at`` are one fact in two columns, exactly like the invitation
            # accepted-pair: a pin with no pinner cannot render «закрепил Женя».
            models.CheckConstraint(
                condition=(
                    models.Q(pin_at__isnull=True, pinned_by__isnull=True)
                    | models.Q(pin_at__isnull=False, pinned_by__isnull=False)
                ),
                name="ck_expensemessage_pin_pair",
            ),
        ]

    def __str__(self):
        return f"ExpenseMessage #{self.pk} on expense #{self.expense_id} by {self.author_id}"
