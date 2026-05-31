# Phase 4: Receipt Photo Upload - Context

**Gathered:** 2026-05-31
**Status:** Ready for planning
**Mode:** Smart discuss (autonomous pre-flight)

<domain>
## Phase Boundary

An optional receipt photo can be attached to and viewed for any expense, stored via a pluggable backend (local filesystem in v1, S3 config-only later) behind auth-gated media, with Pillow validation and EXIF stripping. Additive and isolatable from the rest of the API.

In scope: a `ReceiptPhoto` model (FK to the Phase-3 Expense, 0..N per expense), a separate multipart upload endpoint, image validation + EXIF stripping, an auth-gated serving endpoint, and trip-membership-scoped access. Out of scope: thumbnails / async processing (Celery → v2), OCR (out of scope entirely), React UI for upload (Phase 5).
</domain>

<decisions>
## Implementation Decisions

### Storage & model
- Dedicated `ReceiptPhoto`(expense FK, file, uploaded_by, created_at) model — 0..N photos per expense (a bill may span multiple pages). Trip-scoped (derives trip via expense).
- `django-storages` FileField; local `FileSystemStorage` under `MEDIA_ROOT` in v1; switching to an S3-compatible bucket is config-only (no domain/model change).
- Soft-deletable + audited (consistent with the project's no-hard-delete philosophy): detaching a receipt = `disable()` via the Phase-2 primitive, writing an audit entry; the row remains for accountability.

### Upload & validation
- A separate `POST /api/expenses/{expense_id}/receipts/` endpoint accepting `multipart/form-data` — deliberately kept OUT of the JSON expense-create payload (additive, isolatable).
- Validation: Pillow `Image.verify()` (must be a real decodable image), an allowlist of content types (JPEG / PNG / WEBP) checked by sniffing actual content (not the filename/extension), and a max file-size cap (~10 MB).
- EXIF / GPS metadata stripped on upload (privacy) by re-saving the decoded image via Pillow.
- v1 stores only the EXIF-stripped original. Thumbnail generation and any async/Celery processing are deferred to v2.

### Access & security
- Auth-gated serving: a `GET /api/receipts/{id}/` endpoint checks trip membership, then streams the file (for the future S3 backend, return a short-lived signed URL instead). Receipts are NOT served from a public `MEDIA_URL`.
- Serializers return a URL pointing to the auth-gated endpoint, never a public media path.
- Access is scoped by trip membership (reuse `IsTripMember` + trip scoping); a non-member requesting another trip's receipt gets 404 (existence not leaked).

</decisions>

<code_context>
## Existing Code Insights

### Reusable Assets
- Phase 3 `Expense` model (the FK target) + `apps/expenses`. Phase 2 `SoftDeleteModel` + managers, `TripScopedQuerysetMixin`, `IsTripMember`, `write_audit()`/`disable()`, cookie-JWT auth.
- The DRF conventions established in Phases 2-3: explicit serializer fields, trip-scoped get_queryset, DomainValidationError→400 handler, server-set read-only fields.

### Established Patterns
- Auth-gated access + trip isolation (the IDOR fix), soft-delete + audit, env-based settings, tests on sqlite-fast.

### Integration Points
- `ReceiptPhoto.expense` → Phase-3 `Expense`. The upload/serve endpoints sit alongside the Phase-3 expense API. Phase 5 (React) will render the receipt via the auth-gated URL.

</code_context>

<specifics>
## Specific Ideas

- Content-type must be verified by sniffing bytes (Pillow / python-magic), not trusting the client extension or Content-Type header (upload-abuse mitigation).
- Storage abstraction (`django-storages`) is the seam — the model/endpoints must not hardcode filesystem paths so the S3 switch is purely settings.
- Keep `domain/` untouched — receipts are pure I/O, no calculation involvement; import-linter gate stays green.

</specifics>

<deferred>
## Deferred Ideas

- Thumbnails / image resizing / async processing (Celery + Redis) → v2 (BG-01).
- Receipt OCR / auto-parsing → out of scope entirely.
- React upload UI → Phase 5.

</deferred>
