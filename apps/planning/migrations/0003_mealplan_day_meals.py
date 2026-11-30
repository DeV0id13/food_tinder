from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("planning", "0002_mealplan_creation_digest_mealplan_creation_key_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="mealplan",
            name="day_meals",
            field=models.JSONField(blank=True, default=None, null=True),
        ),
    ]
