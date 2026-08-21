"""Orchestrators: compose the Wave-2 primitives into per-expense and whole-trip results.

``compute_expense_breakdown`` is the per-expense pipeline:

    split_expense(e)              -> per_individual shares (penny on the INDIVIDUAL; INV-1)
    roll_up_to_payers(shares, ov) -> per_payer_charge nodes (couple/family roll-up; CC-24/56)
    aggregate payments per payer  -> paid[payer] (duplicate payer lines SUM first; CC-63)
    balance = paid − charge       -> per_payer_balance over the UNION of payer keys (INV-4)

``compute_balances`` is the whole-trip fold: it runs ``compute_expense_breakdown`` over the
ACTIVE ledger subset (soft-delete is set-membership — the engine never reads a status flag;
CC-25/67/71), accumulates per-payer balances across expenses (order-independent — INV-6), and
calls ``net_balances`` to produce the pairwise "who owes whom" edges (INV-5). Recompute over
the active set is the single source of truth (INV-7); ``Σ balances == 0`` on every fold (INV-4).

Money stays integer minor units throughout — no binary IEEE-754 anywhere (the no-binary guard
covers the money path), no hardcoded scale (CC-29 / CC-54).
"""

from __future__ import annotations

from collections.abc import Iterable

from domain.netting import net_balances
from domain.rollup import roll_up_to_payers
from domain.split import (
    _resolve_alcohol_component,
    _resolve_personal_component,
    split_expense,
)
from domain.types import Edge, ExpenseBreakdown, ExpenseInput, PayerOverlay


def _aggregate_payments(e: ExpenseInput, overlay: PayerOverlay) -> dict[int, int]:
    """Sum payment amounts per RESOLVED PAYER NODE (duplicate lines aggregate first — CC-63).

    Each payment's payer is resolved through the SAME per-expense overlay as the charge
    roll-up (``roll_up_to_payers`` keys on ``overlay.resolve(person_id)``), so payments and
    charges live in one key space — the resolved payer node (MON-1). Without this, a payment
    physically made by a *dependent* (a person whose ``settled_by`` points at another) is
    credited to the dependent as a standalone node instead of rolling onto their settling
    payer: the per-payer balances and the "who owes whom" edges then come out economically
    WRONG (e.g. a spouse appears to owe their own partner), and an ordinary "each spouse pays
    their couple's half" expense even trips ``AMBIGUOUS_MULTI_PAYER_NETTING``. Resolving the
    payer node here makes a dependent's payment correctly settle their payer — the flagship
    "3 couples, one spouse pays for the pair" case (the project's first economic subject).

    Balances are keyed per resolved payer, never per payment row: two card taps by the same
    person ``[A 3000, A 2000]`` become ``resolve(A)`` paid 5000.
    """
    paid: dict[int, int] = {}
    for p in e.payments:
        payer = overlay.resolve(p.payer_person_id)
        paid[payer] = paid.get(payer, 0) + p.amount_minor
    return paid


