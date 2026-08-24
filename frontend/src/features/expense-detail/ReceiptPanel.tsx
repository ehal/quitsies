// ReceiptPanel.tsx — the receipt attachment sub-panel for the expense detail. Switches on the
// receipt state per the spec: NONE (an "attach" affordance) → UPLOADING (progress placeholder) →
// ATTACHED (a thumbnail that opens a keyboard-dismissable lightbox, and a «Заменить» that goes
// back to the picker) — or ERROR (a retry banner).
//
// EVERY state has a move. ATTACHED used to be a leaf: thumbnail, lightbox, nothing else — so a
// mis-tap in the gallery pinned the wrong photo to the bill until somebody deleted the expense
// and re-entered the split. See the «Заменить» comment in the ATTACHED branch for why a plain
// re-upload is the right repair, and what it still does NOT cover (detaching entirely).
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

import { uploadReceipt, receiptUrl } from "../../api/receipts";
import { queryKeys } from "../../api/queryKeys";
import { domainMessage, toUiError } from "../../lib/errors";
import { Banner, Button, Icon, Skeleton } from "../../components";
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
  const effectiveReceipt: ReceiptReadT | null = receipt ?? upload.data ?? null;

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

              What this does NOT do is take the receipt OFF the bill entirely (the selfie with no
              right photo to replace it). That is `DELETE /api/receipts/{pk}/` — written, audited
              and tested server-side (views.ReceiptDetailView.delete → services.detach_receipt,
              reason required) — and it has no client wrapper yet: api/receipts.ts knows only
              `uploadReceipt` and `receiptUrl`. Wiring it needs that module and a reason prompt. */}
          <Button as="button" variant="secondary" size="sm" onClick={pickFile}>
            Заменить
          </Button>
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
    </section>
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
