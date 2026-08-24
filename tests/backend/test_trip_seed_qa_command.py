"""The «Греция QA» fixture command must keep printing the numbers the QA documents trust.

``docs/QA-TESTPLAN.md`` and ``docs/QA-SMOKE.md`` do not derive their expected values — they quote
what ``seed_qa_trip`` printed, and a tester marks a case PASSED by comparing the screen against
those quotes. So a wrong number here does not fail loudly; it rewrites the definition of "correct"
for every manual case downstream.

That is not hypothetical. The command's first version printed the balances of ALL THREE expenses
under the heading «Эталон Б — балансы после одного ужина», because the report recomputed balances
after the transaction instead of using the snapshot taken between the writes. Both sets netted to
zero, both had the right shape, and only a human eye caught it. These tests pin the two anchors
SEPARATELY, out of one ``--full`` run — which is the only run in which the two can be confused.

Everything is pinned RELATIVE TO PARTICIPANT ORDER, never to absolute ``person_id``: the ids move
on every re-seed (autoincrement), and a test written against them would go red for the wrong
reason. The order is the fixture's actual contract — it is what fixes the payer overlays and, with
equal shares, what the largest-remainder tie-break degenerates to.
"""

import io
import re
from decimal import Decimal

import pytest
from apps.trips.models import Person, Trip
from apps.trips.services import create_trip
from django.core.management import call_command
from django.core.management.base import CommandError

from tests.backend.factories import UserFactory

pytestmark = pytest.mark.django_db

OWNER_EMAIL = "demo@tbp.local"

#: The cast, in the order the command creates them. Index is the only stable handle.
CAST = ["Женя", "Галя", "Толя", "Вика", "Тимофей", "Юля"]

#: «Эталон Б» — one €186.40 dinner, €54.00 of it alcohol on Женя and Толя, fronted by Женя.
#: Food 132.40 / 6 = 22.0666… -> floor 22.06 x6 = 132.36, and the four spare cents go to the four
#: lowest ids. Alcohol 54.00 / 2 = 27.00 each for the two drinkers.
ANCHOR_B_SHARES = ["49.07", "22.07", "49.07", "22.07", "22.06", "22.06"]
ANCHOR_B_WALLETS = {"Женя": "115.26", "Толя": "-71.14", "Тимофей": "-44.12"}
ANCHOR_B_EDGES = [("Толя", "Женя", "71.14"), ("Тимофей", "Женя", "44.12")]

#: «Эталон П» — plus the €64.00 store run PAID BY A DEPENDENT (Галя settles through Женя) and the
#: €120.00 excursion PAID BY SOMEONE WHO DID NOT GO (Тимофей). Both exist to make a wallet-vs-person
#: confusion visible in the numbers rather than only in the code.
ANCHOR_P_WALLETS = {"Женя": "97.92", "Толя": "-152.48", "Тимофей": "54.56"}
ANCHOR_P_EDGES = [
    ("Толя", "Женя", "92.48"),
    ("Толя", "Тимофей", "60.00"),
    ("Тимофей", "Женя", "5.44"),
]


# --------------------------------------------------------------------------- #
# Running the command + reading its report back
# --------------------------------------------------------------------------- #
def _seed(*args):
    """Run the command against a fresh owner and return its stdout.

    ``i_am_sure`` because the suite runs with ``DEBUG=False`` and the command refuses to write
    fixture data into an unknown database without it — see ``test_refuses_to_write_without_debug``.
    """
    UserFactory(email=OWNER_EMAIL)
    out = io.StringIO()
    call_command("seed_qa_trip", *args, i_am_sure=True, no_color=True, stdout=out)
    return out.getvalue()


def _section(out, heading, *, until):
    """The report text under ``heading``, stopping before ``until`` — the anchors read apart.

    Reading the whole report as one blob is exactly how the original defect hid: the П numbers were
    printed under the Б heading and every individual value was still a real, self-consistent
    balance. Only the pairing of heading to numbers was wrong.
    """
    start = out.index(heading)
    return out[start : out.index(until, start)]


def _wallets(section):
    """``{name: amount}`` from the ``кошелёк <name> <amount>`` lines of one balances block."""
    return dict(re.findall(r"кошелёк\s+(\S+)\s+(-?\d+\.\d\d)", section))


def _edges(section):
    """``[(debtor, creditor, amount)]`` in printed order — the order IS part of the anchor."""
    return re.findall(r"^\s+(\S+) -> (\S+) : (-?\d+\.\d\d)$", section, re.MULTILINE)


