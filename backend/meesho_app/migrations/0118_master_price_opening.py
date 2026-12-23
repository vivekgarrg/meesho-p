from django.db import migrations, models


def share_trails(apps, schema_editor):
    """Linked businesses share one master price list, but until now only the
    price was mirrored, not the date it changed — so the linked business
    costed orders by the day the change was typed in. Copy each item's dated
    prices to its namesake in the group, where that has none and is at the
    same price."""
    MasterItem = apps.get_model("meesho_app", "MasterItem")
    History = apps.get_model("meesho_app", "MasterItemPriceHistory")

    trails = {}                                  # (group, name) -> the longest trail
    without = []
    for item in MasterItem.objects.filter(business__pricing_group__isnull=False).select_related("business"):
        key = (item.business.pricing_group_id, item.name.casefold())
        trail = list(History.objects.filter(master_item=item).order_by("effective_from"))
        if not trail:
            without.append((key, item))
        elif len(trail) > len(trails.get(key, ())):
            trails[key] = trail
    for key, item in without:
        trail = trails.get(key)
        if trail and trail[-1].unit_price == item.unit_price:
            History.objects.bulk_create([
                History(master_item=item, effective_from=h.effective_from, unit_price=h.unit_price, notes=h.notes)
                for h in trail
            ])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0017_grant_scan_lookup_nav_path"),
        ("meesho_app", "0117_stock_limits"),
    ]

    operations = [
        migrations.AddField(
            model_name="masteritempricehistory",
            name="opening",
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(share_trails, migrations.RunPython.noop),
    ]
