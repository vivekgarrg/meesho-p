"""
Write one Meesho account's last-read data (the sync worker's snapshots) into
the app's tables, through that data's middleware (sync_middleware/):

  --kind orders   → Order           (sync_middleware/orders.py)
  --kind returns  → ReturnDelivery  (sync_middleware/returns.py)
  --kind skus     → SKU Pricing: every SKU listed on Meesho gets a row (unpriced, to link to a parent)

Either way, shipped orders the panel no longer lists are then settled from
Meesho's returns and payments (orders.settle). Payments come as files:
import_meesho_payments, which settles too. Prints one line of JSON — what
was written, and any rows refused with why — which the worker keeps on its run.
"""

import json

from django.core.management.base import BaseCommand, CommandError

from meesho_app.models import MeeshoAccount
from meesho_app.sync_middleware import orders, returns


class Command(BaseCommand):
    help = "Write a Meesho account's last-read orders or returns into the app's tables."

    def add_arguments(self, parser):
        parser.add_argument("--account", type=int, required=True)
        parser.add_argument("--kind", choices=["orders", "returns", "skus"], required=True)

    def handle(self, *args, account, kind, **opts):
        a = MeeshoAccount.objects.select_related("business").filter(pk=account).first()
        if not a:
            raise CommandError(f"No Meesho account {account}.")
        if kind == "skus":
            from meesho_app.views import sync_meesho_skus
            self.stdout.write(json.dumps({"added": sync_meesho_skus(a.business)}))
            return
        res = orders.inject(a.business, orders.rows_of(a)) if kind == "orders" else returns.inject(a)
        out = res.as_dict()
        # Then shipped orders the panel no longer lists take their outcome from
        # what Meesho's returns and payments say.
        settled = orders.settle_account(a).counts
        out.update({k: v for k, v in settled.items() if k != "still_shipped"}, still_shipped=settled["still_shipped"])
        if kind == "orders":
            # Linked parcels Meesho has moved on to Shipped: Order Scan shows them shipped.
            from meesho_app.meesho_linking import mark_shipped
            out["marked_shipped"] = mark_shipped([a])
            # And every parcel scanned at the desk (linked or not): shipped / cancelled as Meesho now shows it.
            from meesho_app.scan_unshipped import settle
            out["scans_settled"] = settle([a.business_id], [a])
            # Stock limits: the orders just written count them down; one run out is paused on Meesho now.
            from meesho_app import stock_limits
            out["stock_limits_checked"] = stock_limits.check()
        self.stdout.write(json.dumps(out, default=str))
