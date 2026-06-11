---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: Awaiting next milestone
last_updated: "2026-05-31T22:10:59.908Z"
last_activity: 2026-05-31 — Milestone v1.0 completed and archived
progress:
  total_phases: 6
  completed_phases: 6
  total_plans: 33
  completed_plans: 34
  percent: 100
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-05-30)

**Core value:** Accurately answer "who owes whom, and how much" for a group's shared trip spending — with correct partial participation, alcohol sub-splits, and multi-payer expenses — provably correct and tamper-evident.
**Current focus:** Milestone complete

## Current Position

Phase: Milestone v1.0 complete
Plan: —
Status: Awaiting next milestone
Last activity: 2026-06-11 — Completed quick task 260611-eh5: product roadmap docs (audit record, milestones v1.1–v3, roadmap process)

## Performance Metrics

**Velocity:**

- Total plans completed: 26
- Average duration: — min
- Total execution time: 0.0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| 1 | 5 | - | - |
| 2 | 4 | - | - |
| 5 | 12 | - | - |
| 6 | 5 | - | - |

**Recent Trend:**

- Last 5 plans: —
- Trend: —

*Updated after each plan completion*
| Phase 1 P01 | 8 | 3 tasks | 13 files |
| Phase 1 P02 | 9 min | 2 tasks | 3 files |
| Phase 1 P03 | 8min | 2 tasks tasks | 6 files files |
| Phase 1 P4 | 12min | 2 tasks | 6 files |
| Phase 1 P5 | 14 | 2 tasks | 3 files |
| Phase 2 P01 | 9 min | 3 tasks | 33 files |
| Phase 2 P02 | 6min | 2 tasks | 5 files |
| Phase 2 P03 | 15min | 3 tasks | 16 files |
| Phase 2 P4 | 14min | 3 tasks | 11 files |
| Phase 3 P03-01 | 14min | 3 tasks | 16 files |
| Phase 3 P03-02 | 22min | 3 tasks | 6 files |
| Phase 3 P03-03 | 14min | 3 tasks | 6 files |
| Phase 3 P03-04 | 39min | 3 tasks | 9 files |
| Phase 04 P04-01 | 15min | 3 tasks | 7 files |
| Phase 04 P04-02 | 27min | 2 tasks | 2 files |
| Phase 04 P04-03 | 44min | 3 tasks | 4 files |
| Phase Phase 05 P05-01 | 11min | 3 tasks tasks | 16 files files |
| Phase Phase 05 P05-02 | 10min | 3 tasks tasks | 8 files files |
| Phase Phase 05 PP05-04 | 12min | 3 tasks tasks | 23 files files |
| Phase Phase 05 PP05-03 | 20min | 3 tasks tasks | 14 files files |
| Phase Phase 05 P05-05 | 8min | 3 tasks tasks | 10 files files |
| Phase Phase 05 PP05-06 | 16min | 3 tasks tasks | 10 files files |
| Phase Phase 05 PP05-07 | 12min | 2 tasks tasks | 9 files files |
| Phase 05 P05-08 | 16min | 2 tasks | 11 files |
| Phase Phase 05 PP05-09 | 11min | 2 tasks tasks | 6 files files |
| Phase 05 P10 | 14min | 2 tasks | 7 files |
| Phase 05 P11 | 9min | 2 tasks | 6 files |
| Phase 05 P12 | 19min | 3 tasks | 11 files |
| Phase 06 P06-01 | 6min | 2 tasks | 3 files |
| Phase 06 P06-03 | 13min | 2 tasks tasks | 4 files files |
| Phase 06 P06-02 | 21min | 2 tasks | 2 files |
| Phase 06 P06-04 | 15min | 3 tasks tasks | 11 files files |
| Phase 06 P06-05 | 4min | 1 tasks | 1 files |

## Accumulated Context

### Roadmap Evolution

