"""Shared DTO builders + Hypothesis composite strategies for the domain test suite.

Two layers:

1. **Plain-Python builders** (``make_participation``, ``make_payment``, ``make_overlay``,
   ``make_expense``) construct valid DTOs with sensible defaults so the corner-case tests
   in later waves stay terse.

2. **Hypothesis ``@st.composite`` strategies** (``valid_equal_split``, ``valid_expense``,
   ``valid_expense_with_components``, ``valid_expense_with_personal_items``, ``valid_ledger``)
   generate the inputs the Wave-4 property tests consume. They use explicit stable integer
   ``person_id``s and never rely on input ordering (INV-6). Totals are bounded
   (<= 10_000_000) and group sizes small (<= 60) so Hypothesis runs in seconds (per the
   RESEARCH strategy sketch).

   Since Ф2 the generated expenses MAY carry personal line items (own dish on a shared bill),
   always valid by construction — positive, owned by a real participant, and bounded by
   ``total - alcohol`` — so INV-4/INV-5/INV-7/INV-8 are folded over ledgers containing dishes
   and prove the roll-up and netting need no change.
"""

from __future__ import annotations

from decimal import Decimal

from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
    PersonalItemInput,
)
from hypothesis import strategies as st

# Bounds shared by the strategies (keep Hypothesis runs in seconds).
MAX_TOTAL_MINOR = 10_000_000
MAX_GROUP_SIZE = 60
MAX_PERSON_ID = 10_000


# --------------------------------------------------------------------------- #
# Plain-Python builders (terse fixtures for example-based corner-case tests)
# --------------------------------------------------------------------------- #


def make_participation(
    person_id: int, *, ate: bool = True, drank: bool = False
) -> ParticipationInput:
    """A participation row; defaults to an eater who did not drink."""
    return ParticipationInput(person_id=person_id, ate=ate, drank=drank)


def make_payment(payer_person_id: int, amount_minor: int) -> PaymentInput:
    """A single payment line."""
    return PaymentInput(payer_person_id=payer_person_id, amount_minor=amount_minor)


def make_overlay(*pairs: tuple[int, int]) -> PayerOverlay:
    """A payer overlay from ``(person_id, payer_person_id)`` pairs; no pairs => identity."""
    return PayerOverlay(settled_by=tuple(pairs))


def make_alcohol_line(
    unit_price_minor: int,
    qty: Decimal | int,
    *,
    mode: AlcoholMode = AlcoholMode.BY_ITEM,
) -> AlcoholLineInput:
    """An alcohol line; ``qty`` is coerced to ``Decimal`` (never binary floating point)."""
    return AlcoholLineInput(
        mode=mode,
        unit_price_minor=unit_price_minor,
        qty=qty if isinstance(qty, Decimal) else Decimal(qty),
    )


def make_personal_item(person_id: int, amount_minor: int) -> PersonalItemInput:
    """One participant's own dish on a shared bill, charged wholly to them (Ф2).

    The owner MUST also have a participation row on the same expense — an orphan item is
    rejected with ``PERSONAL_ITEM_UNKNOWN_PERSON`` precisely because its money would otherwise
    vanish from ``split_expense``'s participation-keyed output.
    """
    return PersonalItemInput(person_id=person_id, amount_minor=amount_minor)


def make_expense(
    total_minor: int,
    *,
    is_food: bool = True,
    participations: tuple[ParticipationInput, ...] | None = None,
    alcohol_lines: tuple[AlcoholLineInput, ...] = (),
    payments: tuple[PaymentInput, ...] | None = None,
    personal_items: tuple[PersonalItemInput, ...] = (),
) -> ExpenseInput:
    """A well-formed expense with sensible defaults.

    Defaults: one eater (person 1) who pays the full total — a valid minimal expense, and NO
    personal items (the pre-Ф2 shape, which must keep working unchanged).
    """
    if participations is None:
        participations = (make_participation(1),)
    if payments is None:
        payments = (make_payment(1, total_minor),) if total_minor > 0 else ()
    return ExpenseInput(
        total_minor=total_minor,
        is_food=is_food,
        participations=participations,
        alcohol_lines=alcohol_lines,
        payments=payments,
        personal_items=personal_items,
    )


# --------------------------------------------------------------------------- #
# Hypothesis composite strategies (Wave-4 property-test inputs)
# --------------------------------------------------------------------------- #


