"""Shared cross-app constants.

Kept in ``apps.common`` so multiple apps import ONE source of truth instead of duplicating a
literal (which drifts). See TRIP-4.
"""

#: ISO-4217 currency codes the v1 money path supports.
#:
#: RESTRICTED to 2-minor-unit currencies on purpose: ``_exponent_for`` (apps/expenses/services.py)
#: is hardcoded to exponent 2 for v1 (EUR-only in practice). A 0- or 3-decimal code (e.g. JPY = 0
#: minor units, BHD = 3) would be converted to/from minor units on the WRONG scale — every split,
#: balance and report for that trip would be systematically wrong. So a defensive allowlist must
#: NOT whitelist codes the money path provably cannot handle yet (TRIP-4). JPY was dropped for
#: exactly this reason; re-add 0/3-decimal codes only once ``minor_units`` is stored per Trip and
#: ``_exponent_for`` reads it (the v2 multi-currency seam, IN-01).
#:
#: De-duplicated here so ``TripSerializer`` and ``TripSetupSerializer`` (and the frontend mirror)
#: cannot drift out of lockstep.
ALLOWED_CURRENCIES = frozenset(
    {"EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "CAD", "AUD"}
)
