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

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { settleBooking } from "../../api/expenses";
import { queryKeys } from "../../api/queryKeys";
import { domainMessage, toUiError } from "../../lib/errors";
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
  // the whole point is that this attempt cannot be repeated blind.
  const [unknownOutcome, setUnknownOutcome] = useState(false);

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
  }, [open, booking.remaining, viewerPersonId, persons]);

  const mutation = useMutation({
    mutationFn: (body: { amount: string; payer: number; paid_on: string }) =>
      settleBooking(expenseId, body),
    onSuccess: async () => {
      // Everything the settlement moved is server-owned: the split, the balances, the feed row's
      // total, the reports, and the reminders banner that was chasing this very remainder.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reminders(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
      ]);
      onSettled?.();
      onClose();
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        setBannerError(
          "Кто-то уже внёс остаток по этой брони — обновите карточку, повторять не нужно.",
        );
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
      // A 5xx or a lost response. THIS IS NOT A SAFE RETRY: booking/settle carries no
      // Idempotency-Key and the server does not dedupe it, so a second identical POST writes a
      // SECOND Payment — money nobody handed over, split across everyone, with every invariant
      // still satisfied (Σpayments == total, and no overpay while 2×amount ≤ remaining). The user
      // cannot tell a rolled-back 500 from a committed write whose answer was lost, so the sheet
      // stops guessing for them: it says the money may already be in, and sends them back to the
      // card to read the remainder instead of offering the tap again.
      setUnknownOutcome(true);
      setBannerError(
        "Сервер не ответил, и взнос мог всё-таки записаться. Откройте карточку и посмотрите " +
          "остаток — если он не изменился, внесите сумму заново.",
      );
    },
  });

  /** Re-read the card (and everything the settlement could have moved), then close. */
  async function refreshCard() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.balances(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reminders(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.history(tripId) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.reports(tripId) }),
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
    mutation.mutate({ amount: amount.trim().replace(",", "."), payer, paid_on: paidOn });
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
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>

        <Field htmlFor="settle-payer" label="Кто внёс">
          <Select
            id="settle-payer"
            value={payer === "" ? "" : String(payer)}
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
            // One way out, and it is a re-read — «Внести» is deliberately not on this screen any
            // more, because the one thing that must not happen next is a duplicate payment.
            <Button type="button" variant="primary" block onClick={() => void refreshCard()}>
              Обновить карточку
            </Button>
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
