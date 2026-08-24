"""The ORM<->engine bridge — THE SOLE module that imports the pure ``domain/`` calc engine.

Thin DRF views -> fat service (here) -> pure engine. This module:

* maps ORM rows (:class:`Expense` + children) into the engine's frozen DTOs
  (``ExpenseInput`` / ``ParticipationInput`` / ``AlcoholLineInput`` / ``PaymentInput`` /
  ``PersonalItemInput`` / ``PayerOverlay``) at the integer-minor-unit boundary
  (``to_minor``/``from_minor`` — NEVER ``float``; CLAUDE.md THE CRITICAL SECTION);
* owns every atomic multi-row write (``create_expense`` / ``edit_expense`` /
  ``disable_expense`` / ``restore_expense``) wrapped in ``transaction.atomic()`` so the ledger
  is never half-written, calling the Phase-2 audit primitives (``write_audit`` / ``disable``)
  for the append-only history;
* recomputes "who owes whom" on read (``compute_trip_balances``) over the ACTIVE ledger,
  feeding each expense's FROZEN ``overlay_snapshot`` into the engine (CC-23), then folding
  ``Settlement`` rows in post-engine (the engine has no settlement input — 03-RESEARCH
  Pattern 5);
* dedupes composite POSTs via an optional ``Idempotency-Key`` (Task 3).

The engine raises ``DomainValidationError`` (stable ``code``) from here; the Plan-01 global
``custom_exception_handler`` surfaces it as HTTP 400 ``{code, detail}``.

Because this is the single engine importer, the ``.importlinter`` ``single-engine-importer``
contract carves THIS module out (``ignore_imports``) while still forbidding the engine modules
everywhere else under ``apps.expenses.*``.
"""

import hashlib
import io
import json
from datetime import timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.core.files.base import ContentFile
from django.db import IntegrityError, models, transaction
from django.utils import timezone
from PIL import Image, UnidentifiedImageError

from apps.audit.services import disable, serialize_snapshot, write_audit
from apps.trips.models import Category, Person
from apps.trips.services import create_trip, validate_overlay
from domain import (
    AlcoholLineInput,
    AlcoholMode,
    ExpenseInput,
    ParticipationInput,
    PayerOverlay,
    PaymentInput,
    PersonalItemInput,
    compute_expense_breakdown,
    days_left,
    from_minor,
    net_balances,
    nights_between,
    per_head_nominal,
    per_night_minor,
    projected_per_head_minor,
    reminder_is_due,
    remaining_minor,
    to_minor,
)
from domain.errors import DomainValidationError

from .models import (
    AlcoholLine,
    Booking,
    Expense,
    ExpenseMessage,
    IdempotencyKey,
    Participation,
    Payment,
    PersonalItem,
    ReceiptPhoto,
    Settlement,
)
from .serializers import BOOKING_UNSTATED, ReceiptReadSerializer

# ``ReceiptReadSerializer`` is the SINGLE source of the receipt wire-shape ({id, expense, url,
# status, uploaded_by, created_at}) — including the load-bearing ``url = reverse("receipt-detail")``
# (auth-gated, never a raw storage path). It is imported at MODULE scope (not function-local)
# because ``serializers.py`` provably does NOT import ``services.py`` (its imports are django/drf/
# apps.trips.models/domain.errors/.models only) — so no import cycle exists. ``serialize_expense_result``
# emits ``ReceiptReadSerializer(active_receipt).data`` for the ACTIVE receipt so the frontend
# ``ReceiptRead`` zod schema + ``ReceiptPanel`` consume it verbatim (zero adapter).

#: re-disable of an already-disabled expense (the view maps this to 409 — CC-71). ``disable()``
#: itself does NOT guard, so the service guards before calling it.
ALREADY_DISABLED = "ALREADY_DISABLED"

#: restore/enable of an expense that is not currently disabled (guarded no-op — CC-71).
NOT_DISABLED = "NOT_DISABLED"

#: How long after an expense was written its OWN AUTHOR may still un-do it INVISIBLY
#: (``hide_from_feed`` — decision D3). Deliberately generous compared to the 5-second toast that
#: is the only client of the flag: the tap has to survive a slow mobile network, a retried
#: request and a phone that woke up mid-animation. Deliberately far SHORT of "any time": past
#: this window the record is history the group has plausibly already seen, and making it vanish
#: for everyone is tampering, not undo. Outside the window the delete still happens — it is just
#: an ORDINARY visible soft-delete (struck-through, restorable), never a 400 (see
#: ``_may_hide_from_feed``).
UNDO_HIDE_WINDOW = timedelta(minutes=2)

#: an attempt to turn a category's ``supports_alcohol`` flag OFF while expenses are already filed
#: under it (UX-10). That flag becomes ``ExpenseInput.is_food``, which the engine re-reads on EVERY
#: balance recompute — it is not frozen into the expense the way the payer overlay is. Flipping it
#: off would therefore silently rewrite history: an existing bill's alcohol component collapses to
#: 0, its shares move from the drinkers to the eaters, and a bill whose participants were
#: drank-only (ate=False) makes the whole balances endpoint raise FOOD_REQUIRES_EATER — the trip's
#: "who owes whom" screen simply stops loading. Mapped to HTTP 400.
CATEGORY_ALCOHOL_LOCKED = "CATEGORY_ALCOHOL_LOCKED"

#: an attempt to remove a Person who still appears in the ACTIVE ledger (UX-05). The roster is
#: active-only, but the ledger is not: ``compute_trip_balances`` keeps emitting the removed
#: person's id, so the balances screen degrades "Тимофей должен Жене €31.07" to "#42 должен Жене
#: €31.07" — the core answer, rendered unreadable. Worse, the edit screen rebuilds participation
#: from the ACTIVE roster, so a later edit of an old bill silently drops the removed person's
#: share and re-splits it over whoever is left. Mapped to HTTP 400.
PERSON_IN_LEDGER = "PERSON_IN_LEDGER"


#: an ``Idempotency-Key`` was reused within a trip for a DIFFERENT logical payload (G1). The key
#: promised "this is the same request"; a different payload means the client reused the key by
#: mistake. The view maps this to HTTP 409 (a conflict — the same mechanism as the re-disable 409),
#: NEVER a silent replay of the wrong expense. Defined here (not in domain/errors.py) because
#: idempotency is a Phase-3 service concern, mirroring ALREADY_DISABLED/NOT_DISABLED above.
IDEMPOTENCY_KEY_PAYLOAD_MISMATCH = "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH"

#: an uploaded receipt exceeded the 10 MB size cap (checked BEFORE decoding — DoS guard, T-04-06).
#: Defined here (not in domain/errors.py): receipt I/O validation is a Phase-4 SERVICE concern,
#: same placement rationale as ALREADY_DISABLED. The view maps it to a clean 400 {code, detail}.
RECEIPT_TOO_LARGE = "RECEIPT_TOO_LARGE"

#: the uploaded bytes are not a decodable image, or a decompression bomb failed to fully decode
#: (verify()/load() raised — T-04-05/T-04-06). A SERVICE concern; the global handler maps it to 400.
RECEIPT_INVALID_IMAGE = "RECEIPT_INVALID_IMAGE"

#: a decodable image whose SNIFFED ``Image.format`` is not in the allowlist (e.g. GIF — T-04-05).
#: A SERVICE concern; the global handler maps it to 400. The format is the decoded one, never the
#: client filename/Content-Type.
RECEIPT_UNSUPPORTED_FORMAT = "RECEIPT_UNSUPPORTED_FORMAT"

#: the receipt formats accepted by the sniff gate. The DECODED ``Image.format`` (what Pillow
#: actually parsed) is matched against this set — never the client filename/Content-Type (T-04-05).
ALLOWED_RECEIPT_FORMATS = {"JPEG", "PNG", "WEBP"}

#: the upload size cap (CONTEXT "~10 MB"). Checked first/cheapest, before any decode. 04-01 raised
#: ``DATA_UPLOAD_MAX_MEMORY_SIZE`` to 11 MB so THIS service cap is the binding limit (clean 400,
#: not an opaque RequestDataTooBig — T-04-06).
MAX_RECEIPT_BYTES = 10 * 1024 * 1024

#: The two Ф6 coherence codes the SERIALIZER raises (a booking block on a plain category, stay
#: fields on a non-stay one) live in ``.exceptions`` instead of here — ``serializers.py`` has to
#: import them and ``services.py`` already imports ``serializers``, so defining them here would
#: close a cycle. See the note there.

#: a booking action (settle the remainder / cancel / return the deposit) was aimed at an expense
#: that has no Booking row (Ф6). Distinct from a 404: the expense exists and the caller may see it,
#: it simply is not a booking. Mapped to HTTP 400.
BOOKING_ABSENT = "BOOKING_ABSENT"

#: a booking action was aimed at a booking that is already paid in full or cancelled (Ф6). A
#: CONFLICT, not a bad request — the same shape as the re-disable guard, and the same reason: two
#: members tapping «Внести остаток» at once must not both succeed. Mapped to HTTP 409.
BOOKING_CLOSED = "BOOKING_CLOSED"

#: «вернули залог» on a booking that never recorded one (Ф6). Mapped to HTTP 400.
DEPOSIT_ABSENT = "DEPOSIT_ABSENT"

#: «вернули залог» on a deposit already marked returned (Ф6) — a conflict, like the re-disable
#: guard, so a double tap is idempotent-looking to the user rather than writing a second audit row.
#: Mapped to HTTP 409.
DEPOSIT_ALREADY_RETURNED = "DEPOSIT_ALREADY_RETURNED"

#: an edit that says NOTHING about the booking (the ``booking`` key is absent from the body — see
#: ``serializers.BOOKING_UNSTATED``) would have deleted a booking that holds a DEPOSIT. A deposit is
#: the one thing on that row that is somebody's own money — €200 of Толя's cash the group owes him
#: back — and the whole record of it (amount, holder, and the roster guard that keeps his name
#: alive) lived in the row the delete removed. A client that never mentioned the booking cannot
#: have meant that: the Telegram bot fixing a title, a future mobile build, a curl. Removing the
#: booking is still allowed — it just has to be SAID, as ``"booking": null``, which is the round-3
#: correction path («свернул Предоплату» on an unreturned deposit) unchanged apart from being
#: spoken. Mapped to HTTP 400: it is a contract error, not a race.
BOOKING_DEPOSIT_UNSTATED = "BOOKING_DEPOSIT_UNSTATED"

#: an attempt to demote a category out of its booking/stay ``kind`` while bookings are already
#: filed under it (Ф6). The sibling of ``CATEGORY_ALCOHOL_LOCKED``: the demotion does not touch a
#: single stored number, but it hides the FORM fields and CARD panels those bookings are made of,
#: so a €720 villa would become an ordinary €216 expense on screen with its price, dates, address
#: and deposit still in the database and no way to see or correct them. Mapped to HTTP 400.
CATEGORY_KIND_LOCKED = "CATEGORY_KIND_LOCKED"

#: Pixel cap for an uploaded receipt — the bound the 10 MB byte cap cannot provide, since image
#: compression ratios are unbounded. 40 megapixels is ~8000x5000: far beyond any phone photo of a
#: taverna bill, and ~2 GB short of what Pillow would otherwise happily decode into RAM.
MAX_RECEIPT_PIXELS = 40_000_000


# --------------------------------------------------------------------------- #
# «Кто это сделал» — the one way an ACTOR (a User account) reaches a read surface.
#
# The ledger's actors are Users; everything the card renders is named after a Person. Those are
# not the same set — a member can hold a login and no roster row, and a roster row can have no
# login at all (MEMBER-01 managed people) — so an actor is put on the wire as BOTH: the id, which
# is always true, and a name, which is the best the trip can do and may be ``None``.
#
# THE NAME IS NEVER THE E-MAIL. A trip member's address is not exposed to the other members
# anywhere else in this API (``/api/accounts/me/`` serves it to its owner alone), and «кто внёс
# €190» is not a reason to start. An unnamed actor travels as ``{"user": 7, "name": null}`` and the
# card says what it can.
# --------------------------------------------------------------------------- #
def _actor_names(trip, user_ids) -> dict:
    """Map ``user_id -> display name`` for this trip, for the ids actually asked about.

    The ROSTER name wins over the account's own: the card's whole vocabulary is «Женя», «Толя» —
    the names the group chose for each other when they built the trip — and an account that also
    named itself something else would otherwise print a second, unfamiliar label next to the first.
    Falls back to the account's ``display_name``, then to ``None``.

    ONE query per read (two when an account-level fallback is actually needed), keyed by a set that
    is at most the number of payment rows on one expense.
    """
    wanted = {uid for uid in user_ids if uid is not None}
    if not wanted:
        return {}
    names = {
        uid: name
        for uid, name in Person.all_objects.filter(
            trip=trip, user_id__in=wanted
        ).values_list("user_id", "display_name")
        if name
    }
    missing = wanted - set(names)
    if missing:
        User = get_user_model()
        names.update(
            {
                uid: name
                for uid, name in User.objects.filter(pk__in=missing).values_list(
                    "pk", "display_name"
                )
                if name
            }
        )
    return names


def _actor_ref(user_id, names) -> dict | None:
    """The wire shape of an actor: ``{"user": id, "name": str|None}``, or ``None`` when unrecorded.

    ``None`` means the row predates the column that records it (see the ``Payment.recorded_by``
    migration) — an honest gap, never a guessed author.
    """
    if user_id is None:
        return None
    return {"user": user_id, "name": names.get(user_id)}


# --------------------------------------------------------------------------- #
# Scale + ORM->DTO mapping (the SOLE place to_minor / the engine DTOs are used).
# --------------------------------------------------------------------------- #
def _exponent_for(trip) -> int:
    """Minor-unit decimal places for the trip's currency.

    v1 is single-currency EUR -> ``2`` (A6). The engine's ``to_minor``/``from_minor`` take an
    explicit exponent, so multi-currency (v2) only needs a per-trip ``minor_units`` here —
    there is NEVER a hardcoded divide-by-100 in the money path (CLAUDE.md / CC-29 / CC-54).

    v1 SCOPE (IN-01): the currency allowlist (``apps.common.constants.ALLOWED_CURRENCIES``, shared
    by ``TripSerializer`` / ``TripSetupSerializer``) is deliberately RESTRICTED to 2-minor-unit
    currencies, so the hardcoded ``exponent = 2`` is exact for EVERY accepted code — there is NO
    live mismatch and no creatable-but-broken trip (a 0/3-decimal code like JPY/BHD is NOT
    accepted; see the rationale in ``constants.py``, kept in lockstep with this function). The
    per-trip ``trip.currency -> minor_units`` read is the v2 multi-currency seam: add it only when
    a 0/3-decimal code is re-admitted to the allowlist. Do NOT add a hardcoded per-code table here
    for v1 — that is the v2 seam.
    """
    return 2  # EUR (A6); v2 multi-currency reads trip.currency -> minor_units (IN-01).


def _build_expense_input(expense, exponent: int) -> ExpenseInput:
    """Map an :class:`Expense` + its child rows into the engine's frozen ``ExpenseInput``.

    ``is_food = expense.category.supports_alcohol`` (Pitfall 4 — the one flag drives the
    alcohol path); ``qty`` stays ``Decimal`` (CC-47b); each payment line is converted with
    ``to_minor`` BEFORE the engine sums them (Pitfall 3).

    Ф2 — ``personal_items`` maps the 4th child relation (``PersonalItem``) into the engine's
    ``PersonalItemInput``. ``title`` is deliberately NOT carried across (decision D1): it is
    display-only and never enters the money path, so it cannot perturb a split. The relation is
    read through the ACTIVE-only default manager, so a soft-deleted dish is already excluded
    with no ``status`` filter here. ``.all()`` (never ``.order_by()``) keeps this
    prefetch-friendly — ``compute_trip_balances`` / ``compute_trip_reports`` prefetch
    ``personal_items`` and an ordering clause would re-issue one query PER expense; the engine
    is order-insensitive anyway (INV-6).
    """
    return ExpenseInput(
        total_minor=to_minor(expense.total, exponent),
        is_food=expense.category.supports_alcohol,
        participations=tuple(
            ParticipationInput(person_id=p.person_id, ate=p.ate, drank=p.drank)
            for p in expense.participations.all()
        ),
        alcohol_lines=tuple(
            AlcoholLineInput(
                mode=AlcoholMode.BY_VOLUME if line.kind == "volume" else AlcoholMode.BY_ITEM,
                unit_price_minor=to_minor(line.unit_price, exponent),
                qty=line.qty,  # Decimal (litres or count) — never float (CC-47b)
            )
            for line in expense.alcohol_lines.all()
        ),
        payments=tuple(
            PaymentInput(
                payer_person_id=pay.payer_id, amount_minor=to_minor(pay.amount, exponent)
            )
            for pay in expense.payments.all()
        ),
        personal_items=tuple(
            PersonalItemInput(
                person_id=item.person_id, amount_minor=to_minor(item.amount, exponent)
            )
            for item in expense.personal_items.all()
        ),
    )


def _capture_overlay_snapshot(trip) -> list:
    """Freeze the live ``Person.settled_by`` overlay AS-OF now onto the expense (CC-23).

    Returns ``[[person_id, payer_id], ...]`` — only NON-null pairs (a null settled_by means
    self-settling, which ``PayerOverlay.resolve`` defaults to). A JSON array of 2-int arrays
    avoids the jsonb int-vs-str-key trap (Pitfall 6).
    """
    return [[p.id, p.settled_by_id] for p in trip.persons.all() if p.settled_by_id is not None]


def _extend_overlay_snapshot(expense, person_ids) -> list:
    """The expense's FROZEN snapshot, EXTENDED with people it has never named before (CC-23).

    THE SNAPSHOT IS NEVER REWRITTEN. ``edit_expense`` used to re-run ``_capture_overlay_snapshot``
    on every edit, which meant any edit — a title fix — re-resolved the whole bill through TODAY's
    «кто за кого платит» graph. Re-pointing a DEPENDENT from one wallet to another is deliberately
    unguarded (``assert_person_may_stop_being_a_payer_node`` guards only NULL -> payer, and its own
    reasoning rests on this snapshot being permanent), so the sequence «перевели Галю с Жени на
    Толю» + «поправили опечатку» silently moved €30 between two people's wallets, with "typo" as
    the audited reason and no line on any screen saying money had moved. A pair already in the
    snapshot is therefore final: it is what the ledger recorded, and only an explicit money action
    may change what the ledger recorded.

    AN EDIT MAY ONLY ADD. A person the snapshot has never named has no earlier answer to preserve —
    typically someone who joined the trip AFTER the bill and is being added to it by this very
    edit. Freezing the snapshot outright would leave them unmapped, and an unmapped person
    self-settles: a dependent silently promoted to a payer node by nothing but the order of events,
    holding a balance no transfer can ever pay off (``SettlementSerializer`` refuses a dependent).
    So the mapping for a NEW name is taken as-of now, and from then on it too is frozen.

    THE ONE CASE THIS CANNOT DISTINGUISH: someone who was self-settling when the bill was written
    is absent from the snapshot exactly like someone who did not exist then (the stored format
    holds only non-null pairs). If such a person later becomes a dependent AND is added to this
    bill by an edit, they arrive as a dependent. That flip is itself refused while the ACTIVE
    ledger names them (``assert_person_may_stop_being_a_payer_node``), which is precisely the case
    where money is already recorded against their own wallet, so the gap costs no recorded money.

    ``person_ids`` is who the NEW payload names (participants, payers, dish owners) — nobody else
    is added, so an unrelated roster change never touches this bill's snapshot.
    """
    frozen = [[pid, payer] for pid, payer in expense.overlay_snapshot]
    already_named = {pid for pid, _ in frozen}
    missing = sorted({pid for pid in person_ids if pid not in already_named})
    if not missing:
        return frozen
    for person in expense.trip.persons.filter(pk__in=missing).order_by("id"):
        if person.settled_by_id is not None:
            frozen.append([person.id, person.settled_by_id])
    return frozen


def _overlay_from_snapshot(snapshot) -> PayerOverlay:
    """Reconstruct a ``PayerOverlay`` from the FROZEN snapshot — never from live settled_by.

    This is the CC-23 guarantee: balances read the snapshot stored on the expense at create/
    edit time, so a later live ``settled_by`` reconfigure cannot rewrite historical balances.
    ``PayerOverlay.__post_init__`` raises ``OVERLAY_DUPLICATE_PERSON`` on a duplicate person_id.
    """
    return PayerOverlay(settled_by=tuple((pid, payer) for pid, payer in snapshot))


