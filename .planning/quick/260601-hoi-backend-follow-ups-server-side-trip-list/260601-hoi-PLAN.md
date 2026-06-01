---
phase: quick-260601-hoi
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - backend/apps/trips/views.py
  - backend/apps/expenses/views.py
  - backend/apps/expenses/services.py
  - tests/backend/test_trip_setup_api.py
  - tests/backend/test_expenses_idor.py
  - tests/backend/test_settlements_api.py
  - tests/backend/test_person_write_api.py
autonomous: true
requirements: [BACKEND-FOLLOWUP-TRIP-FILTER, BACKEND-FOLLOWUP-RU-SEED]

must_haves:
  truths:
    - "GET /api/persons/?trip=A returns only trip A's persons for a user who is a member of trips A and B"
    - "GET /api/expenses/?trip=A returns only trip A's expenses (excludes trip B)"
    - "GET /api/settlements/?trip=A returns only trip A's settlements (excludes trip B)"
    - "Membership scoping (the IDOR guard) still applies in every queryset branch"
    - "A newly set-up trip seeds categories with Russian names (Еда / Магазин / Экскурсия)"
  artifacts:
    - path: "backend/apps/trips/views.py"
      provides: "PersonViewSet.get_queryset with additive ?trip= narrowing"
      contains: "query_params.get(\"trip\")"
    - path: "backend/apps/expenses/views.py"
      provides: "ExpenseViewSet + SettlementViewSet get_queryset additive ?trip= narrowing"
      contains: "query_params.get(\"trip\")"
    - path: "backend/apps/expenses/services.py"
      provides: "_DEFAULT_CATEGORIES with Russian names"
      contains: "Еда"
  key_links:
    - from: "PersonViewSet.get_queryset"
      to: "TripScopedQuerysetMixin.get_queryset"
      via: "super().get_queryset() preserves membership scope before trip_id narrowing"
      pattern: "super\\(\\)\\.get_queryset"
    - from: "ExpenseViewSet.get_queryset"
      to: "Expense.all_objects / Expense.objects manager switch"
      via: "trip_id narrowing applied AFTER the membership-scoped distinct() without touching the manager switch"
      pattern: "filter\\(trip_id="
---

<objective>
Land the root-cause backend fixes deferred after the 2026-06-01 visual-QA session, formalizing the
approved plan at `C:\Users\Admin\.claude\plans\shimmying-singing-crystal.md` (authoritative — do not
re-derive).

TASK 1: PersonViewSet / ExpenseViewSet / SettlementViewSet currently scope their lists only by trip
*membership*, so a user with ≥2 trips sees rows from all their trips (leaking into participant
counts, add-expense chips/payer pickers, and the history feed, and breaking cursor pagination). Add
an **additive** `?trip=N` narrowing that mirrors CategoryViewSet — keep membership scope as the IDOR
guard, narrow by `trip_id` only when `?trip=` is present.

TASK 2: New trips seed default categories with English names; the UI is Russian. Seed the Russian
names directly at the source.

Purpose: Correctness (lists reflect the active trip only) + native Russian seeding, without weakening
the membership IDOR boundary.
Output: Two atomic commits — (1) filtering + regression tests; (2) Russian seeding + assertion update.
</objective>

<execution_context>
@C:/Users/Admin/Desktop/trip-budget-planner/.claude/get-shit-done/workflows/execute-plan.md
</execution_context>

<context>
@.planning/STATE.md
@./CLAUDE.md

# Reference pattern (the working ?trip= filter)
@backend/apps/expenses/views.py
@backend/apps/trips/views.py
@backend/apps/common/mixins.py
@backend/apps/expenses/services.py
@tests/backend/test_trip_setup_api.py
@tests/backend/test_expenses_idor.py
</context>

<tasks>

<task type="auto">
  <name>Task 1: Server-side ?trip= list filtering (additive) + cross-trip isolation regression tests</name>
  <files>backend/apps/trips/views.py, backend/apps/expenses/views.py, tests/backend/test_expenses_idor.py, tests/backend/test_settlements_api.py, tests/backend/test_person_write_api.py</files>
  <action>
Apply an additive `?trip=` filter on three viewsets. Keep the membership scope (the IDOR guard)
unchanged in every branch; narrow by `trip_id` only when the `trip` query param is present. The
filter is a no-op for pk-based detail actions (retrieve/update/destroy/restore carry no `?trip=`), so
the all_objects/objects manager switch in Expense/Settlement stays untouched.

PersonViewSet (backend/apps/trips/views.py, the class at ~81 with NO get_queryset today): add a
get_queryset that calls super().get_queryset() (resolves to TripScopedQuerysetMixin — membership
scope), reads self.request.query_params.get("trip"), and when it is not None narrows with
qs.filter(trip_id=trip_id), then returns qs. _SoftDeleteDestroyMixin defines no get_queryset, so
super() correctly resolves to the mixin.

