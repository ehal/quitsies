// receipts.ts — typed wrappers for receipt photo upload + the auth-gated serve URL.
//
// Real routes (backend/apps/expenses/{urls,views,serializers}.py, verified):
//   POST   /api/expenses/:id/receipts/  multipart, field name "file" -> 201 ReceiptRead
//   GET    /api/receipts/:id/           auth-gated serve (streamed via FileResponse)
//   DELETE /api/receipts/:id/           body {reason} -> 204 (audited SOFT delete)
//
// SECURITY (T-05-10 / ASVS V12): a receipt is ALWAYS served via the auth-gated endpoint
// `GET /api/receipts/:id/` — the SPA NEVER constructs a public/static media path (none exists;
// MEDIA_ROOT is private with no MEDIA_URL route). `receiptUrl` returns exactly that endpoint path,
// matching the server's `ReceiptRead.url` (which is reverse('receipt-detail'), not obj.file.url).

import { api } from "./client";
import { ReceiptRead } from "./dto";
import type { ReceiptReadT } from "./dto";

/** The multipart field name the upload endpoint reads (ReceiptUploadSerializer field "file"). */
const RECEIPT_FILE_FIELD = "file";

/**
 * POST /api/expenses/:id/receipts/ — attach a receipt photo (multipart, field `file`). The server
 * owns the image gate (size/verify/sniff/bomb/EXIF-strip) and sets `uploaded_by`/`status`; the
 * returned `url` is the auth-gated serve endpoint. Returns the parsed ReceiptRead.
 */
export async function uploadReceipt(expenseId: number, file: File | Blob): Promise<ReceiptReadT> {
  const form = new FormData();
  form.append(RECEIPT_FILE_FIELD, file);
  const res = await api.post(`/expenses/${expenseId}/receipts/`, form);
  return ReceiptRead.parse(res.data);
}

/**
 * The auth-gated serve URL for a receipt — `GET /api/receipts/:id/`. Use this as an `<img src>`;
 * it streams the bytes only to an authenticated, trip-scoped viewer. NEVER a raw media path.
 */
export function receiptUrl(id: number): string {
  return `/api/receipts/${id}/`;
}

/**
 * DELETE /api/receipts/:id/ — take the receipt OFF the bill. A SOFT delete like every other in
 * this ledger: `views.ReceiptDetailView.delete` -> `services.detach_receipt` flips the row to
 * disabled and writes the append-only audit entry with the actor and the reason; the file itself
 * is not destroyed and the row is still there to be read by an auditor.
 *
 * `reason` TRAVELS IN THE BODY AND IS REQUIRED — the same shape `deleteExpense` uses
 * (`api.delete(url, { data })`), because it is the same accountability contract, not a quirk of
 * this endpoint. The server is the authority on it: a blank/whitespace reason is refused with 400
 * `REASON_REQUIRED` (the audit service's guard), so a caller that wants to send one must ASK the
 * user for it rather than substituting a constant — a constant would satisfy the endpoint and
 * defeat the audit log at the same time.
 *
 * A re-detach of an already-detached receipt is 409 `ALREADY_DISABLED` (the view resolves through
 * `all_objects` on purpose, so this is a conflict and NOT a 404 that would hide a member's own
 * receipt from them). 204 on success — no body, nothing to parse.
 */
export async function detachReceipt(id: number, reason: string): Promise<void> {
  await api.delete(`/receipts/${id}/`, { data: { reason } });
}
