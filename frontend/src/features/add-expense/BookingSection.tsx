// BookingSection.tsx — the two blocks Ф6 adds to the expense form: the stay's own fields (Ж1) and
// the prepayment disclosure (Э1).
//
// A SEPARATE FILE from steps.tsx on purpose. The booking form is one self-contained draft with its
// own state shape, its own validation and its own live echo; folding it into the shared step
// vocabulary would have meant threading a dozen more props through a component every other screen
// also uses. It also keeps the diff honest: nothing in the pre-Ф6 survey changed to make room for
// this.
//
// WHAT THE PREPAYMENT DISCLOSURE ACTUALLY DOES, and why it is a disclosure rather than a field:
// turning it on changes what the SUM FIELD ABOVE MEANS. Closed, the form's total is what the bill
// cost and the payer step splits it. Open, that same field becomes «Цена брони» — the price of the
// thing — and the expense records only «Внесено сейчас», because balances are about money that
// moved. That is a big enough shift that it needs a visible, named switch rather than a stray
// checkbox, and it is why the block is framed in the accent.
//
// The three figures it echoes («6 ночей · €120.00/ночь», «остаток €504.00», «сейчас по €36.00 ·
// после полной оплаты по €120.00») are CLIENT arithmetic on what the user just typed — the same
// sanctioned exception the live tally documents, for the same reason: the expense does not exist
// yet, so there is nothing to ask the server for. Every one of them is recomputed by the server on
// submit and re-read from it afterwards.

import { Button, Field, Input, Select } from "../../components";
import { formatDayCompact } from "../../lib/dates";
import { formatParts } from "../../lib/money";
import { naCollective } from "../../lib/plural";
import { mapsHref } from "../../lib/places";
import type { BookingHints } from "./bookingHints";
// Ф2 deleted surveyReducer.ts; `FormMember` is the v2 reducer's identical roster shape
// ({id, name, isPayerNode}) — a type re-point at the merge, not a change of contract.
import type { FormMember } from "./expenseFormReducer";

/** The booking half of the form draft. Held by the page; this component is fully controlled. */
export interface BookingDraft {
  /** «Предоплата» — on means the sum field is the PRICE and the expense records only the deposit. */
  on: boolean;
  /** «Внесено сейчас» — a typed decimal string. Ignored in edit mode (see `paidLocked`). */
  paidNow: string;
  /** «Кто внёс» — a person id, or 0 while nothing is chosen. */
  payer: number;
  /** «Оплатить остаток до» — optional YYYY-MM-DD. */
  dueDate: string;
  /** Stay only. */
  checkIn: string;
  checkOut: string;
  address: string;
  listingUrl: string;
  /** «Возвращаемый залог» — off by default; it is a rare thing, and it is NOT split. */
  depositOn: boolean;
  depositAmount: string;
  depositHolder: number;
}

/** A blank booking draft (the create-mode starting point). */
export function emptyBookingDraft(): BookingDraft {
  return {
    on: false,
    paidNow: "",
    payer: 0,
    dueDate: "",
    checkIn: "",
    checkOut: "",
    address: "",
    listingUrl: "",
    depositOn: false,
    depositAmount: "",
    depositHolder: 0,
  };
}

/** True when the draft carries anything a Booking row would need to store. */
export function bookingDraftIsMeaningful(draft: BookingDraft): boolean {
  return (
    draft.on ||
    Boolean(draft.checkIn && draft.checkOut) ||
    Boolean(draft.address.trim()) ||
    Boolean(draft.listingUrl.trim()) ||
    (draft.depositOn && Boolean(draft.depositAmount.trim()))
  );
}

export interface BookingSectionProps {
  draft: BookingDraft;
  onChange: (patch: Partial<BookingDraft>) => void;
  /** The roster (for «Кто внёс» and the deposit holder). */
  members: FormMember[];
  /** True for a `stay` category — reveals dates, address, listing and the deposit. */
  isStay: boolean;
  /** The live echo computed from what is typed (see bookingHints.ts). */
  hints: BookingHints;
  /**
   * EDIT MODE: the payments already recorded are NOT editable here.
   *
   * A booking's payments are lifecycle facts — the deposit went down on one day and the remainder
   * on another, each with its own payer — and «Внести остаток» is the only thing that writes one.
   * Letting the edit form re-type a single «внесено сейчас» would silently collapse a two-payment
   * booking into one and re-date it, which is exactly the kind of quiet history rewrite this
   * project refuses. So in edit mode the amount is shown as a fact with a pointer to the action
   * that changes it.
   */
  paidLocked?: string;
  currency: string;
  minorUnits: number;
  /** Per-field error text, keyed by draft field, surfaced under the input it belongs to. */
  errors?: Partial<Record<keyof BookingDraft, string>>;
}

