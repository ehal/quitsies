// CancelBookingSheet.tsx — «Отменить бронь?» with the segment that decides the money (Ф6, Э4).
//
// One sheet, two genuinely different outcomes, and the whole design problem is making the
// difference legible BEFORE the user commits:
//
//   «Вернули»  — the deposit came back. The expense is soft-deleted, every share drops to zero,
//                the money returns to whoever fronted it, and the row stays in history.
//   «Сгорела»  — nobody got anything back. The expense stays exactly as it is, so the loss stays
//                split across the people who were going, and the person who fronted it is owed
//                their shares through the normal balances.
//
// The two are NOT equally undoable, and that is the sharper half of the same problem. «Вернули» is
// reversible — the refund IS the soft-delete, and `restore_expense` un-cancels the booking with it
// (`_reopen_refunded_booking`). «Сгорела» is a ONE-WAY DOOR: the expense stays ACTIVE so there is
// no delete to undo, an edit cannot clear the CANCELLED status (`_apply_booking`), and «Внести
// остаток» answers 409 BOOKING_CLOSED from then on. The segment defaults to «Вернули», so a
// mis-tap lands in the irreversible half — which is why the burnt block says so BEFORE the confirm
// instead of leaving it to be discovered the day the operator moves the trip to the 28th.
//
// So the sheet SPELLS OUT the consequence of whichever segment is active rather than trusting two
// one-word labels to carry it — that explanatory block is the reason this is a sheet and not a
// confirm dialog. The reason is mandatory (server-enforced too): a cancellation moves other
// people's money, and the trail has to say why.

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { cancelBooking } from "../../api/expenses";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { Banner, Button, Field, Input, Money, Segmented, Sheet } from "../../components";
import type { BookingOutcomeT } from "../../api/dto";

export interface CancelBookingSheetProps {
  open: boolean;
  expenseId: number;
  tripId: number;
  /** The bill's name, for the sheet's subtitle. */
  title: string;
  /**
   * What has been paid so far — the SERVER string, rendered through <Money> like every other
   * amount in the app. It used to be a "preformatted label" and the caller handed it the raw
   * value, so the one sentence that tells you how much money this decision is about read «внесено
   * 50.00» — no symbol, no grouping, the wire format leaking onto the screen.
   */
  paid: string;
  currency: string;
  minorUnits: number;
  onClose: () => void;
  onCancelled?: (outcome: BookingOutcomeT) => void;
}

const OUTCOMES: { value: BookingOutcomeT; label: string }[] = [
  { value: "refunded", label: "Вернули" },
  { value: "burned", label: "Сгорела" },
];

