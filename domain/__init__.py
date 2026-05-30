"""Pure calculation domain engine for the Trip Budget Planner.

This package is the correctness core: it computes expense splits, the food/alcohol
sub-split, payer roll-up, largest-remainder (Hamilton) rounding, and pairwise-from-ledger
net balances — entirely in integer minor units, with NO Django and NO float.

The public API surface (built across Waves 1-4) is re-exported from here so the future
Django service layer (Phase 2/3) imports a stable seam:
    apply_rounding, split_expense, roll_up_to_payers, net_balances,
    compute_expense_breakdown, compute_balances.

Wave 0 (this plan) establishes only the DTO contract and the typed-error contract;
the public re-exports of the orchestrators land in later waves.
"""
