"""Typed domain error contract.

Invalid arithmetic input raises ``DomainValidationError`` carrying a stable string
``code`` (the Phase-3 service layer maps each code to HTTP 400). The module-level
constants name every validation guard in CORNER-CASES.md §1.7. Auth/permission /
cross-cutting validation belongs to the service layer (Phase 3), NOT here.
"""


class DomainValidationError(Exception):
    """Raised when arithmetic input violates a domain invariant.

    Carries a stable ``code`` (one of the constants below) so the service layer can
    map it deterministically to an HTTP response without string-matching the message.
    """

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


# --- Validation guard codes (CORNER-CASES.md §1.7) ---

#: total < 0 (negative / refund total rejected in v1; signed refunds are v2). CC-46.
NEGATIVE_TOTAL = "NEGATIVE_TOTAL"

#: resolved alcohol component > 0 but no drinker selected. CC-09.
ALCOHOL_REQUIRES_DRINKER = "ALCOHOL_REQUIRES_DRINKER"

#: resolved alcohol component > bill total (would make food negative). CC-11.
ALCOHOL_EXCEEDS_TOTAL = "ALCOHOL_EXCEEDS_TOTAL"

#: sum(payments) != total (under- or over-payment). CC-17 / CC-51 / CC-52.
PAYMENTS_SUM_MISMATCH = "PAYMENTS_SUM_MISMATCH"

#: a payment amount is not strictly positive. CC-53.
PAYMENT_AMOUNT_NOT_POSITIVE = "PAYMENT_AMOUNT_NOT_POSITIVE"

#: positive total with no participants at all. CC-34.
NO_PARTICIPANTS = "NO_PARTICIPANTS"

#: positive food component but no eater selected. CC-72.
FOOD_REQUIRES_EATER = "FOOD_REQUIRES_EATER"

#: an alcohol line has a negative unit price or quantity, or a by-item count that is not a
#: non-negative whole number. A negative line resolves to a negative component that bypasses
#: every downstream guard (food would exceed total; negative shares arise). CR-03 / WR-02.
ALCOHOL_LINE_INVALID = "ALCOHOL_LINE_INVALID"

#: a single expense's per-payer balance has >=2 creditors AND >=2 debtors. The debtor->creditor
#: decomposition is then NOT uniquely determined by the facts — any allocation invents an edge
#: between parties who did not directly transact (the exact CC-50 anti-feature, applied inside one
#: expense). v1 rejects this as ambiguous; true multi-payer-multi-debtor netting is deferred to v2
#: alongside simplify_debts. Single-payer (any number of debtors) and single-debtor (any number of
#: payers) decompositions remain valid and unique. CR-01.
AMBIGUOUS_MULTI_PAYER_NETTING = "AMBIGUOUS_MULTI_PAYER_NETTING"

#: a PayerOverlay's settled_by tuple lists the same person_id more than once. settled_by is a
#: FUNCTION (one payer per person); a duplicate key would silently use the first match (last-write
#: differs from a dict), a latent mis-settlement. Rejected at construction. WR-03.
OVERLAY_DUPLICATE_PERSON = "OVERLAY_DUPLICATE_PERSON"

#: apply_rounding was given ideal shares that do not sum to ~total_minor, so the largest-remainder
#: distribution cannot conserve the total (remainder < 0 or > n). The allocator only conserves when
#: the ideal shares sum into [total - n, total]; a caller that violates this would otherwise get a
#: SILENT under/over-distribution (sum(result) != total_minor), breaking INV-1. MON-2.
IDEAL_SHARES_MISMATCH = "IDEAL_SHARES_MISMATCH"

#: a personal line item's amount is not strictly positive. A dish is an EXACT charge that never
#: passes through the allocator, so a 0 amount is a meaningless row and a negative one is a hidden
#: credit that would inflate the shared-food component above the bill. CC-73 / Ф2.
PERSONAL_ITEM_NOT_POSITIVE = "PERSONAL_ITEM_NOT_POSITIVE"

#: a personal line item names a person with NO ParticipationInput row on the expense.
#: ``split_expense`` builds its output dict by iterating the participation rows ONLY, so an
#: orphan item's money would silently vanish from the result — INV-1 broken with no exception
#: raised and no cent visibly lost anywhere. This is the single most dangerous shape the
#: personal-item feature introduces, so it is rejected loudly. CC-73 / Ф2.
PERSONAL_ITEM_UNKNOWN_PERSON = "PERSONAL_ITEM_UNKNOWN_PERSON"

#: resolved alcohol + personal components together exceed the bill total (shared food would go
#: negative). Kept SEPARATE from ALCOHOL_EXCEEDS_TOTAL so a dish-driven overflow reports a
#: dish-accurate code instead of blaming the alcohol lines. Equality (food == 0) is allowed —
#: a bill that is nothing but dishes and drinks is legitimate. CC-76 / Ф2.
PERSONAL_EXCEEDS_TOTAL = "PERSONAL_EXCEEDS_TOTAL"

#: a stay's check-out is not strictly after its check-in (zero or negative nights). A stay whose
#: dates do not bracket at least one night has no «N ночей · €X/ночь» reading at all, and the
#: per-night division would be by zero or by a negative. Ф6 (Ж1).
STAY_DATES_INVALID = "STAY_DATES_INVALID"

#: a booking's recorded payments exceed its full price. Shares are always taken from what was
#: ACTUALLY paid, so an over-payment would split more money than the booking is worth and leave a
#: negative remainder standing in for «остаток». Rejected rather than clamped: the client either
#: mistyped the amount or is settling a booking that is already paid. Ф6 (Э2).
BOOKING_OVERPAID = "BOOKING_OVERPAID"
