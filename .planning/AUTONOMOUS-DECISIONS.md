# Autonomous Run — Decisions Log

**Run:** `/gsd-autonomous --from 3 --to 4`
**Started:** 2026-05-31 (overnight, unattended)
**Operator instruction (RU):** "я ушел спать, все требуемые от меня вопросы в процессе исполнения
делай по твоему первому рекомендованному варианту, список этих вопросов и принятого решения сложи
в файл. твоя задача - полностью довести эти две фазы до конца." + "после исполнения фаз - проводи
глубокое код ревью, автоматически фикси и дальше приступай к следующим задачам. с утра я должен
увидеть две выполненные фазы."

**Translation of the mandate:**
- Run phases 3 and 4 to full completion, unattended.
- For every question that would normally require the user, take **my first / recommended option**
  and proceed — do NOT call `AskUserQuestion` (user is asleep).
- Log every such question + the decision taken in this file.
- After executing each phase: **deep code review + automatic fix**, then continue.
- By morning: two completed phases.

This file is the audit trail. Each entry: **Context → Question → Options → Decision → Rationale.**

---

## Pre-flight decisions (before any phase work)

### D0.1 — Execution model: sequential, no git worktrees
- **Context:** `workflow.use_worktrees` was unset (defaults to `true`) → parallel executors would
  run in isolated git worktrees. Host is Windows 10 / PowerShell; the run is fully unattended
  overnight. The execute-phase workflow documents multiple Windows-specific worktree hazards
  (lock contention on `.git/config.lock`, `#2774` .git destruction, `#2070` SUMMARY loss,
  `#2410` stream-idle stdio hangs at high cache_read).
- **Question:** Parallel worktree isolation (default, faster) vs. sequential main-tree execution
  (slower, simpler, more robust)?
- **Decision:** **Sequential** — set `workflow.use_worktrees=false` for this run.
- **Rationale:** Unattended ⇒ reliability ≫ speed. Sequential eliminates worktree lock races and
  merge-back complexity entirely; the workflow fully supports it as a first-class path. No human is
  awake to recover from a 3am parallel-worktree hang. Re-enable with
  `gsd-sdk query config-set workflow.use_worktrees true` for faster future runs.

### D0.2 — Code review depth: deep
- **Context:** User explicitly asked for "глубокое код ревью" (deep code review).
  `workflow.code_review_depth` was `standard`.
- **Decision:** Set `workflow.code_review_depth=deep`; run post-phase review as
  `gsd-code-review {phase} --fix --auto` (deep review + auto-fix + re-review loop, max 3 iters).
- **Rationale:** Directly honors the user request. Persisting `deep` is consistent with the
  project's correctness-first ethos.

### D0.3 — Skip UI-SPEC generation for phases 3 & 4 (`--skip-ui`)
- **Context:** plan-phase step 5.6 + autonomous step 3a.5 detect "frontend" phases via a loose
  case-insensitive substring grep (`UI|interface|frontend|component|layout|page|screen|view|form|
  dashboard|widget`). Both phases trip it on **false positives**:
  - Phase 3: matches `ui` inside "g**ui**ded" (×4).
  - Phase 4: matches "**form**-data", "**view**ed".
  Both phases are pure backend (Django service layer / REST API; receipt file upload). The ROADMAP
  states **Phase 5 (React) is the only UI phase**, and both CONTEXT.md files list "React UI →
  Phase 5" as out of scope. Left unhandled, plan-phase's gate 5.6 would EXIT the workflow demanding
  a UI-SPEC (blocking the run), and autonomous 3a.5 would waste effort generating a React design
  contract for a JSON API.
- **Question:** Generate a UI-SPEC (per the literal grep) or skip it as a false positive?
- **Decision:** **Skip UI-SPEC** for both phases — pass `--skip-ui` to plan-phase; do not run
  `gsd-ui-phase`; skip the advisory `gsd-ui-review` (no UI-SPEC will exist).
- **Rationale:** Correct per the project's own architecture. A React design contract is meaningless
  for a Django API/service phase. This is exactly the kind of grey-area call delegated to me.

