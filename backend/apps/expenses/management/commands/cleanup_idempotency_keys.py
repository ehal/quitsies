"""TTL garbage-collection for IdempotencyKey rows (SCALE-IDEMPOTENCY-GC).

The composite expense-entry POST writes one ``IdempotencyKey`` per (trip, key) to dedupe
double-submits (A4 / Pitfall 7). Those rows accumulate forever otherwise — pure dedupe
bookkeeping with no user-facing value after the dedupe window has long passed. This command
deletes keys older than ``--days`` (default 30) so the table does not grow unbounded under
public load.

Run from cron / CI:
    python manage.py cleanup_idempotency_keys              # delete keys older than 30 days
    python manage.py cleanup_idempotency_keys --days 7     # tighter TTL
    python manage.py cleanup_idempotency_keys --dry-run    # report the count, delete nothing

NO engine import here (the single-engine-importer import-linter contract forbids the 5 engine
modules from being imported under apps.expenses.* outside services.py).
"""

from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.expenses.models import IdempotencyKey


class Command(BaseCommand):
    help = "Delete IdempotencyKey rows older than --days (default 30). Use --dry-run to preview."

    def add_arguments(self, parser):
        parser.add_argument(
            "--days",
            type=int,
            default=30,
            help="Delete keys whose created_at is older than this many days (default 30).",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Report how many rows WOULD be deleted without deleting anything.",
        )

    def handle(self, *args, **options):
        cutoff = timezone.now() - timedelta(days=options["days"])
        # SAFETY: the FK direction is IdempotencyKey.expense -> Expense (on_delete=PROTECT). PROTECT
        # blocks deleting the *expense* while a key references it; deleting the *key* never cascades
        # to (or otherwise touches) the expense — the ledger is always left intact.
        stale = IdempotencyKey.objects.filter(created_at__lt=cutoff)

        if options["dry_run"]:
            count = stale.count()
            self.stdout.write(
                f"[dry-run] {count} idempotency key(s) older than {options['days']} day(s) "
                f"would be deleted (cutoff {cutoff.isoformat()})."
            )
            return

        deleted, _ = stale.delete()
        self.stdout.write(
            f"Deleted {deleted} idempotency key(s) older than {options['days']} day(s) "
            f"(cutoff {cutoff.isoformat()})."
        )
