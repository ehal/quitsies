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
    role = models.CharField(max_length=16, default="member")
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


class Category(SoftDeleteModel):
    """A trip-scoped expense category (Food / Store-market / Excursion-rental, extensible)."""

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="categories")
    name = models.CharField(max_length=80)
    # Drives ``ExpenseInput.is_food`` — the engine's alcohol-path gate (Pitfall 4): alcohol
    # sub-splits are allowed only for food-type categories. ``default=False`` so the additive
    # migration applies without prompting for an existing-rows default; per-trip seeding sets
    # Food=True (Phase 3 Wave 3).
    supports_alcohol = models.BooleanField(default=False)

    class Meta:
        indexes = [models.Index(fields=["trip"], name="idx_category_trip")]

    def __str__(self):
        return f"{self.name} @ {self.trip}"
