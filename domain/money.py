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
from decimal import Decimal


def apply_rounding(ideal_shares: Mapping[int, Decimal], total_minor: int) -> dict[int, int]:
    """Distribute ``total_minor`` integer minor units across ``ideal_shares`` exactly.

    Largest-remainder (Hamilton) allocation:

    1. Floor every ideal share to an integer minor unit (``int()`` truncates a non-negative
       Decimal toward zero, i.e. the floor).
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

    Args:
        ideal_shares: Mapping of ``person_id`` -> exact ideal share (``Decimal`` minor units).
        total_minor: The integer minor-unit total to conserve.

    Returns:
        ``dict`` mapping each ``person_id`` to its integer minor-unit share.
    """
    if not ideal_shares:
        return {}  # CC-40: empty set -> {} (no divide-by-zero)

    # int() truncates a non-negative Decimal toward zero == floor for ideal shares >= 0.
    floors = {pid: int(share) for pid, share in ideal_shares.items()}
    remainder = total_minor - sum(floors.values())  # 0 <= remainder < n; 0 => no bump (CC-45)

    # PRIMARY key: fractional part DESC (via negation); SECONDARY tie-break: person_id ASC (CC-44).
    order = sorted(
        ideal_shares,
        key=lambda pid: (-(ideal_shares[pid] - floors[pid]), pid),
    )

    out = dict(floors)
    for pid in order[:remainder]:  # EXACTLY `remainder` bumps (CC-04 / CC-05 / CC-41)
        out[pid] += 1
    return out
