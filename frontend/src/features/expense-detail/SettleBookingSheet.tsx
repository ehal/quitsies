// SettleBookingSheet.tsx — «Внести остаток» (Ф6, Э2).
//
// The mini-form the brief specifies: the amount PRE-FILLED with what is left, and «кто внёс»
// ASKED rather than assumed. Those two choices are not symmetrical by accident — the amount is
// almost always the whole remainder, so pre-filling saves the common case a keystroke; the payer
// is very often NOT the person who put the deposit down, and guessing there would move real money
// onto the wrong wallet, which is the one class of mistake this product exists to prevent.
//
// Any trip member may settle (the brief is explicit), so the payer select offers the whole roster
// rather than only the original payer.
//
// The response is the full recomputed ExpenseDetail, so the card re-renders from one authoritative
// payload — status, shares and balances all move together and there is no frame where a settled
// booking sits over stale shares.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { settleBooking } from "../../api/expenses";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { domainMessage, toUiError } from "../../lib/errors";
import { newIdempotencyKey } from "../../lib/idempotency";
import { Banner, Button, Field, Input, Select, Sheet } from "../../components";
import type { BookingT, PersonT } from "../../api/dto";

export interface SettleBookingSheetProps {
  open: boolean;
  expenseId: number;
  tripId: number;
  booking: BookingT;
  persons: PersonT[];
  /** The person the signed-in user claimed, if any — the sensible default in the payer select. */
  viewerPersonId?: number;
  onClose: () => void;
  onSettled?: () => void;
}

/** The body this sheet POSTs — held verbatim so the retry re-sends it byte for byte. */
type SettleBody = { amount: string; payer: number; paid_on: string };

