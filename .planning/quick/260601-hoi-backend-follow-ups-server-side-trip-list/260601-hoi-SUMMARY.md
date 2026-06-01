---
phase: quick-260601-hoi
plan: 01
subsystem: backend
tags: [api, idor, trip-filter, i18n, seeding]
requires: []
provides:
  - "PersonViewSet/ExpenseViewSet/SettlementViewSet additive ?trip= list filtering"
  - "Russian default category seeding (Еда/Магазин/Экскурсия)"
affects:
  - backend/apps/trips/views.py
  - backend/apps/expenses/views.py
  - backend/apps/expenses/services.py
tech-stack:
  added: []
  patterns:
    - "Additive ?trip= narrowing over membership-scoped queryset (mirrors CategoryViewSet)"
key-files:
  created: []
  modified:
    - backend/apps/trips/views.py
    - backend/apps/expenses/views.py
    - backend/apps/expenses/services.py
    - tests/backend/test_expenses_idor.py
    - tests/backend/test_settlements_api.py
    - tests/backend/test_person_write_api.py
    - tests/backend/test_trip_setup_api.py
decisions:
  - "?trip= is additive over the membership scope — the IDOR guard is preserved in every queryset branch; the Expense/Settlement all_objects/objects manager switch is untouched."
  - "Default category rename is cosmetic — category logic keys only off supports_alcohol, never the name string; no data migration for existing trips (out of scope)."
metrics:
  duration: ~10 min
  completed: 2026-06-01
---

# Quick Task 260601-hoi: Backend follow-ups — server-side ?trip= list filtering + Russian seeding Summary

Added an additive `?trip=N` narrowing to `PersonViewSet`, `ExpenseViewSet`, and `SettlementViewSet`
(mirroring `CategoryViewSet`) so a user who belongs to ≥2 trips sees only the requested trip's rows,
and switched the default-category seed names to Russian (Еда / Магазин / Экскурсия) at the source.

## What was done

### Task 1 — Server-side `?trip=` list filtering (commit `b9a7ec2`)
- `PersonViewSet`: added a `get_queryset` that calls `super().get_queryset()` (resolves to
  `TripScopedQuerysetMixin` — `_SoftDeleteDestroyMixin` defines none), then narrows by
  `trip_id` when `?trip=` is present.
- `ExpenseViewSet.get_queryset`: captured the membership-scoped `distinct()` into a local `qs`, then
  appended the `?trip=` narrowing. The `all_objects`/`objects` manager switch is preserved.
- `SettlementViewSet.get_queryset`: identical addition.
- Membership scope (the IDOR guard) is applied in every branch; the filter is a no-op on pk-based
  detail actions (retrieve/update/destroy/restore carry no `?trip=`).
- Added one cross-trip isolation regression test per viewset (a two-trip user gets only the requested
  trip's rows): `test_person_list_trip_filter_isolates_to_requested_trip`,
  `test_expense_list_trip_filter_isolates_to_requested_trip`,
  `test_settlement_list_trip_filter_isolates_to_requested_trip`.

### Task 2 — Russian default category seeding (commit `b60c6d8`)
- `_DEFAULT_CATEGORIES` changed from `(("Food", True), ("Store", False), ("Excursion", False))` to
  `(("Еда", True), ("Магазин", False), ("Экскурсия", False))`. Tuple shape and ordering unchanged;
  the rename is cosmetic (logic keys only off `supports_alcohol`).
- Updated the single seeded-name assertion in `tests/backend/test_trip_setup_api.py`.

## Deviations from Plan

None — plan executed exactly as written.

## Verification

- Targeted Task 1: `python -m pytest tests/backend/test_expenses_idor.py tests/backend/test_settlements_api.py tests/backend/test_person_write_api.py -q` — 43 passed.
- Targeted Task 2: `python -m pytest tests/backend/test_trip_setup_api.py -q` — 11 passed.
- Full suite: `python -m pytest -q` — 465 passed, 0 failed, 0 errors, 0 skipped (421.76s, sqlite-fast).
- Live Docker verification deferred (no Docker daemon on the dev host).

## Self-Check: PASSED

- FOUND: backend/apps/trips/views.py (PersonViewSet.get_queryset)
- FOUND: backend/apps/expenses/views.py (Expense + Settlement get_queryset)
- FOUND: backend/apps/expenses/services.py (_DEFAULT_CATEGORIES = Еда/Магазин/Экскурсия)
- FOUND commit b9a7ec2 (Task 1)
- FOUND commit b60c6d8 (Task 2)
