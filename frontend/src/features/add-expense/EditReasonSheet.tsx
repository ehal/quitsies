// EditReasonSheet.tsx — the confirm step of an expense EDIT (UX-04).
//
// An edit is an accountable action server-side: `edit_expense` writes an `action="edit"` audit row
// with a before/after snapshot, and a blank reason is refused with AUDIT_ACTOR_REASON_REQUIRED. So
// the reason is not an afterthought bolted onto the submit button — it is the confirm step, and it
// is guarded client-side too so an empty one never becomes a round-trip.
//
// The sheet also states the two things a user cannot know but would be right to care about:
//
//   1. The edit REPLACES the recorded split. The audit log keeps the previous version (that is the
//      project's version history — there is no expense-versioning table), but the screen will show
//      the new numbers and the balances will move.
//   2. It re-freezes «кто за кого платит» AS OF NOW. Each expense stores its own payer-overlay
//      snapshot precisely so that later reconfiguration never rewrites history — but an edit
//      deliberately re-captures it. Since UX-05 made that structure editable, "fix a typo in the
//      total" genuinely can re-key this bill's roll-up onto the current structure. Silence about
//      that would be the worst option; the sentence costs nothing.
//
// Mirrors DeleteExpenseSheet's shape (Sheet + required reason Field + Отмена/подтвердить), because
// that is already the established "accountable action" vocabulary in this app.

import { useEffect, useState } from "react";

import { Banner, Button, Field, Input, Sheet } from "../../components";

const REASON_ERROR = "Нужна причина для записи в историю правок.";

export interface EditReasonSheetProps {
  open: boolean;
  /** True while the PUT is in flight — blocks close and re-submit. */
  saving: boolean;
  /**
   * A failure the user can act on FROM HERE — a network blip, or the server rejecting the reason
   * itself. Rendered inside the sheet so the typed reason survives the retry. Rejections that
   * belong to a survey step are never passed here: the parent closes the sheet for those, because
   * the field to fix is behind it.
   */
  error?: string | null;
  onClose: () => void;
  /** Confirm with a non-blank, trimmed reason. */
  onConfirm: (reason: string) => void;
}

export function EditReasonSheet({ open, saving, error, onClose, onConfirm }: EditReasonSheetProps) {
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState(false);

  // Clear the draft once the sheet is dismissed. This component merely renders null when closed,
  // so without it the NEXT edit opens pre-filled with the reason for a change that was already
  // saved — worse than an empty field, because it is plausible enough to submit unread.
  useEffect(() => {
    if (!open) {
      setReason("");
      setReasonError(false);
    }
  }, [open]);

  function confirm() {
    if (!reason.trim()) {
      setReasonError(true);
      return;
    }
    setReasonError(false);
    onConfirm(reason.trim());
  }

  function close() {
    if (saving) return;
    setReason("");
    setReasonError(false);
    onClose();
  }

  if (!open) return null;

  return (
    <Sheet open onClose={close} aria-labelledby="editReasonTitle" className="delete-sheet">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="editReasonTitle" style={{ fontSize: 18 }}>
            Сохранить изменения?
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            Расход будет перезаписан, а доли и балансы пересчитаны. Прежняя версия останется в
            истории правок — укажите причину, она сохранится вместе с ней.
          </p>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            Расход будет пересчитан по текущей схеме «кто за кого платит». Если она менялась после
            того, как расход был записан, его доли перераспределятся по новой схеме.
          </p>
        </div>

        <Field
          htmlFor="edit-reason"
          label="Причина правки"
          error={reasonError ? REASON_ERROR : undefined}
        >
          <Input
            id="edit-reason"
            type="text"
            autoComplete="off"
            placeholder="напр. ошиблись в сумме — было 120, стало 102"
            value={reason}
            invalid={reasonError}
            onChange={(e) => {
              setReason(e.target.value);
              if (e.target.value.trim()) setReasonError(false);
            }}
          />
        </Field>

        {error ? (
          <Banner kind="error" title="Не удалось сохранить">
            {error}
          </Banner>
        ) : null}

        <div className="reason-actions" style={{ display: "flex", gap: "var(--sp-2)" }}>
          <Button type="button" variant="ghost" block onClick={close} disabled={saving}>
            Отмена
          </Button>
          <Button type="button" variant="primary" block onClick={confirm} disabled={saving}>
            {saving ? "Сохраняю…" : "Сохранить"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

export default EditReasonSheet;
