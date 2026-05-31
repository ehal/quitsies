// receipts.ts — typed wrappers for receipt photo upload + the auth-gated serve URL.
//
// Real routes (backend/apps/expenses/{urls,views,serializers}.py, verified):
//   POST /api/expenses/:id/receipts/  multipart, field name "file" -> 201 ReceiptRead
//   GET  /api/receipts/:id/           auth-gated serve (streamed via FileResponse)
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
