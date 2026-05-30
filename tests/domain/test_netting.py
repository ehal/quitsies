"""Netting + soft-delete fixtures for ``domain.netting`` and the ``compute_balances`` fold.

These pin the product's single most consequential decision (§1.6, "Most dangerous" #2 / #7):

* **net_balances is pairwise-from-ledger** — sum signed direct obligations per unordered payer
  pair across the ACTIVE ledger; opposing legs cancel (CC-02), partial debts net to ONE residual
  with the larger debtor staying the debtor (CC-66), and a pair summing to 0 emits NO edge.
* **CC-50 (canonical guard)** — chained debt B owes A AND C owes B must produce {B->A, C->B} and
  NEVER an A<->C edge. Inventing "C owes A" is v2 greedy debt-simplification and is OUT OF SCOPE.
* **compute_balances** is a pure order-independent fold over the active subset; soft-delete is
  set-membership (the engine never reads a status flag): removing a leg re-opens a netted pair
  (CC-25/67), full recompute == incremental (CC-28/68), multi-payer delete zeroes all payers
  (CC-69), participant-set edits recompute cleanly (CC-70), and re-disable is idempotent (CC-71).
* **simplify_debts** is a v2 stub with NO logic — it raises ``NotImplementedError``.
"""

from __future__ import annotations

import pytest
from domain.errors import AMBIGUOUS_MULTI_PAYER_NETTING, DomainValidationError
from domain.netting import net_balances, simplify_debts
from domain.orchestrators import compute_balances
from domain.types import (
    Edge,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
)


def _part(person_id: int, *, ate: bool = True, drank: bool = False) -> ParticipationInput:
    return ParticipationInput(person_id=person_id, ate=ate, drank=drank)


def _pay(payer_person_id: int, amount_minor: int) -> PaymentInput:
    return PaymentInput(payer_person_id=payer_person_id, amount_minor=amount_minor)


def _overlay(*pairs: tuple[int, int]) -> PayerOverlay:
    return PayerOverlay(settled_by=tuple(pairs))


def _expense(
    total: int, eaters: tuple[int, ...], payer: int
) -> tuple[ExpenseInput, PayerOverlay]:
    """A non-food equal-split expense over ``eaters``, fully paid by ``payer`` (self-settled)."""
    return (
        ExpenseInput(
            total_minor=total,
            is_food=False,
            participations=tuple(_part(pid) for pid in eaters),
            alcohol_lines=(),
            payments=(_pay(payer, total),),
        ),
        _overlay(),
    )


def _edge_map(edges: list[Edge]) -> dict[tuple[int, int], int]:
    """``{(debtor, creditor): amount}`` for terse assertions."""
    return {(e.debtor_payer_id, e.creditor_payer_id): e.amount_minor for e in edges}


def _pairs(edges: list[Edge]) -> set[frozenset[int]]:
    return {frozenset((e.debtor_payer_id, e.creditor_payer_id)) for e in edges}


# --------------------------------------------------------------------------- #
# CC-02 — canonical netting: two days cancel to zero on one pair
# --------------------------------------------------------------------------- #


def test_cc02_two_day_netting_cancels_one_pair_to_zero() -> None:
    """CC-02: Женя↔Тимофей nets to 0 (one 0, not two edges); Толя owes Женя 100 + Тимофей 100."""
    # E1: Женя(1) pays 30000, eaters 1,2,3 -> +20000/-10000/-10000.
    e1 = _expense(30000, (1, 2, 3), payer=1)
    # E2: Тимофей(3) pays 30000, eaters 1,2,3 -> -10000/-10000/+20000.
    e2 = _expense(30000, (1, 2, 3), payer=3)
    balances, edges = compute_balances([e1, e2])
    assert balances == {1: 10000, 2: -20000, 3: 10000}  # aggregate (sum 0)
    assert sum(balances.values()) == 0  # INV-4
    em = _edge_map(edges)
    # Толя(2) owes Женя(1) 100.00 AND Тимофей(3) 100.00.
    assert em == {(2, 1): 10000, (2, 3): 10000}
    # The Женя(1)↔Тимофей(3) pair is a single 0 -> NO edge between them.
    assert frozenset((1, 3)) not in _pairs(edges)


