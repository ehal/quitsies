"""Frozen-dataclass DTOs — the immutable seam between the engine and the future Django repo.

All DTOs are ``@dataclass(frozen=True, slots=True)``: immutable (mutating a field raises
``FrozenInstanceError``) and hashable (every collection field is a ``tuple[...]``, never a
``list``). Money is integer **minor units** of opaque scale — the IEEE-754 binary type is
banned in this module (CC-47b) and there is NO hardcoded ``÷100`` (CC-29 / CC-54).
Alcohol-line quantity is ``Decimal`` (litres for by-volume, count for by-item), and the
``int`` / ``Decimal`` types alone carry money — see CC-47b.

Phase 2 models / Phase 3 serializers translate ORM rows <-> these DTOs; the engine itself
never imports Django (enforced by the import-linter purity contract).
"""

from dataclasses import dataclass
from decimal import Decimal
from enum import Enum

from domain.errors import OVERLAY_DUPLICATE_PERSON, DomainValidationError


@dataclass(frozen=True, slots=True)
class ParticipationInput:
    """One person's participation in a single expense.

    ``ate`` and ``drank`` are independent booleans (CORNER-CASES §1.4): a person may be
    neither (present, consumed nothing -> share 0), either, or both.
    """

    person_id: int
    ate: bool
    drank: bool


class AlcoholMode(Enum):
    """How an alcohol line is priced (CORNER-CASES §1.4)."""

    BY_VOLUME = "volume"  # unit_price per L / 0.5L * qty (litres)
    BY_ITEM = "item"  # unit_price * count (shots, bottles, ...)


@dataclass(frozen=True, slots=True)
class AlcoholLineInput:
    """A single alcohol line on a food/restaurant bill.

    ``qty`` is ``Decimal`` — litres (by-volume) or count (by-item) — the IEEE-754 binary
    type is banned here (CC-47b). Lines aggregate to one integer alcohol component BEFORE
    splitting (CC-47c);
    a fractional-cent by-volume product is quantized ROUND_HALF_UP once (CC-45b) in the
    money path, not here.
    """

    mode: AlcoholMode
    unit_price_minor: int
    qty: Decimal


@dataclass(frozen=True, slots=True)
class PaymentInput:
    """One payer's contribution to an expense (1..N payments per expense, CC-16)."""

    payer_person_id: int
    amount_minor: int


@dataclass(frozen=True, slots=True)
class PersonalItemInput:
    """One participant's own dish on a shared bill — charged WHOLLY to that person (Ф2).

    The amount is part of the bill total (``total = food + alcohol + personal``) but is NOT
    split: it is an EXACT integer that never passes through ``apply_rounding``. Co-rounding a
    dish with the shared-food component would reintroduce exactly the double-rounding trap
    (CC-43 / CC-48) the independent-component design exists to prevent.

    ``person_id`` MUST have a ``ParticipationInput`` row on the same expense
    (``PERSONAL_ITEM_UNKNOWN_PERSON``): ``split_expense`` builds its output keyed on the
    participation rows only, so an orphan item's money would silently vanish from the result
    and break INV-1 with no exception raised.

    There is deliberately NO ``title`` here (D1): a title is display-only, never enters the
    money path, and lives on the ORM row / serializer instead — keeping the DTO minimal and
    its equality/hash purely arithmetic.
    """

    person_id: int
    amount_minor: int


@dataclass(frozen=True, slots=True)
class ExpenseInput:
    """A single expense ready for the engine to split.

    ``is_food=False`` (Store / Excursion / rental) skips the alcohol path entirely:
    ``food = total`` split over selected participants (CC-39). Money is integer minor
    units of opaque scale (no hardcoded ÷100 — CC-29 / CC-54).

    ``personal_items`` is the third money layer (Ф2): each dish is charged in full to its
    owner and subtracted from the shared-food component. Unlike alcohol it is NOT gated on
    ``is_food`` (D2) — a silent drop on a store category would make money vanish from
    ``split_expense``'s output. The field is trailing-defaulted so every pre-Ф2 construction
    site (all keyword-based) keeps working with an empty tuple.
    """

    total_minor: int
    is_food: bool
    participations: tuple[ParticipationInput, ...]
    alcohol_lines: tuple[AlcoholLineInput, ...]
    payments: tuple[PaymentInput, ...]
    personal_items: tuple[PersonalItemInput, ...] = ()


