"""``domain.split.per_head_nominal`` — the per-head DISPLAY nominal for one split component.

The expense card's «Общее €108.00 · на пятерых — по €21.60» needs a single per-head number, and
the ledger has none: an uneven component is distributed into shares that differ by one minor unit.
The nominal is defined as the LARGEST share that distribution produces, so the card's sentence is
never an understatement. These tests pin that definition against the real allocator rather than
against a restatement of the ceiling formula — if ``apply_rounding`` ever changed its remainder
policy, the equivalence test below would fail rather than quietly drift.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from domain.errors import NEGATIVE_TOTAL, DomainValidationError
from domain.money import apply_rounding
from domain.split import per_head_nominal


def _largest_distributed_share(component_minor: int, members: int) -> int:
    """The biggest share ``apply_rounding`` hands out for an equal-weight split — the reference."""
    ids = set(range(1, members + 1))
    weights = {pid: Decimal(component_minor) / members for pid in ids}
    return max(apply_rounding(weights, component_minor).values())


def test_divides_evenly() -> None:
    """108.00 over five eaters is exactly 21.60 each — the prompt's own example."""
    assert per_head_nominal(10800, 5) == 2160
    assert per_head_nominal(5400, 2) == 2700


def test_uneven_component_rounds_up_to_the_largest_share() -> None:
    """132.40 over six is 22.07 ×4 + 22.06 ×2 (CC-43); the nominal is the 22.07 nobody exceeds."""
    assert per_head_nominal(13240, 6) == 2207
    assert _largest_distributed_share(13240, 6) == 2207


@pytest.mark.parametrize("component", [0, 1, 7, 99, 100, 13240, 999_983])
@pytest.mark.parametrize("members", [1, 2, 3, 5, 6, 7, 11])
def test_equals_the_largest_share_the_allocator_produces(component: int, members: int) -> None:
    """The definition, checked against the allocator itself over a grid of shapes."""
    assert per_head_nominal(component, members) == _largest_distributed_share(component, members)


def test_single_member_takes_the_whole_component() -> None:
    assert per_head_nominal(13240, 1) == 13240


def test_zero_component_is_zero_per_head() -> None:
    """An alcohol-free bill has a 0 alcohol component; its per-head reading is 0, not an error."""
    assert per_head_nominal(0, 4) == 0


@pytest.mark.parametrize("members", [0, -1])
def test_no_members_is_zero_never_a_division_by_zero(members: int) -> None:
    """An empty layer has no per-head reading. The caller omits the line; the engine never divides."""
    assert per_head_nominal(1000, members) == 0
    assert per_head_nominal(0, members) == 0


def test_negative_component_is_rejected() -> None:
    """The same rejection ``split_expense`` makes: a negative layer is undefined, not a refund."""
    with pytest.raises(DomainValidationError) as excinfo:
        per_head_nominal(-1, 3)
    assert excinfo.value.code == NEGATIVE_TOTAL


def test_is_display_only_and_may_exceed_a_per_person_share() -> None:
    """The nominal is a ceiling: some members really pay one minor unit less. That is the point —
    it is never summed back into a total (6 × 22.07 = 132.42 != 132.40) and never nets a balance."""
    nominal = per_head_nominal(13240, 6)
    assert nominal * 6 != 13240
