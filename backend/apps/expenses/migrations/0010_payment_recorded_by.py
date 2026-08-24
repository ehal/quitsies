"""Review-3 finding 8 — a Payment now names the ACCOUNT that filed it, not only the wallet.

PURELY ADDITIVE and REVERSIBLE: one nullable FK, no default to back-fill, no data step. Every
payment recorded before this migration keeps ``recorded_by = NULL``, which the read path renders as
"author not recorded" rather than guessing one — inventing an author for a historical money row
would be exactly the kind of fiction the ledger exists to prevent.

Nullable is not a weakening of the accountability principle: the append-only ``AuditLogEntry`` has
always carried the actor for every payment write, and still does. This column exists because the
audit log has no read endpoint, so the fact never reached a human.
"""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('expenses', '0009_idempotencykey_settlement_target'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='payment',
            name='recorded_by',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='payments_recorded', to=settings.AUTH_USER_MODEL),
        ),
    ]
