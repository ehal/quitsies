"""Shared shopping lists — the collaborative surface in front of the ledger (Ф5).

Three models, all trip-scoped, mirroring the Phase-2/3 conventions:

* :class:`ShoppingList` — one named list («Супермаркет», «Винный магазин»). Soft-deletable.
  ACTIVE vs ARCHIVED is ``archived_at`` (nullable), NOT the inherited ``status``: ``status`` is
  the project-wide soft-delete flag (active/disabled) and overloading it with a third meaning
  would make every ACTIVE-only manager query silently include archived lists. A list archived by
  checkout also carries the ``expense`` it became.
* :class:`ListItem` — one line on a list, with a free-text quantity («×2», «2 кг»), an alcohol
  flag, and the two people the design puts on the row: who ADDED it (always) and who CHECKED it
  (after the tick). Soft-deletable.
* :class:`ListPresence` — «Толя и Вика сейчас в списке». Deliberately EPHEMERAL: a heartbeat
  row per (list, user) that is overwritten on every beat and read with a freshness window. It is
  the ONE model here that is neither soft-deletable nor audited, because it records no fact — it
  is a liveness ping that is wrong the moment it is a second old.

MONEY: there is NONE here, by design. A shopping list carries titles and quantities as TEXT
(«2 кг» is a note to a human at a market stall, not a number the ledger multiplies). The only
money in this app is the checkout total, which never lands in a column here — it goes straight
into ``apps.expenses`` through ``create_expense``. So this module has no ``DecimalField`` and no
minor-unit conversion, and cannot become a second place where money is computed.

AUDIT SCOPE (a deliberate narrowing of the project-wide "audit every write" rule):
    The rule exists to make LEDGER changes accountable. A shopping list is not the ledger: a
    six-person trip ticks a few hundred checkboxes a week, and writing an AuditLogEntry per tap
    would bury the expense edits the log exists to preserve (the same "an audit row that records
    no change is noise in the one log that has to stay readable" argument
    ``trips.services.update_category`` makes). So the audited actions here are exactly the ones
    that are accountable or money-adjacent — creating a list, soft-deleting a list or an item,
    REWRITING an item's text, and the CHECKOUT (which archives the list and mints an expense; the
    expense itself is audited by ``create_expense``). Adding an item and ticking a box are not
    audited. Soft-delete still applies everywhere: nothing in this app is ever hard-deleted.

    The narrowing is about VOLUME, not about accountability, which is why the item EDIT is on the
    audited side: a tick is one bit that the row itself already attributes and that a shopper flips
    dozens of times an hour, while rewriting somebody else's line changes what the group believes
    it agreed to buy and happens a handful of times a trip.

LAST-WRITE-WINS (the offline-queue contract): ``ListItem.state_at`` is the CLOCK for the check
state — set on every check-state change, never cleared. A mutation arriving from an offline queue
carries the client's ``state_at``; the service keeps the row with the LATER timestamp, so two
phones that ticked the same item while offline converge on one answer, and ``checked_by_person``
shows whose tick won.
"""

from django.conf import settings
from django.db import models

from apps.common.models import SoftDeleteModel
from apps.trips.models import Person, Trip


