// BookingPanel.tsx — the booking half of the expense card (Ф6, Э2 / Ж2).
//
// Everything above the split story when the expense is a booking: what has been paid out of what
// it costs, who put it down and by when the rest is due, what the group carries NOW versus what it
// will carry once it is paid, and the two actions that change any of that.
//
// THE ONE THING THIS PANEL EXISTS TO SAY: «€50.00 из €240.00». A booking's expense total is the
// deposit, not the price, so without this block the card would head a €240 catamaran with «€50.00»
// and be quietly wrong about the most important number on the screen. The progress bar and the
// two-line «сейчас / после полной оплаты» table are the same statement said three ways, because
// the whole confusion this phase removes is between "what we have paid" and "what this costs".
//
// ZERO money math (CLAUDE.md §5): `remaining`, `projected_per_head`, `per_night` and `days_left`
// are all server strings off `booking`, computed by the engine. The only number this file derives
// is the progress bar's WIDTH, which is a pixel ratio and not money — see `progressPercent`.

import type { ActorRefT, BookingT, PersonT } from "../../api/dto";
import { Button, Money, Status } from "../../components";
import { deadlineWords, formatDayCompact } from "../../lib/dates";

export interface BookingPanelProps {
  booking: BookingT;
  /** The trip roster, for naming who paid what. */
  persons: PersonT[];
  /**
   * The stored payment rows — whose money it was (`payer`), how much, when, and WHO FILED THE ROW
   * (`recorded_by`, an ACCOUNT ref, null when the row predates the column).
   */
  payments: {
    payer: number;
    amount: string;
    paid_on?: string | null;
    recorded_by?: ActorRefT | null;
  }[];
  /** The expense's own date, used when a payment carries no date of its own. */
  expenseDate: string;
  /**
   * What each participant carries RIGHT NOW — the server's per-head nominal over what has actually
   * been paid (`breakdown.food_per_eater`). Passed in rather than derived: it is money, and it is
   * the SAME number the split story below quotes, so taking it from one server field guarantees
   * the two readings of «сейчас» can never disagree by a cent. `null` when nobody shares the bill.
   */
  perHeadNow: string | null;
  currency: string;
  minorUnits: number;
  /** Открыть «Внести остаток». Absent while the expense is soft-deleted. */
  onSettle?: () => void;
  /** Открыть «Отменить бронь». Absent while the expense is soft-deleted or already cancelled. */
  onCancel?: () => void;
}

/** «забронировано» (amber) / «оплачено» (calm) / «отменено» (calm, with the outcome spelled out). */
function statusPill(booking: BookingT) {
  if (booking.status === "booked") {
    return { kind: "debit" as const, label: "забронировано" };
  }
  if (booking.status === "paid") {
    return { kind: "credit" as const, label: "оплачено" };
  }
  return {
    kind: "settled" as const,
    label: booking.cancel_outcome === "refunded" ? "отменено · вернули" : "отменено · сгорела",
  };
}

/**
 * How much of the bar to fill, 0–100.
 *
 * This is the one derived number on the panel, and it is NOT money: it is a width. It is computed
 * from the two server strings via `Number()`, which is exactly what `lib/money.ts` already does to
 * hand a value to `Intl` — the float never becomes an amount, is never displayed, and is never
 * summed with anything. A cent of rounding in a progress bar is invisible; the same rounding in a
 * balance is the bug this project exists to prevent, which is why the distinction is worth stating.
 */
function progressPercent(paid: string, fullPrice: string): number {
  const full = Number(fullPrice);
  if (!Number.isFinite(full) || full <= 0) return 0;
  const ratio = (Number(paid) / full) * 100;
  if (!Number.isFinite(ratio)) return 0;
  return Math.max(0, Math.min(100, ratio));
}

/**
 * «записал Женя» — the SECOND signature on a payment row, next to the first and never instead of
 * it.
 *
 * The product rule, stated plainly: the row keeps saying «Толя — внёс €190.00», because Толя's
 * wallet is what the ledger credited and that is the fact the balances are built on. Who typed it
 * in is a DIFFERENT fact, and it is only worth a reader's attention when the two people differ —
 * which is precisely the «Внести остаток» case, open to any member and asking whose wallet to
 * credit. When Женя records his own payment the clause is silence, not «записал Женя» under
 * «Женя — внёс».
 *
 * THE COMPARISON IS ACROSS TWO ID SPACES. `payment.payer` is a PERSON id; `recorded_by.user` is an
 * ACCOUNT id. They are never equal by construction, so the bridge is `Person.user` — nullable,
 * because a managed participant has no login at all. A payer with no account is by definition not
 * the account that filed the row, so the clause shows: someone with a login did this for them.
 *
 * Returns null when there is nothing honest to say — no `recorded_by` (a row older than the
 * column), or an actor the server could put no name to. A nameless actor is not rendered as an id:
 * «записал #42» tells the group nothing they can act on.
 */