# --------------------------------------------------------------------------- #
# CC-50 — canonical guard: pairwise-from-ledger, NOT greedy simplification
# --------------------------------------------------------------------------- #


def test_cc50_chained_debt_is_pairwise_not_greedy() -> None:
    """CC-50: E1 (B owes A 5000) + E2 (C owes B 5000) -> {B->A, C->B}; NEVER an A<->C edge."""
    # E1: A(1) pays 10000, eaters A,B -> B owes A 5000.
    e1 = _expense(10000, (1, 2), payer=1)
    # E2: B(2) pays 10000, eaters B,C -> C owes B 5000.
    e2 = _expense(10000, (2, 3), payer=2)
    balances, edges = compute_balances([e1, e2])
    assert balances == {1: 5000, 2: 0, 3: -5000}  # B nets to 0 but is NOT edgeless
    em = _edge_map(edges)
    assert em == {(2, 1): 5000, (3, 2): 5000}  # B->A 5000 AND C->B 5000
    # The decisive assertion: NO edge connects A(1) and C(3) — they never transacted.
    assert frozenset((1, 3)) not in _pairs(edges)
    # B(2) carries BOTH an incoming and an outgoing edge (net 0 but per-pair non-empty).
    assert (3, 2) in em and (2, 1) in em


# --------------------------------------------------------------------------- #
# CC-66 — opposing debts partially net to ONE residual (larger debtor stays)
# --------------------------------------------------------------------------- #


def test_cc66_partial_net_keeps_larger_debtor() -> None:
    """CC-66: B owes A 5000 (E1) vs A owes B 3000 (E2) -> ONE edge B->A 2000."""
    e1 = _expense(10000, (1, 2), payer=1)  # B owes A 5000
    e2 = _expense(6000, (1, 2), payer=2)  # A owes B 3000
    balances, edges = compute_balances([e1, e2])
    assert balances == {1: 2000, 2: -2000}  # sum 0
    em = _edge_map(edges)
    assert em == {(2, 1): 2000}  # single residual, B (larger debtor) stays debtor
    assert frozenset((1, 2)) in _pairs(edges) and len(edges) == 1


# --------------------------------------------------------------------------- #
# CC-32 — three-way netting that does NOT fully cancel (single creditor)
# --------------------------------------------------------------------------- #


def test_cc32_three_way_partial_netting_per_expense_summation() -> None:
    """CC-32: three-way partial netting via CANONICAL per-expense-direct-obligation summation.

    The catalog's CC-32 worked "expected" ({B->A 1500, C->A 3900}, B<->C net 0) decomposes the
    AGGREGATE balances (A sole creditor). But CC-50 PINS the canonical rule: sum signed DIRECT
    obligations per pair from the active ledger; NEVER collapse to per-payer net then re-decompose.
    B and C DID transact directly in E2 (C owes B 1500), so the per-expense summation surfaces a
    real B<->C edge. The two definitions diverge exactly here; per CC-50 we keep the per-expense
    one (it also satisfies every aggregate balance and Σ==0). See SUMMARY deviation note.
    """
    e1 = _expense(9000, (1, 2, 3), payer=1)  # E1: B->A 3000, C->A 3000
    e2 = _expense(3000, (2, 3), payer=2)  # E2: C->B 1500
    e3 = _expense(1200, (1, 3), payer=3)  # E3: A->C 600 (nets against E1's C->A)
    balances, edges = compute_balances([e1, e2, e3])
    assert balances == {1: 5400, 2: -1500, 3: -3900}  # aggregate balances unchanged (sum 0)
    em = _edge_map(edges)
    # B->A 30.00; C->A 24.00 (3000 from E1 − 600 A->C from E3); C->B 15.00 (E2).
    assert em == {(2, 1): 3000, (3, 1): 2400, (3, 2): 1500}
    # Each payer's NET across its edges equals its aggregate balance (money conserved):
    assert em[(2, 1)] - em[(3, 2)] == 1500  # B owes 3000 to A, is owed 1500 by C -> net -1500
    assert em[(3, 1)] + em[(3, 2)] == 3900  # C owes A 2400 + B 1500 -> net -3900
    assert em[(2, 1)] + em[(3, 1)] == 5400  # A is owed by B(3000) + C(2400) = 5400


