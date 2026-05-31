---
phase: 05-responsive-react-web-app
plan: 02
subsystem: api
tags: [zod, dto, typescript, vitest, money, intl, errors, idempotency, react, contract]

# Dependency graph
requires:
  - phase: 05-responsive-react-web-app (05-01)
    provides: "frontend/ Vite 8 + React 19 + TS scaffold, Vitest jsdom harness (vitest run), zod 4.4.3, Node 22, dev proxy /api -> :8000"
  - phase: 02/03/04 (backend contract)
    provides: "the REAL DRF serializers + services dict-builders + domain/errors.py + views 409 codes that these DTOs/errors mirror"
provides:
  - "frontend/src/api/dto.ts — hand-written zod schemas mirroring the REAL Phase 2-4 serializers (Trip/Person/ExpenseRead/Breakdown/Balances/ExpenseResult/Reports/Settlement/ReceiptRead/Jwt + generic Paginated<T>); money = z.string(); z.infer types are the single DTO type source"
  - "frontend/src/lib/money.ts — formatParts(value,currency,minorUnits,opts) Intl display-only decomposition ({cur,integer,fraction}); deriveMinorUnits(currency) via Intl resolvedOptions; ZERO money arithmetic (guard-tested)"
  - "frontend/src/lib/errors.ts — toUiError(e) -> UiError union; isLoginCredentialsError(e,url) (login-400 = creds, not refresh); domainCodeToStep(code) survey-step map (ambiguous-multi-payer -> G)"
  - "frontend/src/lib/idempotency.ts — newIdempotencyKey()=crypto.randomUUID(); per-submit-attempt stability contract documented"
affects: [05-03, 05-04, all later wave-2/wave-3 UI plans, add-expense survey, balances, history, reports, settle, auth]

# Tech tracking
tech-stack:
  added: []
  patterns:
    - "zod DTOs derived from the REAL serializers (not the design docs): money fields z.string() (never z.number()); real snake_case field names; NO phantom fields; design/legacy/number-money payloads fail .safeParse at the boundary (don't trust the wire, T-05-03)"
    - "Money is DISPLAY-ONLY: formatParts decomposes one server string via Intl.NumberFormat.formatToParts into {cur,integer,fraction}; Number(value)/Math.abs feed Intl only — never returned/summed. A 'no money math' guard test reads the source and fails on any reduce/+-summation over .amount/.total/.balance (T-05-04)"
    - "Error mapping single source: toUiError branches status/shape (409+code->conflict, 400+code->domain, 400->fields, 403->forbidden, 401->unauthorized, 5xx/network->retry); login-endpoint 400 is invalid-credentials inline, never a refresh (Pitfall 2); domainCodeToStep returns focus to the survey step (never auto-decompose ambiguous multi-payer)"
    - "Idempotency helper mints crypto.randomUUID(); the per-submit-attempt stability contract is the CALLER's (hold in form state/ref; fresh only after success/reset — Pitfall 3)"
    - "Test source-introspection (guard tests) must resolve the source path from process.cwd() — under jsdom import.meta.url is an http: URL and fileURLToPath rejects it"

key-files:
  created:
    - frontend/src/api/dto.ts
    - frontend/src/api/dto.test.ts
    - frontend/src/lib/money.ts
    - frontend/src/lib/money.test.ts
    - frontend/src/lib/errors.ts
    - frontend/src/lib/errors.test.ts
    - frontend/src/lib/idempotency.ts
    - frontend/src/lib/idempotency.test.ts
  modified: []

