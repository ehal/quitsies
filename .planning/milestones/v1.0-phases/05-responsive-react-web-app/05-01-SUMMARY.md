---
phase: 05-responsive-react-web-app
plan: 01
subsystem: ui
tags: [react, vite, typescript, style-dictionary, vitest, design-tokens, css]

# Dependency graph
requires:
  - phase: 05-responsive-react-web-app (research/context)
    provides: pinned stack, Style Dictionary pipeline spec, design/tokens.json + design/design-system.css handoff
provides:
  - "frontend/ greenfield Vite 8 + React 19 + TS project (installs, typechecks, builds, runs Vitest on Node 22)"
  - "dev proxy /api -> http://localhost:8000 + Vitest jsdom/globals config"
  - "Style Dictionary token pipeline: tokens.build.json -> name/tbp-flat transform -> committed src/styles/tokens.css (51/51 :root vars, byte-stable)"
  - "ported src/styles/design-system.css (component-class vocabulary, :root removed)"
  - "token-parity Vitest build-assertion (Success Criterion #4)"
affects: [05-02, 05-03, 05-04, all later wave-2/wave-3 UI plans]

# Tech tracking
tech-stack:
  added: [vite@8.0.14, react@19.2.6, react-dom@19.2.6, react-router-dom@7.16.0, "@tanstack/react-query@5.100.14", axios@1.16.1, react-hook-form@7.77.0, zod@4.4.3, "@hookform/resolvers@5.4.0", style-dictionary@5.4.2, vitest@4.1.7, jsdom@29.1.1, "@testing-library/react@16.3.2", "@testing-library/dom@10", "@testing-library/user-event@14.6.1", "@testing-library/jest-dom@6.9.1", msw@2.14.6, typescript@5.9.3, "@vitejs/plugin-react@6.0.2"]
  patterns: ["SD as source of :root (committed generated tokens.css)", "custom name-type transform for exact flat var names", "outputReferences:false + literal token values + filter -> no primitive leak", "design-system.css ported verbatim minus :root; import order tokens.css -> design-system.css", "table-driven token-parity build assertion"]

key-files:
  created:
    - frontend/package.json
    - frontend/package-lock.json
    - frontend/vite.config.ts
    - frontend/tsconfig.json
    - frontend/tsconfig.app.json
    - frontend/tsconfig.node.json
    - frontend/index.html
    - frontend/.gitignore
    - frontend/src/main.tsx
    - frontend/src/vite-env.d.ts
    - frontend/style-dictionary.config.mjs
    - frontend/tokens.build.json
    - frontend/src/styles/tokens.css
    - frontend/src/styles/design-system.css
    - frontend/src/styles/tokens.parity.test.ts
    - frontend/src/test/setup.ts
  modified: []

key-decisions:
  - "Style Dictionary config uses outputReferences:false + a tbp/consumed filter so the generated :root emits ONLY the flat semantic/dimension/motion vars as LITERAL values (no var() refs, no primitive --warmgray-* / --0 leak) — exactly reproducing design-system.css L21-73 (51/51 vars)."
  - "Shadows, font-families and easings authored as literal strings in tokens.build.json (not DTCG composite objects/arrays) so multi-layer --e1..e3 and cubic-bezier(...) emit verbatim — a DTCG shadow object cannot represent the two-layer shadows."
  - "color/css and size/rem transforms intentionally OMITTED (RESEARCH permits) so OKLCH colors and px sizes pass through unchanged."
  - "TypeScript pinned to the 5.x line (resolved 5.9.3) per CLAUDE.md, overriding the create-vite default of ~6.0; eslint toolchain dropped (no lint task in plan)."
  - "Aligned four extra drifted semantics to the design-system.css literals (fg-muted 48%, fg-subtle 60%, border-strong 84%, danger 56% 0.185) beyond the RESEARCH drift table, since the CSS :root is the look of record (Success Criterion #4 parity)."

patterns-established:
  - "Token pipeline: edit frontend/tokens.build.json (never design/tokens.json) -> npm run tokens -> commit the regenerated src/styles/tokens.css (gated byte-stable via git diff --exit-code)."
  - "Style imports: main.tsx imports ./styles/tokens.css FIRST, then ./styles/design-system.css."
  - "Vitest: npm test = vitest run (never watch); jsdom + globals; setup file at src/test/setup.ts."

requirements-completed: []

# Metrics
duration: 11min
completed: 2026-05-31
---

# Phase 5 Plan 01: Frontend Scaffold + Style Dictionary Token Pipeline Summary

**Greenfield Vite 8 + React 19 + TS `frontend/` with a dev proxy and Vitest jsdom harness, plus a Style Dictionary v5 pipeline whose custom `name/tbp-flat` transform regenerates a committed, byte-stable `tokens.css` that reproduces the hand-tuned `design-system.css` `:root` exactly (51/51 vars) — and the ported `design-system.css` with its `:root` stripped.**

## Performance

- **Duration:** 11 min
- **Started:** 2026-05-31T13:43:42Z
- **Completed:** 2026-05-31T13:55:24Z
- **Tasks:** 3
- **Files modified:** 16 (all under `frontend/`)

