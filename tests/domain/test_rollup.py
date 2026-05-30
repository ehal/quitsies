"""Roll-up fixtures for ``domain.rollup.roll_up_to_payers`` (CORNER-CASES §1.5).

``roll_up_to_payers`` sums each individual's ALREADY-ROUNDED share onto their ``settled_by``
payer node, reading ONLY the passed ``PayerOverlay`` snapshot. Exact node-value assertions
drawn from the verified contract (§3.3 payer-overlay cluster).

The two penny-stacking fixtures are the highest-leverage cases:

* **CC-24** — a couple's two individually-rounded shares (one carrying a cent) sum to 6667 on
  the payer node, NOT 6666/6668. The penny is assigned at the INDIVIDUAL level BEFORE roll-up.
* **CC-56** — TWO dependents of one payer each carry a remainder cent; BOTH cents stack on the
  single node (+2, not +1). Catches penny assignment mistakenly done on the merged NODE.

``CC-57`` pins that a ``settled_by`` target with no own share still materializes as a node the
moment a dependent's share rolls onto it; ``CC-23`` pins that the function reads only the passed
snapshot (no global state).
"""

from __future__ import annotations

from domain.rollup import roll_up_to_payers
from domain.types import PayerOverlay


def _overlay(*pairs: tuple[int, int]) -> PayerOverlay:
    """A payer overlay from ``(person_id, payer_person_id)`` pairs; no pairs => identity."""
    return PayerOverlay(settled_by=tuple(pairs))


# --------------------------------------------------------------------------- #
# Penny-before-rollup (the cent is on the INDIVIDUAL; the node is a pure SUM)
# --------------------------------------------------------------------------- #


def test_cc24_couple_double_weight_with_remainder_sums_to_6667() -> None:
    """CC-24: shares {1:3334,2:3333,3:3333} with 2->1 -> node {1:6667, 3:3333} (not 6666/6668)."""
    shares = {1: 3334, 2: 3333, 3: 3333}
    nodes = roll_up_to_payers(shares, _overlay((2, 1)))
    assert nodes == {1: 6667, 3: 3333}
    assert sum(nodes.values()) == sum(shares.values())  # money conserved


def test_cc56_two_dependents_both_cents_stack_on_one_node() -> None:
    """CC-56: shares with TWO dependents each carrying a cent -> BOTH stack on P (+2, not +1)."""
    # 10007/5 -> floors 2001, remainder 2 -> ids 1,2 get +1 (at the individual level).
    shares = {1: 2002, 2: 2002, 3: 2001, 4: 2001, 5: 2001}
    nodes = roll_up_to_payers(shares, _overlay((1, 9), (2, 9)))
    # P (id9) node = 2002 + 2002 = 4004 — BOTH cents stacked.
    assert nodes == {9: 4004, 3: 2001, 4: 2001, 5: 2001}
    assert nodes[9] == 4004  # not 4003 (that would be the penny-on-node bug)
    assert sum(nodes.values()) == sum(shares.values())


# --------------------------------------------------------------------------- #
# Absent settled_by target materializes as a node (CC-57 / CC-19)
# --------------------------------------------------------------------------- #


def test_cc57_absent_payer_materializes_from_dependent_share() -> None:
    """CC-57: dependent C(->P) rolls to P though P never participates/pays -> P is a node."""
    # Eaters C(id1,->P=9), Толя(id2,self), Вика(id3,self); 9000/3 = 3000 each.
    shares = {1: 3000, 2: 3000, 3: 3000}
    nodes = roll_up_to_payers(shares, _overlay((1, 9)))
    assert nodes == {9: 3000, 2: 3000, 3: 3000}
    assert 9 in nodes  # P materialized despite no own share / no payment


def test_cc19_dependent_participates_payer_does_not() -> None:
    """CC-19: Галя(id1,->Женя=9) eats, Женя absent; Толя(id2,self), Вика(id3,->Толя=2)."""
    # 6000/3 = 2000 each.
    shares = {1: 2000, 2: 2000, 3: 2000}
    nodes = roll_up_to_payers(shares, _overlay((1, 9), (3, 2)))
    # Женя node 2000 (absent but carries Галя's share); Толя node 2000+2000 = 4000.
    assert nodes == {9: 2000, 2: 4000}
    assert sum(nodes.values()) == 6000


# --------------------------------------------------------------------------- #
# Identity / family scaling (CC-21 / CC-22)
# --------------------------------------------------------------------------- #


def test_cc21_identity_overlay_is_identity_rollup() -> None:
    """CC-21: everyone-for-themselves (empty overlay) -> roll-up == the input shares."""
    shares = {1: 2500, 2: 2500, 3: 2500, 4: 2500}
    nodes = roll_up_to_payers(shares, _overlay())
    assert nodes == shares
    assert nodes is not shares  # a fresh dict, not the same object


