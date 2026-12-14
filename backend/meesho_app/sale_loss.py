"""
Sale-loss guard — a SKU selling below what it costs is caught the moment its
labels are made, not a month later in the payments.

When labels are saved (views._process_labels_upload: the automatic runs,
Generate, carried labels and PDF uploads alike), each Meesho order's SKU is
checked:

  price    its price on Meesho now — each live listing of the SKU, as the
           inventory read (every half hour) last saw it
  payout   what Meesho pays for that price: price × the business's payout share,
           the median of settlement ÷ price over its recent delivered orders
           (about 97%: TCS, TDS and the shipping Meesho keeps)
  cost     the SKU's final price on SKU Pricing (item + tax + packaging)

A listing whose payout is below cost sells at a loss. Its SKU gets an alert
(SaleLossAlert — one open per SKU, its orders added as more labels come), sent
on WhatsApp / Telegram / email when it is new, and shown in the app with a
Pause button: pausing takes the losing listings off sale on Meesho itself
(MeeshoArchiveJob, as Meesho Inventory → Pause). With auto-pause on
(MeeshoAutoSetting.loss_auto_pause, off by default) that happens by itself.

An alert follows the listings: when its price (or cost) changes so nothing
loses any more it is FIXED; once every losing listing is paused it is PAUSED;
one live again at a loss opens it again. "Keep selling" dismisses it — the SKU
isn't alerted again unless it starts losing more per unit.

Flipkart labels aren't checked: their prices aren't read here.
"""

import logging
from decimal import ROUND_HALF_UP, Decimal
from datetime import timedelta

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import FinalPrice, MeeshoAccount, MeeshoAutoSetting, MeeshoListing, MeeshoSyncRun, OrderPayment, SaleLossAlert

log = logging.getLogger(__name__)

DEFAULT_SHARE = 0.97         # payout ÷ price when a business has too few delivered orders to tell
SHARE_DAYS = 90
SHARE_MIN_ROWS = 20
SHARE_ROWS = 2000
KEEP_ORDER_IDS = 200
WORSE_BY = Decimal("1")      # a dismissed SKU is alerted again when it loses this much more per unit
SHOW_DAYS = 7                # closed alerts stay on the page this long
PATH = "meesho-orders/loss-alerts/"


class PauseError(Exception):
    pass


def _views():
    from . import views
    return views


def _sync():
    from . import meesho_sync
    return meesho_sync


