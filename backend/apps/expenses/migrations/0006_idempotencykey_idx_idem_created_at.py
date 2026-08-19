"""Index IdempotencyKey.created_at — the TTL garbage collector's only predicate.

``cleanup_idempotency_keys`` filters exclusively on ``created_at__lt``. Without this index that is
a sequential scan of a table whose whole design is to accumulate one row per composite expense POST
forever until something prunes it — i.e. the one query that runs unattended, on a schedule, with
nobody watching it get slower. Additive and non-blocking to write; no data change.
"""


from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('expenses', '0005_expense_title'),
        ('trips', '0004_category_ordering_and_unique_name'),
    ]

    operations = [
        migrations.AddIndex(
            model_name='idempotencykey',
            index=models.Index(fields=['created_at'], name='idx_idem_created_at'),
        ),
    ]
