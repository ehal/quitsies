"""Expense split: the food / alcohol / personal sub-split with INDEPENDENT component rounding.

``split_expense`` resolves the alcohol component ONCE (aggregating every alcohol line BEFORE
the single split — CC-15 / CC-47c) and the personal component ONCE (Σ of the personal line
items — Ф2), derives ``food = total - alcohol - personal``, validates the arithmetic inputs
(CORNER-CASES §1.7 — reject, don't absorb), then splits the two SHARED components
INDEPENDENTLY through the canonical ``apply_rounding`` allocator: food over the resolved
EATER set, alcohol over the resolved DRINKER set. The already-rounded shares are summed
per individual — the per-person grand total is a plain integer sum and is NEVER re-rounded
(the double-rounding trap; CC-43 / CC-48 / PITFALLS Pitfall 3).

Personal line items are the third money layer and the one exception to "everything divides
through the allocator": a dish is charged WHOLLY to its owner, so its amount is already exact
and NEVER enters ``apply_rounding`` (CC-73..CC-78). Co-rounding a dish together with the
shared-food component would re-open the very double-rounding trap the independent-component
design closes.

The IEEE-754 binary type is banned here (CC-47b — enforced by ``tests/domain/test_purity.py``):
the by-volume product quantizes through ``resolve_volume_line_minor`` (ROUND_HALF_UP once),
and every other value is an ``int``. There is NO hardcoded scale — the engine works in opaque
integer minor units (CC-29 / CC-54).

Three of the product's most dangerous bugs are pinned here:

* The alcohol tie-break sorts drinkers by their real ``person_id`` in the GLOBAL id space, NOT
  a local ``0..k`` index — the penny lands on the lowest-id drinker (CC-08). This is automatic
  because ``apply_rounding`` keys on the ``person_id`` we pass it.
* Components are rounded INDEPENDENTLY and the per-person sum can legitimately diverge from a
  single grand-total split (CC-48 is 3335/3333/3333, never 3334/3334/3333).
* The per-component participant guards key off the RESOLVED integer component, so a qty=0
  alcohol line is benign (CC-49) while a positive component with no drinker is rejected (CC-09).
"""

from __future__ import annotations

from decimal import Decimal

from domain.errors import (
    ALCOHOL_EXCEEDS_TOTAL,
    ALCOHOL_LINE_INVALID,
    ALCOHOL_REQUIRES_DRINKER,
    FOOD_REQUIRES_EATER,
    NEGATIVE_TOTAL,
    NO_PARTICIPANTS,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PAYMENTS_SUM_MISMATCH,
    PERSONAL_EXCEEDS_TOTAL,
    PERSONAL_ITEM_NOT_POSITIVE,
    PERSONAL_ITEM_UNKNOWN_PERSON,
    DomainValidationError,
)
from domain.money import apply_rounding, resolve_volume_line_minor
from domain.types import AlcoholMode, ExpenseInput


