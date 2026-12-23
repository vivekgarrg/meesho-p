"""A master price change counts from its own date: orders placed from that day
on are costed at the new price, orders placed before it keep the old one — in
every profit figure, in linked businesses too, and whenever it was typed in.

Through the real endpoints: /master-items/…/price-history/ in, /profit/ out.
"""

from datetime import date, datetime, timedelta, timezone as tz
from decimal import Decimal as D
from importlib import import_module

from django.apps import apps
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, PricingGroup, User

from .models import (
    FinalPrice, MasterItem, MasterItemComponent, MasterItemPriceHistory, Order, OrderPayment, ParentItemPrice,
    ParentPriceHistory,
)
from .views import _estimated_profit_pricing_lookup, _PriceResolver

TODAY = timezone.localdate()


def ago(n):
    return TODAY - timedelta(days=n)


class MasterDatingTestCase(TestCase):
    """THALI = 2 × Katori (₹20) + 1 × Plate (₹10) = ₹50, no tax or packaging."""

    def setUp(self):
        self.user = User.objects.create_user(username="o", password="pw", role=User.ROLE_SUPER_ADMIN)
        self.business = self.make_business("B")
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.katori, self.plate, self.parent = self.make_recipe(self.business)

    def make_business(self, name, **kw):
        business = Business.objects.create(name=name, **kw)
        Membership.objects.create(user=self.user, business=business)
        return business

    def make_recipe(self, business):
        katori = MasterItem.objects.create(business=business, name="Katori", unit_price=D("20"))
        plate = MasterItem.objects.create(business=business, name="Plate", unit_price=D("10"))
        parent = ParentItemPrice.objects.create(business=business, item_id="THALI", tax_percent=0, packaging_cost=D("0"))
        MasterItemComponent.objects.create(parent=parent, master_item=katori, quantity=2)
        MasterItemComponent.objects.create(parent=parent, master_item=plate, quantity=1)
        FinalPrice.objects.create(business=business, sku_id="THALI-1", parent=parent)
        # The recipe's price as if it had always been so: no change on record.
        ParentPriceHistory.objects.filter(parent=parent).delete()
        parent.refresh_from_db()
        return katori, plate, parent

    def record(self, item, on, price):
        r = self.client.post(f"/api/business/{item.business_id}/master-items/{item.id}/price-history/",
                             {"effective_from": str(on), "unit_price": price}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        return r

    def cost_on(self, when, business=None):
        business = business or self.business
        settled = _PriceResolver(business).effective_price("THALI-1", when)[0]
        estimated = _estimated_profit_pricing_lookup(business)[0]("THALI-1", when)[0]
        self.assertEqual(settled, estimated)               # the settled and estimated reports agree
        return settled

    def order(self, sub, placed, settled=200, business=None, paid_order_date=None):
        business = business or self.business
        Order.objects.create(business=business, sub_order_no=sub, sku="THALI-1", quantity=1, order_date=placed,
                             reason_for_credit_entry="DELIVERED", supplier_discounted_price=settled)
        when = paid_order_date or datetime(placed.year, placed.month, placed.day, 6, tzinfo=tz.utc)
        OrderPayment.objects.create(business=business, sub_order_no=sub, supplier_sku="THALI-1", quantity=1,
                                    order_date=when, payment_date=TODAY, live_order_status="Delivered",
                                    final_settlement_amount=settled, total_sale_amount=settled)

    def get(self, path, business=None):
        r = self.client.get(f"/api/business/{(business or self.business).id}/{path}", HTTP_CACHE_CONTROL="no-cache")
        self.assertEqual(r.status_code, 200, getattr(r, "data", None))
        return r.data

    def nets(self):
        return {o["sub_order_no"]: D(str(o["net"])) for o in self.get("profit/sku-orders/?sku=THALI-1")["orders"]}


class FromItsDateOnTests(MasterDatingTestCase):
    def test_the_first_change_keeps_the_old_price_for_earlier_orders(self):
        self.record(self.katori, ago(10), "25")
        self.assertEqual(self.cost_on(ago(60)), D("50"))
        self.assertEqual(self.cost_on(ago(11)), D("50"))
        self.assertEqual(self.cost_on(ago(10)), D("60"))
        self.assertEqual(self.cost_on(TODAY), D("60"))

    def test_profit_drops_by_the_difference_only_on_orders_placed_after_it(self):
        self.order("OLD", ago(20))
        self.order("NEW", ago(5))
        self.assertEqual(self.nets(), {"OLD": D("150"), "NEW": D("150")})
        self.record(self.katori, ago(10), "25")            # +5 × 2 = 10 more an order
        self.assertEqual(self.nets(), {"OLD": D("150"), "NEW": D("140")})
        self.assertEqual(D(str(self.get("profit/")["net_profit_loss"])), D("290"))

    def test_an_inline_edit_counts_from_today(self):
        r = self.client.patch(f"/api/business/{self.business.id}/master-items/{self.katori.id}/",
                              {"unit_price": "25"}, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual(self.cost_on(ago(1)), D("50"))
        self.assertEqual(self.cost_on(TODAY), D("60"))

    def test_a_price_dated_ahead_waits_for_its_day(self):
        self.record(self.katori, TODAY + timedelta(days=7), "25")
        self.assertEqual(self.cost_on(ago(30)), D("50"))
        self.assertEqual(self.cost_on(TODAY + timedelta(days=6)), D("50"))
        self.assertEqual(self.cost_on(TODAY + timedelta(days=7)), D("60"))

    def test_two_items_changed_on_different_days_in_either_order(self):
        for first, second in ((self.katori, self.plate), (self.plate, self.katori)):
            with self.subTest(first=first.name):
                MasterItemPriceHistory.objects.all().delete()
                ParentPriceHistory.objects.all().delete()
                for item, was in ((self.katori, "20"), (self.plate, "10")):
                    item.refresh_from_db()
                    item.unit_price = D(was)
                    item.save()
                ParentPriceHistory.objects.all().delete()
                when = {"Katori": (ago(20), "25"), "Plate": (ago(10), "13")}
                for item in (first, second):
                    self.record(item, *when[item.name])
                self.assertEqual([self.cost_on(ago(n)) for n in (30, 20, 11, 10, 0)],
                                 [D("50"), D("60"), D("60"), D("63"), D("63")])

    def test_a_date_typed_wrong_can_be_put_right(self):
        """Remove it: the old price is back. Record it earlier: that counts."""
        entry = self.record(self.katori, ago(3), "25").data["entry"]["id"]
        r = self.client.delete(f"/api/business/{self.business.id}/master-items/{self.katori.id}/price-history/{entry}/")
        self.assertEqual(r.data["item"]["unit_price"], "20.00")
        self.assertEqual(self.cost_on(TODAY), D("50"))
        r = self.record(self.katori, ago(15), "25")
        self.assertEqual(r.data["item"]["unit_price"], "25.00")
        self.assertEqual([self.cost_on(ago(n)) for n in (16, 15, 4, 0)], [D("50"), D("60"), D("60"), D("60")])

    def test_the_parents_own_price_history_carries_the_same_date(self):
        self.order("OLD", ago(40))
        self.record(self.katori, ago(10), "25")
        self.assertEqual(list(ParentPriceHistory.objects.filter(parent=self.parent).values_list("effective_from", "item_price")),
                         [(ago(40), D("50")), (ago(10), D("60"))])

    def test_a_price_recorded_before_the_old_one_was_kept_still_spares_older_orders(self):
        """Changes made before this: the trail starts at the new price, but the parent's own history has the old one."""
        ParentPriceHistory.objects.create(parent=self.parent, business=self.business, effective_from=ago(90),
                                          item_price=D("50"), final_price=D("50"))
        MasterItem.objects.filter(pk=self.katori.pk).update(unit_price=D("25"))
        MasterItemPriceHistory.objects.create(master_item=self.katori, effective_from=ago(10), unit_price=D("25"))
        ParentPriceHistory.objects.create(parent=self.parent, business=self.business, effective_from=ago(2),
                                          item_price=D("60"), final_price=D("60"))
        self.assertEqual([self.cost_on(ago(n)) for n in (30, 10, 0)], [D("50"), D("60"), D("60")])

    def test_every_order_before_it_keeps_the_parents_own_price(self):
        """Even the day before, and even where the parent wasn't at its recipe's price."""
        ParentPriceHistory.objects.create(parent=self.parent, business=self.business, effective_from=ago(90),
                                          item_price=D("52"), final_price=D("52"))
        self.record(self.katori, ago(10), "25")
        self.assertEqual([self.cost_on(ago(n)) for n in (30, 11, 10, 0)], [D("52"), D("52"), D("60"), D("60")])


class TheOrdersOwnDayTests(MasterDatingTestCase):
    def test_an_order_placed_just_after_midnight_counts_on_its_own_day(self):
        self.record(self.katori, date(2026, 12, 1), "25")
        self.assertEqual(self.cost_on(datetime(2026, 11, 30, 19, 0, tzinfo=tz.utc)), D("60"))     # 1 Dec, 00:30 in India
        self.assertEqual(self.cost_on(datetime(2026, 11, 30, 18, 0, tzinfo=tz.utc)), D("50"))     # 30 Nov, 23:30

    def test_the_order_files_date_decides_when_the_payment_sheet_disagrees(self):
        self.order("A", ago(10), paid_order_date=datetime.combine(ago(11), datetime.min.time(), tzinfo=tz.utc))
        self.record(self.katori, ago(10), "25")
        self.assertEqual(self.nets(), {"A": D("140")})
        self.assertEqual(D(str(self.get("profit/")["net_profit_loss"])), D("140"))


class EveryProfitScreenTests(MasterDatingTestCase):
    def test_daily_profit_and_expected_payments_use_the_price_on_the_day(self):
        self.order("OLD", ago(6))
        self.order("NEW", ago(2))
        for sub, day in (("OLD-U", ago(6)), ("NEW-U", ago(2))):
            Order.objects.create(business=self.business, sub_order_no=sub, sku="THALI-1", quantity=1, order_date=day,
                                 reason_for_credit_entry="SHIPPED", supplier_discounted_price=200)
        self.record(self.katori, ago(3), "25")
        waiting = {o["sub_order_no"]: o["unit_cost"] for o in self.get("orders/unscheduled/")["results"]}
        self.assertEqual(waiting, {"OLD-U": 50.0, "NEW-U": 60.0})
        days = {d["day"]: d["cost"] for d in self.get(f"profit/daily-flow/?date_from={ago(7)}&date_to={TODAY}")["days"]}
        self.assertEqual((days[str(ago(6))], days[str(ago(2))]), (100.0, 120.0))


class LinkedBusinessTests(MasterDatingTestCase):
    def setUp(self):
        super().setUp()
        self.other = self.make_business("Other")
        self.other_katori, _plate, self.other_parent = self.make_recipe(self.other)
        group = PricingGroup.objects.create(name="G")
        Business.objects.filter(pk__in=[self.business.pk, self.other.pk]).update(pricing_group=group)
        self.business.refresh_from_db()
        self.other.refresh_from_db()

    def test_the_date_goes_to_the_linked_business_too(self):
        self.record(self.katori, ago(10), "25")
        for business in (self.business, self.other):
            self.assertEqual([self.cost_on(ago(n), business) for n in (30, 11, 10, 0)], [D("50"), D("50"), D("60"), D("60")])

    def test_so_does_removing_it(self):
        entry = self.record(self.katori, ago(10), "25").data["entry"]["id"]
        self.client.delete(f"/api/business/{self.business.id}/master-items/{self.katori.id}/price-history/{entry}/")
        self.assertEqual([self.cost_on(ago(n), self.other) for n in (10, 0)], [D("50"), D("50")])

    def test_dates_recorded_before_this_are_copied_across_once(self):
        MasterItem.objects.filter(name="Katori").update(unit_price=D("25"))
        MasterItemPriceHistory.objects.create(master_item=self.katori, effective_from=ago(10), unit_price=D("25"))
        share = import_module("meesho_app.migrations.0118_master_price_opening").share_trails
        share(apps, None)
        share(apps, None)
        self.assertEqual(list(self.other_katori.price_history.values_list("effective_from", "unit_price")), [(ago(10), D("25"))])
