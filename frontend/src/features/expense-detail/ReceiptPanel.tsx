// ReceiptPanel.tsx — the receipt attachment sub-panel for the expense detail. Switches on the
// receipt state per the spec: NONE (an "attach" affordance) → UPLOADING (progress placeholder) →
// ATTACHED (a thumbnail that opens a keyboard-dismissable lightbox, and a «Заменить» that goes
// back to the picker) — or ERROR (a retry banner).
//
// EVERY state has a move. ATTACHED used to be a leaf: thumbnail, lightbox, nothing else — so a
// mis-tap in the gallery pinned the wrong photo to the bill until somebody deleted the expense
// and re-entered the split. «Заменить» is the repair when there IS a right photo; «Открепить» is
// the one when there is not (the selfie, the neighbouring table's bill, somebody else's card in
// frame) — see the two comments in the ATTACHED branch.
//
// «Открепить» IS AN AUDITED SOFT DELETE, so it asks for a reason exactly the way DeleteExpenseSheet
// does: a required Field, a client-side blank guard, and the server as the authority
// (REASON_REQUIRED -> the field, ALREADY_DISABLED -> a calm «уже откреплён» banner). It is NOT a
// confirm dialog with a canned reason — a constant would satisfy the endpoint while emptying the
// audit log of the only thing it is for.
//
// SECURITY (T-05-29 / ASVS V12): a receipt image is rendered ONLY from the auth-gated serve URL
// `receiptUrl(receipt.id)` = `GET /api/receipts/:id/` (api/receipts.ts). This component NEVER builds
// a public/static media path (none exists; the storage root is private). The <img src> is the
// auth-gated endpoint; non-members get a 404 there.
//
// On a successful upload the panel invalidates ['expense', tripId, expenseId] so the detail re-fetches
// with the freshly-attached receipt. The lightbox is a role="dialog" overlay dismissable by Escape,
// scrim click, or its close button; the trigger thumb is a real <button> (≥44px, focus-ring from CSS)
// and we NEVER use the scroll-into-view API / a native dialog beyond the user-initiated <input file>.

import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { detachReceipt, uploadReceipt, receiptUrl } from "../../api/receipts";
import { queryKeys } from "../../api/queryKeys";
import { domainMessage, toUiError } from "../../lib/errors";
import { Banner, Button, Field, Icon, Input, Sheet, Skeleton } from "../../components";
import type { ReceiptReadT } from "../../api/dto";

export interface ReceiptPanelProps {
  /** The expense this receipt belongs to (the upload target + the query key). */
  expenseId: number;
  /** The active trip id (the ['expense', tripId, expenseId] key to invalidate after upload). */
  tripId: number;
  /** The attached receipt, or null when none is attached yet. */
  receipt: ReceiptReadT | null;
}

