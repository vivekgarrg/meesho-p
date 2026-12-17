"""Stock limits: a parent's pieces counted down by its orders in every business; at 0 its listings are paused on Meesho."""

from datetime import timedelta
from unittest import mock

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, PricingGroup, User

from . import meesho_sync, notify, pricing_sync, stock_limits
from .models import (FinalPrice, FlipkartOrder, MeeshoAccount, MeeshoCatalog, MeeshoListing, MeeshoSyncRun, Order, ParentItemPrice,
                     StockLimit)


class StockLimitTests(TestCase):
    def setUp(self):
        group = PricingGroup.objects.create(name="shared")
        self.cos = Business.objects.create(name="Cosmify", pricing_group=group)
        self.rud = Business.objects.create(name="Rudam", pricing_group=group)
        self.admin = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        self.worker = User.objects.create_user(username="w", password="pw", role=User.ROLE_BUSINESS_USER)
        for u in (self.admin, self.worker):
            Membership.objects.create(user=u, business=self.cos)
        with pricing_sync._SyncGuard():
            for b in (self.cos, self.rud):
                p = ParentItemPrice.objects.create(business=b, item_id="Muffler")
                FinalPrice.objects.create(business=b, sku_id="muffler-red", parent=p)
                FinalPrice.objects.create(business=b, sku_id="muffler-blue", parent=p)
                other = ParentItemPrice.objects.create(business=b, item_id="Cap")
                FinalPrice.objects.create(business=b, sku_id="cap-1", parent=other)
        self.accounts = {}
        self.listings = {}
        for b, n in ((self.cos, 1), (self.rud, 2)):
            a = MeeshoAccount.objects.create(business=b, phone_number=f"900000000{n}", password_enc="v1:x", status="ACTIVE",
                                             supplier_id=str(n), supplier_identifier=f"s{n}")
            cat = MeeshoCatalog.objects.create(account=a, catalog_id=100 + n, seen_at=timezone.now())
            self.accounts[b.pk] = a
            self.listings[b.pk] = [
                MeeshoListing.objects.create(account=a, catalog=cat, product_id=10 * n + i, variation_id=1, sku_id=sku,
                                             variation=var, seen_at=timezone.now())
                for i, (sku, var) in enumerate((("muffler-redFree Size", "Free Size"), ("muffler-blue", ""), ("cap-1", "")))]
        self.queued = []
        p = mock.patch.object(meesho_sync, "enqueue", side_effect=lambda job, args, queue="critical", retry=2:
                              self.queued.append((job, args)) or "jid")
        p.start()
        self.addCleanup(p.stop)
        self.alerts = []
        n = mock.patch.object(notify, "send", side_effect=lambda subject, text, **kw: self.alerts.append(text) or {})
        n.start()
        self.addCleanup(n.stop)
        self.base = f"/api/business/{self.cos.id}/stock-limits/"
        self.sub = 0

    def api(self, user=None):
        c = APIClient()
        c.force_authenticate(user or self.admin)
        return c

    def order(self, biz, sku, qty=1, status="PENDING", sub=None, size=""):
        if sub is None:
            self.sub += 1
            sub = f"o{self.sub}_1"
        Order.objects.create(business=biz, sub_order_no=sub, sku=sku, size=size, quantity=qty, reason_for_credit_entry=status,
                             order_date=timezone.localdate())
        return sub

    def set_limit(self, qty=5, parent="muffler"):
        r = self.api().post(self.base, {"parent": parent, "quantity": qty}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        return StockLimit.objects.get(pk=r.data["id"])

    def test_orders_in_both_businesses_count_down_and_at_zero_every_muffler_listing_is_paused(self):
        self.order(self.cos, "muffler-red", qty=2)                       # before the limit: not counted
        limit = self.set_limit(5)
        self.assertEqual(limit.parent_item_id, "Muffler")
        self.order(self.cos, "muffler-red", size="Free Size")
        self.order(self.rud, "MUFFLER-BLUE", qty=2)
        self.order(self.cos, "cap-1", qty=9)                             # another parent
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual((limit.sold, limit.left, limit.status), (3, 2, StockLimit.ACTIVE))
        self.assertEqual(self.queued, [])

        self.order(self.rud, "muffler-red", qty=2)                       # 5 of 5
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual((limit.sold, limit.status), (5, StockLimit.STOPPING))
        jobs = sorted(self.queued, key=lambda j: j[1][0])
        self.assertEqual([j[0] for j in jobs], ["MeeshoArchiveJob", "MeeshoArchiveJob"])
        for (_job, (acct, _run, groups)), biz in zip(jobs, (self.cos, self.rud)):
            self.assertEqual(acct, self.accounts[biz.pk].pk)
            self.assertEqual(sorted(p["product_id"] for g in groups for p in g["products"]),
                             sorted(l.product_id for l in self.listings[biz.pk][:2]))     # both muffler SKUs, never the cap
        self.assertEqual(len(limit.paused_skus), 4)
        self.assertIn("Muffler: 5 of 5 pieces sold", self.alerts[0])

        # Nothing sent twice while it's pausing.
        stock_limits.check()
        self.assertEqual(len(self.queued), 2)

    def test_a_cancelled_order_gives_its_pieces_back(self):
        limit = self.set_limit(2)
        sub = self.order(self.cos, "muffler-red", qty=2)
        self.order(self.cos, "muffler-red", qty=2, status="CANCELLED", sub=sub)
        Order.objects.filter(sub_order_no=sub, reason_for_credit_entry="CANCELLED").update(created_at=timezone.now() + timedelta(seconds=5))
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual((limit.sold, limit.status), (0, StockLimit.ACTIVE))

    def test_flipkart_orders_count_too(self):
        limit = self.set_limit(1)
        FlipkartOrder.objects.create(business=self.rud, order_item_id="fk1", order_id="OD1", sku="muffler-blue", quantity=1,
                                     order_item_status="APPROVED", order_date=timezone.localdate())
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual(limit.status, StockLimit.STOPPING)
        self.assertIn("Flipkart listings aren't paused", self.alerts[0])

    def _stopped(self):
        limit = self.set_limit(1)
        self.order(self.cos, "muffler-red")
        stock_limits.check()
        MeeshoSyncRun.objects.update(status=MeeshoSyncRun.STATUS_OK, finished_at=timezone.now())
        MeeshoListing.objects.filter(pk__in=StockLimit.objects.get(pk=limit.pk).paused_skus).update(archived=True)
        self.queued.clear()
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual(limit.status, StockLimit.STOPPED)
        return limit

    def test_kept_paused_a_listing_live_again_is_paused_again(self):
        limit = self._stopped()
        self.assertEqual(self.queued, [])
        red = self.listings[self.rud.pk][0]
        MeeshoListing.objects.filter(pk=red.pk).update(archived=False)         # put back by hand
        StockLimit.objects.filter(pk=limit.pk).update(paused_at=timezone.now() - timedelta(hours=1))
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual(limit.status, StockLimit.STOPPING)
        self.assertEqual(self.queued[0][0], "MeeshoArchiveJob")
        self.assertEqual(self.queued[0][1][2][0]["products"], [{"product_id": red.product_id, "variation_id": 1}])
        self.assertIn("live again", limit.message)

    def test_adding_stock_brings_the_listings_back_and_counting_goes_on(self):
        limit = self._stopped()
        r = self.api().patch(f"{self.base}{limit.pk}/", {"quantity": 4}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual((r.data["status"], r.data["left"]), (StockLimit.RESUMING, 3))
        stock = [a for j, a in self.queued if j == "MeeshoStockJob"]
        self.assertEqual(len(stock), 2)
        self.assertTrue(all(i["paused"] and i["inventory"] == 5000 for _a, _r, items in stock for i in items))
        MeeshoSyncRun.objects.update(status=MeeshoSyncRun.STATUS_OK, finished_at=timezone.now())
        stock_limits.check()
        limit.refresh_from_db()
        self.assertEqual(limit.status, StockLimit.ACTIVE)

    def test_ending_stops_counting_and_can_bring_them_back(self):
        limit = self._stopped()
        r = self.api().post(f"{self.base}{limit.pk}/end/", {"resume": True}, format="json")
        self.assertEqual(r.data["status"], StockLimit.ENDED)
        self.assertEqual([j for j, _a in self.queued], ["MeeshoStockJob", "MeeshoStockJob"])
        self.order(self.cos, "muffler-red", qty=5)
        self.queued.clear()
        stock_limits.check()
        self.assertEqual(self.queued, [])

    def test_the_page_lists_limits_and_parents_one_open_limit_a_parent_and_only_admins_change_them(self):
        self.set_limit(5)
        again = self.api().post(self.base, {"parent": "Muffler", "quantity": 3}, format="json")
        self.assertEqual(again.status_code, 409)
        self.assertEqual(self.api().post(self.base, {"parent": "nope", "quantity": 3}, format="json").status_code, 400)
        self.assertEqual(self.api().post(self.base, {"parent": "Cap", "quantity": 0}, format="json").status_code, 400)
        self.assertEqual(self.api(self.worker).post(self.base, {"parent": "Cap", "quantity": 3}, format="json").status_code, 403)
        d = self.api().get(self.base).data
        self.assertEqual([l["parent"] for l in d["limits"]], ["Muffler"])
        self.assertEqual([p["item_id"] for p in d["parents"]], ["Cap", "Muffler"])
        self.assertEqual(d["businesses"], ["Cosmify", "Rudam"])

    def test_the_orders_pull_checks_the_limits(self):
        from django.core.management import call_command
        from io import StringIO
        limit = self.set_limit(1)
        self.order(self.cos, "muffler-red")
        with mock.patch("meesho_app.sync_middleware.orders.settle_account") as settle, \
             mock.patch("meesho_app.meesho_linking.mark_shipped", return_value=0), \
             mock.patch("meesho_app.scan_unshipped.settle", return_value=0):
            settle.return_value.counts = {"still_shipped": 0}
            call_command("meesho_inject", "--account", str(self.accounts[self.cos.pk].pk), "--kind", "orders", stdout=StringIO())
        limit.refresh_from_db()
        self.assertEqual(limit.status, StockLimit.STOPPING)