/** Today as YYYY-MM-DD (local) — the default payment date, matching the add-expense form. */
function today(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function SettleBookingSheet({
  open,
  expenseId,
  tripId,
  booking,
  persons,
  viewerPersonId,
  onClose,
  onSettled,
}: SettleBookingSheetProps) {
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(booking.remaining);
  const [payer, setPayer] = useState<number | "">(viewerPersonId ?? persons[0]?.id ?? "");
  const [paidOn, setPaidOn] = useState(today());
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  // «The answer never arrived» — see the onError branch below. Sticky until the sheet is re-opened:
  // the whole point is that this attempt cannot be repeated BLIND. It can be repeated under the
  // attempt's own key, which is a different act — see `attemptKeyRef`.
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  // Whether the keyed repeat is still on offer. It is NOT the same question as
  // `unknownOutcome`: the repeat is worth offering only while the outcome is still unknown, and
  // the moment the server ANSWERS one (a 409 «кто-то уже внёс», a 400 on the amount) the
  // ambiguity is over — printing «повторять не нужно» above a button that repeats is the same
  // kind of contradiction this sheet exists to avoid. The fields stay frozen either way: the
  // key is spent, so the blind «Внести» must not come back.
  const [repeatable, setRepeatable] = useState(false);

  /**
   * The `Idempotency-Key` for THIS opening of the sheet, and the body it was spent on.
   *
   * The server dedupes `booking/settle` on `(trip, key)` (services.settle_booking): the same key
   * with the same payload REPLAYS the original expense detail — no second Payment, no moved
   * total — and a same-key/different-payload resubmit is a 409. Without a key it dedupes
   * NOTHING, which is the whole reason this ref exists: the sheet used to send none, so every
   * retry a lost 4G answer invited was a real second instalment.
   *
   * ONE key per OPENING, not per submit (lib/idempotency's contract, and the scope this screen
   * needs):
   *   - it must SURVIVE a failed attempt — that is exactly what turns the repeat into a replay;
   *   - it must NOT survive the sheet closing — reopening «Внести остаток» is a person deciding
   *     to hand over more money, and two €95 instalments are two payments, not one deduped away;
   *   - a rejected attempt (400 BOOKING_OVERPAID, a corrected amount, resubmit) is safe under
   *     the same key: the reservation lives INSIDE the write transaction, so a rejection stores
   *     no row and the corrected payload is simply a first submit.
   *
   * In a ref, never in a render body: a key minted while rendering is new on every re-render,
   * which is the one thing that turns a retry back into a duplicate (idempotency.ts, Pitfall 3).
   */
  const attemptKeyRef = useRef<string | null>(null);
  const attemptBodyRef = useRef<SettleBody | null>(null);

  // Minted on OPEN and on open ALONE — deliberately NOT folded into the re-seed effect below,
  // whose deps include the `persons` array: a new array identity from a background refetch would
  // re-mint the key mid-attempt, and the pending retry would quietly stop being a replay.
  useEffect(() => {
    if (!open) return;
    attemptKeyRef.current = newIdempotencyKey();
    attemptBodyRef.current = null;
  }, [open]);

  // Re-seed on every open. Without this, closing after a failed attempt and re-opening would show
  // the previous attempt's edited amount — and after a PARTIAL settlement the pre-filled remainder
  // would be the old, larger one, which is exactly the number the user must not re-submit blind.
  useEffect(() => {
    if (!open) return;
    setAmount(booking.remaining);
    setPayer(viewerPersonId ?? persons[0]?.id ?? "");
    setPaidOn(today());
    setFieldError(null);
    setBannerError(null);
    setUnknownOutcome(false);
    setRepeatable(false);
  }, [open, booking.remaining, viewerPersonId, persons]);

  const mutation = useMutation({
    mutationFn: (body: SettleBody) =>
      settleBooking(expenseId, body, attemptKeyRef.current ?? undefined),
    onSuccess: async () => {
      // Everything the settlement moved is server-owned: the split, the balances, the feed row's
      // total, the reports, and the reminders banner that was chasing this very remainder. Those
      // four are `invalidateLedger` (api/queryKeys) — named once so no caller can forget the
      // fourth. The card's own row rides alongside: the id is known only here.
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      ]);
      // The attempt is spent. The next opening mints its own key (the effect above); clearing
      // it here too means a stray re-render between the close and the next open cannot re-use it.
      attemptKeyRef.current = null;
      attemptBodyRef.current = null;
      setRepeatable(false);
      onSettled?.();
      onClose();
    },
    onError: (e) => {
      const ui = toUiError(e);
      // Any answer at all closes the ambiguity a previous attempt may have left open.
      if (ui.kind !== "retry") setRepeatable(false);
      if (ui.kind === "conflict") {
        // THE CARD IS RE-READ HERE, NOT ASKED FOR BY HAND. This line used to say «обновите
        // карточку» — the screen telling the user to go and fetch what the screen had just
        // learned it needed. The 409 IS the news that the booking on screen is out of date, so the
        // ledger and this card are invalidated and the sentence only has to state the fact.
        void invalidateLedger(queryClient, tripId);
        void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
        setBannerError("Кто-то уже внёс остаток по этой брони — повторять не нужно.");
        return;
      }
      if (ui.kind === "domain") {
        // Russian, and never the server's own sentence: its money is printed in RAW MINOR UNITS
        // («paid 55000 > price 24000» for a €550 attempt on a €240 booking), so rendering it here
        // put two numbers a hundred times off under the «Сумма» field. See lib/errors
        // DOMAIN_MESSAGES.
        setFieldError(
          domainMessage(ui.code, "Проверьте сумму — она больше, чем осталось внести."),
        );
        return;
      }
      if (ui.kind === "fields") {
        setFieldError("Проверьте сумму и кто внёс.");
        return;
      }
      // A 5xx or a lost response — indistinguishable, from here, from a write that committed and
      // whose answer never arrived. What must NOT happen next is a BLIND repeat: a keyless
      // second POST is a second Payment, money nobody handed over, split across everyone, with
      // every invariant still satisfied (Σpayments == total, no overpay while 2×amount ≤
      // remaining).
      //
      // The repeat offered below is not blind: it re-sends the SAME body under the SAME
      // `Idempotency-Key`, so a committed-but-unanswered write replays (200, the same detail, no
      // second Payment) and a rolled-back one is simply done for the first time. That is why the
      // fields freeze at this point — what is on screen is exactly what the repeat will send, and
      // an edited amount under a spent key would be a 409 rather than either.
      setUnknownOutcome(true);
      setRepeatable(true);
      setBannerError(
        "Сервер не ответил, и взнос мог всё-таки записаться. Повторить безопасно: если он " +
          "записался, сумма не удвоится. Или откройте карточку и посмотрите остаток.",
      );
    },
  });

  /** Re-read the card (and everything the settlement could have moved), then close. */
  async function refreshCard() {
    await Promise.all([
      invalidateLedger(queryClient, tripId),
      queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
    ]);
    onClose();
  }

  function confirm() {
    setFieldError(null);
    setBannerError(null);
    // The one client check: a real number without a minus. The amount-vs-remainder arithmetic is
    // the SERVER's (BOOKING_OVERPAID) — the client does not subtract money to decide what is legal.
    if (!/^\d+([.,]\d{1,2})?$/.test(amount.trim())) {
      setFieldError("Сумма — число без минуса, максимум два знака после запятой.");
      return;
    }
    if (payer === "") {
      setFieldError("Выберите, кто внёс.");
      return;
    }
    const body: SettleBody = {
      amount: amount.trim().replace(",", "."),
      payer,
      paid_on: paidOn,
    };
    attemptBodyRef.current = body;
    mutation.mutate(body);
  }

  /**
   * Re-send the recorded attempt under the recorded key.
   *
   * VERBATIM, from the ref rather than from the fields: the key was spent on THAT payload, and
   * the server answers a same-key/different-payload resubmit with a 409, not a replay. The
   * fields are frozen while this branch is on screen, so the two can never drift apart.
   */
  function repeatAttempt() {
    const body = attemptBodyRef.current;
    if (!body) return;
    setBannerError(null);
    mutation.mutate(body);
  }

  if (!open) return null;

  return (
    <Sheet open onClose={mutation.isPending ? () => {} : onClose} aria-labelledby="settleTitle">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="settleTitle" style={{ fontSize: 18 }}>
            Внести остаток
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            В балансы попадёт ровно эта сумма — доли пересчитает сервер.
          </p>
        </div>

        <Field htmlFor="settle-amount" label="Сумма" error={fieldError ?? undefined}>
          <Input
            id="settle-amount"
            type="text"
            inputMode="decimal"
            money
            autoComplete="off"
            value={amount}
            invalid={fieldError != null}
            disabled={unknownOutcome}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>

        <Field htmlFor="settle-payer" label="Кто внёс">
          <Select
            id="settle-payer"
            value={payer === "" ? "" : String(payer)}
            disabled={unknownOutcome}
            onChange={(e) => setPayer(e.target.value === "" ? "" : Number(e.target.value))}
          >
            {persons.map((p) => (
              <option key={p.id} value={p.id}>
                {p.display_name}
              </option>
            ))}
          </Select>
        </Field>

        <Field htmlFor="settle-date" label="Когда">
          <input
            id="settle-date"
            type="date"
            className="input"
            value={paidOn}
            disabled={unknownOutcome}
            onChange={(e) => setPaidOn(e.target.value)}
          />
        </Field>

        {bannerError ? (
          <Banner kind="error" title="Не удалось внести">
            {bannerError}
          </Banner>
        ) : null}

        <div style={{ display: "flex", gap: "var(--sp-2)" }}>
          {unknownOutcome ? (
            // Neither way out is the blind «Внести»: the repeat is the KEYED one (same key, same
            // body — a replay if the money is already in), and the re-read is for whoever would
            // rather look first. The plain «Внести» stays off this screen for good: it would
            // rebuild the body from the fields, which is precisely the tap that used to pay twice.
            <>
              <Button
                type="button"
                variant={repeatable ? "ghost" : "primary"}
                block
                onClick={() => void refreshCard()}
                disabled={mutation.isPending}
              >
                Обновить карточку
              </Button>
              {repeatable ? (
                <Button
                  type="button"
                  variant="primary"
                  block
                  onClick={repeatAttempt}
                  disabled={mutation.isPending}
                >
                  {mutation.isPending ? "Вносим…" : "Повторить взнос"}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                block
                onClick={onClose}
                disabled={mutation.isPending}
              >
                Отмена
              </Button>
              <Button
                type="button"
                variant="primary"
                block
                onClick={confirm}
                disabled={mutation.isPending}
              >
                {mutation.isPending ? "Вносим…" : "Внести"}
              </Button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export default SettleBookingSheet;