# --------------------------------------------------------------------------- #
# CC-65 — pure creditor across many expenses (all edges point to P)
# --------------------------------------------------------------------------- #


def test_cc65_pure_creditor_all_edges_point_to_p() -> None:
    """CC-65: P funds all -> Q owes P 6000, R owes P 6000, S owes P 3000; P has no out-edge."""
    # E1: P(1) pays 6000, eaters Q(2),R(3) -> 3000 each (P ate=false).
    e1 = (
        ExpenseInput(
            total_minor=6000,
            is_food=False,
            participations=(_part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(1, 6000),),
        ),
        _overlay(),
    )
    # E2: P(1) pays 9000, eaters Q(2),R(3),S(4) -> 3000 each.
    e2 = (
        ExpenseInput(
            total_minor=9000,
            is_food=False,
            participations=(_part(2), _part(3), _part(4)),
            alcohol_lines=(),
            payments=(_pay(1, 9000),),
        ),
        _overlay(),
    )
    balances, edges = compute_balances([e1, e2])
    assert balances == {1: 15000, 2: -6000, 3: -6000, 4: -3000}  # sum 0
    em = _edge_map(edges)
    assert em == {(2, 1): 6000, (3, 1): 6000, (4, 1): 3000}
    # Every edge points TOWARD P(1); P has no outgoing edge.
    assert all(e.creditor_payer_id == 1 for e in edges)
    assert sum(em.values()) == 15000


def test_cc65_sign_stable_regardless_of_expense_order() -> None:
    """CC-65: order-independence (INV-6) — shuffling expense order yields identical balances."""
    e1 = (
        ExpenseInput(
            total_minor=6000,
            is_food=False,
            participations=(_part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(1, 6000),),
        ),
        _overlay(),
    )
    e2 = (
        ExpenseInput(
            total_minor=9000,
            is_food=False,
            participations=(_part(2), _part(3), _part(4)),
            alcohol_lines=(),
            payments=(_pay(1, 9000),),
        ),
        _overlay(),
    )
    fwd, _ = compute_balances([e1, e2])
    rev, _ = compute_balances([e2, e1])
    assert fwd == rev


# --------------------------------------------------------------------------- #
# CC-30 — self-expense: no edges
# --------------------------------------------------------------------------- #


def test_cc30_self_expense_emits_no_edges() -> None:
    """CC-30: sole eater == sole payer -> balance 0, empty edge list (no self-edge)."""
    e = _expense(2500, (1,), payer=1)
    balances, edges = compute_balances([e])
    assert balances == {1: 0}
    assert edges == []


# --------------------------------------------------------------------------- #
# Soft-delete = set-membership (recompute over the ACTIVE subset)
# --------------------------------------------------------------------------- #


def test_cc25_softdelete_excluded_entry_recomputes_to_zero_contribution() -> None:
    """CC-25: delete E1 -> active {E2}: Толя +30, Тимофей -30, Женя absent (0). E1 contributes 0."""
    # E1: Женя(1) pays 10000, eaters Толя(2),Тимофей(3) -> 5000 each.
    e1 = (
        ExpenseInput(
            total_minor=10000,
            is_food=False,
            participations=(_part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(1, 10000),),
        ),
        _overlay(),
    )
    # E2: Толя(2) pays 6000, eaters Толя(2),Тимофей(3) -> 3000 each.
    e2 = (
        ExpenseInput(
            total_minor=6000,
            is_food=False,
            participations=(_part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(2, 6000),),
        ),
        _overlay(),
    )
    # Active subset is {E2} only — the caller drops E1 (soft-delete = set-membership).
    balances, edges = compute_balances([e2])
    assert balances == {2: 3000, 3: -3000}  # sum 0
    assert _edge_map(edges) == {(3, 2): 3000}  # Тимофей owes Толя 30.00
    # Sanity: with both active the picture differs (E1 contributes when present).
    both, _ = compute_balances([e1, e2])
    assert both == {1: 10000, 2: -2000, 3: -8000}


