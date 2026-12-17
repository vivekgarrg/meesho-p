"""SKUs under a parent in one business go under the parent of the same name in every business sharing pricing."""

import json
from decimal import Decimal as D
from io import StringIO

from django.core.management import call_command
from django.test import TestCase

from accounts.models import Business, PricingGroup

from . import pricing_sync
from .models import FinalPrice, MeeshoAccount, MeeshoCatalog, MeeshoListing, ParentItemPrice
from .views import _bulk_link_skus_to_parent, sync_meesho_skus


class AlignParentSkusTests(TestCase):
    def setUp(self):
        group = PricingGroup.objects.create(name="shared")
        self.cos = Business.objects.create(name="Cosmify", pricing_group=group)
        self.rud = Business.objects.create(name="Rudam", pricing_group=group)
        self.alone = Business.objects.create(name="Alone")

    def raw_parent(self, biz, item_id, price="100"):
        # .update() / bulk paths skip the mirror: how the gaps this fixes came about.
        with pricing_sync._SyncGuard():
            return ParentItemPrice.objects.create(business=biz, item_id=item_id, item_price=D(price), final_price=D(price) + 20,
                                                  tax_percent=5, packaging_cost=D("2"))

    def raw_sku(self, biz, sku, parent=None, **kw):
        with pricing_sync._SyncGuard():
            return FinalPrice.objects.create(business=biz, sku_id=sku, parent=parent, **kw)

    def sku(self, biz, sku):
        return FinalPrice.objects.filter(business=biz, sku_id__iexact=sku).select_related("parent").first()

    def test_a_sku_missing_or_unlinked_in_the_other_business_goes_under_the_same_named_parent(self):
        muffler_c = self.raw_parent(self.cos, "Muffler", "150")
        muffler_r = self.raw_parent(self.rud, "muffler", "150")
        self.raw_sku(self.cos, "muffler-red", muffler_c)
        self.raw_sku(self.cos, "muffler-blue", muffler_c)
        self.raw_sku(self.rud, "MUFFLER-BLUE")                        # there, unlinked (another spelling)

        out = pricing_sync.align_group(self.cos)

        self.assertEqual((out["created"], out["linked"], out["parents_created"]), (1, 1, 0))
        red, blue = self.sku(self.rud, "muffler-red"), self.sku(self.rud, "muffler-blue")
        self.assertEqual((red.parent_id, blue.parent_id), (muffler_r.pk, muffler_r.pk))
        self.assertEqual(red.final_price, muffler_r.final_price)        # priced as the parent, as linking does
        self.assertEqual(blue.sku_id, "MUFFLER-BLUE")                   # the row there is kept, not duplicated
        self.assertEqual(FinalPrice.objects.filter(business=self.rud).count(), 2)

    def test_the_parent_is_added_where_a_business_doesnt_have_it(self):
        lota = self.raw_parent(self.rud, "Brass Lota", "80")
        self.raw_sku(self.rud, "lota-1", lota)

        out = pricing_sync.align_group(self.rud)

        self.assertEqual(out["parents_created"], 1)
        p = ParentItemPrice.objects.get(business=self.cos, item_id="Brass Lota")
        self.assertEqual(p.item_price, D("80"))
        self.assertEqual(self.sku(self.cos, "lota-1").parent_id, p.pk)

    def test_a_link_already_there_is_never_changed_a_conflict_is_reported_and_opt_outs_left_alone(self):
        a = self.raw_parent(self.cos, "Kadai")
        b = self.raw_parent(self.rud, "Tawa")
        self.raw_parent(self.rud, "Kadai")
        self.raw_sku(self.cos, "pan-1", a)
        self.raw_sku(self.rud, "pan-1", b)
        self.raw_sku(self.cos, "one-off", a)
        self.raw_sku(self.rud, "one-off", parent_opt_out=True)

        out = pricing_sync.align_group(self.cos)

        self.assertEqual(out["conflicts"], [{"sku": "pan-1", "parents": {"Cosmify": "Kadai", "Rudam": "Tawa"}}])
        self.assertEqual(self.sku(self.rud, "pan-1").parent_id, b.pk)
        self.assertIsNone(self.sku(self.rud, "one-off").parent_id)
        self.assertEqual((out["linked"], out["created"]), (0, 0))

    def test_a_business_not_sharing_pricing_is_left_out(self):
        p = self.raw_parent(self.alone, "Diya")
        self.raw_sku(self.alone, "diya-1", p)
        self.assertEqual(pricing_sync.align_group(self.alone)["created"], 0)
        self.assertFalse(FinalPrice.objects.filter(sku_id="diya-1").exclude(business=self.alone).exists())

    def test_linking_skus_in_bulk_puts_them_under_the_parent_in_the_other_business_too(self):
        p = self.raw_parent(self.cos, "Thaali")
        self.raw_parent(self.rud, "Thaali")
        with self.captureOnCommitCallbacks(execute=True):
            _bulk_link_skus_to_parent(business=self.cos, parent=p, sku_ids=["thaali-1", "thaali-2"])
        self.assertEqual(sorted(FinalPrice.objects.filter(business=self.rud, parent__item_id="Thaali")
                                .values_list("sku_id", flat=True)), ["thaali-1", "thaali-2"])

    def test_skus_added_from_meesho_are_linked_where_the_other_business_has_them_under_a_parent(self):
        p = self.raw_parent(self.cos, "Katori")
        self.raw_parent(self.rud, "Katori")
        self.raw_sku(self.cos, "katori-6", p)
        acc = MeeshoAccount.objects.create(business=self.rud, phone_number="9000000001")
        cat = MeeshoCatalog.objects.create(account=acc, catalog_id=1, name="c", seen_at="2026-12-01T00:00:00Z")
        MeeshoListing.objects.create(account=acc, catalog=cat, product_id=1, variation_id=1, sku_id="katori-6Free Size",
                                     variation="Free Size", seen_at="2026-12-01T00:00:00Z")
        self.assertEqual(sync_meesho_skus(self.rud), 1)
        self.assertEqual(self.sku(self.rud, "katori-6").parent.item_id, "Katori")

    def test_the_command_aligns_every_group_and_a_dry_run_changes_nothing(self):
        p = self.raw_parent(self.cos, "Glass")
        self.raw_sku(self.cos, "glass-1", p)
        buf = StringIO()
        call_command("align_parent_skus", "--dry-run", stdout=buf)
        self.assertEqual(json.loads(buf.getvalue())[str(self.cos.pricing_group_id)]["created"], 1)
        self.assertFalse(FinalPrice.objects.filter(business=self.rud).exists())
        call_command("align_parent_skus", stdout=StringIO())
        self.assertEqual(self.sku(self.rud, "glass-1").parent.item_id, "Glass")