def _edge_count(section):
    return int(re.search(r"рёбер: (\d+)", section).group(1))


def _shares(section):
    """``[(name, amount)]`` from the per-individual breakdown of the dinner."""
    return re.findall(r"^\s+(\S+)\s+EUR (\d+\.\d\d)$", section, re.MULTILINE)


# --------------------------------------------------------------------------- #
# The cast — what SETUP-01 stops having to derive by hand
# --------------------------------------------------------------------------- #
def test_seeds_the_six_person_cast_with_three_duets():
    out = _seed()

    trip = Trip.objects.get(name="Греция QA")
    persons = list(Person.objects.filter(trip=trip).order_by("id"))
    assert [p.display_name for p in persons] == CAST
    # Three duets: each even-indexed person holds the wallet for the odd-indexed one after them.
    assert [p.settled_by_id for p in persons] == [
        None,
        persons[0].id,
        None,
        persons[2].id,
        None,
        persons[4].id,
    ]
    # Женя is claimed by the owner, so the «Отметьте, кто вы» banner is down.
    assert persons[0].user is not None and persons[0].user.email == OWNER_EMAIL
    # The tie-break order the plan quotes is person_id ASC, printed as names.
    assert " -> ".join(CAST) in out


def test_bare_run_records_no_expenses():
    """Most cases open on «Пока никто никому не должен», so the default ledger is empty."""
    out = _seed()
    trip = Trip.objects.get(name="Греция QA")

    assert trip.expenses.count() == 0
    assert "Эталон Б" not in out


# --------------------------------------------------------------------------- #
# «Эталон Б» — the dinner alone
# --------------------------------------------------------------------------- #
def test_dinner_shares_match_the_anchor_to_the_cent():
    out = _seed("--with-dinner")
    section = _section(out, "Расход «ужин»", until="Эталон Б")

    shares = _shares(section)
    assert [name for name, _ in shares] == CAST
    assert [amount for _, amount in shares] == ANCHOR_B_SHARES
    # The invariant under all of it: the shares are the bill, exactly.
    assert sum(Decimal(a) for _, a in shares) == Decimal("186.40")


def test_anchor_b_balances_and_edges():
    out = _seed("--with-dinner")
    section = _section(out, "Эталон Б", until="Готово.")

    assert _wallets(section) == ANCHOR_B_WALLETS
    assert _edge_count(section) == 2
    assert _edges(section) == ANCHOR_B_EDGES
    assert "сходится в ноль" in section


# --------------------------------------------------------------------------- #
# THE REGRESSION: --full prints two anchors, and they must not be the same one twice
# --------------------------------------------------------------------------- #
def test_full_run_prints_anchor_b_from_before_the_other_two_expenses():
    """«Эталон Б» under --full is a SNAPSHOT, not a recomputation after the commit.

    This is the defect the command already shipped once: with three expenses on disk, recomputing
    balances at report time printed +97.92/-152.48/+54.56 and three edges under the heading that
    promises the state after ONE dinner. The numbers were real — just not the ones the heading
    named, and «Эталон Б» is what the manual cases compare their screen against.
    """
    out = _seed("--full")
    section = _section(out, "Эталон Б", until="Эталон П")

    assert _wallets(section) == ANCHOR_B_WALLETS
    assert _edge_count(section) == 2
    assert _edges(section) == ANCHOR_B_EDGES


def test_full_run_anchor_p_balances_and_edges():
    """The netting anchor: a dependent paid one bill and a non-participant paid another."""
    out = _seed("--full")
    section = _section(out, "Эталон П", until="Отчёты")

    assert _wallets(section) == ANCHOR_P_WALLETS
    assert _edge_count(section) == 3
    assert _edges(section) == ANCHOR_P_EDGES
    assert "сходится в ноль" in section


def test_the_two_anchors_are_different_states():
    """A guard against both headings being fed the same balances, whichever way round.

    Pinning each anchor separately already catches today's defect, but a future refactor could make
    them agree by moving the WRONG one — so state the property itself: two headings, two states.
    """
    out = _seed("--full")

    b = _section(out, "Эталон Б", until="Эталон П")
    p = _section(out, "Эталон П", until="Отчёты")
    assert _wallets(b) != _wallets(p)
    assert _edge_count(b) == 2
    assert _edge_count(p) == 3