key-decisions:
  - "Money objects in dto.ts are written multi-line (id field z.number() on its own line, money field z.string() on its own line) so the acceptance grep 'z.number() near balance/total/amount' returns no code match — the money invariant is visually unambiguous and grep-provable."
  - "formatParts owns the sign glyph (kind: credit '+', debit U+2212 '−', settled/zero none) by formatting Math.abs(value) and ignoring Intl's locale minusSign — so a server-signed balance and a UI-classified credit/debit render the same leading '.cur' sign+symbol; fraction carries a leading dot regardless of locale punctuation (ru-RU uses ','), empty for a 0-minor-unit currency."
  - "domainCodeToStep mapping: NEGATIVE_TOTAL->A; NO_PARTICIPANTS+FOOD_REQUIRES_EATER->B (participation/eat step); ALCOHOL_EXCEEDS_TOTAL->E (alcohol-vs-total), ALCOHOL_REQUIRES_DRINKER+ALCOHOL_LINE_INVALID->F (drinkers/lines); PAYMENTS_SUM_MISMATCH+PAYMENT_AMOUNT_NOT_POSITIVE+AMBIGUOUS_MULTI_PAYER_NETTING->G (payer step). Plan AC pinned A/B/G; the E-vs-F split for the alcohol codes was author discretion within the plan's 'alcohol/drinker -> E/F'."
  - "toUiError reads a minimal HttpErrorLike shape (no axios type dependency in lib/) so errors.ts stays decoupled from the axios client built in a later plan; isLoginCredentialsError falls back to err.response.config.url / err.config.url when no url is passed."

patterns-established:
  - "zod schema module mirrors backend serializer fields verbatim with line-ref comments; z.infer<typeof X> exported as the SPA's DTO types; generic Paginated = <T>(row) => z.object({next,previous nullable, results:array(row)})."
  - "Pure-unit RED-first TDD: write the *.test.ts (failing on the missing module), then the minimal implementation; table-drive pass/fail matrices (it.each)."
  - "Guard-by-source-introspection test: read the .ts source via readFileSync(resolve(process.cwd(),'src/...')), strip comments, assert the banned construct is absent — mirrors the backend AST float-guard intent on the frontend."

requirements-completed: ["EXP-02", "HIST-01", "HIST-02", "RPT-01", "RPT-02"]

# Metrics
duration: 10min
completed: 2026-05-31
---

# Phase 5 Plan 02: Data-Contract Layer (zod DTOs + Money + Errors + Idempotency) Summary

**The SPA's data-contract foundation: hand-written zod DTOs mirroring the REAL Phase 2-4 serializers (money as `z.string()`, real snake_case names, no phantom fields — legacy/number-money payloads fail parse), a display-only `Money` formatter with zero arithmetic (guard-tested), a `status/code -> UiError` mapping (login-400 = creds not refresh; ambiguous-multi-payer -> survey step G), and a per-submit-attempt idempotency key — all built RED-first.**

## Performance

- **Duration:** 10 min
- **Started:** 2026-05-31T13:59:52Z
- **Completed:** 2026-05-31T14:09:53Z
- **Tasks:** 3
- **Files modified:** 8 (4 implementation + 4 test, all under `frontend/`)

## Accomplishments
- **`api/dto.ts`** — zod schemas mirror the REAL serializers verbatim (verified from `backend/apps/{expenses,trips}/serializers.py` + `services.py` dict-builders + `domain/errors.py`): `Trip[id,name,currency,status,created_at]` (NO minorUnits/members/payerNodes), `Person[...,user?,settled_by?,...]`, `ExpenseRead` (`total` string), `Balances` (`per_payer[].payer/balance`, `edges[].debtor/creditor/amount`), `Reports` (`by_category`/`by_payer`), `ExpenseResult.breakdown` (`per_individual`/`per_payer_charge`/`per_payer_balance` — no food/alcohol fields), `Settlement` (NO `note`), `ReceiptRead`, `Jwt`, generic `Paginated<T>`. Money is `z.string()` everywhere; `z.infer` types exported. A design-shaped payload (`perPayer`/`payerId`/`net`, `SplitResult`, `total:142.5` as a number) **fails `.safeParse`** — the "don't trust the wire" gate (T-05-03).
- **`lib/money.ts`** — `formatParts(value,currency,minorUnits,opts)` decomposes one server string via `Intl.NumberFormat.formatToParts` into `{cur,integer,fraction}` for the design's `.cur`/`.minor` spans; `deriveMinorUnits(currency)` reads `Intl resolvedOptions().maximumFractionDigits` (EUR→2, JPY→0, BHD→3, default 2). ZERO money arithmetic — proven by the passing `-t "no money math"` guard test (T-05-04).
- **`lib/errors.ts`** — `toUiError(e)` -> `{domain|fields|conflict|forbidden|unauthorized|retry}`; `isLoginCredentialsError(e,url)` treats a `/auth/login/` 400 as invalid-credentials (NOT a refresh — Pitfall 2); `domainCodeToStep(code)` maps the real domain codes to the add-expense survey step (`AMBIGUOUS_MULTI_PAYER_NETTING` -> `G`, never auto-decompose). Raw server text never reaches the UI (T-05-05).
- **`lib/idempotency.ts`** — `newIdempotencyKey()=crypto.randomUUID()` with the per-submit-attempt stability contract documented (T-05-06, Pitfall 3).
- **Full verification green:** the 4 new test files 66/66; full suite 111/111 (no 05-01 parity regression); `tsc -b --noEmit` exit 0; `npm run build` exit 0; `-t "no money math"` guard passes.