function recordedBySuffix(
  recordedBy: ActorRefT | null | undefined,
  payer: PersonT | undefined,
): string | null {
  const name = recordedBy?.name?.trim();
  if (!recordedBy || !name) return null;
  if (payer && payer.user !== null && payer.user === recordedBy.user) return null;
  return name;
}

export function BookingPanel({
  booking,
  persons,
  payments,
  expenseDate,
  perHeadNow,
  currency,
  minorUnits,
  onSettle,
  onCancel,
}: BookingPanelProps) {
  const pill = statusPill(booking);
  const byId = new Map(persons.map((p) => [p.id, p]));
  const open = booking.status === "booked";
  const filled = progressPercent(booking.paid, booking.full_price);

  return (
    <section className="card card-pad stack-3" aria-label="Бронь">
      {/* ── what is paid, out of what it costs ─────────────────────────────── */}
      <div className="booking-head">
        <span className="t-kicker">Внесено</span>
        <Status kind={pill.kind}>{pill.label}</Status>
      </div>

      <div className="booking-amounts">
        <Money value={booking.paid} currency={currency} minorUnits={minorUnits} variant="lg" />
        <span className="booking-of">
          из{" "}
          <Money value={booking.full_price} currency={currency} minorUnits={minorUnits} />
        </span>
      </div>

      {/* The bar restates the two numbers above as a shape. `aria-hidden` because it says nothing
          the amounts beside it do not already say out loud — a screen reader announcing
          «progressbar 21%» after «€50.00 из €240.00» is noise, not information. */}
      <div className="booking-bar" aria-hidden="true">
        <span className="booking-bar-fill" style={{ width: `${filled}%` }} />
      </div>

      {/* ── who put it down, and by when the rest is due ────────────────────── */}
      <ul className="booking-payments">
        {payments.map((payment, index) => {
          const person = byId.get(payment.payer);
          const recorder = recordedBySuffix(payment.recorded_by, person);
          return (
            <li key={`${payment.payer}-${index}`} className="booking-payment">
              <span className="bp-who">{person?.display_name ?? `#${payment.payer}`}</span>
              <span className="bp-meta">
                внёс{" "}
                <Money
                  value={payment.amount}
                  currency={currency}
                  minorUnits={minorUnits}
                />{" "}
                · {formatDayCompact(payment.paid_on || expenseDate)}
                {recorder ? ` · записал ${recorder}` : ""}
              </span>
            </li>
          );
        })}
      </ul>

      {booking.due_date && open ? (
        <p className="booking-due">
          остаток до <b>{formatDayCompact(booking.due_date)}</b>
          {deadlineWords(booking.days_left) ? ` · ${deadlineWords(booking.days_left)}` : ""}
        </p>
      ) : null}

      {/* ── now versus later: the two readings of one split ──────────────────
          THE COMPARISON IS THE POINT. Either line alone is a number the card states elsewhere;
          together they answer the question a part-paid booking actually raises — "so what does
          this cost me, in the end?" — and they answer it without ever letting the projection
          leak into a balance. Suppressed for a cancelled booking, which has no "later". */}
      {booking.status !== "cancelled" ? (
        <div className="booking-split">
          {perHeadNow ? (
            <div className="booking-split-row">
              <span>
                Сейчас в балансах · доли от{" "}
                <Money value={booking.paid} currency={currency} minorUnits={minorUnits} />
              </span>
              <b>
                по <Money value={perHeadNow} currency={currency} minorUnits={minorUnits} />
              </b>
            </div>
          ) : null}
          {booking.projected_per_head && booking.status === "booked" ? (
            <div className="booking-split-row muted">
              <span>
                После полной оплаты · от{" "}
                <Money value={booking.full_price} currency={currency} minorUnits={minorUnits} />
              </span>
              <b>
                по{" "}
                <Money
                  value={booking.projected_per_head}
                  currency={currency}
                  minorUnits={minorUnits}
                />
              </b>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* ── the two actions ─────────────────────────────────────────────────── */}
      {open && onSettle ? (
        <Button as="button" variant="primary" block onClick={onSettle}>
          Внести остаток{" "}
          <Money value={booking.remaining} currency={currency} minorUnits={minorUnits} />
        </Button>
      ) : null}
      {booking.status !== "cancelled" && onCancel ? (
        <Button as="button" variant="danger" block onClick={onCancel}>
          Отменить бронь
        </Button>
      ) : null}
    </section>
  );
}

export default BookingPanel;