def _resolve_alcohol_component(e: ExpenseInput) -> int:
    """Resolve the integer alcohol component, aggregating ALL lines BEFORE any split.

    ``is_food=False`` (Store / Excursion / rental) has no alcohol path -> 0 (CC-39). Otherwise
    each line is FIRST validated (reject, don't absorb) then resolves to its own integer
    minor-unit product, and the products are summed:

    * by-volume: ``resolve_volume_line_minor(price, qty)`` quantizes ``price * qty`` ROUND_HALF_UP
      exactly once per line (CC-45b), in Decimal/integer math so the IEEE-754 binary trap cannot
      occur (CC-47b: ``0.29 * 7`` would yield ``2.0299999999999998`` -> 202 instead of 203).
    * by-item: ``price * count`` (count is a NON-NEGATIVE WHOLE number of shots / bottles).

    Line validation (CR-03 / WR-02): a negative ``unit_price_minor`` or negative ``qty``
    resolves to a NEGATIVE component that bypasses both downstream guards
    (``alcohol > total`` is false for a negative, and ``alcohol > 0`` is false so the
    drinker guard never fires), making ``food = total - (negative) > total`` with negative
    alcohol shares — directly violating INV-2 and "no negative shares ever" (CC-11 / §1.7).
    A by-item ``qty`` that is not a whole number would be silently truncated by ``int()``
    (``2.9 -> 2``), a silent corruption of a money-determining count. Both are rejected with
    ``ALCOHOL_LINE_INVALID`` so the component is always ``>= 0`` and exact.

    Because each line is its own already-quantized integer product, summing them is the
    round-once-on-the-combined-component behavior CC-47c demands (no second rounding of the sum).
    """
    if not e.is_food:
        return 0
    component = 0
    for line in e.alcohol_lines:
        if line.unit_price_minor < 0:
            raise DomainValidationError(
                ALCOHOL_LINE_INVALID,
                f"alcohol line unit price must be >= 0 (got {line.unit_price_minor})",
            )
        if line.qty < 0:
            raise DomainValidationError(
                ALCOHOL_LINE_INVALID,
                f"alcohol line quantity must be >= 0 (got {line.qty})",
            )
        if line.mode is AlcoholMode.BY_VOLUME:
            component += resolve_volume_line_minor(line.unit_price_minor, line.qty)
        else:  # BY_ITEM: price * count — the count must be a whole number (no silent truncation).
            if line.qty != int(line.qty):
                raise DomainValidationError(
                    ALCOHOL_LINE_INVALID,
                    f"by-item alcohol quantity must be a whole number (got {line.qty})",
                )
            component += line.unit_price_minor * int(line.qty)
    return component


def _resolve_personal_shares(e: ExpenseInput) -> dict[int, int]:
    """Resolve ``person_id -> summed personal-item amount``, validating every item (Ф2).

    Personal line items are the "own dish on a shared bill" layer: each amount is charged
    WHOLLY to its owner and is EXACT — it never passes through ``apply_rounding`` (co-rounding
    it with the shared-food component would reintroduce the CC-43 / CC-48 double-rounding
    trap). Multiple items for one person SUM (the UI allows «Ещё блюдо» without limit), which
    is plain integer addition and therefore also exact.

    NOT gated on ``is_food`` (D2), unlike the alcohol path: a store/excursion bill with a
    personal item is unusual but must never be silently dropped, because the dropped amount
    would disappear from ``split_expense``'s output and break INV-1 with no exception.

    Validation (reject, don't absorb):

    * ``amount_minor <= 0`` -> ``PERSONAL_ITEM_NOT_POSITIVE``. A 0 row is meaningless; a
      negative one is a hidden credit that would push the shared-food component ABOVE the
      bill total, past every downstream bound (the CR-03 negative-alcohol-line shape).
    * an owner with no ``ParticipationInput`` row -> ``PERSONAL_ITEM_UNKNOWN_PERSON``. This is
      the load-bearing guard of the whole feature: ``split_expense`` builds its result dict by
      iterating ``e.participations``, so an orphan item's money would simply not appear in the
      output — INV-1 violated SILENTLY, no cent visibly missing anywhere. It is an explicit
      ``raise`` and never an ``assert``, because ``python -O`` strips asserts and would
      disable the check in an optimized deployment (the WR-01 precedent in orchestrators.py).

    Args:
        e: The expense whose personal line items to resolve.

    Returns:
        ``dict`` mapping each owning ``person_id`` to the summed integer minor-unit amount of
        their dishes (``{}`` when the expense has no personal items).

    Raises:
        DomainValidationError: ``PERSONAL_ITEM_NOT_POSITIVE`` / ``PERSONAL_ITEM_UNKNOWN_PERSON``.
    """
    if not e.personal_items:
        return {}
    known_ids = {p.person_id for p in e.participations}
    shares: dict[int, int] = {}
    for item in e.personal_items:
        if item.amount_minor <= 0:
            raise DomainValidationError(
                PERSONAL_ITEM_NOT_POSITIVE,
                f"each personal item amount must be > 0 (got {item.amount_minor})",
            )
        if item.person_id not in known_ids:
            raise DomainValidationError(
                PERSONAL_ITEM_UNKNOWN_PERSON,
                f"personal item owner {item.person_id} has no participation row on this "
                f"expense (its amount would vanish from the split)",
            )
        shares[item.person_id] = shares.get(item.person_id, 0) + item.amount_minor
    return shares


