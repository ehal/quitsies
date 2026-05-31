---
phase: 4
slug: receipt-photo-upload
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-05-31
---

# Phase 4 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Detailed requirement→test map lives in `04-RESEARCH.md` § Validation Architecture.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest 9.x + pytest-django 4.12 (existing) |
| **Config file** | `pyproject.toml` (`DJANGO_SETTINGS_MODULE=config.settings.dev`, `pythonpath=["backend"]`) |
| **Quick run command** | `python -m pytest tests/backend -q` |
| **Full suite command** | `python -m pytest -q` |
| **Estimated runtime** | ~30–60 s (sqlite-fast; uploads via `SimpleUploadedFile` + `InMemoryStorage` override — zero disk I/O; no Docker) |

---

## Sampling Rate

- **After every task commit:** `python -m pytest tests/backend -q`
- **After every plan wave:** `python -m pytest -q` (backend + domain — guards domain purity / regression)
- **Before `/gsd-verify-work`:** full suite green
- **Max feedback latency:** ~60 s

---

## Per-Task Verification Map

> Filled by gsd-planner from `04-RESEARCH.md` § Validation Architecture. RCPT-01 (attach) + RCPT-02 (view)
> plus every security behavior must map to a concrete sqlite-fast test:
> content-sniff allowlist (JPEG/PNG/WEBP by decoded `Image.format`, NOT extension/Content-Type),
> ~10 MB size cap (with `DATA_UPLOAD_MAX_MEMORY_SIZE` raised so the cap is binding),
> decompression-bomb guard (`MAX_IMAGE_PIXELS`), EXIF/GPS stripped (assert 0 EXIF tags after upload),
> auth-gated serving (non-member → 404 no-existence-leak; unauth → 401), soft-delete + audit on detach.

| Task ID | Plan | Wave | Requirement | Threat Ref | Secure Behavior | Test Type | Automated Command | File Exists | Status |
|---------|------|------|-------------|------------|-----------------|-----------|-------------------|-------------|--------|
| _(planner to populate)_ | | | | | | | | | ⬜ pending |

*Status: ⬜ pending · ✅ green · ❌ red · ⚠️ flaky*

---

## Wave 0 Requirements

- [ ] `RECEIPTS_ROOT` (private, no URL mapping) + `STORAGES["receipts"]` alias in settings (Django 5.2 native seam — django-storages NOT installed, deferred per research A1)
- [ ] `DATA_UPLOAD_MAX_MEMORY_SIZE` raised to ~11 MB so the explicit 10 MB cap is the binding limit (default 2.5 MB would opaquely 400 a legit 10 MB upload)
- [ ] `tests/backend/conftest.py` / factories: a Pillow-generated tiny-image fixture + `SimpleUploadedFile` helper + `InMemoryStorage` override for `STORAGES["receipts"]`
- [ ] `ReceiptPhoto` factory

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| Real filesystem-volume durability across `docker compose up/down` | RCPT-01 | Docker daemon not running locally (CLAUDE.md); a `media` named volume must be added to compose | After adding the `media` volume: `docker compose up`, upload a receipt, `docker compose down && up`, confirm the file persists and serves |

*All other behaviors (validation, EXIF strip, auth-gating, IDOR, soft-delete/audit) have automated sqlite-fast verification via `InMemoryStorage` — no Docker needed.*

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 60s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
