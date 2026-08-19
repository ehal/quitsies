"""Categories become a user-managed list (UX-10): stable order + one name per trip.

``ordering = ["id"]`` — the picker's tiles must not reshuffle between requests once the list is
longer than the three insertion-ordered seeds.

``uq_category_trip_name_active`` — PARTIAL unique (active rows only), the pattern CLAUDE.md
prescribes for soft-deleted models: two live «Такси» in one trip make a history row's category
unreadable and split the reports into two bars meaning the same thing, while a REMOVED category
must leave its name free to reuse and keep naming the expenses that still point at it.

Data-safe: no existing trip can violate the constraint — v1 seeded exactly three distinct names
per trip and offered no way to add a fourth.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('trips', '0003_invitation'),
    ]

    operations = [
        migrations.AlterModelOptions(
            name='category',
            options={'ordering': ['id']},
        ),
        migrations.AddConstraint(
            model_name='category',
            constraint=models.UniqueConstraint(condition=models.Q(('status', 'active')), fields=('trip', 'name'), name='uq_category_trip_name_active'),
        ),
    ]
