"""Sale-loss guard: a SKU labelled while its Meesho price pays less than it costs is alerted, and can be paused on Meesho."""

from datetime import timedelta
from decimal import Decimal
from unittest import mock

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from . import meesho_sync, sale_loss
from .models import (
    FinalPrice, MeeshoAccount, MeeshoAutoSetting, MeeshoCatalog, MeeshoListing, MeeshoSyncRun, OrderPayment, ParentItemPrice,
    SaleLossAlert,
)

TODAY = timezone.localdate()


@mock.patch.object(meesho_sync, "_worker_alive", lambda: True)
class Base(TestCase):
    def setUp(self):
        self.biz = Business.objects.create(name="Rudam")
        self.admin = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        self.worker = User.objects.create_user(username="w", password="pw", role=User.ROLE_BUSINESS_USER)
        for u in (self.admin, self.worker):
            Membership.objects.create(user=u, business=self.biz)
        self.acct = MeeshoAccount.objects.create(business=self.biz, phone_number="9000000001", password_enc="v1:x", status="ACTIVE",
                                                 supplier_id="4313711", supplier_identifier="xzvey", supplier_name="Rudam")
        now = timezone.now()
        self.c1 = MeeshoCatalog.objects.create(account=self.acct, catalog_id=101, name="Thali", in_active=True, seen_at=now)
        self.c2 = MeeshoCatalog.objects.create(account=self.acct, catalog_id=202, name="Thali again", in_active=True, seen_at=now)
        self.parent = ParentItemPrice.objects.create(business=self.biz, item_id="THALI", image_url="https://img/t.jpg")
        self.cost("thali-a", "211.60", parent=self.parent)
        self.cost("lota", "100.00")
        self.cost("diya", "150.00")
        row = lambda c, pid, sku, price, variation="", archived=False: MeeshoListing.objects.create(
            account=self.acct, catalog=c, product_id=pid, variation_id=167, sku_id=sku, variation=variation, inventory=50,
            selling_price=Decimal(price), archived=archived, seen_at=now)
        self.cheap = row(self.c1, 1, "thali-a", "200")                     # 200 × 0.97 = 194 < 211.60: a loss
        self.fine = row(self.c2, 2, "thali-a", "310")                      # same SKU, another catalog — pays 300.70
        self.lota = row(self.c1, 3, "lotaFree Size", "300", variation="Free Size")   # Meesho glued the variation on — fine
        self.diya = row(self.c1, 4, "diya", "120")                         # 116.40 < 150
        self.queued = []
        p = mock.patch.object(meesho_sync, "enqueue", side_effect=lambda job, args, queue="critical", retry=2:
                              self.queued.append((job, args)) or "jid")
        p.start()
        self.addCleanup(p.stop)
        self.sent = []
        n1 = mock.patch("meesho_app.notify.channels", return_value=["telegram"])
        n2 = mock.patch("meesho_app.notify.send", side_effect=lambda subject, text, **k: self.sent.append(text) or {})
        n1.start(); n2.start()
        self.addCleanup(n1.stop); self.addCleanup(n2.stop)
        self.base = f"/api/business/{self.biz.id}/meesho-orders/loss-alerts/"

    def cost(self, sku, final, parent=None):
        return FinalPrice.objects.create(business=self.biz, sku_id=sku, final_price=Decimal(final), parent=parent)

    def labels(self, *rows):
        return sale_loss.check(self.biz, [{"order_id": o, "sku": s, "size": z, "qty": q} for o, s, z, q in rows])

    def api(self, user=None):
        c = APIClient()
        c.force_authenticate(user or self.admin)
        return c


class PayoutShareTests(Base):
    def test_default_with_few_delivered_orders(self):
        self.assertEqual(sale_loss.payout_share(self.biz.pk), (sale_loss.DEFAULT_SHARE, 0))

    def test_median_of_settlement_over_price(self):
        for i in range(25):
            OrderPayment.objects.create(business=self.biz, sub_order_no=f"s{i}", live_order_status="Delivered", quantity=1,
                                        listing_price_incl_taxes=Decimal("100"), final_settlement_amount=Decimal("90") + i % 3,
                                        payment_date=TODAY - timedelta(days=3))
        share, n = sale_loss.payout_share(self.biz.pk)
        self.assertEqual((share, n), (0.91, 25))


