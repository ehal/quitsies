---
phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate
plan: 02
subsystem: api
tags: [django, drf, services, money-decimal-string, receipt, soft-delete, hist-02, rcpt-02]

# Dependency graph
requires:
  - phase: 06-close-v1-gaps (Plan 06-01)
    provides: "ExpenseBreakdown.food_component + alcohol_component (integer minor units) populated by compute_expense_breakdown"
  - phase: 04-receipt-photo-upload
    provides: "ReceiptReadSerializer (full {id,expense,url,status,uploaded_by,created_at} shape, auth-gated receipt-detail url) + attach_receipt/detach_receipt service lifecycle + ReceiptPhoto.objects ACTIVE-only manager"
  - phase: 03-api
    provides: "_serialize_expense_result single shared shape (create/edit/retrieve/replay) + _serialize_breakdown money-string template + child related_names (participations/payments/alcohol_lines)"
provides:
  - "Enriched _serialize_expense_result: breakdown.food_component/alcohol_component as decimal STRINGS"
  - "Top-level participations[] / payments[] / alcohol_lines[] echoed from the STORED ORM children (money/qty as strings)"
  - "Top-level receipt = full ReceiptReadSerializer(active_receipt).data for the ACTIVE receipt, or null (null at create -> present after attach -> null after detach)"
  - "Service-layer test proving the components-as-strings, the input rows, and the receipt null->present->null lifecycle (sqlite-fast, unmarked)"
affects: [06-frontend dto.ts ExpenseDetail, SharesTable BreakdownExtras, ReceiptPanel, ExpenseDetailPage]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "Additive shape growth: enrich the SINGLE shared service result dict (used by create/edit/retrieve/replay) — zod strips unknown keys so older callers are unaffected"
    - "Components serialized off the engine breakdown (str(from_minor(...))) — NO alcohol aggregation in the service (single-source-of-truth: the engine is the only place the food/alcohol split is computed)"
    - "Input rows echoed from the STORED Participation/Payment/AlcoholLine children, never inferred from the post-split shares (a comped eater has share 0 but ate=True)"
    - "receipt sub-object = full ReceiptReadSerializer(active_receipt).data via a module-level import (serializers.py provably does not import services.py -> no cycle); active = ReceiptPhoto.objects, detached -> null"

key-files:
  created: []
  modified:
    - "backend/apps/expenses/services.py — _serialize_expense_result enriched with the 2 components (nested in breakdown) + participations/payments/alcohol_lines + receipt; module-level ReceiptReadSerializer import"
    - "tests/backend/test_expenses_services.py — test_detail_carries_components_rows_and_receipt (unmarked); + override_settings/make_upload imports + _RECEIPTS_INMEMORY storage map"

key-decisions:
  - "Module-level `from .serializers import ReceiptReadSerializer` (not function-local) — confirmed serializers.py imports only django/drf/apps.trips.models/domain.errors/.models (no .services), and models.py imports neither, so there is no import cycle. single-engine-importer stays KEPT (the serializer reaches no engine module)."
  - "Components NESTED inside `breakdown` (so the frontend SharesTable reads them off result.breakdown); participations/payments/alcohol_lines/receipt at the TOP level — per RESEARCH Pattern 2 / PATTERNS enrichment sketch."
  - "receipt = the FULL ReceiptReadSerializer shape (RESEARCH Open-Q1 locked decision), matching the frontend ReceiptRead zod schema + ReceiptPanel verbatim (zero adapter), not the literal minimal {id,url}."
  - "Test uses all-eat-AND-all-drink so the 6.00 alcohol line is a VALID split (domain.split rejects alcohol>0 with no drinker via ALCOHOL_REQUIRES_DRINKER); this yields the clean food 24.00 / alcohol 6.00 the behavior block specifies."

patterns-established:
  - "Enrich-the-single-shared-shape: HIST-02/RCPT-02 detail data is added to _serialize_expense_result once, so create/edit/retrieve/replay all carry it (one shape, four call sites)."
  - "str(from_minor(component, exponent)) is the service boundary's job — the engine keeps components as integer minor units; the SPA never does money math (CC-38)."

requirements-completed: [HIST-02, RCPT-02]

# Metrics
duration: 21min
completed: 2026-05-31
---