@st.composite
def valid_equal_split(draw: st.DrawFn) -> tuple[int, list[int]]:
    """``(total_minor >= 0, unique person ids)`` for an equal split.

    The canonical input to the ``apply_rounding`` INV-1 / INV-6 property tests.
    """
    total = draw(st.integers(min_value=0, max_value=MAX_TOTAL_MINOR))
    n = draw(st.integers(min_value=1, max_value=MAX_GROUP_SIZE))
    ids = draw(
        st.lists(
            st.integers(min_value=0, max_value=MAX_PERSON_ID),
            min_size=n,
            max_size=n,
            unique=True,
        )
    )
    return total, ids


def _draw_personal_items(
    draw: st.DrawFn,
    ids: list[int],
    *,
    budget: int,
    force: bool = False,
) -> tuple[PersonalItemInput, ...]:
    """Draw 0..3 (or 1..3 when ``force``) valid personal line items within ``budget`` (Ф2).

    Every drawn item is valid by construction — strictly positive, owned by a person who HAS a
    participation row, and collectively ``<= budget`` (which the caller sets to
    ``total - alcohol``) — so ``alcohol + personal <= total`` always holds and the generated
    expense is accepted. Owners may repeat: multiple dishes for one person must SUM.
    """
    if budget <= 0:
        return ()
    k = draw(st.integers(min_value=1 if force else 0, max_value=3))
    items: list[PersonalItemInput] = []
    remaining = budget
    for _ in range(k):
        if remaining <= 0:
            break
        amount = draw(st.integers(min_value=1, max_value=remaining))
        owner = draw(st.sampled_from(ids))
        items.append(PersonalItemInput(person_id=owner, amount_minor=amount))
        remaining -= amount
    return tuple(items)


def _draw_expense_case(
    draw: st.DrawFn, *, force_personal: bool = False
) -> tuple[ExpenseInput, int, int, int]:
    """Draw ``(expense, food, alcohol, personal)`` — an expense plus its three resolved layers.

    The single generator behind ``valid_expense``, ``valid_expense_with_components`` and
    ``valid_expense_with_personal_items``, so all three stay in lockstep. Payments sum to total
    (INV-3); eater/drinker sets are non-empty when their component is positive (the
    per-component participant guards pass); personal items are always valid (see
    ``_draw_personal_items``). Money stays integer minor units; quantities are ``Decimal``.

    ``force_personal=True`` guarantees at least one personal item (and therefore a positive
    total), so a property about dishes cannot pass vacuously on a dish-free draw.
    """
    total = draw(st.integers(min_value=1 if force_personal else 0, max_value=MAX_TOTAL_MINOR))
    n = draw(st.integers(min_value=1, max_value=MAX_GROUP_SIZE))
    ids = draw(
        st.lists(
            st.integers(min_value=0, max_value=MAX_PERSON_ID),
            min_size=n,
            max_size=n,
            unique=True,
        )
    )

    is_food = draw(st.booleans())
    # Resolve an integer alcohol component <= total, leaving a cent for the forced dish when
    # one is required (food = total - alcohol - personal >= 0 either way).
    alcohol_cap = total - 1 if force_personal else total
    alcohol_component = draw(st.integers(min_value=0, max_value=alcohol_cap)) if is_food else 0

    # Personal items are NOT gated on is_food (D2) — a store bill may carry a dish.
    personal_items = _draw_personal_items(
        draw, ids, budget=total - alcohol_component, force=force_personal
    )
    personal_component = sum(item.amount_minor for item in personal_items)
    food_component = total - alcohol_component - personal_component

    # Per-individual booleans: ensure >=1 eater when food>0 and >=1 drinker when alcohol>0.
    ate_flags = draw(st.lists(st.booleans(), min_size=n, max_size=n))
    drank_flags = draw(st.lists(st.booleans(), min_size=n, max_size=n))
    if food_component > 0 and not any(ate_flags):
        ate_flags[0] = True
    if alcohol_component > 0 and not any(drank_flags):
        drank_flags[0] = True

    participations = tuple(
        ParticipationInput(person_id=pid, ate=ate, drank=drank)
        for pid, ate, drank in zip(ids, ate_flags, drank_flags, strict=True)
    )

    alcohol_lines: tuple[AlcoholLineInput, ...] = ()
    if alcohol_component > 0:
        # One by-item line resolving exactly to the integer component (price * count).
        alcohol_lines = (
            AlcoholLineInput(
                mode=AlcoholMode.BY_ITEM,
                unit_price_minor=alcohol_component,
                qty=Decimal(1),
            ),
        )

    # Payments sum exactly to total (INV-3); each amount > 0. One payer covers the bill.
    if total > 0:
        payer_id = draw(st.sampled_from(ids))
        payments: tuple[PaymentInput, ...] = (
            PaymentInput(payer_person_id=payer_id, amount_minor=total),
        )
    else:
        payments = ()

    expense = ExpenseInput(
        total_minor=total,
        is_food=is_food,
        participations=participations,
        alcohol_lines=alcohol_lines,
        payments=payments,
        personal_items=personal_items,
    )
    return expense, food_component, alcohol_component, personal_component


