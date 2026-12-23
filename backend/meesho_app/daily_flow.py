"""
Day by day: orders coming in and returns coming back, with the profit the
day's orders should make and what the day's returns cost — Meesho and
Flipkart, as the syncs write them (Meesho orders every 5 minutes).

  GET profit/daily-flow/?date_from=&date_to=      (default the last 14 days, at most 92)

For each day:

  orders   every order placed that day (Meesho: the orders table, by the day
           the customer ordered; Flipkart: its orders), cancelled ones counted
           apart. Its profit is what it pays out less what it costs:
             payout  what Meesho / Flipkart settled for it, once the payments
                     say; until then its price on Meesho now × the business's
                     payout share (sale_loss.payout_share) — Flipkart: what the
                     SKU settled per unit lately;
             cost    the SKU's final price on SKU Pricing (item + tax + packaging) × units.
           An order without a price or a cost is counted, not priced (unpriced).
  returns  every return delivered back to us that day — Meesho's (customer
           returns and RTO apart) and Flipkart's. What it cost: the money out
           of pocket once the payments say (the settlement, flipped, as Return
           Analysis counts it); until then the business's average for that kind
           of return over the last 90 days (estimated).
  net      the orders' profit less the returns' loss.

And returns on their way back (in transit), by the day they're expected.
Everything estimated is flagged, so a day firms up as payments arrive.
"""

from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.db.models import Q
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import (FinalPrice, FlipkartOrder, FlipkartOrderPayment, FlipkartReturn, Order, OrderPayment, ReturnDelivery)

DEFAULT_DAYS = 14
MAX_DAYS = 92
HISTORY_DAYS = 90
ZERO = Decimal("0")


def _views():
    from . import views
    return views


def _key(sku):
    return _views()._sku_key(sku)


def _money(d):
    return float(round(d, 2))


def _range(request):
    v = _views()
    today = timezone.localdate()
    d_to = v._parse_day(request.GET.get("date_to")) or today
    d_from = v._parse_day(request.GET.get("date_from")) or (d_to - timedelta(days=DEFAULT_DAYS - 1))
    if d_to < d_from:
        d_from, d_to = d_to, d_from
    if (d_to - d_from).days >= MAX_DAYS:
        d_from = d_to - timedelta(days=MAX_DAYS - 1)
    return d_from, d_to, today


class _Costs:
    """The business's SKU costs (final price per unit) and Meesho prices, read once."""

    def __init__(self, business):
        from .sale_loss import _Book
        self.book = _Book(business.pk)
        self.pricing = _views()._PriceResolver(business)
        self.share = Decimal(str(self.book.share))
        self.cost = {}
        for k, fp in self.book.costs.items():
            c = fp.final_price if fp.final_price else (fp.parent.final_price if fp.parent_id and fp.parent else None)
            if c and c > 0:
                self.cost[k] = c

    def cost_of(self, sku, size, day):
        """Its cost per unit on the day it was ordered."""
        fp = self.book.sku_of(sku or "", size or "")
        now = self.cost.get(_key(fp.sku_id)) if fp else None
        return now and (self.pricing.effective_price(fp.sku_id, day)[0] or now)

    def meesho_price(self, sku, size=""):
        """Its price on Meesho now: the lowest live listing's (any listing's when none is live)."""
        v = _views()
        rows = self.book.listings.get(_key(v.meesho_sku(sku or "", size or ""))) or self.book.listings.get(_key(sku)) or []
        live = [l.selling_price for l in rows if l.selling_price and l.selling_price > 0 and not l.archived]
        anyp = [l.selling_price for l in rows if l.selling_price and l.selling_price > 0]
        return min(live or anyp) if (live or anyp) else None


def _latest(rows):
    """One row per sub-order: its current one (latest order_date, then created_at, then id)."""
    out = {}
    for r in rows:
        cur = out.get(r["sub_order_no"])
        if cur is None or (r["order_date"], r["created_at"], r["id"]) > (cur["order_date"], cur["created_at"], cur["id"]):
            first = cur["first_day"] if cur else r["order_date"]
            out[r["sub_order_no"]] = {**r, "first_day": min(first, r["order_date"])}
        else:
            cur["first_day"] = min(cur["first_day"], r["order_date"])
    return out


def _settled(model, field, key_field, keys, business):
    """{key: total settled} from the payments, for the keys that have any."""
    out = {}
    keys = sorted(keys)
    for i in range(0, len(keys), 500):
        for k, amt in model.objects.filter(business=business, **{f"{key_field}__in": keys[i:i + 500]}).values_list(key_field, field):
            if amt is not None:
                out[k] = out.get(k, ZERO) + amt
    return out


