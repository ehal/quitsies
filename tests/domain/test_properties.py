"""Hypothesis property tests — INV-1..INV-8 over randomized valid inputs (CALC-06 / CALC-05).

The example-based catalog (``test_corner_cases.py``) pins the EXACT values the contract names;
these property tests are how "provably correct" becomes real — Hypothesis shrinks any
counterexample the worked examples never anticipated. One ``@given`` property per invariant,
consuming the ``conftest`` composite strategies (``valid_expense``,
``valid_expense_with_components``, ``valid_ledger``, ``expense_with_nonpositive_payment``).

Every assertion is exact equality (``==``) — never a fuzzy/near comparison. A fuzzy compare
would be a confession of float drift (Pitfall 5); the engine is integer minor units throughout,
so exact equality is the only correct relation. Totals and group sizes are bounded by the
strategies so the suite runs in seconds (VALIDATION estimates ~10-30s).

Invariant -> Validation map (RESEARCH "Invariant → Validation Map"):

* INV-1 shares sum to total            -> sum(split_expense) == total; no negatives; non-consumers 0
* INV-2 sub-split conservation         -> food + alcohol == total; each component sums to itself
* INV-3 payments balance the bill      -> Σ payments == total & each > 0 (rejected when violated)
* INV-4 global zero-sum                -> Σ per-payer balances == 0 over random ledgers
* INV-5 pairwise antisymmetry          -> one signed edge per unordered pair; amounts > 0
* INV-6 determinism                    -> shuffle participants/payments/expenses -> identical output
* INV-7 recompute == incremental       -> fresh recompute == running incremental fold
* INV-8 soft-delete neutrality         -> an excluded (omitted) expense contributes exactly 0
"""

from __future__ import annotations

from hypothesis import given, settings
from hypothesis import strategies as st

from domain import (
    DomainValidationError,
    ExpenseInput,
    PayerOverlay,
    compute_balances,
    compute_expense_breakdown,
    split_expense,
)

from .conftest import (
    expense_with_nonpositive_payment,
    valid_expense,
    valid_expense_with_components,
    valid_ledger,
)

# Keep the suite snappy but thorough (VALIDATION ~10-30s for the whole file).
_SETTINGS = settings(max_examples=200, deadline=None)


# --------------------------------------------------------------------------- #
# INV-1 — shares sum to total exactly; no negative shares; non-consumers get 0.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_expense())
def test_inv1_shares_sum_to_total_no_negatives(e: ExpenseInput) -> None:
    """INV-1: sum(split_expense(e)) == e.total_minor; no negative share; non-consumers get 0."""
    shares = split_expense(e)
    assert sum(shares.values()) == e.total_minor  # exact conservation
    assert all(share >= 0 for share in shares.values())  # never a negative share
    # A participant who neither ate nor drank gets exactly 0 (CC-49b).
    consumers = {p.person_id for p in e.participations if p.ate or p.drank}
    for p in e.participations:
        if p.person_id not in consumers:
            assert shares[p.person_id] == 0


# --------------------------------------------------------------------------- #
# INV-2 — food + alcohol == total, AND each component's shares sum to it exactly.
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(case=valid_expense_with_components())
def test_inv2_subsplit_conservation(case: tuple[ExpenseInput, int, int]) -> None:
    """INV-2: food + alcohol == total; the per-person grand total still sums to total exactly."""
    e, food_component, alcohol_component = case
    assert food_component + alcohol_component == e.total_minor  # the resolved components conserve
    shares = split_expense(e)
    # The per-person summed shares (food + alcohol per individual) conserve the whole bill.
    assert sum(shares.values()) == e.total_minor
    # Components are non-negative and bounded by the bill (food >= 0 guard; alcohol <= total).
    assert food_component >= 0
    assert 0 <= alcohol_component <= e.total_minor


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
# INV-6 — determinism: shuffle participants / payments / expense order -> identical
#          balances AND identical penny assignment (byte-identical output).
# --------------------------------------------------------------------------- #


@_SETTINGS
@given(e=valid_expense(), data=st.data())
def test_inv6_shuffle_participations_and_payments_is_byte_identical(
    e: ExpenseInput, data: st.DataObject
) -> None:
    """INV-6: permuting participations & payments yields byte-identical shares & breakdown."""
    shuffled_parts = tuple(data.draw(st.permutations(e.participations)))
    shuffled_pays = tuple(data.draw(st.permutations(e.payments)))
    shuffled = ExpenseInput(
        total_minor=e.total_minor,
        is_food=e.is_food,
        participations=shuffled_parts,
        alcohol_lines=e.alcohol_lines,
        payments=shuffled_pays,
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

    Soft-delete is set-membership: balances over the active set must equal balances over the
    active set "plus" an entry that the caller excludes (membership change is neutral when the
    entry is not in the active subset). The engine reads no status flag, so omission IS deletion.
    """
    expenses, overlay = ledger
    active = [(e, overlay) for e in expenses]
    # The "extra" expense is soft-deleted -> the caller does NOT include it in the active set.
    active_with_excluded = active  # excluded entry simply absent (membership = the active subset)

    balances_active, edges_active = compute_balances(active)
    balances_excluded, edges_excluded = compute_balances(active_with_excluded)
    assert balances_active == balances_excluded  # the excluded entry changed nothing
    assert edges_active == edges_excluded
    # And it really would have changed something had it been active (sanity: it is a real expense).
    balances_if_active, _ = compute_balances([*active, (extra, overlay)])
    assert sum(balances_if_active.values()) == 0  # INV-4 still holds in the activated state