class CheckTests(Base):
    def test_a_sku_below_cost_is_alerted_and_sent(self):
        touched = self.labels(("111_1", "thali-a", "Free Size", 1), ("222_1", "lota", "Free Size", 2))
        self.assertEqual(len(touched), 1)
        a = SaleLossAlert.objects.get()
        self.assertEqual((a.sku, a.state, a.orders, a.units), ("thali-a", "OPEN", 1, 1))
        self.assertEqual((a.price, a.payout, a.cost, a.loss_per_unit, a.loss),
                         (Decimal("200.00"), Decimal("194.00"), Decimal("211.60"), Decimal("17.60"), Decimal("17.60")))
        self.assertEqual(a.parent_item_id, "THALI")
        self.assertEqual([x["id"] for x in a.listings], [self.cheap.pk])     # only the losing listing, not the ₹310 one
        self.assertEqual(len(self.sent), 1)
        self.assertIn("thali-a", self.sent[0])
        self.assertIn("loses ₹18 a unit", self.sent[0])
        self.assertEqual(self.queued, [])                                     # auto-pause is off

    def test_more_labels_add_to_the_open_alert_once_each(self):
        self.labels(("111_1", "thali-a", "", 1))
        self.labels(("111_1", "thali-a", "", 1), ("333_1", "thali-a", "", 3))     # 111_1 again: a carried label
        a = SaleLossAlert.objects.get()
        self.assertEqual((a.orders, a.units, a.loss), (2, 4, Decimal("70.40")))
        self.assertEqual(a.order_ids, ["333_1", "111_1"])
        self.assertEqual(len(self.sent), 1)                                   # sent when new only

    def test_label_sku_with_variation_glued_on_is_found(self):
        self.labels(("1_1", "diyaFree Size", "Free Size", 1))
        self.assertEqual(SaleLossAlert.objects.get().sku, "diya")

    def test_no_cost_or_no_listing_is_left_alone(self):
        FinalPrice.objects.create(business=self.biz, sku_id="nocost")
        MeeshoListing.objects.create(account=self.acct, catalog=self.c1, product_id=9, variation_id=1, sku_id="nocost",
                                     selling_price=Decimal("1"), seen_at=timezone.now())
        self.labels(("1_1", "nocost", "", 1), ("2_1", "unknown", "", 1))
        self.assertFalse(SaleLossAlert.objects.exists())

    def test_a_failure_never_reaches_the_labels(self):
        with mock.patch.object(sale_loss, "_Book", side_effect=RuntimeError("boom")):
            self.assertEqual(self.labels(("1_1", "diya", "", 1)), [])

    def test_auto_pause_pauses_the_losing_listings_on_meesho(self):
        s = MeeshoAutoSetting.get(); s.loss_auto_pause = True; s.save()
        self.labels(("111_1", "thali-a", "", 1))
        a = SaleLossAlert.objects.get()
        self.assertEqual((a.state, a.auto), ("PAUSING", True))
        self.assertEqual(len(self.queued), 1)
        job, args = self.queued[0]
        self.assertEqual(job, "MeeshoArchiveJob")
        self.assertEqual(args[2], [{"catalog_id": 101, "products": [{"product_id": 1, "variation_id": 167}]}])
        run = MeeshoSyncRun.objects.get(pk=args[1])
        self.assertEqual((run.kind, run.result), ("ARCHIVE", {"loss_alert": a.pk}))
        self.assertIn("Paused on Meesho", self.sent[0])

    def test_dismissed_isnt_alerted_again_unless_it_loses_more(self):
        self.labels(("1_1", "diya", "", 1))
        a = SaleLossAlert.objects.get()
        self.api().post(f"{self.base}{a.pk}/dismiss/", {"note": "clearance"}, format="json")
        self.labels(("2_1", "diya", "", 1))
        self.assertEqual(SaleLossAlert.objects.count(), 1)
        a.refresh_from_db()
        self.assertEqual((a.state, a.orders), ("DISMISSED", 2))
        MeeshoListing.objects.filter(pk=self.diya.pk).update(selling_price=Decimal("100"))   # now 97 vs 150
        self.labels(("3_1", "diya", "", 1))
        self.assertEqual(SaleLossAlert.objects.filter(state="OPEN").count(), 1)
        self.assertEqual(len(self.sent), 2)