ExpenseViewSet (backend/apps/expenses/views.py get_queryset ~148-159): capture the existing
`base.filter(trip__memberships__user=self.request.user).distinct()` into a local qs, then append the
same `trip_id = self.request.query_params.get("trip"); if trip_id is not None: qs =
qs.filter(trip_id=trip_id)` block before returning. Preserve the all_objects/objects manager switch.

SettlementViewSet (backend/apps/expenses/views.py get_queryset ~373-386): identical addition.

Mirror CategoryViewSet's parity exactly — do NOT add a guard for non-numeric trip ids (same latent
behavior CategoryViewSet already has; the client only sends numeric ids). Do NOT touch the frontend —
the client band-aid filters stay as defense-in-depth.

Add one cross-trip isolation regression test per viewset. Pattern: one user, two trips A and B each
with its own person / expense / settlement; assert GET /api/<resource>/?trip=<A.id> returns only A's
rows and excludes B's. Use existing UserFactory and direct Category.objects.create. For expenses,
reuse the `_trip_with_expense(owner, name=...)` helper in test_expenses_idor.py (it builds
trip+category+actor+expense — call it twice for trips A and B). Place: persons test in
tests/backend/test_person_write_api.py; expenses test in tests/backend/test_expenses_idor.py;
settlements test in tests/backend/test_settlements_api.py.
  </action>
  <verify>
    <automated>python -m pytest tests/backend/test_expenses_idor.py tests/backend/test_settlements_api.py tests/backend/test_person_write_api.py -q</automated>
  </verify>
  <done>All three viewsets honor `?trip=` additively; the three new regression tests pass and prove a two-trip user gets only the requested trip's rows; existing membership/IDOR tests still pass; manager switch untouched. Commit atomically: "feat(backend): server-side ?trip= list filtering on Person/Expense/Settlement viewsets".</done>
</task>

<task type="auto">
  <name>Task 2: Seed Russian default category names + update seeded-name assertion</name>
  <files>backend/apps/expenses/services.py, tests/backend/test_trip_setup_api.py</files>
  <action>
Change `_DEFAULT_CATEGORIES` at backend/apps/expenses/services.py:1056 from
`(("Food", True), ("Store", False), ("Excursion", False))` to
`(("Еда", True), ("Магазин", False), ("Экскурсия", False))`. The (name, supports_alcohol) tuple
shape and ordering are unchanged — category logic keys only off supports_alcohol, never the name
string, so the rename is cosmetic and safe. No data migration for existing trips (out of scope;
categoryLabel.ts already renders English rows in Russian). No frontend change — categoryLabel.ts
passes already-Russian names through unchanged.

Update the ONLY test asserting seeded names: tests/backend/test_trip_setup_api.py:86 — change
`{"Food": True, "Store": False, "Excursion": False}` to
`{"Еда": True, "Магазин": False, "Экскурсия": False}`. Leave all other test files alone — they
create Food/Store fixtures by hand and assert those same fixture names (consistent, not seeded).
  </action>
  <verify>
    <automated>python -m pytest tests/backend/test_trip_setup_api.py -q</automated>
  </verify>
  <done>New trips seed Еда/Магазин/Экскурсия; the trip-setup assertion passes; no other test regresses. Commit atomically: "feat(backend): seed Russian default category names".</done>
</task>

</tasks>

<verification>
1. Targeted (sqlite-fast default, PowerShell):
   `python -m pytest tests/backend/test_trip_setup_api.py tests/backend/test_expenses_idor.py tests/backend/test_settlements_api.py tests/backend/test_person_write_api.py -q`
2. Full backend suite (catch any fixture assuming English seeds):
   `python -m pytest -q`
3. Live (deferred — needs Docker, not runnable locally): rebuild `web`, then for a user owning two
   trips confirm `GET /api/persons/?trip=N`, `/api/expenses/?trip=N`, `/api/settlements/?trip=N`
   each return only trip N's rows, and a new trip's `GET /api/categories/?trip=N` returns Russian names.
</verification>

<success_criteria>
- PersonViewSet, ExpenseViewSet, SettlementViewSet narrow lists by `?trip=` additively over membership scope.
- Three new cross-trip isolation regression tests pass.
- New trips seed Russian category names; the single seeded-name assertion is updated.
- `python -m pytest -q` is green.
- Two atomic local commits (filtering+tests; seeding+assertion). Local repo only — never push.
</success_criteria>

<output>
Create `.planning/quick/260601-hoi-backend-follow-ups-server-side-trip-list/260601-hoi-SUMMARY.md` when done.
</output>