def test_cc22_family_of_four_to_one_payer() -> None:
    """CC-22: P(id9) + C1,C2,C3 all settle under P -> P node = sum of all four dependents."""
    # Eaters P(id9),C1(id1),C2(id2),C3(id3),X(id4); 10000/5 = 2000 each.
    shares = {9: 2000, 1: 2000, 2: 2000, 3: 2000, 4: 2000}
    nodes = roll_up_to_payers(shares, _overlay((1, 9), (2, 9), (3, 9)))
    # P node = own 2000 + 3 dependents' 2000 = 8000; X 2000.
    assert nodes == {9: 8000, 4: 2000}
    assert sum(nodes.values()) == 10000


# --------------------------------------------------------------------------- #
# Mixed participation x settlement permutations (CC-58 / CC-59 / CC-60 / CC-20)
# --------------------------------------------------------------------------- #


def test_cc58_payer_participates_and_has_co_eating_dependent() -> None:
    """CC-58: Женя(id1,payer) + Галя(id2,->Женя) both eat; Толя(id3,self). Node 1 = 6000."""
    shares = {1: 3000, 2: 3000, 3: 3000}
    nodes = roll_up_to_payers(shares, _overlay((2, 1)))
    assert nodes == {1: 6000, 3: 3000}


def test_cc20_payer_participates_dependent_does_not() -> None:
    """CC-20: Женя(id1) eats, Галя(id2,->Женя) opted out (0 share); node = own 2500 only.

    Галя's 0 share resolves onto Женя's node (resolve(2)==1) and contributes 0 — it neither
    inflates the node nor creates a separate id2 node.
    """
    shares = {1: 2500, 2: 0, 3: 2500}
    nodes = roll_up_to_payers(shares, _overlay((2, 1)))
    assert nodes == {1: 2500, 3: 2500}
    assert nodes[1] == 2500  # Галя's 0 did not inflate Женя's node


def test_cc59_cross_couple_partial_participation() -> None:
    """CC-59: one spouse from each couple eats; each node carries only its eater's share."""
    # Женя(id1)+Галя(id2,->1); Толя(id3,self)+Вика(id4,->3). Only Женя and Вика eat (4000 each).
    shares = {1: 4000, 4: 4000}
    nodes = roll_up_to_payers(shares, _overlay((2, 1), (4, 3)))
    # Женя node 4000 (own share); Толя node 4000 (Вика's share, Толя abstained).
    assert nodes == {1: 4000, 3: 4000}
    assert sum(nodes.values()) == 8000


def test_cc60_alcohol_and_food_shares_from_different_members_one_node() -> None:
    """CC-60: payer's alcohol share + dependent's food share both roll onto the same node.

    Per-individual (already summed across components by split_expense): Женя(id1) 1000 (alcohol),
    Галя(id2,->1) 2000 (food), Толя(id3) 3000.
    """
    shares = {1: 1000, 2: 2000, 3: 3000}
    nodes = roll_up_to_payers(shares, _overlay((2, 1)))
    # Женя node = own 1000 + Галя 2000 = 3000; Толя 3000.
    assert nodes == {1: 3000, 3: 3000}
    assert sum(nodes.values()) == 6000


# --------------------------------------------------------------------------- #
# Overlay snapshot semantics (CC-23): reads only the PASSED overlay, no global state
# --------------------------------------------------------------------------- #


def test_cc23_rollup_reads_only_the_passed_snapshot() -> None:
    """CC-23: same shares + same snapshot -> same nodes regardless of any external config.

    Two different snapshots over the SAME shares must produce different nodes; the function
    consults only its overlay argument (no module/global state).
    """
    shares = {1: 2000, 2: 2000}
    # Snapshot A: Галя(id2) settles under Женя(id1).
    nodes_a = roll_up_to_payers(shares, _overlay((2, 1)))
    assert nodes_a == {1: 4000}
    # Snapshot B (a LATER config where id2 self-settles) over the SAME historical shares.
    nodes_b = roll_up_to_payers(shares, _overlay())
    assert nodes_b == {1: 2000, 2: 2000}
    # The two results differ purely because the passed snapshots differ — no hidden state.
    assert nodes_a != nodes_b


def test_rollup_is_deterministic_and_idempotent() -> None:
    """Re-running with the same inputs yields an identical dict (INV-6)."""
    shares = {7: 3334, 2: 3333, 5: 3333}
    overlay = _overlay((2, 7))
    first = roll_up_to_payers(shares, overlay)
    second = roll_up_to_payers(shares, overlay)
    assert first == second == {7: 6667, 5: 3333}


def test_rollup_empty_shares_returns_empty() -> None:
    """A zero-participant share map rolls up to an empty node map (no phantom node)."""
    assert roll_up_to_payers({}, _overlay()) == {}
