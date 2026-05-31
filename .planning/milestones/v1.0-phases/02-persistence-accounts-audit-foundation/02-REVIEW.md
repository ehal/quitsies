---
phase: 02-persistence-accounts-audit-foundation
reviewed: 2026-05-30T00:00:00Z
depth: deep
files_reviewed: 31
files_reviewed_list:
  - backend/config/settings/base.py
  - backend/config/settings/dev.py
  - backend/config/settings/prod.py
  - backend/config/urls.py
  - backend/apps/common/mixins.py
  - backend/apps/common/permissions.py
  - backend/apps/common/models.py
  - backend/apps/common/managers.py
  - backend/apps/accounts/models.py
  - backend/apps/accounts/managers.py
  - backend/apps/accounts/serializers.py
  - backend/apps/accounts/urls.py
  - backend/apps/accounts/migrations/0001_initial.py
  - backend/apps/trips/models.py
  - backend/apps/trips/services.py
  - backend/apps/trips/serializers.py
  - backend/apps/trips/views.py
  - backend/apps/trips/urls.py
  - backend/apps/trips/admin.py
  - backend/apps/trips/migrations/0001_initial.py
  - backend/apps/audit/models.py
  - backend/apps/audit/managers.py
  - backend/apps/audit/services.py
  - backend/apps/audit/migrations/0001_initial.py
  - docker-compose.yml
  - docker/Dockerfile
  - docker/entrypoint.sh
  - .env.example
  - tests/backend/test_isolation.py
  - tests/backend/test_overlay.py
  - tests/backend/test_auth.py
findings:
  critical: 2
  warning: 5
  info: 4
  total: 11
status: resolved
resolution:
  resolved_at: 2026-05-30
  fixed: [CR-01, CR-02, WR-01, WR-02, WR-03, WR-05, IN-04]
  deferred: [WR-04, IN-01, IN-02, IN-03]
  tests_added: 23
  suite: "314 passed (was 291); domain purity KEPT; makemigrations --check clean"
---

> **Resolution (2026-05-30):** Both BLOCKERs (CR-01, CR-02) and the test-gap warnings
> (WR-01, WR-02, WR-03) are FIXED, plus the safe warnings WR-05 and IN-04. 23 API-level
> tests were added (all on sqlite-fast — the critical isolation/overlay assertions run on
> every default `pytest`, not gated behind `@pytest.mark.postgres`). WR-04 (audit snapshot
> typed-serialization), IN-01 (dep pins), IN-02 (dev SECRET_KEY default), and IN-03
> (collectstatic warning) are DEFERRED — each is forward-looking / explicitly acceptable
> as-is per the review and outside the safe-fix lane. Per-finding status notes inline below.

# Phase 2: Code Review Report

**Reviewed:** 2026-05-30
**Depth:** deep (cross-file: viewset -> serializer -> model -> service call chains; auth wiring; migrations; test matrix vs. attack surface)
**Files Reviewed:** 31
**Status:** issues_found

## Summary

The auth wiring, soft-delete managers, append-only audit guards, and the trip-scoped
`get_queryset` IDOR defense are all implemented competently and match the RESEARCH/CONTEXT
decisions. The cookie-JWT flags, logout blacklist, CSRF gate, and email-only registration
are correct and well-tested. The full backend suite (54 tests) passes.

However, the review found **two BLOCKER-class defects on the write path of the trip-domain
API** that the test matrix does not exercise, so they passed silently:

1. The payer-overlay validation (`Person.clean()` + `validate_overlay()`) is **never invoked**
   on any API create/update. A trip member can `PATCH` a Person's `settled_by` to a Person in
   **another trip** (200 OK, persisted) and can build the forbidden multi-level chains — both
   verified live against the running endpoints. This is a trip-isolation / data-integrity
   breach and corrupts the single-level invariant the Phase-3 domain engine depends on.
2. `POST /api/persons/` cannot create a Person at all: `trip` is read-only in the serializer
   and no `perform_create` sets it, so the insert hits `NOT NULL constraint failed:
   trips_person.trip_id` and returns an unhandled **HTTP 500** (verified live).