def _resolve_personal_component(e: ExpenseInput) -> int:
    """Resolve the integer personal component (Σ of every personal line item) — Ф2.

    Mirrors ``_resolve_alcohol_component``'s arity and purity exactly, so ``orchestrators.py``
    can re-resolve it the same way it re-resolves the alcohol side.
    """
    return sum(_resolve_personal_shares(e).values())


def split_expense(e: ExpenseInput) -> dict[int, int]:
    """Split one expense into ``person_id -> integer minor-unit share`` summing exactly to total.

    The shares satisfy INV-1 (``sum == e.total_minor``) and INV-2
    (``food + alcohol + personal == total``, each component summing to itself exactly). Shared
    food is split over eaters and alcohol over drinkers, rounded INDEPENDENTLY through
    ``apply_rounding``; personal items are added on top as EXACT amounts (never allocated —
    INV-9), and the three layers are summed per individual.

    Validation (reject, don't absorb — CORNER-CASES §1.7), in order:

    1. ``total_minor >= 0`` else NEGATIVE_TOTAL (CC-46).
    2. payments balance the bill: ``sum(amount) == total`` else PAYMENTS_SUM_MISMATCH
       (CC-17 / CC-51 / CC-52); each ``amount > 0`` else PAYMENT_AMOUNT_NOT_POSITIVE (CC-53).
       A zero total with an empty payment set is the accepted no-op (CC-55).
    3. resolve the alcohol component (once) and guard ``alcohol <= total`` else
       ALCOHOL_EXCEEDS_TOTAL (CC-11; equality allowed — CC-10).
    4. resolve the personal component (once, validating each item —
       PERSONAL_ITEM_NOT_POSITIVE / PERSONAL_ITEM_UNKNOWN_PERSON) and guard
       ``alcohol + personal <= total`` else PERSONAL_EXCEEDS_TOTAL (equality allowed: a bill of
       nothing but dishes and drinks leaves shared food at 0 — CC-76).
    5. per-component participant guards on the RESOLVED sets: positive food requires >=1 eater
       else FOOD_REQUIRES_EATER (CC-72); positive alcohol requires >=1 drinker else
       ALCOHOL_REQUIRES_DRINKER (CC-09). A zero component over an empty set is fine
       (CC-40 / CC-55). A positive total with no participants at all -> NO_PARTICIPANTS (CC-34).

    The order of 3 / 4 / 5 is load-bearing. Guard 3 keeps its historical alcohol-only code and
    message; guard 4 is separate so a DISH-driven overflow reports a dish-accurate code instead
    of blaming the alcohol lines. Guard 4 must precede guard 5: a personal-items-only expense
    has ``food == 0``, so FOOD_REQUIRES_EATER (which fires only on ``food > 0``) correctly stays
    silent — the owner pays for their own dish and nobody eats shared food (CC-76). Running
    guard 4 AFTER guard 5 would instead let food go negative and trip NEGATIVE_TOTAL deep inside
    ``apply_rounding`` with a message that names neither dishes nor drinks.

    Args:
        e: The expense to split (validated arithmetic input).

    Returns:
        ``dict`` mapping each participation row's ``person_id`` to its integer minor-unit share
        (a person in neither the eater nor the drinker set and owning no dish gets 0 — CC-49b;
        a non-eating dish owner gets exactly their dish — CC-73).

    Raises:
        DomainValidationError: with a stable ``code`` for each rejection case above.
    """
    # 1. Negative total rejected outright (CC-46): floor-then-distribute is undefined for < 0.
    if e.total_minor < 0:
        raise DomainValidationError(
            NEGATIVE_TOTAL,
            "expense total must be >= 0; model a refund as a separate entry, not a negative split",
        )

    # 2. Payments must balance the bill exactly, and each line must be strictly positive.
    #    A zero total with NO payments is the accepted no-op (CC-55); a 0/negative LINE is not.
    for payment in e.payments:
        if payment.amount_minor <= 0:
            raise DomainValidationError(
                PAYMENT_AMOUNT_NOT_POSITIVE,
                f"each payment amount must be > 0 (got {payment.amount_minor})",
            )
    paid = sum(p.amount_minor for p in e.payments)
    if paid != e.total_minor:
        raise DomainValidationError(
            PAYMENTS_SUM_MISMATCH,
            f"sum(payments) {paid} must equal expense total {e.total_minor}",
        )

    # 3. Resolve the alcohol component ONCE (lines aggregated before the split) and bound it.
    alcohol_component = _resolve_alcohol_component(e)
    if alcohol_component > e.total_minor:
        raise DomainValidationError(
            ALCOHOL_EXCEEDS_TOTAL,
            f"alcohol component ({alcohol_component}) cannot exceed bill total ({e.total_minor})",
        )

    # 4. Resolve the personal line items ONCE (validating each) and bound the two non-shared
    #    layers TOGETHER. Separate from guard 3 on purpose: an alcohol-only overflow keeps its
    #    historical ALCOHOL_EXCEEDS_TOTAL, while a dish-driven one reports PERSONAL_EXCEEDS_TOTAL.
    #    Equality is allowed (shared food 0 — the CC-10 boundary, one layer up).
    personal_shares = _resolve_personal_shares(e)
    personal_component = sum(personal_shares.values())
    if alcohol_component + personal_component > e.total_minor:
        raise DomainValidationError(
            PERSONAL_EXCEEDS_TOTAL,
            f"alcohol ({alcohol_component}) + personal items ({personal_component}) cannot "
            f"exceed bill total ({e.total_minor})",
        )
    food_component = e.total_minor - alcohol_component - personal_component

    # Resolve the participation sets — guards key off these RESOLVED sets, never list length.
    eaters = {p.person_id for p in e.participations if p.ate}
    drinkers = {p.person_id for p in e.participations if p.drank}

    # 5a. A positive total with NO participation rows at all is an undefined split (CC-34: the
    #     UI sent no participants). CC-72 (rows exist but all toggled off) is NOT this case — it
    #     falls through to the per-component guard, which keys on the RESOLVED eater set.
    if e.total_minor > 0 and not e.participations:
        raise DomainValidationError(
            NO_PARTICIPANTS,
            "an expense with a positive total must have at least one participant",
        )
    # 5b. Per-component guards: a POSITIVE component needs >=1 member of its RESOLVED set; a ZERO
    #     component over an empty set is permitted (CC-40 food 0 / CC-55 total 0 / CC-49 alc 0 /
    #     CC-76 a dishes-only bill). Evaluated on the resolved sets, not list length, so CC-72
    #     (all toggled off, food>0) rejects with FOOD_REQUIRES_EATER (not NO_PARTICIPANTS).
    if food_component > 0 and not eaters:
        raise DomainValidationError(
            FOOD_REQUIRES_EATER,
            "a positive food component requires at least one eater",
        )
    if alcohol_component > 0 and not drinkers:
        raise DomainValidationError(
            ALCOHOL_REQUIRES_DRINKER,
            "a positive alcohol component requires at least one drinker",
        )

    # Split each component INDEPENDENTLY through the canonical allocator. Equal weights make the
    # ideal shares tied WITHIN a component, so apply_rounding's id-ASC tie-break sends the penny
    # to the lowest-id member — keyed on the GLOBAL person_id we pass it (CC-08), not a local
    # 0..k index. apply_rounding({}, c) -> {} so an empty set never divides by zero (CC-40).
    food_shares = apply_rounding(_equal_weights(food_component, eaters), food_component)
    alcohol_shares = apply_rounding(_equal_weights(alcohol_component, drinkers), alcohol_component)

    # Sum the three layers per individual: the two already-rounded shared components plus the
    # EXACT personal amount (which never touched the allocator — INV-9). EVERY participation row
    # appears; a person in neither set who owns no dish sums three missing keys -> 0 (CC-49b),
    # while a non-eating dish owner gets exactly their dish (CC-73). The per-person grand total is
    # a plain int sum and is NEVER re-rounded (the double-rounding trap; CC-43 / CC-48).
    #
    # Every personal share IS reachable here: _resolve_personal_shares rejected any owner without
    # a participation row, so no dish money can fall outside this comprehension (INV-1).
    return {
        p.person_id: food_shares.get(p.person_id, 0)
        + alcohol_shares.get(p.person_id, 0)
        + personal_shares.get(p.person_id, 0)
        for p in e.participations
    }


