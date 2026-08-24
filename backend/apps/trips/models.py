"""Trip-scoped domain models — the multi-tenant boundary.

Trip is the tenant root ("epoch"); every other row here carries a ``trip_id`` (Membership,
Person, Category) so trip isolation is enforced at the data layer. Trip and Person are
soft-deletable (:class:`apps.common.models.SoftDeleteModel`) — disabling flips ``status``
to ``disabled`` via the audit service ``disable()`` (02-03); nothing is ever hard-deleted
(DEL-01 / AUDIT-03).

Money/currency: Trip carries an ISO-4217 currency CODE (default ``"EUR"``) — there is NO
hardcoded currency symbol and NO ``÷100`` here (Pitfall 13). Decimal↔minor-unit conversion
is a Phase-3 service-layer concern via ``domain.money``; this layer only stores the code.

THE PAYER OVERLAY (MEMBER-03/04, CC-21):
    ``Person.settled_by`` is a self-FK. ``null`` == self-settling (mirrors
    ``domain.PayerOverlay.resolve`` returning the person themselves when absent). The graph
    is GENERIC and SINGLE-LEVEL — an arbitrary "1 payer + N dependents" shape (a family of
    4, the 6-person/3-payer Greek-island trip) with NO "Couple" entity (ARCHITECTURE
    Anti-Pattern 4). A payer node is itself self-settling; chains (A->B->C) are rejected in
    ``clean()`` + the service ``validate_overlay()``.

TRIP-03 / CC-23 SEAM (read before adding fields here):
    ``settled_by`` is the LIVE trip config ONLY. Phase 2 deliberately stores NO per-expense
    overlay snapshot and binds NO historical balance to ``settled_by`` — reconfiguring it is
    free and rewrites no history. The per-expense ``PayerOverlay`` SNAPSHOT is a Phase-3
    concern (it lives on the Expense, frozen at creation). Do NOT add a snapshot column or
    couple recorded expenses to this field here.
"""

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models

from apps.common.models import SoftDeleteModel


class Trip(SoftDeleteModel):
    """A group trip ("epoch") — the tenant boundary. Soft-deletable."""

    name = models.CharField(max_length=200)
    # ISO-4217 currency CODE (e.g. "EUR", "JPY"), NOT a symbol — Pitfall 13. Conversion to
    # integer minor units happens at the Phase-3 service seam via domain.money.
    currency = models.CharField(max_length=3, default="EUR")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_trips",
    )
    created_at = models.DateTimeField(auto_now_add=True)  # tz-aware (USE_TZ=True)

    def __str__(self):
        return f"{self.name} ({self.currency})"


