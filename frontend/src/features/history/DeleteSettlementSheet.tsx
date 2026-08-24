// DeleteSettlementSheet.tsx — soft-delete a wrongly recorded transfer, with a reason (UX-06).
//
// The sibling of DeleteExpenseSheet, for the other kind of ledger row. It exists because a
// mistyped settlement was previously unrecoverable from the UI: SettlementViewSet has always
// routed DELETE to the audited soft-delete, but `deleteSettlement` had no caller and history
// rendered transfer rows explicitly inert — so recording «Тима отдал 60 €» when it was 50 skewed
// every balance for the rest of the trip, with a shell on the server as the only way back.
//
// Same accountability contract as every other removal here: the reason is required client-side
// (blocked before a request is sent) and server-side (REASON_REQUIRED → 400), a re-delete is a
// calm conflict rather than an error, and the row is hidden, not destroyed — restoreSettlement
// re-opens it.

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { deleteSettlement } from "../../api/settlements";
import { invalidateLedger, queryKeys } from "../../api/queryKeys";
import { toUiError } from "../../lib/errors";
import { Banner, Button, Field, Input, Sheet } from "../../components";

export interface DeleteSettlementSheetProps {
  open: boolean;
  /** The transfer to soft-delete. */
  settlementId: number;
  /** The active trip id (drives which query keys are invalidated). */
  tripId: number;
  onClose: () => void;
  /** Notify the parent on success (e.g. to show the page-level toast). */
  onDeleted?: () => void;
}

const REASON_ERROR = "Нужна причина для записи в аудит.";

export function DeleteSettlementSheet({
  open,
  settlementId,
  tripId,
  onClose,
  onDeleted,
}: DeleteSettlementSheetProps) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [networkError, setNetworkError] = useState(false);

  const mutation = useMutation({
    mutationFn: (r: string) => deleteSettlement(settlementId, r),
    onSuccess: async () => {
      // A transfer is a ledger row: removing it moves the balances and the netted edges, so every
      // server-owned view of them must re-read. Nothing is recomputed client-side. The trip-wide
      // set is `invalidateLedger` (api/queryKeys) rather than four hand-written lines - this is
      // the site that had spelled out three of the four, and the fourth being unnecessary TODAY
      // (compute_trip_reminders reads Bookings and pinned messages, not Settlements) is exactly
      // the kind of fact that stops being true without anyone editing this file.
      await Promise.all([
        invalidateLedger(queryClient, tripId),
        queryClient.invalidateQueries({ queryKey: queryKeys.settlements(tripId) }),
      ]);
      onDeleted?.();
      onClose();
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        setConflict(true);
        return;
      }
      if (ui.kind === "domain") {
        setReasonError(true);
        return;
      }
      setNetworkError(true);
    },
  });

  function confirm() {
    setConflict(false);
    setNetworkError(false);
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
    <Sheet open onClose={close} aria-labelledby="deleteTransferTitle" className="delete-sheet">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="deleteTransferTitle" style={{ fontSize: 18 }}>
            Удалить перевод?
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            Перевод будет скрыт, а балансы пересчитаны. Укажите причину — она попадёт в историю
            правок. Перевод можно будет восстановить.
          </p>
        </div>

        <Field
          htmlFor="delete-settlement-reason"
          label="Причина удаления"
          error={reasonError ? REASON_ERROR : undefined}
        >
          <Input
            id="delete-settlement-reason"
            type="text"
            autoComplete="off"
            placeholder="напр. ошиблись суммой"
            value={reason}
            invalid={reasonError}
            onChange={(e) => {
              setReason(e.target.value);
              if (e.target.value.trim()) setReasonError(false);
            }}
          />
        </Field>

        {conflict ? (
          <Banner kind="info" title="Перевод уже скрыт">
            Этот перевод уже был удалён ранее — повторять не нужно.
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
            {mutation.isPending ? "Удаляем…" : "Удалить перевод"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export default DeleteSettlementSheet;