### D0.4 — Force non-interactive research (`--research`)
- **Context:** plan-phase step 5 asks the user (via AskUserQuestion) whether to research, unless an
  explicit `--research`/`--skip-research` flag is given. `workflow.research=true`; neither phase has
  RESEARCH.md yet. Both phases (ORM↔engine service bridge with atomic multi-row writes + domain
  validation surfacing; secure auth-gated media upload with EXIF stripping) genuinely benefit from
  research.
- **Decision:** Pass `--research` so plan-phase researches without prompting.
- **Rationale:** "Research first" is the recommended option for new backend integrations; the flag
  suppresses the gate cleanly so the run stays autonomous.

### D0.5 — Gate-handling policy for the whole run
- **Policy:** I act as the orchestrator and **never call `AskUserQuestion`**. For every gate
  (planner source-audit gaps, phase-split, checkpoints, verification `human_needed`/`gaps_found`,
  failure handlers, regression handlers), I take the **first/recommended option**, record it here,
  and continue. Verification `human_needed` items are persisted to HUMAN-UAT.md by the workflow and
  acknowledged as deferred manual testing (they do not block phase completion).
- **Baseline captured:** full test suite green before starting — **314 passed** (`python -m pytest -q`).

---

## Phase 3 — Expense Service Layer & REST API

### D3.1 — Plan-phase invocation flags
- **Decision:** Invoked `gsd-plan-phase 3 --research --skip-ui` (rationale per D0.3/D0.4). Research →
  pattern-map → plan → plan-checker all ran. Research produced 03-RESEARCH.md (777 lines, HIGH
  confidence); pattern-map mapped 20 files to Phase-2 trips-app analogs; planner produced 4 plans /
  4 sequential waves; all 17 REQ-IDs + 14 CC-IDs + every CONTEXT decision covered.

### D3.2 — Plan-checker blockers fixed in-place (not via a fresh planner agent)
- **Context:** gsd-plan-checker returned **3 blockers + 3 warnings**. All blockers were surgical
  plan-text errors, not structural design flaws.
- **Question:** Spawn a fresh ~200K-token gsd-planner to revise (the literal workflow path) vs.
  apply the surgical edits directly and re-run the checker?
- **Decision:** **Apply directly + re-run checker.** Same correctness outcome, ~200K tokens cheaper.
  Fixes applied:
  - **B1 (03-02 T3):** `self._serialize_existing(existing.expense)` (instance-method syntax inside a
    module-level function — would `NameError`) → factored a real module-level helper
    `_serialize_expense_result(expense)` defined in Task 1 step 6 and reused by the Task 3
    idempotency-replay path (both paths now return the identical shape). Added the helper to Task 1's
    acceptance-criteria grep list.
  - **B2 (03-03 T2):** `_scoped_trip()` called 3×/request looked like 3 membership queries. Verified
    the real Phase-2 `_scoped_trip` (trips/views.py:74-89) **already caches** on
    `self._scoped_trip_cache` (docstring: "runs once per request"). Made the caching invariant
    explicit in the plan so the executor copies it verbatim and the 3 calls resolve one consistent
    trip in one query.
  - **B3 (03-03 T3):** acceptance-criteria grep list omitted `FOOD_REQUIRES_EATER` (CC-72) +
    `ALCOHOL_EXCEEDS_TOTAL` (both already in the Task-3 action). Added them + `PAYMENT_AMOUNT_NOT_POSITIVE`
    so the done-gate verifies every rejection code.
- **Warnings:** W3 (validate-vs-persist ordering) — added a one-line note that persist-then-validate
  is intentional under `transaction.atomic()` (equivalent to validate-first, avoids restructuring
  `_build_expense_input`); do-not-"fix". W1 (HIST-01/02 frontmatter) and W2 (03-04 scope) — checker
  self-resolved (HIST-01/02 are Phase-5 reqs; 03-04 scope acceptable, "no split required"). No action.
- **Rationale:** The fixes are localized textual corrections; re-running the checker re-validates them
  and guards against regressions — rigor preserved, cost minimized.
- **Result:** plan-checker iteration 2 → **VERIFICATION PASSED**, 0 blockers. Plans committed; STATE
  set "ready to execute"; ROADMAP annotated (4 waves).