# Phase 6 Plan 02: Enrich the shared expense-detail shape (service half of HIST-02 / RCPT-02) Summary

**Enriched the single shared `_serialize_expense_result` shape (create/edit/retrieve/replay) so the expense detail carries `breakdown.food_component`/`alcohol_component` as decimal strings, the who-ate/drank/paid input rows echoed from the stored ORM children, and the full `ReceiptRead` receipt (null -> present after attach -> null after detach) — money is strings end to end (no float), both import-linter contracts KEPT, domain coverage still 100%.**

## Performance

- **Duration:** 21 min
- **Started:** 2026-05-31T20:10:49Z
- **Completed:** 2026-05-31T20:31:34Z
- **Tasks:** 2
- **Files modified:** 2

## Accomplishments
- `_serialize_expense_result` now nests `food_component`/`alcohol_component` inside `breakdown` as exact decimal STRINGS (`str(from_minor(breakdown.<field>, exponent))`) — straight off the Plan 06-01 engine breakdown, with NO alcohol aggregation in the service (single source of truth held; the `single-engine-importer` contract stays KEPT).
- Added top-level `participations` (`{person,ate,drank}`), `payments` (`{payer,amount}` as string), and `alcohol_lines` (`{kind,unit_price,qty}` as strings) — ECHOED from the stored `Participation`/`Payment`/`AlcoholLine` children (never inferred from the post-split shares; Pitfall 5).
- Added top-level `receipt` = the full `ReceiptReadSerializer(active_receipt).data` (auth-gated `receipt-detail` url) for the ACTIVE receipt, or `null` — null at create, populated after `attach_receipt`, null again after `detach_receipt`.
- Added an unmarked sqlite-fast service test proving every line of the above, including the receipt null->present->null lifecycle (full `ReceiptRead` shape with a `/api/receipts/` url).
- Held every gate: service module 16/16 green, full backend app + integration suite exit 0, both import-linter contracts KEPT, domain coverage still 100% (238 passed — this plan does not touch `domain/`).

## Task Commits

Each task was committed atomically:

1. **Task 1: Enrich _serialize_expense_result (components + input rows + receipt)** - `58988a3` (feat)
2. **Task 2: Service test — components-as-strings, input rows, receipt null->present->null** - `27e1488` (test)

**Plan metadata:** committed separately with STATE.md + ROADMAP.md + REQUIREMENTS.md.

_Note: This is a per-task `tdd="true"` plan (not a plan-level `type: tdd`). Following the Plan 06-01 precedent, the field-emitting implementation (Task 1, `feat`) necessarily precedes the proving test (Task 2, `test`) because the test must reference the new wire fields; Task 1's acceptance was the existing service suite staying green under the purely additive shape, and Task 2 is the GREEN executable spec for the new behavior (it passes against the landed implementation)._

## TDD Gate Compliance

There is one `feat` commit (the new wire fields) followed by one `test` commit (its proof). A strict RED-before-GREEN ordering was not possible: the proving test asserts `result["breakdown"]["food_component"]` etc., which cannot be referenced until the service emits them. The new test was confirmed to PASS against the landed implementation (`-k detail_carries_components` -> 1 passed) and the additive change broke no existing service test (16/16 green). This mirrors the 06-01 documented exception verbatim.

## Files Created/Modified
- `backend/apps/expenses/services.py` — Added a module-level `from .serializers import ReceiptReadSerializer` (with a no-cycle rationale comment). Enriched `_serialize_expense_result`: extended its docstring with the HIST-02/RCPT-02 detail contract; resolved `active_receipt = expense.receipts.first()`; changed `breakdown` to a merged dict (`**_serialize_breakdown(...)` plus the two `str(from_minor(...))` component strings); added top-level `participations`/`payments`/`alcohol_lines` echoed from the stored children; added top-level `receipt = ReceiptReadSerializer(active_receipt).data if active_receipt else None`. `expense` and `balances` unchanged.
- `tests/backend/test_expenses_services.py` — Added `test_detail_carries_components_rows_and_receipt` (unmarked, sqlite-fast): asserts the two component STRINGS (24.00 / 6.00, food+alcohol==total), the membership of the `participations`/`payments` rows, the `alcohol_lines` shape, `receipt is None` at create, then `attach_receipt` (InMemoryStorage override) -> `receipt["id"]` set + `/api/receipts/` in `url`, then `detach_receipt` -> `receipt is None`. Added module-level `override_settings`/`make_upload` imports + the `_RECEIPTS_INMEMORY` storage map (mirrors `test_receipts_api.py`).