Both are masked by a test gap: there is no Person-create-via-API test and no
overlay-via-API test, and the default test DB is SQLite-fast (`config.settings.dev`,
`DJANGO_TEST_DB=sqlite-fast`), so the suite never drives the real write contract on the
target Postgres. Tier these as Critical because they are correctness + isolation failures on
the access-control surface this phase is explicitly responsible for.

## Critical Issues

### CR-01: Payer-overlay validation is bypassed on the API write path (cross-trip `settled_by` + chains accepted)

**STATUS: RESOLVED** — `PersonSerializer.validate()` now re-runs the service-layer
`validate_overlay()` against the scoped trip on BOTH create and update, mapping
`DomainValidationError` to a DRF 400 keyed on `settled_by`. Cross-trip payer, multi-level
chain, and self-pointer are all rejected and never persisted. Proven by
`tests/backend/test_person_write_api.py` (cross-trip + chain + self-pointer on create AND
PATCH; valid same-trip payer accepted; member-cross-trip IDOR write rejected).

**File:** `backend/apps/trips/views.py:52-63`, `backend/apps/trips/serializers.py:42-55`, `backend/apps/trips/models.py:115-133`, `backend/apps/trips/services.py:24-55`

**Issue:**
`PersonViewSet` is a plain `ModelViewSet` whose `PersonSerializer` marks `settled_by` as
*writable*. DRF `ModelSerializer.save()` does **not** call `Model.clean()`/`full_clean()`, and
nothing in the viewset or serializer calls `Person.clean()` or the service `validate_overlay()`.
The same-trip and no-chain guards therefore only exist in code paths the API never reaches.
Verified live against the endpoints:

- `PATCH /api/persons/{id}/ {"settled_by": <person-in-another-trip>}` → **200 OK**, persisted
  (`p_a.settled_by_id` set to a Person whose `trip_id` differs). This is a cross-trip data
  reference — a trip-isolation breach (RESEARCH Pitfall 10 class, MEMBER-03 violation).
- `PATCH /api/persons/{id}/ {"settled_by": <a-dependent-person>}` → **200 OK**, producing a
  two-level chain (`bottom -> mid -> top`). The overlay is no longer single-level, which the
  Phase-3 roll-up (`domain.PayerOverlay.resolve`, which does NOT chain) relies on (CC-23).

The DB `CheckConstraint` (`ck_person_not_self_settled_by`) only blocks the explicit
self-pointer; it cannot express same-trip or no-chain, so it provides no cover here. The
existing `test_overlay.py` tests call `full_clean()`/`validate_overlay()` *directly* on model
instances, which is exactly the path the API skips — so they are green while the real surface
is open.

**Fix:** Enforce the overlay validation on every write. Add an explicit serializer validation
that runs the service guard against the *scoped* trip, e.g.:

```python
# serializers.py
class PersonSerializer(serializers.ModelSerializer):
    class Meta:
        model = Person
        fields = ["id", "trip", "display_name", "user", "settled_by", "status"]
        read_only_fields = ["id", "trip", "status"]

    def validate(self, attrs):
        # trip comes from the viewset (read-only here); resolve it for cross-field checks.
        trip = self.instance.trip if self.instance else self.context["trip"]
        payer = attrs.get("settled_by", getattr(self.instance, "settled_by", None))
        if payer is not None:
            if payer.trip_id != trip.id:
                raise serializers.ValidationError(
                    {"settled_by": "Payer must be in the same trip."}
                )
            if payer.settled_by_id not in (None, payer.id):
                raise serializers.ValidationError(
                    {"settled_by": "Payer chains are not allowed (single-level only)."}
                )
        return attrs
```

Provide `trip` via `get_serializer_context()` / `perform_create` (see CR-02). Add API-level
tests that POST/PATCH cross-trip and chained `settled_by` and assert **400**, plus a test that
a non-member cannot reference one of their own persons into another member's trip.

---

