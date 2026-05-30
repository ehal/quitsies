"""AST purity guard — the no-binary-float half of the two-part purity contract.

import-linter (``.importlinter``) enforces the no-Django boundary; it checks IMPORTS and
cannot see a ``float(`` call. This guard walks the AST of the money path
(``domain/money.py`` and ``domain/split.py``) and FAILS on:

  * any call to the ``float`` builtin (``ast.Call`` whose func is ``Name('float')``),
  * any ``float`` literal (``ast.Constant`` whose value is a ``float``),
  * any ``float`` type annotation / bare identifier.

This catches the CC-47b float trap (``0.29 * 7 == 2.0299999999999998`` truncating to 202
instead of 203 cents). The money-path modules do not exist yet — they arrive in Waves 1-2 —
so the guard SKIPS missing files but is present now and becomes enforcing automatically the
moment those files land. It is also proven to pass against the current (still-empty) path.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

# Repo root: tests/domain/test_purity.py -> parents[2] is the repo root.
_REPO_ROOT = Path(__file__).resolve().parents[2]

# The money path the guard protects (CC-47b applies wherever money is divided).
MONEY_PATH_FILES = ("money.py", "split.py")


def _money_path_paths() -> list[Path]:
    return [_REPO_ROOT / "domain" / name for name in MONEY_PATH_FILES]


def _float_violations(source: str) -> list[str]:
    """Return human-readable descriptions of every float usage in ``source``."""
    tree = ast.parse(source)
    violations: list[str] = []

    for node in ast.walk(tree):
        # 1. float() builtin calls, e.g. float(total / n)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id == "float":
                violations.append(f"float() call at line {node.lineno}")

        # 2. float literals, e.g. 0.29 (ast.Constant carrying a Python float)
        if isinstance(node, ast.Constant) and isinstance(node.value, float):
            violations.append(f"float literal {node.value!r} at line {node.lineno}")

        # 3. bare `float` identifiers (annotations / type references), e.g. x: float
        if isinstance(node, ast.Name) and node.id == "float":
            violations.append(f"float identifier at line {node.lineno}")

    return violations


@pytest.mark.parametrize("path", _money_path_paths(), ids=MONEY_PATH_FILES)
def test_money_path_has_no_float(path: Path) -> None:
    """No ``float`` call, literal, or annotation may appear in the money path (CC-47b)."""
    if not path.exists():
        pytest.skip(f"{path.name} does not exist yet (arrives in Waves 1-2); guard inactive")

    violations = _float_violations(path.read_text(encoding="utf-8"))
    assert not violations, (
        f"float banned in money path ({path.name}) — CC-47b: " + "; ".join(violations)
    )


def test_guard_detects_a_float_call() -> None:
    """Sanity: the AST guard actually fires on a float() call (not a no-op)."""
    bad = "def x(total, n):\n    return float(total) / n\n"
    assert _float_violations(bad)


def test_guard_detects_a_float_literal() -> None:
    """Sanity: the AST guard fires on a bare float literal."""
    bad = "RATE = 0.29\n"
    violations = _float_violations(bad)
    assert any("literal" in v for v in violations)


def test_guard_detects_a_float_annotation() -> None:
    """Sanity: the AST guard fires on a `float` annotation/identifier."""
    bad = "def x(total: float) -> float:\n    return total\n"
    assert _float_violations(bad)


def test_guard_passes_on_clean_decimal_source() -> None:
    """Sanity: integer/Decimal money code produces zero violations."""
    clean = (
        "from decimal import Decimal\n"
        "def split(total: int, n: int) -> dict[int, int]:\n"
        "    ideal = Decimal(total) / n\n"
        "    return {0: int(ideal)}\n"
    )
    assert _float_violations(clean) == []
