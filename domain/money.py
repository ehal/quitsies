"""Money primitives: the single canonical largest-remainder (Hamilton) allocator plus
scale-agnostic minor-unit helpers.

Everything here works in integer **minor units** of opaque scale. The IEEE-754 binary
type is banned (CC-47b — enforced by ``tests/domain/test_purity.py``); ratios use
``decimal.Decimal`` and allocation uses pure integer arithmetic, so no rounding mode is
needed inside the allocator at all (the integer-floor variant — RESEARCH Pattern 1 / A4).
There is NO hardcoded divide-by-hundred or "2 decimal places" anywhere in the allocation
math; per-currency scale enters only through the explicit ``exponent`` argument of the
minor-unit helpers (CC-29 / CC-54).

``apply_rounding`` is THE canonical division primitive — every consumer (food split,
alcohol sub-split, roll-up-internal) divides money through it, never a second hand-rolled
path. Its tie-break is ``(fractional remainder DESC, person_id ASC)``: the fractional
remainder is the PRIMARY key and ``person_id`` is ONLY the secondary tie-break (CC-44).
"""

from __future__ import annotations

from collections.abc import Mapping
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal

from domain.errors import (
    ALCOHOL_LINE_INVALID,
    IDEAL_SHARES_MISMATCH,
    NEGATIVE_TOTAL,
    DomainValidationError,
)


def apply_rounding(ideal_shares: Mapping[int, Decimal], total_minor: int) -> dict[int, int]:
    """Distribute ``total_minor`` integer minor units across ``ideal_shares`` exactly.

    Largest-remainder (Hamilton) allocation:

    1. Floor every ideal share to an integer minor unit via ``ROUND_FLOOR`` (the true
       mathematical floor — NOT ``int()`` truncation, which rounds toward zero and would
       lose a unit on a negative share; CR-02).
    2. ``remainder = total_minor - sum(floors)`` — the count of minor units still
       unallocated (``0 <= remainder < n`` for an equal split).
    3. Distribute exactly ``remainder`` units, one each, to the shares with the largest
       fractional parts, tie-broken by ``person_id`` ASC.

    The sort key ``(-(fraction), person_id)`` makes the fractional remainder the PRIMARY
    (DESC via negation) key and ``person_id`` the secondary ASC tie-break (CC-44). Exactly
    ``remainder`` ids are bumped — never one-each, never modulo-n wrap (CC-41).

    Guarantees ``sum(result.values()) == total_minor`` exactly (INV-1) and identical output
    regardless of key insertion order or iterable type (INV-6, CC-27 / CC-47). No hardcoded
    scale (CC-29 / CC-54); no binary IEEE-754 in the money path (CC-47b); ``{}`` for empty
    input (no div-by-zero, CC-40); all-zero for a zero total (no phantom cent, CC-45).

    The primitive defends its own contract: a negative ``total_minor`` is rejected with
    ``DomainValidationError(NEGATIVE_TOTAL)`` rather than silently mis-allocating (CR-02).
    Floor-then-distribute is only well-defined for ``total_minor >= 0``; negative totals
    (refunds) are a v2 concern (CC-46) and must never reach the allocator.

    Args:
        ideal_shares: Mapping of ``person_id`` -> exact ideal share (``Decimal`` minor units).
        total_minor: The integer minor-unit total to conserve (must be ``>= 0``).

    Returns:
        ``dict`` mapping each ``person_id`` to its integer minor-unit share.

    Raises:
        DomainValidationError: ``NEGATIVE_TOTAL`` when ``total_minor < 0`` (CR-02 / CC-46).
    """
    # The allocator defends its own precondition: floor-then-distribute is undefined for a
    # negative total. Rejecting (rather than truncating) keeps INV-1 unbreakable on the
    # supported domain and is consistent with split_expense's NEGATIVE_TOTAL guard (CR-02).
    if total_minor < 0:
        raise DomainValidationError(
            NEGATIVE_TOTAL,
            f"apply_rounding requires total_minor >= 0 "
            f"(floor-then-distribute is undefined for negatives; got {total_minor})",
        )

    if not ideal_shares:
        return {}  # CC-40: empty set -> {} (no divide-by-zero)

    # ROUND_FLOOR is the true floor for both signs (CR-02): int() truncates toward zero and
    # would short a negative share by a unit, breaking INV-1. On the supported (non-negative)
    # domain this equals the previous int() behavior, so every catalog value is unchanged.
    floors = {
        pid: int(share.to_integral_value(rounding=ROUND_FLOOR))
        for pid, share in ideal_shares.items()
    }
    remainder = total_minor - sum(floors.values())  # 0 <= remainder <= n on the valid domain

    # Defend the conservation precondition explicitly (MON-2). Largest-remainder distributes at
    # most ONE unit per id, so the loop can only place `remainder` units when 0 <= remainder <= n.
    # That holds iff the ideal shares sum into [total_minor - n, total_minor] (true for every
    # equal-split caller, where Σideal == the component). A caller that violates it (e.g. a future
    # weighted/multi-currency split whose ideal shares do not sum to the total) would otherwise get
    # a SILENT under/over-distribution: sum(result) != total_minor, breaking INV-1 with 100% test
    # coverage giving false confidence. Reject loudly instead — the canonical division primitive
    # must never quietly fail to conserve money.
    n = len(floors)
    if remainder < 0 or remainder > n:
        raise DomainValidationError(
            IDEAL_SHARES_MISMATCH,
            f"apply_rounding ideal shares must sum into [total-n, total]: "
            f"total_minor={total_minor}, sum(floors)={sum(floors.values())}, "
            f"remainder={remainder}, n={n} (cannot conserve via largest-remainder)",
        )

    # PRIMARY key: fractional part DESC (via negation); SECONDARY tie-break: person_id ASC (CC-44).
    order = sorted(
        ideal_shares,
        key=lambda pid: (-(ideal_shares[pid] - floors[pid]), pid),
    )

    out = dict(floors)
    for pid in order[:remainder]:  # EXACTLY `remainder` bumps (CC-04 / CC-05 / CC-41)
        out[pid] += 1
    return out


