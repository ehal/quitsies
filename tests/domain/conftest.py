"""Shared DTO builders + Hypothesis composite strategies for the domain test suite.

Two layers:

1. **Plain-Python builders** (``make_participation``, ``make_payment``, ``make_overlay``,
   ``make_expense``) construct valid DTOs with sensible defaults so the corner-case tests
   in later waves stay terse.

2. **Hypothesis ``@st.composite`` strategies** (``valid_equal_split``, ``valid_expense``,
   ``valid_ledger``) generate the inputs the Wave-4 property tests will consume. They use
   explicit stable integer ``person_id``s and never rely on input ordering (INV-6). Totals
   are bounded (<= 10_000_000) and group sizes small (<= 60) so Hypothesis runs in seconds
   (per the RESEARCH strategy sketch).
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


def make_expense(
    total_minor: int,
    *,
    is_food: bool = True,
    participations: tuple[ParticipationInput, ...] | None = None,
    alcohol_lines: tuple[AlcoholLineInput, ...] = (),
    payments: tuple[PaymentInput, ...] | None = None,
) -> ExpenseInput:
    """A well-formed expense with sensible defaults.

    Defaults: one eater (person 1) who pays the full total — a valid minimal expense.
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


@st.composite
def valid_expense(draw: st.DrawFn) -> ExpenseInput:
    """A well-formed ``ExpenseInput`` whose payments sum to total.

    Eater/drinker sets are non-empty when their component is positive (so the per-component
    participant guards pass). Money stays integer minor units; quantities are ``Decimal``.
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

    is_food = draw(st.booleans())
    # Resolve an integer alcohol component <= total (food = total - alcohol >= 0).
    alcohol_component = draw(st.integers(min_value=0, max_value=total)) if is_food else 0
    food_component = total - alcohol_component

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

    return ExpenseInput(
        total_minor=total,
        is_food=is_food,
        participations=participations,
        alcohol_lines=alcohol_lines,
        payments=payments,
    )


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
) -> tuple[ExpenseInput, int, int]:
    """``(expense, food_component, alcohol_component)`` — the resolved integer split for INV-2.

    Identical generation to ``valid_expense`` but also returns the two integer components the
    expense resolves to, so the INV-2 property can assert ``food + alcohol == total`` and that
    each component's per-person shares sum to that component exactly — without re-deriving the
    alcohol resolution inside the test.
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

    is_food = draw(st.booleans())
    alcohol_component = draw(st.integers(min_value=0, max_value=total)) if is_food else 0
    food_component = total - alcohol_component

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
        alcohol_lines = (
            AlcoholLineInput(
                mode=AlcoholMode.BY_ITEM,
                unit_price_minor=alcohol_component,
                qty=Decimal(1),
            ),
        )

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
    )
    return expense, food_component, alcohol_component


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