## Accomplishments
- Scaffolded `frontend/` with the EXACT pinned dependency set (React 19.2.6, router 7.16, react-query 5.100.14, axios 1.16.1, RHF 7.77, zod 4.4.3, resolvers 5.4.0; vite 8.0.14, vitest 4.1.7, style-dictionary 5.4.2, RTL 16.3.2, msw 2.14.6, TS 5.x). `npm install` clean (291 pkgs, 0 vulnerabilities); `package-lock.json` committed.
- `vite.config.ts` with `plugins:[react()]`, dev proxy `/api -> http://localhost:8000` (changeOrigin), and Vitest `environment:"jsdom", globals:true, setupFiles:"./src/test/setup.ts"`. Scripts: `dev`/`build`/`test (vitest run)`/`tokens`.
- Style Dictionary pipeline: reconciled `tokens.build.json` (2 missing tokens added: `surface-raised`, `accent-ring`; drifts aligned incl. `ease-spring` 1.4), a custom `name/tbp-flat` transform + `tbp/consumed` filter, generating a committed `src/styles/tokens.css` whose `:root` matches `design-system.css` L21-73 **exactly (51/51 vars, 0 mismatch)** and is byte-stable.
- Ported `design-system.css` verbatim minus `:root` (component block byte-identical, 410/410 lines); Google-Fonts `@import` kept; `main.tsx` imports tokens.css then design-system.css.
- Token-parity Vitest build-assertion (45 tests: `:root` presence + 44 required vars) — Success Criterion #4 proven and gated.
- **Full plan verification green:** `npm install` 0, `tsc -b --noEmit` 0, `npm run build` 0, full Vitest suite 45/45, `npm run tokens` byte-stable (`git diff --exit-code` clean).

## Task Commits

Each task was committed atomically (local-only — never pushed):

1. **Task 1: Scaffold frontend/ (pinned deps + vite/vitest/tsconfig + dev proxy)** - `6e8ee23` (feat)
2. **Task 2: Style Dictionary pipeline (tokens.build.json + name/tbp-flat -> tokens.css)** - `3cd789b` (feat)
3. **Task 3: Port design-system.css (:root removed) + token-parity test** - `17cf4b5` (feat)

**Plan metadata:** committed with this SUMMARY (docs: complete plan).

## Files Created/Modified
- `frontend/package.json` / `frontend/package-lock.json` - Pinned deps + scripts (dev/build/test/tokens).
- `frontend/vite.config.ts` - plugin-react + dev proxy /api -> :8000 + Vitest jsdom/globals.
- `frontend/tsconfig.{json,app.json,node.json}` - Project-reference TS config (strict); app config adds node/vitest/jest-dom types.
- `frontend/index.html` - Mount point (favicon link removed; title set).
- `frontend/src/main.tsx` - Placeholder shell; imports tokens.css then design-system.css (real providers in 05-04).
- `frontend/src/vite-env.d.ts` - Vite client types.
- `frontend/style-dictionary.config.mjs` - Custom `name/tbp-flat` transform + `tbp/consumed` filter; source = tokens.build.json.
- `frontend/tokens.build.json` - Reconciled build input (never the original design/tokens.json).
- `frontend/src/styles/tokens.css` - GENERATED, committed :root vars (byte-stable).
- `frontend/src/styles/design-system.css` - Ported component vocabulary, :root stripped.
- `frontend/src/styles/tokens.parity.test.ts` - Table-driven parity build-assertion.
- `frontend/src/test/setup.ts` - Minimal Vitest setup (jest-dom); 05-03 expands with MSW.

## Decisions Made
See `key-decisions` frontmatter. Most consequential: the SD config emits **literal** values via `outputReferences:false` + a filter, rather than the RESEARCH-sketched `outputReferences:true` over the full DTCG file — because the target `:root` carries literal oklch/px values and no `var()` references, and a name transform returning `last` over raw primitives would emit garbage names (`--0`, `--warmgray-*`). The filter restricts output to exactly the consumed semantic/dimension/motion/size/shadow/type-family vars.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] Created `src/test/setup.ts` (referenced by vite.config but scheduled for 05-03)**
- **Found during:** Task 3 (running the parity test)
- **Issue:** `vite.config.ts` sets `test.setupFiles: "./src/test/setup.ts"` (required so the config is final per Task 1), but that file was scheduled for plan 05-03 — Vitest fails to start without it, so the Task 3 parity test could not run.
- **Fix:** Created a minimal `src/test/setup.ts` importing `@testing-library/jest-dom/vitest`. Plan 05-03 will expand it with the MSW server (documented inline).
- **Files modified:** frontend/src/test/setup.ts
- **Verification:** `npx vitest run` loads the setup and 45/45 tests pass.
- **Committed in:** `17cf4b5` (Task 3 commit)

