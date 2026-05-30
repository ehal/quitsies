"""Orchestrators: compose the Wave-2 primitives into per-expense and whole-trip results.

``compute_expense_breakdown`` is the per-expense pipeline:

    split_expense(e)              -> per_individual shares (penny on the INDIVIDUAL; INV-1)
    roll_up_to_payers(shares, ov) -> per_payer_charge nodes (couple/family roll-up; CC-24/56)
    aggregate payments per payer  -> paid[payer] (duplicate payer lines SUM first; CC-63)
    balance = paid − charge       -> per_payer_balance over the UNION of payer keys (INV-4)

The whole-trip fold ``compute_balances`` (which runs this per expense over the ACTIVE ledger and
nets the result into pairwise edges) is added alongside ``net_balances`` in Wave 3.

Money stays integer minor units throughout — no binary IEEE-754 anywhere (the no-binary guard
covers the money path), no hardcoded scale (CC-29 / CC-54).
"""

from __future__ import annotations

from domain.rollup import roll_up_to_payers
from domain.split import split_expense
from domain.types import ExpenseBreakdown, ExpenseInput, PayerOverlay


def _aggregate_payments(e: ExpenseInput) -> dict[int, int]:
    """Sum payment amounts per PAYER (duplicate payer lines aggregate before netting — CC-63).

    Balances are keyed per payer, never per payment row: two card taps by the same person
    [A 3000, A 2000] become A paid 5000.
    """
    paid: dict[int, int] = {}
    for p in e.payments:
        paid[p.payer_person_id] = paid.get(p.payer_person_id, 0) + p.amount_minor
    return paid


def compute_expense_breakdown(e: ExpenseInput, overlay: PayerOverlay) -> ExpenseBreakdown:
    """Split -> roll up -> per-payer balances for ONE expense (CORNER-CASES §1.6).

    Pipeline:

    1. ``per_individual = split_expense(e)`` — per-participant integer shares (``Σ == total``,
       INV-1); the penny is assigned at the INDIVIDUAL level (CC-24 / CC-56 / CC-64).
    2. ``per_payer_charge = roll_up_to_payers(per_individual, overlay)`` — each individual's
       share is summed onto its ``settled_by`` node (couple/family roll-up; the node is never
       re-rounded). An absent ``settled_by`` target materializes via its dependent (CC-57).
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
        A frozen ``ExpenseBreakdown`` exposing ``per_individual``, ``per_payer_charge``, and
        ``per_payer_balance`` (each a tuple of ``(id, amount_minor)`` pairs sorted by id).

    Raises:
        DomainValidationError: propagated from ``split_expense`` for invalid input.
    """
    per_individual = split_expense(e)
    per_payer_charge = roll_up_to_payers(per_individual, overlay)
    paid = _aggregate_payments(e)

    # Union of payer keys (paid) and charge keys: a payer may appear in one but not the other
    # (pure creditor who didn't participate; absent settled_by target who only carries a charge).
    payer_ids = set(paid) | set(per_payer_charge)
    per_payer_balance = {
        payer: paid.get(payer, 0) - per_payer_charge.get(payer, 0) for payer in payer_ids
    }

    return ExpenseBreakdown(
        per_individual=_as_pairs(per_individual),
        per_payer_charge=_as_pairs(per_payer_charge),
        per_payer_balance=_as_pairs(per_payer_balance),
    )


def _as_pairs(mapping: dict[int, int]) -> tuple[tuple[int, int], ...]:
    """Freeze a ``{id: amount}`` map into a deterministic id-sorted tuple of pairs."""
    return tuple(sorted(mapping.items()))