@dataclass(frozen=True, slots=True)
class PayerOverlay:
    """Per-expense snapshot of who settles for whom (CORNER-CASES §1.5).

    ``settled_by`` is a tuple of ``(person_id, payer_person_id)`` pairs (tuple, not
    Mapping, so the DTO stays frozen + hashable — research A3). The overlay is snapshotted
    per expense at creation; later trip-config changes never rewrite history (CC-23).

    ``settled_by`` is a FUNCTION: each ``person_id`` maps to exactly one payer (validated at
    construction — WR-03). The map is assumed single-level / terminal (a payer node is not
    itself re-resolved); ``resolve`` does NOT chain, so the service layer is responsible for
    keeping the overlay acyclic. A duplicate ``person_id`` key is rejected here rather than
    silently using the first match (which would differ from dict last-write semantics and
    silently mis-settle).
    """

    settled_by: tuple[tuple[int, int], ...]

    def __post_init__(self) -> None:
        """Reject a duplicate ``person_id`` key (settled_by must be a function — WR-03)."""
        seen: set[int] = set()
        for pid, _payer in self.settled_by:
            if pid in seen:
                raise DomainValidationError(
                    OVERLAY_DUPLICATE_PERSON,
                    f"settled_by must map each person_id once (duplicate person_id {pid})",
                )
            seen.add(pid)

    def resolve(self, person_id: int) -> int:
        """Return ``person_id``'s settling payer, defaulting to ``person_id`` itself.

        An absent mapping entry resolves to the person themselves — the identity overlay
        (CC-21 everyone-for-themselves) and the default for any self-settling person
        (CC-19 / CC-57 absent-payer materialization). Single-level (no chaining): the returned
        payer is terminal and is not itself re-resolved.
        """
        for pid, payer in self.settled_by:
            if pid == person_id:
                return payer
        return person_id


@dataclass(frozen=True, slots=True)
class Edge:
    """A directed "who owes whom" obligation in pairwise-net output (INV-5)."""

    debtor_payer_id: int
    creditor_payer_id: int
    amount_minor: int


@dataclass(frozen=True, slots=True)
class ExpenseBreakdown:
    """The per-expense result of ``compute_expense_breakdown`` (CORNER-CASES §1.6).

    A frozen view of one expense's three derived layers, each a tuple of
    ``(person_id, amount_minor)`` pairs (tuple, not Mapping, so the DTO stays frozen +
    hashable — same rationale as ``PayerOverlay``):

    * ``per_individual`` — each participant's integer share (from ``split_expense``);
      ``Σ == total_minor`` (INV-1).
    * ``per_payer_charge`` — each payer node's rolled-up charge (from ``roll_up_to_payers``).
    * ``per_payer_balance`` — each payer's signed balance ``Σ(paid) − charge`` for this
      expense; positive = is owed, negative = owes; ``Σ == 0`` (INV-4).
    * ``per_payer_paid`` — the ``Σ(paid)`` half of that subtraction, per payer node: what each
      wallet actually fronted, with a dependent's payment already resolved onto the payer it
      settles through. It is surfaced because it is the ONLY honest source for "did this wallet
      front anything?": the raw ``payments`` rows are keyed by the PERSON who paid, and a
      dependent paying for their couple lives in a different key space from every other per-payer
      figure. Reading the two together is how a card ends up saying «не платил» next to a large
      credit balance.
    * ``food_component`` — the integer SHARED-food side of the bill
      (``total − alcohol − personal``, INV-2).
    * ``alcohol_component`` — the integer alcohol side, aggregated BEFORE the split (CC-47c).
    * ``personal_component`` — the integer sum of the personal line items, charged whole to
      their owners and never allocated (Ф2 / INV-9).

    ``food_component + alcohol_component + personal_component == total_minor`` exactly, by
    construction (INV-2). Ф3 added ``per_payer_paid`` and Ф2 the personal layer; the food
    identity is Ф2's, because a bill with dishes no longer partitions in two.
    """

    per_individual: tuple[tuple[int, int], ...]
    per_payer_charge: tuple[tuple[int, int], ...]
    per_payer_balance: tuple[tuple[int, int], ...]
    per_payer_paid: tuple[tuple[int, int], ...] = ()  # Σ(paid) per RESOLVED payer node
    food_component: int = 0  # shared food = total − alcohol − personal (INV-2)
    alcohol_component: int = 0  # integer minor units; aggregated BEFORE the split (CC-47c)
    personal_component: int = 0  # Σ personal items; exact, never allocated (Ф2 / INV-9)
