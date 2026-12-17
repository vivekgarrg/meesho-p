"""
Every SKU under a parent in one business put under the parent of the same name
in every other business sharing its pricing (pricing_sync.align_group) — for
every pricing group. The inventory read runs it every half hour, and the daily
housekeeping too; this runs it now. Prints one line of JSON: per group, what
was linked or added, and SKUs left alone because two businesses have them under
different parents (pick one on SKU Pricing).

  manage.py align_parent_skus [--dry-run]
"""

import json

from django.core.management.base import BaseCommand
from django.db import transaction

from accounts.models import Business
from meesho_app import pricing_sync


class _DryRun(Exception):
    pass


class Command(BaseCommand):
    help = "Put the same SKUs under the parent of the same name in every business sharing pricing."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="Say what would change, change nothing.")

    def handle(self, *args, dry_run=False, **opts):
        self.stdout.write(json.dumps(align_all(dry_run=dry_run), default=str))


def align_all(dry_run=False):
    out = {}
    seen = set()
    for b in Business.objects.filter(is_active=True, pricing_group__isnull=False).order_by("pk"):
        if b.pricing_group_id in seen:
            continue
        seen.add(b.pricing_group_id)
        try:
            with transaction.atomic():
                res = pricing_sync.align_group(b)
                if dry_run:
                    out[str(b.pricing_group_id)] = res
                    raise _DryRun
        except _DryRun:
            continue
        out[str(b.pricing_group_id)] = res
    return out
