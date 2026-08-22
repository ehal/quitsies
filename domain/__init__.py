"""Pure calculation domain engine for the Trip Budget Planner.

This package is the correctness core: it computes expense splits, the food/alcohol
sub-split, payer roll-up, largest-remainder (Hamilton) rounding, and pairwise-from-ledger
net balances — entirely in integer minor units, with NO Django and NO binary IEEE-754 money.

The public API surface (built across Waves 0-4) is re-exported from here so the future
Django service layer (Phase 2/3) imports a stable seam:

* DTO contract: ``ParticipationInput``, ``AlcoholMode``, ``AlcoholLineInput``,
  ``PaymentInput``, ``PersonalItemInput``, ``ExpenseInput``, ``PayerOverlay``, ``Edge``,
  ``ExpenseBreakdown``.
* Typed-error contract: ``DomainValidationError`` plus the stable guard codes.
* Money primitives: ``apply_rounding``, ``to_minor``, ``from_minor``.
* Engine: ``split_expense``, ``per_head_nominal``, ``roll_up_to_payers``,
  ``compute_expense_breakdown``,
  ``compute_balances``, ``net_balances`` (and the v2 ``simplify_debts`` stub).
* Booking arithmetic (Ф6): ``remaining_minor``, ``projected_per_head_minor``, ``nights_between``,
  ``per_night_minor``, ``days_left``, ``reminder_is_due`` — a prepaid booking's unpaid remainder,
  its projected per-head share, a stay's nights, and the two calendar readings the reminders use.

This module re-exports the COMPLETE Wave-0..4 surface (see ``__all__`` below).
"""

from domain.booking import (
    days_left,
    nights_between,
    per_night_minor,
    projected_per_head_minor,
    remaining_minor,
    reminder_is_due,
)
from domain.errors import (
    ALCOHOL_EXCEEDS_TOTAL,
    BOOKING_OVERPAID,
    ALCOHOL_LINE_INVALID,
    ALCOHOL_REQUIRES_DRINKER,
    AMBIGUOUS_MULTI_PAYER_NETTING,
    FOOD_REQUIRES_EATER,
    IDEAL_SHARES_MISMATCH,
    NEGATIVE_TOTAL,
    NO_PARTICIPANTS,
    OVERLAY_DUPLICATE_PERSON,
    PAYMENT_AMOUNT_NOT_POSITIVE,
    PAYMENTS_SUM_MISMATCH,
    PERSONAL_EXCEEDS_TOTAL,
    PERSONAL_ITEM_NOT_POSITIVE,
    PERSONAL_ITEM_UNKNOWN_PERSON,
    STAY_DATES_INVALID,
    DomainValidationError,
)
from domain.money import apply_rounding, from_minor, to_minor
from domain.netting import net_balances, simplify_debts
from domain.orchestrators import compute_balances, compute_expense_breakdown
from domain.rollup import roll_up_to_payers
from domain.split import per_head_nominal, split_expense
from domain.types import (
    AlcoholLineInput,
    AlcoholMode,
    Edge,
    ExpenseBreakdown,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
    PersonalItemInput,
)

__all__ = [
    # DTO contract (the seam to the future Django repo)
    "ParticipationInput",
    "AlcoholMode",
    "AlcoholLineInput",
    "PaymentInput",
    "PersonalItemInput",
    "ExpenseInput",
    "PayerOverlay",
    "Edge",
    "ExpenseBreakdown",
    # Typed error contract
    "DomainValidationError",
    "NEGATIVE_TOTAL",
    "ALCOHOL_REQUIRES_DRINKER",
    "ALCOHOL_EXCEEDS_TOTAL",
    "ALCOHOL_LINE_INVALID",
    "AMBIGUOUS_MULTI_PAYER_NETTING",
    "OVERLAY_DUPLICATE_PERSON",
    "PAYMENTS_SUM_MISMATCH",
    "PAYMENT_AMOUNT_NOT_POSITIVE",
    "NO_PARTICIPANTS",
    "FOOD_REQUIRES_EATER",
    "IDEAL_SHARES_MISMATCH",
    "PERSONAL_ITEM_NOT_POSITIVE",
    "PERSONAL_ITEM_UNKNOWN_PERSON",
    "PERSONAL_EXCEEDS_TOTAL",
    "STAY_DATES_INVALID",
    "BOOKING_OVERPAID",
    # Money primitives (Wave 1): the canonical allocator + scale-agnostic conversion
    "apply_rounding",
    "to_minor",
    "from_minor",
    # Split (Wave 2): the food / alcohol sub-split with independent component rounding,
    # plus the exact, never-allocated personal-item layer (Ф2)
    "split_expense",
    "per_head_nominal",
    # Roll-up (Wave 2): collapse already-rounded individual shares onto settled_by nodes
    "roll_up_to_payers",
    # Orchestrators (Wave 3): per-expense pipeline + whole-trip fold over the active ledger
    "compute_expense_breakdown",
    "compute_balances",
    # Netting (Wave 3): pairwise-from-ledger net balances + the v2 simplify_debts stub
    "net_balances",
    "simplify_debts",
    # Booking (Ф6): the prepaid-booking + stay readings the ledger itself never splits
    "remaining_minor",
    "projected_per_head_minor",
    "nights_between",
    "per_night_minor",
    "days_left",
    "reminder_is_due",
]