### D3.3 — Session-limit interruption mid-Wave-2 (recovered, no work lost)
- **Event:** The Anthropic session limit ("resets 6am") fired while the Wave-2 (03-02) executor was
  running (115 tool-uses in). On resume ("продолжай"), I spot-checked the tree per the execute-phase
  completion-signal fallback: **all 3 task commits had landed** (create_expense+CC-23, edit/disable/
  restore+A2-sign, idempotency), `services.py` + both test files existed, `03-02-SUMMARY.md` was
  written (Self-Check: PASSED) — only the final docs commit (SUMMARY+STATE) was left uncommitted.
- **Decision:** Finish the interrupted docs commit myself (2 commands) rather than resume the agent
  for a trivial commit. Verified first: import-linter both contracts KEPT, backend suite EXIT=0, all
  16 targeted correctness tests green (CC-23 freeze, A2 sign exact/over/partial/disabled, soft-delete-
  reopens, re-disable-409, idempotency replay+trip-scope). Committed 787ddbc.
- **Rationale:** Work was complete and verified; resuming a session-limited agent for one commit is
  wasteful. Spot-check-then-finish is the workflow's sanctioned recovery path.

### D3.4 — Execution outcome (all 4 waves)
- 03-01 foundation (4 commits) · 03-02 services (4) · 03-03 DRF surface (4) · 03-04 settlements/
  balances/reports/setup (4). **Full suite 314 → 407 passed (+93), EXIT=0**, import-linter 2 contracts
  KEPT, makemigrations clean. Notable executor auto-fixes (all sound, documented in SUMMARYs):
  - 03-02: import-linter carve-out had to ignore the `services→domain` re-export hop (services uses
    `from domain import …`, so per-engine-module edges don't exist); a direct engine import elsewhere
    still BREAKS the contract (proven).
  - 03-03: a **negative total leaked a 500** (DB CHECK tripped during persist before the engine guard —
    the persist-then-validate edge from W3); added a serializer `NEGATIVE_TOTAL` boundary guard → uniform
    400. Also made restore/re-disable reachable via action-aware `all_objects` (still membership-scoped).
  - 03-04: `trips/setup/` was 405'd by the `trips/<pk>/` route capturing `pk="setup"`; fixed URL mount
    order (expenses urls before trips urls). Trips/persons surface unaffected.

### D3.5 — Verification `human_needed` → DEFER (recommended option)
- **Context:** gsd-verifier scored **5/5 must-haves**, all 17 REQ-IDs satisfied, all 5 success criteria
  provably hold against the real codebase (170/170 backend tests, 2 import-linter contracts KEPT,
  makemigrations clean). Status is `human_needed` ONLY because of **2 Docker/Postgres-dependent items**
  (the `@pytest.mark.postgres` jsonb round-trip + the docker-compose smoke) — neither runnable on this
  host (CLAUDE.md: no Docker/Postgres locally).
- **Question (autonomous 3d):** "Validate now" vs "Continue without validation"?
- **Decision:** **Continue / defer.** Persisted both items to `03-HUMAN-UAT.md` (status partial) for the
  morning — same deferred-UAT bucket as Phase 2's docker smoke. The pure-logic correctness of both is
  already covered UNMARKED on sqlite-fast and passes.
- **Rationale:** The items are infrastructure-smoke deferrals, not correctness gaps; the user is asleep
  and cannot run Docker now; deferring is the only viable + recommended path and matches the established
  Phase-2 precedent. Phase 3 stands Complete (4/4) with all automated correctness proven.

### D3.6 — Deep code review findings + idempotency-spec follow-up (combined hardening)
- **Deep review (depth=deep, 30 files):** 3 Critical / 4 Warning / 3 Info. The money core is sound
  (no float, frozen overlay/CC-23, correct A2 sign, recompute-on-read, IDOR on list+detail, import-linter
  carve-out correct). The 3 Criticals are one systemic class — the documented persist-then-validate-under-
  atomic pattern left **two more DB-CHECK 500/stack-trace-leak holes** beyond the one 03-03 already fixed:
  - **CR-01:** negative payment `amount` trips `ck_payment_amount_nonneg` during persist → `IntegrityError`
    (not a DomainValidationError) → DRF 500 + stack-trace leak, BEFORE the engine's
    `PAYMENT_AMOUNT_NOT_POSITIVE` guard. The rejection matrix only tested `0.00` (passes the CHECK), so the
    negative path was never exercised.
  - **CR-02:** negative settlement `amount` — strictly worse (settlements have NO engine validation), so the
    DB CHECK is the only defense and only ever surfaces as a 500.
  - **CR-03:** `setup_trip` accepts an arbitrary `user` id unvalidated → (a) auth gap: any authed user can
    attach ANY real account to their trip with no invite/consent; (b) non-existent id → FK IntegrityError 500.
- **Idempotency follow-up (user directive, mid-run):** the user re-surfaced the STATE.md concern and gave a
  detailed spec. Audit of the as-built `IdempotencyKey(trip,key,expense,created_at)` + race-safe reserve/replay
  vs the spec → **4 gaps to close before phase-close:** (G1) no `payload_hash` → no **409 on same-key-different-
  payload**; (G2) replay returns **201, not idempotent 200**; (G3) `Idempotency-Key` absent from the
  **drf-spectacular OpenAPI schema**; (G4/G5) no tests for **exactly-one-audit-row** on double-submit and
  **soft-deleted-expense-keeps-key-occupied**. Core dedup/race-safety/trip-scoping/replay-skips-audit already
  correct.
- **Decision:** ONE focused gsd-executor does both (review Criticals+Warnings AND idempotency completion) —
  they touch the same files (services/serializers/models/views) and both need a migration, so a single agent
  avoids conflicts; commit each concern atomically. Then re-review (deep) to confirm, re-run the suite, and
  only then resolve the STATE.md idempotency concern + close the phase.
- **Rationale:** Honors the user's explicit "deep review + auto-fix" and the "make create idempotent before
  the endpoint locks" directive. The 500-leaks are real security/correctness regressions (info disclosure +
  the T-03-01 threat the phase claimed closed); fixing the whole persist-then-validate class at once
  (not just the 3 found instances) is the durable fix.
