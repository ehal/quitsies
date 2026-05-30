"""Pairwise-from-ledger net balances — the product's headline "who owes whom" (CORNER-CASES §1.6).

``net_balances`` is the CANONICAL v1 definition (CC-50, "Most dangerous" #2): for each unordered
payer pair, sum the *signed direct obligations* across all ACTIVE expenses into ONE antisymmetric
number per pair (INV-5). It is built bottom-up from each expense's own debtor->creditor
decomposition and NEVER from a per-payer net that is then re-decomposed — so it can never invent
an edge between two payers who never shared an expense (CC-50: A and C never transact, so A<->C is
always 0, even though the chain B owes A and C owes B exists).

Per-expense decomposition. A single expense's per-payer balance map splits into creditors
(balance > 0) and debtors (balance < 0) with ``Σ creditor == Σ |debtor|`` (INV-4 per expense).
Each debtor's deficit is distributed across the creditors in proportion to each creditor's
credit, using the canonical largest-remainder allocator so the integer minor units are conserved
exactly (no cent lost or created). For the catalog's worked cases this decomposition is unique:
a single creditor (CC-16/31/32/65) or a single debtor (CC-02/64) admits exactly one split, and
that is what every fixture asserts.

Aggregation. Signed obligations are summed per unordered pair across the ledger; opposing legs
cancel (CC-02: Женя↔Тимофей -> 0, emit NO edge) and unequal opposing legs net to ONE residual
with the larger debtor staying the debtor (CC-66). Each surviving pair emits one ``Edge`` with a
strictly positive amount (INV-5).

``simplify_debts`` is a v2 stub (SIMP-01) with NO logic — minimizing the number of transfers is
OUT OF SCOPE for v1 (PROJECT.md / Deferred Ideas) because it invents edges between non-transacting
parties. Money is integer minor units throughout; no binary IEEE-754 in the money path.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal

from domain.money import apply_rounding
from domain.types import Edge


def _decompose_expense(balance: Mapping[int, int]) -> dict[tuple[int, int], int]:
    """Decompose ONE expense's per-payer balance map into directed ``(debtor, creditor) -> amount``.

    Creditors (balance > 0) are owed; debtors (balance < 0) owe. ``Σ creditor == Σ |debtor|``
    (per-expense INV-4). Each debtor's deficit is distributed across the creditors in proportion
    to credit, allocated through ``apply_rounding`` so integer minor units are conserved exactly.
    A single-creditor or single-debtor expense (every catalog case) has a unique decomposition.
    """
    creditors = {pid: amt for pid, amt in balance.items() if amt > 0}
    debtors = {pid: -amt for pid, amt in balance.items() if amt < 0}  # store as positive deficit
    if not creditors or not debtors:
        return {}  # self-expense / all-zero -> no obligation (CC-30)

    total_credit = sum(creditors.values())
    obligations: dict[tuple[int, int], int] = {}

    for debtor, deficit in debtors.items():
        # Split this debtor's deficit across creditors in proportion to each creditor's credit.
        # Largest-remainder over the integer deficit conserves cents exactly (no drift).
        ideal = {
            creditor: Decimal(deficit) * Decimal(credit) / Decimal(total_credit)
            for creditor, credit in creditors.items()
        }
        allocated = apply_rounding(ideal, deficit)
        for creditor, amount in allocated.items():
            if amount > 0:
                obligations[(debtor, creditor)] = obligations.get((debtor, creditor), 0) + amount

    return obligations


def net_balances(per_expense_balances: Sequence[Mapping[int, int]]) -> list[Edge]:
    """Sum signed direct obligations per unordered payer pair across the ACTIVE ledger.

    Builds the canonical pairwise-from-ledger "who owes whom" (CC-50): each expense is decomposed
    into directed debtor->creditor obligations (``_decompose_expense``), then signed obligations
    are summed per UNORDERED pair across the whole ledger. Opposing legs cancel (CC-02 -> a single
    0, NO edge) and unequal opposing legs net to ONE residual with the larger debtor staying the
    debtor (CC-66). The pair view never connects two payers who never co-transacted (CC-50: no
    A<->C edge) because an obligation is only ever created within a single expense's decomposition.

    Args:
        per_expense_balances: One per-payer balance map per ACTIVE expense (the output of
            ``compute_expense_breakdown`` per expense). A self-expense / all-zero map yields no
            obligation.

    Returns:
        A ``list[Edge]`` — one antisymmetric edge per transacting pair whose summed obligation is
        non-zero, each with ``amount_minor > 0`` (INV-5). Sorted by ``(debtor, creditor)`` for
        determinism (INV-6). A pair that nets to 0 emits NO edge.
    """
    # Sum the SIGNED obligation per unordered pair. We key the running tally on the ORDERED pair
    # we first see and add the opposing leg as a negative; the sign then tells us the residual
    # direction. Using a canonical (low, high) key keeps the two legs on the same bucket.
    signed: dict[tuple[int, int], int] = {}

    for balance in per_expense_balances:
        for (debtor, creditor), amount in _decompose_expense(balance).items():
            lo, hi = (debtor, creditor) if debtor < creditor else (creditor, debtor)
            # Positive bucket value == lo owes hi; negative == hi owes lo.
            direction = 1 if (lo, hi) == (debtor, creditor) else -1
            signed[(lo, hi)] = signed.get((lo, hi), 0) + direction * amount

    edges: list[Edge] = []
    for (lo, hi), residual in signed.items():
        if residual > 0:  # lo owes hi
            edges.append(Edge(debtor_payer_id=lo, creditor_payer_id=hi, amount_minor=residual))
        elif residual < 0:  # hi owes lo
            edges.append(Edge(debtor_payer_id=hi, creditor_payer_id=lo, amount_minor=-residual))
        # residual == 0 -> opposing legs cancelled (CC-02): emit NO edge.

    edges.sort(key=lambda e: (e.debtor_payer_id, e.creditor_payer_id))
    return edges


def simplify_debts(edges: list[Edge]) -> list[Edge]:
    """v2 (SIMP-01) — debt-simplification is OUT OF SCOPE for v1.

    Minimizing the number of transfers (largest-debtor -> largest-creditor matching) would invent
    edges between payers who never shared an expense (CC-50), which is a different product than the
    user asked for. v1 exposes ONLY pairwise-from-ledger ``net_balances``. This stub carries the
    signature so a future v2 has a named extension point; it has NO logic.

    Raises:
        NotImplementedError: always — this is a deferred v2 feature, not a v1 behavior.
    """
    raise NotImplementedError(
        "simplify_debts is a v2 feature (SIMP-01); v1 exposes only pairwise net_balances"
    )
