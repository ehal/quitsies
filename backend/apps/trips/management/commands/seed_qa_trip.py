"""Seed the «Греция QA» fixture the manual test plan is written against.

`docs/QA-TESTPLAN.md` SETUP-01 asks a tester to build this by hand — create a trip, add six
participants in a specific order, wire three payer overlays, claim one of them, then derive the
`person_id -> duet-N` map and the largest-remainder tie-break order from source. That is twenty
minutes of clicking before a single case can run, and every number in the plan depends on getting
it exactly right. This command does the same thing through the same service layer the UI calls
(`setup_trip`), and then PRINTS the derived map instead of asking anyone to compute it.

Two things it deliberately does not do:

* It does not create expenses unless asked (`--with-dinner`). Many cases open on an empty ledger
  («Пока никто никому не должен»), so a clean trip is the more useful default.
* It does not invent the money. With `--with-dinner` it prints the breakdown the ENGINE returned,
  not arithmetic done here — so the expected values in the plan can be checked against the server
  rather than against a second hand-rolled implementation of the same split.
"""

from __future__ import annotations

from decimal import Decimal

from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction
from django.utils import timezone

from apps.audit.services import disable
from apps.expenses import services as expense_services
from apps.trips import services as trip_services
from apps.trips.models import Membership, Person, Trip

#: The audit reason a ``--reset`` records on the fixture it retires. The command is not a user, so
#: it cannot be prompted for one — but «зачем эта поездка в disabled» must still have an answer in
#: the log, and «a QA re-seed did it» is the true and useful one.
RESET_REASON = "retired by seed_qa_trip --reset"

# FNV-1a/32 — the frozen hash behind `frontend/src/lib/avatarDuet.ts`. Duplicated here on purpose:
# the point of this command is to tell a tester what the BROWSER will render, so it has to be the
# same arithmetic, and a wrong answer here is louder than a missing one.
_FNV_OFFSET = 0x811C9DC5
_FNV_PRIME = 0x01000193
_MASK32 = 0xFFFFFFFF
_DUET_COUNT = 8

#: The cast from the design handoff, in the order that fixes their `person.id`.
PARTICIPANTS = [
    {"display_name": "Женя"},
    {"display_name": "Галя", "settled_by_index": 0},
    {"display_name": "Толя"},
    {"display_name": "Вика", "settled_by_index": 2},
    {"display_name": "Тимофей"},
    {"display_name": "Юля", "settled_by_index": 4},
]

#: The canonical dinner from the Ф2 brief: €186.40 with €54.00 of it alcohol on two drinkers.
DINNER_TOTAL = Decimal("186.40")
DINNER_ALCOHOL = Decimal("54.00")

#: Two more expenses that turn the fixture into the netting anchor the smoke suite calls «Эталон П».
#: Each exists to make one thing observable that the dinner alone cannot:
#:   * the store run is PAID BY A DEPENDENT (Галя settles through Женя), so the payment has to roll
#:     up to a wallet that is not the payer's own — the exact place where "keyed by person" and
#:     "keyed by payer node" get confused;
#:   * the excursion is PAID BY SOMEONE WHO DID NOT GO (Тимофей), so his wallet must show a credit
#:     with no share at all — not a share of 0.00.
STORE_TOTAL = Decimal("64.00")
EXCURSION_TOTAL = Decimal("120.00")


def duet_class(person_id) -> str:
    """`duet-N` (1-based) for a person id — the class `avatarDuet.duetClass` puts in the DOM."""
    h = _FNV_OFFSET
    for ch in str(person_id):
        h ^= ord(ch)
        h = (h * _FNV_PRIME) & _MASK32
    return "duet-{}".format(h % _DUET_COUNT + 1)


