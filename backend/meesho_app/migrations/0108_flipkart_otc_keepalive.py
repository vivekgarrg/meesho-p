from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("meesho_app", "0107_meesho_leave"),
    ]

    operations = [
        migrations.AddField(model_name="flipkartselleraccount", name="otc", field=models.JSONField(blank=True, default=dict)),
        migrations.AddField(model_name="flipkartselleraccount", name="keepalive_at", field=models.DateTimeField(blank=True, null=True)),
        migrations.AddField(model_name="flipkartselleraccount", name="expired_alert_at", field=models.DateTimeField(blank=True, null=True)),
    ]