export function CancelBookingSheet({
  open,
  expenseId,
  tripId,
  title,
  paid,
  currency,
  minorUnits,
  onClose,
  onCancelled,
}: CancelBookingSheetProps) {
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<BookingOutcomeT>("refunded");
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    if (!open) return;
    setOutcome("refunded");
    setReason("");
    setReasonError(false);
    setBannerError(null);
    setConflict(false);
  }, [open]);

  const mutation = useMutation({
    mutationFn: (body: { outcome: BookingOutcomeT; reason: string }) =>
      cancelBooking(expenseId, body),
    onSuccess: async (_data, variables) => {
      // The ledger-wide set (balances + history + reports + reminders) is named ONCE, in
      // `invalidateLedger` — spelling it out per call site is how three of these sheets ended up
      // knowing about `reminders` and three not. The card's own row is added alongside: only this
      // caller knows the expense id, which is why it is deliberately NOT in the shared set.
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) }),
      ]);
      onCancelled?.(variables.outcome);
      onClose();
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        setConflict(true);
      // A 409 IS NEWS ABOUT THE ROW ON SCREEN. The server has just said the thing this sheet is
      // acting on is already in the state it was asked to reach — so the copy the user is
      // looking at is, by that very answer, out of date. Saying «повторять не нужно» and
      // leaving the stale card underneath is the half-fix: it tells the reader the data is
      // wrong and then keeps it on screen. Not awaited — invalidation is a cache instruction,
      // not a step of anything; the banner renders now and the fresh card lands behind it.
        void invalidateLedger(queryClient, tripId);
        void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
        return;
      }
      if (ui.kind === "domain" || ui.kind === "fields") {
        setReasonError(true);
        return;
      }
      setBannerError("Сервер не ответил. Причина сохранена — попробуйте ещё раз.");
    },
  });

  function confirm() {
    setBannerError(null);
    setConflict(false);
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    setReasonError(false);
    mutation.mutate({ outcome, reason: reason.trim() });
  }

  if (!open) return null;

  return (
    <Sheet open onClose={mutation.isPending ? () => {} : onClose} aria-labelledby="cancelBookingTitle">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="cancelBookingTitle" style={{ fontSize: 18 }}>
            Отменить бронь?
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            «{title}» · внесено{" "}
            <Money value={paid} currency={currency} minorUnits={minorUnits} />. Что стало с
            предоплатой?
          </p>
        </div>

        <Segmented
          options={OUTCOMES}
          value={outcome}
          onChange={setOutcome}
          aria-label="Что стало с предоплатой"
        />

        {/* The consequence, in full, for whichever segment is active. Two words on a button are
            not enough to choose between "everyone gets their share back" and "everyone eats a
            share of the loss". */}
        <div className={`cancel-outcome ${outcome}`}>
          {outcome === "refunded" ? (
            <>
              <b>Предоплата вернулась</b>
              <span>
                Расход скроется из балансов: доли всех обнулятся, внесённое вернётся тому, кто
                платил. След останется в истории правок, бронь можно будет восстановить.
              </span>
            </>
          ) : (
            <>
              <b>Предоплата сгорела</b>
              <span>
                Потеря останется поделённой на участников: расход не исчезает, внесший получает
                свои доли обратно через балансы. В ленте бронь останется помеченной как отменённая.
              </span>
              {/* The asymmetry that made this sheet dangerous: «Вернули» promises the restore two
                  lines up, «Сгорела» promised nothing — and it is the half that cannot be taken
                  back. Naming WHAT stops working (the remainder, the restore) instead of just
                  «необратимо» is what lets someone check the sentence against their own plan
                  before they commit — a postponed excursion is exactly the case that needs it. */}
              <span>
                <b>Это необратимо.</b> Вернуть бронь в «забронировано» уже нельзя: «Внести остаток»
                по ней закроется, а «Восстановить» отменяет только «Вернули». Если выход могут
                перенести — дождитесь ответа, а не отменяйте.
              </span>
            </>
          )}
        </div>

        <Field
          htmlFor="cancel-reason"
          label="Причина отмены"
          error={reasonError ? "Нужна причина — она попадёт в историю правок." : undefined}
        >
          <Input
            id="cancel-reason"
            type="text"
            autoComplete="off"
            placeholder="напр. шторм, катамараны не выходят"
            value={reason}
            invalid={reasonError}
            onChange={(e) => {
              setReason(e.target.value);
              if (e.target.value.trim()) setReasonError(false);
            }}
          />
        </Field>

        {conflict ? (
          <Banner kind="info" title="Бронь уже отменена">
            Кто-то отменил её раньше — повторять не нужно.
          </Banner>
        ) : null}
        {bannerError ? (
          <Banner kind="error" title="Не удалось отменить">
            {bannerError}
          </Banner>
        ) : null}

        <div style={{ display: "flex", gap: "var(--sp-2)" }}>
          <Button
            type="button"
            variant="ghost"
            block
            onClick={onClose}
            disabled={mutation.isPending}
          >
            Не отменять
          </Button>
          <Button
            type="button"
            variant="danger"
            block
            onClick={confirm}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Отменяем…" : "Отменить бронь"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export default CancelBookingSheet;