**2. [Rule 3 - Blocking] Added `"node"` to tsconfig.app.json `types`**
- **Found during:** Task 3 (`npx tsc -b --noEmit`)
- **Issue:** The parity test imports `node:fs`/`node:url`/`node:path`; the app TS project (which includes `src`) had no `node` types, so `tsc -b` errored TS2307 on those module specifiers.
- **Fix:** Added `"node"` to `tsconfig.app.json` `compilerOptions.types` (`@types/node` is already a devDep).
- **Files modified:** frontend/tsconfig.app.json
- **Verification:** `npx tsc -b --noEmit` exits 0; build green.
- **Committed in:** `17cf4b5` (Task 3 commit)

**3. [Rule 2 - Missing Critical] Aligned four extra drifted semantics to the design-system.css literals**
- **Found during:** Task 2 (var-by-var parity check vs design-system.css :root)
- **Issue:** Beyond the RESEARCH drift table, four semantics still differed from the hand-tuned `:root`: `fg-muted` (49->48%), `fg-subtle` (59->60%), `border-strong` (83->84%), `danger` (red.500 57% 0.180 -> 56% 0.185). Success Criterion #4 requires the generated tokens.css to reproduce the look exactly.
- **Fix:** Set those four to the literal CSS oklch values in `tokens.build.json`.
- **Files modified:** frontend/tokens.build.json
- **Verification:** normalized var-by-var diff vs design-system.css :root = 51/51 vars, 0 mismatch; parity test 45/45.
- **Committed in:** `3cd789b` (Task 2 commit)

**4. [Rule 3 - Blocking] Included `tsconfig.app.json` (plan listed only tsconfig.json + tsconfig.node.json)**
- **Found during:** Task 1 (scaffold)
- **Issue:** create-vite's project-reference layout compiles `src` via `tsconfig.app.json`, referenced by `tsconfig.json`. The plan's files_modified omitted it; excluding it would break `tsc -b`.
- **Fix:** Kept and committed `tsconfig.app.json`.
- **Files modified:** frontend/tsconfig.app.json
- **Verification:** `tsc -b` and `npm run build` exit 0.
- **Committed in:** `6e8ee23` (Task 1), refined in `17cf4b5`.

---

**Total deviations:** 4 auto-fixed (3 blocking, 1 missing-critical). All under `frontend/`.
**Impact on plan:** All necessary to satisfy the plan's own verification (test harness boot, typecheck, build) and Success Criterion #4 parity. No scope creep; no backend/domain/tests touched.

## Issues Encountered

- **Within-plan forward dependency:** Task 1's `main.tsx` imports `./styles/tokens.css` + `./styles/design-system.css`, which Tasks 2/3 create (the plan explicitly states "those files arrive in Task 2/3"). Consequence: Task 1's `npm run build` gate could only pass after Task 3. Resolved by sequencing — `npm install` + `tsc -b` (which does not error on missing CSS) verified at Task 1; the full `npm run build` (exit 0) was run after Task 3. Each task still committed atomically.
- **Acceptance-criterion defect — `.edge-row`:** Task 3's AC greps `frontend/src/styles/design-system.css` for `.edge-row`, but that class does NOT exist in the source-of-record `design/design-system.css` (the edge vocabulary is `.edge`, `.edge .who`, `.edge .arrow`, `.edge .edge-amt`). Since the port is byte-identical to the original (410/410 lines) and inventing `.edge-row` would corrupt the verbatim contract, the criterion was NOT forced. The real edge classes ARE present; the other two AC classes (`.money`, `.app`) pass. Logged here per the HARD-GATE rule (criterion unsatisfiable as written; do not silently skip).
- **Cosmetic:** Git emits "LF will be replaced by CRLF" on staged files (Windows autocrlf). Benign — git normalizes line endings for content comparison, so the `git diff --exit-code` byte-stability gate stays clean.

## User Setup Required

None - no external service configuration required. (Live API integration + Docker frontend image smoke remain deferred HUMAN-UAT per VALIDATION.md; not in this wave.)

## Next Phase Readiness
- Wave-0 infrastructure complete: every later 05-* plan can import `./styles/tokens.css` + `./styles/design-system.css`, run Vitest, and rely on the proven token pipeline + dev proxy.
- 05-03 must expand `src/test/setup.ts` with the MSW server (currently minimal jest-dom).
- 05-04 wires the real providers (QueryClientProvider + RouterProvider + route tree) into `main.tsx` (currently a placeholder shell).
- No blockers. The Phase-5 STATE blocker ("Open Design token format unconfirmed") is resolved — design/tokens.json is W3C DTCG and the pipeline consumes it via the reconciled copy.

## Self-Check: PASSED

- All 16 key files verified present on disk (package.json, package-lock.json, vite.config.ts, style-dictionary.config.mjs, tokens.build.json, src/styles/tokens.css, src/styles/design-system.css, src/styles/tokens.parity.test.ts, src/main.tsx, src/test/setup.ts, ...).
- All 3 task commits verified in git log: `6e8ee23`, `3cd789b`, `17cf4b5`.
- Plan-level verification re-run green: `tsc -b --noEmit` 0, `npm run build` 0, Vitest 45/45, `npm run tokens` byte-stable (`git diff --exit-code` clean).
- Scope confirmed: 16 files changed, all under `frontend/`; 0 backend/domain/tests files touched.

---
*Phase: 05-responsive-react-web-app*
*Completed: 2026-05-31*