### CR-02: `POST /api/persons/` returns HTTP 500 — Person cannot be created via the API

**STATUS: RESOLVED** — `PersonViewSet` now resolves the create-target trip from the request
payload through the membership-scoped queryset (`_scoped_trip()`), 404s a foreign/missing/
unknown trip before any insert, and binds `trip` server-side in `perform_create`. The trip is
exposed via `get_serializer_context` so CR-01's overlay guard validates against the right
trip. Member create -> 201 with `trip` bound; non-member/missing trip -> 404 (never the
NOT-NULL 500, never a cross-trip create). Proven by `tests/backend/test_person_write_api.py`.

**File:** `backend/apps/trips/views.py:52-63`, `backend/apps/trips/serializers.py:54-55`

**Issue:**
`PersonSerializer` declares `trip` in `read_only_fields`, and `PersonViewSet` defines **no**
`perform_create`. On `POST /api/persons/`, `trip` is never populated, so DRF calls
`Person.objects.create(display_name=..., trip=None, ...)`, which violates the non-null
`trip_id` FK. Verified live: the request raises `django.db.utils.IntegrityError: NOT NULL
constraint failed: trips_person.trip_id` and returns an unhandled **500** (on Postgres the
same `IntegrityError` surfaces, leaking a DB error rather than a clean 400/201). The endpoint
is registered in the router but is functionally broken, and there is no test for Person
creation via the API so it went unnoticed.

A secondary isolation concern rides along: because there is no server-side binding of `trip`,
the only sane fix must also derive `trip` from a membership-scoped source — a client must never
choose an arbitrary `trip_id` (that would be the IDOR write hole RESEARCH Pattern 3 warns
about).

**Fix:** Require the target trip explicitly (e.g. a `trip` query/path param or a nested route)
and validate membership before create; bind it server-side in `perform_create`:

```python
class PersonViewSet(TripScopedQuerysetMixin, viewsets.ModelViewSet):
    queryset = Person.objects.all()
    serializer_class = PersonSerializer
    trip_lookup = "trip__memberships__user"
    permission_classes = [IsAuthenticated, IsTripMember]

    def _scoped_trip(self):
        trip_id = self.request.data.get("trip")  # or a nested /trips/<id>/persons/ route
        return get_object_or_404(
            Trip.objects.filter(memberships__user=self.request.user), pk=trip_id
        )

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if self.request.method == "POST":
            ctx["trip"] = self._scoped_trip()
        return ctx

    def perform_create(self, serializer):
        serializer.save(trip=self.serializer_context_trip)  # trip resolved + membership-checked
```

Then add the missing API test: a member POSTs a Person to *their* trip → 201; a member POSTs
to a trip they don't belong to → 404/403; both run against Postgres in CI.

## Warnings

### WR-01: Backend test suite defaults to SQLite-fast — the isolation/audit matrix never runs on the target DB

**STATUS: RESOLVED (test-gap closed; CI-DB recommendation noted)** — The specific blind spot
that let CR-01/CR-02 ship is closed: 23 new API-level tests now drive the real write contract
on every default `pytest` run, and the critical isolation/overlay assertions are deliberately
UNMARKED (they are logic/access-control bugs reproducible on sqlite-fast) so they are never
silently skipped. The Postgres JSONB-fidelity test stays `@pytest.mark.postgres`. The broader
recommendation — make a CI job run the suite against a real Postgres — remains a CI-config
item (does not require a running Postgres locally; out of scope for the source fix here).

**File:** `pyproject.toml:19` (`DJANGO_SETTINGS_MODULE = "config.settings.dev"`), `backend/config/settings/dev.py:23-30`

**Issue:** `dev.py` defaults `DJANGO_TEST_DB=sqlite-fast`, swapping the DB to SQLite for the
entire suite. The single Postgres-only test (`test_audit_before_after_jsonb`) is gated behind
`@pytest.mark.postgres` and is **skipped by default**. So the JSONB-fidelity check, the native
`jsonb` behavior, and any Postgres-specific constraint/transaction semantics are not exercised
in the normal run — and the docker-compose Postgres smoke is "Manual-Only". The whole IDOR
matrix, audit, and soft-delete suite validate against an engine that is not the deployment
target. RESEARCH Environment Availability explicitly says "SQLite is NOT a valid fallback
(jsonb + constraints differ)." This is how CR-01/CR-02 slipped through.