def _equal_weights(component_minor: int, ids: set[int]) -> dict[int, Decimal]:
    """Equal ideal shares ``Decimal(component) / n`` per id for one component.

    Equal weights make every ideal share tied within the component, so the only differentiator
    in ``apply_rounding`` is its secondary tie-break (person_id ASC) — the penny lands on the
    lowest-id member. ``{}`` for an empty set so ``apply_rounding`` returns ``{}`` (CC-40).
    """
    if not ids:
        return {}
    share = Decimal(component_minor) / len(ids)
    return {pid: share for pid in ids}


def per_head_nominal(component_minor: int, members: int) -> int:
    """The per-head DISPLAY nominal for one component split equally over ``members`` people.

    The expense card says «Общее €108.00 · на пятерых — по €21.60»: one number standing for
    "what one person's share of this layer costs". The ledger has no such number — a component
    that does not divide evenly is distributed by ``apply_rounding`` into shares that differ by
    one minor unit (132.40 over six eaters is 22.07 ×4 + 22.06 ×2, CC-43), and the client is
    forbidden from deriving money of its own (CLAUDE.md §5). So the sentence's number is computed
    HERE, in the engine, and travels to the screen as a server string like every other amount.

    The value is the LARGEST share the equal-weight distribution produces — ``ceil(c / n)``. That
    is the honest reading of «по €X»: nobody in the layer pays more than it, and at most one minor
    unit less. It is a DISPLAY figure only: it is never summed, never netted, and never feeds a
    balance. ``split_expense`` remains the sole source of what anyone actually owes.

    Args:
        component_minor: the layer's integer minor-unit total (food or alcohol); must be >= 0.
        members: how many people share it (eaters / drinkers); must be >= 0.

    Returns:
        The per-head nominal in integer minor units, or ``0`` when nobody shares the layer —
        an empty layer has no per-head reading, and 0 is the value the caller omits the line for
        (never a division by zero).

    Raises:
        DomainValidationError: NEGATIVE_TOTAL for a negative component (the same rejection
            ``split_expense`` makes — a negative layer is undefined, not "a refund").
    """
    if component_minor < 0:
        raise DomainValidationError(
            NEGATIVE_TOTAL,
            f"a component must be >= 0 to have a per-head nominal (got {component_minor})",
        )
    if members <= 0:
        return 0
    # Ceiling division on non-negative ints — the largest share apply_rounding hands out when the
    # ideal shares are tied (r members get q+1, the rest q; max == q + (1 if r else 0) == ceil).
    return -(-component_minor // members)
