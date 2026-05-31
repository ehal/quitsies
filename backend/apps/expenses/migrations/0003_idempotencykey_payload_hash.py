# Generated for Phase-3 idempotency completion (G1): add IdempotencyKey.payload_hash.
#
# A one-off default of "" is supplied for any pre-existing rows (preserve_default=False), so the
# column is NOT NULL going forward but the model field carries NO permanent default — every NEW
# row must store a real sha256-hex hash via _idempotency_reserve. In practice there are no
# pre-existing IdempotencyKey rows (this is fresh Phase-3 work), so the one-off default is inert.

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('expenses', '0002_idempotencykey'),
    ]

    operations = [
        migrations.AddField(
            model_name='idempotencykey',
            name='payload_hash',
            field=models.CharField(default='', max_length=64),
            preserve_default=False,
        ),
    ]