def test_cc67_softdelete_reopens_a_previously_netted_pair() -> None:
    """CC-67: CC-02 setup, delete E1 -> Женя↔Тимофей pair re-opens (no longer 0)."""
    e1 = _expense(30000, (1, 2, 3), payer=1)
    e2 = _expense(30000, (1, 2, 3), payer=3)
    # Before delete: Женя↔Тимофей == 0 (CC-02).
    _, before = compute_balances([e1, e2])
    assert frozenset((1, 3)) not in _pairs(before)
    # Soft-delete E1: active = {E2}.
    balances, edges = compute_balances([e2])
    assert balances == {1: -10000, 2: -10000, 3: 20000}  # sum 0
    em = _edge_map(edges)
    assert em == {(1, 3): 10000, (2, 3): 10000}  # Женя owes Тимофей AND Толя owes Тимофей
    assert frozenset((1, 3)) in _pairs(edges)  # the pair is no longer netted to 0


def test_cc28_full_recompute_equals_incremental() -> None:
    """CC-28: after create/delete/create, recompute over active {E2,E3} == catalog values."""
    # E2: Толя(2) pays 50.00, sole eater Тимофей(3) -> Толя +5000, Тимофей -5000.
    e2 = (
        ExpenseInput(
            total_minor=5000,
            is_food=False,
            participations=(_part(3),),
            alcohol_lines=(),
            payments=(_pay(2, 5000),),
        ),
        _overlay(),
    )
    # E3: Тимофей(3) pays 30.00, sole eater Женя(1) -> Тимофей +3000, Женя -3000.
    e3 = (
        ExpenseInput(
            total_minor=3000,
            is_food=False,
            participations=(_part(1),),
            alcohol_lines=(),
            payments=(_pay(3, 3000),),
        ),
        _overlay(),
    )
    balances, _ = compute_balances([e2, e3])  # E1 deleted -> not in the active set
    assert balances == {2: 5000, 3: -2000, 1: -3000}  # sum 0
    assert sum(balances.values()) == 0


def test_cc68_undelete_restores_exact_balances_after_intervening_expense() -> None:
    """CC-68: E1 + E2 active (E1 un-deleted) == never-deleted result, byte-identical."""
    # E1: Женя(1) pays 100.00, sole eater Толя(2) -> Женя +10000, Толя -10000.
    e1 = (
        ExpenseInput(
            total_minor=10000,
            is_food=False,
            participations=(_part(2),),
            alcohol_lines=(),
            payments=(_pay(1, 10000),),
        ),
        _overlay(),
    )
    # E2: Толя(2) pays 40.00, sole eater Тимофей(3) -> Толя +4000, Тимофей -4000.
    e2 = (
        ExpenseInput(
            total_minor=4000,
            is_food=False,
            participations=(_part(3),),
            alcohol_lines=(),
            payments=(_pay(2, 4000),),
        ),
        _overlay(),
    )
    balances, _ = compute_balances([e1, e2])  # un-deleted -> both active
    assert balances == {1: 10000, 2: -6000, 3: -4000}  # sum 0; byte-identical to never-deleting