class Membership(models.Model):
    """Links a User to a Trip with a role — the through-model trip-scoped access filters on.

    ``TripScopedQuerysetMixin.trip_lookup = "trip__memberships__user"`` filters on this.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="memberships",
    )
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="memberships")

    # THE ROLE IS NOW READ, NOT ONLY WRITTEN. ``create_trip`` stamps OWNER on the creator and
    # ``accept_invitation`` stamps MEMBER on everyone who joins by link; for two milestones those
    # were the only two lines in the backend that mentioned the word, so the access policy was
    # modelled and never executed and any member could disable the whole trip. The enforcement
    # lives in ``apps.common.permissions.is_trip_owner`` / ``assert_trip_owner``; the constants are
    # here so the two strings have one home. No ``choices=`` on purpose — it would produce a
    # behaviourless AlterField migration for a value the service layer already constrains.
    ROLE_OWNER = "owner"
    ROLE_MEMBER = "member"

    role = models.CharField(max_length=16, default=ROLE_MEMBER)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["user", "trip"], name="uq_membership_user_trip"),
        ]
        indexes = [models.Index(fields=["trip"], name="idx_membership_trip")]

    def __str__(self):
        return f"{self.user} @ {self.trip} ({self.role})"


class Person(SoftDeleteModel):
    """A trip participant — may link to a User or be a managed (login-less) person.

    ``user`` is nullable (MEMBER-01: a managed person has no login). ``settled_by`` is the
    payer overlay self-FK (null == self-settling, CC-21). Soft-deletable.
    """

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="persons")
    display_name = models.CharField(max_length=120)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="persons",
    )
    settled_by = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="dependents",
    )

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_person_trip")]
        constraints = [
            # A person cannot be their own settled_by row (the explicit-self redundant case);
            # null encodes self-settling. (Same-trip + no-chain are FK-graph checks done in
            # clean()/validate_overlay — not expressible as a single-column CheckConstraint.)
            models.CheckConstraint(
                condition=~models.Q(settled_by=models.F("id")),
                name="ck_person_not_self_settled_by",
            ),
        ]

    def clean(self):
        """Validate the live overlay: same-trip payer + single-level (no chains) (Pattern 2).

        ``null`` settled_by is always valid (self-settling). A set payer must (a) belong to
        the same trip and (b) be itself self-settling — a payer whose own ``settled_by`` is
        neither null nor itself would form a chain (rejected).
        """
        super().clean()
        if self.settled_by_id is None:
            return
        # same-trip: the payer must belong to this person's trip (trip isolation).
        if self.settled_by.trip_id != self.trip_id:
            raise ValidationError({"settled_by": "Payer must be in the same trip."})
        # no chains: the payer must itself be self-settling (single-level only).
        payer_settles = self.settled_by.settled_by_id
        if payer_settles not in (None, self.settled_by_id):
            raise ValidationError(
                {"settled_by": "Payer chains are not allowed (single-level overlay only)."}
            )
        # TRIP-2 (symmetric): a person that still has dependents cannot itself become a dependent —
        # that forms a 2-level chain (their_dependents -> self -> payer). ``dependents`` is the
        # ACTIVE-only reverse manager; guard ``self.pk`` (an unsaved Person has no dependents).
        if self.pk and self.dependents.exists():
            raise ValidationError(
                {"settled_by": "A payer with dependents cannot settle via someone else "
                 "(single-level overlay only)."}
            )

    def __str__(self):
        return f"{self.display_name} @ {self.trip}"


class Invitation(SoftDeleteModel):
    """A consented, single-use, expiring invite to join a trip (MEMBER-02).

    THE CONSENT RULE (CR-03) THIS EXISTS TO SATISFY:
        Guided setup deliberately refuses to attach a registered ``user`` to a Person, because
        naming someone else's account in *your* payload is unsolicited membership injection —
        the invitee never agreed. An invitation inverts that: the trip side only offers a link,
        and the ``Membership`` (and the optional ``Person.user`` link) is created by the
        INVITEE's own authenticated request to accept it. Consent is the accept, not the offer.

    THE TOKEN IS NEVER STORED (only its SHA-256):
        ``token_hash`` holds ``sha256(raw).hexdigest()``; the raw token is returned exactly once,
        in the 201 that creates the invitation, and is unrecoverable afterwards. A dump of this
        table therefore grants nobody access to any trip. Plain SHA-256 (not a slow KDF) is
        correct here precisely because the input is 256 bits of ``secrets`` entropy rather than a
        human-chosen password — there is nothing to brute-force offline.

    SOFT-DELETE IS THE REVOCATION MECHANISM:
        Revoking an invite is ``apps.audit.services.disable`` like every other removal in this
        project, so a revocation is soft, audited, actor-attributed and reason-carrying for free.
        The ACTIVE-only default manager then hides revoked rows, which is also why token lookup
        goes through ``objects`` — a revoked token and an unknown token are indistinguishable to
        the caller by construction, not by remembering to write an if-branch.
    """

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="invitations")
    # WHICH participant the invitee becomes. Optional: an invite with no person still grants
    # membership (they can see the trip), but naming one is what makes the invitee's personal
    # balance render, so the UI always sets it.
    person = models.ForeignKey(
        Person,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="invitations",
    )
    #: sha256 hex of the raw token — 64 chars. Globally unique: a token, once issued, can never
    #: be issued again, revoked or not.
    token_hash = models.CharField(max_length=64, unique=True, editable=False)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="created_invitations",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    # Single-use: set together, exactly once, by accept_invitation.
    accepted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="accepted_invitations",
    )
    accepted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_invitation_trip")]
        constraints = [
            # accepted_by / accepted_at are one fact recorded in two columns; a row carrying only
            # half of it would make "is this invite still usable?" ambiguous, and that question is
            # the whole security contract of a single-use token.
            models.CheckConstraint(
                condition=(
                    models.Q(accepted_at__isnull=True, accepted_by__isnull=True)
                    | models.Q(accepted_at__isnull=False, accepted_by__isnull=False)
                ),
                name="ck_invitation_accepted_pair",
            ),
        ]
        ordering = ["-created_at", "-id"]

    def __str__(self):
        return f"invite to {self.trip} ({'accepted' if self.accepted_at else 'pending'})"


class Category(SoftDeleteModel):
    """A trip-scoped expense category — seeded with three defaults, then owned by the trip (UX-10).

    v1 seeded «Еда»/«Магазин»/«Экскурсия» and exposed no way to change them, so a real trip's
    lodging, ferry tickets and taxis all had to be filed under «Магазин» — and the reports screen
    then answered "where did the money go?" with one meaningless bucket. Categories are now
    creatable/renameable/removable per trip through ``/api/categories/``.
    """

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="categories")
    name = models.CharField(max_length=80)
    # Drives ``ExpenseInput.is_food`` — the engine's alcohol-path gate (Pitfall 4): alcohol
    # sub-splits are allowed only for food-type categories. ``default=False`` so the additive
    # migration applies without prompting for an existing-rows default; per-trip seeding sets
    # Food=True (Phase 3 Wave 3).
    #
    # UX-10 CAVEAT (the one thing that is NOT snapshotted): unlike the payer overlay, which each
    # Expense freezes at write time (CC-23), this flag is read LIVE on every balance recompute. So
    # turning it OFF once expenses exist would silently re-split history — guarded at the write
    # surface by ``apps.expenses.services.assert_alcohol_flag_removable``. The CC-23-consistent
    # fix (an ``is_food`` snapshot column on Expense) is deliberately deferred: it is a data
    # migration touching the single line the whole correctness story hangs on.
    supports_alcohol = models.BooleanField(default=False)

    # --- Ф6: WHICH ENTRY SHAPE THIS CATEGORY USES --------------------------------------------- #
    # «plain» is a bill: money already spent, split now. «booking» adds the prepayment pattern — a
    # full price, a deposit that is the only thing balances see, a deadline and a «внести остаток»
    # (Э1-Э4). «stay» is a booking that also has a roof: check-in/check-out (and so nights and a
    # per-night figure), an address, a listing link and a refundable deposit that is NOT split
    # (Ж1-Ж2).
    #
    # THIS IS A FLAG, NOT A NAME MATCH, for the same reason ``supports_alcohol`` is: UX-10 removed
    # the closed 'food'|'store'|'exc' vocabulary precisely because a trip's own «Вилла в Ханье»
    # category could never join it. Deriving the booking form from ``name =~ /жиль|hotel/`` would
    # put that coupling straight back, and a trip that files its lodging under «Дом у моря» would
    # silently get the plain form. The seeds set it (Экскурсия=booking, Жильё=stay); every other
    # category — seeded or invented — starts «plain» and can be promoted from trip settings.
    #
    # LIVE, NOT SNAPSHOTTED — and unlike ``supports_alcohol`` that is safe: ``kind`` decides which
    # FIELDS the form offers and which panels the card draws. It feeds NO money path (a Booking row
    # is what makes an expense a booking, and the row survives a category re-kind), so changing it
    # cannot re-split a recorded bill. The one thing it must not do is orphan data, which is why
    # demoting a category still carrying bookings is refused at the write surface
    # (``assert_category_kind_demotable``).
    KIND_PLAIN = "plain"
    KIND_BOOKING = "booking"
    KIND_STAY = "stay"
    KIND_CHOICES = [
        (KIND_PLAIN, "Plain expense"),
        (KIND_BOOKING, "Booking (prepayment)"),
        (KIND_STAY, "Stay (booking + dates, address, deposit)"),
    ]
    kind = models.CharField(max_length=8, choices=KIND_CHOICES, default=KIND_PLAIN)

    @property
    def supports_booking(self) -> bool:
        """True when this category's expenses may carry a Booking row (prepayment pattern)."""
        return self.kind in (self.KIND_BOOKING, self.KIND_STAY)

    @property
    def supports_stay(self) -> bool:
        """True when this category's bookings may additionally carry stay/deposit fields."""
        return self.kind == self.KIND_STAY

    class Meta:
        # A user-managed list needs a stable order, or the picker tiles reshuffle between requests.
        # Insertion order (id) keeps the three seeds in their documented order and appends new ones.
        ordering = ["id"]
        indexes = [models.Index(fields=["trip"], name="idx_category_trip")]
        constraints = [
            # Two ACTIVE «Такси» in one trip make an expense's category unreadable (which one is
            # this bill in?) and split the reports into two bars meaning the same thing. PARTIAL —
            # scoped to active rows — because a removed category's name must be free to reuse, and
            # its tombstone still has to keep naming the historical expenses that point at it.
            models.UniqueConstraint(
                fields=["trip", "name"],
                condition=models.Q(status="active"),
                name="uq_category_trip_name_active",
            ),
        ]

    def __str__(self):
        return f"{self.name} @ {self.trip}"
