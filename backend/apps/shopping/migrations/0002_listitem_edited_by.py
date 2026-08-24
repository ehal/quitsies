"""A list row now names WHO REWROTE IT, next to — never instead of — who first added it.

The product-wide rule, already carried by ``Payment.payer`` + ``Payment.recorded_by``
(``expenses/0010_payment_recorded_by``): the first author of a record stays visible forever, and
the person who edited it is a separate fact. Shopping was the one surface that broke it — a PATCH
moved ``added_by``/``added_by_person`` onto the editor, so «Вино · 3 бут» -> «Вода · 1 бут» left
the row signed by the editor and erased its author from every screen.

PURELY ADDITIVE and REVERSIBLE: two nullable FKs, no default, no data step. Every row written
before this keeps ``edited_by = NULL``, which reads as "never rewritten, or not recorded then" —
never as a guessed editor. Nothing here weakens accountability: the append-only ``AuditLogEntry``
has carried the actor of every row edit since that edit became audited, and still does. These
columns exist because the audit log has no read endpoint, so the fact never reached a human.
"""

import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('shopping', '0001_initial'),
        ('trips', '0006_seed_housing_category'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='listitem',
            name='edited_by',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='edited_list_items', to=settings.AUTH_USER_MODEL),
        ),
        migrations.AddField(
            model_name='listitem',
            name='edited_by_person',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='edited_list_items', to='trips.person'),
        ),
    ]
