# Retrospective: Trip Budget Planner

A living record of what each milestone taught us. Newest milestone first; cross-milestone trends at the bottom.

## Milestone: v1.0 — MVP

**Shipped:** 2026-06-01
**Phases:** 6 | **Plans:** 33 | **Tasks:** 83

### What Was Built

A provably-correct shared-expense tracker for group trips, end-to-end: a pure Django-free `domain/`
engine (largest-remainder split, drinkers-vs-eaters alcohol sub-split, payer-overlay roll-up,
pairwise-from-ledger net balances) proven at 100% coverage against the full CORNER-CASES contract +
INV-1..INV-8 properties; a Django/DRF persistence + service + API layer (cookie-JWT auth, trip-scoped
IDOR, append-only audit, soft-delete, atomic composite expense entry, recompute-on-read balances,
settlements, reports, guided trip-setup, auth-gated receipt upload); and a responsive React 19 SPA
that holds zero money math, rendered from Open Design tokens. Phase 6 closed the three gaps the
milestone audit caught (expense-detail enrichment for HIST-02/RCPT-02 + a read-only categories
endpoint for EXP-01/EXP-03).

### What Worked

- **Correctness-first / API-first ordering.** Building and proving the pure engine in isolation
  before any I/O meant the highest-risk component (the money math) was verified first. The
  two-part purity contract (import-linter no-Django + an AST no-float guard over the money path),
  live from Wave 0, made "no float in the ledger" structurally enforced, not aspirational.
- **Money discipline held across every seam.** Integer minor units in the engine, `Decimal` at
  boundaries, decimal **strings** on the wire, `z.string()` in the SPA — the milestone's headline
  win was **zero field-name mismatches** between the frontend DTOs and the real serializers.
- **The milestone audit earned its keep.** Per-phase verification said "my part is done," but the
  cross-phase integration check caught three requirements that were `[x]` yet actually *partial*
  end-to-end (the detail endpoint under-serialized HIST-02/RCPT-02; a latent multi-trip category-id
  defect). That's exactly the gap a milestone audit exists to find.
- **Wave-based execution + thin-views→fat-services→pure-engine** kept plans parallelizable and the
  calculation logic single-sourced.

### What Was Inefficient

- **The frontend was built ahead against a *guessed* backend shape.** Phase 5 implemented the
  expense-detail UI (and its MSW fixture) against a full-shape contract the backend didn't actually
  serve yet, and was simultaneously *too pessimistic* about what rendered. The result was the
  Phase-6 "Pitfall-1" reconciliation — alignable, but avoidable had the producer (serializer)
  landed first or the consumer mirrored the *real* shape. **Lesson:** build the consumer against
  the real producer, or land the producer first.
- **Latent multi-trip defect hid until the audit.** Category names were hardcoded to «Категория #id»
  and the add-expense form fell back to seeded ids — fine for the single-trip subject, a 400 for any
  2nd+ trip. A missing read endpoint masked by happy-path data.
- **Nyquist frontmatter drift.** P1/P2/P4 shipped strong green suites but their
  `nyquist_compliant` flag was never flipped to `true` — bookkeeping that made the audit look
  worse than reality.

### Patterns Established

- **Backend serializer = single source of truth; the frontend mirrors it field-for-field.** The
  "zero field-name mismatch" invariant is the contract gate for a 3-surface API-first product.
- **Recompute-on-read balances** over the active ledger with a **frozen per-expense overlay
  snapshot** (a later overlay change never rewrites history).
- **Soft-delete + append-only audit** everywhere; every list `get_queryset` membership-scoped
  (object perms don't cover lists).
- **`services.py` is the sole engine importer** (enforced by import-linter), so calculation logic
  can't drift into views or the bot/mobile clients.

### Key Lessons

1. Land the data **producer** before (or alongside) its **consumer**; a UI built against a guessed
   API shape buys a reconciliation phase later.
2. Keep the **milestone audit's cross-phase integration check** — it catches "done per phase, gap
   per milestone" that no single phase verification will.
3. Flip validation/quality flags **at execution**, not never — green suites with stale frontmatter
   read as coverage holes at audit time.
4. **Deferred ≠ done, but deferred-and-documented is honest.** The Docker/Postgres operational UAT
   and the MEMBER-02 invite were sealed as explicit `tech_debt`, not silently dropped.

### Cost Observations

- **Model mix:** opus for planning/execution/research/fix/verify-author work; sonnet for the
  checker/integration/review/verify passes — the quality profile.
- **Sessions:** v1.0 finished with a single end-to-end autonomous run for the final phase + the
  milestone lifecycle (discuss → plan → execute → review → verify → audit → complete), pausing only
  at genuine decision points (grey-area acceptance, the tech-debt gate, an externally-authored
  uncommitted fix).
- **Notable:** a concurrent session committed two unrelated fixes (django-allauth extra; an
  auth-refresh-loop fix) onto `master` mid-run; the worktree/rebase handling kept history linear and
  lost nothing.

---

## Cross-Milestone Trends

| Milestone | Phases | Plans | Tasks | Status | Notable |
|-----------|--------|-------|-------|--------|---------|
| v1.0 MVP | 6 | 33 | 83 | shipped 2026-06-01 (`tech_debt`) | provably-correct engine; zero field-name mismatch; Docker UAT deferred |

*Seed entry — trends accumulate as later milestones ship.*