def test_cc69_softdelete_multipayer_zeroes_all_payers() -> None:
    """CC-69: delete a MULTI-PAYER expense -> active {E2}: Женя -15, Толя 0, Тимофей +15."""
    # E1 multi-payer: total 10000, Женя 6000 + Толя 4000, eaters 1,2,3 -> 3334/3333/3333.
    e1 = (
        ExpenseInput(
            total_minor=10000,
            is_food=False,
            participations=(_part(1), _part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(1, 6000), _pay(2, 4000)),
        ),
        _overlay(),
    )
    # E2: Тимофей(3) pays 3000, eaters Тимофей(3),Женя(1) -> 1500 each.
    e2 = (
        ExpenseInput(
            total_minor=3000,
            is_food=False,
            participations=(_part(3), _part(1)),
            alcohol_lines=(),
            payments=(_pay(3, 3000),),
        ),
        _overlay(),
    )
    # Both active: Женя +1166, Толя +667, Тимофей -1833.
    both, _ = compute_balances([e1, e2])
    assert both == {1: 1166, 2: 667, 3: -1833}
    # Soft-delete E1 (multi-payer): active = {E2}. Both Женя's +2666 and Толя's +667 vanish.
    balances, edges = compute_balances([e2])
    assert balances == {3: 1500, 1: -1500}  # sum 0
    assert _edge_map(edges) == {(1, 3): 1500}  # Женя owes Тимофей 15.00


def test_cc70_edit_changing_participant_set_recomputes_cleanly() -> None:
    """CC-70: edit drops a participant -> recompute over {E1'}: old 30/30/30 does not survive."""
    # E1' total 9000, eaters Толя(2),Тимофей(3) -> 4500 each, payer Женя(1) non-eater.
    e1_prime = (
        ExpenseInput(
            total_minor=9000,
            is_food=False,
            participations=(_part(2), _part(3)),
            alcohol_lines=(),
            payments=(_pay(1, 9000),),
        ),
        _overlay(),
    )
    balances, edges = compute_balances([e1_prime])
    assert balances == {1: 9000, 2: -4500, 3: -4500}  # sum 0; NOT the old 3000-each split
    assert _edge_map(edges) == {(2, 1): 4500, (3, 1): 4500}


def test_cc71_sigma_zero_in_deleted_state_and_redisable_idempotent() -> None:
    """CC-71: Σ==0 holds in the deleted state; re-disable (same active set) is idempotent."""
    # E1: Женя(1) pays 50.00, eaters Женя(1),Толя(2) -> 2500 each.
    e1 = (
        ExpenseInput(
            total_minor=5000,
            is_food=False,
            participations=(_part(1), _part(2)),
            alcohol_lines=(),
            payments=(_pay(1, 5000),),
        ),
        _overlay(),
    )
    # E2: Толя(2) pays 50.00, eaters Толя(2),Женя(1) -> 2500 each.
    e2 = (
        ExpenseInput(
            total_minor=5000,
            is_food=False,
            participations=(_part(2), _part(1)),
            alcohol_lines=(),
            payments=(_pay(2, 5000),),
        ),
        _overlay(),
    )
    both, _ = compute_balances([e1, e2])
    assert both == {1: 0, 2: 0}  # netted flat
    # Soft-delete E1 -> active {E2}: Толя +25, Женя -25.
    once, _ = compute_balances([e2])
    assert once == {2: 2500, 1: -2500}
    assert sum(once.values()) == 0  # INV-4 in the deleted state
    # Re-disable E1 (already absent) -> identical active set -> idempotent on balances.
    twice, _ = compute_balances([e2])
    assert twice == once


# --------------------------------------------------------------------------- #
# net_balances called directly on per-expense balance maps (primitive contract)
# --------------------------------------------------------------------------- #


def test_net_balances_empty_ledger_is_empty() -> None:
    """No expenses -> no edges."""
    assert net_balances([]) == []


def test_net_balances_single_creditor_decomposition_is_unique() -> None:
    """One creditor, two debtors -> each debtor owes the sole creditor their full deficit."""
    # Single expense balance map: creditor A(1) +1000, debtors B(2) -600, C(3) -400.
    edges = net_balances([{1: 1000, 2: -600, 3: -400}])
    assert _edge_map(edges) == {(2, 1): 600, (3, 1): 400}