/** Format an integer-minor-unit hint for display (no arithmetic — see lib/money.formatParts). */
function fmtMinor(minor: number, currency: string, minorUnits: number): string {
  const sign = minor < 0 ? "-" : "";
  const digits = String(Math.abs(minor)).padStart(minorUnits + 1, "0");
  const cut = digits.length - minorUnits;
  const decimal =
    minorUnits > 0
      ? `${sign}${digits.slice(0, cut)}.${digits.slice(cut)}`
      : `${sign}${digits.slice(0, cut)}`;
  const parts = formatParts(decimal, currency || "EUR", minorUnits);
  return `${parts.cur}${parts.integer}${parts.fraction}`;
}

export function BookingSection({
  draft,
  onChange,
  members,
  isStay,
  hints,
  paidLocked,
  currency,
  minorUnits,
  errors,
}: BookingSectionProps) {
  const maps = mapsHref(draft.address);

  return (
    <>
      {/* ── Ж1: the roof's own fields. OUTSIDE the prepayment disclosure, because a villa has
             dates and an address whether or not it was held with a deposit. ─────────────── */}
      {isStay ? (
        <>
          <div className="two-col">
            <Field htmlFor="f-checkin" label="Заезд" error={errors?.checkIn}>
              <input
                id="f-checkin"
                type="date"
                className="input"
                value={draft.checkIn}
                onChange={(e) => onChange({ checkIn: e.target.value })}
              />
            </Field>
            <Field htmlFor="f-checkout" label="Выезд" error={errors?.checkOut}>
              <input
                id="f-checkout"
                type="date"
                className="input"
                value={draft.checkOut}
                onChange={(e) => onChange({ checkOut: e.target.value })}
              />
            </Field>
          </div>
          {hints.nights !== null && hints.perNightMinor !== null && hints.fullMinor > 0 ? (
            <p className="stay-nights">
              {hints.nights} {nightsWord(hints.nights)} · выходит{" "}
              <b>{fmtMinor(hints.perNightMinor, currency, minorUnits)}/ночь</b>
            </p>
          ) : null}

          <Field htmlFor="f-address" label="Адрес">
            <Input
              id="f-address"
              type="text"
              autoComplete="off"
              maxLength={255}
              placeholder="напр. Chania, Theotokopoulou 43"
              value={draft.address}
              onChange={(e) => onChange({ address: e.target.value })}
            />
          </Field>
          {maps ? (
            <Button
              as="a"
              href={maps}
              target="_blank"
              rel="noreferrer noopener"
              variant="secondary"
              size="sm"
            >
              Маршрут
            </Button>
          ) : null}

          <Field htmlFor="f-listing" label="Ссылка на объявление">
            <Input
              id="f-listing"
              type="text"
              inputMode="url"
              autoComplete="off"
              maxLength={500}
              placeholder="напр. booking.com/villa-chania-old-town"
              value={draft.listingUrl}
              onChange={(e) => onChange({ listingUrl: e.target.value })}
            />
          </Field>
        </>
      ) : null}

      {/* ── Э1: the prepayment disclosure ──────────────────────────────────── */}
      <div className={draft.on ? "booking-fields" : undefined}>
        <div className="gate">
          <div>
            <div className="gate-q">Предоплата</div>
            <div className="step-hint">
              {draft.on
                ? "Сумма выше — цена брони. В балансы пойдёт только внесённое."
                : "Включите, если сейчас платится только часть цены."}
            </div>
          </div>
          <div className="segmented" role="group" aria-label="Предоплата">
            <button
              type="button"
              className={draft.on ? undefined : "active"}
              aria-pressed={!draft.on}
              onClick={() => onChange({ on: false })}
            >
              Нет
            </button>
            <button
              type="button"
              className={draft.on ? "active" : undefined}
              aria-pressed={draft.on}
              onClick={() => onChange({ on: true })}
            >
              Да
            </button>
          </div>
        </div>

        {draft.on ? (
          <>
            {paidLocked !== undefined ? (
              // EDIT: the recorded payments are a fact, not a field (see `paidLocked` above).
              <p className="step-hint">
                Уже внесено <b>{paidLocked}</b>. Изменить можно через «Внести остаток» на карточке
                брони — форма правит цену и условия, а не платежи.
              </p>
            ) : (
              <div className="two-col">
                <Field htmlFor="f-paidnow" label="Внесено сейчас" error={errors?.paidNow}>
                  <Input
                    id="f-paidnow"
                    type="text"
                    inputMode="decimal"
                    money
                    placeholder="0.00"
                    invalid={Boolean(errors?.paidNow)}
                    value={draft.paidNow}
                    onChange={(e) => onChange({ paidNow: e.target.value })}
                  />
                </Field>
                <Field htmlFor="f-bookingpayer" label="Кто внёс" error={errors?.payer}>
                  <Select
                    id="f-bookingpayer"
                    value={draft.payer === 0 ? "" : String(draft.payer)}
                    invalid={Boolean(errors?.payer)}
                    onChange={(e) =>
                      onChange({ payer: e.target.value === "" ? 0 : Number(e.target.value) })
                    }
                  >
                    <option value="">—</option>
                    {members.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            )}

            <Field
              htmlFor="f-duedate"
              label="Оплатить остаток до"
              hint="не обязательно — срок попадёт в напоминание на экране Балансов"
            >
              <input
                id="f-duedate"
                type="date"
                className="input"
                value={draft.dueDate}
                onChange={(e) => onChange({ dueDate: e.target.value })}
              />
            </Field>

            {/* ── the refundable deposit (stay only) — off by default ─────────── */}
            {isStay ? (
              <>
                <div className="deposit-row">
                  <label className="chip is-off" style={{ cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={draft.depositOn}
                      onChange={(e) => onChange({ depositOn: e.target.checked })}
                    />
                    <span className="nm">Возвращаемый залог</span>
                  </label>
                  {draft.depositOn ? (
                    <Input
                      type="text"
                      inputMode="decimal"
                      money
                      aria-label="Сумма залога"
                      placeholder="0.00"
                      invalid={Boolean(errors?.depositAmount)}
                      value={draft.depositAmount}
                      onChange={(e) => onChange({ depositAmount: e.target.value })}
                    />
                  ) : null}
                </div>
                {draft.depositOn ? (
                  <>
                    <Field
                      htmlFor="f-depositholder"
                      label="У кого залог"
                      error={errors?.depositHolder}
                    >
                      <Select
                        id="f-depositholder"
                        value={draft.depositHolder === 0 ? "" : String(draft.depositHolder)}
                        invalid={Boolean(errors?.depositHolder)}
                        onChange={(e) =>
                          onChange({
                            depositHolder: e.target.value === "" ? 0 : Number(e.target.value),
                          })
                        }
                      >
                        <option value="">—</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {errors?.depositAmount ? (
                      <span className="field-error" role="alert">
                        {errors.depositAmount}
                      </span>
                    ) : null}
                  </>
                ) : null}
                <p className="step-hint">
                  Галочка по умолчанию снята — залог редкая история. Он <b>не делится</b> и висит
                  на внёсшем до отметки «вернули».
                </p>
              </>
            ) : null}

            {/* The live echo: what is still owed, and by when. */}
            {hints.overpaid ? (
              <p className="booking-hint warn">
                Внесено больше цены брони — проверьте суммы.
              </p>
            ) : hints.settled ? (
              <p className="booking-hint">
                Оплачено целиком — это обычный расход, предоплату можно выключить.
              </p>
            ) : hints.fullMinor > 0 && hints.paidMinor > 0 ? (
              <p className="booking-hint">
                остаток {fmtMinor(hints.remainingMinor, currency, minorUnits)}
                {/* Spoken, not the wire format: «до 20 августа, чт», never «до 2026-08-20». */}
                {draft.dueDate ? ` — до ${formatDayCompact(draft.dueDate)}` : ""} · внести сможет
                любой участник
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}

/** The CTA's subtext under a booking submit: «на шестерых · сейчас по €36.00 · потом по €120.00». */
export function bookingCtaSubtext(
  hints: BookingHints,
  members: number,
  currency: string,
  minorUnits: number,
): string {
  const head = naCollective(members);
  const now = fmtMinor(hints.perHeadNowMinor, currency, minorUnits);
  const later = fmtMinor(hints.perHeadFullMinor, currency, minorUnits);
  return `в балансы идёт только внесённое · ${head} сейчас по ${now} · после полной оплаты по ${later}`;
}

/** «6 ночей» / «1 ночь» / «2 ночи». */
function nightsWord(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "ночь";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "ночи";
  return "ночей";
}

export default BookingSection;