class Command(BaseCommand):
    help = "Create the «Греция QA» six-person fixture and print its person_id/duet map."

    def add_arguments(self, parser):
        parser.add_argument(
            "--name", default="Греция QA", help="trip name (default: «Греция QA»)"
        )
        parser.add_argument(
            "--owner-email",
            default="demo@tbp.local",
            help="existing user who owns the trip and claims Женя (default: demo@tbp.local)",
        )
        parser.add_argument(
            "--with-dinner",
            action="store_true",
            help="also record the canonical €186.40 dinner (€54.00 alcohol on Женя and Толя)",
        )
        parser.add_argument(
            "--full",
            action="store_true",
            help=(
                "the dinner plus the store run paid by a dependent and the excursion paid by a "
                "non-participant — the netting anchor the smoke suite calls «Эталон П». Implies "
                "--with-dinner."
            ),
        )
        parser.add_argument(
            "--no-claim",
            action="store_true",
            help="skip claiming Женя for the owner (leaves the «Отметьте, кто вы» banner up)",
        )
        parser.add_argument(
            "--allow-duplicate",
            action="store_true",
            help="seed even if a live trip with this name already exists",
        )
        parser.add_argument(
            "--reset",
            action="store_true",
            help=(
                "soft-delete any live trip with this name first, then seed a fresh one. Re-seeding "
                "by hand is how you end up with a pile of dead fixtures and a tester who cannot "
                "tell which trip the anchors belong to."
            ),
        )
        parser.add_argument(
            "--i-am-sure",
            action="store_true",
            help="required to run with DEBUG=False — this writes fixture data",
        )

    def handle(self, *args, **opts):
        if not settings.DEBUG and not opts["i_am_sure"]:
            raise CommandError(
                "DEBUG is False. This command writes fixture data into whatever database it is "
                "pointed at. Re-run with --i-am-sure if that is really what you want."
            )

        User = get_user_model()
        try:
            owner = User.objects.get(email=opts["owner_email"])
        except User.DoesNotExist:
            raise CommandError(
                "no user with email {!r}. Register it in the UI first, or pass "
                "--owner-email.".format(opts["owner_email"])
            )

        name = opts["name"]
        existing = self._owned_fixtures(owner, name)
        if existing and opts["reset"]:
            # ONE ``disable()`` PER ROW, NOT A QUERYSET ``.update()``. The old line flipped
            # ``status`` straight in SQL, which made this the single place in the whole backend
            # where a row went to disabled with no audit entry, no actor and no reason — the exact
            # thing CLAUDE.md's «every create/edit/disable writes an append-only AuditLogEntry»
            # rule forbids, in a command whose job is to produce the fixture the correctness story
            # is demonstrated on. ``disable`` is the same primitive the API's DELETE uses.
            for trip in existing:
                disable(trip, actor=owner, reason=RESET_REASON)
            self.stdout.write(
                self.style.WARNING(
                    "--reset: отправлено в disabled прежних поездок с этим именем: {} (id {})".format(
                        len(existing), ", ".join(str(t.id) for t in existing)
                    )
                )
            )
            existing = []
        if existing and not opts["allow_duplicate"]:
            ids = ", ".join(str(t.id) for t in existing)
            raise CommandError(
                "a live trip named {!r} already exists (id {}). Two trips with the same name make "
                "every case ambiguous — delete it in the UI, or pass --allow-duplicate if you "
                "really want a second one.".format(name, ids)
            )

        # ONE transaction for the whole fixture. The first version committed the trip and then
        # recorded the dinner outside the block; an unmigrated database failed on the dinner and
        # left a six-person trip behind that the duplicate guard then refused to re-seed over.
        # A fixture that half-exists is worse than none — the tester cannot tell it apart from a
        # good one.
        with transaction.atomic():
            result = expense_services.setup_trip(
                actor=owner,
                name=name,
                currency="EUR",
                participants=PARTICIPANTS,
            )
            trip = Trip.objects.get(pk=result["trip"]["id"])
            persons = list(Person.objects.filter(trip=trip).order_by("id"))
            if not opts["no_claim"]:
                trip_services.claim_person(person=persons[0], user=owner)
            want_dinner = opts["with_dinner"] or opts["full"]
            dinner = self._record_dinner(trip, owner, persons) if want_dinner else None
            if opts["full"]:
                # Snapshot the balances the dinner ALONE produces before adding anything else —
                # «Эталон Б» and «Эталон П» are two states of one trip, and reading Б back out of a
                # trip that already has three expenses is not possible.
                anchor_b = expense_services.compute_trip_balances(trip)
                self._record_store_run(trip, owner, persons)
                self._record_excursion(trip, owner, persons)
            else:
                anchor_b = None

        self._report_cast(trip, persons)
        if dinner is not None:
            # In --full mode the balances on disk are already the three-expense state, so «Эталон Б»
            # MUST come from the snapshot taken before the other two were written. Recomputing here
            # is what printed the П numbers under the Б heading the first time this ran.
            self._report_dinner(trip, persons, dinner, anchor_b)
        if opts["full"]:
            self._report_full(trip, persons)

        self.stdout.write("")
        self.stdout.write(
            self.style.SUCCESS(
                "Готово. Поездка {!r}, id={}. Открыть: "
                "http://localhost:5173/trips/{}/balances".format(trip.name, trip.id, trip.id)
            )
        )

    # ----------------------------------------------------------------- fixtures

    def _owned_fixtures(self, owner, name):
        """The LIVE trips named ``name`` THIS owner owns — the set ``--reset`` may retire.

        Scoped to ``owner``'s own ``owner`` Membership, and that scoping is the fix rather than a
        tidy-up. The previous version matched on the NAME ALONE, so on any shared database — the
        staging box, the tunnelled dev box two people are pointed at — ``--reset`` disabled every
        trip called «Греция QA» including one belonging to somebody else, and the duplicate guard
        refused to seed because of a trip the caller could not even see. A fixture command may
        retire its own fixtures; it may not touch another account's ledger.

        ``Trip.objects`` is the SoftDeleteManager — active rows only, so an already-retired trip
        with the same name is correctly not a collision.
        """
        return list(
            Trip.objects.filter(
                name=name,
                memberships__user=owner,
                memberships__role=Membership.ROLE_OWNER,
            )
            .distinct()
            .order_by("id")
        )

    # ----------------------------------------------------------------- reporting

    def _report_cast(self, trip, persons):
        self.stdout.write("")
        self.stdout.write(self.style.MIGRATE_HEADING("Поездка"))
        self.stdout.write("  {} (id={}, {})".format(trip.name, trip.id, trip.currency))

        self.stdout.write("")
        self.stdout.write(self.style.MIGRATE_HEADING("Карта участников — SETUP-01"))
        self.stdout.write(
            "  {:<5} {:<10} {:<16} {}".format("id", "имя", "платит через", "класс аватарки")
        )
        by_id = {p.id: p for p in persons}
        for p in persons:
            via = by_id[p.settled_by_id].display_name if p.settled_by_id else "— (плательщик)"
            self.stdout.write(
                "  {:<5} {:<10} {:<16} {}".format(
                    p.id, p.display_name, via, duet_class(p.id)
                )
            )

        collisions = {}
        for p in persons:
            collisions.setdefault(duet_class(p.id), []).append(p.display_name)
        clashing = {k: v for k, v in collisions.items() if len(v) > 1}
        if clashing:
            joined = "; ".join(
                "{} -> {}".format(k, ", ".join(v)) for k, v in sorted(clashing.items())
            )
            self.stdout.write("")
            self.stdout.write(
                self.style.WARNING(
                    "  Коллизия дуэтов (ожидаемое поведение hash % 8, НЕ дефект): " + joined
                )
            )
            self.stdout.write(
                "  Кейсы F1-26 / F1-28 в этом случае отмечаются «выполнено с оговоркой»."
            )

        self.stdout.write("")
        self.stdout.write(self.style.MIGRATE_HEADING("Куда уходят лишние центы"))
        self.stdout.write(
            "  При равном делении дроби одинаковы, поэтому tie-break вырождается в person_id ASC."
        )
        self.stdout.write(
            "  Порядок получения лишнего цента: "
            + " -> ".join(p.display_name for p in persons)
        )

    def _record_dinner(self, trip, owner, persons):
        """Write the canonical dinner and return the engine's result (no printing — still in the
        transaction, and nothing should be reported until it has committed)."""
        category = trip.categories.get(name="Еда")
        drinkers = {persons[0].id, persons[2].id}  # Женя и Толя
        result, _created = expense_services.create_expense(
            trip=trip,
            actor=owner,
            category=category,
            date=timezone.localdate().isoformat(),
            total=DINNER_TOTAL,
            title="",
            participations=[
                {"person": p.id, "ate": True, "drank": p.id in drinkers} for p in persons
            ],
            alcohol=[{"kind": "volume", "unit_price": DINNER_ALCOHOL, "qty": Decimal("1")}],
            payments=[{"payer": persons[0].id, "amount": DINNER_TOTAL}],
        )
        return result

    def _report_dinner(self, trip, persons, result, anchor_b=None):
        self.stdout.write("")
        self.stdout.write(
            self.style.MIGRATE_HEADING("Расход «ужин» — числа посчитал сервер, не этот скрипт")
        )
        self.stdout.write(
            "  Чек EUR {}, из них алкоголь EUR {} на двоих".format(DINNER_TOTAL, DINNER_ALCOHOL)
        )
        by_id = {p.id: p.display_name for p in persons}
        for row in result["breakdown"]["per_individual"]:
            pid = row.get("person", row.get("person_id"))
            self.stdout.write(
                "  {:<10} EUR {}".format(by_id.get(pid, pid), row["amount"])
            )

        balances = (
            anchor_b if anchor_b is not None else expense_services.compute_trip_balances(trip)
        )
        self.stdout.write("")
        self.stdout.write(self.style.MIGRATE_HEADING("Эталон Б — балансы после одного ужина"))
        self._write_balances(balances, persons)

    # ------------------------------------------------- «Эталон П»: two more expenses

    def _record_store_run(self, trip, owner, persons):
        """€64.00 at the shop, everyone takes part, PAID BY ГАЛЯ — who settles through Женя."""
        return expense_services.create_expense(
            trip=trip,
            actor=owner,
            category=trip.categories.get(name="Магазин"),
            date=timezone.localdate().isoformat(),
            total=STORE_TOTAL,
            title="",
            participations=[{"person": p.id, "ate": True, "drank": False} for p in persons],
            alcohol=[],
            payments=[{"payer": persons[1].id, "amount": STORE_TOTAL}],
        )[0]

    def _record_excursion(self, trip, owner, persons):
        """€120.00, only the two duets go, PAID BY ТИМОФЕЙ — who does not."""
        going = [persons[0], persons[1], persons[2], persons[3]]
        return expense_services.create_expense(
            trip=trip,
            actor=owner,
            category=trip.categories.get(name="Экскурсия"),
            date=timezone.localdate().isoformat(),
            total=EXCURSION_TOTAL,
            title="",
            participations=[{"person": p.id, "ate": True, "drank": False} for p in going],
            alcohol=[],
            payments=[{"payer": persons[4].id, "amount": EXCURSION_TOTAL}],
        )[0]

    def _report_full(self, trip, persons):
        self.stdout.write("")
        self.stdout.write(
            self.style.MIGRATE_HEADING("Эталон П — после трёх расходов (все числа с сервера)")
        )
        self.stdout.write(
            "  Р1 ужин EUR {} (алкоголь EUR {} на Женю и Толю, платил Женя)".format(
                DINNER_TOTAL, DINNER_ALCOHOL
            )
        )
        self.stdout.write(
            "  Р2 магазин EUR {} (участвуют все шестеро, платила ГАЛЯ — зависимая)".format(
                STORE_TOTAL
            )
        )
        self.stdout.write(
            "  Р3 экскурсия EUR {} (идут Женя/Галя/Толя/Вика, платил ТИМОФЕЙ — не идёт)".format(
                EXCURSION_TOTAL
            )
        )

        balances = expense_services.compute_trip_balances(trip)
        self.stdout.write("")
        self._write_balances(balances, persons)

        reports = expense_services.compute_trip_reports(trip)
        self.stdout.write("")
        self.stdout.write(self.style.MIGRATE_HEADING("Отчёты"))
        self.stdout.write("  " + repr(reports)[:2500])

    # ------------------------------------------------------------------ helpers

    def _write_balances(self, balances, persons):
        """Print balances as the smoke suite wants to read them, and check they net to zero."""
        by_id = {p.id: p.display_name for p in persons}
        total = Decimal("0")
        for row in balances.get("per_payer", []):
            amount = Decimal(row["balance"])
            total += amount
            self.stdout.write(
                "  кошелёк {:<10} {:>10}".format(by_id.get(row["payer"], row["payer"]), row["balance"])
            )
        note = "сходится в ноль" if total == 0 else "НЕ СХОДИТСЯ: {}".format(total)
        self.stdout.write("  сумма позиций: {}".format(note))

        edges = balances.get("edges", [])
        self.stdout.write("  рёбер: {}".format(len(edges)))
        for e in edges:
            self.stdout.write(
                "    {} -> {} : {}".format(
                    by_id.get(e["debtor"], e["debtor"]),
                    by_id.get(e["creditor"], e["creditor"]),
                    e["amount"],
                )
            )
