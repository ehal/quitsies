"""Participant -> payer roll-up (CORNER-CASES §1.5): collapse already-rounded individual
shares onto their ``settled_by`` payer nodes.

``roll_up_to_payers`` consumes the output of :func:`domain.split.split_expense` — per-individual
shares with the penny ALREADY assigned at the individual level (Hamilton ran over individuals in
Wave-2) — and accumulates each share onto ``overlay.resolve(person_id)``. The node is purely a
SUM: this function NEVER re-rounds the merged node (PITFALLS Pitfall 2 — rounding on the node
would steal a cent; CC-56 would give the node +1 of 2 instead of +2). The only money primitive
the roll-up needs is integer addition; it deliberately does NOT route through the allocator.

Two contract points the fixtures pin:

* A ``settled_by`` target with no own share still MATERIALIZES as a node the moment a dependent's
  share rolls onto it (CC-57); a 0-share dependent contributes 0 and does not inflate the node
  (CC-20).
* The function reads ONLY the passed ``PayerOverlay`` snapshot — never module/global state — so a
  later trip-config change cannot rewrite historical balances (CC-23). The overlay is the
  per-expense snapshot taken at creation.
"""

from __future__ import annotations

from collections.abc import Mapping

from domain.types import PayerOverlay


def roll_up_to_payers(
    person_shares: Mapping[int, int], overlay: PayerOverlay
) -> dict[int, int]:
    """Sum each individual's already-rounded share onto its ``settled_by`` payer node.

    The penny is already on the individual (``person_shares`` is the output of
    ``split_expense``); the node is a plain integer SUM, never re-rounded. Multiple dependents'
    cents therefore stack on a single node (CC-24 / CC-56). A ``settled_by`` target with no own
    share appears as a node as soon as a dependent rolls onto it (CC-57); a 0-share dependent
    adds 0 (CC-20). An identity overlay yields an identity roll-up (CC-21).

    Reads ONLY ``overlay`` (the per-expense snapshot) — never global state — so historical
    balances are frozen against later trip-config changes (CC-23).

    Args:
        person_shares: Mapping of ``person_id`` -> already-rounded integer minor-unit share.
        overlay: The per-expense payer overlay snapshot resolving each person to a payer node.

    Returns:
        ``dict`` mapping each distinct payer node ``person_id`` to the sum of the shares that
        rolled onto it. Money is conserved: ``sum(out) == sum(person_shares)``.
    """
    nodes: dict[int, int] = {}
    for person_id, share in person_shares.items():
        payer = overlay.resolve(person_id)
        nodes[payer] = nodes.get(payer, 0) + share
    return nodes