def test_full_run_reports_grand_total():
    """``grand_total`` is what the reports screen has to show for the same fixture."""
    out = _seed("--full")
    section = _section(out, "Отчёты", until="Готово.")

    assert "370.40" in section


# --------------------------------------------------------------------------- #
# Guards around the fixture itself
# --------------------------------------------------------------------------- #
def test_refuses_to_write_without_debug_unless_told():
    """The suite runs with DEBUG=False — the same state a production shell is in."""
    UserFactory(email=OWNER_EMAIL)
    with pytest.raises(CommandError, match="DEBUG is False"):
        call_command("seed_qa_trip", no_color=True, stdout=io.StringIO())


def test_refuses_a_second_live_trip_with_the_same_name():
    """Two trips called «Греция QA» make every case that names one ambiguous."""
    _seed()
    with pytest.raises(CommandError, match="already exists"):
        call_command("seed_qa_trip", i_am_sure=True, no_color=True, stdout=io.StringIO())


def test_reset_retires_the_previous_fixture_instead_of_stacking_one():
    _seed()
    first = Trip.objects.get(name="Греция QA")

    call_command("seed_qa_trip", "--reset", i_am_sure=True, no_color=True, stdout=io.StringIO())

    live = list(Trip.objects.filter(name="Греция QA"))
    assert len(live) == 1
    assert live[0].id != first.id
    # Soft-delete only — the old fixture is retired, never destroyed.
    assert Trip.all_objects.get(pk=first.id).status == "disabled"


def test_seeding_is_atomic_when_an_expense_cannot_be_written(monkeypatch):
    """A half-existing fixture is worse than none: the tester cannot tell it from a good one."""
    from apps.trips.management.commands import seed_qa_trip as cmd

    def boom(*args, **kwargs):
        raise RuntimeError("engine exploded")

    monkeypatch.setattr(cmd.expense_services, "create_expense", boom)
    UserFactory(email=OWNER_EMAIL)
    with pytest.raises(RuntimeError):
        call_command(
            "seed_qa_trip", "--with-dinner", i_am_sure=True, no_color=True, stdout=io.StringIO()
        )

    assert not Trip.all_objects.filter(name="Греция QA").exists()


# =========================================================================== #
# review-3 finding 20 — ``--reset`` retired a row THROUGH the audit, and only its own
#
# This command was the ONE place in the backend where a row reached ``status="disabled"`` without
# an AuditLogEntry: ``Trip.objects.filter(name=name).update(status="disabled")``. A queryset
# ``.update()`` writes SQL directly — no ``disable()``, no actor, no reason — so the fixture the
# whole correctness story is demonstrated on was produced by breaking the project's own
# accountability rule. And it matched on the NAME ALONE, so on any shared database it retired
# somebody else's trip of the same name too.
# =========================================================================== #
def test_reset_retires_the_previous_fixture_through_the_audited_soft_delete():
    """The retirement is an ordinary audited ``disable``: actor + reason on an append-only row."""
    from apps.audit.models import AuditLogEntry
    from apps.trips.management.commands.seed_qa_trip import RESET_REASON

    _seed()
    first = Trip.objects.get(name="Греция QA")
    owner = first.created_by

    call_command("seed_qa_trip", "--reset", i_am_sure=True, no_color=True, stdout=io.StringIO())

    assert Trip.all_objects.get(pk=first.id).status == "disabled"
    entry = AuditLogEntry.objects.get(
        target_type="trips.trip", target_id=first.id, action="disable"
    )
    assert entry.actor_id == owner.id
    assert entry.reason == RESET_REASON
    assert entry.before["status"] == "active"
    assert entry.after["status"] == "disabled"


def test_reset_does_not_touch_a_same_named_trip_belonging_to_someone_else():
    """A fixture command may retire ITS OWN fixtures. Somebody else's ledger is not its business.

    Reachable on any database two people share — the staging box, or the tunnelled dev box the
    team is pointed at. Before the owner scoping, this test's ``stranger`` lost their trip to a
    re-seed they never ran, and the duplicate guard then complained about a trip the caller could
    not even see.
    """
    stranger = UserFactory(email="stranger@example.com")
    theirs = create_trip(name="Греция QA", created_by=stranger)

    _seed()
    call_command("seed_qa_trip", "--reset", i_am_sure=True, no_color=True, stdout=io.StringIO())

    theirs.refresh_from_db()
    assert theirs.status == "active"