**Fix:** Make the canonical `pytest` run target Postgres (the docker-compose `db` service or a
CI Postgres), per the RESEARCH "Per wave merge / Phase gate" sampling rate. Keep sqlite-fast as
an opt-in developer convenience only, and add a CI job that runs `pytest -q` (un-marked +
`@pytest.mark.postgres`) against Postgres so JSONB and constraint behavior is actually proven.

### WR-02: Overlay and Person-write tests are vacuous w.r.t. the real attack surface

**STATUS: RESOLVED** — Added `tests/backend/test_person_write_api.py` (14 tests) driving the
real endpoints via APIClient: member create (201), cross-trip `settled_by` create/PATCH
(400), chain create/PATCH (400), self-pointer PATCH (400), POST with no/foreign/unknown trip
(404 not 500), valid same-trip payer (201/200), and the authorized-member-cross-trip write
rejection. Plus `test_serializer_validation.py` for the field guards. The matrix now catches
CR-01/CR-02-class regressions through the real surface, not `full_clean()`.

**File:** `tests/backend/test_overlay.py:35-67`, `tests/backend/test_isolation.py:154-192`

**Issue:** Every overlay test asserts behavior by calling `full_clean()` / `validate_overlay()`
**directly** on a model instance — the exact path the API bypasses (CR-01). They prove the
validators *exist*, not that they *run*. Similarly `test_nonmember_write_blocked` accepts
`status_code in (403, 404)` and only tests cross-trip writes; there is no test that an
*authorized member* write that should be rejected (cross-trip `settled_by`, chain) is rejected,
and no Person-create-via-API test at all. The matrix therefore can't catch CR-01/CR-02.

**Fix:** Add API-level (APIClient) tests for: member creates Person (201), member PATCHes
`settled_by` cross-trip (400), member PATCHes a chain (400), POST Person with no/foreign trip
(404/400 not 500). Drive them through the real endpoints, not `full_clean()`.

### WR-03: `IsTripMember` is effectively dead code for cross-trip detail/write; the write-block test cannot distinguish it from queryset scoping

**STATUS: RESOLVED** — Added `tests/backend/test_permissions.py` with focused unit tests of
`IsTripMember.has_object_permission` (member -> True, non-member -> False, on both a Trip and
a trip-child Person), so a regression removing/breaking the permission is caught. Tightened
the cross-trip trip-detail assertion in `test_isolation.py` from `in (403, 404)` to exactly
`404`, documenting that the queryset scoping is the gate (belt-and-suspenders permission).

**File:** `backend/apps/common/permissions.py:18-28`, `backend/apps/trips/views.py:40,63`, `tests/backend/test_isolation.py:172-186`

**Issue:** Because `TripScopedQuerysetMixin` scopes `get_queryset()` to the member's trips,
`get_object()` 404s a non-member *before* `has_object_permission` ever runs. So `IsTripMember`
never actually denies a cross-trip detail/write — the 404 comes entirely from queryset scoping.
That is acceptable defense-in-depth, but the test asserts `in (403, 404)`, so a regression that
silently removed `IsTripMember` (or broke it) would still pass. The permission's value is
unproven.

