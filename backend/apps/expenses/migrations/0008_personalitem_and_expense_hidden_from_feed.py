"""Personal line items («Отдельные блюда») + the toast-undo feed flag. Purely ADDITIVE.

Two independent Ф2 changes, deliberately folded into ONE migration because both are additive
and a second migration for a single boolean is pure overhead:

1. ``PersonalItem`` — the 4th child relation on an expense. One participant's own dish on a
   shared bill: part of the ``total``, but charged wholly to its owner instead of being split,
   so «сняли галочку "ел" — человек платит только своё блюдо» finally has a representation.
   ``related_name="personal_items"`` is load-bearing (the service prefetches and iterates it);
   the denormalized ``trip`` FK matches every sibling child so trip-scoping stays uniform; the
   ``amount >= 0`` CHECK mirrors ``ck_expense_total_nonneg`` as the DB-level tamper guard.

2. ``Expense.hidden_from_feed`` — a record undone straight from the write toast is soft-deleted
   with the system reason AND dropped from the history feed, while its audit trace survives
   untouched. Only the ``list`` action excludes it; an ORDINARY soft-delete leaves the flag
   False and keeps appearing struck-through with its restore button (decision D3).

NO ``RunPython`` and none is needed. Existing expenses simply have zero ``PersonalItem`` rows,
which the service maps to an empty tuple — the ``ExpenseInput.personal_items`` DTO default — so
every historical bill re-splits to byte-identical shares. ``hidden_from_feed`` defaults False,
i.e. every existing row keeps its current feed behaviour. Nothing recomputes, nothing moves.
"""

import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    # Renumbered 0007 -> 0008 when Ф2 merged onto Ф6: both branches independently authored an
    # 0007 in this app, under different filenames, so git merged them without a conflict and left
    # TWO migration heads. Chaining this one behind the Ф6 migration is the whole fix — the
    # operations below are untouched and remain purely additive, so the linearisation is a
    # renumbering, not a rewrite.
    dependencies = [
        ('expenses', '0007_payment_paid_on_booking_expensemessage'),
        ('trips', '0004_category_ordering_and_unique_name'),
    ]

    operations = [
        migrations.AddField(
            model_name='expense',
            name='hidden_from_feed',
            field=models.BooleanField(default=False),
        ),
        migrations.CreateModel(
            name='PersonalItem',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('status', models.CharField(choices=[('active', 'Active'), ('disabled', 'Disabled')], db_index=True, default='active', max_length=8)),
                ('title', models.CharField(blank=True, default='', max_length=120)),
                ('amount', models.DecimalField(decimal_places=2, max_digits=12)),
                ('expense', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='personal_items', to='expenses.expense')),
                ('person', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='personal_items', to='trips.person')),
                ('trip', models.ForeignKey(on_delete=django.db.models.deletion.PROTECT, related_name='personal_items', to='trips.trip')),
            ],
            options={
                'indexes': [models.Index(fields=['trip'], name='idx_personalitem_trip')],
                'constraints': [models.CheckConstraint(condition=models.Q(('amount__gte', 0)), name='ck_personalitem_amount_nonneg')],
            },
        ),
    ]