def _blank_day(day):
    return {
        "day": day.isoformat(),
        "orders": 0, "meesho_orders": 0, "flipkart_orders": 0, "units": 0, "cancelled": 0,
        "payout": 0.0, "cost": 0.0, "profit": 0.0, "priced": 0, "unpriced": 0, "estimated": 0,
        "returns": 0, "customer_returns": 0, "rto": 0, "flipkart_returns": 0, "return_units": 0,
        "return_loss": 0.0, "loss_estimated": 0, "loss_unknown": 0,
        "net": 0.0,
    }


def meesho_orders(business, costs, d_from, d_to, days):
    # Rows from a little before the range too: an order's day is the first day it has a row for.
    rows = list(Order.objects.filter(business=business, order_date__gte=d_from - timedelta(days=3), order_date__lte=d_to)
                .values("id", "sub_order_no", "sku", "size", "quantity", "reason_for_credit_entry", "order_date", "created_at",
                        "supplier_discounted_price"))
    orders = {s: o for s, o in _latest(rows).items() if d_from <= o["first_day"] <= d_to}
    paid = _settled(OrderPayment, "final_settlement_amount", "sub_order_no", orders.keys(), business)
    for sub, o in orders.items():
        d = days[o["first_day"]]
        if (o["reason_for_credit_entry"] or "").upper() == "CANCELLED":
            d["cancelled"] += 1
            continue
        qty = max(o["quantity"] or 1, 1)
        d["orders"] += 1
        d["meesho_orders"] += 1
        d["units"] += qty
        cost = costs.cost_of(o["sku"], o["size"], o["first_day"])
        if sub in paid:
            payout = paid[sub]
        else:
            price = costs.meesho_price(o["sku"], o["size"]) or o["supplier_discounted_price"]
            payout = price * costs.share * qty if price else None
            if payout is not None:
                d["estimated"] += 1
        if payout is None or cost is None:
            d["unpriced"] += 1
            continue
        d["priced"] += 1
        d["payout"] += float(payout)
        d["cost"] += float(cost * qty)
        d["profit"] += float(payout - cost * qty)


def flipkart_orders(business, costs, d_from, d_to, days, today):
    rows = list(FlipkartOrder.objects.filter(business=business, order_date__gte=d_from, order_date__lte=d_to)
                .values("order_item_id", "sku", "quantity", "order_item_status", "order_date"))
    if not rows:
        return
    paid = _settled(FlipkartOrderPayment, "settlement_value", "order_item_id", {r["order_item_id"] for r in rows}, business)
    # What each SKU settled per unit lately — for orders not paid yet.
    per_unit = defaultdict(list)
    for sku, qty, amt in (FlipkartOrderPayment.objects.filter(business=business, settlement_value__gt=0,
                                                              payment_date__gte=today - timedelta(days=HISTORY_DAYS))
                          .values_list("seller_sku", "quantity", "settlement_value")):
        per_unit[_key(sku)].append(amt / max(qty or 1, 1))
    avg = {k: sum(v, ZERO) / len(v) for k, v in per_unit.items()}
    for r in rows:
        d = days[r["order_date"]]
        if "CANCEL" in (r["order_item_status"] or "").upper():
            d["cancelled"] += 1
            continue
        qty = max(r["quantity"] or 1, 1)
        d["orders"] += 1
        d["flipkart_orders"] += 1
        d["units"] += qty
        cost = costs.cost_of(r["sku"], "", r["order_date"])
        payout = paid.get(r["order_item_id"])
        if payout is None and _key(r["sku"]) in avg:
            payout = avg[_key(r["sku"])] * qty
            d["estimated"] += 1
        if payout is None or cost is None:
            d["unpriced"] += 1
            continue
        d["priced"] += 1
        d["payout"] += float(payout)
        d["cost"] += float(cost * qty)
        d["profit"] += float(payout - cost * qty)


def _is_rto(r):
    return "RTO" in (r.get("type_of_return") or "").upper() or "RTO" in (r.get("sub_type") or "").upper()