def test_net_balances_single_debtor_decomposition_is_unique() -> None:
    """One debtor, two creditors -> the lone debtor owes each creditor its FULL credit (unique).

    A VALID per-expense balance map conserves money (Σ creditor == |debtor| — per-expense INV-4).
    Debtor C(3) owes 1001; creditors A(1) credit 1000 and B(2) credit 1. The decomposition is
    exact integer arithmetic with no rounding: C owes A 1000 and C owes B 1 (no invented edge,
    no phantom 0-amount edge — a 0-credit payer is not a creditor at all).
    """
    edges = net_balances([{1: 1000, 2: 1, 3: -1001}])
    assert _edge_map(edges) == {(3, 1): 1000, (3, 2): 1}
    assert all(e.amount_minor > 0 for e in edges)


# --------------------------------------------------------------------------- #
# CR-01 — multi-creditor AND multi-debtor expense is REJECTED as ambiguous (CC-50)
# --------------------------------------------------------------------------- #


def test_cr01_multi_payer_multi_debtor_expense_is_rejected() -> None:
    """CR-01: >=2 creditors AND >=2 debtors has no unique decomposition -> reject (CC-50).

    Repro from the review: A pays 6000 / B pays 4000, eaters A,B,C,D equal over a 10000 bill ->
    per-payer balances {1:+3500, 2:+1500, 3:-2500, 4:-2500} (2 creditors, 2 debtors). Any
    matching invents an edge between non-transacting parties (e.g. "C owes B"), the exact CC-50
    anti-feature. v1 raises AMBIGUOUS_MULTI_PAYER_NETTING instead of inventing an allocation.
    """
    with pytest.raises(DomainValidationError) as exc:
        net_balances([{1: 3500, 2: 1500, 3: -2500, 4: -2500}])
    assert exc.value.code == AMBIGUOUS_MULTI_PAYER_NETTING


def test_cr01_multi_payer_multi_debtor_via_compute_balances_is_rejected() -> None:
    """CR-01: the rejection also fires through the orchestrator on a real multi-payer expense.

    Bill 10000, payments A(1) 6000 + B(2) 4000, eaters A,B,C,D equal -> 2 creditors, 2 debtors.
    """
    e = (
        ExpenseInput(
            total_minor=10000,
            is_food=False,
            participations=(_part(1), _part(2), _part(3), _part(4)),
            alcohol_lines=(),
            payments=(_pay(1, 6000), _pay(2, 4000)),
        ),
        _overlay(),
    )
    with pytest.raises(DomainValidationError) as exc:
        compute_balances([e])
    assert exc.value.code == AMBIGUOUS_MULTI_PAYER_NETTING


def test_cr01_single_creditor_multi_debtor_remains_valid() -> None:
    """CR-01 boundary: a single creditor with MANY debtors stays valid and unique (CC-65)."""
    edges = net_balances([{1: 1000, 2: -400, 3: -300, 4: -300}])
    assert _edge_map(edges) == {(2, 1): 400, (3, 1): 300, (4, 1): 300}


def test_cr01_single_debtor_multi_creditor_remains_valid() -> None:
    """CR-01 boundary: a single debtor with MANY creditors stays valid and unique (CC-16)."""
    edges = net_balances([{1: 400, 2: 300, 3: 300, 4: -1000}])
    assert _edge_map(edges) == {(4, 1): 400, (4, 2): 300, (4, 3): 300}


# --------------------------------------------------------------------------- #
# simplify_debts is a v2 stub with NO logic (Deferred Ideas / SIMP-01)
# --------------------------------------------------------------------------- #


def test_simplify_debts_is_a_v2_stub_raising_not_implemented() -> None:
    """simplify_debts raises NotImplementedError — debt-simplification is OUT OF SCOPE for v1."""
    with pytest.raises(NotImplementedError):
        simplify_debts([Edge(debtor_payer_id=2, creditor_payer_id=1, amount_minor=5000)])
    # Even on an empty input it must not silently "simplify".
    with pytest.raises(NotImplementedError):
        simplify_debts([])
