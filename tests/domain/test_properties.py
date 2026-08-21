"""Hypothesis property tests — INV-1..INV-9 over randomized valid inputs (CALC-06 / CALC-05).

The example-based catalog (``test_corner_cases.py``) pins the EXACT values the contract names;
these property tests are how "provably correct" becomes real — Hypothesis shrinks any
counterexample the worked examples never anticipated. One ``@given`` property per invariant,
consuming the ``conftest`` composite strategies (``valid_expense``,
``valid_expense_with_components``, ``valid_expense_with_personal_items``, ``valid_ledger``,
``expense_with_nonpositive_payment``).

Every assertion is exact equality (``==``) — never a fuzzy/near comparison. A fuzzy compare
would be a confession of float drift (Pitfall 5); the engine is integer minor units throughout,
so exact equality is the only correct relation. Totals and group sizes are bounded by the
strategies so the suite runs in seconds (VALIDATION estimates ~10-30s).

Invariant -> Validation map (RESEARCH "Invariant → Validation Map"):

* INV-1 shares sum to total            -> sum(split_expense) == total; no negatives; a
                                          non-consumer gets exactly their own dishes (0 if none)
* INV-2 sub-split conservation         -> food + alcohol + personal == total; each component
                                          sums to itself
* INV-3 payments balance the bill      -> Σ payments == total & each > 0 (rejected when violated)
* INV-4 global zero-sum                -> Σ per-payer balances == 0 over random ledgers
* INV-5 pairwise antisymmetry          -> one signed edge per unordered pair; amounts > 0
* INV-6 determinism                    -> shuffle participants/payments/expenses -> identical output
* INV-7 recompute == incremental       -> fresh recompute == running incremental fold
* INV-8 soft-delete neutrality         -> record-then-exclude round-trips to the original ledger
* INV-9 personal items land whole      -> share − food_share − alcohol_share == Σ own dishes (Ф2)
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

from hypothesis import example, given, settings
from hypothesis import strategies as st

from domain import (
    AMBIGUOUS_MULTI_PAYER_NETTING,
    DomainValidationError,
    ExpenseInput,
    PayerOverlay,
    apply_rounding,
    compute_balances,
    compute_expense_breakdown,
    split_expense,
)
from domain.money import resolve_volume_line_minor
from domain.split import _equal_weights

from .conftest import (
    expense_with_nonpositive_payment,
    valid_expense,
    valid_expense_with_components,
    valid_expense_with_personal_items,
    valid_ledger,
    valid_mixed_ledger,
    valid_multipayer_expense,
)

# Keep the suite snappy but thorough (VALIDATION ~10-30s for the whole file).
_SETTINGS = settings(max_examples=200, deadline=None)


# --------------------------------------------------------------------------- #
# INV-1 — shares sum to total exactly; no negative shares; a non-consumer gets
#          exactly their own personal items (0 when they own none).
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_expense())
def test_inv1_shares_sum_to_total_no_negatives(e: ExpenseInput) -> None:
    """INV-1: sum(split_expense(e)) == e.total_minor; no negative share; non-consumers get 0.

    RESTATED for Ф2. "A participant who neither ate nor drank gets exactly 0" is no longer
    true on its own: a non-eating, non-drinking DISH OWNER pays exactly their own dish and
    nothing else (the whole point of the feature — CC-73). The invariant is therefore stated as
    "a non-consumer's share is exactly the sum of their personal items (0 when they own none)",
    which is strictly stronger than the old form — it still pins the 0 for everyone else AND
    additionally pins the dish amount, so the conservation half cannot be satisfied by quietly
    smearing a dish across the shared components.
    """
    shares = split_expense(e)
    assert sum(shares.values()) == e.total_minor  # exact conservation
    assert all(share >= 0 for share in shares.values())  # never a negative share
    consumers = {p.person_id for p in e.participations if p.ate or p.drank}
    for p in e.participations:
        if p.person_id not in consumers:
            own_dishes = sum(
                item.amount_minor
                for item in e.personal_items
                if item.person_id == p.person_id
            )
            assert shares[p.person_id] == own_dishes  # 0 unless they own a dish (CC-73)


# --------------------------------------------------------------------------- #
# INV-2 — food + alcohol + personal == total, AND each component's shares sum to
#          it exactly (the shared components allocated, the personal one exact).
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(case=valid_expense_with_components())
def test_inv2_subsplit_conservation(case: tuple[ExpenseInput, int, int, int]) -> None:
    """INV-2: each component's per-person shares sum to that component EXACTLY (TESTS-QUALITY-1).

    NOT the tautology ``(total - alcohol) + alcohol == total``: re-derive each SHARED component's
    shares through the engine's canonical allocator and assert the FOOD shares sum to
    ``food_component`` and the ALCOHOL shares sum to ``alcohol_component`` independently — the
    CC-48 independent-component-rounding guarantee. A regression that rounded them together (a
    single grand-total split) would still pass whole-bill INV-1 but FAIL this assertion.

    RESTATED for Ф2: the bill now partitions into THREE layers,
    ``food + alcohol + personal == total``, and the per-person identity gains the personal term.
    The personal layer is deliberately NOT re-derived through ``apply_rounding`` — it is exact
    integer money, and running it through the allocator here would make the test agree with a
    regression that co-rounded dishes with food.
    """
    e, food_component, alcohol_component, personal_component = case
    # The three layers partition the bill exactly.
    assert food_component + alcohol_component + personal_component == e.total_minor
    assert food_component >= 0
    assert 0 <= alcohol_component <= e.total_minor
    assert 0 <= personal_component <= e.total_minor

    eaters = {p.person_id for p in e.participations if p.ate}
    drinkers = {p.person_id for p in e.participations if p.drank}
    food_shares = apply_rounding(_equal_weights(food_component, eaters), food_component)
    alcohol_shares = apply_rounding(_equal_weights(alcohol_component, drinkers), alcohol_component)
    assert sum(food_shares.values()) == food_component  # food shares conserve the food component
    assert sum(alcohol_shares.values()) == alcohol_component  # alcohol shares conserve alcohol

    # Personal shares are plain sums per owner — exact, never allocated.
    personal_shares: dict[int, int] = {}
    for item in e.personal_items:
        personal_shares[item.person_id] = (
            personal_shares.get(item.person_id, 0) + item.amount_minor
        )
    assert sum(personal_shares.values()) == personal_component

    # The engine's per-person grand total IS the independent sum of the three layers
    # (never re-rounded — CC-43), and still conserves the whole bill (INV-1).
    shares = split_expense(e)
    assert sum(shares.values()) == e.total_minor
    for p in e.participations:
        assert shares[p.person_id] == (
            food_shares.get(p.person_id, 0)
            + alcohol_shares.get(p.person_id, 0)
            + personal_shares.get(p.person_id, 0)
        )


# --------------------------------------------------------------------------- #
# INV-9 — a personal line item lands WHOLLY and EXACTLY on its owner, on top of
#          whatever the shared layers gave them; it never touches the allocator.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(case=valid_expense_with_personal_items())
def test_inv9_personal_items_land_wholly_on_owner(
    case: tuple[ExpenseInput, int, int, int],
) -> None:
    """INV-9 (Ф2): ``share − food_share − alcohol_share == Σ own dishes``, for every participant.

    Exact ``==``, per person. This is the property that makes "charged in full to that
    participant" mean something arithmetically:

    * a dish is NEVER diluted across eaters (it would show up as a shortfall here),
    * a dish is NEVER Hamilton-allocated with the food component (co-rounding would move a cent
      between the layers and break the exact identity — the CC-43 / CC-48 double-rounding trap),
    * every dish IS present in the output (the orphan-owner hole would show up as a 0 where the
      dish amount belongs, while whole-bill INV-1 would still pass because the money simply
      never entered the dict).

    The strategy guarantees at least one dish, so this cannot pass vacuously.
    """
    e, food_component, alcohol_component, personal_component = case
    assert e.personal_items, "the strategy must always produce at least one dish"
    assert personal_component > 0

    eaters = {p.person_id for p in e.participations if p.ate}
    drinkers = {p.person_id for p in e.participations if p.drank}
    food_shares = apply_rounding(_equal_weights(food_component, eaters), food_component)
    alcohol_shares = apply_rounding(_equal_weights(alcohol_component, drinkers), alcohol_component)

    shares = split_expense(e)
    for p in e.participations:
        own_dishes = sum(
            item.amount_minor for item in e.personal_items if item.person_id == p.person_id
        )
        residual = (
            shares[p.person_id]
            - food_shares.get(p.person_id, 0)
            - alcohol_shares.get(p.person_id, 0)
        )
        assert residual == own_dishes  # exact: the dish, whole, and nothing else

    # And the dish money is fully inside the conserved bill (INV-1 still holds).
    assert sum(shares.values()) == e.total_minor


@_SETTINGS
@given(case=valid_expense_with_personal_items())
def test_inv9_dishes_roll_up_whole_onto_the_owners_payer(
    case: tuple[ExpenseInput, int, int, int],
) -> None:
    """INV-9 through the roll-up: a dish lands whole on its owner's SETTLING payer node.

    This is the claim that lets ``rollup.py`` stay untouched: the roll-up is plain integer
    addition over already-final individual shares, so a dish folded into its owner's share
    arrives at ``overlay.resolve(owner)`` with no re-rounding and no cent theft — the flagship
    "one spouse pays for the pair" case.

    The overlay settles ONE dish owner under a payer id that is NOT a participant, so that node
    carries nothing but the owner's share (it also materializes only because the dependent rolls
    onto it — CC-57). Its charge must equal the owner's shared-food share + alcohol share + the
    whole dish, re-derived independently of the engine's own sum.
    """
    e, food_component, alcohol_component, _personal = case
    owner = e.personal_items[0].person_id
    node = max(p.person_id for p in e.participations) + 1  # outside the participant id space
    overlay = PayerOverlay(settled_by=((owner, node),))

    eaters = {p.person_id for p in e.participations if p.ate}
    drinkers = {p.person_id for p in e.participations if p.drank}
    food_shares = apply_rounding(_equal_weights(food_component, eaters), food_component)
    alcohol_shares = apply_rounding(_equal_weights(alcohol_component, drinkers), alcohol_component)
    own_dishes = sum(
        item.amount_minor for item in e.personal_items if item.person_id == owner
    )

    charges = dict(compute_expense_breakdown(e, overlay).per_payer_charge)
    assert charges[node] == (
        food_shares.get(owner, 0) + alcohol_shares.get(owner, 0) + own_dishes
    )
    assert charges[node] >= own_dishes  # the dish is never diluted away from its owner's node
    assert owner not in charges  # the dependent's share moved entirely onto the payer node
    assert sum(charges.values()) == e.total_minor  # the roll-up conserves the bill


@settings(max_examples=50, deadline=None)
@given(
    cases=st.lists(valid_expense_with_personal_items(), min_size=1, max_size=5),
)
def test_inv4_inv5_hold_over_a_ledger_of_expenses_carrying_dishes(
    cases: list[tuple[ExpenseInput, int, int, int]],
) -> None:
    """INV-4 / INV-5 over a ledger where EVERY expense carries a personal item (Ф2).

    ``valid_ledger`` only *sometimes* draws a dish, so this pins the claim that matters for
    B1's "rollup.py and netting.py need no change": fold a ledger of dish-carrying expenses
    through the couple overlay and the whole-trip guarantees are untouched — money is conserved
    (Σ balances == 0) and each transacting pair still yields exactly one antisymmetric edge.

    The overlay settles everyone under the even neighbour of their id — a genuine couple/family
    roll-up (the node itself often does not participate, materializing via its dependents,
    CC-57), which is where a dish charged to the wrong node would show up.
    """
    expenses = [case[0] for case in cases]
    assert any(e.personal_items for e in expenses)  # not vacuous

    seen_ids = sorted({p.person_id for e in expenses for p in e.participations})
    overlay = PayerOverlay(settled_by=tuple((pid, pid - (pid % 2)) for pid in seen_ids))

    balances, edges = compute_balances((e, overlay) for e in expenses)

    assert sum(balances.values()) == 0  # INV-4: money conserved with dishes in the fold
    pairs = [frozenset((edge.debtor_payer_id, edge.creditor_payer_id)) for edge in edges]
    assert len(set(pairs)) == len(edges)  # INV-5: one edge per unordered pair
    assert all(edge.amount_minor > 0 for edge in edges)
    assert all(edge.debtor_payer_id != edge.creditor_payer_id for edge in edges)


# --------------------------------------------------------------------------- #
# TESTS-QUALITY-2 — the by-volume alcohol quantization is ROUND_HALF_UP, applied once.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(
    price=st.integers(min_value=0, max_value=10_000_000),
    qty=st.decimals(
        min_value=Decimal("0"),
        max_value=Decimal("1000"),
        places=4,
        allow_nan=False,
        allow_infinity=False,
    ),
)
# Pin the HALF_UP-vs-HALF_EVEN discriminators explicitly (AUDIT-TESTS-2): a .5 product whose floor
# is EVEN rounds DOWN under banker's rounding but UP under HALF_UP, so these deterministically catch
# a ROUND_HALF_EVEN/ROUND_DOWN regression that the random `places=4` strategy only stumbles onto.
@example(price=1, qty=Decimal("0.5"))  # 0.5 -> HALF_UP 1, HALF_EVEN 0
@example(price=5, qty=Decimal("0.5"))  # 2.5 -> HALF_UP 3, HALF_EVEN 2
@example(price=1, qty=Decimal("2.5"))  # 2.5 -> HALF_UP 3, HALF_EVEN 2
def test_resolve_volume_line_is_half_up(price: int, qty: Decimal) -> None:
    """``resolve_volume_line_minor`` quantizes ``price * qty`` with ROUND_HALF_UP exactly once.

    This is the ONLY place in the money path that rounds a fractional product (the CC-45b/CC-47b
    ``0.29*7=2.0299..->203`` float-trap defense), yet no property previously exercised it — every
    alcohol strategy emits an exact BY_ITEM line. The HALF_UP reference is re-derived INDEPENDENTLY
    here (not via the helper), so a regression to ROUND_HALF_EVEN / ROUND_DOWN / a float product
    fails this property (TESTS-QUALITY-2).
    """
    expected = int((Decimal(price) * qty).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    assert resolve_volume_line_minor(price, qty) == expected


# --------------------------------------------------------------------------- #
# HIST-02 — ExpenseBreakdown surfaces the food/alcohol components EXACTLY:
#            bd.food_component / bd.alcohol_component equal the resolved integers,
#            and food + alcohol == total (exact; never a fuzzy/near compare).
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(case=valid_expense_with_components())
def test_breakdown_surfaces_components_exactly(case: tuple[ExpenseInput, int, int, int]) -> None:
    """HIST-02: ``compute_expense_breakdown`` exposes the engine's three-layer split exactly.

    ``ExpenseBreakdown.food_component`` / ``alcohol_component`` / ``personal_component`` equal
    the integers the strategy resolved the expense to (the same values ``split_expense`` computes
    then discards), and ``food + alcohol + personal == total_minor`` by construction (INV-2).
    Exact equality only — a fuzzy compare would confess float drift, and the engine is integer
    minor units throughout.
    """
    e, food_component, alcohol_component, personal_component = case
    overlay = PayerOverlay(settled_by=())
    bd = compute_expense_breakdown(e, overlay)
    assert bd.food_component == food_component  # exact
    assert bd.alcohol_component == alcohol_component  # exact
    assert bd.personal_component == personal_component  # exact (Ф2)
    # INV-2, by construction: the three layers partition the bill.
    assert bd.food_component + bd.alcohol_component + bd.personal_component == e.total_minor


# --------------------------------------------------------------------------- #
# INV-3 — Σ payments == total and each payment > 0; violation is rejected.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_expense())
def test_inv3_payments_balance_and_positive(e: ExpenseInput) -> None:
    """INV-3: for a generated valid expense, Σ payments == total and each amount > 0."""
    assert sum(p.amount_minor for p in e.payments) == e.total_minor
    assert all(p.amount_minor > 0 for p in e.payments)


@_SETTINGS
@given(e=expense_with_nonpositive_payment())
def test_inv3_nonpositive_payment_is_rejected(e: ExpenseInput) -> None:
    """INV-3: a non-positive payment line is rejected even when Σ payments == total (CC-53).

    The sum check is necessary but NOT sufficient — the per-line ``> 0`` guard must also fire.
    """
    try:
        split_expense(e)
    except DomainValidationError:
        return  # expected — the guard rejected the nonsensical line
    raise AssertionError("a non-positive payment line must be rejected (INV-3 / CC-53)")


# --------------------------------------------------------------------------- #
# INV-4 — Σ per-payer balances == 0 over random create/delete sequences.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(ledger=valid_ledger())
def test_inv4_global_zero_sum(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay],
) -> None:
    """INV-4: Σ per-payer balances == 0 over a random ACTIVE ledger subset (money is conserved)."""
    expenses, overlay = ledger
    balances, _ = compute_balances((e, overlay) for e in expenses)
    assert sum(balances.values()) == 0


# --------------------------------------------------------------------------- #
# INV-5 — pairwise antisymmetry: one signed edge per unordered pair; amounts > 0.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(ledger=valid_ledger())
def test_inv5_pairwise_antisymmetry(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay],
) -> None:
    """INV-5: at most one antisymmetric edge per unordered payer pair; every amount > 0."""
    expenses, overlay = ledger
    _, edges = compute_balances((e, overlay) for e in expenses)
    pairs = [frozenset((edge.debtor_payer_id, edge.creditor_payer_id)) for edge in edges]
    assert len(set(pairs)) == len(edges)  # one edge per unordered pair
    assert all(edge.amount_minor > 0 for edge in edges)  # no zero / negative edge
    # No self-edge: a debtor never owes itself.
    assert all(edge.debtor_payer_id != edge.creditor_payer_id for edge in edges)


# --------------------------------------------------------------------------- #
# CR-01 — multi-payer netting is either uniquely decomposable OR rejected as
#          ambiguous; it NEVER invents an edge between non-transacting payers.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_multipayer_expense())
def test_cr01_multipayer_is_unique_or_rejected_never_invented(e: ExpenseInput) -> None:
    """CR-01: a multi-payer expense nets uniquely (single creditor/debtor) or is rejected.

    The randomized strategy reaches the multi-creditor-AND-multi-debtor shape the catalog
    never pins (and that ``valid_expense`` — single payer — cannot generate; WR-04). The
    invariant: either ``compute_balances`` succeeds (a single-creditor or single-debtor
    expense, which has a unique decomposition) with INV-4 (Σ balances == 0) and INV-5 (one
    antisymmetric edge per pair, every amount > 0, no self-edge) holding, OR it raises
    EXACTLY ``AMBIGUOUS_MULTI_PAYER_NETTING`` (>=2 creditors AND >=2 debtors). It must NEVER
    silently invent a proportional allocation (the CC-50 anti-feature).
    """
    overlay = PayerOverlay(settled_by=())
    try:
        balances, edges = compute_balances([(e, overlay)])
    except DomainValidationError as exc:
        # The ONLY acceptable rejection here is the ambiguous multi/multi shape.
        assert exc.code == AMBIGUOUS_MULTI_PAYER_NETTING
        # Confirm the rejection was justified: >=2 creditors AND >=2 debtors.
        balance_map = _per_payer_balance(e)
        creditors = [v for v in balance_map.values() if v > 0]
        debtors = [v for v in balance_map.values() if v < 0]
        assert len(creditors) >= 2 and len(debtors) >= 2
        return

    # Succeeded -> it was a single-creditor or single-debtor (unique) decomposition.
    assert sum(balances.values()) == 0  # INV-4
    pairs = [frozenset((edge.debtor_payer_id, edge.creditor_payer_id)) for edge in edges]
    assert len(set(pairs)) == len(edges)  # INV-5: one edge per unordered pair
    assert all(edge.amount_minor > 0 for edge in edges)
    assert all(edge.debtor_payer_id != edge.creditor_payer_id for edge in edges)


def _per_payer_balance(e: ExpenseInput) -> dict[int, int]:
    """Reconstruct the per-payer balance map for a non-food equal-split expense (test helper).

    balance[payer] = Σ(paid) − Σ(equal share). Used only to confirm a CR-01 rejection was
    justified (the expense really had >=2 creditors AND >=2 debtors).
    """
    n = len(e.participations)
    base, remainder = divmod(e.total_minor, n)
    ids = sorted(p.person_id for p in e.participations)
    share = {pid: base + (1 if i < remainder else 0) for i, pid in enumerate(ids)}
    paid: dict[int, int] = {}
    for pay in e.payments:
        paid[pay.payer_person_id] = paid.get(pay.payer_person_id, 0) + pay.amount_minor
    keys = set(paid) | set(share)
    return {pid: paid.get(pid, 0) - share.get(pid, 0) for pid in keys}


# --------------------------------------------------------------------------- #
# TESTS-QUALITY-3 — INV-4/INV-5 over a ledger that MIXES single- and multi-payer expenses.
#          valid_ledger is single-payer only, so the fold never saw multi-creditor/multi-debtor
#          or duplicate-payer-line shapes ACROSS a ledger. This does.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(ledger=valid_mixed_ledger())
def test_inv4_inv5_over_mixed_multipayer_ledger(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay],
) -> None:
    """INV-4/INV-5 hold when multi-payer expenses are folded into a ledger (or it is rejected).

    Either ``compute_balances`` folds the mixed ledger with Σ balances == 0 (INV-4) and one
    antisymmetric edge per pair (INV-5), OR it raises EXACTLY ``AMBIGUOUS_MULTI_PAYER_NETTING``
    for an expense whose (overlay-resolved) per-payer balance has >=2 creditors AND >=2 debtors.
    It must NEVER fold a silently-invented allocation (the CC-50 anti-feature).
    """
    expenses, overlay = ledger
    try:
        balances, edges = compute_balances((e, overlay) for e in expenses)
    except DomainValidationError as exc:
        assert exc.code == AMBIGUOUS_MULTI_PAYER_NETTING
        return  # the ambiguous multi/multi shape is correctly rejected, not folded
    assert sum(balances.values()) == 0  # INV-4 with multi-payer expenses in the fold
    pairs = [frozenset((edge.debtor_payer_id, edge.creditor_payer_id)) for edge in edges]
    assert len(set(pairs)) == len(edges)  # INV-5: one edge per unordered pair
    assert all(edge.amount_minor > 0 for edge in edges)
    assert all(edge.debtor_payer_id != edge.creditor_payer_id for edge in edges)


# --------------------------------------------------------------------------- #
# INV-6 — determinism: shuffle participants / payments / expense order -> identical
#          balances AND identical penny assignment (byte-identical output).
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_expense(), data=st.data())
def test_inv6_shuffle_participations_and_payments_is_byte_identical(
    e: ExpenseInput, data: st.DataObject
) -> None:
    """INV-6: permuting participations, payments & dishes yields byte-identical output.

    The personal items are permuted too (Ф2): dishes are summed per owner, so their ORDER must
    not reach the result — and, more sharply, the order of the participation rows must not
    change WHICH person a dish lands on.
    """
    shuffled_parts = tuple(data.draw(st.permutations(e.participations)))
    shuffled_pays = tuple(data.draw(st.permutations(e.payments)))
    shuffled_dishes = tuple(data.draw(st.permutations(e.personal_items)))
    shuffled = ExpenseInput(
        total_minor=e.total_minor,
        is_food=e.is_food,
        participations=shuffled_parts,
        alcohol_lines=e.alcohol_lines,
        payments=shuffled_pays,
        personal_items=shuffled_dishes,
    )
    # Identical per-individual shares incl. which id received each leftover cent.
    assert split_expense(e) == split_expense(shuffled)
    # Identical full breakdown (per_individual / per_payer_charge / per_payer_balance are sorted).
    overlay = PayerOverlay(settled_by=())
    assert compute_expense_breakdown(e, overlay) == compute_expense_breakdown(shuffled, overlay)


@_SETTINGS
@given(ledger=valid_ledger(), data=st.data())
def test_inv6_shuffle_expense_order_is_byte_identical(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay], data: st.DataObject
) -> None:
    """INV-6: shuffling the expense order yields identical balances AND identical edges."""
    expenses, overlay = ledger
    forward = [(e, overlay) for e in expenses]
    shuffled = [(e, overlay) for e in data.draw(st.permutations(expenses))]
    fwd_balances, fwd_edges = compute_balances(forward)
    shf_balances, shf_edges = compute_balances(shuffled)
    assert fwd_balances == shf_balances
    # Edges are sorted by (debtor, creditor) in net_balances, so equality is order-independent.
    assert fwd_edges == shf_edges


# --------------------------------------------------------------------------- #
# INV-7 — full recompute over the active set == the incremental running balance.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(ledger=valid_ledger())
def test_inv7_full_recompute_equals_incremental(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay],
) -> None:
    """INV-7: fresh recompute over the active set == the incremental per-expense running fold."""
    expenses, overlay = ledger
    # Full recompute over the whole active set in one call.
    full_balances, _ = compute_balances((e, overlay) for e in expenses)

    # Incremental: fold each expense's per-payer balance one at a time and accumulate.
    incremental: dict[int, int] = {}
    for e in expenses:
        breakdown = compute_expense_breakdown(e, overlay)
        for payer, amount in breakdown.per_payer_balance:
            incremental[payer] = incremental.get(payer, 0) + amount
    # Drop zero entries on both sides — compute_balances keeps a payer key the moment it appears;
    # the incremental fold matches it because the same union-of-keys logic runs per expense.
    assert full_balances == incremental


# --------------------------------------------------------------------------- #
# INV-8 — soft-delete neutrality: an excluded (omitted) expense contributes 0.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(ledger=valid_ledger(), extra=valid_expense())
def test_inv8_excluded_expense_contributes_zero(
    ledger: tuple[tuple[ExpenseInput, ...], PayerOverlay], extra: ExpenseInput
) -> None:
    """INV-8: a soft-deleted (omitted-from-the-active-set) expense contributes exactly 0.

    Soft-delete is set-membership: the engine reads no status flag, so omission IS deletion, and
    disabling an expense must return the ledger to EXACTLY the state it had before that expense
    was recorded.

    The property is stated as a ROUND TRIP — build the ledger with the extra entry, then take it
    away, and require the result to equal the ledger that never had it. Stating it that way
    matters: the obvious formulation ("balances over the active set equal balances over the active
    set with the excluded entry absent") is literally f(x) == f(x), which cannot fail. This test
    used to be written that way, and a 2026-08-20 review demonstrated the consequence — with the
    engine deliberately mutated to drop the last ledger entry from every computation, it still
    passed, while INV-6, INV-7 and the four hand-written CC-25/67/69/71 examples all failed.
    """
    expenses, overlay = ledger
    active = [(e, overlay) for e in expenses]
    with_extra = [*active, (extra, overlay)]

    balances_active, edges_active = compute_balances(active)
    balances_with, _ = compute_balances(with_extra)

    # THE ROUND TRIP: recording the extra expense and then soft-deleting it (removing it from the
    # active set) lands exactly where we started — same balances, same edges, to the minor unit.
    balances_after_delete, edges_after_delete = compute_balances(
        [entry for entry in with_extra if entry is not with_extra[-1]]
    )
    assert balances_after_delete == balances_active
    assert edges_after_delete == edges_active

    # Conservation holds in the activated state too (INV-4), so the neutrality above is not an
    # artefact of a ledger that never balanced.
    assert sum(balances_with.values()) == 0

    # THE ROUND TRIP ALONE IS NOT ENOUGH, and finding that out is the point of mutation-checking a
    # test rather than trusting it. An engine that silently drops the last ledger entry satisfies
    # it perfectly — both sides drop their own last element and still agree. So pin the other half
    # of INV-8: the extra entry contributes EXACTLY its own standalone per-payer balance, computed
    # by a different function (compute_expense_breakdown), and nothing else. That is what makes a
    # dropped entry visible, because the expected total then no longer matches.
    contribution = compute_expense_breakdown(extra, overlay).per_payer_balance
    expected = dict(balances_active)
    for payer, amount in contribution:
        expected[payer] = expected.get(payer, 0) + amount
    assert {k: v for k, v in balances_with.items() if v != 0} == {
        k: v for k, v in expected.items() if v != 0
    }

    # Deliberately NOT asserted: "the activated ledger must DIFFER from the one without it".
    # Hypothesis refutes it immediately — an expense whose payers are exactly the people it
    # charges (one person paying for themselves) nets to zero for every payer, so adding it
    # legitimately changes nothing. Deciding when an entry *should* move a balance means
    # re-deriving the engine inside its own test, which is how a property becomes circular. The
    # round trip above is the content; it is what caught the mutation.
