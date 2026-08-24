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