def meesho_returns(business, d_from, d_to, today, days):
    rows = list(ReturnDelivery.objects.filter(business=business, delivered_date__gte=d_from, delivered_date__lte=d_to)
                .exclude(stage__in=ReturnDelivery.CLOSED_STAGES)
                .values("suborder_no", "sku", "variation", "qty", "type_of_return", "sub_type", "delivered_date"))
    paid = _settled(OrderPayment, "final_settlement_amount", "sub_order_no", {r["suborder_no"] for r in rows}, business)
    # The average out-of-pocket of each kind of return lately — for the ones not paid yet.
    hist = list(ReturnDelivery.objects.filter(business=business, delivered_date__gte=today - timedelta(days=HISTORY_DAYS))
                .values("suborder_no", "type_of_return", "sub_type"))
    hist_paid = _settled(OrderPayment, "final_settlement_amount", "sub_order_no", {h["suborder_no"] for h in hist}, business)
    sums = {True: [ZERO, 0], False: [ZERO, 0]}
    for h in hist:
        if h["suborder_no"] in hist_paid:
            s = sums[_is_rto(h)]
            s[0] += max(-hist_paid[h["suborder_no"]], ZERO)
            s[1] += 1
    avg = {k: (v[0] / v[1] if v[1] else None) for k, v in sums.items()}
    seen = set()
    for r in rows:
        if r["suborder_no"] in seen:
            continue
        seen.add(r["suborder_no"])
        d = days[r["delivered_date"]]
        rto = _is_rto(r)
        d["returns"] += 1
        d["rto" if rto else "customer_returns"] += 1
        d["return_units"] += max(r["qty"] or 1, 1)
        if r["suborder_no"] in paid:
            loss = max(-paid[r["suborder_no"]], ZERO)
        elif avg[rto] is not None:
            loss = avg[rto]
            d["loss_estimated"] += 1
        else:
            d["loss_unknown"] += 1
            continue
        d["return_loss"] += float(loss)


def flipkart_returns(business, d_from, d_to, today, days):
    rows = list(FlipkartReturn.objects.filter(business=business, completed_date__gte=d_from, completed_date__lte=d_to)
                .values("order_item_id", "quantity", "completed_date"))
    if not rows:
        return
    paid = _settled(FlipkartOrderPayment, "settlement_value", "order_item_id", {r["order_item_id"] for r in rows}, business)
    hist = list(FlipkartReturn.objects.filter(business=business, completed_date__gte=today - timedelta(days=HISTORY_DAYS))
                .values_list("order_item_id", flat=True))
    hist_paid = _settled(FlipkartOrderPayment, "settlement_value", "order_item_id", set(hist), business)
    losses = [max(-v, ZERO) for v in hist_paid.values()]
    avg = sum(losses, ZERO) / len(losses) if losses else None
    for r in rows:
        d = days[r["completed_date"]]
        d["returns"] += 1
        d["flipkart_returns"] += 1
        d["return_units"] += max(r["quantity"] or 1, 1)
        if r["order_item_id"] in paid:
            d["return_loss"] += float(max(-paid[r["order_item_id"]], ZERO))
        elif avg is not None:
            d["return_loss"] += float(avg)
            d["loss_estimated"] += 1
        else:
            d["loss_unknown"] += 1


def coming_back(business, today):
    """Returns on their way back: how many, and by the day they're expected (the next 7 days)."""
    meesho = list(ReturnDelivery.objects.filter(business=business, stage=ReturnDelivery.STAGE_IN_TRANSIT)
                  .values_list("expected_delivery_date", flat=True))
    flipkart = FlipkartReturn.objects.filter(business=business, completed_date__isnull=True).filter(
        Q(picked_up_date__isnull=False) | Q(out_for_delivery_date__isnull=False)).count()
    by_day = defaultdict(int)
    for d in meesho:
        if d and today <= d <= today + timedelta(days=6):
            by_day[d.isoformat()] += 1
    return {"meesho": len(meesho), "flipkart": flipkart, "total": len(meesho) + flipkart, "by_day": dict(sorted(by_day.items()))}


def flow(business, d_from, d_to, today):
    span = [d_from + timedelta(days=i) for i in range((d_to - d_from).days + 1)]
    days = {d: _blank_day(d) for d in span}
    costs = _Costs(business)
    meesho_orders(business, costs, d_from, d_to, days)
    flipkart_orders(business, costs, d_from, d_to, days, today)
    meesho_returns(business, d_from, d_to, today, days)
    flipkart_returns(business, d_from, d_to, today, days)
    totals = _blank_day(d_from)
    totals.pop("day")
    for d in days.values():
        for k in ("payout", "cost", "profit", "return_loss"):
            d[k] = round(d[k], 2)
        d["net"] = round(d["profit"] - d["return_loss"], 2)
        for k, v in d.items():
            if k != "day":
                totals[k] += v
    for k in ("payout", "cost", "profit", "return_loss", "net"):
        totals[k] = round(totals[k], 2)
    return {
        "date_from": d_from.isoformat(), "date_to": d_to.isoformat(), "today": today.isoformat(),
        "days": [days[d] for d in reversed(span)], "totals": totals,
        "coming_back": coming_back(business, today), "payout_share": float(costs.share),
    }


@api_view(["GET"])
def daily_flow(request, business_id):
    business = _views().get_authorized_business(request, business_id)
    d_from, d_to, today = _range(request)
    return Response(flow(business, d_from, d_to, today))
