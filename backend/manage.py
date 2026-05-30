#!/usr/bin/env python
"""Django's command-line utility for administrative tasks."""
import os
import sys
from pathlib import Path

# The Django backend imports the pure ``domain/`` engine, which lives at the repo root
# (one level above backend/). Put the repo root on sys.path so ``import domain`` resolves
# when manage.py is run from inside backend/ (matching the container's PYTHONPATH=/app,
# where domain/ sits beside backend/). Without this, `cd backend && python manage.py ...`
# raises ModuleNotFoundError: No module named 'domain'.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))


def main():
    """Run administrative tasks."""
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings.dev")
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:  # pragma: no cover - import guard
        raise ImportError(
            "Couldn't import Django. Are you sure it's installed and "
            "available on your PYTHONPATH environment variable? Did you "
            "forget to activate a virtual environment?"
        ) from exc
    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()
