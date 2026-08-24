// DeleteExpenseSheet.tsx — the soft-delete-with-reason flow for an expense (T-05-30 / ASVS V7).
//
// A Sheet (bottom-sheet → centered dialog) with a REQUIRED reason Field. Deleting an expense is a
// SOFT delete written to the append-only audit log with the actor + reason — so the reason is
// mandatory:
//   - client-side: a blank/whitespace reason is blocked (the confirm shows a field-error, no request)
//   - server-side (authoritative): a blank reason 400s REASON_REQUIRED; a re-delete 409s
//     ALREADY_DISABLED → surfaced as a calm conflict banner (the row is already hidden).
//
// On success: the «Расход скрыт» Toast fires and the affected server-owned views are invalidated —
// balances, history, reports, REMINDERS (a soft-delete drops the row out of GET /trips/:id/
// reminders/, and that key is deliberately separate from `balances`), and THIS expense detail.
// DELETE returns 204 (no body); nothing is computed here. The Sheet primitive focuses with
// { preventScroll: true } (never the scroll-on-focus API).
//
// THE INVALIDATIONS ARE NOT AWAITED. `retrieve` is active-only server-side, so the detail re-fetch
// this fires answers 404 and react-query spends its default four attempts with backoff on it —
// awaiting them held the sheet on «Удаляем…» with both buttons dead for ~7 seconds after a DELETE
// that had already succeeded. Firing them and closing is correct either way: invalidation is a
// cache instruction, not a step of the write.

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { deleteExpense } from "../../api/expenses";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { Banner, Button, Field, Input, Sheet } from "../../components";

export interface DeleteExpenseSheetProps {
  /** Whether the sheet is open. */
  open: boolean;
  /** The expense to soft-delete. */
  expenseId: number;
  /** The active trip id (drives which query keys are invalidated on success). */
  tripId: number;
  /** Close the sheet (scrim / Escape / Cancel / after success). */
  onClose: () => void;
  /** Optional: notify the parent on a successful soft-delete (e.g. to show the page-level toast). */
  onDeleted?: () => void;
}

const REASON_ERROR = "Нужна причина для записи в аудит.";

export function DeleteExpenseSheet({ open, expenseId, tripId, onClose, onDeleted }: DeleteExpenseSheetProps) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [networkError, setNetworkError] = useState(false);

  const mutation = useMutation({
    mutationFn: (r: string) => deleteExpense(expenseId, r),
    onSuccess: () => {
      // The ledger/balances are server-owned — invalidate every dependent view so the soft-delete
      // is reflected. Never recompute. The four trip-wide ones are `invalidateLedger`
      // (api/queryKeys), which is where `reminders` is guaranteed to be in the set:
      // compute_trip_reminders filters BOTH its lists by expense__status = ACTIVE, so without it
      // the balances screen keeps a booking banner pointing at a row that is now hidden.
      // Not awaited on purpose — the sheet closes immediately and the refetches land behind it.
      void invalidateLedger(queryClient, tripId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
      onDeleted?.();
      onClose();
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        // Already disabled (a re-delete) → a calm conflict banner, not a field error.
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
      if (ui.kind === "domain") {
        // The server enforces the reason too (REASON_REQUIRED) — mirror it onto the field.
        setReasonError(true);
        return;
      }
      // 5xx / network → retryable banner; the typed reason is preserved.
      setNetworkError(true);
    },
  });

  function confirm() {
    setConflict(false);
    setNetworkError(false);
    // Client-side reason guard — block a blank/whitespace reason; submit nothing.
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    setReasonError(false);
    mutation.mutate(reason.trim());
  }

  function close() {
    if (mutation.isPending) return;
    setReason("");
    setReasonError(false);
    setConflict(false);
    setNetworkError(false);
    onClose();
  }

  if (!open) return null;

  return (
    <Sheet open onClose={close} aria-labelledby="deleteTitle" className="delete-sheet">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="deleteTitle" style={{ fontSize: 18 }}>
            Удалить расход?
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            Расход будет скрыт, а доли пересчитаны. Укажите причину — она попадёт в историю правок.
            Расход можно будет восстановить.
          </p>
        </div>

        <Field
          htmlFor="delete-reason"
          label="Причина удаления"
          error={reasonError ? REASON_ERROR : undefined}
        >
          <Input
            id="delete-reason"
            type="text"
            autoComplete="off"
            placeholder="напр. дубль — оплачено повторно"
            value={reason}
            invalid={reasonError}
            onChange={(e) => {
              setReason(e.target.value);
              if (e.target.value.trim()) setReasonError(false);
            }}
          />
        </Field>

        {conflict ? (
          <Banner kind="info" title="Расход уже скрыт">
            Этот расход уже был удалён ранее — повторять не нужно.
          </Banner>
        ) : null}
        {networkError ? (
          <Banner kind="error" title="Не удалось удалить">
            Проверьте соединение и попробуйте ещё раз — причина сохранена.
          </Banner>
        ) : null}

        <div className="reason-actions" style={{ display: "flex", gap: "var(--sp-2)" }}>
          <Button type="button" variant="ghost" block onClick={close} disabled={mutation.isPending}>
            Отмена
          </Button>
          <Button
            type="button"
            variant="danger"
            block
            onClick={confirm}
            disabled={mutation.isPending}
          >
            {mutation.isPending ? "Удаляем…" : "Удалить расход"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export default DeleteExpenseSheet;