export function ReceiptPanel({ expenseId, tripId, receipt }: ReceiptPanelProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [detachOpen, setDetachOpen] = useState(false);
  // The id this panel has just detached. NOT a boolean: both sources `effectiveReceipt` reads can
  // outlive the DELETE — the `receipt` prop until the invalidated detail comes back, and
  // `upload.data` for as long as the mutation keeps its result — and either one would redraw
  // ATTACHED over a receipt that is no longer on the bill. Keyed by id, so the very next upload
  // (a different id) is shown normally instead of being hidden by a stale flag.
  const [detachedId, setDetachedId] = useState<number | null>(null);

  const upload = useMutation({
    mutationFn: (file: File) => uploadReceipt(expenseId, file),
    onSuccess: async () => {
      // The server owns the receipt row (status/url/uploaded_by) — invalidate the detail so it
      // re-fetches with the attached receipt. Never construct the receipt locally.
      await queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
    },
  });

  function pickFile() {
    fileInputRef.current?.click();
  }

  function onFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset the input so picking the same file twice still fires a change (retry-after-error).
    e.target.value = "";
    if (file) upload.mutate(file);
  }

  // The effective receipt (WR-07): prefer the server-threaded `receipt` prop, but when it is still
  // null (the GET-detail contract carries no receipt id yet — FOLLOW-UP-1), fall back to the
  // ReceiptReadT the upload mutation JUST returned. uploadReceipt() returns the server's OWN parsed
  // ReceiptRead (id/status/url/uploaded_by) — this is NOT a client-constructed receipt, it is the
  // server's response retained in mutation state. Without this, a successful upload snapped back to
  // the NONE ("attach") state because the refetched bare row carries no receipt, falsely suggesting
  // the upload failed. The prop wins once the backend threads it through.
  const candidate: ReceiptReadT | null = receipt ?? upload.data ?? null;
  const effectiveReceipt: ReceiptReadT | null =
    candidate && candidate.id === detachedId ? null : candidate;

  // The serve URL is ALWAYS the auth-gated endpoint — never a raw media path.
  const src = effectiveReceipt ? receiptUrl(effectiveReceipt.id) : null;

  return (
    <section className="card card-pad receipt-panel">
      <div className="section-label">
        <h3 className="t-heading" style={{ fontSize: 17 }}>
          Чек
        </h3>
        <span className="t-caption">вложение · без OCR</span>
      </div>

      {/* The hidden file input — opened only by an explicit user action (no auto/native dialog). */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={onFileChange}
        hidden
        aria-hidden="true"
        tabIndex={-1}
      />

      {upload.isPending ? (
        // UPLOADING — a calm progress placeholder (the real status arrives via invalidation).
        <div className="uploading" aria-busy="true">
          <Skeleton width={56} height={56} radius={8} className="thumb-sk" />
          <div className="up-main">
            <span className="t-body" style={{ fontWeight: 600 }}>
              Загружаем чек…
            </span>
            <div className="progress" aria-hidden="true">
              <i />
            </div>
          </div>
        </div>
      ) : upload.isError ? (
        // ERROR — a retry banner; the user-initiated picker re-runs the upload.
        <Banner
          kind="error"
          title="Не удалось загрузить чек"
          action={
            <Button as="button" variant="danger" size="sm" onClick={pickFile}>
              Повторить загрузку
            </Button>
          }
        >
          {uploadErrorText(upload.error)}
        </Banner>
      ) : src ? (
        // ATTACHED — a thumbnail button that opens the lightbox. The image is the auth-gated URL.
        <div className="receipt-attached">
          <button
            type="button"
            className="receipt-thumb"
            aria-label="Открыть чек на весь экран"
            onClick={() => setLightboxOpen(true)}
          >
            <img
              src={src}
              alt="Чек"
              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
            />
            <span className="zoom" aria-hidden="true">
              <Icon name="add" size={12} />
            </span>
          </button>
          <div className="ra-main">
            <div className="fn">Чек прикреплён</div>
            <div className="meta-line" style={{ marginTop: 2 }}>
              Открыть на весь экран
            </div>
          </div>
          {/* THE WAY OUT OF THIS STATE. Without it ATTACHED was the one leaf of the state machine
              with no move: a mis-tap in the gallery — the neighbouring table, another shop's
              receipt, a selfie — was pinned to the bill for good, and the only way to take it off
              a €186.40 dinner was to delete the expense and re-enter the whole split. The section
              calls itself «вложение для доверия», so that was precisely where trust had no repair.

              It is an ordinary re-upload, not a special endpoint: `POST /expenses/:id/receipts/`
              takes 0..N photos (RCPT-01 — multi-page bills) and the detail serialises the NEWEST
              ACTIVE one (`expense.receipts.order_by("-id").first()`), so attaching the right photo
              is what puts it on the card. The superseded row is kept, like every other record in
              this ledger — nothing here destroys evidence.

              «Заменить» needs a right photo to exist. «Открепить» below is the other half — the
              selfie, the neighbouring table's bill, the card number in frame — and it is the
              audited soft delete, not a hole in the ledger. */}
          {/* Stacked, not side by side: `.receipt-attached` is a single flex ROW (thumb · text ·
              action), and a second control on that row is what pushes the filename column below its
              min-width on a 360px phone. The wrapper is inline-styled because the rule belongs to
              this pair of buttons and ExpenseDetailPage.module.css is not this component's file. */}
          <div
            className="ra-actions"
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--sp-2)",
              flexShrink: 0,
            }}
          >
            <Button as="button" variant="secondary" size="sm" onClick={pickFile}>
              Заменить
            </Button>
            {/* `DELETE /api/receipts/{pk}/` (views.ReceiptDetailView.delete → services.detach_receipt).
                The reason it requires is ASKED for in the sheet below — see the header comment. */}
            <Button as="button" variant="ghost" size="sm" onClick={() => setDetachOpen(true)}>
              Открепить
            </Button>
          </div>
        </div>
      ) : (
        // NONE — the attach affordance.
        <div className="attach-cta">
          <span className="ic" aria-hidden="true">
            <Icon name="add" size={20} />
          </span>
          <div>
            <strong>Чек не прикреплён</strong>
            <p>Прикрепите фото счёта — это вложение для доверия, без распознавания.</p>
          </div>
          <Button as="button" variant="secondary" size="sm" onClick={pickFile}>
            Прикрепить чек
          </Button>
        </div>
      )}

      {/* The full-screen lightbox — Escape / scrim / close-button dismiss, image via the gated URL. */}
      {lightboxOpen && src ? (
        <ReceiptLightbox src={src} onClose={() => setLightboxOpen(false)} />
      ) : null}

      {/* Keyed by receipt id so a replacement gets a FRESH sheet — a reason typed for the photo
          that is no longer on the bill must not be carried over onto the one that is. */}
      {detachOpen && effectiveReceipt ? (
        <DetachReceiptSheet
          key={effectiveReceipt.id}
          receiptId={effectiveReceipt.id}
          expenseId={expenseId}
          tripId={tripId}
          onClose={() => setDetachOpen(false)}
          onDetached={(id) => {
            setDetachedId(id);
            setDetachOpen(false);
            setLightboxOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** The blank-reason sentence, shared by the client guard and the server's REASON_REQUIRED mirror. */
const REASON_ERROR = "Нужна причина для записи в аудит.";

/**
 * «Открепить чек» — the audited soft-delete-with-reason for a receipt (`DELETE /api/receipts/:id/`).
 *
 * DELIBERATELY THE SAME SHAPE AS `DeleteExpenseSheet`, down to the order of the branches: one
 * required reason Field, a client-side blank guard that sends nothing, a calm INFO banner for the
 * 409 (somebody already detached it — there is nothing left to do), a mirrored field error for the
 * server's own REASON_REQUIRED, and a retryable ERROR banner that keeps the typed reason. Two
 * flows that write the same kind of audit entry should not need two mental models, and inventing a
 * second pattern here is how the two would drift.
 *
 * WHAT IT DOES NOT DO IS INVENT THE REASON. The endpoint would accept any non-blank string,
 * including a constant like "detached from UI" — and that is precisely the failure mode: the write
 * would pass, the audit row would exist, and it would say nothing. The reason is the whole product
 * of this dialog; the DELETE is just its side effect.
 */
function DetachReceiptSheet({
  receiptId,
  expenseId,
  tripId,
  onClose,
  onDetached,
}: {
  receiptId: number;
  expenseId: number;
  tripId: number;
  onClose: () => void;
  onDetached: (receiptId: number) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (r: string) => detachReceipt(receiptId, r),
    onSuccess: () => {
      // The receipt is a field OF the expense detail, so that is the one read that went stale — no
      // money moved, so nothing in `invalidateLedger` can have changed. Not awaited: the detail
      // re-fetch is a cache instruction, not a step of the write, and the panel already knows the
      // id is gone (`detachedId`).
      void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
      onDetached(receiptId);
    },
    onError: (e) => {
      const ui = toUiError(e);
      if (ui.kind === "conflict") {
        // ALREADY_DISABLED — a re-detach (two devices, or a lost 204). The photo is off the bill
        // either way, so this is news, not a failure.
        setConflict(true);
        // And the bill this panel sits on still carries the receipt, which the 409 has just said
        // is no longer true — so it is re-read. No money moved, so nothing in `invalidateLedger`
        // can have changed; the detail is the one stale view. Not awaited (a cache instruction).
        void queryClient.invalidateQueries({ queryKey: queryKeys.expense(tripId, expenseId) });
        return;
      }
      if (ui.kind === "domain") {
        // REASON_REQUIRED — the server enforces the reason too. It goes back on the FIELD, in this
        // sheet's own words: the shared map's line for that code («обновите страницу и повторите»)
        // is written for the screens where a blank reason means the request lost it, and here it
        // means the box above is empty, which reloading would not fix.
        setReasonError(REASON_ERROR);
        return;
      }
      if (ui.kind === "forbidden") {
        // The membership-scoped lookup answers 404 for a non-member, so a 403 here is not «чужой
        // чек» — it is an authenticated request the server refused. Say what is true: nothing was
        // detached.
        setBannerError("Чек не откреплён — сервер отклонил запрос. Обновите страницу и повторите.");
        return;
      }
      setBannerError("Проверьте соединение и попробуйте ещё раз — причина сохранена.");
    },
  });

  function close() {
    if (mutation.isPending) return;
    onClose();
  }

  function confirm() {
    setConflict(false);
    setBannerError(null);
    if (!reason.trim()) {
      setReasonError(REASON_ERROR);
      return;
    }
    setReasonError(null);
    mutation.mutate(reason.trim());
  }

  return (
    <Sheet open onClose={close} aria-labelledby="detachReceiptTitle">
      <div className="stack-3" style={{ padding: "var(--sp-2) 0" }}>
        <div>
          <h2 className="t-heading" id="detachReceiptTitle" style={{ fontSize: 18 }}>
            Открепить чек?
          </h2>
          <p className="t-caption" style={{ marginTop: "var(--sp-2)" }}>
            Фото перестанет показываться на расходе. Суммы и доли не изменятся. Укажите причину —
            она попадёт в историю правок.
          </p>
        </div>

        <Field
          htmlFor="detach-receipt-reason"
          label="Причина"
          error={reasonError ?? undefined}
        >
          <Input
            id="detach-receipt-reason"
            type="text"
            autoComplete="off"
            placeholder="напр. не тот снимок — чужой стол"
            value={reason}
            invalid={reasonError != null}
            onChange={(e) => {
              setReason(e.target.value);
              if (e.target.value.trim()) setReasonError(null);
            }}
          />
        </Field>

        {conflict ? (
          <Banner kind="info" title="Чек уже откреплён">
            Этот чек уже сняли с расхода — повторять не нужно.
          </Banner>
        ) : null}
        {bannerError ? (
          <Banner kind="error" title="Не удалось открепить">
            {bannerError}
          </Banner>
        ) : null}

        <div style={{ display: "flex", gap: "var(--sp-2)" }}>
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
            {/* «Открепить чек», not a bare «Открепить»: the trigger in the panel behind the scrim
                carries that word too, and two controls with one name is how a confirm gets tapped
                for the thing that opened it. */}
            {mutation.isPending ? "Открепляем…" : "Открепить чек"}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}


/**
 * A keyboard-dismissable receipt lightbox. role="dialog"; Escape closes (via an onKeyDown on the
 * focused frame — no global listener), the scrim click closes, and an explicit ✕ button closes.
 * The image is the auth-gated serve URL. We do NOT trap-scroll or use the scroll-into-view API.
 */
function ReceiptLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  const frameRef = useRef<HTMLDivElement>(null);

  // Move focus to the frame on mount so Escape is captured by the frame's onKeyDown (no global
  // document listener). preventScroll avoids any viewport jump (no scroll-on-focus API).
  useEffect(() => {
    frameRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="lightbox" onClick={onClose}>
      <div
        ref={frameRef}
        className="frame"
        role="dialog"
        aria-label="Чек на весь экран"
        tabIndex={-1}
        // Stop the scrim handler from firing when the frame itself is clicked.
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <img
          src={src}
          alt="Чек"
          style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
        />
      </div>
      <button className="close" type="button" aria-label="Закрыть" onClick={onClose}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/**
 * Map an upload error to a calm, safe message (never the raw server text).
 *
 * It used to print `ui.detail`, which contradicted this very sentence: the receipt guards answer in
 * English («file exceeds 10 MB», «not a decodable image», «unsupported format: GIF»), so the panel
 * showed a Russian-speaking user the engine's own wording. The codes are mapped in lib/errors, and
 * an unmapped one degrades to the Russian fallback below.
 */
export function uploadErrorText(error: unknown): string {
  const ui = toUiError(error);
  if (ui.kind === "domain") {
    return domainMessage(ui.code, "Файл не подошёл. Попробуйте другое изображение.");
  }
  if (ui.kind === "forbidden") return "У вас нет доступа к этому чеку.";
  return "Соединение прервалось. Файл не сохранён — попробуйте ещё раз.";
}

export default ReceiptPanel;