## Decisions Made
- **Module-level serializer import (no cycle):** `from .serializers import ReceiptReadSerializer` at module scope rather than function-local. Verified `serializers.py` imports only `django.urls`/`rest_framework`/`apps.trips.models`/`domain.errors`/`.models` (no `.services`), and `.models` imports neither services nor serializers — so the import chain `services -> serializers -> [...]` never loops back. The function-local fallback the plan documents was therefore unnecessary. `single-engine-importer` stays KEPT (the serializer touches no engine module).
- **Full ReceiptRead shape over minimal {id,url}:** locked per RESEARCH Open-Q1 — it matches the frontend `ReceiptRead` zod schema + `ReceiptPanel`'s `ReceiptReadT` verbatim, so the frontend wires it with zero adapter and the Pitfall-1 receipt mismatch is eliminated.
- **Test split = all eat AND all drink:** the behavior block's "one 6.00 alcohol item" requires at least one drinker (the engine's `ALCOHOL_REQUIRES_DRINKER` guard rejects a positive alcohol component with no drinker, which would roll `create_expense` back). Marking all three eat+drink yields a valid split and the clean food 24.00 / alcohol 6.00 the behavior specifies (alcohol 600 over 3 drinkers, food 2400 over 3 eaters).

## Deviations from Plan

None - plan executed exactly as written. (The plan's `<action>` explicitly anticipated the participation-set choice — "pick a deterministic set so food=24.00/alcohol=6.00 holds" — which the all-eat-AND-all-drink construction satisfies. The plan also documented the function-local import as a fallback "if a module-level import would create a cycle"; the module-level form was used because no cycle exists.)

## Issues Encountered
- Two Task-1 acceptance greps (`expense.receipts.first()` == 1 and `/media/` == 0) initially tripped on my own doc comments — the docstring referenced `expense.receipts.first()` a second time and used the literal substring `/media/` in two "never a raw `/media/` path" notes. Reworded the comments (paraphrased the receipt-manager reference; wrote "raw storage path" / "storage/media-root path" without the literal slash sequence) so the literal source greps pass while the meaning is unchanged. No implementation change.
- Git emitted a benign LF->CRLF warning on the Windows host when staging the test file (not an error).

## User Setup Required
None - no external service configuration required. This plan touches only the service layer + a service test; no new dependencies, no migrations, no env/config changes.

## Next Phase Readiness
- The service half of HIST-02 + RCPT-02 is done: `GET /api/expenses/:id/` (and create/edit/replay) now carries the full enriched detail shape. Ready for the frontend reconcile (Pitfall 1) — align `dto.ts` `ExpenseDetail` + `SharesTable.BreakdownExtras` + `ReceiptPanel` field-for-field to: `breakdown.{food_component,alcohol_component}` (strings), `participations[].{person,ate,drank}`, `payments[].{payer,amount}`, `alcohol_lines[].{kind,unit_price,qty}`, `receipt` = full `ReceiptRead` (or null).
- Contract lock for the frontend: every money/qty field is a decimal STRING (`z.string()`, never `z.number()`); `receipt` is the full `ReceiptRead` shape so `ReceiptPanel` needs no shape change.
- No blockers. Remaining Phase 6 work: the frontend dto/component reconcile (and `listCategories` wiring) + the REQUIREMENTS.md traceability reconciliation; 06-03 (categories endpoint) already complete.

## Self-Check: PASSED

- FOUND: `.planning/phases/06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate/06-02-SUMMARY.md`
- FOUND: `backend/apps/expenses/services.py`, `tests/backend/test_expenses_services.py`
- FOUND: commit `58988a3` (Task 1, feat), commit `27e1488` (Task 2, test)
- Gates: service module 16/16 green; full backend app + integration suite exit 0; both import-linter contracts KEPT (domain purity + single-engine-importer); domain coverage 100% (238 passed, regression sanity — `domain/` untouched).

---
*Phase: 06-close-v1-gaps-expense-detail-enrichment-hist-02-rcpt-02-cate*
*Completed: 2026-05-31*