def resolve_volume_line_minor(unit_price_minor: int, qty: Decimal) -> int:
    """Resolve one by-volume alcohol line (``unit_price_minor * qty``) to integer minor units.

    The product ``price x qty`` is computed in exact ``Decimal`` arithmetic (the unit price
    is integer minor units; ``qty`` is a ``Decimal`` of litres) and quantized to an integer
    minor unit with ``ROUND_HALF_UP``, applied exactly ONCE on the per-line product.

    The rounding mode is pinned to ``ROUND_HALF_UP`` (CC-45b): Decimal's default is
    ``ROUND_HALF_EVEN`` (banker's rounding), which is non-reproducible for this domain
    (PITFALLS Pitfall 4). The IEEE-754 binary type is never used (CC-47b — a binary product
    such as ``0.29 * 7`` would yield ``2.0299999999999998`` and truncate to 202 instead of
    203).

    The primitive defends its own domain (WR-05): a negative ``unit_price_minor`` or ``qty``
    would resolve to a negative line that bypasses every downstream guard (CR-03), so both are
    rejected with ``DomainValidationError(ALCOHOL_LINE_INVALID)``. The sole caller
    (``_resolve_alcohol_component``) validates first, so this is defense-in-depth at the seam.

    Args:
        unit_price_minor: Integer price per unit volume, in minor units (must be ``>= 0``).
        qty: Quantity in litres (or 0.5L units), as an exact ``Decimal`` (must be ``>= 0``).

    Returns:
        The line amount in integer minor units (e.g. ``1333 * Decimal('1.5')`` -> ``2000``).

    Raises:
        DomainValidationError: ``ALCOHOL_LINE_INVALID`` when ``unit_price_minor < 0`` or
            ``qty < 0`` (WR-05 / CR-03).
    """
    if unit_price_minor < 0 or qty < 0:
        raise DomainValidationError(
            ALCOHOL_LINE_INVALID,
            f"by-volume alcohol line must be non-negative "
            f"(got price={unit_price_minor}, qty={qty})",
        )
    raw = Decimal(unit_price_minor) * qty
    return int(raw.quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def to_minor(amount: Decimal, exponent: int) -> int:
    """Convert a ``Decimal`` major-unit amount to integer minor units for the given scale.

    ``exponent`` is the number of minor-unit decimal places for the currency (2 for EUR,
    0 for JPY, 3 for a 3-decimal currency) — passed explicitly so the engine stays
    scale-agnostic; there is NO hardcoded 2 / divide-by-100 (CC-29 / CC-54). The shift is
    exact ``Decimal`` arithmetic with ``ROUND_HALF_UP`` on any residual fraction; the binary
    IEEE-754 type is never used.

    Args:
        amount: The major-unit amount as an exact ``Decimal`` (e.g. ``Decimal('12.34')``).
        exponent: Minor-unit decimal places for the currency (>= 0).

    Returns:
        The amount in integer minor units (e.g. ``to_minor(Decimal('12.34'), 2)`` -> ``1234``).
    """
    scale = Decimal(10) ** exponent
    return int((amount * scale).to_integral_value(rounding=ROUND_HALF_UP))


def from_minor(minor: int, exponent: int) -> Decimal:
    """Convert integer minor units back to a ``Decimal`` major-unit amount at the given scale.

    Inverse of :func:`to_minor` for representable amounts:
    ``from_minor(to_minor(d, e), e) == d``. The result is quantized to exactly ``exponent``
    decimal places so it serializes as an exact decimal string (CC-38 — money crosses the
    API as strings, never JSON numbers). Scale-agnostic via the explicit ``exponent`` arg
    (no hardcoded divide-by-100; CC-29 / CC-54). The binary IEEE-754 type is never used.

    Args:
        minor: The amount in integer minor units.
        exponent: Minor-unit decimal places for the currency (>= 0).

    Returns:
        The major-unit amount as a ``Decimal`` with ``exponent`` decimal places
        (e.g. ``from_minor(5250, 2)`` -> ``Decimal('52.50')``).
    """
    scale = Decimal(10) ** exponent
    quantum = Decimal(1).scaleb(-exponent)  # 10**-exponent, e.g. Decimal('0.01') for 2
    return (Decimal(minor) / scale).quantize(quantum, rounding=ROUND_HALF_UP)