- Phase 6 added: Close v1 gaps: expense-detail enrichment (HIST-02/RCPT-02) + categories endpoint (EXP-01/03)

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Roadmap]: Correctness-first, API-first build order — pure calc engine (Phase 1) proven against CORNER-CASES.md before any persistence/API/UI.
- [Roadmap]: Balances recomputed from the active ledger on demand (never stored mutably); per-expense overlay snapshot.
- [Roadmap]: Audit log + soft-delete + payer overlay are foundational (Phase 2), not retrofitted.
- [Roadmap]: Phase 5 (React web) is the only UI phase and depends on the external Open Design token handoff.
- [Phase ?]: [Phase 1]: Engine at repo-root domain/ with single pyproject.toml; Phase 2 wraps under backend/ (no upward Django imports).
- [Phase ?]: [Phase 1]: Develop/test on Python 3.11.9 locally; target 3.13 in CI/Docker (pure engine has no 3.13-only requirement).
- [Phase ?]: [Phase 1]: Two-part purity contract live from Wave 0 — import-linter forbidden-Django (needs include_external_packages) + AST no-float guard over the money path.
- [Phase 1]: [01-02]: Single canonical Hamilton allocator (integer-floor variant); tie-break remainder DESC -> person_id ASC (CC-44). No rounding mode needed in the allocator.
- [Phase 1]: [01-02]: Engine stays scale-agnostic — per-currency scale enters only via to_minor/from_minor exponent arg; by-volume fractional cents quantize ROUND_HALF_UP once (CC-45b). No float, no hardcoded ÷100.
- [Phase 1]: [01-03]: Independent component rounding — food + alcohol each go through their own apply_rounding call; the per-person sum is never re-rounded (CC-43/CC-48 diverge from a single split, correctly). Alcohol tie-break keys on the GLOBAL person_id (CC-08).
- [Phase 1]: [01-03]: Penny-before-rollup — roll_up_to_payers is a pure integer SUM onto overlay.resolve(pid) (node never re-rounded), so multiple dependents' cents stack on one payer node (CC-24/CC-56); reads only the passed PayerOverlay snapshot (CC-23).
- [Phase 1]: [01-03]: NO_PARTICIPANTS (CC-34) fires only on empty participation rows; CC-72 (rows-but-all-off, food>0) falls through to FOOD_REQUIRES_EATER on the resolved eater set. Guards key off RESOLVED component/set, not list length; zero-total accepted (CC-55).
- [Phase ?]: [Phase 1]: [01-04]: net_balances is pairwise-from-ledger built BOTTOM-UP — decompose each expense into directed debtor->creditor obligations then SUM signed per unordered pair; NEVER collapse to aggregate net then re-decompose (that invents the CC-50 non-transacting A<->C edge). simplify_debts is a no-logic v2 stub.
- [Phase ?]: [Phase 1]: [01-04]: compute_balances is a pure order-independent fold over the ACTIVE subset passed by the caller — the engine reads no status flag and stores no mutable balance, so soft-delete/un-delete/edit are pure set-membership (INV-6/7/8); a deleted leg re-opens a netted pair (CC-67).
- [Phase ?]: [Phase 1]: [01-04]: CC-32 fixture corrected to canonical per-expense summation (Rule 1) — its catalog 'expected' edges used the aggregate-net method CC-50 forbids; CC-50 is authoritative, so B<->C surfaces as a real edge since they transacted directly.
- [Phase ?]: [Phase 1]: [01-05]: The full CORNER-CASES catalog (CC-01..CC-72 incl. rejections) lives in ONE cohesive parametrized module (test_corner_cases.py) grouped by function-under-test; each parametrize id embeds the lowercase ccNN token so pytest -k ccNN selects each fixture. The CALC-06 proof artifact.
- [Phase ?]: [Phase 1]: [01-05]: INV-1..INV-8 proven by one Hypothesis @given per invariant over bounded valid-input strategies with exact-equality assertions ONLY (never a fuzzy/near compare); INV-6 draws st.permutations to assert byte-identical output incl. penny assignment.
- [Phase ?]: [Phase 1]: [01-05]: Where a catalog worked-example conflicts with proven canonical engine behavior the test follows the engine and documents it (CC-32 keeps Wave-3 CC-50 per-expense summation; CC-47b pins component==203 + INV-2, engine triple {1667,1667,1666}). Phase gates closed: domain 100% coverage, lint-imports KEPT, AST float guard green.
- [Phase ?]: [Phase 2]: [02-01]: Backend wraps domain/ under backend/ with split settings (base/dev/prod via django-environ); custom email User (accounts.User, no username) owns accounts 0001_initial so AUTH_USER_MODEL is never set late; import-linter domain purity KEPT after backend/ added.
- [Phase ?]: [Phase 2]: [02-01]: SoftDeleteModel dual managers (objects=active-only filtering literal 'active' to avoid manager<->model cycle, all_objects=everything); TripScopedQuerysetMixin scopes get_queryset by membership (list-endpoint IDOR fix) + IsTripMember via lazy apps.get_model so it imports before trips models exist.
- [Phase ?]: [Phase 2]: [02-01]: Backend pins follow installed/resolvable versions on Python 3.11.9 (DRF ~=3.16, drf-spectacular ~=0.28, gunicorn ~=23.0); tests default to DJANGO_TEST_DB=sqlite-fast with Postgres JSONB tests deferred behind @pytest.mark.postgres.
- [Phase ?]: [Phase 2]: [02-02]: Email-only cookie-JWT auth wired via dj-rest-auth — RegisterSerializer strips username + adds an explicit duplicate-email 400 guard (base only rejects VERIFIED dupes under EMAIL_VERIFICATION=none); UserDetailsSerializer is explicit fields=[id,email] (no __all__). allauth.socialaccount must be INSTALLED (hard import dep of dj_rest_auth.registration) even though only email registration is used.
- [Phase ?]: [Phase 2]: [02-02]: Logout is a real invalidation, not just a cookie wipe — token_blacklist + ROTATE/BLACKLIST_AFTER_ROTATION mean a captured refresh returns 401 'Token is blacklisted' after logout (proven). Session survives a simulated restart via the refresh cookie alone; CSRF gate (JWT_AUTH_COOKIE_USE_CSRF=True) fires on cookie-authed unsafe requests.
- [Phase ?]: [Phase 2]: [02-03]: Two-tier overlay validation — Person.clean() (model/admin) + services.validate_overlay() raising DomainValidationError(OVERLAY_INVALID) (service/HTTP seam); both enforce same-trip + single-level (no chains). null settled_by = self-settling, mirroring domain.PayerOverlay.resolve; no Couple entity. ck_person_not_self_settled_by is the only single-column DB constraint.
- [Phase ?]: [Phase 2]: [02-03]: Audit is app-layer append-only (AuditLogEntry.save() raises on existing pk, delete() always raises, AppendOnlyManager has no bulk mutation — CC-36/T-02-10) written by explicit service calls (no signals); write_audit()/disable() are atomic and require actor+reason for disable/edit. FUTURE prev_hash row shape reserved (non-breaking hash-chain migration, Pitfall 9).
- [Phase ?]: [Phase 2]: [02-03]: TRIP-03/CC-23 boundary held — Phase 2 models ONLY the live Person.settled_by overlay; NO per-expense snapshot field and NO Expense model added. test_settled_by_reconfig_is_free proves reconfiguring settled_by is free and binds no history; the per-expense PayerOverlay snapshot is a Phase 3 Expense field.
- [Phase ?]: [Phase 2]: [02-04]: Trip-scoped DRF viewsets (TripScopedQuerysetMixin + IsTripMember) close the IDOR loop on BOTH list and detail — non-member gets [] on list (object perms don't cover lists, Pitfall 10) and 404 on detail; perform_create delegates to create_trip so a Trip is never persisted without its owner Membership; explicit serializer fields (no __all__) make created_by/status/trip read-only (T-02-19)
- [Phase ?]: [Phase 2]: [02-04]: Docker Compose ships web (python:3.13-slim, migrate-on-start entrypoint, gunicorn) + db (postgres:16.4, pg_isready healthcheck, named volume); secrets via env_file only (T-02-20), web waits for db healthy before migrating (T-02-21); manage.py puts repo root on sys.path so backend imports domain (matches container PYTHONPATH=/app)
- [Phase 3]: [03-01]: apps.expenses ships 5 SoftDeleteModel ledger models (Expense/Payment/Participation/AlcoholLine/Settlement), trip-scoped + PROTECT FKs; money DecimalField(12,2) never float, AlcoholLine.qty Decimal(CC-47b); Category.supports_alcohol(default False) drives the engine is_food gate
- [Phase 3]: [03-01]: global DRF EXCEPTION_HANDLER (apps.expenses.exceptions.custom_exception_handler) maps DomainValidationError.code -> 400 {code,detail} wherever it surfaces (service/audit/overlay), superseding the Phase-2 per-serializer catch; non-domain errors fall through to DRF default (no stack-trace leak, T-03-01)
- [Phase 3]: [03-01]: second import-linter contract single-engine-importer forbids the 5 engine modules from a wildcard apps.expenses.* (domain.errors/types stay shared); the canonical lint command now REQUIRES backend/ on PYTHONPATH (sys.path.insert(0,'backend')); Wave 2 must ignore_imports the future apps.expenses.services engine import
- [Phase ?]: [Phase 3]: [03-02]: apps.expenses.services is THE SOLE domain-engine importer (ORM<->DTO bridge); create/edit/disable/restore atomic + audited; money to_minor at the boundary, results str(from_minor(...)) — never float (CC-38); import-linter carve-out ignores only the services->domain re-export hop (direct engine import elsewhere still BREAKS)
- [Phase ?]: [Phase 3]: [03-02]: CC-23 frozen overlay snapshot proven (mutating live settled_by leaves recorded balances byte-identical); compute_trip_balances recompute-on-read over the ACTIVE ledger + post-engine settlement fold {from_payer:+amt,to_payer:-amt} re-netted via net_balances; A2 sign pinned (exact clears the edge, over-settle flips); soft-delete contributes 0 and re-opens a netted pair (CC-25/CC-67); restore is a net-new enable path (action=enable), re-disable/restore-active guarded (CC-71)
- [Phase 3]: [03-03]: thin /api/expenses/ DRF surface over apps.expenses.services — composite POST (flat ExpenseWriteSerializer, NOT writable-nested) calls create_expense and returns {expense,breakdown,balances} (money as strings, CC-38); cursor history over active+disabled (status-flagged), per-payer breakdown detail, edit (audited), DELETE soft-delete (reason), restore @action, re-disable/restore-active -> 409; views do NOT import the engine (single-engine-importer KEPT) — they call services.* (incl. _serialize_expense_result) + domain.errors (shared seam) only; every engine rejection -> 400 {code} via the global handler (no view try/except for arithmetic)
- [Phase 3]: [03-03]: validation split locked at the API — serializer = shape/types + same-trip category/person/payer ids (CR-01) + alcohol-coherence (Pitfall 4b) + a NEGATIVE_TOTAL boundary guard (Rule 1/2 fix: persist-then-validate tripped the model ck_expense_total_nonneg DB CHECK and surfaced a 500 stack-trace leak before the engine NEGATIVE_TOTAL guard ran — now a clean uniform 400); engine = arithmetic; get_queryset uses all_objects for list/restore/destroy (must resolve disabled rows — history flag, restore target, re-disable 409 guard) + objects otherwise, membership-scoped in EVERY branch so IDOR holds regardless of manager; ALREADY_DISABLED/NOT_DISABLED -> 409, every other DomainValidationError re-raised to the global 400 handler
- [Phase 3]: [03-04]: Settlement lifecycle (create_settlement/disable_settlement[re-disable 409]/restore_settlement) is persistence+audit ONLY — the A2 settlement fold already lives in compute_trip_balances and a disabled settlement drops out automatically (objects=ACTIVE); a recorded settlement clears the A<->B edge end-to-end, over-settle flips it, soft-delete re-opens it (CC-67). SettlementSerializer.validate() = same-trip from_payer/to_payer (CR-01/T-03-18) + from_payer != to_payer; the 409 carve-out (_conflict_or_reraise) hoisted to module-level, shared by ExpenseViewSet + SettlementViewSet
- [Phase 3]: [03-04]: balances/reports are APIView SINGLETONS at nested path()s (trips/<int:trip_id>/balances|reports/) — the trip is resolved membership-scoped from the kwarg so a non-member 404s the singleton (T-03-17); compute_trip_reports returns by_category (SUM of stored Decimal totals -> str, no minor-unit round-trip, no float) + by_payer (rolled-up per_payer_charge accumulated in INTEGER minor units -> from_minor->str), both ACTIVE-only (soft-deleted excluded)
- [Phase 3]: [03-04]: setup_trip (TRIP-02) is a two-pass atomic build reusing create_trip + validate_overlay verbatim — persist Persons first, then wire+validate each settled_by by index (a chain -> OVERLAY_INVALID rolls the WHOLE setup back), grant invited registered users a Membership (MEMBER-02), seed the three default categories last (Food supports_alcohol=True, Store/Excursion False); TripSetupView is permission_classes=[IsAuthenticated] ONLY (it CREATES a new trip — no IsTripMember). Rule-3 fix: mounted apps.expenses.urls BEFORE apps.trips.urls so the literal trips/setup/ route wins over the trips router's trips/<pk>/ detail (which captured pk='setup' and 405'd the POST)
- [Phase 04]: [04-01]: Storage seam is the Django-native STORAGES['receipts'] callable alias; django-storages deferred (RESEARCH A1) — settings-only S3 switch, zero new dependency, identical model/endpoints
- [Phase 04]: [04-01]: ReceiptPhoto.trip is a @property (return self.expense.trip), no trip column — so the Phase-2 _trip_of()/disable()/write_audit() primitives resolve unchanged; private MEDIA_ROOT with no public MEDIA_URL route (auth-gated view is the only read path)
- [Phase 04]: [04-01]: 16-test RCPT-01/02 + security matrix written RED first (Nyquist) as the executable spec; DATA_UPLOAD_MAX_MEMORY_SIZE raised to 11 MB so the Wave-2 10 MB service cap is the binding limit (clean RECEIPT_TOO_LARGE 400)
- [Phase 04]: [04-02]: sanitize_image is THE authoritative image gate (size cap -> verify -> sniff Image.format against {JPEG,PNG,WEBP} -> load() bomb-guard -> EXIF-strip by re-encode) returning (clean_bytes, fmt) so attach_receipt derives the storage name from the SNIFFED format (client filename never trusted, T-04-08); the three RECEIPT_* codes are SERVICE constants (not domain/errors.py), raised as DomainValidationError so the global handler maps them to a uniform 400
- [Phase 04]: [04-02]: attach_receipt mirrors create_settlement (atomic persist + create audit, server-generated filename); detach_receipt reuses the Phase-2 disable() primitive verbatim (re-detach guard -> ALREADY_DISABLED 409, blank reason -> REASON_REQUIRED) — the 04-01 trip property makes _trip_of(receipt) resolve unchanged. ReceiptReadSerializer.get_url returns reverse('receipt-detail', ...) (auth-gated endpoint, never obj.file.url) — the route name 'receipt-detail' is the load-bearing contract Wave 3 MUST honor. Endpoint-driven receipt tests stay RED until 04-03 wires the views/urls
- [Phase 04]: 04-03: ReceiptUploadView + ReceiptDetailView are THIN APIViews over the 04-02 service (multipart upload resolves the expense membership-scoped -> 404; serve streams via FileResponse over the ACTIVE manager, detach uses all_objects so a re-detach 409s) — no engine import, _conflict_or_reraise reused; routes named receipt-upload/receipt-detail (the latter load-bearing for the serializer reverse())
- [Phase 04]: 04-03: docker-compose media volume mounts at /app/backend/media (the container MEDIA_ROOT = BASE_DIR/media under WORKDIR /app/backend), not /app/media; both receipt views are IsAuthenticated-only (the membership-scoped queryset is the IDOR guard, 404 not 403); full suite 435/435 green, both import-linter contracts KEPT, OpenAPI schema generates; RCPT-01/02 now observable, phase 04 complete (Docker volume-persistence is the lone deferred HUMAN-UAT)
- [Phase Phase 05]: 05-01: SD pipeline emits literal token values (outputReferences:false + tbp/consumed filter); generated tokens.css :root reproduces design-system.css L21-73 exactly (51/51 vars) and is committed byte-stable; build input is frontend/tokens.build.json (never design/tokens.json).
- [Phase Phase 05]: 05-01: frontend/ pinned to RESEARCH stack (TS 5.x not create-vite's 6.0, eslint dropped); main.tsx imports tokens.css before design-system.css; Vitest = vitest run (jsdom+globals), setup at src/test/setup.ts (minimal jest-dom now, MSW in 05-03).
- [Phase Phase 05]: 05-02: zod DTOs in api/dto.ts mirror the REAL Phase 2-4 serializers verbatim — money is z.string() (never z.number()), real snake_case field names, NO phantom fields (minorUnits/members/payerNodes/note/SplitResult); a design/legacy/number-money payload fails .safeParse at the boundary (don't trust the wire, T-05-03). z.infer types are the single DTO type source.
- [Phase Phase 05]: 05-02: money.ts is DISPLAY-ONLY — formatParts decomposes one server string via Intl.formatToParts into {cur,integer,fraction}; owns the sign glyph via Math.abs+kind (credit '+', debit '−', settled none); deriveMinorUnits via Intl resolvedOptions (data-driven). ZERO arithmetic, proven by a 'no money math' source-guard test (T-05-04).
- [Phase Phase 05]: 05-02: errors.ts toUiError maps status/shape->UiError (409+code->conflict, 400+code->domain, 400->fields, 403/401, 5xx/network->retry); isLoginCredentialsError treats a /auth/login/ 400 as invalid-credentials inline (never refresh, Pitfall 2); domainCodeToStep maps real domain codes to the survey step (AMBIGUOUS_MULTI_PAYER_NETTING->G, never auto-decompose). idempotency mints crypto.randomUUID, caller holds it stable per submit attempt.
- [Phase Phase 05]: 05-04: ~20 primitives are THIN wrappers over design-system.css classes (radius by role; pill ONLY on .chip); Money is the single renderer (.cur/.minor via lib/money.ts, zero arithmetic, data-driven minor units); Icon is a hand-ported inline line-SVG set (1.75 stroke, zero dependency).
- [Phase Phase 05]: 05-04: AppShell renders all three chromes (side-rail/app-header/bottom-nav) + page-head with default/rootless/form-back variants; active nav is CONTROLLED via the active prop using react-router Link + explicit aria-current (NOT NavLink, whose URL-match would clobber it). DebtEdge reproduces the balances.html gold-standard .edge-row DOM, colorblind-safe (arrow+text+sign).
- [Phase Phase 05]: 05-03: shared axios client = ONE instance (baseURL /api, withCredentials); request interceptor echoes csrftoken->X-CSRFToken on unsafe methods; response interceptor refreshes ONCE on a protected 401 (single shared promise dedupes concurrent), retries, redirects /login on failure; auth endpoints (login/registration/token-refresh) EXCLUDED from refresh (Pitfall 2). setRedirectToLogin test seam.
- [Phase Phase 05]: 05-03: typed wrappers parse every response through the zod DTOs at the boundary (real field names: participations ate+drank, alcohol kind volume/item, payments, from_payer/to_payer, password1/2, no note/no register name, trip in body, Idempotency-Key header, receipts via auth-gated /api/receipts/:id/). TripSetupResult is a REDUCED schema (no created_at/trip/status) mirroring setup_trip's 201. Cursor lists return z.infer of Paginated(Row).
- [Phase Phase 05]: 05-03: MSW harness = ONE shared server (test/handlers.ts) whose lifecycle setup.ts owns (listen/reset/close, onUnhandledRequest bypass); tests override via server.use; client.test.ts uses the shared server (a 2nd file-local setupServer resolved handlers non-deterministically). Handler URLs use the */api/... wildcard host (relative /api resolves against the jsdom origin). Greek-trip fixtures reconciled to the REAL DTOs (+all-settled edges:[], €0.00, legacy negative); Wave 0 complete (nyquist_compliant true).
- [Phase Phase 05]: 05-05: ProtectedRoute gates the authed tree on GET /api/auth/user/ (useQuery(['me'],retry:false) -> null while loading, Navigate /login on 401, Outlet on 200); SessionProvider shares the same ['me'] key so guard+provider = ONE call. The reactive 401-refresh stays in the axios client.
- [Phase Phase 05]: 05-05: ActiveTripProvider mounts once at the /trips/:tripId/* layout route and exposes presentation-only {currency, minorUnits=deriveMinorUnits, payerNodes=settled_by===null, switchTrip} via useActiveTrip() (ZERO money math); the layout supplies CONTEXT not chrome, so each screen composes its own AppShell active-nav.
- [Phase Phase 05]: 05-05: AuthPage is the ONE shell-free screen — mode from route path (/login|/register), Segmented navigates; register body is EXACTLY {email,password1,password2} (NO name); a login 400 is inline «Неверный email или пароль» (isLoginCredentialsError, never a refresh); ?next= honored only if same-origin RELATIVE else /trips. Wave-5..7 screens are <div data-screen> route placeholders.
- [Phase 05-06]: TripCard drops the per-card net chip + avatar stack (no backend field: GET /api/trips/ returns plain Trip rows, no members[]/per-card net) — fabricating money would break the no-client-math rule (FOLLOW-UP-3)
- [Phase 05-06]: createTripReducer stores settled_by_index as an INDEX into participants (the real setup contract), reconciling dangling indices on removal (pointers AT removed -> null, ABOVE -> -1); toPayload omits settled_by_index for self-settling rows and emits EXACTLY {name,currency,participants:[{display_name,settled_by_index?}]}
- [Phase 05-06]: CreateTripPage = two state owners: RHF+zod owns validated name/currency (currency allowlist mirrors the server verbatim — RUB/TRY dropped), useReducer owns participants/overlay; no invite/link/user field is built or sent (managed persons only, CR-03; MEMBER-02 invite deferred)
- [Phase 05-08]: tally echo is the ONLY client money arithmetic — integer minor units (string→cents, no float drift); split/breakdown/balances are all server-returned. toPayload is the design-survey→real-composite-body seam (merged participations, by-volume→volume, payments, trip in body, strings, branch-gated food/alcohol).
- [Phase 05-08]: AddExpensePage holds a STABLE per-attempt Idempotency-Key in a ref; a domain 400 routes focus to its survey step via domainCodeToStep (AMBIGUOUS_MULTI_PAYER_NETTING → step G, recoverable, NEVER auto-decompose). Hidden branch steps are conditionally rendered (renumber stays pure); the reducer reseeds when the persons roster loads.
- [Phase 05]: [05-10]: HistoryPage (HIST-01) merges the expense cursor feed + the settlements feed CLIENT-SIDE into one date-desc, day-grouped ledger via the pure historyMerge (mergeLedger+groupByDay) — presentation ONLY: NO per-day money tally (day header shows a non-money item count; summing would be client money math, FOLLOW-UP-4/T-05-32), totals stay server strings via Money. Cursor drives useInfiniteQuery (getNextPageParam parses the next-URL cursor) advanced by a «Загрузить ещё» button (no scroll-into-view API).
- [Phase 05]: [05-10]: Soft-deleted history rows render struck-through + a «Восстановить» control (restoreExpense → invalidate history+balances+reports); who/reason render from deleted_by_name/delete_reason when present (FOLLOW-UP-1 full-contract shape, proven in HistoryRow.test) with a calm reason-record fallback — the real ExpenseRead list DTO has no audit fields and zod strips unknown keys, and dto.ts is NOT widened (frontend-only + history/-only boundary), so the fallback renders today; live who/reason joins FOLLOW-UP-1 + UAT-1. Settlement rows are a distinct .transfer reading; category label = stable «Категория #id» (never fabricated).
- [Phase 05]: [05-11]: ReportsPage (RPT-01+RPT-02) joins TWO server queries at render — useQuery(['reports']) for by_category/by_payer totals + useQuery(['balances']) for «Чистый баланс» (per_payer[].balance); the SPA JOINS, never recomputes the net (Оплатил from by_payer and Чистый баланс from balances are two unrelated server numbers). NO client-summed grand total (design's €450.20 has no server field; summing = client money math — OMITTED, reduce-forbidden grep gate enforces it). FOLLOW-UP-2 / T-05-36.
- [Phase 05]: [05-11]: reportScale.barFraction (total/max, clamped 0..1) is the chart --v width — an explicit PRESENTATION/display ratio, NOT an owed-amount/ledger value and NOT a money value; it is the only numeric touch in the reports path and is isolated+labeled in reportScale.ts (maxTotalOf SELECTS the largest total STRING, never sums). Tabs are URL-driven via useSearchParams (?tab=cat|ppl, default cat) — deep-linkable, no refetch on switch. By-person lists ONLY payer nodes (settled_by===null); non-payers fold via the .wc-sub hint; settled (zero) net = calm grey (Status settled), never an error; net is colorblind-safe (sign+label+color). routes.tsx untouched (05-12 wires it).
- [Phase 05]: [05-12]: routes.tsx wires every screen with EAGER imports (no React.lazy) so npm run build is a true full-app smoke (279 modules, +38 vs 05-05); exported the routes tree for the createMemoryRouter smoke test while main.tsx keeps consuming router. SessionExpiredCard is a NEW dedicated 401 surface (not ErrorState variant=expired) with «Войти снова»→/login + countdown, reduced-motion-aware.
- [Phase 05]: [05-12]: a11y.sweep.test.tsx is a static phase gate — matches USAGE not prose (.scrollIntoView( call / dangerouslySetInnerHTML= prop) and self-excludes, so screens may document the ban; codebase has ZERO real offenders (T-05-39/40). states.test.tsx proves the 6 cross-cutting readings are distinct. docker-compose frontend service is APPEND-ONLY (19 ins/0 del; web/db/volumes untouched); full image smoke deferred HUMAN-UAT (UAT-2), docker compose config validates.
- [Phase ?]: [06-01]: Surfaced food/alcohol components on ExpenseBreakdown via Option-B recompute (re-resolve _resolve_alcohol_component in compute_expense_breakdown, engine to engine import) — split_expense byte-identical, domain 100% coverage held, both import-linter contracts KEPT. Service (Plan 02) only from_minor to str-serializes; no alcohol aggregation outside domain.split.
- [Phase ?]: [06-01]: New frozen-DTO component fields are integer minor units defaulted to 0 (slots+defaults valid on Py 3.11.9) — money stays int at the engine layer; stringification (CC-38) is the service boundary's job, never the engine's.
- [Phase ?]: [06-03]: GET /api/categories/?trip= is a ReadOnlyModelViewSet on the flat router scoped by ?trip= AND trip__memberships__user (list-IDOR); missing ?trip= -> [] (none()), writes auto-405, unauth 401. Placed in apps.expenses though Category lives in apps.trips. Both import-linter contracts KEPT (no engine import).
- [Phase ?]: [06-02]: Enriched the SINGLE shared _serialize_expense_result shape (create/edit/retrieve/replay) for HIST-02/RCPT-02 — breakdown.food_component/alcohol_component nested as str(from_minor(...)) off the Plan-01 engine breakdown (NO alcohol aggregation in the service; single-engine-importer KEPT); TOP-LEVEL participations/payments/alcohol_lines echoed from the STORED children (never derived from shares; a comped eater has share 0 but ate=True); receipt = full ReceiptReadSerializer(active_receipt).data (auth-gated receipt-detail url) or null (null at create -> present after attach -> null after detach). Money/qty are decimal STRINGS end to end.
- [Phase ?]: [06-02]: ReceiptReadSerializer imported at MODULE scope into services.py (not function-local) — serializers.py provably imports only django/drf/apps.trips.models/domain.errors/.models and models.py imports neither, so no import cycle exists; the receipt sub-object is the FULL ReceiptRead shape (RESEARCH Open-Q1) matching the frontend ReceiptRead zod + ReceiptPanel verbatim (zero adapter), not minimal {id,url}. Test uses all-eat-AND-all-drink so the 6.00 alcohol line is a VALID split (ALCOHOL_REQUIRES_DRINKER) yielding clean food 24.00/alcohol 6.00.
- [Phase 06-04]: Frontend reconcile parses GET /api/expenses/:id/ through a dedicated ExpenseDetail zod schema at getExpense (required enriched fields, money z.string()); Pitfall-1 fixed page-side — ExpenseDetailPage derives ate/drank from stored participation flags (never shares) + paid from payment rows, composing one SharesBreakdown so SharesTable's interface is unchanged; receipt threads with zero adapter (full ReceiptRead).
- [Phase 06-04]: Real category names everywhere via a live listCategories(tripId) query (distinct queryKeys.categories key): AUTHORITATIVE for AddExpensePage slug->id resolution (multi-trip 400 fixed) and the id->name map in ExpenseDetailPage/HistoryPage. SEEDED_CATEGORY_IDS retained ONLY as the loading-state fallback (removing it re-introduces a reseed race that seeds categoryId=undefined -> 400).
- [Phase 06-05]: REQUIREMENTS traceability reconciled by ANNOTATION not re-map — HIST-02/RCPT-02 closed-in-Phase-6, EXP-01/EXP-03 hardened-in-Phase-6; the 40-total/40-mapped/0-unmapped coverage math left byte-unchanged (Phase 6 added zero requirements).
- [Phase 06-05]: MEMBER-02 kept [~] Partial in checklist and traceability — invite-registered-users is a consented invite/link-token backlog cut (post-CR-03), not delivered in Phase 6; not silently flipped.

### Pending Todos

[From .planning/todos/pending/ — ideas captured during sessions]

None yet.

### Blockers/Concerns

[Issues that affect future work]

- [Phase 1]: Confirm pinned calc decisions — zero-total accepted (CC-55), negative total rejected (CC-46), by-volume quantization ROUND_HALF_UP (CC-45b), tie-break remainder-DESC then id-ASC (CC-44).
- [Phase 3 ✓ RESOLVED]: Idempotency key for the composite expense-entry POST — DONE: IdempotencyKey + unique(trip,key) + payload-hash 409-on-mismatch + idempotent-200 replay + race-safe reserve + OpenAPI Idempotency-Key header + tests (one-key→one-expense→one-audit-row, mismatch→409, soft-delete keeps key). Expense `date` is user-chosen on the payload (server timestamps live in the audit log). See AUTONOMOUS-DECISIONS.md D3.6.
- [Phase 3 → backlog]: MEMBER-02 "invite REGISTERED users" clause — needs a consented invite/link-token endpoint (e.g. `POST /api/trips/{id}/invitations/`). Deferred after CR-03 removed unauthenticated account-linking from guided trip-setup (security). The managed-participant + any-member-add/edit clauses of MEMBER-02 ARE delivered; only registered-user invite remains.
- [Phase 5]: BLOCKED until the Open Design token output format (W3C DTCG JSON vs proprietary) is confirmed, before building the Style Dictionary pipeline.

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 260601-0m9 | Add [socialaccount] extra to django-allauth in requirements.txt (fixes missing requests/oauthlib/pyjwt in clean Docker/prod builds) | 2026-05-31 | 9329814 | [260601-0m9-add-socialaccount-extra-to-django-allaut](./quick/260601-0m9-add-socialaccount-extra-to-django-allaut/) |
| 260601-hoi | Backend follow-ups: server-side ?trip= list filtering (Person/Expense/Settlement viewsets) + Russian default category seeding | 2026-06-01 | b60c6d8 | [260601-hoi-backend-follow-ups-server-side-trip-list](./quick/260601-hoi-backend-follow-ups-server-side-trip-list/) |
| 260611-dgx | Scalability hardening batch: trips/persons pagination (+FE envelope), audit created_at index, idempotency-key GC command, prod CONN_MAX_AGE, SessionProvider memo, React.lazy code-splitting | 2026-06-11 | 68f6932 | [260611-dgx-scalability-hardening-batch-pagination-a](./quick/260611-dgx-scalability-hardening-batch-pagination-a/) |
| 260611-eh5 | Product roadmap docs: scalability audit record, product analysis + future milestones (v1.1–v3, AI receipt OCR), roadmap process flow | 2026-06-11 | a217c73 | [260611-eh5-product-roadmap-docs-scalability-audit-r](./quick/260611-eh5-product-roadmap-docs-scalability-audit-r/) |

## Deferred Items

Items acknowledged and deferred at the v1.0 milestone close (2026-06-01) — see
`milestones/v1.0-MILESTONE-AUDIT.md` (status `tech_debt`):

| Category | Item | Status | Deferred At |
|----------|------|--------|-------------|
| operational-uat | Docker/Postgres operational UAT (P2–P5): DEL-01 live `docker compose up` smoke, Postgres jsonb overlay-snapshot fidelity, receipt media-volume persistence, concurrent-DELETE serialization, CSRF/400/Intl behavioural — verifies already-passing code on a real container host | deferred (no Docker daemon on dev host) | 2026-06-01 (v1.0 close) |
| backlog | MEMBER-02 — invite *registered* users via a consented invite/link-token endpoint (managed-participant + any-member-add clauses already delivered) | deferred → v2 | 2026-06-01 (v1.0 close) |
| nyquist | VALIDATION.md `nyquist_compliant:false` on P1/P2/P4 — frontmatter drift only; suites strongly green | deferred (bookkeeping; run /gsd-validate-phase 1\|2\|4) | 2026-06-01 (v1.0 close) |
| cosmetic | 3 stale frontend file-header comments (SharesTable.tsx / ExpenseDetailPage.tsx) describing the pre-Phase-6 detail shape | deferred (refresh on next touch) | 2026-06-01 (v1.0 close) |

## Session Continuity

Last session: 2026-05-31T21:04:29.645Z
Stopped at: Completed 06-05-PLAN.md (REQUIREMENTS traceability reconciliation — Phase 6 gap closure docs leg)
Resume file: None

## Operator Next Steps

- Start the next milestone with /gsd-new-milestone
