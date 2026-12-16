"""
Read Flipkart's returns (Seller Hub → Returns) into FlipkartReturn now — every connected account, or one business.
The 10-minute refresh does this every half hour by itself; this is for a first, longer look back (--days).

Prints one line of JSON per business: what was read.
"""

import json

from django.core.management.base import BaseCommand

from meesho_app import flipkart_returns
from meesho_app import flipkart_seller as fs


class Command(BaseCommand):
    help = "Sync Flipkart returns (Seller Hub → Returns) into flipkart_returns."

    def add_arguments(self, parser):
        parser.add_argument("--business", type=int)
        parser.add_argument("--days", type=int, default=flipkart_returns.DAYS)

    def handle(self, *args, business, days, **opts):
        qs = fs.A.objects.filter(status=fs.A.STATUS_ACTIVE).select_related("business")
        if business:
            qs = qs.filter(business_id=business)
        for a in qs:
            self.stdout.write(json.dumps({"business": a.business.name, **flipkart_returns.sync_account(a, days=days)}))