@st.composite
def valid_expense(draw: st.DrawFn) -> ExpenseInput:
    """A well-formed ``ExpenseInput`` whose payments sum to total.

    Eater/drinker sets are non-empty when their component is positive (so the per-component
    participant guards pass), and the draw MAY carry personal line items (Ф2) — so every
    property consuming this strategy (INV-1, INV-3..INV-8) is exercised with dishes in the
    ledger without any of them needing a dish-specific strategy.
    """
    expense, _food, _alcohol, _personal = _draw_expense_case(draw)
    return expense


@st.composite
def valid_multipayer_expense(draw: st.DrawFn) -> ExpenseInput:
    """A well-formed non-food equal-split expense whose total is split across 1..k payers.

    Unlike ``valid_expense`` (always a single payer covering the whole bill), this strategy
    partitions a positive total into ``1..k`` strictly-positive payment lines drawn from the
    participant ids, so multi-payer netting shapes — including the ambiguous multi-creditor +
    multi-debtor case (CR-01) — are actually generated. Payments sum to total exactly (INV-3);
    each amount > 0. Equal split over all participants (every participant is an eater).
    """
    total = draw(st.integers(min_value=1, max_value=MAX_TOTAL_MINOR))
    n = draw(st.integers(min_value=2, max_value=MAX_GROUP_SIZE))
    ids = draw(
        st.lists(
            st.integers(min_value=0, max_value=MAX_PERSON_ID),
            min_size=n,
            max_size=n,
            unique=True,
        )
    )

    participations = tuple(
        ParticipationInput(person_id=pid, ate=True, drank=False) for pid in ids
    )

    # Partition `total` into k positive parts (k <= number of distinct payers <= n). Choose k
    # cut points in 1..total-1 to split the integer total into k contiguous positive chunks.
    k = draw(st.integers(min_value=1, max_value=min(n, max(1, total))))
    if k == 1:
        amounts = [total]
    else:
        cuts = sorted(
            draw(
                st.lists(
                    st.integers(min_value=1, max_value=total - 1),
                    min_size=k - 1,
                    max_size=k - 1,
                    unique=True,
                )
            )
        )
        bounds = [0, *cuts, total]
        amounts = [bounds[i + 1] - bounds[i] for i in range(k)]

    payer_ids = draw(
        st.lists(st.sampled_from(ids), min_size=k, max_size=k, unique=True)
    )
    payments = tuple(
        PaymentInput(payer_person_id=pid, amount_minor=amt)
        for pid, amt in zip(payer_ids, amounts, strict=True)
    )

    return ExpenseInput(
        total_minor=total,
        is_food=False,
        participations=participations,
        alcohol_lines=(),
        payments=payments,
    )


@st.composite
def valid_expense_with_components(
    draw: st.DrawFn,
) -> tuple[ExpenseInput, int, int, int]:
    """``(expense, food, alcohol, personal)`` — the resolved integer layers for INV-2 / INV-9.

    Identical generation to ``valid_expense`` but also returns the three integer components the
    expense resolves to, so the INV-2 property can assert ``food + alcohol + personal == total``
    and that each SHARED component's per-person shares sum to that component exactly — without
    re-deriving the alcohol/personal resolution inside the test.
    """
    return _draw_expense_case(draw)


@st.composite
def valid_expense_with_personal_items(
    draw: st.DrawFn,
) -> tuple[ExpenseInput, int, int, int]:
    """Same 4-tuple as ``valid_expense_with_components``, but ALWAYS with >=1 personal item.

    ``valid_expense_with_components`` draws dishes only sometimes, so a dish property consuming
    it would pass vacuously on most examples. This strategy guarantees the dish path is taken
    (INV-9), including the ``is_food=False`` shape that must still honour dishes (D2).
    """
    return _draw_expense_case(draw, force_personal=True)