## Task Commits

Each task was committed atomically (local-only — never pushed):

1. **Task 1: zod DTOs (api/dto.ts) mirroring the REAL serializers** - `543b96b` (feat)
2. **Task 2: money.ts (Intl display-only) + no-money-math guard test** - `4812710` (feat)
3. **Task 3: errors.ts (status/code → UiError) + idempotency.ts** - `8cd82c3` (feat)

**Plan metadata:** committed with this SUMMARY (docs: complete plan).

## Files Created/Modified
- `frontend/src/api/dto.ts` - zod schemas mirroring the real serializers; money `z.string()`; `z.infer` DTO types; generic `Paginated<T>`.
- `frontend/src/api/dto.test.ts` - real Greek-trip fixtures parse; design/legacy/number-money payloads fail `.safeParse` (don't trust the wire).
- `frontend/src/lib/money.ts` - `formatParts` Intl display-only decomposition + `deriveMinorUnits`; zero arithmetic.
- `frontend/src/lib/money.test.ts` - part-decomposition cases + minorUnits=0 (JPY) variant + the `no money math` source-guard test.
- `frontend/src/lib/errors.ts` - `toUiError` union + `isLoginCredentialsError` + `domainCodeToStep`.
- `frontend/src/lib/errors.test.ts` - status/shape -> kind matrix; login-400 = creds; domain code -> step G.
- `frontend/src/lib/idempotency.ts` - `newIdempotencyKey()` (crypto.randomUUID) + stability-contract doc.
- `frontend/src/lib/idempotency.test.ts` - uuid shape + two-calls-distinct (caller holds it stable).

## Decisions Made
See `key-decisions` frontmatter. Most consequential: (1) money objects in `dto.ts` are written multi-line so the `z.number()`-near-money acceptance grep is unambiguously clean; (2) `formatParts` owns the sign glyph by formatting `Math.abs(value)` and ignoring Intl's locale minusSign, so credit/debit/settled render the design's leading `+€`/`−€`/`€` consistently; (3) the alcohol domain codes were split `ALCOHOL_EXCEEDS_TOTAL→E` vs `ALCOHOL_REQUIRES_DRINKER`/`ALCOHOL_LINE_INVALID→F` within the plan's "alcohol/drinker → E/F" latitude.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `no money math` guard test failed to load under jsdom (`import.meta.url` is an `http:` URL)**
- **Found during:** Task 2 (running `money.test.ts`)
- **Issue:** The guard test read its source via `fileURLToPath(new URL("./money.ts", import.meta.url))`. Under the jsdom Vitest environment `import.meta.url` is an `http:`-scheme URL, so `fileURLToPath` threw `TypeError: The URL must be of scheme file` and the whole suite failed to load (0 tests ran).
- **Fix:** Resolve the source path from the Vitest cwd instead: `readFileSync(resolve(process.cwd(), "src/lib/money.ts"), "utf8")` (cwd = `frontend/`). Swapped the `node:url` import for `node:path`.
- **Files modified:** frontend/src/lib/money.test.ts
- **Verification:** `npx vitest run src/lib/money.test.ts` loads and the `no money math` test runs; `-t "no money math"` passes.
- **Committed in:** `4812710` (Task 2 commit)

**2. [Rule 1 - Bug] `money.test.ts` JPY integer expectation ignored locale grouping**
- **Found during:** Task 2 (GREEN run)
- **Issue:** A test asserted `formatParts("1500","JPY",0).integer === "1500"`, but `Intl.NumberFormat("ru-RU")` correctly groups thousands (`"1 500"`), so the assertion was wrong (the implementation was correct). Forcing `"1500"` would have required stripping the locale grouping the design relies on.
- **Fix:** Corrected the no-fraction assertion to a sub-1000 JPY value (`"500"` → no group) and added an explicit grouping case documenting `JPY 1500 → "1 500"` in ru-RU. Implementation unchanged.
- **Files modified:** frontend/src/lib/money.test.ts
- **Verification:** `money.test.ts` 14/14 pass.
- **Committed in:** `4812710` (Task 2 commit)

---

**Total deviations:** 2 auto-fixed (1 blocking test-harness fix, 1 test-expectation bug). Both confined to a single test file; no implementation/contract change.
**Impact on plan:** Necessary to make the plan's own `<verify>`/acceptance gates pass under the jsdom runner. No scope creep; no backend/domain/Python files touched; all 8 files under `frontend/`.

## TDD Gate Compliance

This is a `type: tdd` plan and each task was executed RED-first: the `*.test.ts` was written and run FIRST (failing on the missing module — RED confirmed for all 3 tasks via `Test Files 1 failed … no tests`), then the minimal implementation made it GREEN. **However, each task was committed as a SINGLE `feat(...)` commit (test + implementation together) rather than a separate `test(...)` RED commit followed by a `feat(...)` GREEN commit.** Rationale: these are pure units where the RED/GREEN cycle was a within-task loop, and the plan's task structure is one task = one unit with a combined `<action>` (write test FIRST, then implementation). The RED phase was verified live before each implementation but is not preserved as a distinct commit. If a strict `test(...)`-then-`feat(...)` commit trail is required, it is absent here by this choice — flagged for the verifier.

## Issues Encountered
- **Locale punctuation in `ru-RU`:** `Intl.NumberFormat("ru-RU")` uses a comma decimal and a space group separator and places the symbol *after* the number. `formatParts` deliberately reassembles the design's leading sign+symbol `.cur` and a dot-prefixed `.minor`, ignoring the locale `decimal`/`literal`/`minusSign`/`group`-position parts — so the decomposed output matches the `balances.html` DOM regardless of locale. (The integer span still preserves locale grouping, which is the desired display.)
- **Acceptance-grep precision:** the literal AC greps for `z.number()` near money and for phantom names (`note`, `members`, etc.) initially matched my explanatory *comments*. Resolved by reformatting the money objects multi-line (so no code line co-locates `z.number()` with a money key) and confirming the phantom names appear only in comments that explain their deliberate absence — code-line hits = 0 for all.

## User Setup Required
None - no external service configuration required. (Live API integration + Docker frontend smoke remain deferred HUMAN-UAT per VALIDATION.md; not in this wave.)

## Next Phase Readiness
- The data-contract layer is ready: every later 05-* plan imports typed DTOs from `api/dto.ts` (and its `z.infer` types), formats amounts via `lib/money.ts`, maps errors via `lib/errors.ts`, and mints idempotency keys via `lib/idempotency.ts`.
- **05-03** (per the 05-01 SUMMARY) expands `src/test/setup.ts` with the MSW server and adds the axios `client.ts` (CSRF + 401-refresh interceptors) that consumes `toUiError`/`isLoginCredentialsError` and `Schema.parse` at the boundary.
- The add-expense survey reducer (later plan) consumes `domainCodeToStep` for error→step focus and `newIdempotencyKey` held stable per submit attempt.
- No blockers.

## Self-Check: PASSED

(see appended verification below)

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