class ShoppingList(SoftDeleteModel):
    """One named shopping list inside a trip (Л1/Л2)."""

    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="shopping_lists")
    name = models.CharField(max_length=80)
    # «Винный магазин» — every item added here is alcohol by default (the flag is removable per
    # item). Drives the «алкоголь» tag on the list card and the quick-add default.
    is_alcohol = models.BooleanField(default=False)
    # ARCHIVED == archived_at IS NOT NULL. See the module docstring for why this is not ``status``.
    archived_at = models.DateTimeField(null=True, blank=True)
    # The expense this list became at checkout. Set together with ``archived_at``; a list can be
    # archived WITHOUT an expense (a list closed by hand), but never carry an expense while active.
    expense = models.ForeignKey(
        "expenses.Expense",
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="shopping_lists",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="shopping_lists"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    # «обновлено только что» on the list card. Bumped by the service on every item write too
    # (``touch()``), not just on a list-row save — the freshness a shopper reads is about the
    # ITEMS, and a list whose rows changed a second ago must not claim it was last touched at
    # creation.
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-id"]
        indexes = [models.Index(fields=["trip"], name="idx_shoplist_trip")]
        constraints = [
            # An expense without an archive date would be a list that is simultaneously live and
            # already turned into money — the one state the checkout must never leave behind.
            models.CheckConstraint(
                condition=models.Q(expense__isnull=True) | models.Q(archived_at__isnull=False),
                name="ck_shoplist_expense_implies_archived",
            ),
        ]

    @property
    def is_archived(self) -> bool:
        return self.archived_at is not None

    def touch(self):
        """Bump ``updated_at`` (auto_now fires on a targeted save) after an item write."""
        self.save(update_fields=["updated_at"])

    def __str__(self):
        return f"{self.name} @ {self.trip}"


class ListItem(SoftDeleteModel):
    """One line on a shopping list (Л2)."""

    shopping_list = models.ForeignKey(
        ShoppingList, on_delete=models.PROTECT, related_name="items"
    )
    # Carried (not derived through ``shopping_list``) so the trip-scoped queryset / IsTripMember
    # work uniformly across children, exactly as Payment/Participation carry theirs.
    trip = models.ForeignKey(Trip, on_delete=models.PROTECT, related_name="shopping_items")
    title = models.CharField(max_length=120)
    # FREE TEXT, never a number: «×2», «2 кг», «пара пучков». The parser that produces it is a
    # client-side convenience (see frontend features/shopping/parseItemLine.ts); the server stores
    # whatever tail the human left, so an unparsed quantity is preserved rather than dropped.
    qty_text = models.CharField(max_length=32, blank=True, default="")
    is_alcohol = models.BooleanField(default=False)

    # WHO. Two pairs of columns, on purpose: the USER is the accountable actor (and the only thing
    # that always exists), while the PERSON is what the design renders — the duet avatar. A viewer
    # who has not claimed a participant yet has no Person, so the person columns are nullable and
    # the row simply shows no avatar rather than borrowing someone else's colour.
    #
    # «ADDED» IS FROZEN. A rewrite never moves this pair. Whoever first put the line on the list
    # really did put it there, and that is not undone by somebody else changing the words — the
    # product-wide rule is that the FIRST author stays visible and the person who edited is a
    # SEPARATE fact, exactly as ``Payment.payer`` (whose money) and ``Payment.recorded_by`` (who
    # filed it) are two columns rather than one that overwrites the other. The editor lives in
    # ``edited_by`` below, so «Вода · 1 бут» is never attributed to the person who typed «Вино ·
    # 3 бут» AND the person who typed it does not vanish from the row.
    added_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="added_list_items"
    )
    added_by_person = models.ForeignKey(
        Person,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="added_list_items",
    )

    # WHO LAST REWROTE IT — the other half of the pair above, and the shopping-list twin of
    # ``Payment.recorded_by``: an added fact, never a replacement for the first one. NULL means the
    # row has never been rewritten (which is most rows) — and it also means "we were not recording
    # this yet" for every row written before the column existed, because the migration is purely
    # additive and back-fills nothing. An invented editor would be exactly the fiction the ledger
    # exists to prevent.
    #
    # Two columns again, for the same reason ``added_by`` needs two: the USER is the accountable
    # actor and always exists, the PERSON is what the row RENDERS, and an editor who has not
    # claimed a participant yet has no Person — so the row shows no second face rather than
    # borrowing somebody else's colour.
    edited_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.PROTECT,
        related_name="edited_list_items",
    )
    edited_by_person = models.ForeignKey(
        Person,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="edited_list_items",
    )

    is_checked = models.BooleanField(default=False)
    checked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="checked_list_items",
    )
    checked_by_person = models.ForeignKey(
        Person,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="checked_list_items",
    )
    #: When it was put in the basket. NULL while unchecked (the design shows the tick avatar only
    #: after the tick), so it cannot double as the LWW clock — ``state_at`` does that.
    checked_at = models.DateTimeField(null=True, blank=True)
    #: The LWW clock: the moment the check state last CHANGED, in either direction. Never null,
    #: never cleared. See the module docstring.
    state_at = models.DateTimeField()

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        # Insertion order — a list that reshuffles between polls is unusable while shopping.
        ordering = ["id"]
        indexes = [
            models.Index(fields=["shopping_list"], name="idx_listitem_list"),
            models.Index(fields=["trip"], name="idx_listitem_trip"),
        ]
        constraints = [
            # checked_at is the "when it went in the basket" fact; carrying one without the flag
            # (or the flag without the moment) makes «кто и когда отметил» unanswerable, which is
            # the whole point of the two avatars on the row.
            models.CheckConstraint(
                condition=(
                    models.Q(is_checked=True, checked_at__isnull=False)
                    | models.Q(is_checked=False, checked_at__isnull=True)
                ),
                name="ck_listitem_checked_pair",
            ),
        ]

    def __str__(self):
        return f"{self.title} @ {self.shopping_list_id}"


class ListPresence(models.Model):
    """A liveness heartbeat: this user has this list open right now (Л1/Л2 presence).

    A plain ``Model`` — NOT a :class:`SoftDeleteModel` and NOT audited. It stores no fact worth
    keeping: one row per (list, user), overwritten on every beat, read through a freshness window
    (``services.PRESENCE_WINDOW``). ``on_delete=CASCADE`` is safe precisely because nothing here is
    ever hard-deleted — lists are soft-deleted, so the cascade is a tidy-up path that never fires
    in normal operation.
    """

    shopping_list = models.ForeignKey(
        ShoppingList, on_delete=models.CASCADE, related_name="presence"
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="list_presence"
    )
    #: The participant to render. Nullable for the same reason as ``ListItem.added_by_person``.
    person = models.ForeignKey(
        Person, null=True, blank=True, on_delete=models.SET_NULL, related_name="list_presence"
    )
    last_seen_at = models.DateTimeField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["shopping_list", "user"], name="uq_presence_list_user"
            ),
        ]
        indexes = [models.Index(fields=["shopping_list"], name="idx_presence_list")]

    def __str__(self):
        return f"presence u{self.user_id} @ list {self.shopping_list_id}"