@st.composite
def expense_with_nonpositive_payment(draw: st.DrawFn) -> ExpenseInput:
    """A well-shaped expense whose payments SUM to total but contain a non-positive line.

    The INV-3 guard (``each payment amount must be > 0``) is necessary on top of the sum check:
    a phantom-debtor channel where ``A pays total+k`` and ``B pays -k`` sums correctly yet is
    nonsensical. The strategy pairs a positive over-payment with the matching negative line so
    ``sum == total`` exactly — the guard must still reject (CC-53).
    """
    total = draw(st.integers(min_value=1, max_value=MAX_TOTAL_MINOR))
    a = draw(st.integers(min_value=1, max_value=MAX_PERSON_ID))
    b = draw(st.integers(min_value=1, max_value=MAX_PERSON_ID).filter(lambda x: x != a))
    surplus = draw(st.integers(min_value=1, max_value=MAX_TOTAL_MINOR))
    # A pays total + surplus; B pays -surplus -> sum == total, but B's line is negative (CC-53).
    return ExpenseInput(
        total_minor=total,
        is_food=False,
        participations=(ParticipationInput(person_id=a, ate=True, drank=False),),
        alcohol_lines=(),
        payments=(
            PaymentInput(payer_person_id=a, amount_minor=total + surplus),
            PaymentInput(payer_person_id=b, amount_minor=-surplus),
        ),
    )


@st.composite
def valid_ledger(
    draw: st.DrawFn,
) -> tuple[tuple[ExpenseInput, ...], PayerOverlay]:
    """A bounded tuple of well-formed expenses plus a payer overlay.

    The whole-trip ``compute_balances`` property tests (INV-4/INV-7/INV-8) fold over this.
    The overlay maps a subset of seen person_ids onto settling payers; absent persons
    self-settle via ``PayerOverlay.resolve``'s default.
    """
    expenses = tuple(draw(st.lists(valid_expense(), min_size=0, max_size=10)))

    seen_ids = sorted(
        {p.person_id for e in expenses for p in e.participations}
    )
    if seen_ids:
        overlay_pairs = draw(
            st.lists(
                st.tuples(
                    st.sampled_from(seen_ids),
                    st.sampled_from(seen_ids),
                ),
                max_size=len(seen_ids),
                unique_by=lambda pair: pair[0],
            )
        )
        overlay = PayerOverlay(settled_by=tuple(overlay_pairs))
    else:
        overlay = PayerOverlay(settled_by=())

    return expenses, overlay


@st.composite
def valid_mixed_ledger(
    draw: st.DrawFn,
) -> tuple[tuple[ExpenseInput, ...], PayerOverlay]:
    """A ledger MIXING single-payer (``valid_expense``) and multi-payer (``valid_multipayer_expense``)
    expenses, plus a payer overlay (TESTS-QUALITY-3).

    ``valid_ledger`` composes single-payer expenses only, so the whole-trip fold properties never
    exercised multi-creditor/multi-debtor or duplicate-payer-line shapes ACROSS a folded ledger.
    This strategy does. A drawn expense may be the ambiguous (>=2 creditors AND >=2 debtors) shape
    that ``compute_balances`` rejects with ``AMBIGUOUS_MULTI_PAYER_NETTING`` — and the overlay can
    make a per-expense decomposition ambiguous or unambiguous in ways that are hard to predict from
    the raw payments — so the CONSUMING property handles the rejection (it asserts the code and
    skips), rather than pre-filtering here. Overlay construction mirrors ``valid_ledger``.
    """
    expenses = tuple(
        draw(
            st.lists(
                st.one_of(valid_expense(), valid_multipayer_expense()),
                min_size=0,
                max_size=8,
            )
        )
    )

    seen_ids = sorted({p.person_id for e in expenses for p in e.participations})
    if seen_ids:
        overlay_pairs = draw(
            st.lists(
                st.tuples(st.sampled_from(seen_ids), st.sampled_from(seen_ids)),
                max_size=len(seen_ids),
                unique_by=lambda pair: pair[0],
            )
        )
        overlay = PayerOverlay(settled_by=tuple(overlay_pairs))
    else:
        overlay = PayerOverlay(settled_by=())

    return expenses, overlay
