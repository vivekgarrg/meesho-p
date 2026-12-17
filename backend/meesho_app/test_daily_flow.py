"""Day by day: orders in (with what they should make) and returns back (with what they cost)."""

from datetime import timedelta
from decimal import Decimal as D

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from . import daily_flow
from .models import (FinalPrice, FlipkartOrder, FlipkartOrderPayment, FlipkartReturn, MeeshoAccount, MeeshoCatalog, MeeshoListing,
                     Order, OrderPayment, ParentItemPrice, ReturnDelivery)


class DailyFlowTests(TestCase):
    def setUp(self):
        self.biz = Business.objects.create(name="Cosmify")
        self.user = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        Membership.objects.create(user=self.user, business=self.biz)
        self.today = timezone.localdate()
        self.yday = self.today - timedelta(days=1)
        p = ParentItemPrice.objects.create(business=self.biz, item_id="Kadai", final_price=D("100"))
        FinalPrice.objects.create(business=self.biz, sku_id="kadai-1", parent=p, final_price=D("100"))
        FinalPrice.objects.create(business=self.biz, sku_id="nocost-1")
        acc = MeeshoAccount.objects.create(business=self.biz, phone_number="9000000001")
        cat = MeeshoCatalog.objects.create(account=acc, catalog_id=1, seen_at=timezone.now())
        MeeshoListing.objects.create(account=acc, catalog=cat, product_id=1, variation_id=1, sku_id="kadai-1Free Size",
                                     variation="Free Size", selling_price=D("200"), seen_at=timezone.now())
        self.n = 0

    def order(self, sku="kadai-1", day=None, status="PENDING", qty=1, sub=None):
        if sub is None:
            self.n += 1
            sub = f"s{self.n}_1"
        Order.objects.create(business=self.biz, sub_order_no=sub, sku=sku, size="Free Size", quantity=qty,
                             reason_for_credit_entry=status, order_date=day or self.today)
        return sub

    def flow(self, **kw):
        return daily_flow.flow(self.biz, kw.get("d_from", self.yday), kw.get("d_to", self.today), self.today)

    def day(self, f, d):
        return next(x for x in f["days"] if x["day"] == d.isoformat())

    def test_orders_of_a_day_with_their_expected_profit_estimated_until_paid(self):
        self.order(qty=2)                                              # 200 × 0.9 × 2 = 360 − 200 = 160 (estimated)
        paid = self.order()
        OrderPayment.objects.create(business=self.biz, sub_order_no=paid, final_settlement_amount=D("170"))   # 170 − 100 = 70
        self.order(sku="nocost-1")                                     # counted, not priced
        self.order(status="CANCELLED")
        sub = self.order(day=self.yday)                                # ordered yesterday, moved on today: still yesterday's
        self.order(sub=sub, status="READY_TO_SHIP")
        f = self.flow()
        t = self.day(f, self.today)
        self.assertEqual((t["orders"], t["units"], t["cancelled"], t["priced"], t["unpriced"], t["estimated"]), (3, 4, 1, 2, 1, 1))
        share = f["payout_share"]
        self.assertAlmostEqual(t["profit"], round(200 * share * 2 - 200 + 70, 2), places=2)
        self.assertEqual(self.day(f, self.yday)["orders"], 1)
        self.assertEqual(f["totals"]["orders"], 4)

    def test_returns_back_that_day_with_what_they_cost_and_the_net(self):
        old = self.today - timedelta(days=30)
        for i, loss in enumerate((D("-80"), D("-120"))):            # history: customer returns cost 100 on average
            ReturnDelivery.objects.create(business=self.biz, suborder_no=f"h{i}", awb_number=f"H{i}", delivered_date=old,
                                          type_of_return="Customer Return")
            OrderPayment.objects.create(business=self.biz, sub_order_no=f"h{i}", final_settlement_amount=loss)
        ReturnDelivery.objects.create(business=self.biz, suborder_no="r1", awb_number="A1", delivered_date=self.today,
                                      type_of_return="Customer Return")                   # not paid yet: 100, estimated
        ReturnDelivery.objects.create(business=self.biz, suborder_no="r2", awb_number="A2", delivered_date=self.today,
                                      type_of_return="Courier Return (RTO)")             # no RTO history: unknown
        ReturnDelivery.objects.create(business=self.biz, suborder_no="r3", awb_number="A3", delivered_date=self.today,
                                      type_of_return="Customer Return")
        OrderPayment.objects.create(business=self.biz, sub_order_no="r3", final_settlement_amount=D("-60"))
        ReturnDelivery.objects.create(business=self.biz, suborder_no="t1", awb_number="T1", stage=ReturnDelivery.STAGE_IN_TRANSIT,
                                      expected_delivery_date=self.today + timedelta(days=1))
        sub = self.order()
        OrderPayment.objects.create(business=self.biz, sub_order_no=sub, final_settlement_amount=D("300"))
        f = self.flow()
        t = self.day(f, self.today)
        self.assertEqual((t["returns"], t["customer_returns"], t["rto"], t["loss_estimated"], t["loss_unknown"]), (3, 2, 1, 1, 1))
        avg = (80 + 120 + 60) / 3                                       # every paid customer return of the last 90 days
        self.assertAlmostEqual(t["return_loss"], 60 + avg, places=1)
        self.assertAlmostEqual(t["net"], 200.0 - (60 + avg), places=1)
        self.assertEqual(f["coming_back"]["meesho"], 1)
        self.assertEqual(f["coming_back"]["by_day"], {(self.today + timedelta(days=1)).isoformat(): 1})

    def test_flipkart_orders_and_returns(self):
        FlipkartOrderPayment.objects.create(business=self.biz, order_item_id="old", seller_sku="kadai-1", quantity=1,
                                            settlement_value=D("150"), payment_date=self.today - timedelta(days=10))
        FlipkartOrder.objects.create(business=self.biz, order_item_id="f1", order_id="OD1", sku="kadai-1", quantity=1,
                                     order_item_status="APPROVED", order_date=self.today)
        FlipkartOrder.objects.create(business=self.biz, order_item_id="f2", order_id="OD2", sku="kadai-1", quantity=1,
                                     order_item_status="CANCELLED", order_date=self.today)
        FlipkartReturn.objects.create(business=self.biz, return_id="R1", order_item_id="f9", completed_date=self.today,
                                      synced_at=timezone.now())
        FlipkartOrderPayment.objects.create(business=self.biz, order_item_id="f9", seller_sku="kadai-1", quantity=1,
                                            settlement_value=D("-45"), payment_date=self.today)
        t = self.day(self.flow(), self.today)
        self.assertEqual((t["flipkart_orders"], t["cancelled"], t["estimated"], t["profit"]), (1, 1, 1, 50.0))
        self.assertEqual((t["flipkart_returns"], t["return_loss"]), (1, 45.0))

    def test_the_api_defaults_to_two_weeks_and_caps_the_range(self):
        c = APIClient()
        c.force_authenticate(self.user)
        r = c.get(f"/api/business/{self.biz.id}/profit/daily-flow/")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.data["days"]), 14)
        self.assertEqual(r.data["days"][0]["day"], self.today.isoformat())       # newest first
        r = c.get(f"/api/business/{self.biz.id}/profit/daily-flow/?date_from=2020-01-01&date_to={self.today}")
        self.assertEqual(len(r.data["days"]), daily_flow.MAX_DAYS)
