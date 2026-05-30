---
phase: 1
slug: calculation-domain-engine
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-05-30
---

# Phase 1 — Validation Strategy

> Per-phase validation contract for feedback sampling during execution.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | pytest 9.x + Hypothesis 6.x (property-based) |
| **Config file** | `pyproject.toml` / `pytest.ini` — Wave 0 installs |
| **Quick run command** | `pytest tests/domain -q` |
| **Full suite command** | `pytest tests/domain --cov=domain --cov-report=term-missing` |
| **Estimated runtime** | ~10–30 seconds (pure functions; Hypothesis bounded) |

Additional guards: `lint-imports` (import-linter — no `import django` under `domain/`) and an AST guard test (no `float` in the money path under `domain/`).

---

## Sampling Rate

- **After every task commit:** Run `pytest tests/domain -q`
- **After every plan wave:** Run full suite + `lint-imports`
- **Before `/gsd-verify-work`:** Full suite green, coverage ~100% on `domain/`, purity guards pass
- **Max feedback latency:** ~30 seconds

---

## Per-Requirement / Invariant Verification Map

| Requirement / Invariant | Behavior validated | Test Type | Automated Command | Status |
|--------------------------|--------------------|-----------|-------------------|--------|
| CALC-01 | participant share → roll-up to payer (pennies assigned at individual level before roll-up; CC-24/CC-56) | unit + property | `pytest tests/domain/test_rollup.py` | ⬜ pending |
| CALC-02 | per-payer balances + pairwise-from-ledger net (CC-50; not greedy) | unit + property | `pytest tests/domain/test_netting.py` | ⬜ pending |
| CALC-03 | exact minor-unit math; largest-remainder + tie-break remainder-DESC→id-ASC (CC-44) | unit + property | `pytest tests/domain/test_money.py` | ⬜ pending |
| CALC-04 | netting/взаимозачёт; canonical netting example | unit | `pytest tests/domain/test_netting.py -k canonical` | ⬜ pending |
| CALC-05 | recompute-from-active-ledger; INV-1..INV-8 hold | property | `pytest tests/domain/test_invariants.py` | ⬜ pending |
| CALC-06 | all CORNER-CASES.md fixtures (CC-01..CC-72) green | parametrized + property | `pytest tests/domain/test_corner_cases.py` | ⬜ pending |
| INV-1 | Σ(shares) == total | property | `pytest tests/domain/test_invariants.py -k sum_conservation` | ⬜ pending |
| INV-2 | food + alcohol == total (independent component rounding; CC-43/CC-48) | property | `pytest tests/domain/test_invariants.py -k food_alcohol` | ⬜ pending |
| INV-3 | Σ(payments) == total | property | `pytest tests/domain/test_invariants.py -k payments` | ⬜ pending |
| INV-4 | Σ(all payer balances) == 0 | property | `pytest tests/domain/test_invariants.py -k zero_sum` | ⬜ pending |
| INV-5 | pairwise antisymmetry | property | `pytest tests/domain/test_invariants.py -k antisymmetry` | ⬜ pending |
| INV-6 | determinism under input shuffle (incl. penny assignment) | property | `pytest tests/domain/test_invariants.py -k shuffle` | ⬜ pending |
| INV-7 | recompute-from-scratch == incremental | property | `pytest tests/domain/test_invariants.py -k recompute` | ⬜ pending |
| INV-8 | soft-deleted contributes 0 (engine-side: excluded ledger entry) | unit | `pytest tests/domain/test_netting.py -k disabled` | ⬜ pending |
| Purity (CALC-03/05) | no `import django` / no `float` in money path under `domain/` | guard | `lint-imports && pytest tests/domain/test_purity.py` | ⬜ pending |

---

## Wave 0 Requirements

- [ ] Python project scaffold (`pyproject.toml`) with pytest, hypothesis, import-linter, coverage (dev deps); target 3.13, develop on local 3.11.9
- [ ] `tests/domain/conftest.py` — shared fixtures + CORNER-CASES fixture loader
- [ ] import-linter contract config (`.importlinter` or `[tool.importlinter]`) — `domain` may not import `django`
- [ ] `pytest tests/domain` runs green on an empty/stub suite (framework wired)

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|----------|-------------|------------|-------------------|
| (none) | — | — | All phase behaviors have automated verification — this is a pure, deterministic engine. |

---

## Validation Sign-Off

- [ ] All tasks have `<automated>` verify or Wave 0 dependencies
- [ ] Sampling continuity: no 3 consecutive tasks without automated verify
- [ ] Wave 0 covers all MISSING references
- [ ] No watch-mode flags
- [ ] Feedback latency < 30s
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