- **Combined-executor result (independently re-verified):** commits c253386 (Part A) + 7fb9076 (Part B) +
  9495345 (docs). All 10 review findings closed + all 5 idempotency gaps done. **Full suite 419 passed**
  (no domain regression), import-linter 2 KEPT, makemigrations clean (migration 0003), `spectacular` exit 0
  with the `Idempotency-Key` header in the schema. CR-03 resolved by making guided setup create
  **managed login-less Persons only** (raw user-id account-linking dropped — the safe v1 choice);
  WR-01 made `IsTripMember.has_permission` a real second layer that raises 404 (no-leak preserved).

### D3.7 — Re-review (iteration 2) + MEMBER-02 honest re-scope
- **Re-review (deep, scoped to the two hardening commits):** **0 Critical, 1 Warning, 2 inert Info.**
  Verified each new-logic risk OK: canonical payload-hash is order-stable + field-complete + float-free;
  the 409 path is leak-free and fires pre-atomic; every `create_expense` caller updated for the
  `(result, created)` tuple; the new `IsTripMember.has_permission` returns True (no false 404) on flat
  viewsets and enforces only on Balances/Reports. No new float/atomicity/IDOR.
- **The one Warning — MEMBER-02 traceability:** CR-03 correctly removed the unsafe account-linking, so
  MEMBER-02's "invite REGISTERED users" clause now has no code path — but REQUIREMENTS.md marked MEMBER-02
  Complete and the setup docstring still claimed it (code claiming a capability it doesn't implement).
- **Decision:** Re-scope honestly (no code-behavior change): REQUIREMENTS.md MEMBER-02 → **Partial**
  (managed-participant + any-member-add/edit clauses delivered; invite-registered-users deferred);
  TripSetupView docstring corrected to claim only the managed-participant clause; STATE.md gains a
  backlog follow-up for a consented invite/link-token endpoint (`POST /api/trips/{id}/invitations/`).
- **Rationale:** The CR-03 security fix is correct and stays; honesty in tracking matters more than a
  green checkmark. The deferred clause is small, clearly scoped, and recorded for a future phase. The
  `--auto` review loop has converged (0 Critical across 2 iterations).

---

## Phase 4 — Receipt Photo Upload

_(entries appended during execution)_

---

## Final summary

_(written at end of run)_
