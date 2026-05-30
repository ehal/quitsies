"""The single-engine-importer import-linter gate: KEPT on the real tree, BROKEN on a violation.

The architectural rule (CONTEXT/specifics, Pitfall 1, T-03-03): ONLY ``apps.expenses.services``
may import the pure engine modules (``domain.split`` / ``rollup`` / ``orchestrators`` /
``netting`` / ``money``). A stray ``from domain.orchestrators import ...`` in a view/serializer/
model would duplicate money math and silently drift the correctness guarantee — so the
``.importlinter`` ``single-engine-importer`` contract forbids it.

A gate is only trustworthy if it actually CATCHES a violation, so this test asserts BOTH
directions:

* the real codebase KEEPS the contract (no expenses module imports the engine today), and
* dropping an engine import into an expenses module (a temporary probe) BREAKS it.

import-linter is run via its CLI callable in a subprocess (no ``__main__`` on Windows Store
Python — CLAUDE.md). The apps live under ``backend/``, so ``backend/`` is put on the child's
import path (``sys.path.insert(0, "backend")`` inside the snippet, mirroring how pytest's
``pythonpath = ["backend"]`` and ``manage.py`` make ``apps.*`` importable).
"""

import subprocess
import sys
from pathlib import Path

# Repo root = three levels up from this file (tests/backend/<this>).
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
PROBE = REPO_ROOT / "backend" / "apps" / "expenses" / "_violation_probe.py"

_LINT_SNIPPET = (
    "import sys; sys.path.insert(0, 'backend'); "
    "from importlinter.cli import lint_imports; sys.exit(lint_imports())"
)


def _run_lint():
    """Run the import-linter gate from the repo root; return the CompletedProcess."""
    return subprocess.run(
        [sys.executable, "-c", _LINT_SNIPPET],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
    )


def test_single_engine_importer_kept_on_real_tree():
    """Both contracts (domain-purity + single-engine-importer) are KEPT on the real tree."""
    result = _run_lint()
    assert result.returncode == 0, (
        f"import-linter reported a broken contract on the clean tree:\n"
        f"{result.stdout}\n{result.stderr}"
    )
    assert "domain purity KEPT" in result.stdout
    assert "only expenses.services imports the engine KEPT" in result.stdout


def test_single_engine_importer_catches_a_violation():
    """An engine import in an expenses module (outside services.py) BREAKS the contract.

    Writes a temporary ``_violation_probe.py`` importing ``domain.orchestrators`` (an engine
    module), asserts the gate now fails and names the single-engine-importer contract, then
    removes the probe and asserts the tree is clean again.
    """
    PROBE.write_text(
        "from domain.orchestrators import compute_balances  # deliberate violation probe\n",
        encoding="utf-8",
    )
    try:
        broken = _run_lint()
    finally:
        PROBE.unlink(missing_ok=True)

    assert broken.returncode != 0, (
        "the single-engine-importer gate did NOT catch an engine import outside "
        f"services.py:\n{broken.stdout}\n{broken.stderr}"
    )
    # The break is attributed to the engine-importer contract, not domain purity.
    assert "_violation_probe is not allowed to import domain.orchestrators" in broken.stdout

    # Sanity: with the probe gone, the tree is clean again (no leaked probe file).
    assert not PROBE.exists()
    cleaned = _run_lint()
    assert cleaned.returncode == 0, (
        f"the tree did not return to clean after probe removal:\n"
        f"{cleaned.stdout}\n{cleaned.stderr}"
    )