def compute_expense_breakdown(e: ExpenseInput, overlay: PayerOverlay) -> ExpenseBreakdown:
    """Split -> roll up -> per-payer balances for ONE expense (CORNER-CASES §1.6).

    Pipeline:

    1. ``per_individual = split_expense(e)`` — per-participant integer shares (``Σ == total``,
       INV-1); the penny is assigned at the INDIVIDUAL level (CC-24 / CC-56 / CC-64).
    2. ``per_payer_charge = roll_up_to_payers(per_individual, overlay)`` — each individual's
       share is summed onto its ``settled_by`` node (couple/family roll-up; the node is never
       re-rounded). An absent ``settled_by`` target materializes via its dependent (CC-57). A
       personal item needs NO roll-up change: it is already folded into its owner's individual
       share, so plain integer addition lands it wholly on that owner's settling payer (Ф2).
    3. ``paid`` aggregates payments per payer (duplicate lines SUM first — CC-63).
    4. ``per_payer_balance[payer] = paid.get(payer, 0) − charge.get(payer, 0)`` over the UNION
       of payer keys and charge keys: a non-participating payer appears via ``paid`` (CC-18 /
       CC-61), an absent ``settled_by`` target appears via ``charge`` (CC-57 / CC-19). A payer
       who paid exactly his rolled-up charge nets to 0 (CC-30 / CC-61).

    ``Σ per_payer_balance == 0`` (INV-4) holds because ``Σ paid == total == Σ charge`` — the
    split conserves the bill (INV-1) and the roll-up is a pure SUM, so money is neither lost
    nor created. Validation lives in ``split_expense`` (it raises ``DomainValidationError`` on
    bad arithmetic input before any balance is computed).

    Args:
        e: The expense to break down (validated arithmetic input).
        overlay: The per-expense payer-overlay snapshot resolving each person to a payer node.

    Returns:
        A frozen ``ExpenseBreakdown`` exposing ``per_individual``, ``per_payer_charge``,
        ``per_payer_balance`` and ``per_payer_paid`` (each a tuple of ``(id, amount_minor)`` pairs
        sorted by id), plus the integer ``food_component``, ``alcohol_component`` and
        ``personal_component`` (``food + alcohol + personal == total``, INV-2 — the alcohol and
        personal sides are re-resolved via the engine-internal ``_resolve_alcohol_component`` /
        ``_resolve_personal_component``).

    Raises:
        DomainValidationError: propagated from ``split_expense`` for invalid input.
    """
    per_individual = split_expense(e)
    per_payer_charge = roll_up_to_payers(per_individual, overlay)
    paid = _aggregate_payments(e, overlay)

    # Union of payer keys (paid) and charge keys: a payer may appear in one but not the other
    # (pure creditor who didn't participate; absent settled_by target who only carries a charge).
    payer_ids = set(paid) | set(per_payer_charge)
    per_payer_balance = {
        payer: paid.get(payer, 0) - per_payer_charge.get(payer, 0) for payer in payer_ids
    }

    # Surface the food/alcohol/personal split the engine already resolved (and split_expense
    # discards). Re-resolving is pure: split_expense(e) above validated the input and raises
    # identically on bad input FIRST, so this is only reached for valid expenses. INV-2 holds by
    # construction — ALCOHOL_EXCEEDS_TOTAL and PERSONAL_EXCEEDS_TOTAL together bound the two
    # non-shared layers, so food_component >= 0 and the three sum to total.
    alcohol_component = _resolve_alcohol_component(e)
    personal_component = _resolve_personal_component(e)
    food_component = e.total_minor - alcohol_component - personal_component

    return ExpenseBreakdown(
        per_individual=_as_pairs(per_individual),
        per_payer_charge=_as_pairs(per_payer_charge),
        per_payer_balance=_as_pairs(per_payer_balance),
        # The same ``paid`` the balance above subtracted from — exposed rather than discarded, so
        # a caller asking "what did this WALLET front?" gets the payer-node answer instead of
        # having to read the person-keyed payment rows and guess.
        per_payer_paid=_as_pairs(paid),
        food_component=food_component,
        alcohol_component=alcohol_component,
        personal_component=personal_component,
    )


def compute_balances(
    ledger: Iterable[tuple[ExpenseInput, PayerOverlay]],
) -> tuple[dict[int, int], list[Edge]]:
    """Pure fold over the ACTIVE ledger -> ``(per_payer_balance, pairwise_edges)``.

    Each ledger item is an ``(expense, overlay)`` pair — the overlay is the per-expense
    snapshot taken at creation (CC-23), so a later trip-config change never rewrites history.
    The ledger is the ACTIVE subset passed by the caller: soft-delete is set-membership and the
    engine never reads a status flag (CC-25 / CC-69). A previously netted pair re-opens the
    moment a leg is dropped from the set (CC-67); re-disabling an already-absent expense is a
    no-op on balances because membership is a set (CC-71).

    The fold accumulates per-payer balances across expenses (order-independent — INV-6; recompute
    over the active set is the single source of truth — INV-7) and pins ``Σ balances == 0``
    (INV-4). ``net_balances`` then produces the pairwise "who owes whom" edges (one antisymmetric
    edge per transacting pair — INV-5; never an edge between non-transacting payers — CC-50).

    Args:
        ledger: An iterable of ``(ExpenseInput, PayerOverlay)`` pairs — the ACTIVE subset.

    Returns:
        ``(per_payer_balance, edges)``: the accumulated signed balance per payer (``Σ == 0``)
        and the pairwise-from-ledger edge list.
    """
    accumulated: dict[int, int] = {}
    per_expense_balances: list[dict[int, int]] = []

    for e, overlay in ledger:
        breakdown = compute_expense_breakdown(e, overlay)
        expense_balance = dict(breakdown.per_payer_balance)
        per_expense_balances.append(expense_balance)
        for payer, amount in expense_balance.items():
            accumulated[payer] = accumulated.get(payer, 0) + amount

    # INV-4: each per-expense fold conserves money, so the running total does too. This is a
    # load-bearing money-conservation guarantee, so it is an explicit raise — NOT an `assert`,
    # which `python -O` strips, silently disabling the check in an optimized deployment (WR-01).
    if sum(accumulated.values()) != 0:
        raise AssertionError("INV-4 violated: per-payer balances must sum to 0")

    edges = net_balances(per_expense_balances)

    # INV-5: at most one antisymmetric edge per unordered payer pair. Explicit raise (not an
    # `assert`) for the same -O-stripping reason (WR-01).
    seen_pairs = {frozenset((edge.debtor_payer_id, edge.creditor_payer_id)) for edge in edges}
    if len(seen_pairs) != len(edges):
        raise AssertionError("INV-5 violated: more than one edge per payer pair")

    return accumulated, edges


def _as_pairs(mapping: dict[int, int]) -> tuple[tuple[int, int], ...]:
    """Freeze a ``{id: amount}`` map into a deterministic id-sorted tuple of pairs."""
    return tuple(sorted(mapping.items()))