def _money(x):
    return Decimal(str(x)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _key(sku):
    return (sku or "").strip().casefold()


# ── What a SKU earns ─────────────────────────────────────────────────────────

def payout_share(business_id, today=None):
    """(share, rows): the median of settlement ÷ price on the business's recent delivered single-unit
    orders — what Meesho pays out of each rupee of price. DEFAULT_SHARE with too few to tell."""
    today = today or timezone.localdate()
    rows = list(OrderPayment.objects.filter(
        business_id=business_id, live_order_status__iexact="Delivered", quantity=1,
        listing_price_incl_taxes__gt=0, final_settlement_amount__gt=0,
        payment_date__gte=today - timedelta(days=SHARE_DAYS))
        .order_by("-payment_date").values_list("final_settlement_amount", "listing_price_incl_taxes")[:SHARE_ROWS])
    ratios = sorted(float(s) / float(p) for s, p in rows if 0.3 <= float(s) / float(p) <= 1.2)
    if len(ratios) < SHARE_MIN_ROWS:
        return DEFAULT_SHARE, len(ratios)
    mid = len(ratios) // 2
    share = ratios[mid] if len(ratios) % 2 else (ratios[mid - 1] + ratios[mid]) / 2
    return round(min(max(share, 0.5), 1.0), 4), len(ratios)


class _Book:
    """Costs, live listings and payout share of one business, read once per check."""

    def __init__(self, business_id):
        v = _views()
        self.business_id = business_id
        self.share, self.share_rows = payout_share(business_id)
        self.costs = {}
        for fp in FinalPrice.objects.filter(business_id=business_id).select_related("parent"):
            self.costs[_key(fp.sku_id)] = fp
        self.listings = {}
        for l in (MeeshoListing.objects.filter(account__business_id=business_id).select_related("catalog")):
            self.listings.setdefault(_key(v.meesho_sku(l.sku_id, l.variation)), []).append(l)

    def sku_of(self, sku, size=""):
        """The SKU as on SKU Pricing (FinalPrice), or None."""
        v = _views()
        return self.costs.get(_key(sku)) or self.costs.get(_key(v.meesho_sku(sku, size)))

    def evaluate(self, fp):
        """{"cost", "live", "losing": [(listing, payout)], "best": listing|None} for one SKU, or None with no cost."""
        cost = fp.final_price
        if cost is None or cost <= 0:
            return None
        live = [l for l in self.listings.get(_key(fp.sku_id), []) if not l.archived and l.selling_price and l.selling_price > 0]
        losing = []
        for l in live:
            payout = _money(l.selling_price * Decimal(str(self.share)))
            if payout < cost:
                losing.append((l, payout))
        losing.sort(key=lambda lp: lp[0].selling_price)
        return {"cost": _money(cost), "live": live, "losing": losing,
                "all": self.listings.get(_key(fp.sku_id), [])}


def _listing_json(l, payout):
    return {"id": l.pk, "catalog_id": l.catalog.catalog_id, "product_id": l.product_id, "variation_id": l.variation_id,
            "price": float(l.selling_price), "payout": float(payout), "variation": l.variation}


# ── When labels are made ─────────────────────────────────────────────────────

def check(business, rows):
    """
    The labels just saved for `business` — [{"order_id", "sku", "size", "qty"}] — checked for SKUs selling
    at a loss. Opens or adds to alerts, sends new ones out, and pauses them when auto-pause is on.
    Returns the alerts made or added to. Never raises: labels matter more.
    """
    try:
        return _check(business, list(rows))
    except Exception:                                    # noqa: BLE001
        log.exception("sale loss: checking the labels of %s failed", business)
        return []


def _check(business, rows):
    if not rows or not MeeshoListing.objects.filter(account__business=business).exists():
        return []
    book = _Book(business.pk)
    by_sku = {}
    for r in rows:
        fp = book.sku_of(r.get("sku"), r.get("size"))
        if fp:
            by_sku.setdefault(fp.pk, (fp, []))[1].append(r)
    touched, new = [], []
    for fp, orders in by_sku.values():
        ev = book.evaluate(fp)
        if not ev or not ev["losing"]:
            continue
        alert, created = _record(business, fp, ev, book, orders)
        if alert:
            touched.append(alert)
            if created:
                new.append(alert)
    if new:
        setting = MeeshoAutoSetting.get()
        paused = []
        if setting.loss_auto_pause:
            for a in new:
                try:
                    pause(a, auto=True)
                    paused.append(a)
                except PauseError as e:
                    SaleLossAlert.objects.filter(pk=a.pk).update(note=f"Auto-pause couldn't start: {e}"[:300])
        _notify(business, new, paused)
    return touched


def _record(business, fp, ev, book, orders):
    """Open an alert for the SKU or add these orders to its open one. Returns (alert, created)."""
    worst, payout = ev["losing"][0]
    loss_unit = _money(ev["cost"] - payout)
    fields = {"price": _money(worst.selling_price), "payout": payout, "payout_share": book.share, "cost": ev["cost"],
              "loss_per_unit": loss_unit, "listings": [_listing_json(l, p) for l, p in ev["losing"]],
              "parent_item_id": fp.parent.item_id if fp.parent else "",
              "image": (fp.parent.image_url if fp.parent else "") or worst.image_url or ""}
    with transaction.atomic():
        current = (SaleLossAlert.objects.select_for_update()
                   .filter(business=business, sku=fp.sku_id, state__in=[*SaleLossAlert.ACTIVE, SaleLossAlert.PAUSED, SaleLossAlert.DISMISSED])
                   .order_by("-created_at").first())
        if current and current.state == SaleLossAlert.DISMISSED and loss_unit >= current.loss_per_unit + WORSE_BY:
            current = None                                  # losing more than when it was let be: a new alert
        created = current is None
        a = current or SaleLossAlert(business=business, sku=fp.sku_id, **fields)
        if current:
            quiet = current.state == SaleLossAlert.DISMISSED
            for k, val in fields.items():
                if not quiet or k in ("listings", "image", "parent_item_id"):
                    setattr(a, k, val)
            if a.state == SaleLossAlert.PAUSED:              # a losing listing is live again
                a.state, a.note, a.seen = SaleLossAlert.OPEN, "Live again on Meesho at a loss.", False
        seen = set(a.order_ids or [])
        fresh = [o for o in orders if o.get("order_id") and o["order_id"] not in seen]
        if not fresh and not created:
            a.save()
            return a, False
        units = sum(max(1, int(o.get("qty") or 1)) for o in fresh)
        a.orders += len(fresh)
        a.units += units
        a.loss = _money(a.loss + a.loss_per_unit * units)
        a.order_ids = ([o["order_id"] for o in fresh] + list(a.order_ids or []))[:KEEP_ORDER_IDS]
        a.save()
    return a, created


def _notify(business, new, paused):
    try:
        from . import notify
        if not notify.channels():
            return
        lines = [f"{business.name}: {len(new)} SKU{'s' if len(new) != 1 else ''} selling below cost — in the labels just made."]
        for a in new[:15]:
            more = f" (+{len(a.listings) - 1} more listing{'s' if len(a.listings) > 2 else ''})" if len(a.listings) > 1 else ""
            lines.append(f"• {a.sku}: Meesho price ₹{a.price:,.0f}{more}, Meesho pays ~₹{a.payout:,.0f}, costs ₹{a.cost:,.0f} "
                         f"→ loses ₹{a.loss_per_unit:,.0f} a unit. {a.orders} order{'s' if a.orders != 1 else ''} labelled."
                         + (" Paused on Meesho." if a in paused else ""))
        if len(new) > 15:
            lines.append(f"…and {len(new) - 15} more.")
        if len(paused) < len(new):
            lines.append("Pause them, or raise the price, in the app: Meesho → Overview → Selling at a loss.")
        notify.send("Selling at a loss", "\n".join(lines))
    except Exception:                                    # noqa: BLE001 — a channel being down mustn't undo anything
        log.exception("sale loss: sending the alert failed")


# ── Pausing on Meesho ────────────────────────────────────────────────────────

def pause(alert, user=None, auto=False):
    """Take the alert's losing listings off sale on Meesho — one request per catalog (MeeshoArchiveJob).
    Raises PauseError with what's in the way."""
    ms = _sync()
    ids = [x["id"] for x in alert.listings or []]
    rows = list(MeeshoListing.objects.filter(pk__in=ids, account__business_id=alert.business_id)
                .select_related("catalog", "account__business"))
    live = [r for r in rows if not r.archived]
    now = timezone.now()
    if not live:
        SaleLossAlert.objects.filter(pk=alert.pk).update(state=SaleLossAlert.PAUSED, acted_by=user, acted_at=now, auto=auto,
                                                         note="Already paused on Meesho.", seen=True)
        alert.refresh_from_db()
        return []
    plan = {}
    for r in live:
        plan.setdefault(r.account, {}).setdefault(r.catalog.catalog_id, []).append(
            {"product_id": r.product_id, "variation_id": r.variation_id})
    for a in plan:
        if a.status != MeeshoAccount.STATUS_ACTIVE:
            raise PauseError(f"{a.business.name}'s Meesho account isn't connected — reconnect it under Meesho → Settings.")
        if not (a.supplier_id and a.supplier_identifier):
            raise PauseError(f"{a.business.name}: set the supplier ID and code under Meesho → Settings first.")
    work = {a: ([{"catalog_id": cid, "products": prods} for cid, prods in cats.items()], sum(len(p) for p in cats.values()))
            for a, cats in plan.items()}
    who = "auto-pause" if auto else (user.get_username() if user else "")
    try:
        runs = ms._send(work, ms.KIND_ARCHIVE, ms.ARCHIVE_JOB,
                        lambda n: f"Pausing {alert.sku} — selling at a loss ({n} listing{'' if n == 1 else 's'})…",
                        result={"loss_alert": alert.pk})
    except ms.SyncNotConfigured as e:
        raise PauseError(str(e))
    SaleLossAlert.objects.filter(pk=alert.pk).update(
        state=SaleLossAlert.PAUSING, pause_run=runs[0] if runs else None, acted_by=user, acted_at=now, auto=auto,
        note=f"Pausing on Meesho ({who})." if who else "Pausing on Meesho.", seen=True)
    alert.refresh_from_db()
    return runs


# ── Keeping alerts true to Meesho ────────────────────────────────────────────

def refresh(alerts):
    """Bring each open / pausing / paused alert in line with what the listings, prices and costs are now."""
    books = {}
    for a in alerts:
        if a.state not in (*SaleLossAlert.ACTIVE, SaleLossAlert.PAUSED):
            continue
        try:
            _refresh_one(a, books)
        except Exception:                                 # noqa: BLE001
            log.exception("sale loss: refreshing alert %s failed", a.pk)


def _refresh_one(a, books):
    if a.state == SaleLossAlert.PAUSING:
        run = a.pause_run
        if run and run.status in (MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING):
            return
        if run and run.status == MeeshoSyncRun.STATUS_FAILED:
            _set(a, state=SaleLossAlert.OPEN, note=f"Meesho didn't pause it: {run.message}"[:300], seen=False)
            return
    book = books.get(a.business_id) or books.setdefault(a.business_id, _Book(a.business_id))
    fp = book.costs.get(_key(a.sku))
    ev = book.evaluate(fp) if fp else None
    if ev is None:
        return
    if ev["losing"]:
        worst, payout = ev["losing"][0]
        upd = {"price": _money(worst.selling_price), "payout": payout, "cost": ev["cost"],
               "loss_per_unit": _money(ev["cost"] - payout), "listings": [_listing_json(l, p) for l, p in ev["losing"]]}
        if a.state == SaleLossAlert.PAUSED:
            upd.update(state=SaleLossAlert.OPEN, note="Live again on Meesho at a loss.", seen=False)
        elif a.state == SaleLossAlert.PAUSING and a.pause_run and a.pause_run.status == MeeshoSyncRun.STATUS_OK:
            # The run is done but a losing listing still shows live: wait for the inventory read after it.
            if a.pause_run.finished_at and timezone.now() - a.pause_run.finished_at > timedelta(minutes=10):
                upd.update(state=SaleLossAlert.OPEN, note="Meesho still shows it live — pause it again.", seen=False)
        _set(a, **upd)
        return
    # Nothing loses now. Were the losing listings paused, or is one of them still live (at a better price)?
    ids = {x["id"] for x in a.listings or []}
    if not any(l.pk in ids for l in ev["live"]):
        if a.state != SaleLossAlert.PAUSED:
            _set(a, state=SaleLossAlert.PAUSED, note=a.note if a.state == SaleLossAlert.PAUSING else "Paused on Meesho.")
        return
    best = min(ev["live"], key=lambda l: l.selling_price)
    pays = _money(best.selling_price * Decimal(str(book.share)))
    _set(a, state=SaleLossAlert.FIXED,
         note=f"Fixed — lowest price now ₹{best.selling_price:,.0f}: Meesho pays ~₹{pays:,.0f}, above its cost ₹{ev['cost']:,.0f}.")


def _set(a, **fields):
    """Save the fields that changed, if any (a page view shouldn't touch alerts that stand as they are)."""
    changed = [k for k, v in fields.items() if getattr(a, k) != v]
    for k in changed:
        setattr(a, k, fields[k])
    if changed:
        a.save(update_fields=[*changed, "updated_at"])


# ── Endpoints ────────────────────────────────────────────────────────────────

def _desk(request, business_id):
    ms = _sync()
    business = _views().get_authorized_business(request, business_id)
    desk, _accounts = ms._desk_accounts(request, business, ms.LABEL_FILES_PATH)
    return desk


def _json(a, names):
    return {"id": a.id, "business": a.business_id, "business_name": names.get(a.business_id, ""), "sku": a.sku,
            "parent": a.parent_item_id, "image": a.image, "price": float(a.price), "payout": float(a.payout),
            "payout_share": a.payout_share, "cost": float(a.cost), "loss_per_unit": float(a.loss_per_unit),
            "orders": a.orders, "units": a.units, "loss": float(a.loss), "order_ids": (a.order_ids or [])[:20],
            "listings": a.listings or [], "state": a.state, "note": a.note, "auto": a.auto, "seen": a.seen,
            "acted_by": a.acted_by.get_username() if a.acted_by else "", "acted_at": a.acted_at,
            "created_at": a.created_at, "updated_at": a.updated_at}


@api_view(["GET"])
def alerts_view(request, business_id):
    """The SKUs on this desk selling at a loss — open ones first — and those closed in the last SHOW_DAYS days."""
    desk = _desk(request, business_id)
    ids = [b.pk for b in desk]
    names = {b.pk: b.name for b in desk}
    since = timezone.now() - timedelta(days=SHOW_DAYS)
    live = list(SaleLossAlert.objects.filter(business_id__in=ids, state__in=[*SaleLossAlert.ACTIVE, SaleLossAlert.PAUSED])
                .select_related("pause_run", "acted_by"))
    refresh(live)
    rows = list(SaleLossAlert.objects.filter(Q(state__in=SaleLossAlert.ACTIVE) | Q(updated_at__gte=since), business_id__in=ids)
                .select_related("acted_by")[:100])
    order = {SaleLossAlert.OPEN: 0, SaleLossAlert.PAUSING: 1, SaleLossAlert.PAUSED: 2, SaleLossAlert.FIXED: 3, SaleLossAlert.DISMISSED: 4}
    rows.sort(key=lambda a: (order.get(a.state, 9), -float(a.loss), -a.updated_at.timestamp()))
    open_rows = [a for a in rows if a.state == SaleLossAlert.OPEN]
    return Response({
        "alerts": [_json(a, names) for a in rows],
        "open": len(open_rows),
        "open_loss": float(sum((a.loss for a in open_rows), Decimal("0"))),
        "auto_pause": MeeshoAutoSetting.get().loss_auto_pause,
        "can_act": _views()._is_admin(request.user),
        "share_default": DEFAULT_SHARE,
    })


def _one(request, business_id, alert_id):
    desk = _desk(request, business_id)
    return SaleLossAlert.objects.filter(pk=alert_id, business_id__in=[b.pk for b in desk]).select_related("business").first()


@api_view(["POST"])
def pause_view(request, business_id, alert_id):
    """Admins: pause the alert's losing listings on Meesho."""
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can pause a product on Meesho."}, status=status.HTTP_403_FORBIDDEN)
    a = _one(request, business_id, alert_id)
    if not a:
        return Response({"error": "No such alert."}, status=status.HTTP_404_NOT_FOUND)
    if a.state == SaleLossAlert.PAUSING:
        return Response({"error": "It's being paused already."}, status=status.HTTP_409_CONFLICT)
    try:
        runs = pause(a, user=request.user)
    except PauseError as e:
        return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
    return Response({"state": a.state, "runs": len(runs)}, status=status.HTTP_202_ACCEPTED)


@api_view(["POST"])
def dismiss_view(request, business_id, alert_id):
    """Admins: keep selling it — {note?}. It isn't alerted again unless it starts losing more per unit."""
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can do that."}, status=status.HTTP_403_FORBIDDEN)
    a = _one(request, business_id, alert_id)
    if not a:
        return Response({"error": "No such alert."}, status=status.HTTP_404_NOT_FOUND)
    note = str((request.data or {}).get("note") or "").strip()
    _set(a, state=SaleLossAlert.DISMISSED, acted_by=request.user, acted_at=timezone.now(), seen=True,
         note=(f"Kept selling — {note}" if note else "Kept selling.")[:300])
    return Response({"state": a.state})


@api_view(["POST"])
def auto_view(request, business_id):
    """Admins: {on: true|false} — pause a SKU on Meesho by itself as soon as its labels show it selling at a loss."""
    _desk(request, business_id)
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can change auto-pause."}, status=status.HTTP_403_FORBIDDEN)
    setting = MeeshoAutoSetting.get()
    setting.loss_auto_pause = bool((request.data or {}).get("on"))
    setting.updated_by = request.user
    setting.save(update_fields=["loss_auto_pause", "updated_by", "updated_at"])
    return Response({"auto_pause": setting.loss_auto_pause})


@api_view(["POST"])
def check_view(request, business_id):
    """Admins: check the labels of the last `days` (default 2) again now — e.g. after prices or costs changed."""
    from .models import LabelOrder
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can do that."}, status=status.HTTP_403_FORBIDDEN)
    desk = _desk(request, business_id)
    try:
        days = max(1, min(14, int((request.data or {}).get("days") or 2)))
    except (TypeError, ValueError):
        days = 2
    since = timezone.localdate() - timedelta(days=days - 1)
    touched = 0
    for b in desk:
        rows = list(LabelOrder.objects.filter(business=b, platform="meesho", uploaded_date__gte=since)
                    .values("order_id", "sku", "size", "qty"))
        touched += len(check(b, rows))
    return Response({"alerts": touched, "days": days})
