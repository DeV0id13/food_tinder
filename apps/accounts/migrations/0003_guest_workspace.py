from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("accounts", "0002_authratebucket")]

    operations = [
        migrations.AddField(
            model_name="user",
            name="guest_expires_at",
            field=models.DateTimeField(blank=True, db_index=True, editable=False, null=True),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.CheckConstraint(
                condition=models.Q(guest_expires_at__isnull=True)
                | models.Q(is_staff=False, is_superuser=False),
                name="accounts_guest_not_staff",
            ),
        ),
    ]