# --------------------------------------------------------------------------- #
# Result serialization (used by create, edit, AND idempotency replay — define once).
# --------------------------------------------------------------------------- #
def _per_head_str(component_minor: int, members: int, exponent: int) -> str | None:
    """The layer's per-head DISPLAY nominal as a decimal string, or ``None`` for an empty layer.

    A thin serializing wrapper over ``domain.per_head_nominal`` — the division itself stays in the
    engine (CLAUDE.md: ``domain/`` is the ONLY source of calculation logic). ``None`` rather than
    "0.00" when nobody shares the layer, so the card can omit the sentence instead of printing a
    per-head price for a layer nobody is in.
    """
    if members <= 0:
        return None
    return str(from_minor(per_head_nominal(component_minor, members), exponent))


def _serialize_breakdown(breakdown, exponent: int) -> dict:
    """Serialize an ``ExpenseBreakdown`` — every money value an exact decimal STRING (CC-38)."""
    return {
        "per_individual": [
            {"person": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in breakdown.per_individual
        ],
        "per_payer_charge": [
            {"payer": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in breakdown.per_payer_charge
        ],
        "per_payer_balance": [
            {"payer": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in breakdown.per_payer_balance
        ],
        # What each WALLET fronted (a dependent's payment already resolved onto the payer it
        # settles through). The raw ``payments`` rows below are keyed by the PERSON who paid and
        # are NOT interchangeable with this — see ExpenseBreakdown.per_payer_paid.
        "per_payer_paid": [
            {"payer": pid, "amount": str(from_minor(amt, exponent))}
            for pid, amt in breakdown.per_payer_paid
        ],
    }


# --------------------------------------------------------------------------- #
# Ф6 — the booking overlay: read helpers (the write path is further down).
# --------------------------------------------------------------------------- #
def booking_of(expense):
    """The expense's :class:`Booking`, or ``None``.

    ``expense.booking`` is a reverse OneToOne, so touching it on an ordinary expense raises
    ``Booking.DoesNotExist`` — a read path that throws for the overwhelmingly common case. This
    wrapper is the single place that swallows it, and it is deliberately ``select_related``-friendly:
    when the caller prefetched ``booking`` the attribute is already cached and no query runs.
    """
    try:
        return expense.booking
    except Booking.DoesNotExist:
        return None


def _booking_snapshot(booking) -> dict | None:
    """A jsonb-safe dict of a booking's stored fields, for the expense's before/after audit.

    ``serialize_snapshot`` walks the PARENT's own fields only, so without this an edit that changed
    the price, the deadline, the address or the deposit — and nothing on the Expense row — would
    leave an audit entry whose before and after are identical. The booking is a detail row of the
    expense in exactly the sense ``_serialize_children`` already means, so it rides along there.
    """
    if booking is None:
        return None
    return {
        "full_price": str(booking.full_price),
        "due_date": str(booking.due_date) if booking.due_date else None,
        "status": booking.status,
        "cancel_outcome": booking.cancel_outcome,
        "check_in": str(booking.check_in) if booking.check_in else None,
        "check_out": str(booking.check_out) if booking.check_out else None,
        "address": booking.address,
        "listing_url": booking.listing_url,
        "deposit_amount": str(booking.deposit_amount) if booking.deposit_amount is not None else None,
        "deposit_holder_id": booking.deposit_holder_id,
        "deposit_returned_at": (
            booking.deposit_returned_at.isoformat() if booking.deposit_returned_at else None
        ),
        # Finding 16 — the claimant, alongside the timestamp. The audit ENTRY already names the
        # actor of the return itself; this keeps the pair legible in the before/after of every
        # LATER edit too, so the trail never shows a returned deposit with no name against it.
        "deposit_returned_by_id": booking.deposit_returned_by_id,
    }


def _serialize_booking(
    expense, booking, exponent: int, members: int, today, actor_names=None
) -> dict | None:
    """The wire shape of a booking — every derived reading computed HERE, none on the client.

    ``None`` for an ordinary expense, so a client can branch on presence alone. Everything else is
    the engine's answer to a question the card asks:

    * ``paid`` IS ``expense.total`` (a booking's ledger total is what has actually been handed
      over — the whole point), and ``remaining`` is ``domain.remaining_minor`` of the two.
    * ``projected_per_head`` is «после полной оплаты · по €40.00» — the same per-head nominal the
      live line uses, applied to the full price. It is a PROJECTION and never enters a balance.
    * ``nights`` / ``per_night`` turn the stay dates into «6 ночей · €120.00/ночь».
    * ``days_left`` is signed, so an overdue deadline reads as overdue rather than as «сегодня».

    A note on failing loudly: ``remaining_minor`` REJECTS ``paid > full_price`` rather than clamping
    to zero, and this read path does not catch it. Every write that could produce that state is
    guarded (create, edit and settle all go through the same check), so reaching it means the row is
    corrupt — and a card that quietly rendered «остаток €0.00» over a booking whose payments exceed
    its price would be the ledger hiding exactly the kind of error it exists to prevent. The blast
    radius is one expense's detail endpoint; balances never read this block.
    """
    if booking is None:
        return None

    paid_minor = to_minor(expense.total, exponent)
    full_minor = to_minor(booking.full_price, exponent)
    remaining = remaining_minor(full_minor, paid_minor)

    nights = None
    per_night = None
    if booking.check_in and booking.check_out:
        nights = nights_between(booking.check_in, booking.check_out)
        per_night = str(from_minor(per_night_minor(full_minor, nights), exponent))

    projected = projected_per_head_minor(full_minor, members)

    deposit = None
    if booking.deposit_amount is not None:
        deposit = {
            "amount": str(booking.deposit_amount),
            "holder": booking.deposit_holder_id,
            "returned_at": (
                booking.deposit_returned_at.isoformat() if booking.deposit_returned_at else None
            ),
            # WHO CLAIMED IT (review-3 finding 16). The column was written from the day «Вернули»
            # existed (``return_deposit`` sets ``deposit_returned_by``) and reached no screen, so
            # the €200 nobody watched come back was also the one fact with no name on it — and any
            # member can assert it in one tap. ``None`` both before the claim and for a booking
            # whose claim predates this field.
            "returned_by": _actor_ref(booking.deposit_returned_by_id, actor_names or {}),
        }

    return {
        "status": booking.status,
        # "" on the wire would make the client test a falsy string where every other optional
        # field is null; normalise the blank-means-absent column to None at the boundary.
        "cancel_outcome": booking.cancel_outcome or None,
        "full_price": str(booking.full_price),
        "paid": str(expense.total),
        "remaining": str(from_minor(remaining, exponent)),
        "due_date": str(booking.due_date) if booking.due_date else None,
        # Signed, and None when there is no deadline at all — «осталось N дней» has nothing to
        # count down to for a booking whose remainder is due whenever.
        "days_left": days_left(booking.due_date, today) if booking.due_date else None,
        # NULL when nobody shares the bill, exactly like ``food_per_eater``: the card omits the
        # line rather than quoting a per-head price to an empty set.
        "projected_per_head": (
            str(from_minor(projected, exponent)) if members > 0 else None
        ),
        "check_in": str(booking.check_in) if booking.check_in else None,
        "check_out": str(booking.check_out) if booking.check_out else None,
        "nights": nights,
        "per_night": per_night,
        "address": booking.address,
        "listing_url": booking.listing_url,
        "deposit": deposit,
    }


def serialize_expense_result(expense) -> dict:
    """Build the standard service return: ``{expense, breakdown, balances}``.

    Used by BOTH the fresh-create path and the idempotency replay (Task 3). The replay returns the
    IDENTICAL SHAPE as a fresh create (re-serializing the stored expense), and the ``expense`` +
    ``breakdown`` sub-objects are stable across a replay: ``breakdown`` is recomputed from the
    FROZEN ``overlay_snapshot`` stored on the expense (CC-23), so a later live ``settled_by``
    reconfigure cannot change it.

    IDEMPOTENCY SCOPE (WR-06): ``balances`` is NOT part of the idempotency guarantee. It is ALWAYS
    recomputed live over the CURRENT active ledger (recompute-on-read is the single source of truth
    — CC-67/CC-25), so an "identical replay" can legitimately return a DIFFERENT ``balances`` block
    than the original 201 if the ledger moved on (other expenses/settlements were added, edited, or
    disabled between the original create and the replay). Only ``expense`` identity is deduped on
    replay. A client that caches the 201 body MUST treat ``balances`` as a live, possibly-changed
    view — only ``expense`` + ``breakdown`` are guaranteed byte-stable across a same-key/same-payload
    replay. Money is serialized as exact decimal strings (CC-38).

    ENRICHED DETAIL (HIST-02 / RCPT-02 -- Plan 06-02): the shape additionally carries everything the
    expense-detail screen needs, all derived from the SAME ``expense`` + its stored children (zod
    strips unknown keys, so this growth is non-breaking for older callers):

    * ``breakdown.food_component`` / ``breakdown.alcohol_component`` -- the two integer-minor-unit
      component fields the engine now surfaces on ``ExpenseBreakdown`` (Plan 06-01), serialized as
      exact decimal STRINGS via ``from_minor`` (CC-38). They are NESTED inside ``breakdown`` so the
      frontend ``SharesTable`` reads them off ``result.breakdown``. NO alcohol aggregation happens
      here -- the components come straight off ``breakdown`` (single-source-of-truth: the engine is
      the ONLY place the food/alcohol split is computed -- Pitfall 5 / Don't-Hand-Roll).
    * ``participations`` / ``payments`` / ``alcohol_lines`` -- the who-ate/drank/paid INPUT rows,
      ECHOED from the stored ``Participation`` / ``Payment`` / ``AlcoholLine`` children (NEVER
      inferred from the post-split shares -- Pitfall 5: a comped eater has share 0 but ``ate=True``).
      Money/qty are decimal STRINGS (CC-38 / CC-47b -- never a float or JSON number).
    * ``personal_items`` (Ф2) -- the dish rows ECHOED from the stored ``PersonalItem`` children
      (``{person, title, amount}``), plus ``breakdown.personal_component``. Both are ADDITIVE:
      an expense with no dishes returns ``[]`` and ``"0.00"``, so every pre-Ф2 client keeps
      parsing the shape unchanged (zod strips unknown keys).
    * ``receipts`` -- EVERY active receipt as the full ``ReceiptReadSerializer`` shape, newest
      first. RCPT-01 is 0..N by design (a multi-page bill), and publishing only one of them was a
      real defect: a retried upload left a receipt no surface mentioned, and detaching the visible
      one put the twin on the card instead of clearing it (review-3 findings 17/25).
    * ``receipt`` -- the HEAD of ``receipts`` (or ``None``), kept as the singular field every
      existing client already parses. DERIVED from the list, never picked separately. It is
      ``None`` at create time (no receipt yet), populated after ``attach_receipt``, and ``None``
      again once the last active receipt is detached (a soft-deleted receipt drops out of the
      ACTIVE manager). The ``url`` inside it is the auth-gated ``reverse("receipt-detail")``
      endpoint (never a raw storage/media-root path -- T-06-11).
    * ``payments[].recorded_by`` / ``booking.deposit.returned_by`` -- ``{"user": id, "name":
      str|None}`` or ``None``: WHO filed the money fact, as opposed to whose money it was
      (review-3 findings 8 and 16). Both were recorded only in the audit log, which no endpoint
      serves. See ``_actor_names`` for how a User account becomes a name the card can print.
    """
    exponent = _exponent_for(expense.trip)
    e = _build_expense_input(expense, exponent)
    breakdown = compute_expense_breakdown(e, _overlay_from_snapshot(expense.overlay_snapshot))
    # EVERY ACTIVE receipt: ``ReceiptPhoto.objects`` (the SoftDeleteModel ACTIVE-only manager) via
    # ``related_name="receipts"`` -> a detached (soft-deleted) receipt is invisible here.
    #
    # AN EXPENSE REALLY CAN HAVE SEVERAL (review-3 findings 17/25), and the comment that used to
    # sit here claimed the opposite («v1 attaches at most one active receipt»). Nothing enforces
    # one — not a constraint, not the upload view — and nothing should: RCPT-01 is 0..N ON PURPOSE
    # (a taverna bill runs to three photographed pages), which ``test_multiple_receipts_per_expense``
    # has pinned since Phase 4. What was wrong was the READ: this path published exactly one of
    # them, so a retried upload after a timeout left a receipt no surface ever mentioned, and
    # «Открепить» removed the visible one and put the invisible twin on the card in its place —
    # a detach that looks like it did nothing.
    #
    # So the list is the answer and ``receipt`` is its HEAD, not a second, independent pick: one
    # rule, and the singular field stays exactly what every existing client already parses.
    # ``order_by("-id")`` — newest first, DETERMINISTIC (WR-02); the relation carries no
    # ``Meta.ordering``, so without it the card would wobble between reads.
    active_receipts = list(expense.receipts.order_by("-id"))
    active_receipt = active_receipts[0] if active_receipts else None
    # The two layer memberships, counted off the STORED participation rows (never inferred from
    # the post-split shares -- a comped eater has share 0 but ate=True, Pitfall 5).
    #
    # DISTINCT PEOPLE, not rows: ``split_expense`` divides over ``{p.person_id for p in ... if
    # p.ate}``, and nothing stops a client POSTing the same person twice (Participation has no
    # unique constraint on (expense, person)). Counting rows would make the card's «на двоих — по
    # €50.00» contradict a share table showing that one eater owes €100.00 — the per-head nominal
    # has to divide by exactly what the engine divided by.
    eater_count = len({p.person_id for p in e.participations if p.ate})
    drinker_count = len({p.person_id for p in e.participations if p.drank})
    # «Кто это сделал» — resolved ONCE for every actor this payload will name (findings 8 + 16):
    # the author of each payment row, and whoever claimed the deposit back. See ``_actor_names``.
    booking_row = booking_of(expense)
    payment_rows = list(expense.payments.all())
    actor_names = _actor_names(
        expense.trip,
        {pay.recorded_by_id for pay in payment_rows}
        | {booking_row.deposit_returned_by_id if booking_row is not None else None},
    )
    return {
        "expense": {
            "id": expense.id,
            "trip": expense.trip_id,
            "category": expense.category_id,
            # UX-08 — the bill's short label, so the detail screen and the create/edit response can
            # name it. Always a string ("" when unnamed), never null, so no client needs a branch.
            "title": expense.title,
            "date": str(expense.date),
            "total": str(expense.total),
            "status": expense.status,
        },
        "breakdown": {
            # The existing 3 lists (per_individual / per_payer_charge / per_payer_balance) ...
            **_serialize_breakdown(breakdown, exponent),
            # ... PLUS the two component fields off the engine breakdown (Plan 06-01), as STRINGS
            #     (CC-38). NO alcohol math here -- these come straight off ``breakdown`` (Pitfall 5).
            "food_component": str(from_minor(breakdown.food_component, exponent)),
            "alcohol_component": str(from_minor(breakdown.alcohol_component, exponent)),
            # Ф2 — the THIRD component (Σ of the personal line items). Always present, "0.00" on a
            # bill with no dishes, so no client needs a branch: food + alcohol + personal == total.
            "personal_component": str(from_minor(breakdown.personal_component, exponent)),
            # ... PLUS the per-head DISPLAY nominals the card's «Как разделили» sentences read
            #     («Общее €108.00 · на пятерых — по €21.60»). The client is forbidden from
            #     dividing money, and the ledger has no per-head number of its own -- an uneven
            #     component is distributed into shares a minor unit apart -- so the engine's
            #     ``per_head_nominal`` (the largest of those shares) computes it and it travels
            #     as a string like every other amount. NULL when nobody shares the layer: an
            #     alcohol-free bill has no «по €X на пившего» to say, and the card omits the line
            #     rather than printing «€0.00» (Ф0 fix 5 -- a section with nothing to say is not
            #     rendered). Display only: never summed, never netted, never a balance input.
            #     NOTE (Ф2): ``food_component`` is now net of the personal layer, so this nominal
            #     divides SHARED food only — which is what the card's «на пятерых» means once a
            #     dish has taken one person out of the shared count.
            "food_per_eater": _per_head_str(breakdown.food_component, eater_count, exponent),
            "alcohol_per_drinker": _per_head_str(
                breakdown.alcohol_component, drinker_count, exponent
            ),
        },
        # Echo the STORED input rows (NEVER derived from shares -- Pitfall 5). Money/qty -> str.
        "participations": [
            {"person": p.person_id, "ate": p.ate, "drank": p.drank}
            for p in expense.participations.all()
        ],
        "payments": [
            {
                "payer": pay.payer_id,
                "amount": str(pay.amount),
                # Ф6 — when THIS contribution was handed over, so a part-paid booking can say
                # «предоплату внёс Женя · 21.08» and «остаток внёс Толя · 25.08». NULL on an
                # ordinary bill, where the expense's own date is the answer for every row.
                "paid_on": str(pay.paid_on) if pay.paid_on else None,
                # WHO FILED THE ROW (finding 8) — the account, next to ``payer``, which is the
                # wallet. «Внести остаток» is open to any member and names the payer rather than
                # assuming the caller, so these two genuinely differ, and only the first of them
                # was ever visible. ``None`` for a payment recorded before the column existed.
                "recorded_by": _actor_ref(pay.recorded_by_id, actor_names),
            }
            for pay in payment_rows
        ],
        "alcohol_lines": [
            {"kind": ln.kind, "unit_price": str(ln.unit_price), "qty": str(ln.qty)}
            for ln in expense.alcohol_lines.all()
        ],
        # Ф2 — echo the STORED dish rows (Pitfall 5: NEVER derived from the shares — the owner's
        # share is dish + alcohol, so a share cannot be read back as a dish amount). ``title`` is
        # display-only and appears ONLY here and on the model (D1). ``amount`` is the stored
        # Decimal as a STRING (CC-38). ``order_by("id")`` makes the dish list DETERMINISTIC: the
        # relation carries no ``Meta.ordering`` (like every sibling child), and these rows are
        # rendered as an ordered list in the expense card, so an arbitrary DB order would wobble
        # the UI between reads. This path serializes ONE expense, so the extra query is not the
        # prefetch-sensitive one (that is ``_build_expense_input``, deliberately left unordered).
        "personal_items": [
            {"person": item.person_id, "title": item.title, "amount": str(item.amount)}
            for item in expense.personal_items.all().order_by("id")
        ],
        # EVERY active receipt, newest first (findings 17/25 — see ``active_receipts`` above for
        # why an expense legitimately has several and why publishing one of them was the bug).
        "receipts": [ReceiptReadSerializer(r).data for r in active_receipts],
        # ...and the HEAD of that same list as the singular field every existing client parses.
        # Derived from ``receipts``, never picked separately: two picks would be two rules, and
        # they would disagree the first time one of them changed.
        "receipt": ReceiptReadSerializer(active_receipt).data if active_receipt else None,
        # Ф6 — the prepayment overlay, or None for an ordinary bill. Divided over the SAME set the
        # live per-head figure uses (``eater_count``), so «сейчас по ~€8.33» and «после полной
        # оплаты по €40.00» are two readings of one split rather than two different splits.
        "booking": _serialize_booking(
            expense, booking_row, exponent, eater_count, timezone.localdate(), actor_names
        ),
        # Ф5 — «Что купили»: the archived shopping list this expense came from, with the rows that
        # went through the till. None for every expense entered by hand. This is the receipt's
        # trust anchor without OCR: what the group bought, attached to what it cost.
        "shopping": _serialize_shopping_composition(expense),
        "balances": compute_trip_balances(expense.trip),
    }


#: Historical private name, kept as an alias. This function is the ONE expense-detail shape in the
#: project, and it was always meant to be read by more than this module — ``apps.shopping.services``
#: has imported it since Ф5 (through an apologetic ``as``-alias, because a cross-app import of a
#: leading-underscore name reads like a mistake). The public name is now the real one; the old name
#: stays bound so no out-of-zone importer (shopping, and several test modules) has to change in the
#: same breath. Prefer ``serialize_expense_result`` in new code.
_serialize_expense_result = serialize_expense_result


def forget_cached_children(expense):
    """Drop the request's cached child rows so a post-write read sees what was just written.

    TWO caches, and BOTH of them will lie to you the moment a write path touches a child:

    * ``_prefetched_objects_cache`` — ``ExpenseViewSet.get_queryset`` prefetches ``payments`` (so
      the history feed is one query rather than one per row), and ``get_object()`` therefore hands
      the write path an expense whose ``expense.payments.all()`` is a FROZEN LIST from before the
      request. Add a payment and re-read it and the new row is simply not there. That is not a
      cosmetic staleness: the next thing every write path does is feed those rows to the engine,
      which checks Σpayments == total — so «Внести остаток» would sum the OLD payments against the
      NEW total and reject itself with PAYMENTS_SUM_MISMATCH. (It did, until this existed.)
    * ``_state.fields_cache["booking"]`` — the reverse OneToOne memoises the same way, and the very
      next reader after ``_apply_booking`` is the audit snapshot, which would record the wrong
      "after".

    Both attributes are Django internals with stable shapes since 2.0, and clearing them is what
    ``refresh_from_db()`` does for the same reason — done explicitly here because a full
    ``refresh_from_db`` would also re-read (and so silently discard) parent fields the caller has
    deliberately just assigned in memory.
    """
    expense._prefetched_objects_cache = {}
    expense._state.fields_cache.pop("booking", None)


def _apply_booking(expense, booking_data, exponent):
    """Create / update / remove the expense's :class:`Booking` from a validated write payload.

    UPDATE IN PLACE, never delete-and-recreate — the sibling child rows (payments, participations,
    alcohol lines) ARE replaced wholesale by ``edit_expense``, and doing the same here would be a
    quiet data loss of a different kind: ``status``, ``cancel_outcome`` and the deposit-return
    timestamp are LIFECYCLE facts owned by «внести остаток» / «отменить» / «вернули залог», not by
    the edit form. Recreating the row on every title fix would reset a paid booking to «забронировано»
    and un-return a deposit.

    ``status`` is the one lifecycle field this function does touch, and only in the two live states:
    editing the full price DOWN to what has already been paid genuinely does close the booking, and
    editing it back UP genuinely re-opens it. A CANCELLED booking keeps its status and outcome — an
    edit is not an un-cancel (that is a restore, and it has its own path).

    ``booking_data is None`` REMOVES the booking (the user collapsed «Предоплата» on a bill that no
    longer needs it). That is a hard row delete, matching how ``edit_expense`` treats every other
    child row, and it is recoverable for the same reason: ``_serialize_children`` puts the whole
    booking into the edit audit's ``before`` snapshot before this runs. THE ONE EXCEPTION IS A
    RETURNED DEPOSIT — see below: a frozen fact cannot be erased by the door next to the one it is
    frozen against.

    ``booking_data is BOOKING_UNSTATED`` IS NOT ``None``, AND THAT DISTINCTION IS THE POINT. The
    wire has three meanings and used to carry two: the serializer's ``default=None`` turned an
    ABSENT ``booking`` key into the same value an explicit ``"booking": null`` produces, so an edit
    that never mentioned the booking deleted it. The SPA can no longer send that shape (its
    ``bookingActive`` stays true for the whole life of a recorded booking, and re-filing to a
    non-booking category is refused), but the SPA is one of three planned clients and the only one
    that knows: the Telegram bot correcting a title, a future mobile build, a curl replaying a
    payload it copied from the docs — each of them sends exactly this body, and each of them used
    to erase a villa's price, dates, address and deposit by saying nothing at all.

    WHAT SILENCE MAY STILL DO, AND WHAT IT MAY NOT. A booking that holds a DEPOSIT is refused
    (``BOOKING_DEPOSIT_UNSTATED``): the deposit is one named person's own money, it is the only
    field here that no other row records, and ``assert_person_not_in_ledger`` hangs that person's
    place in the roster off its existence — deleting it unnamed frees the name too, and «кому
    возвращать двести евро» stops having an answer anywhere. A booking with no deposit is still
    collapsed by an unstated key, because that is the contract the composite full-replace edit has
    had since Ф6 and its whole content (price, deadline, dates) is restated in the audit ``before``
    and re-enterable by hand. Removing a deposit-carrying booking is NOT forbidden — it is exactly
    the round-3 correction path and it stays open through ``"booking": null``, which is the same
    act with the intent said out loud.

    THE DEPOSIT IS THE ONE EDITABLE FIELD WITH A LIFECYCLE ATTACHED, and that is why it gets its
    own guard. ``deposit_returned_at``/``deposit_returned_by`` belong to «вернули залог», exactly
    like the fields the paragraph above protects — but the AMOUNT and the HOLDER they depend on
    arrive on the edit payload, so an edit could (and did) rewrite half of one fact. Two failures,
    both real, both closed here:

    * dropping the deposit from a RETURNED booking left ``returned_at`` pointing at a NULL amount,
      which is precisely ``ck_booking_return_needs_deposit`` — an unhandled ``IntegrityError``, a
      500, and the whole edit rolled back with it;
    * moving or resizing a RETURNED deposit rewrote a settled fact about one named person's own
      money — «Толе вернули €200» silently becoming «Тимофею вернули €150».

    So once a deposit is returned it is FROZEN: an edit may carry it unchanged (that is the
    ordinary «поправил название» path and it must keep working), and anything else — moving it,
    resizing it, dropping the deposit, OR DROPPING THE WHOLE BOOKING THAT CARRIES IT — is
    ``DEPOSIT_ALREADY_RETURNED``, the same code and the same 409 the double-tap on «Вернули» gets.
    The last of those four was the hole: the guard sat under the ``booking_data is None`` branch,
    so the cheapest way past it was to erase more, not less. An UNRETURNED deposit stays freely
    editable, including removable: that is the correction path, it moves no settled money, and the
    audit's ``before`` snapshot holds the old pair.

    A returned deposit therefore names its holder FOREVER, which is why
    ``assert_person_not_in_ledger`` keeps holding that name in the roster for as long as the
    expense is active — the two rules are one rule read from either end.

    Raises:
        DomainValidationError: ``BOOKING_OVERPAID`` when the payments already recorded exceed the
            full price being set — the guard that keeps ``remaining`` from ever going negative;
            ``DEPOSIT_ALREADY_RETURNED`` when the edit would rewrite a deposit already returned; or
            ``BOOKING_DEPOSIT_UNSTATED`` when an edit that never mentioned the booking would delete
            one that holds a deposit.
    """
    existing = Booking.objects.filter(expense=expense).first()
    deposit_is_frozen = existing is not None and existing.deposit_returned_at is not None

    if booking_data is BOOKING_UNSTATED:
        # SILENCE IS NOT A DELETE ORDER — not over somebody's own money. See the docstring for who
        # sends this body and why none of them is asking for anything.
        #
        # ``not deposit_is_frozen`` is not a softening, it is a HANDOVER: a RETURNED deposit is
        # refused either way, and it is refused by the freeze below with ``DEPOSIT_ALREADY_
        # RETURNED`` / 409, which is the stronger and more specific statement («кто-то уже отметил
        # залог возвращённым») and the one the round-2 contract fixed. Answering the same body with
        # this 400 instead would have replaced that code with a vaguer one. So this branch owns
        # exactly the case the freeze does not: a deposit still outstanding.
        if (
            existing is not None
            and existing.deposit_amount is not None
            and not deposit_is_frozen
        ):
            raise DomainValidationError(
                BOOKING_DEPOSIT_UNSTATED,
                "this booking holds a deposit; an edit that does not mention the booking may not "
                "delete it. Send the booking block to keep it, or `booking: null` to remove it.",
            )
        booking_data = None

    if booking_data is None:
        # THE FREEZE COMES FIRST, ABOVE THIS BRANCH. It used to sit below it, so the SMALLER act
        # (€200 -> €150 on a returned deposit) was a 409 while the LARGER one (erase the whole
        # booking, deposit and return date with it) was a 200 — and the larger one is the body the
        # form actually builds: tapping a category chip that carries no booking drops the
        # ``booking`` key from the PUT entirely. «Залог €200 · у Толи · вернули» vanished, and
        # «кому и сколько мы вернули» stopped having an answer on any screen.
        if deposit_is_frozen:
            raise DomainValidationError(
                DEPOSIT_ALREADY_RETURNED,
                "this deposit is already marked as returned; the booking that records it can no "
                "longer be removed by an edit.",
            )
        if existing is not None:
            existing.delete()
            forget_cached_children(expense)
        return None

    # The single arithmetic guard, applied identically on create, edit and settle: what has been
    # paid can never exceed what the thing costs.
    remaining = remaining_minor(
        to_minor(booking_data["full_price"], exponent), to_minor(expense.total, exponent)
    )

    new_deposit_amount = booking_data.get("deposit_amount")
    new_deposit_holder = booking_data.get("deposit_holder")
    if deposit_is_frozen:
        # Compare in MINOR UNITS, never as Decimals: "200.00" and "200.0" are the same money and
        # must not read as an edit (CLAUDE.md — integer minor units are the comparison currency).
        unchanged = (
            new_deposit_amount is not None
            and existing.deposit_amount is not None
            and to_minor(new_deposit_amount, exponent)
            == to_minor(existing.deposit_amount, exponent)
            and new_deposit_holder == existing.deposit_holder_id
        )
        if not unchanged:
            raise DomainValidationError(
                DEPOSIT_ALREADY_RETURNED,
                "this deposit is already marked as returned; it can no longer be changed or "
                "removed by an edit.",
            )

    booking = existing or Booking(expense=expense)
    booking.full_price = booking_data["full_price"]
    booking.due_date = booking_data.get("due_date")
    booking.check_in = booking_data.get("check_in")
    booking.check_out = booking_data.get("check_out")
    booking.address = (booking_data.get("address") or "").strip()
    booking.listing_url = (booking_data.get("listing_url") or "").strip()
    booking.deposit_amount = new_deposit_amount
    booking.deposit_holder_id = new_deposit_holder
    if new_deposit_amount is None:
        # Belt and braces behind the guard above: the return pair may never outlive the deposit it
        # describes (``ck_booking_return_needs_deposit``). Unreachable while the guard stands —
        # which is the point: if a future edit path ever gets here with a returned deposit, it
        # clears a stale timestamp rather than raising an IntegrityError out of ``save()``.
        booking.deposit_returned_at = None
        booking.deposit_returned_by = None
    if booking.status != Booking.STATUS_CANCELLED:
        booking.status = Booking.STATUS_PAID if remaining == 0 else Booking.STATUS_BOOKED
    booking.save()
    forget_cached_children(expense)
    return booking


def _serialize_shopping_composition(expense):
    """The Ф5 checkout composition for one expense, or ``None`` if it did not come from a list.

    Resolved LAZILY through ``apps.get_model`` rather than by importing ``apps.shopping.models``:
    the shopping service imports THIS module (its checkout calls ``create_expense``), so a module-
    level import here would close the cycle. The lazy lookup is the same trick
    ``apps.common.permissions`` uses to reach trips.Membership without a hard dependency.
    """
    from django.apps import apps as django_apps

    ShoppingList = django_apps.get_model("shopping", "ShoppingList")
    # ACTIVE-only manager: a soft-deleted list stops naming the bill, which is the point of the
    # soft delete. ``order_by("id")`` is deterministic if a future epoch ever attaches two.
    shopping_list = ShoppingList.objects.filter(expense=expense).order_by("id").first()
    if shopping_list is None:
        return None
    return {
        "list": shopping_list.id,
        "list_name": shopping_list.name,
        "state": "archived" if shopping_list.is_archived else "active",
        "items": [
            {"id": item.id, "title": item.title, "qty_text": item.qty_text,
             "is_alcohol": item.is_alcohol}
            for item in shopping_list.items.all()
        ],
    }


# --------------------------------------------------------------------------- #
# Recompute-on-read balances (+ settlement fold, Task 2).
# --------------------------------------------------------------------------- #
def compute_trip_balances(trip) -> dict:
    """Recompute "who owes whom" from the ACTIVE ledger — no stored/mutable balance column.

    Folds the engine over ``trip.expenses.all()`` (the default ``objects`` manager = ACTIVE
    only, so a soft-deleted expense contributes 0 and a netted pair re-opens — CC-67/CC-25),
    feeding each expense's FROZEN ``overlay_snapshot`` into ``compute_expense_breakdown``.
    Each expense's ``per_payer_balance`` is one signed balance map; ``Settlement`` rows are
    folded in post-engine as single-debtor/single-creditor maps (the engine has NO settlement
    input — 03-RESEARCH Pattern 5), then ``net_balances`` produces the pairwise edges.

    Returns ``{per_payer: [{payer, balance}], edges: [{debtor, creditor, amount}]}`` — money as
    exact decimal strings (CC-38).
    """
    exponent = _exponent_for(trip)
    per_expense_balances: list[dict] = []
    accumulated: dict[int, int] = {}

    # EXPENSES-SERVICES-4 (N+1): eager-load the category (``supports_alcohol`` is read per
    # expense in ``_build_expense_input``) and prefetch the three child relations, so the fold
    # is a CONSTANT number of queries instead of ~4 per active expense. This is the single
    # hottest read path — every balances GET, and every create/edit/retrieve response, embeds it.
    active_expenses = trip.expenses.select_related("category").prefetch_related(
        # ``personal_items`` (Ф2) joins the three original child relations: ``_build_expense_input``
        # now iterates it for EVERY expense in the fold, so without it the hottest read path in the
        # app grows one extra query per active expense across the whole ledger.
        "participations", "alcohol_lines", "payments", "personal_items"
    )
    for expense in active_expenses:  # ACTIVE only (objects manager)
        e = _build_expense_input(expense, exponent)
        overlay = _overlay_from_snapshot(expense.overlay_snapshot)
        bal = dict(compute_expense_breakdown(e, overlay).per_payer_balance)
        per_expense_balances.append(bal)
        for payer, amt in bal.items():
            accumulated[payer] = accumulated.get(payer, 0) + amt

    # EXPENSES-SERVICES-1 (round-2 corrected): settlements name self-settling PAYER NODES only
    # (SettlementSerializer rejects a dependent payer at the boundary), so they fold at FACE VALUE
    # on the recorded ids — NO overlay resolution. This is BOTH correct (a payer-node↔payer-node
    # transfer needs no roll-up) AND required by CC-23: resolving through the LIVE overlay would
    # re-interpret a HISTORICAL settlement when a person's settled_by is reconfigured later —
    # silently moving a recorded transfer onto a different node and decoupling it from the FROZEN
    # expense snapshots it was meant to cancel. A settlement carries no overlay snapshot precisely
    # because, at face value, it needs none. (Round-1 added a live-overlay resolve here as
    # defense-in-depth; round-2 found it broke the frozen-history guarantee and reverted it. The
    # serializer guard remains the real fix for the original dependent-keyed-settlement bug.)
    for s in trip.settlements.all():  # ACTIVE settlements (objects manager)
        amt = to_minor(s.amount, exponent)
        # A2 sign convention (Pitfall 2 — the #1 settlement bug): "from_payer paid to_payer
        # amount" IMPROVES from_payer's net position (owes that much less) and worsens
        # to_payer's. positive balance = is owed, negative = owes. A single-debtor/
        # single-creditor map nets UNIQUELY (never AMBIGUOUS_MULTI_PAYER_NETTING). Accumulate
        # (not a dict literal) is harmless defense; the serializer guarantees from != to.
        settle_map: dict[int, int] = {}
        settle_map[s.from_payer_id] = settle_map.get(s.from_payer_id, 0) + amt
        settle_map[s.to_payer_id] = settle_map.get(s.to_payer_id, 0) - amt
        per_expense_balances.append(settle_map)
        for payer, a in settle_map.items():
            accumulated[payer] = accumulated.get(payer, 0) + a

    # EXP-3: this trip-level fold is hand-rolled (it splices settlements in post-engine) and so
    # bypasses compute_balances' INV-4/INV-5 conservation guards. Replicate them here so the
    # single most important read FAILS LOUDLY if the expense/settlement fold ever stops conserving
    # money, rather than silently returning a non-zero-sum balance set. Explicit raise (not assert)
    # — python -O strips asserts and would silently disable the check in an optimized deploy (WR-01).
    if sum(accumulated.values()) != 0:
        raise AssertionError("INV-4 violated: trip-level per-payer balances must sum to 0")

    edges = net_balances(per_expense_balances)

    seen_pairs = {frozenset((e.debtor_payer_id, e.creditor_payer_id)) for e in edges}
    if len(seen_pairs) != len(edges):
        raise AssertionError("INV-5 violated: more than one edge per payer pair")

    return {
        "per_payer": [
            {"payer": pid, "balance": str(from_minor(amt, exponent))}
            for pid, amt in sorted(accumulated.items())
        ],
        "edges": [
            {
                "debtor": edge.debtor_payer_id,
                "creditor": edge.creditor_payer_id,
                "amount": str(from_minor(edge.amount_minor, exponent)),
            }
            for edge in edges
        ],
    }


# --------------------------------------------------------------------------- #
# Spend reports (RPT-01 spend-by-category, RPT-02 spend-by-payer) — Plan 04 Task 2.
# --------------------------------------------------------------------------- #
def compute_trip_reports(trip) -> dict:
    """Aggregate spend-by-category and spend-by-payer from the ACTIVE ledger.

    Both aggregations iterate ``trip.expenses.all()`` (the default ``objects`` manager = ACTIVE
    only), so a soft-deleted expense is excluded from BOTH (CC-25). Money stays exact:

    * ``by_category`` SUMS each category's stored Decimal ``total`` and serializes the Decimal as
      a STRING (CC-38). A plain sum of stored major-unit totals needs NO minor-unit round-trip
      (these are not split results — there is no penny-distribution to do), and ``Decimal`` never
      goes through ``float`` (CLAUDE.md). A category with no active expenses is omitted (a 0-spend
      category is not "spend").
    * ``by_payer`` is the rolled-up CHARGE per payer across the ledger: for each ACTIVE expense,
      ``compute_expense_breakdown(e, overlay).per_payer_charge`` gives what each payer was charged
      (their dependents' shares rolled up onto them via the FROZEN overlay snapshot — CC-23);
      accumulate in integer minor units per payer, then ``from_minor -> str``. This is the "what
      each payer's group consumed" spend view (RPT-02), distinct from the net balance.

    * ``grand_total`` is the trip's whole spend — the SAME per-category Decimal totals added up,
      so the screen's «Потрачено за поездку» hero is a server number. It exists because the
      alternative was the client summing ``by_category`` for the headline figure, which is exactly
      the client money math the project bans (CLAUDE.md §5); a report whose own total disagreed
      with its rows would also be the most visible way to lose trust in the ledger.
    * ``expense_count`` counts the ACTIVE bills («4 счёта»); per category, ``count`` does the same
      and ``alcohol_total`` is that category's alcohol side, accumulated in integer minor units
      from the SAME per-expense breakdown the payer roll-up already computes (no second pass, no
      second source of the food/alcohol split — the engine stays the only one).

    Returns ``{grand_total, expense_count, by_category: [{category, name, total, count,
    alcohol_total}], by_payer: [{payer, total}]}`` — money as exact decimal strings, both lists
    id-sorted for a deterministic response.
    """
    exponent = _exponent_for(trip)

    # ONE pass over the ACTIVE ledger (objects manager). ``select_related("category")`` JOINs the
    # category row so ``expense.category.name`` costs no extra query (CR-02: kills the per-expense
    # N+1), and materializing the queryset ONCE (a single ``for`` over the evaluated list) feeds
    # BOTH aggregations from the same fetch instead of two full table scans (WR-05).
    all_expenses = list(
        trip.expenses.select_related("category").prefetch_related(
            # ``personal_items`` (Ф2) — same N+1 rationale as compute_trip_balances above.
            "participations", "alcohol_lines", "payments", "personal_items"
        )
    )

    # --- by_category: sum stored Decimal totals per category (no minor-unit round-trip). ---
    category_totals: dict[int, Decimal] = {}
    category_names: dict[int, str] = {}
    category_counts: dict[int, int] = {}
    # The alcohol side per category, in integer minor units — read off the SAME breakdown the
    # payer roll-up below already computes, so the food/alcohol split still has exactly one source.
    category_alcohol_minor: dict[int, int] = {}
    # --- by_payer: accumulate the rolled-up per_payer_charge across the active ledger. ---
    charge_minor: dict[int, int] = {}
    for expense in all_expenses:
        category_totals[expense.category_id] = (
            category_totals.get(expense.category_id, Decimal("0")) + expense.total
        )
        category_names[expense.category_id] = expense.category.name  # no extra query (select_related)
        category_counts[expense.category_id] = category_counts.get(expense.category_id, 0) + 1
        e = _build_expense_input(expense, exponent)
        overlay = _overlay_from_snapshot(expense.overlay_snapshot)
        breakdown = compute_expense_breakdown(e, overlay)
        category_alcohol_minor[expense.category_id] = (
            category_alcohol_minor.get(expense.category_id, 0) + breakdown.alcohol_component
        )
        for payer, amt in breakdown.per_payer_charge:
            charge_minor[payer] = charge_minor.get(payer, 0) + amt

    by_category = [
        {
            "category": cat_id,
            "name": category_names[cat_id],
            "total": str(category_totals[cat_id]),
            # Non-money counts — how many bills landed in this category («2 счёта»).
            "count": category_counts[cat_id],
            # The category's alcohol side; "0.00" for a category with no alcohol at all (the
            # screen shows the clause only when it is non-zero, but the field is always present
            # so the client never has to branch on a missing key).
            "alcohol_total": str(from_minor(category_alcohol_minor[cat_id], exponent)),
        }
        for cat_id in sorted(category_totals)
    ]

    by_payer = [
        {"payer": pid, "total": str(from_minor(amt, exponent))}
        for pid, amt in sorted(charge_minor.items())
    ]

    # The trip-wide spend: the SAME per-category Decimal totals added up, so the hero figure and
    # the rows under it can never disagree. Decimal addition throughout — no float, no minor-unit
    # round-trip (these are stored major-unit totals, not split results).
    # ``.quantize`` only pins the SCALE (an empty ledger would otherwise render "0" where every
    # other amount renders "0.00"); the stored totals are already at the currency's scale, so it
    # never rounds anything away.
    grand_total = sum(category_totals.values(), Decimal("0")).quantize(Decimal(1).scaleb(-exponent))

    return {
        "grand_total": str(grand_total),
        "expense_count": len(all_expenses),
        "by_category": by_category,
        "by_payer": by_payer,
    }


# --------------------------------------------------------------------------- #
# Composite atomic create (EXP-01 / PAY-01/02 / FOOD-01..04 / AUDIT-01).
# --------------------------------------------------------------------------- #
class _IdempotencyRace(Exception):
    """Internal sentinel: a concurrent submit reserved the same (trip, key) first.

    Raised from inside ``create_expense``'s ``transaction.atomic()`` so the whole write
    (the duplicate expense + children + audit) rolls back; the outer handler then replays the
    winner. Never escapes the module.
    """


def create_expense(
    *,
    trip,
    actor,
    category,
    date,
    total,
    title="",
    participations,
    alcohol,
    payments,
    personal_items=(),
    booking=None,
    idempotency_key=None,
):
    """Persist an expense + its child rows + a create audit, atomically, and return
    ``(result, created)`` — the engine-computed breakdown + recomputed balances, and whether this
    call created a FRESH expense (``True``) or replayed a prior one (``False``).

    The ``created`` flag drives the view's status code (G2): ``201`` for a fresh create, ``200``
    for an idempotent replay.

    ``personal_items`` (Ф2) is an OPTIONAL list of ``{person, title, amount}`` dicts — the dishes
    charged wholly to one participant. It defaults to the empty tuple, so every pre-Ф2 caller (and
    the whole existing test suite) keeps working unchanged, and it participates in the idempotency
    payload hash: a resubmit under the SAME key that only corrects a dish is a 409 conflict, never
    a silent replay of the original bill.

    Idempotency (A4 / Pitfall 7): an optional ``idempotency_key`` dedupes duplicate composite
    POSTs WITHIN a trip. A prior submit with the SAME payload replays to the SAME expense (no
    duplicate); a prior submit with a DIFFERENT payload under the same key is a 409 conflict (G1 —
    ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH``). The fast path is a pre-check; concurrent double-submits
    are made correct by reserving the ``(trip, key)`` row INSIDE the atomic write — the loser hits
    the ``unique(trip, key)`` constraint, the whole transaction rolls back (no orphan duplicate
    expense ever commits), and the winner is replayed.

    Returns:
        tuple[dict, bool]: ``(result, created)`` — ``result`` is ``{expense, breakdown, balances}``;
        ``created`` is ``True`` for a fresh create, ``False`` for a replay.

    Raises:
        DomainValidationError: propagated from the engine on invalid arithmetic (-> 400); or
            ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`` on a same-key/different-payload resubmit (-> 409).
    """
    # Ф6 — on a CREATE the two absences mean the same thing: a row that does not exist yet has no
    # booking to preserve, so «I said nothing» and «there is none» are one state. Normalised here,
    # ABOVE the hash, so the idempotency digest of a bookingless create is byte-identical to what
    # every pre-existing key was reserved under (a live key must keep replaying across this
    # deploy). ``edit_expense`` is where the distinction is real and it keeps the sentinel.
    if booking is BOOKING_UNSTATED:
        booking = None

    # The stable hash of THIS request's logical payload — used to detect key reuse (G1) on replay
    # and stored on reserve. Computed once whether or not a key is present (cheap; ignored if no key).
    payload_hash = _idempotency_payload_hash(
        category=category,
        date=date,
        total=total,
        participations=participations,
        alcohol=alcohol,
        payments=payments,
        personal_items=personal_items,
        title=title,
        booking=booking,
    )

    # Fast-path replay: a prior submit with this key (scoped to THIS trip — T-03-08) returns the
    # SAME expense without doing any work (or 409s on a payload mismatch).
    replay = _idempotency_replay(trip, idempotency_key, payload_hash)
    if replay is not None:
        return replay, False

    try:
        result = _create_expense_atomic(
            trip=trip,
            actor=actor,
            category=category,
            date=date,
            total=total,
            title=title,
            participations=participations,
            alcohol=alcohol,
            payments=payments,
            personal_items=personal_items,
            booking=booking,
            idempotency_key=idempotency_key,
            payload_hash=payload_hash,
        )
        return result, True
    except _IdempotencyRace:
        # A concurrent submit won the (trip, key) race; the duplicate write rolled back. Replay
        # the winner (it is now committed by the racing transaction). Guard the committed-visibility
        # assumption (IN-02): if the winner's row is somehow not yet visible, surface a 409 conflict
        # rather than returning a malformed None body.
        replay = _idempotency_replay(trip, idempotency_key, payload_hash)
        if replay is None:
            raise DomainValidationError(
                IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
                "concurrent submit for this Idempotency-Key could not be replayed; please retry.",
            )
        return replay, False


@transaction.atomic
def _create_expense_atomic(
    *,
    trip,
    actor,
    category,
    date,
    total,
    title,
    participations,
    alcohol,
    payments,
    personal_items,
    booking,
    idempotency_key,
    payload_hash,
):
    """The atomic body of ``create_expense`` (one ``transaction.atomic()``):

    1. Capture the overlay snapshot (CC-23 freeze).
    2. Persist ``Expense`` + ``Payment[]`` + ``Participation[]`` + ``AlcoholLine[]`` +
       ``PersonalItem[]`` (+ the optional Ф6 ``Booking``). The person/payer/category ids arrive
       already validated same-trip by the Plan-03 serializer.
    3. Build the DTO and call ``compute_expense_breakdown`` — THIS VALIDATES the arithmetic
       (Sigma payments != total, alcohol with no drinker, no participants, negative total, ...)
       and raises ``DomainValidationError``, which rolls back the step-2 inserts. (persist-then-
       validate is INTENTIONAL under ``atomic()`` — a rejection persists NOTHING.)
    4. Write the create audit (create is not accountable -> no reason required).
    5. Reserve the idempotency ``(trip, key)`` row; a racing duplicate raises ``_IdempotencyRace``
       (rolling back this whole transaction so no orphan duplicate commits).
    6. Return the standard ``{expense, breakdown, balances}`` shape.
    """
    # 1. Freeze the overlay AS-OF creation (CC-23).
    snapshot = _capture_overlay_snapshot(trip)

    # 2. Persist the parent + child rows.
    expense = Expense.objects.create(
        trip=trip,
        category=category,
        date=date,
        total=total,
        title=title,
        overlay_snapshot=snapshot,
        created_by=actor,
    )
    for pay in payments:
        Payment.objects.create(
            expense=expense,
            trip=trip,
            payer_id=pay["payer"],
            amount=pay["amount"],
            paid_on=pay.get("paid_on"),
            # WHO filed the row, as distinct from whose money it was (finding 8).
            recorded_by=actor,
        )
    for part in participations:
        Participation.objects.create(
            expense=expense,
            trip=trip,
            person_id=part["person"],
            ate=part.get("ate", True),
            drank=part.get("drank", False),
        )
    for line in alcohol:
        AlcoholLine.objects.create(
            expense=expense,
            trip=trip,
            kind=line["kind"],
            unit_price=line["unit_price"],
            qty=line["qty"],
        )
    # Ф2 — the dish rows, persisted alongside the three sibling children and BEFORE the engine
    # call: persist-then-validate under atomic() is the established pattern here, so an engine
    # rejection (PERSONAL_ITEM_NOT_POSITIVE / PERSONAL_ITEM_UNKNOWN_PERSON / PERSONAL_EXCEEDS_TOTAL)
    # rolls these back with everything else and persists NOTHING. ``title`` is stored but never
    # reaches the engine (D1).
    for item in personal_items:
        PersonalItem.objects.create(
            expense=expense,
            trip=trip,
            person_id=item["person"],
            title=item.get("title", ""),
            amount=item["amount"],
        )

    # 2b. Ф6 — the optional booking overlay. AFTER the payments, because the overpay guard compares
    #     the full price against the total those payments make up.
    exponent = _exponent_for(trip)
    _apply_booking(expense, booking, exponent)

    # 3. Validate via the engine (raises DomainValidationError -> rolls back the atomic block).
    e = _build_expense_input(expense, exponent)
    compute_expense_breakdown(e, _overlay_from_snapshot(snapshot))

    # 4. Append-only create audit (create is not an accountable action — no reason required).
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=expense,
        before=None,
        after=serialize_snapshot(expense),
        reason="",
    )

    # 5. Reserve the idempotency key + payload hash (raises _IdempotencyRace on a concurrent dup).
    _idempotency_reserve(trip, idempotency_key, expense, payload_hash)

    return serialize_expense_result(expense)


# --------------------------------------------------------------------------- #
# Edit (audited = version history) + soft-delete + restore (EXP-04 / AUDIT-01/02).
# --------------------------------------------------------------------------- #
def _serialize_children(expense) -> dict:
    """Capture an expense's child composition (payments/participations/alcohol/dishes) for audit.

    ``serialize_snapshot`` only walks the PARENT's concrete fields, so without this an edit that
    changes ONLY the split (who ate/drank, the payment breakdown, alcohol lines) while leaving
    ``total`` unchanged would leave a before/after audit that is identical and destroys the prior
    split with no recoverable trace (EXP-2). Embedding the children in the before/after JSON makes
    a historical who-owed-whom split reconstructable from the append-only log. Money as exact
    decimal strings (CC-38); ids as ints — all jsonb-safe on sqlite-fast and Postgres alike.

    ``personal_items`` (Ф2) is here for EXACTLY that reason: a dish is the one child that can move
    a large amount of money without touching ``total``, ``participations`` or ``payments`` — an
    edit that only re-prices Юля's dish leaves every other field byte-identical. Omitted, such an
    edit would write an identical before/after and irrecoverably destroy the prior split. It is
    the same regression this function exists to prevent, reachable through a new door.
    """
    return {
        "payments": [
            {
                "payer_id": p.payer_id,
                "amount": str(p.amount),
                "paid_on": str(p.paid_on) if p.paid_on else None,
                # Finding 8 — the row's author rides in the snapshot too, so an edit that
                # re-stamps ``recorded_by`` onto the editor leaves the PREVIOUS author recoverable
                # from the append-only log. Without it the re-stamp would be a silent overwrite of
                # an accountability fact, which is the one thing this function exists to prevent.
                "recorded_by_id": p.recorded_by_id,
            }
            for p in expense.payments.all().order_by("id")
        ],
        "participations": [
            {"person_id": p.person_id, "ate": p.ate, "drank": p.drank}
            for p in expense.participations.all().order_by("id")
        ],
        "alcohol_lines": [
            {"kind": a.kind, "unit_price": str(a.unit_price), "qty": str(a.qty)}
            for a in expense.alcohol_lines.all().order_by("id")
        ],
        "personal_items": [
            {"person_id": i.person_id, "title": i.title, "amount": str(i.amount)}
            for i in expense.personal_items.all().order_by("id")
        ],
        # Ф6 — the booking overlay is a detail row of the expense in exactly the sense this
        # function already means: an edit that only changes the price, the deadline, the address or
        # the deposit leaves the Expense row untouched, and without this the audit's before/after
        # would be identical and the previous booking unrecoverable. NULL for an ordinary bill.
        "booking": _booking_snapshot(booking_of(expense)),
    }


@transaction.atomic
def edit_expense(
    *,
    expense,
    actor,
    reason,
    category,
    date,
    total,
    participations,
    alcohol,
    payments,
    personal_items=(),
    title="",
    booking=BOOKING_UNSTATED,
):
    """In-place update of an expense + its child rows in one atomic txn, audited before/after.

    The audit log IS the version history (CC-26 — no append-only expense versioning):

    1. capture ``before`` snapshot;
    2. update parent fields + EXTEND (never re-capture) the overlay snapshot — every pair the
       bill already recorded is permanent, and only a person it has never named is resolved
       as-of now (CC-23; see ``_extend_overlay_snapshot`` for the failure that taught us);
    3. delete-and-recreate the child rows (children are detail rows, not independently audited —
       the parent before/after IS the version record). ``personal_items`` (Ф2) is a FULL replace
       like every sibling: the composite edit is a whole-payload replace, so an omitted key means
       "this bill has no dishes", never "leave the dishes alone". Dropping the delete would leave
       an orphan dish on EVERY edit (silently inflating one person's share); dropping the recreate
       would silently discard the dishes the client just sent. The Ф6 booking is the ONE child
       updated in place rather than replaced, because it carries lifecycle state an edit must not
       reset — and the ONE child whose OMISSION is not read as «this bill has none»: it defaults to
       ``BOOKING_UNSTATED``, not ``None``, so a caller that never mentions the booking cannot
       delete a deposit by saying nothing. See ``_apply_booking``;
    4. re-validate via the engine (a rejection rolls back the whole edit);
    5. write the ``action="edit"`` audit (accountable -> actor + non-blank reason required, else
       ``AUDIT_ACTOR_REASON_REQUIRED`` from ``write_audit``);
    6. return the standard ``{expense, breakdown, balances}`` shape.

    Raises:
        DomainValidationError: ``AUDIT_ACTOR_REASON_REQUIRED`` on a blank reason; or propagated
            from the engine on invalid arithmetic.
    """
    before = serialize_snapshot(expense)
    # EXP-2: capture the PRIOR child composition (still live here, before the hard-replace below)
    # so the append-only audit can reconstruct a split-only edit that left the parent unchanged.
    before["_children"] = _serialize_children(expense)

    # 2. Update parent. The overlay snapshot is EXTENDED, never re-captured — see
    #    ``_extend_overlay_snapshot``: an edit may name someone the bill never named before, but
    #    it may not re-resolve the people it already recorded through today's graph (CC-23).
    expense.category = category
    expense.date = date
    expense.total = total
    expense.title = title
    expense.overlay_snapshot = _extend_overlay_snapshot(
        expense,
        {pay["payer"] for pay in payments}
        | {part["person"] for part in participations}
        | {item["person"] for item in personal_items},
    )
    expense.save(update_fields=["category", "date", "total", "title", "overlay_snapshot"])

    # 3. Hard-replace child rows (the parent audit before/after is the version history).
    expense.payments.all().delete()
    expense.participations.all().delete()
    expense.alcohol_lines.all().delete()
    expense.personal_items.all().delete()  # Ф2 — MUST precede the recreate below (orphan guard).
    for pay in payments:
        Payment.objects.create(
            expense=expense,
            trip=expense.trip,
            payer_id=pay["payer"],
            amount=pay["amount"],
            paid_on=pay.get("paid_on"),
            # The EDITOR, not the original author: this row is what the editor just asserted, and
            # the previous authors survive in the edit's own audit ``_children`` snapshot.
            recorded_by=actor,
        )
    for part in participations:
        Participation.objects.create(
            expense=expense,
            trip=expense.trip,
            person_id=part["person"],
            ate=part.get("ate", True),
            drank=part.get("drank", False),
        )
    for line in alcohol:
        AlcoholLine.objects.create(
            expense=expense,
            trip=expense.trip,
            kind=line["kind"],
            unit_price=line["unit_price"],
            qty=line["qty"],
        )
    # Ф2 — recreate the dish rows from the new payload (the delete above already cleared the old
    # ones). Persist-then-validate: an engine rejection at step 4 rolls the whole replace back.
    for item in personal_items:
        PersonalItem.objects.create(
            expense=expense,
            trip=expense.trip,
            person_id=item["person"],
            title=item.get("title", ""),
            amount=item["amount"],
        )

    # 3b. The child rows were just hard-replaced, so the request's prefetched copies of them are
    #     stale — and step 4 feeds exactly those rows to the engine (see forget_cached_children).
    forget_cached_children(expense)

    # 3c. Ф6 — the booking overlay, updated in place (or removed when the payload drops it).
    exponent = _exponent_for(expense.trip)
    _apply_booking(expense, booking, exponent)

    # 4. Re-validate via the engine (rejections roll back the edit).
    e = _build_expense_input(expense, exponent)
    compute_expense_breakdown(e, _overlay_from_snapshot(expense.overlay_snapshot))

    # 5. Accountable edit audit (blank reason -> AUDIT_ACTOR_REASON_REQUIRED from write_audit).
    after = serialize_snapshot(expense)
    after["_children"] = _serialize_children(expense)  # EXP-2: new split composition
    write_audit(
        trip=expense.trip,
        actor=actor,
        action="edit",
        target=expense,
        before=before,
        after=after,
        reason=reason,
    )

    return serialize_expense_result(expense)


def _may_hide_from_feed(expense, actor) -> bool:
    """May ``actor`` make ``expense`` vanish from the group's feed, rather than tombstone it?

    Decision D3 authorised ONE narrow thing: a record the AUTHOR un-did seconds after writing it
    («отменено сразу после записи»). Two conditions, both required:

    * ``actor`` IS the author (``expense.created_by``). Any other trip member deleting your bill
      is an ordinary accountable deletion — the group gets to see the struck-through row and the
      restore button;
    * the expense was created within :data:`UNDO_HIDE_WINDOW`. An "undo" of a week-old bill is
      not an undo.

    WHY THIS IS A SECURITY GUARD, NOT A NICETY. Before D3, the worst a member could do to
    somebody else's expense left a visible tombstone with a restore button. That tombstone IS how
    CLAUDE.md's "soft-delete only, with actor + reason" becomes tamper-EVIDENT in practice: the
    audit log is append-only, but ``apps.audit`` has no serializers/views/urls, so no client can
    read it. An unrestricted hide would therefore let any member erase any expense from every
    surface any client can see — a tamper-evidence regression wearing a feature's clothes.

    A caller who asks for a hide it may not have STILL GETS ITS DELETE (see ``disable_expense``):
    the flag is ignored, not rejected. A 400 here would abort the delete and leave the expense
    ACTIVE on the ledger — punishing the user for a permission question about presentation.
    """
    actor_id = getattr(actor, "id", None)
    if actor_id is None or expense.created_by_id != actor_id:
        return False
    created_at = expense.created_at
    if created_at is None:  # unsaved/auto_now_add not yet populated — cannot be a fresh undo.
        return False
    return timezone.now() - created_at <= UNDO_HIDE_WINDOW


@transaction.atomic
def disable_expense(*, expense, actor, reason, hide_from_feed=False):
    """Soft-delete an expense via the Phase-2 ``disable`` primitive (contributes 0 to balances).

    GUARDS re-disable first (CC-71): an already-disabled expense raises
    ``DomainValidationError(ALREADY_DISABLED)`` (the view maps it to 409) — ``disable()`` itself
    does NOT guard. Otherwise delegates to ``disable(expense, actor=, reason=)`` (flips status +
    writes the disable audit atomically; a blank reason raises ``REASON_REQUIRED``). Returns the
    disabled expense.

    ``hide_from_feed`` (Ф2 §9, decision D3) additionally drops the row out of the history feed.
    It exists for ONE caller: the write toast's «Отменить», which un-does a record a second
    after it was written — such a row is noise, not history. It is OPT-IN and defaults False,
    so an ORDINARY delete is completely unchanged: its tombstone keeps appearing in the feed,
    struck through, with its restore button (``ExpenseViewSet.get_queryset`` uses
    ``all_objects`` for ``list`` exactly so it can). ONLY the ``list`` action filters it out.

    THE FLAG IS AUTHORISED HERE, NOT AT THE VIEW. ``destroy`` is guarded only by
    ``IsAuthenticated + IsTripMember``, so the request may come from ANY member about ANY
    expense — the narrow thing D3 authorised (the author's own seconds-old record) has to be
    re-established server-side. ``_may_hide_from_feed`` does that: author-only, inside
    :data:`UNDO_HIDE_WINDOW`. An unauthorised request is DOWNGRADED, never refused — the caller
    gets an ordinary visible soft-delete instead of a 400 that would leave the expense ACTIVE.

    THE AUDIT TRACE IS UNTOUCHED BY THE HIDE. The flag is written AFTER ``disable()``, and that
    ordering is deliberate: an undo's audit row is then identical in shape to any other
    soft-delete's — same ``action="disable"``, same actor, same before/after snapshots taken
    around the status flip, same required non-blank reason (here the client's system string
    «отменено сразу после записи» — there is no reason ENUM; the reason has always been
    free text). ``hidden_from_feed`` is presentation-only, moves no money, and is deliberately
    NOT separately audited: the accountable event — who deleted what and why — is already in
    the append-only log. Setting the flag BEFORE ``disable()`` would instead make the
    before-snapshot claim the row was already hidden when it was not.

    A blank reason still raises ``REASON_REQUIRED`` inside ``disable()`` before anything is
    written, so a reasonless "undo" hides nothing and disables nothing — the call rolls back.
    The hide rides inside this function's SAME transaction, so a row is never left
    disabled-but-still-visible (or hidden-but-still-active) on a mid-flight failure.

    CONCURRENCY (WR-05, parity with ``detach_receipt``): the check-then-act guard is wrapped in one
    ``transaction.atomic`` and re-reads the row ``select_for_update()`` so two concurrent DELETEs
    cannot both pass the guard and write a duplicate disable audit row (a no-op lock on sqlite-fast,
    correct on the Postgres target). The re-read uses ``all_objects`` because a disabled row is
    invisible to the default manager; membership scoping was already enforced by the view's lookup.
    """
    locked = Expense.all_objects.select_for_update().get(pk=expense.pk)
    if locked.status == locked.Status.DISABLED:
        raise DomainValidationError(
            ALREADY_DISABLED,
            "expense is already disabled.",
        )
    disabled = disable(locked, actor=actor, reason=reason)
    # AUTHORISATION, not shape: the flag is honoured ONLY for the author's own fresh record
    # (``_may_hide_from_feed``). A member hiding somebody else's week-old bill would erase it
    # from every readable surface — the tamper-evidence regression D3 never authorised. An
    # unauthorised flag is IGNORED, so the delete still lands as an ordinary visible tombstone.
    if hide_from_feed and _may_hide_from_feed(locked, actor):
        disabled.hidden_from_feed = True
        disabled.save(update_fields=["hidden_from_feed"])
    return disabled


@transaction.atomic
def restore_expense(*, expense, actor, reason):
    """Re-enable a disabled expense + write an ``action="enable"`` audit (no enable primitive
    exists — Pitfall 9; the service implements it).

    GUARDS restore-of-active (CC-71): an expense that is not currently disabled raises
    ``DomainValidationError(NOT_DISABLED)`` (guarded no-op). Otherwise, inside one atomic txn,
    flips ``status`` back to active and writes the accountable enable audit (non-blank reason
    required). Returns the restored expense.

    A RESTORE UN-HIDES (decision D3). If the expense was hidden from the feed by a toast
    undo, ``hidden_from_feed`` is cleared in the SAME save as the status flip, so the enable
    audit's before/after snapshots record the un-hide exactly. Without this an
    undone-then-restored expense would be ACTIVE — moving real money in every balance — while
    being invisible in the feed, with no UI that could ever bring it back: a ghost row nobody
    can question. An expense that was never hidden is untouched (the field is not even in
    ``update_fields``).

    A RESTORE BRINGS BACK THE PEOPLE IT CHARGES. ``assert_person_not_in_ledger`` counts ACTIVE
    expenses only, so a participant of a DELETED expense may be pruned from the roster — which is
    what keeps the roster fixable after a mistaken entry. Restoring that expense makes its shares
    real again, and a share charged to a pruned person is unpayable: the balances name a bare id,
    ``SettlementSerializer`` rejects it, and the edit form silently drops it. So every name the
    restored expense still uses is re-activated in THIS transaction, each with its own ``enable``
    audit row — see ``_revive_named_persons`` for who exactly, and why revival rather than refusing
    the restore.

    A RESTORE UN-CANCELS A REFUNDED BOOKING (Ф6), and it is the ONLY thing that can. «Отменить
    бронь · Вернули» does not write a reversing row — it takes the money out of the balances by
    SOFT-DELETING the expense (see ``cancel_booking``), so the soft-delete IS the refund. Undo the
    soft-delete without undoing the cancellation and the row asserts both halves at once: the card
    says «отменено · вернули €60» while the balances again charge everybody their share of it, and
    neither «Внести остаток» nor «Отменить» can reach the booking any more (both 409 BOOKING_CLOSED
    on a cancelled row) — an ACTIVE ledger row moving real money with no way back to a coherent
    state. So the booking returns to the status its payments imply (``paid`` when nothing is left
    to pay, ``booked`` otherwise) and its outcome is cleared, inside THIS transaction and inside
    THIS audit entry — ``_apply_booking``'s docstring already names restore as the un-cancel path.

    ``burned`` is deliberately NOT undone. A burnt booking leaves its expense ACTIVE (the loss is
    real and stays split), so a soft-delete of one is an ORDINARY deletion that happened to land on
    a cancelled row — undoing it says nothing about whether the money came back. Only the outcome
    whose cancellation performed the delete is reversed by undoing the delete.

    CONCURRENCY (WR-05, parity with ``disable_expense``): the check-then-act guard re-reads the
    row ``all_objects.select_for_update()`` INSIDE the atomic block, so two concurrent restores
    cannot both pass the ``status == DISABLED`` guard and write a duplicate ``enable`` audit row
    (the loser re-reads ACTIVE -> ``NOT_DISABLED`` 409). A no-op lock on sqlite-fast; correct on
    the Postgres target. The re-read uses ``all_objects`` because a disabled row is invisible to
    the default manager; membership scoping was already enforced by the view's lookup. The booking
    is re-read ``select_for_update`` too, for the same reason ``_locked_booking`` does it.
    """
    locked = Expense.all_objects.select_for_update().get(pk=expense.pk)
    if locked.status != locked.Status.DISABLED:
        raise DomainValidationError(
            NOT_DISABLED,
            "only a disabled expense can be restored.",
        )
    # ``_booking_before``, not ``serialize_snapshot``: the un-cancel below lives in the CHILD rows,
    # and a snapshot of the parent alone would record "nothing changed" for it (the same reasoning
    # ``_audit_booking_edit`` is factored out for).
    before = _booking_before(locked)
    locked.status = locked.Status.ACTIVE
    update_fields = ["status"]
    if locked.hidden_from_feed:
        # A restored expense must be visible in the feed again — see the docstring: an
        # ACTIVE row that moves money and cannot be seen is unauditable by the group.
        locked.hidden_from_feed = False
        update_fields.append("hidden_from_feed")
    locked.save(update_fields=update_fields)
    # A RESTORE BRINGS BACK THE NAMES IT CHARGES (see ``_revive_named_persons``). The roster guard
    # lets a name be pruned while only a tombstone uses it; this is the other half of that bargain,
    # and without it the restored expense charges an id no roster resolves, no transfer can pay and
    # no edit can keep.
    _revive_named_persons(locked, actor=actor)
    _reopen_refunded_booking(locked)
    after = serialize_snapshot(locked)
    after["_children"] = _serialize_children(locked)
    write_audit(
        trip=locked.trip,
        actor=actor,
        action="enable",
        target=locked,
        before=before,
        after=after,
        reason=reason,
    )
    return locked


#: The audit reason recorded for a participant brought back by a restore. The user is not asked for
#: one — they asked to restore the EXPENSE, and this is what restoring it entails.
_PERSON_REVIVED_REASON = "Участник возвращён вместе с восстановленным расходом"


def _person_ids_named_by(expense) -> set:
    """Every person id the expense's own rows refer to: participants, payers, dish owners, holder.

    ``all_objects`` on the children: ``disable_expense`` never cascades to them, so they are all
    'active' anyway — but this function's whole job is to be exhaustive about names, and it must
    not depend on that.
    """
    named = set(
        Participation.all_objects.filter(expense=expense).values_list("person_id", flat=True)
    )
    named |= set(Payment.all_objects.filter(expense=expense).values_list("payer_id", flat=True))
    named |= set(
        PersonalItem.all_objects.filter(expense=expense).values_list("person_id", flat=True)
    )
    booking = Booking.objects.filter(expense=expense).first()
    if booking is not None and booking.deposit_holder_id is not None:
        named.add(booking.deposit_holder_id)
    return named


def _revive_named_persons(expense, *, actor):
    """Bring back into the roster every pruned person the expense being restored still names.

    THE INVARIANT: no ACTIVE row may name a person the roster does not have. ``assert_person_not_
    in_ledger`` enforces it from the removal end — it refuses to prune a name any ACTIVE expense
    uses — and deliberately allows pruning a name only a TOMBSTONE uses, because otherwise one
    mistaken expense, corrected by deleting it, would pin its people in the roster for good. A
    restore is the exact moment a tombstone stops being one, so it is where the other half of the
    invariant lives: the names come back with the money.

    Why revival rather than refusing the restore. Both close the hole; only this one leaves the
    group able to undo a mistake. Refusing would strand the expense forever (person ids are not
    re-creatable — a re-added participant is a NEW id that no frozen snapshot names), and it would
    punish the user for a deletion order they had no reason to think mattered. Restoring already
    un-hides a feed-hidden row for exactly this shape of reason: an ACTIVE row that moves money and
    cannot be seen (or cannot be named) is unauditable by the group.

    WHO COMES BACK: the people the rows name, PLUS the payer each of them rolls up onto in this
    expense's FROZEN overlay snapshot — the balance rows are keyed by the resolved PAYER, so a
    pruned payer is a phantom in the balances even when every participant is present — PLUS the
    live ``settled_by`` of anyone revived, so a revived dependent never points at a name the roster
    lacks (the overlay is single-level, so one expansion is exhaustive). Nobody else: a person
    pruned for unrelated reasons stays pruned.

    Each revival is its own append-only ``enable`` audit row with the acting user, mirroring the
    ``disable`` row that pruned them, so the trail reads «убрали Олю» / «вернули Олю» in one voice.
    Runs inside ``restore_expense``'s transaction — a failure anywhere rolls the whole restore back.
    """
    named = _person_ids_named_by(expense)
    overlay = {pid: payer for pid, payer in expense.overlay_snapshot}
    named |= {overlay[pid] for pid in named if pid in overlay}
    return _revive_pruned_persons(expense.trip, named, actor=actor)


def _revive_pruned_persons(trip, named, *, actor):
    """Re-activate every PRUNED person in ``named``, plus the payer each of them settles through.

    THE ONE RULE, FOR BOTH LEDGER ENTITIES: no ACTIVE row may name a person the roster does not
    have. ``restore_expense`` has enforced it since f809680; ``restore_settlement`` did not, and a
    transfer is exactly as capable of naming a pruned person as an expense is —
    ``assert_person_not_in_ledger`` counts ACTIVE settlements only (the default manager), so a
    soft-deleted transfer releases its people by design, and restoring it has to take them back.
    Two restores answering that question differently would be two rules, and the second one would
    be the one nobody remembered to write.

    ``settled_by`` IS EXPANDED, one level (the overlay forbids chains), so a revived dependent
    never points at a name the roster lacks. The expense caller adds its own frozen-overlay
    wallets before calling in — those are an EXPENSE's names, and a transfer has none: it is
    payer-to-payer by construction.

    Each revival is its own append-only ``enable`` audit row with the acting user, mirroring the
    ``disable`` that pruned them. Runs inside the caller's transaction — a failure anywhere rolls
    the whole restore back. Returns the people actually brought back (possibly empty).
    """
    # ``trip=`` on every lookup: the ids come from the restored row's own columns, so they are this
    # trip's by construction — the filter is the belt to that braces, and trip isolation is not a
    # place to rely on construction.
    named = {pid for pid in named if pid is not None}
    if not named:
        return []
    pruned = list(
        Person.all_objects.filter(
            trip=trip, pk__in=named, status=Person.Status.DISABLED
        ).order_by("id")
    )
    named |= {p.settled_by_id for p in pruned if p.settled_by_id is not None}

    revived = []
    for person in Person.all_objects.filter(
        trip=trip, pk__in=named, status=Person.Status.DISABLED
    ).order_by("id"):
        before = serialize_snapshot(person)
        person.status = Person.Status.ACTIVE
        person.save(update_fields=["status"])
        write_audit(
            trip=trip,
            actor=actor,
            action="enable",
            target=person,
            before=before,
            after=serialize_snapshot(person),
            reason=_PERSON_REVIVED_REASON,
        )
        revived.append(person)
    return revived


def _reopen_refunded_booking(expense):
    """Undo a ``cancelled/refunded`` booking on an expense that has just been restored.

    Called ONLY from ``restore_expense`` and only after the status flip — see its docstring for why
    the refund and the soft-delete are one act, and why ``burned`` is left alone.

    The reopened status is DERIVED from the payments (``remaining == 0`` -> ``paid``), never
    remembered: a cancellation may have been preceded by a «Внести остаток», and guessing ``booked``
    would resurrect a fully-paid booking as one that still owes €0. This is the same derivation
    ``_apply_booking`` and ``settle_booking`` use, for the same reason — one rule, three call sites.

    Returns the reopened booking, or ``None`` when there was nothing to reopen.
    """
    booking = Booking.objects.select_for_update().filter(expense=expense).first()
    if (
        booking is None
        or booking.status != Booking.STATUS_CANCELLED
        or booking.cancel_outcome != Booking.OUTCOME_REFUNDED
    ):
        return None
    exponent = _exponent_for(expense.trip)
    remaining = remaining_minor(
        to_minor(booking.full_price, exponent), to_minor(expense.total, exponent)
    )
    booking.status = Booking.STATUS_PAID if remaining == 0 else Booking.STATUS_BOOKED
    booking.cancel_outcome = ""
    booking.save(update_fields=["status", "cancel_outcome"])
    # The reverse OneToOne is memoised, and the very next reader is the audit's "after" snapshot.
    forget_cached_children(expense)
    return booking


# --------------------------------------------------------------------------- #
# Settlement lifecycle (SETTLE-01/02) — create + soft-delete + restore (Plan 04 Task 1).
#
# A Settlement is a direct payer->payer transfer; it has NO engine input — it is folded into
# ``compute_trip_balances`` post-engine (the A2 sign convention already lives there). So these
# functions are PURELY the persistence + audit lifecycle (mirroring the expense lifecycle
# above); the balance maths is unchanged. ``compute_trip_balances`` iterates
# ``trip.settlements.all()`` (the default ``objects`` manager = ACTIVE only), so a disabled
# settlement automatically contributes 0 — disable_settlement needs no extra balance work.
# --------------------------------------------------------------------------- #
def create_settlement(
    *, trip, actor, from_payer, to_payer, amount, date, idempotency_key=None
):
    """Persist a Settlement ("from_payer paid to_payer amount") + a create audit, atomically.

    ``from_payer``/``to_payer`` arrive validated same-trip (and distinct) by
    ``SettlementSerializer`` — the CR-01 cross-trip guard (T-03-18). The recorded transfer reduces
    the from_payer<->to_payer balance edge on the next recompute-on-read (the A2 fold in
    ``compute_trip_balances``).

    IDEMPOTENCY (review finding 41). A settlement is the most literal money row in the app —
    «Игорь отдал Ане €120» — and it had NO dedupe: two identical POSTs (double tap, retry after a
    timeout) recorded the transfer twice and quietly halved a real debt. It now takes the same
    optional ``Idempotency-Key`` the composite expense create takes, and answers the same three
    ways. Unlike every other deduped path, its replayable target is NOT an expense, which is why
    :class:`IdempotencyKey` grew a second, nullable ``settlement`` FK.

    Returns:
        tuple[Settlement, bool]: ``(settlement, created)`` — ``created`` is ``True`` for a fresh
        transfer (the view answers 201) and ``False`` for an idempotent replay (200, same row).

    Raises:
        DomainValidationError: ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`` (-> 409) when the key was
            already used for a different transfer, or maps to a since-deleted one.
    """
    payload_hash = _settlement_payload_hash(
        from_payer=from_payer, to_payer=to_payer, amount=amount, date=date
    )
    replay = _settlement_replay(trip, idempotency_key, payload_hash)
    if replay is not None:
        return replay, False

    try:
        return (
            _create_settlement_atomic(
                trip=trip,
                actor=actor,
                from_payer=from_payer,
                to_payer=to_payer,
                amount=amount,
                date=date,
                idempotency_key=idempotency_key,
                payload_hash=payload_hash,
            ),
            True,
        )
    except _IdempotencyRace:
        # A concurrent identical POST won the (trip, key) race; this transaction (settlement +
        # audit) rolled back whole, so the transfer was recorded exactly once. Replay the winner —
        # with the same IN-02 visibility guard ``create_expense`` carries.
        replay = _settlement_replay(trip, idempotency_key, payload_hash)
        if replay is None:
            raise DomainValidationError(
                IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
                "concurrent submit for this Idempotency-Key could not be replayed; please retry.",
            )
        return replay, False


def _settlement_replay(trip, idempotency_key, payload_hash):
    """Replay the prior Settlement for ``(trip, idempotency_key)``, or ``None`` if there is none.

    The settlement-shaped twin of ``_idempotency_replay`` — same contract, same three answers, and
    the same refusal to echo a tombstone: a key whose settlement has since been SOFT-DELETED gets
    a 409 rather than a 200 claiming the transfer stands. (``select_related`` bypasses the
    ACTIVE-only manager, so the disabled row IS loaded and IS caught here.)
    """
    existing = _idempotency_matched_row(trip, idempotency_key, payload_hash)
    if existing is None:
        return None
    if existing.settlement is None:
        # Unreachable while every path hashes its own ``kind``; a 409 beats an AttributeError 500.
        raise DomainValidationError(
            IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
            "this Idempotency-Key was already used for a different kind of request.",
        )
    if existing.settlement.status == existing.settlement.Status.DISABLED:
        raise DomainValidationError(
            IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
            "this Idempotency-Key maps to a settlement that has since been deleted; "
            "use a new key to re-create it.",
        )
    return existing.settlement


@transaction.atomic
def _create_settlement_atomic(
    *, trip, actor, from_payer, to_payer, amount, date, idempotency_key, payload_hash
):
    """The atomic body of :func:`create_settlement`: persist + audit + reserve the key.

    The reservation is last and INSIDE the transaction, so a racing duplicate rolls the settlement
    and its audit row back together (Pitfall 7 — no orphan second transfer ever commits).
    """
    settlement = Settlement.objects.create(
        trip=trip,
        from_payer=from_payer,
        to_payer=to_payer,
        amount=amount,
        date=date,
        created_by=actor,
    )
    # Append-only create audit (create is not an accountable action — no reason required).
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=settlement,
        before=None,
        after=serialize_snapshot(settlement),
        reason="",
    )
    _idempotency_reserve(
        trip, idempotency_key, None, payload_hash, settlement=settlement
    )
    return settlement


@transaction.atomic
def disable_settlement(*, settlement, actor, reason):
    """Soft-delete a Settlement via the Phase-2 ``disable`` primitive (contributes 0 to balances).

    GUARDS re-disable first (CC-71, mirroring ``disable_expense``): an already-disabled
    settlement raises ``DomainValidationError(ALREADY_DISABLED)`` (the view maps it to 409) —
    ``disable()`` itself does NOT guard. Otherwise delegates to ``disable(...)`` (flips status +
    writes the disable audit atomically; a blank reason raises ``REASON_REQUIRED``). The settlement
    fold in ``compute_trip_balances`` iterates ACTIVE settlements only, so a disabled one drops
    out of balances automatically (the previously-cleared edge re-opens — CC-67). Returns the
    disabled settlement.

    CONCURRENCY (WR-05, parity with ``detach_receipt``/``disable_expense``): the check-then-act
    guard is wrapped in one ``transaction.atomic`` and re-reads the row ``select_for_update()`` so
    two concurrent DELETEs cannot both pass the guard and write a duplicate disable audit row (a
    no-op lock on sqlite-fast, correct on the Postgres target). The re-read uses ``all_objects``
    because a disabled row is invisible to the default manager; membership scoping was already
    enforced by the view's lookup.
    """
    locked = Settlement.all_objects.select_for_update().get(pk=settlement.pk)
    if locked.status == locked.Status.DISABLED:
        raise DomainValidationError(
            ALREADY_DISABLED,
            "settlement is already disabled.",
        )
    return disable(locked, actor=actor, reason=reason)


@transaction.atomic
def restore_settlement(*, settlement, actor, reason):
    """Re-enable a disabled Settlement + write an ``action="enable"`` audit (parallels
    ``restore_expense`` — Open Question 3 recommends create+soft-delete+restore for parity).

    GUARDS restore-of-active (CC-71): a settlement that is not currently disabled raises
    ``DomainValidationError(NOT_DISABLED)`` (guarded no-op). Otherwise, inside one atomic txn,
    flips ``status`` back to active and writes the accountable enable audit (non-blank reason
    required). Returns the restored settlement.

    A RESTORE BRINGS BACK THE PEOPLE IT PAYS (review-3 finding 10) — the same bargain
    ``restore_expense`` strikes, and for the same reason. ``assert_person_not_in_ledger`` counts
    ACTIVE settlements only, so while this transfer was a tombstone either of its two payers could
    be pruned from the roster; that narrowing is deliberate (a mistaken transfer, corrected by
    deleting it, must not pin its people for good). Re-activating the row without re-activating the
    names is the other half of that bargain left undone, and the damage is identical to the expense
    case: the balances print a bare id, ``SettlementSerializer`` validates against the ACTIVE roster
    so the transfer that would clear the debt is a 400, and no screen can name who owes what. So
    both payers come back, each with its own ``enable`` audit row, inside THIS transaction —
    ``_revive_pruned_persons`` is the shared rule, not a second copy of it.

    CONCURRENCY (WR-05, parity with ``disable_settlement``): the check-then-act guard re-reads
    the row ``all_objects.select_for_update()`` INSIDE the atomic block so two concurrent restores
    cannot both pass the guard and write a duplicate ``enable`` audit (the loser re-reads ACTIVE
    -> ``NOT_DISABLED`` 409). A no-op lock on sqlite-fast; correct on the Postgres target.
    """
    locked = Settlement.all_objects.select_for_update().get(pk=settlement.pk)
    if locked.status != locked.Status.DISABLED:
        raise DomainValidationError(
            NOT_DISABLED,
            "only a disabled settlement can be restored.",
        )
    before = serialize_snapshot(locked)
    locked.status = locked.Status.ACTIVE
    locked.save(update_fields=["status"])
    # The names the revived transfer moves money between — see the docstring.
    _revive_pruned_persons(
        locked.trip, {locked.from_payer_id, locked.to_payer_id}, actor=actor
    )
    after = serialize_snapshot(locked)
    write_audit(
        trip=locked.trip,
        actor=actor,
        action="enable",
        target=locked,
        before=before,
        after=after,
        reason=reason,
    )
    return locked


# --------------------------------------------------------------------------- #
# Receipt photos (RCPT-01) — the authoritative image gate + atomic attach + detach.
#
# This is where RCPT-01's security core lives ("thin views -> fat services"): the upload gate
# is single-sourced HERE so it is fully testable and cannot be bypassed by a future caller.
# ``sanitize_image`` runs the locked order size -> verify -> sniff -> bomb-guard -> EXIF-strip
# (04-RESEARCH Pattern 2); ``attach_receipt`` persists + audits atomically (mirroring
# ``create_settlement``); ``detach_receipt`` soft-deletes via the Phase-2 ``disable`` primitive
# (mirroring ``disable_settlement``). Receipts carry NO money and import NO engine module — only
# ``domain.errors.DomainValidationError`` (the shared seam) + PIL (domain purity preserved,
# .importlinter Contract 2).
# --------------------------------------------------------------------------- #
def sanitize_image(uploaded_file):
    """THE authoritative server-side image gate for an uploaded receipt (RCPT-01 security core).

    The ORDER below IS the security contract (04-RESEARCH Pattern 2) — do NOT reorder:

    1. **Size cap FIRST** (cheapest, before any decode): ``uploaded_file.size > MAX_RECEIPT_BYTES``
       -> ``RECEIPT_TOO_LARGE`` (a DoS guard — never decode a hostile multi-GB upload; T-04-06).
    2. **verify()**: ``Image.open(BytesIO(raw)).verify()`` proves the bytes are a real, decodable
       image; a non-image / truncated / bomb payload raises ``UnidentifiedImageError`` / ``OSError``
       / ``DecompressionBombError`` -> ``RECEIPT_INVALID_IMAGE``. verify() CONSUMES the stream
       (Pitfall 1), so the image is unusable afterwards — we MUST re-open from ``raw`` next.
    3. **Re-open + sniff**: ``Image.open(BytesIO(raw)).format`` is the format Pillow ACTUALLY parsed
       from the bytes — THIS is the content sniff. Matched against ``ALLOWED_RECEIPT_FORMATS``;
       anything else (e.g. GIF) -> ``RECEIPT_UNSUPPORTED_FORMAT``. The client filename / content
       type is NEVER consulted (T-04-05 — content-type spoof / polyglot defense).
    4. **Force decode (bomb guard)**: ``im.load()`` forces the full pixel decode so Pillow's
       ``MAX_IMAGE_PIXELS`` fires ``DecompressionBombError`` on a tiny-file/huge-pixel bomb
       -> ``RECEIPT_INVALID_IMAGE`` (T-04-06).
    5. **EXIF/GPS strip**: re-encode the decoded pixels passing NO metadata argument — Pillow drops
       all metadata when none is passed explicitly (Pitfall 4; the deprecated pixel-copy strip idiom
       is NOT used — it was removed in Pillow 14). Only these fresh, metadata-free bytes are ever
       stored (T-04-07 — no original retention, neutralizes any polyglot payload).

    Returns:
        tuple[bytes, str]: ``(clean_bytes, fmt)`` — the re-encoded EXIF-stripped bytes and the
        sniffed (allowlisted) format, so ``attach_receipt`` can pick a correct extension WITHOUT
        trusting the client filename.

    Raises:
        DomainValidationError: ``RECEIPT_TOO_LARGE`` / ``RECEIPT_INVALID_IMAGE`` /
            ``RECEIPT_UNSUPPORTED_FORMAT`` — each a stable code the global handler maps to 400.
    """
    # 1. Size cap FIRST (cheapest) — bound the byte side before decoding anything (T-04-06).
    if uploaded_file.size > MAX_RECEIPT_BYTES:
        raise DomainValidationError(RECEIPT_TOO_LARGE, "file exceeds 10 MB")

    raw = uploaded_file.read()

    # 2. verify() proves it is a real decodable image; it leaves the image UNUSABLE (Pitfall 1).
    try:
        Image.open(io.BytesIO(raw)).verify()
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(RECEIPT_INVALID_IMAGE, "not a decodable image") from exc

    # 3. Re-open (verify() consumed the stream) + sniff the DECODED format against the allowlist.
    #    ``im.format`` is what Pillow PARSED — the content sniff; never the filename/Content-Type.
    im = Image.open(io.BytesIO(raw))
    if im.format not in ALLOWED_RECEIPT_FORMATS:
        raise DomainValidationError(
            RECEIPT_UNSUPPORTED_FORMAT, f"format {im.format} not allowed"
        )

    # 3b. PIXEL cap, from the header, BEFORE any decode. The byte cap in step 1 does not bound
    #     this at all: a flat-colour PNG compresses by three orders of magnitude, so a 518 KB
    #     upload can carry ~500 MB of pixels. Relying on Pillow's own bomb guard is not enough
    #     either — it only RAISES above 2x MAX_IMAGE_PIXELS and merely WARNS between 1x and 2x,
    #     decoding the whole thing on the way. On the installed Pillow that leaves a ~179
    #     megapixel window wide open, which is a memory-exhaustion DoS on a €6/mo VPS shared with
    #     Postgres. Reading ``im.size`` costs nothing: the header is already parsed.
    width, height = im.size
    if width * height > MAX_RECEIPT_PIXELS:
        raise DomainValidationError(
            RECEIPT_INVALID_IMAGE,
            f"image is {width}x{height}; receipts are capped at {MAX_RECEIPT_PIXELS} pixels",
        )

    # 4. Force a full decode — now bounded by the check above; Pillow's own bomb error is kept as
    #    a backstop for anything that lies about its dimensions in the header.
    try:
        im.load()
    except (OSError, Image.DecompressionBombError) as exc:
        raise DomainValidationError(RECEIPT_INVALID_IMAGE, "image failed to decode") from exc

    # 5. EXIF/GPS strip — re-encode the decoded pixels and pass NO metadata argument, so Pillow
    #    drops all EXIF/GPS (Pitfall 4 — metadata only survives a re-save when explicitly passed).
    #    The re-encode is WRAPPED in the same RECEIPT_INVALID_IMAGE guard (WR-04): re-saving in the
    #    SOURCE format without mode normalization is fragile — a source mode the target encoder
    #    cannot emit (e.g. an RGBA/P/CMYK image in a format/encoder combination that rejects it)
    #    raises OSError/ValueError/KeyError HERE. Unwrapped, that surfaced as an unhandled 500 +
    #    stack-trace leak (the T-03-01 class) instead of a clean 400. We first normalize any mode
    #    outside ("RGB", "L") to RGB (which also strips alpha/ICC consistently, reinforcing the
    #    metadata-strip guarantee), then re-encode under the guard.
    save_format = im.format  # keep the original (allowlisted) format
    try:
        if im.mode not in ("RGB", "L"):
            im = im.convert("RGB")
        out = io.BytesIO()
        im.save(out, format=save_format)  # fresh, metadata-free bytes (T-04-07)
    except (OSError, ValueError, KeyError) as exc:
        raise DomainValidationError(
            RECEIPT_INVALID_IMAGE, "image could not be re-encoded"
        ) from exc
    return out.getvalue(), save_format


def attach_receipt(*, expense, actor, uploaded_file):
    """Persist a sanitized receipt + a create audit, atomically (mirrors ``create_settlement``).

    Runs the authoritative gate (``sanitize_image``) FIRST — a rejection raises ``before`` any
    persist, so a hostile upload never writes a row. The stored file uses a SERVER-generated name
    derived from the SNIFFED format (never the client filename — T-04-08 path-traversal defense);
    ``FileField.upload_to`` + the storage's ``get_valid_name`` finalize the actual storage key.
    Writes an append-only ``action="create"`` audit (create is not an accountable action — empty
    reason, exactly like ``create_settlement``). Returns the persisted ``ReceiptPhoto``.

    ATOMICITY — DB *and* the stored file (CR-01 / EXPENSES-SERVICES-5): ``ReceiptPhoto.objects.create(file=...)``
    has TWO side effects — the storage backend writes the bytes to disk, AND the DB row is inserted —
    but a filesystem write is NOT part of the DB transaction. The DB write + audit run inside an
    EXPLICIT ``with transaction.atomic()`` that is itself wrapped by the outer ``try`` — so the
    block's COMMIT (Django runs it on ``with`` exit) is also inside the guarded region. If ANYTHING
    raises — ``write_audit`` IntegrityError, the row INSERT, OR a commit-time failure (a dropped
    connection between INSERT and COMMIT, a deferred-constraint error) — the DB row + audit roll
    back AND the captured storage key is ``storage.delete``-d before re-raising, so the failure
    leaves NEITHER a row NOR a file (closing the commit-time orphan window the old decorator-only
    structure left open). The success path is unchanged: the file and row commit together.

    Raises:
        DomainValidationError: from ``sanitize_image`` (``RECEIPT_*`` -> 400) on a bad upload.
    """
    # Run the gate (size -> verify -> sniff -> bomb -> EXIF-strip); a rejection raises here —
    # BEFORE any byte is written, so a hostile upload never even reaches storage.
    clean_bytes, fmt = sanitize_image(uploaded_file)

    # Server-generated name from the sniffed format — the client filename never becomes the key.
    ext = fmt.lower()  # jpeg / png / webp
    content = ContentFile(clean_bytes, name=f"receipt.{ext}")

    receipt = None
    stored_name = None
    try:
        # The DB row + audit (and therefore the COMMIT, on ``with`` exit) all live inside this
        # atomic block, which is enclosed by the outer try — so a commit-time failure is caught.
        with transaction.atomic():
            # This single call writes the bytes to storage AND inserts the row. Capture the FINAL
            # storage key (``upload_to`` + the storage's ``get_valid_name`` finalize it) so we can
            # delete the file if anything below rolls the transaction back (the filesystem does
            # not roll back with the DB).
            receipt = ReceiptPhoto.objects.create(
                expense=expense, uploaded_by=actor, file=content
            )
            stored_name = receipt.file.name
            # Append-only create audit (create is not accountable — no reason, like create_settlement).
            write_audit(
                trip=expense.trip,
                actor=actor,
                action="create",
                target=receipt,
                before=None,
                after=serialize_snapshot(receipt),
                reason="",
            )
        return receipt
    except Exception:
        # On ANY failure (including a commit-time error raised on ``with`` exit) the DB row + audit
        # roll back, but the written bytes would survive as an orphan (CR-01). Delete the just-
        # written file before re-raising so the failure leaves NOTHING behind. ``stored_name`` is
        # only set once the file was actually written, so a pre-write failure has nothing to clean.
        # ``storage.delete`` is idempotent (a no-op if the name is already gone).
        if stored_name and receipt is not None:
            receipt.file.storage.delete(stored_name)
        raise


@transaction.atomic
def detach_receipt(*, receipt, actor, reason):
    """Soft-delete a receipt via the Phase-2 ``disable`` primitive (mirrors ``disable_settlement``).

    GUARDS re-detach first (CC-71): an already-disabled receipt raises
    ``DomainValidationError(ALREADY_DISABLED)`` (the view maps it to 409) — ``disable()`` itself
    does NOT guard. Otherwise delegates to ``disable(receipt, actor=, reason=)`` (flips status ->
    disabled + writes the append-only disable audit atomically; a blank reason raises
    ``REASON_REQUIRED``). Because ``disable()`` calls ``_trip_of(receipt)`` which reads
    ``receipt.trip``, the 04-01 ``trip`` property is what makes this work unchanged. Returns the
    disabled receipt.

    CONCURRENCY (WR-05): the guard is a check-then-act, so it is wrapped in one ``transaction.atomic``
    and re-reads the row ``select_for_update()`` (a row lock) so two concurrent DELETEs cannot both
    pass the ``status == DISABLED`` guard and both call ``disable`` — which would re-flip an
    already-disabled row and write a SECOND, spurious disable audit entry (a duplicate accountability
    record for one logical detach, and a bypass of the 409 contract). The lock serializes them: the
    loser re-reads ``disabled`` and gets the ``ALREADY_DISABLED`` 409. The re-read uses ``all_objects``
    (the unscoped base manager) because a disabled row is invisible to the default ``objects`` manager;
    membership scoping was already enforced by the view's ``all_objects`` lookup. ``select_for_update``
    is a no-op on sqlite-fast (dev/test) but correct on the Postgres production target.
    """
    locked = ReceiptPhoto.all_objects.select_for_update().get(pk=receipt.pk)
    if locked.status == locked.Status.DISABLED:
        raise DomainValidationError(
            ALREADY_DISABLED,
            "receipt is already disabled.",
        )
    return disable(locked, actor=actor, reason=reason)


# --------------------------------------------------------------------------- #
# Guided trip-setup (TRIP-02) — Plan 04 Task 3.
#
# ONE atomic call that configures a brand-new trip: the trip + its owner Membership (reusing the
# Phase-2 create_trip primitive — never reimplemented), the participant Persons (managed /
# login-less — MEMBER-01) with the payer overlay wired (validated via the Phase-2 validate_overlay
# — same-trip + single-level, no chains), and the three default categories (only Food
# supports_alcohol). Any overlay violation raises OVERLAY_INVALID and rolls the WHOLE setup back
# (the @transaction.atomic guarantee).
#
# CR-03 (consent/authz): guided setup creates ONLY managed Persons — it does NOT accept a raw
# ``user`` id to account-link a registered user. Doing so let any authenticated requester silently
# inject an arbitrary existing account as a member of a trip they own (an unsolicited-membership
# abuse vector for a public product) and 500'd on a non-existent id (FK IntegrityError, T-03-01).
# Linking a registered user to a trip (MEMBER-02) is a SEPARATE, consented account-linking step
# (the documented invite/link-token flow), never a side effect of trip creation by a third party.
# --------------------------------------------------------------------------- #

#: The four default categories seeded per trip, as ``(name, supports_alcohol, kind)``.
#:
#: Only Food supports the alcohol sub-split path (Runtime State line 474 / Pitfall 4 —
#: supports_alcohol drives ExpenseInput.is_food). Ф6 adds the second axis: «Экскурсия» is a
#: ``booking`` (a deposit now, the rest later) and «Жильё» is a ``stay`` (a booking that also has
#: dates, an address and a refundable deposit). Existing trips are brought to this same shape by
#: ``trips/migrations/0006_seed_housing_category.py`` — the two lists have to stay in step, which is
#: why that migration names both changes explicitly rather than re-running this tuple.
_DEFAULT_CATEGORIES = (
    ("Еда", True, Category.KIND_PLAIN),
    ("Магазин", False, Category.KIND_PLAIN),
    ("Экскурсия", False, Category.KIND_BOOKING),
    ("Жильё", False, Category.KIND_STAY),
)


@transaction.atomic
def setup_trip(*, actor, name, currency, participants):
    """Atomically create a fully-configured trip from a guided-setup payload (TRIP-02).

    ``participants`` is a list of dicts ``{display_name, settled_by_index?}`` (already
    shape-validated by ``TripSetupSerializer``). Steps, all inside one ``transaction.atomic()`` so
    an invalid overlay rolls EVERYTHING back (no half-configured trip ever commits):

    1. ``create_trip`` — the Phase-2 atomic trip + owner Membership primitive (never reimplemented).
    2. First pass: create each managed (login-less) ``Person`` (MEMBER-01 — guided setup does NOT
       account-link registered users, CR-03); remember the created rows by input index.
    3. Second pass: wire the payer overlay — for each participant with a ``settled_by_index``, set
       ``person.settled_by`` to the indexed person and run ``validate_overlay`` (the same-trip +
       single-level acyclic guard — a chain/cross-trip ref raises ``OVERLAY_INVALID`` -> 400 and
       rolls the whole setup back).
    4. Seed the four default categories (only Food ``supports_alcohol``; «Экскурсия» is a
       ``booking`` and «Жильё» a ``stay`` — the Ф6 entry shapes).
    5. Write the create audit for the trip.
    6. Return ``{trip, persons, categories}`` (ids + flat fields) for the 201 body.

    Raises:
        DomainValidationError: ``OVERLAY_INVALID`` from ``validate_overlay`` on a bad overlay
            (chain / cross-trip / self-pointer) — rolls back the entire setup.
    """
    # 1. Atomic trip + owner Membership (Phase-2 primitive).
    trip = create_trip(name=name, created_by=actor, currency=currency)

    # 2. First pass — create the managed Persons, indexed by their position in the input list.
    #    No ``user`` FK: guided setup never account-links a registered user (CR-03 consent guard).
    persons: list[Person] = []
    for spec in participants:
        person = Person.objects.create(
            trip=trip,
            display_name=spec["display_name"],
        )
        persons.append(person)

    # 3a. Second pass — wire ALL overlay links FIRST. No invited-user Membership here (CR-03):
    #     member-adding for a REGISTERED user is a separate consented account-linking step.
    for idx, spec in enumerate(participants):
        settled_by_index = spec.get("settled_by_index")
        if settled_by_index is not None:
            person = persons[idx]
            person.settled_by = persons[settled_by_index]
            person.save(update_fields=["settled_by"])

    # 3b. THEN validate every person against the NOW-COMPLETE graph (TRIP-3). Validating inline in
    #     the wiring loop above was ORDER-DEPENDENT: a forward reference to a not-yet-wired payer
    #     (e.g. p1->p2, p2->p0 in input order) saw p2 still self-settling and passed, committing a
    #     2-level chain that the single-level engine mis-resolves. Validating after all links are
    #     wired makes chain/cross-trip detection independent of participant ordering; a violation
    #     raises OVERLAY_INVALID -> 400 and rolls the WHOLE setup back (the @transaction.atomic).
    for person in persons:
        validate_overlay(person)

    # 4. Seed the four default categories (only Food supports the alcohol sub-split; Экскурсия
    #    and Жильё carry the Ф6 booking/stay entry shapes).
    categories: list[Category] = [
        Category.objects.create(
            trip=trip, name=cat_name, supports_alcohol=supports_alcohol, kind=kind
        )
        for cat_name, supports_alcohol, kind in _DEFAULT_CATEGORIES
    ]

    # 5. Append-only create audit for the trip (create is not accountable — no reason required).
    write_audit(
        trip=trip,
        actor=actor,
        action="create",
        target=trip,
        before=None,
        after=serialize_snapshot(trip),
        reason="",
    )

    # 6. Flat result for the 201 body.
    return {
        "trip": {"id": trip.id, "name": trip.name, "currency": trip.currency, "status": trip.status},
        "persons": [
            {
                "id": p.id,
                "display_name": p.display_name,
                "user": p.user_id,
                "settled_by": p.settled_by_id,
            }
            for p in persons
        ],
        "categories": [
            {
                "id": c.id,
                "name": c.name,
                "supports_alcohol": c.supports_alcohol,
                "kind": c.kind,
            }
            for c in categories
        ],
    }


# --------------------------------------------------------------------------- #
# Idempotency (A4 / Pitfall 7) — replay a duplicate composite POST to the SAME expense.
# --------------------------------------------------------------------------- #
def _idempotency_payload_hash(
    *,
    category,
    date,
    total,
    participations,
    alcohol,
    payments,
    personal_items=(),
    title="",
    booking=None,
) -> str:
    """Stable sha256-hex of the LOGICAL composite payload (G1) — deterministic ordering.

    Two requests with the SAME logical content hash IDENTICALLY regardless of dict/list ordering
    on the wire: rows are sorted by their natural key (participations by person_id, payments by
    payer_id, alcohol by its tuple, personal items by (person, amount, title)) and every
    ``Decimal`` is stringified (so ``30`` and ``30.00`` that both parse to ``Decimal("30.00")``
    via the serializer hash the same, while a genuinely different amount differs). ``date`` is
    rendered ISO. ``category`` is reduced to its id. The canonical structure is JSON-serialized
    with ``sort_keys=True`` + no whitespace, then hashed.

    This is the value stored on reserve and compared on replay: a same-key/same-payload resubmit
    replays the original; a same-key/DIFFERENT-payload resubmit is a key-reuse conflict (409).
    """
    category_id = category.id if hasattr(category, "id") else category
    canonical = {
        "category": category_id,
        "date": str(date),
        "total": str(total),
        # UX-08's title is persisted, so it is part of the logical request and belongs in the
        # hash. Left out, a same-key resubmit that corrects only the name matched the stored hash,
        # replayed the ORIGINAL expense and reported success — and the screen keeps the key alive
        # across a failed attempt, so that is the normal retry path, not a contrived one. The user
        # fixes the name, the app says «Расход добавлен», and the name is unchanged.
        "title": (title or "").strip(),
        "participations": sorted(
            (
                {
                    "person": p["person"],
                    "ate": bool(p.get("ate", True)),
                    "drank": bool(p.get("drank", False)),
                }
                for p in participations
            ),
            key=lambda r: r["person"],
        ),
        "alcohol": sorted(
            (
                {"kind": a["kind"], "unit_price": str(a["unit_price"]), "qty": str(a["qty"])}
                for a in alcohol
            ),
            key=lambda r: (r["kind"], r["unit_price"], r["qty"]),
        ),
        "payments": sorted(
            ({"payer": pay["payer"], "amount": str(pay["amount"])} for pay in payments),
            key=lambda r: (r["payer"], r["amount"]),
        ),
        # Ф2 — dishes are part of the LOGICAL request (they are persisted, they move money, and
        # they change the split), so they belong in the hash for exactly the reason ``title``
        # does above — and with a sharper edge. Left out, a same-key resubmit that only corrects a
        # dish (the wrong person, the wrong price) matches the stored hash, replays the ORIGINAL
        # expense and reports success: the screen keeps the key alive across a failed attempt, so
        # "fix the dish and retry" is the NORMAL path, not a contrived one. The user corrects the
        # €24.40, the app says «Расход добавлен», and the bill is unchanged. ``title`` is included
        # too — it is stored, so two payloads differing only in a dish label are genuinely
        # different requests, and a 409 (rotate the key) is the honest answer either way.
        "personal_items": sorted(
            (
                {
                    "person": i["person"],
                    "title": (i.get("title") or "").strip(),
                    "amount": str(i["amount"]),
                }
                for i in personal_items
            ),
            key=lambda r: (r["person"], r["amount"], r["title"]),
        ),
        # Ф6 — the booking block is persisted, so it is part of the logical request for exactly the
        # reason the title is (see the note above): a retry that corrects only the full price, the
        # deadline or the address would otherwise match the stored hash, replay the ORIGINAL
        # booking and report success over unchanged data. Every value is stringified so the blob is
        # json-serializable at all (a ``Decimal`` is not) — the stringify NORMALISES NOTHING:
        # ``str(Decimal("240")) == "240"`` and ``str(Decimal("240.00")) == "240.00"`` are two
        # different strings and two different hashes. What makes «240» and «240.00» hash alike is
        # the DRF ``DecimalField``, which quantizes every incoming amount to the field's
        # ``decimal_places`` before the service ever sees it. A caller that reaches this module
        # around DRF (``seed_qa_trip``, the shopping checkout, a future bot) must quantize its own
        # amounts, or the same money sent twice can hash to two different requests. The keys are
        # fixed rather than taken from the dict so a serializer default that starts being sent (or
        # stops) cannot change the hash of an unchanged request.
        "booking": None
        if not booking
        else {
            "full_price": str(booking.get("full_price")),
            "due_date": str(booking.get("due_date")) if booking.get("due_date") else None,
            "check_in": str(booking.get("check_in")) if booking.get("check_in") else None,
            "check_out": str(booking.get("check_out")) if booking.get("check_out") else None,
            "address": (booking.get("address") or "").strip(),
            "listing_url": (booking.get("listing_url") or "").strip(),
            "deposit_amount": (
                str(booking["deposit_amount"])
                if booking.get("deposit_amount") is not None
                else None
            ),
            "deposit_holder": booking.get("deposit_holder"),
        },
    }
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _settle_booking_payload_hash(*, expense, amount, payer, paid_on):
    """Stable sha256 of the logical ``booking/settle`` request (the same contract as G1 above).

    ``kind`` is hashed in FIRST, and every other deduped write path does the same, so a key sent
    to two different endpoints can never hash-collide into a replay of the wrong shape — the
    payload hashes differ, and the second endpoint answers 409 «rotate the key» rather than
    handing back an object the caller never asked for.

    The expense id is part of the payload because the key is scoped to the TRIP, not to the route:
    the same key aimed at a different booking is a different request, and must not replay the
    first one.

    AMOUNTS ARE STRINGIFIED TO BE JSON-SERIALIZABLE, NOT TO BE NORMALISED — this docstring used to
    claim the latter, and it is simply false: ``str(Decimal("50"))`` is ``"50"`` and
    ``str(Decimal("50.00"))`` is ``"50.00"``, two strings and two hashes. «50» and «50.00» hash
    alike only because the DRF ``DecimalField`` quantizes the input to the field's
    ``decimal_places`` before this function is reached. The service layer is called from outside
    DRF as well (``seed_qa_trip``, the shopping checkout, a future bot), and such a caller passing
    an unquantized ``Decimal`` gets a hash that does not match the same money sent again — a retry
    that writes a second payment instead of replaying the first. Quantize at the boundary.
    """
    canonical = {
        "kind": "booking.settle",
        "expense": expense.pk,
        "amount": str(amount),
        "payer": payer.pk,
        "paid_on": str(paid_on) if paid_on else None,
    }
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _settlement_payload_hash(*, from_payer, to_payer, amount, date):
    """Stable sha256 of the logical ``POST /api/settlements/`` request (see the notes on ``kind``
    AND on stringified amounts in :func:`_settle_booking_payload_hash` — both apply here verbatim).
    """
    canonical = {
        "kind": "settlement.create",
        "from_payer": from_payer.pk,
        "to_payer": to_payer.pk,
        "amount": str(amount),
        "date": str(date),
    }
    blob = json.dumps(canonical, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _idempotency_lookup(trip, idempotency_key):
    """Return the stored ``IdempotencyKey`` row for ``(trip, key)`` (scoped to THIS trip — T-03-08),
    or ``None`` when there is no key or no prior submit.
    """
    if not idempotency_key:
        return None
    return (
        IdempotencyKey.objects.filter(trip=trip, key=idempotency_key)
        .select_related("expense", "settlement")
        .first()
    )


def _idempotency_matched_row(trip, idempotency_key, payload_hash):
    """Return the prior ``(trip, key)`` row IF this resubmit is the same logical request.

    The one rule every deduped write path shares, in one place: no key or no prior row -> ``None``
    (do the work); a prior row whose stored hash DIFFERS -> ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH``
    (409 — the key was reused for a different request, including a different ENDPOINT, since each
    path hashes its own ``kind``); otherwise the row, for the caller to replay in its own shape.
    """
    existing = _idempotency_lookup(trip, idempotency_key)
    if existing is None:
        return None
    if existing.payload_hash != payload_hash:
        raise DomainValidationError(
            IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
            "this Idempotency-Key was already used for a different request payload.",
        )
    return existing


def _idempotency_replay(trip, idempotency_key, payload_hash):
    """Replay the prior expense for ``(trip, idempotency_key)``, or ``None`` if none exists.

    Compares ``payload_hash`` to the stored hash: an IDENTICAL payload replays to the SAME expense
    (re-serialized — no duplicate created; balances are still recomputed live, only the expense
    identity is deduped). A DIFFERENT payload under the same key raises
    ``DomainValidationError(IDEMPOTENCY_KEY_PAYLOAD_MISMATCH)`` -> 409 (the key was reused for a
    different request — G1). Returns ``None`` when there is no prior row for this key.
    """
    existing = _idempotency_matched_row(trip, idempotency_key, payload_hash)
    if existing is None:
        return None
    # EXPENSES-SERVICES-3: ``select_related("expense")`` bypasses the ACTIVE-only manager, so the
    # linked expense is loaded even when it has since been SOFT-DELETED. Echoing that tombstone as
    # a 200 would tell the client "your re-submit succeeded" while the expense contributes nothing
    # to the ledger. Surface a 409 instead (same code/handler path as a payload mismatch): the key
    # now maps to a deleted expense and must be rotated to re-create it.
    if existing.expense is None:
        # Unreachable while every path hashes its own ``kind`` (a settlement key cannot match an
        # expense payload hash), and kept so that a future path which forgets to answers 409
        # rather than raising AttributeError into a 500.
        raise DomainValidationError(
            IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
            "this Idempotency-Key was already used for a different kind of request.",
        )
    if existing.expense.status == existing.expense.Status.DISABLED:
        raise DomainValidationError(
            IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
            "this Idempotency-Key maps to an expense that has since been deleted; "
            "use a new key to re-create it.",
        )
    return serialize_expense_result(existing.expense)


def _idempotency_reserve(
    trip, idempotency_key, expense, payload_hash, *, settlement=None
):
    """Reserve the ``(trip, key) -> (target, payload_hash)`` row; raise ``_IdempotencyRace`` on a race.

    Exactly ONE of ``expense``/``settlement`` is the target (the model's ``ck_idempotency_one_
    target`` CHECK is the backstop if a future caller forgets).

    The ``unique(trip, key)`` constraint serializes concurrent double-submits (Pitfall 7). The
    insert runs in a NESTED ``atomic()`` savepoint so that a constraint ``IntegrityError`` only
    marks that savepoint for rollback (leaving the outer transaction connection usable on
    Postgres). On a conflict we raise ``_IdempotencyRace``, which propagates out of the CALLER's
    ``transaction.atomic()`` — rolling back the just-written duplicate (expense + children +
    audit, or Payment + moved total + audit, or settlement + audit) so NO orphan duplicate ever
    commits — and the caller replays the winner. The ``payload_hash`` is stored so a later
    same-key resubmit can detect a payload mismatch (G1).
    """
    if not idempotency_key:
        return
    try:
        with transaction.atomic():
            IdempotencyKey.objects.create(
                trip=trip,
                key=idempotency_key,
                expense=expense,
                settlement=settlement,
                payload_hash=payload_hash,
            )
    except IntegrityError as exc:
        raise _IdempotencyRace from exc


def assert_alcohol_flag_removable(category):
    """Raise ``CATEGORY_ALCOHOL_LOCKED`` if ``category`` already has expenses filed under it.

    Guards the ONE category edit that is not safe after the fact — see the code's comment above for
    why. Counts TOMBSTONED expenses too (``all_objects``): a soft-deleted expense can be restored,
    and it would come back mis-split. Turning the flag ON is always safe (an expense with no
    alcohol lines resolves a 0 alcohol component either way), so only the OFF direction calls this.

    Lives here rather than in ``apps.trips.services`` beside its sibling category guards because it
    is the only one that has to look at the ledger, and ``trips`` must not import ``expenses``.
    """
    if Expense.all_objects.filter(category=category).exists():
        raise DomainValidationError(
            CATEGORY_ALCOHOL_LOCKED,
            "Expenses are already filed under this category, so its alcohol setting can no "
            "longer be turned off — create a new category instead.",
        )


def _is_an_overlay_payer_of_an_active_expense(person) -> bool:
    """Is ``person`` the WALLET some active bill rolls a dependent's share onto?

    THE FIFTH NAME, and the only one the balances are literally keyed by. A payer node can carry a
    bill it never ate and never paid for: the frozen overlay resolves a dependent's share onto them
    (that is the whole point of «Оплата через»). ``PAYER_HAS_DEPENDENTS`` in ``trips.views``
    protects only the LIVE graph, so the sequence «перевели Галю с Жени на Толю» leaves Женя with
    no dependents, no participations and no payments — and a €30 balance named by nothing but a
    snapshot that is now permanent by design (``_extend_overlay_snapshot``). Pruning him printed a
    bare id in the balances and made that debt unpayable, which is the exact harm the rest of this
    guard exists to prevent, reached through a fifth door.

    THE SNAPSHOT NAMING THEM IS NOT ENOUGH — the DEPENDENT MUST BE ON THE BILL. ``_capture_overlay_
    snapshot`` freezes the whole trip's overlay onto every expense, not just the part that expense
    uses, so «this snapshot mentions you» would pin the payer of any dependent as soon as the trip
    had a single bill, even one neither of them touched. The balance only exists if the dependent
    ate, paid or had a dish on THAT bill, so that is what is asked.

    Read in PYTHON rather than as a jsonb query: the column is a list of 2-int arrays and the
    project's two backends (sqlite-fast for tests, Postgres for the target) disagree about how to
    index into it, so a portable SQL predicate would be a per-backend branch here. A trip's active
    expenses are tens of rows, and this runs once per roster removal.
    """
    for expense_id, snapshot in Expense.objects.filter(trip=person.trip).values_list(
        "id", "overlay_snapshot"
    ):
        dependents = {pid for pid, payer_id in snapshot if payer_id == person.id}
        if not dependents:
            continue
        if (
            Participation.objects.filter(
                expense_id=expense_id, person_id__in=dependents
            ).exists()
            or Payment.objects.filter(expense_id=expense_id, payer_id__in=dependents).exists()
            or PersonalItem.objects.filter(
                expense_id=expense_id, person_id__in=dependents
            ).exists()
        ):
            return True
    return False


def assert_person_not_in_ledger(person):
    """Raise ``PERSON_IN_LEDGER`` if ``person`` still appears in any ACTIVE expense or settlement.

    The symmetric guard to ``assert_alcohol_flag_removable``: both refuse a roster edit that would
    silently rewrite recorded money. Removing someone who is only in the roster is free and stays
    free — this only blocks removing someone the ledger still refers to.

    Counts overlay wallets (see the helper above), participations, payments, settlements (either
    direction) and DEPOSITS. ACTIVE only,
    deliberately: a soft-deleted expense contributes nothing to any balance, and refusing on its
    account would make the roster permanently unpruneable after any correction — the same class of
    tradeoff the alcohol guard resolves the other way, and the difference is that restoring the
    expense is an explicit act with a place to put the repair, whereas a flipped alcohol flag
    silently re-splits.

    THAT REPAIR IS ``_revive_named_persons``, and without it this narrowing was a hole rather than
    a tradeoff. A restore re-activates an expense that still charges whoever was pruned meanwhile,
    and a pruned person is NOT a harmless tombstone: the read paths ship bare ids, so the balances
    print «#2 должен Жене €15.00»; ``SettlementSerializer`` validates against the ACTIVE roster, so
    the transfer that would clear that debt is a 400; and the edit form rebuilds participants from
    the ACTIVE roster, so the only reachable "fix" silently drops the share and €15 evaporate. So
    the restore brings the name back — see ``restore_expense``.

    "ACTIVE" IS THE EXPENSE'S STATUS, NOT THE CHILD ROW'S — and getting that wrong is what this
    docstring used to describe while the code did the opposite. ``Participation`` and ``Payment``
    are soft-delete models in their own right, so their default manager filters THEIR status; but
    ``disable_expense`` flips the status of the EXPENSE alone and never cascades, so every child of
    every deleted expense stayed 'active' and went on holding its people in the roster. The exact
    state the docstring promised could not happen — «внесли Олю по ошибке, расход удалили, Олю не
    убрать» — was the guaranteed one. Both filters now join through ``expense__status``.
    ``Settlement`` needs no such join: it IS the top-level row, so its own manager is the answer.

    THE FOURTH BRANCH IS THE DEPOSIT (Ф6). ``Booking.deposit_holder`` is the one reference to a
    person that carries money and appears in NONE of the other three: a deposit is not in
    ``expense.total``, not split, and not a payment — it is €200 of one named person's own cash that
    the group owes them back. Removing that person left the villa card pointing at an id the roster
    no longer resolves, and the card drops the «· у Толи» suffix ENTIRELY when the lookup fails, so
    the question «кому возвращать двести евро» simply stopped having an answer on screen.

    A RETURNED DEPOSIT HOLDS ITS HOLDER TOO, and the first version of this branch said the opposite
    («the money is back in their pocket and the ledger is done with the name»). The ledger is not
    done with it: the returned pair is FROZEN on the booking row (``_apply_booking``), so it names
    that person for as long as the expense lives — and once the name left the roster BOTH doors out
    shut. ``ExpenseWriteSerializer`` refuses an edit that carries a holder outside the active roster
    (400 «deposit holder N does not belong to this trip»), and the freeze refuses an edit that drops
    the deposit or the booking (409). The villa — usually the largest expense of the trip — could
    never be saved again: not its title, not its dates, not its price.

    THE ESCAPE HATCH IS THE SAME ONE THE OTHER THREE BRANCHES USE, and it is why this guard can
    afford to be strict: every branch is scoped to an ACTIVE expense. Delete the expense and the
    name is free; restore it and ``_revive_named_persons`` brings the name back with the money. One
    rule, stated once: NO ACTIVE ROW MAY NAME A PERSON THE ROSTER DOES NOT HAVE.
    """
    in_ledger = (
        _is_an_overlay_payer_of_an_active_expense(person)
        or Participation.objects.filter(
            person=person, expense__status=Expense.Status.ACTIVE
        ).exists()
        or Payment.objects.filter(
            payer=person, expense__status=Expense.Status.ACTIVE
        ).exists()
        or Settlement.objects.filter(from_payer=person).exists()
        or Settlement.objects.filter(to_payer=person).exists()
        or Booking.objects.filter(
            deposit_holder=person,
            expense__status=Expense.Status.ACTIVE,
        ).exists()
    )
    if in_ledger:
        raise DomainValidationError(
            PERSON_IN_LEDGER,
            "This participant already appears in recorded expenses or transfers and cannot be "
            "removed; their share would be redistributed and the balances would stop naming them.",
        )


# =========================================================================== #
# Ф6 — the booking lifecycle (Э2/Э4/Ж2).
#
# Three actions, all of them one-tap on the card and none of them asking the user for anything the
# card does not already know. Each is atomic and each leaves an append-only trail on the EXPENSE —
# that is the «след в истории правок» the brief asks for, and the expense is genuinely what changed
# (its total moved, or it stopped counting).
#
# The reason strings the two unprompted actions supply are written in Russian on purpose: they land
# in the same audit column a user-typed reason does, so a human reading the trail sees one
# consistent voice rather than an English machine line between two Russian ones.
# =========================================================================== #

#: The audit reason recorded for «Внести остаток». The user is not asked for one — the action is
#: additive, self-explanatory and reversible by editing — so the service names it precisely.
_SETTLE_REASON = "Внесён платёж по брони"

#: The audit reason recorded for «Вернули залог» (the deposit never entered the ledger, so this
#: records the FACT, not a money movement).
_DEPOSIT_RETURN_REASON = "Залог отмечен возвращённым"


def _locked_booking(expense, *, allow_paid=False):
    """Re-read the expense's booking ``select_for_update`` and assert it can still be acted on.

    The lock is what makes «Внести остаток» safe when two members tap it at once: without it both
    read ``remaining = €190``, both add a payment, and the booking ends up paid twice. The loser now
    re-reads a booking whose status is already ``paid`` and gets a clean 409 instead. A no-op on
    sqlite-fast; correct on the Postgres target (the same reasoning as ``disable_expense``).

    Raises:
        DomainValidationError: ``BOOKING_ABSENT`` when the expense is not a booking at all (a 400 —
            the expense exists and is visible, it simply has no booking), or ``BOOKING_CLOSED`` when
            it is already settled/cancelled (a 409 conflict).
    """
    booking = Booking.objects.select_for_update().filter(expense=expense).first()
    if booking is None:
        raise DomainValidationError(
            BOOKING_ABSENT, "this expense is not a booking."
        )
    open_states = {Booking.STATUS_BOOKED}
    if allow_paid:
        open_states.add(Booking.STATUS_PAID)
    if booking.status not in open_states:
        raise DomainValidationError(
            BOOKING_CLOSED,
            f"this booking is already {booking.status} and cannot be changed that way.",
        )
    return booking


def _audit_booking_edit(*, expense, actor, reason, before):
    """Write the ``action="edit"`` audit row for a booking mutation, carrying the child snapshot.

    Factored out because all three lifecycle actions need the identical shape, and because getting
    it wrong is invisible: the booking lives in ``_children``, so an audit that captured only
    ``serialize_snapshot(expense)`` would record "nothing changed" for a cancellation.
    """
    after = serialize_snapshot(expense)
    after["_children"] = _serialize_children(expense)
    write_audit(
        trip=expense.trip,
        actor=actor,
        action="edit",
        target=expense,
        before=before,
        after=after,
        reason=reason,
    )


def _booking_before(expense):
    """The before-snapshot every booking mutation captures (parent fields + the child rows)."""
    before = serialize_snapshot(expense)
    before["_children"] = _serialize_children(expense)
    return before


def settle_booking(*, expense, actor, amount, payer, paid_on=None, idempotency_key=None):
    """«Внести остаток» — record one more payment against a booking and re-split from the new total.

    IDEMPOTENCY (review finding 21). This endpoint writes real money — a :class:`Payment` row and a
    moved ``expense.total`` — and until now it had NO dedupe whatsoever: two identical POSTs (a
    double tap, a retried request after a timeout, a flaky mobile connection) booked the SAME €50
    twice and the ledger reported a payment nobody made. It now reuses the composite create's
    machinery unchanged: an optional ``Idempotency-Key``, the ``(trip, key)`` row with its
    ``unique`` constraint, and the same three answers — a first submit does the work, a resubmit
    with the SAME key and the SAME payload replays the SAME expense detail (200, no second
    Payment), and the same key with a DIFFERENT payload is a 409
    (``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH``).

    The stored key targets the EXPENSE, not the payment: the replayable result of this endpoint IS
    the recomputed expense detail (it is what a fresh call returns), so no new target column was
    needed here — see :class:`IdempotencyKey`.

    This is the whole «доли всегда от суммы payments» rule in one function: the payment is a real
    :class:`Payment` row, ``expense.total`` moves to match (the engine's ``PAYMENTS_SUM_MISMATCH``
    guard means it has no choice), and the next balance recompute divides €240 where it divided €50
    — no separate re-split code, no second source of truth.

    ANY trip member may settle, and the payer is ASKED rather than assumed: the person who put down
    the deposit is often not the one who pays the rest, and silently crediting the deposit-payer
    would move real money onto the wrong wallet.

    A PARTIAL settlement is allowed (pay €100 of the remaining €190): the booking simply stays
    «забронировано» with a smaller remainder. The status flips to ``paid`` exactly when nothing is
    left, which is why the flip is derived from ``remaining_minor`` rather than from "did the caller
    send the full amount".

    Raises:
        DomainValidationError: ``BOOKING_ABSENT`` / ``BOOKING_CLOSED`` from the lock;
            ``BOOKING_OVERPAID`` when the amount would take the payments past the full price; or
            ``IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`` on a same-key/different-payload resubmit (-> 409).
    """
    payload_hash = _settle_booking_payload_hash(
        expense=expense, amount=amount, payer=payer, paid_on=paid_on
    )
    # Fast-path replay: a prior settle under this key (scoped to THIS trip — T-03-08) returns the
    # same expense detail without touching the ledger (or 409s on a payload mismatch).
    replay = _idempotency_replay(expense.trip, idempotency_key, payload_hash)
    if replay is not None:
        return replay

    try:
        return _settle_booking_atomic(
            expense=expense,
            actor=actor,
            amount=amount,
            payer=payer,
            paid_on=paid_on,
            idempotency_key=idempotency_key,
            payload_hash=payload_hash,
        )
    except _IdempotencyRace:
        # A concurrent identical settle won the (trip, key) race; THIS transaction — Payment,
        # moved total, booking status, audit — rolled back whole, so the €50 was booked exactly
        # once. Replay the winner (mirrors ``create_expense``, including the IN-02 visibility
        # guard: an unreplayable winner is a 409, never a malformed ``None`` body).
        replay = _idempotency_replay(expense.trip, idempotency_key, payload_hash)
        if replay is None:
            raise DomainValidationError(
                IDEMPOTENCY_KEY_PAYLOAD_MISMATCH,
                "concurrent submit for this Idempotency-Key could not be replayed; please retry.",
            )
        return replay


@transaction.atomic
def _settle_booking_atomic(
    *, expense, actor, amount, payer, paid_on, idempotency_key, payload_hash
):
    """The atomic body of :func:`settle_booking` — write the payment, re-split, audit, reserve.

    The idempotency reservation is the LAST step and lives INSIDE this transaction on purpose: a
    racing duplicate hits ``unique(trip, key)``, raises ``_IdempotencyRace``, and takes the whole
    write down with it, so no orphan second Payment ever commits (Pitfall 7, exactly as
    ``_create_expense_atomic`` does it).
    """
    booking = _locked_booking(expense)
    before = _booking_before(expense)

    exponent = _exponent_for(expense.trip)
    new_total = expense.total + amount
    # The overpay guard, on the total this settlement WOULD produce (never on the amount alone —
    # €190 is fine on a €50-paid €240 booking and a €10 overshoot on a €230-paid one).
    remaining = remaining_minor(to_minor(booking.full_price, exponent), to_minor(new_total, exponent))

    # ``recorded_by`` is the CALLER; ``payer`` is whoever they named. Keeping both is the whole of
    # finding 8: this endpoint credits a wallet the caller chooses, so a row that recorded only the
    # wallet said nothing at all about who put €190 there.
    Payment.objects.create(
        expense=expense,
        trip=expense.trip,
        payer=payer,
        amount=amount,
        paid_on=paid_on,
        recorded_by=actor,
    )
    expense.total = new_total
    expense.save(update_fields=["total"])

    booking.status = Booking.STATUS_PAID if remaining == 0 else Booking.STATUS_BOOKED
    booking.save(update_fields=["status"])
    # The new Payment is invisible to the request's prefetched ``expense.payments`` until this
    # runs, and the engine call below reads exactly that relation.
    forget_cached_children(expense)

    # Re-validate through the engine — Σpayments == total again, and the new split is legal.
    # A rejection rolls the whole settlement back (the @transaction.atomic).
    compute_expense_breakdown(
        _build_expense_input(expense, exponent), _overlay_from_snapshot(expense.overlay_snapshot)
    )

    _audit_booking_edit(
        expense=expense, actor=actor, reason=f"{_SETTLE_REASON}: {amount}", before=before
    )
    _idempotency_reserve(expense.trip, idempotency_key, expense, payload_hash)
    return serialize_expense_result(expense)


@transaction.atomic
def cancel_booking(*, expense, actor, outcome, reason):
    """«Отменить бронь» — with the two outcomes that are genuinely different money.

    ``refunded`` («Вернули»): the deposit came back, so the expense must stop existing as far as
    balances are concerned. That is precisely what the project's soft-delete already does — every
    share drops to zero, the money returns to whoever fronted it, and the row stays in history with
    an actor and a reason. There is deliberately NO reversing Payment row: a negative payment would
    break ``Σpayments == total`` and put a fictional line in a ledger whose whole claim is that
    every line is real.

    ``burned`` («Сгорела»): nobody got the money back, so the loss is real and stays exactly where
    it already was — split across the people who were going, with the person who fronted it owed
    their shares through the normal balances. The expense is therefore left ACTIVE and untouched;
    the only change is the booking's status, which is what makes the feed read «Катамаран
    (отменено)» on €50.

    Both write an ``edit`` audit with the user's REQUIRED reason first, so the trail says what
    happened and why even for the refunded case, where the following soft-delete adds its own
    ``disable`` row.

    A PAID booking can be cancelled too (a fully paid excursion still gets stormed off), which is
    why the lock here allows ``paid``.
    """
    booking = _locked_booking(expense, allow_paid=True)
    before = _booking_before(expense)

    booking.status = Booking.STATUS_CANCELLED
    booking.cancel_outcome = outcome
    booking.save(update_fields=["status", "cancel_outcome"])
    forget_cached_children(expense)

    _audit_booking_edit(expense=expense, actor=actor, reason=reason, before=before)

    if outcome == Booking.OUTCOME_REFUNDED and expense.status != Expense.Status.ACTIVE:
        # Already hidden (someone deleted the expense first). The refund has nothing left to take
        # out of the balances, and re-disabling would 409 and roll the cancellation back with it.
        return serialize_expense_result(expense)
    if outcome == Booking.OUTCOME_REFUNDED:
        disable_expense(expense=expense, actor=actor, reason=reason)
        expense.refresh_from_db()

    return serialize_expense_result(expense)


@transaction.atomic
def return_deposit(*, expense, actor):
    """«Вернули» on the refundable deposit — a one-tap fact, not a money movement.

    The deposit never entered the ledger (it is not split and not part of ``expense.total`` — see
    :class:`Booking`), so marking it returned changes no balance and needs no reversing row. What it
    does change is the card: «Залог €200.00 · не делится · вернут при выезде» becomes a settled
    line, and the group stops wondering whether anyone chased it.

    Raises:
        DomainValidationError: ``BOOKING_ABSENT`` when the expense is not a booking,
            ``DEPOSIT_ABSENT`` when it records no deposit, ``DEPOSIT_ALREADY_RETURNED`` (409) on a
            double tap — a second audit row saying the same thing helps nobody read the trail.
    """
    booking = Booking.objects.select_for_update().filter(expense=expense).first()
    if booking is None:
        raise DomainValidationError(BOOKING_ABSENT, "this expense is not a booking.")
    if booking.deposit_amount is None:
        raise DomainValidationError(DEPOSIT_ABSENT, "this booking records no deposit.")
    if booking.deposit_returned_at is not None:
        raise DomainValidationError(
            DEPOSIT_ALREADY_RETURNED, "this deposit is already marked as returned."
        )

    before = _booking_before(expense)
    booking.deposit_returned_at = timezone.now()
    booking.deposit_returned_by = actor
    booking.save(update_fields=["deposit_returned_at", "deposit_returned_by"])
    forget_cached_children(expense)

    _audit_booking_edit(
        expense=expense, actor=actor, reason=_DEPOSIT_RETURN_REASON, before=before
    )
    return serialize_expense_result(expense)


# =========================================================================== #
# Ф6 — the card's discussion thread (Ж2) and its one pinned reminder.
# =========================================================================== #

#: Audit reasons for the two pin actions. A pin is audited and a plain message is NOT, deliberately:
#: the audit log is the LEDGER's tamper-evident trail, and filling it with chat would make the rows
#: that matter unfindable. A message already carries its own author and timestamp on the row, which
#: is all the accountability a comment needs. A pin is different — it puts a banner on every
#: member's balances screen on a date they did not choose — so who did that, and when, is recorded.
_PIN_REASON = "Сообщение закреплено напоминанием"
_UNPIN_REASON = "Напоминание снято"


@transaction.atomic
def post_message(*, expense, actor, text):
    """Add one message to an expense's thread. Returns the created row.

    No audit row (see ``_PIN_REASON`` above for why). The write is still atomic and still goes
    through a service rather than the view, so the trip scoping and the author are set in exactly
    one place.
    """
    return ExpenseMessage.objects.create(
        expense=expense, trip=expense.trip, author=actor, text=text.strip()
    )


@transaction.atomic
def pin_message(*, message, actor, pin_at):
    """Make ``message`` the expense's ONE active pinned reminder, shown from ``pin_at`` onwards.

    Any previously pinned message on the same expense is unpinned FIRST, in the same transaction —
    not because tidiness demands it but because the partial ``uq_expensemessage_one_active_pin``
    constraint would otherwise reject the write. The constraint is the real guarantee; this is how
    the service satisfies it.

    Re-pinning the message that is already pinned is a legal way to CHANGE the date, and it must not
    unpin-then-fail: the clearing query excludes the target row for exactly that reason.
    """
    ExpenseMessage.objects.filter(expense=message.expense, pin_at__isnull=False).exclude(
        pk=message.pk
    ).update(pin_at=None, pinned_by=None)

    before = serialize_snapshot(message)
    message.pin_at = pin_at
    message.pinned_by = actor
    message.save(update_fields=["pin_at", "pinned_by"])
    write_audit(
        trip=message.trip,
        actor=actor,
        action="edit",
        target=message,
        before=before,
        after=serialize_snapshot(message),
        reason=_PIN_REASON,
    )
    return message


@transaction.atomic
def unpin_message(*, message, actor):
    """Drop the reminder from ``message`` (the banner stops showing). A no-op if it is not pinned.

    The no-op is deliberate rather than a 409: unpinning is idempotent by nature, two members
    tapping «Открепить» is a normal race, and the second one should see the pin gone — which it is.
    """
    if message.pin_at is None:
        return message
    before = serialize_snapshot(message)
    message.pin_at = None
    message.pinned_by = None
    message.save(update_fields=["pin_at", "pinned_by"])
    write_audit(
        trip=message.trip,
        actor=actor,
        action="edit",
        target=message,
        before=before,
        after=serialize_snapshot(message),
        reason=_UNPIN_REASON,
    )
    return message


# =========================================================================== #
# Ф6 — what the balances screen has to say about bookings and pins (Э3 / Ж2).
# =========================================================================== #
def compute_trip_reminders(trip) -> dict:
    """The two things the balances screen must surface that are not balances.

    ``bookings`` — every ACTIVE expense whose booking is still «забронировано» with something left
    to pay, soonest deadline first. One of them renders as the full banner («Бронь „Катамаран“:
    остаток €190.00 до 25.08 · внесено €50 из €240 · осталось 4 дня»); several collapse into one
    line («2 брони ждут остатка — €340»), which is why ``outstanding_total`` is computed HERE: that
    collapsed line is a SUM OF MONEY, and the client is not allowed to add money together.

    ``pins`` — pinned messages whose appointed moment has arrived, so «Выезд до 15:00» shows up on
    everyone's balances on the 26th. Filtering by ``reminder_is_due`` in Python rather than as a
    ``pin_at__lte`` query keeps the "is it time?" rule in the engine, where it is tested, instead of
    splitting it between a pure function and an ORM lookup that could drift apart.

    A corrupt booking (payments beyond the price — unreachable through any guarded write) is SKIPPED
    here rather than allowed to raise. This is a trip-wide aggregate feeding a banner on the home
    screen: one bad row must not blank the reminders for the whole group. The expense's own detail
    endpoint still fails loudly on it, which is where a corruption should be noticed.
    """
    exponent = _exponent_for(trip)
    today = timezone.localdate()
    now = timezone.now()

    open_bookings = (
        Booking.objects.filter(
            expense__trip=trip,
            expense__status=Expense.Status.ACTIVE,
            status=Booking.STATUS_BOOKED,
        )
        .select_related("expense", "expense__category")
        # Soonest deadline first; the ones with no deadline at all sort last (they are not urgent,
        # they are just unfinished). ``nulls_last`` is honoured on both sqlite and Postgres.
        .order_by(models.F("due_date").asc(nulls_last=True), "expense_id")
    )

    rows = []
    outstanding_minor = 0
    for booking in open_bookings:
        expense = booking.expense
        try:
            remaining = remaining_minor(
                to_minor(booking.full_price, exponent), to_minor(expense.total, exponent)
            )
        except DomainValidationError:
            continue  # see the docstring: one corrupt row must not take the banner down
        if remaining == 0:
            continue  # nothing to chase (a status that never got flipped — harmless here)
        outstanding_minor += remaining
        rows.append(
            {
                "expense": expense.id,
                "title": expense.title,
                "category_name": expense.category.name,
                "full_price": str(booking.full_price),
                "paid": str(expense.total),
                "remaining": str(from_minor(remaining, exponent)),
                "due_date": str(booking.due_date) if booking.due_date else None,
                "days_left": days_left(booking.due_date, today) if booking.due_date else None,
            }
        )

    # Person display names for «закрепил Женя» — the pin's author is a USER, and the trip speaks in
    # participants. An author who is not a participant (rare, but possible for a trip owner who
    # never claimed a person) falls back to None and the client omits the clause.
    name_by_user = {
        person.user_id: person.display_name
        for person in trip.persons.all()
        if person.user_id is not None
    }

    pins = []
    pinned = (
        ExpenseMessage.objects.filter(
            trip=trip, pin_at__isnull=False, expense__status=Expense.Status.ACTIVE
        )
        .select_related("expense")
        .order_by("pin_at", "id")
    )
    for message in pinned:
        if not reminder_is_due(message.pin_at, now):
            continue
        pins.append(
            {
                "expense": message.expense_id,
                "expense_title": message.expense.title,
                "message": message.id,
                "text": message.text,
                "pinned_by": name_by_user.get(message.pinned_by_id),
                "pin_at": message.pin_at.isoformat(),
            }
        )

    return {
        "bookings": rows,
        "outstanding_total": str(from_minor(outstanding_minor, exponent)),
        "pins": pins,
    }


def assert_category_kind_demotable(category, new_kind):
    """Raise ``CATEGORY_KIND_LOCKED`` if dropping this category's booking/stay shape orphans data.

    The third member of the family that starts with ``assert_alcohol_flag_removable``: a category
    edit that is free in general but destructive once the ledger depends on it. Demoting «Жильё»
    to a plain category changes no stored number — but the form stops offering the price, the
    dates, the address and the deposit, and the card stops drawing the panels that show them. A
    €720 villa would read as a €216 expense with four fields of invisible data behind it.

    Only DEMOTIONS are guarded (stay -> booking -> plain). Promoting is always safe: an ordinary
    expense simply gains fields it does not use, and no existing row changes meaning.
    """
    if new_kind == category.kind:
        return
    demoting = (category.supports_booking and new_kind == Category.KIND_PLAIN) or (
        category.kind == Category.KIND_STAY and new_kind != Category.KIND_STAY
    )
    if not demoting:
        return
    if Booking.objects.filter(expense__category=category).exists():
        raise DomainValidationError(
            CATEGORY_KIND_LOCKED,
            "Bookings are already filed under this category, so its type can no longer be "
            "downgraded — their price, dates and deposit would stop being editable.",
        )