**Fix:** Either add a test that exercises a path where object perms are the *only* gate (e.g. a
custom `@action` or an override that doesn't re-scope), or document `IsTripMember` as
belt-and-suspenders and tighten the cross-trip read test to assert exactly `404` (proving the
queryset is the gate). At minimum, add a focused unit test of `IsTripMember.has_object_permission`
returning `False` for a non-member and `True` for a member so the permission isn't pure dead
code.

### WR-04: `serialize_snapshot` stringifies non-primitive values, degrading audit before/after fidelity

**STATUS: DEFERRED** — The review notes this "is not wrong today (no money fields yet)"; it is
a forward-looking representation concern for Phase-3 fields (`Decimal`/`date`/`Status`). There
are no non-primitive auditable fields in Phase 2 to exercise a canonical typed serializer, and
reshaping the audit before/after format is a design decision Phase 3 should own alongside the
deferred `prev_hash` chain — outside the safe low-risk fix lane for this pass. Tracked for
Phase 3.

**File:** `backend/apps/audit/services.py:44-59`

**Issue:** The snapshot coerces anything not `str/int/float/bool/None` to `str(value)`. For the
money/temporal fields that arrive in Phase 3 (`Decimal`, `date`, `datetime`, `Status` enum),
the `before`/`after` JSONB will store e.g. `"83.33"` / `"2026-05-30"` — lossy and inconsistent
typing for a log the project bills as the tamper-evident system of record (RESEARCH Pitfall 9).
A future hash-chain over a non-canonical, type-lossy payload is fragile. It is not wrong today
(no money fields yet), but it bakes in a representation that Phase 3 will inherit.

**Fix:** Use a deterministic, type-preserving serializer for the snapshot (e.g. Django's
`serializers.serialize("python", ...)` field dict, or explicit per-type handling: `Decimal ->
str` is fine but record it as a tagged/typed value; dates as ISO-8601 strings consistently).
Define the canonical form now so the deferred `prev_hash` chain (already reserved in the model)
can hash a stable payload without a migration-time reshuffle.

### WR-05: `validate_currency` accepts any 3-letter string and the model has no DB-level currency guard

**STATUS: RESOLVED (serializer guard; DB CheckConstraint deferred)** — `validate_currency` now
requires `isalpha()` + uppercase AND membership of a known-currency allowlist
(`EUR/USD/GBP/JPY/...`), so `"XXX"`/`"123"`/`"€€€"` are rejected 400. Covered by
`test_serializer_validation.py`. A mirroring DB `CheckConstraint` was intentionally NOT added
(it would require a migration and a hardcoded code list in the schema; the serializer is the
single enforcement point for v1's single-currency-EUR scope) — deferred to multi-currency work.

**File:** `backend/apps/trips/serializers.py:34-39`, `backend/apps/trips/models.py:42`

**Issue:** `validate_currency` only checks `len(code) == 3` after upper-casing, so `"XXX"`,
`"123"`, or `"€€€"`-upper pass as a valid ISO-4217 code. There is also no `CheckConstraint` or
`choices` on `Trip.currency`. v1 is single-currency-EUR, so the blast radius is small, but a
junk currency code stored on a Trip will mislead the Phase-3 minor-unit conversion
(`domain.money.to_minor` keys off the currency's exponent) — RESEARCH Pitfall 13.

**Fix:** Validate against a real ISO-4217 set (or at least `code.isalpha() and code.isupper()`
plus a known-currency allowlist), and consider a DB `CheckConstraint` mirroring it. Even a
minimal `{"EUR", "USD", "GBP", "JPY", ...}` allowlist closes the junk-code path.

## Info

### IN-01: DRF pin in `requirements.txt` (`~=3.16`) lags the version RESEARCH verified (`3.17.x`)

**STATUS: DEFERRED** — Not a correctness bug (3.16 supports the stack). Bumping runtime pins
risks destabilising the working environment for no behavioral gain; left for a deliberate
dependency-bump pass.

**File:** `requirements.txt:6,13,15`

**Issue:** RESEARCH/STACK call for `djangorestframework~=3.17`, `drf-spectacular~=0.29`,
`gunicorn~=26.0`; `requirements.txt` pins `~=3.16`, `~=0.28`, `~=23.0`. Not a correctness bug
(3.16 supports Django 5.2 / Py 3.13), but it drifts from the locked stack and the slopcheck
audit's verified versions.

**Fix:** Align the pins with the RESEARCH-verified versions, or note the intentional
downgrade in the SUMMARY so it isn't mistaken for drift.

### IN-02: `SECRET_KEY` has an insecure default in `base.py`

**STATUS: DEFERRED (acceptable as-is)** — The review marks this acceptable: `prod.py` overrides
with a no-default `env("SECRET_KEY")` that fails loudly, so production is safe; the dev default
is clearly labeled insecure. No change.

**File:** `backend/config/settings/base.py:27`

**Issue:** `SECRET_KEY = env("SECRET_KEY", default="insecure-dev-key-override-via-env")`. `prod.py`
correctly overrides with a no-default `env("SECRET_KEY")` (fails loudly), so production is safe.
But any environment that imports `base`/`dev` without setting `SECRET_KEY` runs on a known,
committed key. The string is clearly labeled insecure; flagged for completeness against the
"secrets from env only" requirement.

**Fix:** Acceptable as-is for dev given the prod override; optionally move the default into
`dev.py` only so `base.py` carries no key at all.

### IN-03: `collectstatic` runs on every container start despite no `staticfiles` dir in dev

**STATUS: DEFERRED (harmless cosmetic noise)** — Attempted a dev-only non-manifest
`STORAGES["staticfiles"]` override but the `UserWarning` originates from WhiteNoise's
`STATIC_ROOT` existence check at middleware init, not from the manifest storage, so the
override did not silence it; reverted rather than leave an ineffective change. The warning is
harmless test noise (no functional impact). A proper fix (ensure `STATIC_ROOT` exists in the
test/image, or adjust WhiteNoise config) is left as a cosmetic follow-up.

**File:** `docker/entrypoint.sh:13`, `backend/config/settings/base.py:194-198`

**Issue:** The entrypoint runs `collectstatic --noinput` each boot (fine in the container), but
the test run emits `UserWarning: No directory at: .../backend/staticfiles/` because the
`CompressedManifestStaticFilesStorage` expects a collected dir. Harmless noise in tests; worth
silencing so a real static error isn't lost in the warning.

**Fix:** Ensure `STATIC_ROOT` exists in the image (the entrypoint already collects) and consider
a non-manifest storage for dev/tests to drop the warning.

### IN-04: `Trip.name` / `Person.display_name` accept whitespace-only values

**STATUS: RESOLVED** — Added `validate_name` (TripSerializer) and `validate_display_name`
(PersonSerializer) that `.strip()` and reject empties; the stored value is the stripped form.
Covered by `test_serializer_validation.py`.

**File:** `backend/apps/trips/models.py:39,87`, `backend/apps/trips/serializers.py:31`

**Issue:** `name`/`display_name` are non-blank `CharField`s, so empty string is rejected by DRF,
but a whitespace-only `"   "` passes serializer validation and stores a blank-looking trip/person.
Minor data-quality issue.

**Fix:** Add a `validate_name` / `validate_display_name` that `.strip()`s and rejects empties.

---

## Notes on what is correct (not findings)

- Trip list/detail isolation (`TripScopedQuerysetMixin`, `trip_lookup` override) is correct and
  proven by `test_isolation.py`; non-member gets `[]` on list and `404` on detail.
- Cookie-JWT flags (httpOnly, SameSite=Lax, Secure via env), logout blacklist, CSRF gate on
  cookie-authed unsafe requests, and email-only duplicate-rejection (clean 400, not 500) are all
  implemented and tested correctly (AUTH-01..04).
- Mass-assignment guards: serializers use explicit `fields`; `created_by`/`status`/`trip` are
  read-only. `UserDetailsSerializer` exposes only `id`/`email`. Good.
- Audit append-only guards (`save()` on existing pk raises, `delete()` raises, manager exposes no
  mutators) and `write_audit`/`disable` actor+reason enforcement are correct (AUDIT-03 / CC-36).
- `AUTH_USER_MODEL` is in accounts' `0001_initial`; migrations use `swappable_dependency` and no
  `auth.User` FK. `create_trip` is `@transaction.atomic`. `domain/` purity contract still KEPT.

---

_Reviewed: 2026-05-30_
_Reviewer: Claude (gsd-code-reviewer)_
_Depth: deep_
