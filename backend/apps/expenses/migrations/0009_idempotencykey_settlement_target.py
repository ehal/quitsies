"""Give IdempotencyKey a second target so the money-writing POSTs that had NO dedupe can get it.

ADDITIVE BY CONSTRUCTION (requirement (г) of the review follow-up): every pre-existing row has
``expense`` set and ``settlement`` NULL, which is exactly the left arm of the new CHECK, so the
constraint validates against the existing table without a data migration and without rewriting a
single stored key. Making ``expense`` nullable only WIDENS what the column accepts — no row
becomes invalid, and no in-flight ``Idempotency-Key`` retry changes meaning (the expense payload
hash function is untouched, so a retry mid-migration still replays rather than 409s).
"""


import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('expenses', '0008_personalitem_and_expense_hidden_from_feed'),
        ('trips', '0006_seed_housing_category'),
    ]

    operations = [
        migrations.AddField(
            model_name='idempotencykey',
            name='settlement',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='idempotency_keys', to='expenses.settlement'),
        ),
        migrations.AlterField(
            model_name='idempotencykey',
            name='expense',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.PROTECT, related_name='idempotency_keys', to='expenses.expense'),
        ),
        migrations.AddConstraint(
            model_name='idempotencykey',
            constraint=models.CheckConstraint(condition=models.Q(models.Q(('expense__isnull', False), ('settlement__isnull', True)), models.Q(('expense__isnull', True), ('settlement__isnull', False)), _connector='OR'), name='ck_idempotency_one_target'),
        ),
    ]