class RefreshTests(Base):
    def setUp(self):
        super().setUp()
        self.labels(("111_1", "thali-a", "", 1))
        self.alert = SaleLossAlert.objects.get()

    def states(self):
        r = self.api().get(self.base)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_price_raised_is_fixed(self):
        MeeshoListing.objects.filter(pk=self.cheap.pk).update(selling_price=Decimal("260"))
        d = self.states()
        self.assertEqual(d["alerts"][0]["state"], "FIXED")
        self.assertIn("₹260", d["alerts"][0]["note"])
        self.assertEqual(d["open"], 0)

    def test_cost_lowered_is_fixed(self):
        FinalPrice.objects.filter(sku_id="thali-a").update(final_price=Decimal("150"))
        self.assertEqual(self.states()["alerts"][0]["state"], "FIXED")

    def test_paused_on_meesho_then_live_again(self):
        MeeshoListing.objects.filter(pk=self.cheap.pk).update(archived=True)
        self.assertEqual(self.states()["alerts"][0]["state"], "PAUSED")
        MeeshoListing.objects.filter(pk=self.cheap.pk).update(archived=False)
        d = self.states()
        self.assertEqual(d["alerts"][0]["state"], "OPEN")
        self.assertIn("Live again", d["alerts"][0]["note"])

    def test_a_failed_pause_opens_it_again(self):
        sale_loss.pause(self.alert, user=self.admin)
        MeeshoSyncRun.objects.filter(kind="ARCHIVE").update(status="FAILED", message="Meesho said no")
        d = self.states()
        self.assertEqual(d["alerts"][0]["state"], "OPEN")
        self.assertIn("Meesho said no", d["alerts"][0]["note"])

    def test_a_view_leaves_an_unchanged_alert_untouched(self):
        before = SaleLossAlert.objects.get().updated_at
        self.states()
        self.assertEqual(SaleLossAlert.objects.get().updated_at, before)


class EndpointTests(Base):
    def setUp(self):
        super().setUp()
        self.labels(("111_1", "thali-a", "", 1), ("222_1", "diya", "", 2))

    def test_list_open_first_with_totals(self):
        d = self.api(self.worker).get(self.base).json()
        self.assertEqual([a["sku"] for a in d["alerts"]], ["diya", "thali-a"])     # the bigger loss first
        self.assertEqual(d["open"], 2)
        self.assertAlmostEqual(d["open_loss"], 2 * 33.6 + 17.6, places=2)
        self.assertFalse(d["can_act"])
        self.assertFalse(d["auto_pause"])

    def test_pause_queues_meesho_and_only_admins_may(self):
        a = SaleLossAlert.objects.get(sku="thali-a")
        self.assertEqual(self.api(self.worker).post(f"{self.base}{a.pk}/pause/").status_code, 403)
        r = self.api().post(f"{self.base}{a.pk}/pause/")
        self.assertEqual(r.status_code, 202, r.content)
        a.refresh_from_db()
        self.assertEqual((a.state, a.auto, a.acted_by), ("PAUSING", False, self.admin))
        self.assertEqual(self.queued[0][0], "MeeshoArchiveJob")
        self.assertEqual(self.api().post(f"{self.base}{a.pk}/pause/").status_code, 409)

    def test_pause_refused_when_meesho_isnt_connected(self):
        MeeshoAccount.objects.filter(pk=self.acct.pk).update(status="FAILED")
        a = SaleLossAlert.objects.get(sku="diya")
        r = self.api().post(f"{self.base}{a.pk}/pause/")
        self.assertEqual(r.status_code, 400)
        self.assertIn("isn't connected", r.json()["error"])
        self.assertEqual(self.queued, [])

    def test_auto_switch(self):
        self.assertEqual(self.api(self.worker).post(f"{self.base}auto/", {"on": True}, format="json").status_code, 403)
        self.assertTrue(self.api().post(f"{self.base}auto/", {"on": True}, format="json").json()["auto_pause"])
        self.assertTrue(MeeshoAutoSetting.get().loss_auto_pause)

    def test_check_again_reads_recent_labels(self):
        from .models import LabelOrder
        LabelOrder.objects.create(order_id="999_1", business=self.biz, sku="thali-a", qty=1, uploaded_date=TODAY)
        r = self.api().post(f"{self.base}check/", {}, format="json")
        self.assertEqual(r.json()["alerts"], 1)
        self.assertEqual(SaleLossAlert.objects.get(sku="thali-a").orders, 2)

    def test_another_desk_cant_see_or_pause(self):
        other = Business.objects.create(name="Other")
        u = User.objects.create_user(username="o", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=u, business=other)
        r = self.api(u).get(f"/api/business/{other.id}/meesho-orders/loss-alerts/")
        self.assertEqual(r.json()["alerts"], [])
