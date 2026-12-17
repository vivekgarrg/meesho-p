"""
Stock limits (Meesho Inventory → Stock limits): "I have 5 mufflers — stop
selling when they're gone."

A limit is set on a parent (by name) with the pieces in hand. Every order of
any SKU under that parent — in every business sharing its pricing, where the
parent has the same name — placed after the limit was set counts it down; a
cancelled order gives its pieces back. Orders come from the orders table as the
panel sync writes it, so check() runs after every orders pull (meesho_inject,
every 5 minutes) and when a limit is set or changed.

When the orders reach the quantity, every listing of those SKUs live on Meesho
is paused at once (MeeshoArchiveJob, as Meesho Inventory → Pause — one request
per catalog), and an alert goes out. While the limit stands it stays paused: a
listing found live again (put back by hand, a leave ending, a new listing) is
paused again. Adding stock brings the paused listings back (stock set to the
nightly stock quantity — stock on a paused SKU unpauses it) and counting goes
on. Ending a limit stops counting; its listings stay as they are.

Flipkart orders of those SKUs count too, but Flipkart listings aren't paused
from here (the alert says so).

  GET   stock-limits/                    limits of the businesses on screen, and the parents to choose from
  POST  stock-limits/                    {parent, quantity} — admin
  PATCH stock-limits/<id>/               {quantity} — admin; more than sold brings a stopped one back
  POST  stock-limits/<id>/end/           {resume?} — admin; resume: bring its paused listings back too
"""

import logging
from datetime import timedelta
from zoneinfo import ZoneInfo

from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from . import pricing_sync
from .models import (FinalPrice, FlipkartOrder, MeeshoAccount, MeeshoAutoSetting, MeeshoListing, MeeshoSyncRun, Order,
                     ParentItemPrice, StockLimit)

log = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")
REPAUSE_AFTER = timedelta(minutes=20)    # a listing found live again is paused again, at most this often
QTY_MAX = 100000
DEFAULT_RESUME_STOCK = 5000


def _views():
    from . import views
    return views


def _sync():
    from . import meesho_sync
    return meesho_sync


def members(business):
    """The business and every one sharing its pricing — where the same parent name is the same product."""
    return [business, *pricing_sync.linked_businesses(business)]


def _key(sku, variation=""):
    v = _views()
    return v._sku_key(v.meesho_sku(sku, variation))


def sku_keys(limit, businesses):
    """Every SKU under the limit's parent, in any of the businesses."""
    v = _views()
    return {v._sku_key(s) for s in FinalPrice.objects.filter(business__in=businesses, parent__item_id__iexact=limit.parent_item_id)
            .values_list("sku_id", flat=True)}


def _matches(keys, sku, variation=""):
    v = _views()
    return v._sku_key(sku) in keys or _key(sku, variation) in keys


def count_sold(limit, businesses, keys):
    """Pieces ordered since the limit was set, cancelled orders left out. {"meesho": n, "flipkart": n}"""
    since_day = limit.started_at.astimezone(IST).date()
    orders = {}
    for o in (Order.objects.filter(business__in=businesses, order_date__gte=since_day)
              .values("business_id", "sub_order_no", "sku", "size", "quantity", "reason_for_credit_entry", "order_date",
                      "created_at", "id")):
        if not _matches(keys, o["sku"] or "", o["size"] or ""):
            continue
        e = orders.setdefault((o["business_id"], o["sub_order_no"]), {"first": o["created_at"], "latest": o})
        if o["created_at"] < e["first"]:
            e["first"] = o["created_at"]
        cur = e["latest"]
        if (o["order_date"], o["created_at"], o["id"]) > (cur["order_date"], cur["created_at"], cur["id"]):
            e["latest"] = o
    meesho = sum(max(e["latest"]["quantity"] or 1, 1) for e in orders.values()
                 if e["first"] >= limit.started_at and (e["latest"]["reason_for_credit_entry"] or "").upper() != "CANCELLED")
    flipkart = sum(max(q or 1, 1) for sku, q, st in
                   FlipkartOrder.objects.filter(business__in=businesses, order_date__gte=since_day, uploaded_at__gte=limit.started_at)
                   .values_list("sku", "quantity", "order_item_status")
                   if _matches(keys, sku or "") and "CANCEL" not in (st or "").upper())
    return {"meesho": meesho, "flipkart": flipkart}


def live_listings(businesses, keys):
    return [l for l in MeeshoListing.objects.filter(account__business__in=businesses, archived=False)
            .select_related("catalog", "account__business") if _matches(keys, l.sku_id, l.variation)]


def _busy(limit):
    ids = [r["id"] for r in limit.runs[-6:]]
    return MeeshoSyncRun.objects.filter(pk__in=ids, status__in=[MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING],
                                        queued_at__gte=timezone.now() - timedelta(hours=1)).exists()


def _last_failed(limit, kind):
    ids = [r["id"] for r in limit.runs if r.get("kind") == kind][-6:]
    return list(MeeshoSyncRun.objects.filter(pk__in=ids, status=MeeshoSyncRun.STATUS_FAILED).values_list("message", flat=True))


def _usable(accounts):
    """The connected accounts, and what's wrong with the others."""
    ok, problems = [], []
    for a in accounts:
        if a.status != MeeshoAccount.STATUS_ACTIVE:
            problems.append(f"{a.business.name}'s Meesho account isn't connected — reconnect it under Business Settings → Meesho setup")
        elif not (a.supplier_id and a.supplier_identifier):
            problems.append(f"{a.business.name}: set the supplier ID and code under Business Settings → Meesho setup")
        else:
            ok.append(a)
    return ok, problems


def pause(limit, rows):
    """Pause these live listings on Meesho, one request per catalog per account. Returns (listings sent, problems)."""
    ms = _sync()
    plan = {}
    for r in rows:
        plan.setdefault(r.account, {}).setdefault(r.catalog.catalog_id, []).append(
            {"product_id": r.product_id, "variation_id": r.variation_id})
    ok, problems = _usable(plan)
    work = {a: ([{"catalog_id": cid, "products": prods} for cid, prods in plan[a].items()], sum(len(p) for p in plan[a].values()))
            for a in ok}
    if not work:
        return 0, problems
    runs = ms._send(work, ms.KIND_ARCHIVE, ms.ARCHIVE_JOB,
                    lambda n: f"Pausing {limit.parent_item_id} — stock limit of {limit.quantity} reached ({n} listing{'' if n == 1 else 's'})…",
                    result={"stock_limit": limit.pk})
    sent = [r for r in rows if r.account in work]
    limit.runs = [*limit.runs, *({"id": run.pk, "kind": "pause"} for run in runs)][-30:]
    limit.paused_skus = sorted({*limit.paused_skus, *(r.pk for r in sent)})
    limit.paused_at = timezone.now()
    return len(sent), problems


def resume(limit):
    """Bring back the listings this limit paused (stock set to the nightly stock quantity). Returns (listings sent, problems)."""
    ms = _sync()
    rows = list(MeeshoListing.objects.filter(pk__in=limit.paused_skus, archived=True).select_related("catalog", "account__business"))
    if not rows:
        return 0, []
    setting = MeeshoAutoSetting.objects.order_by("pk").first()
    qty = int(getattr(setting, "stock_refill_qty", 0) or DEFAULT_RESUME_STOCK)
    rows.sort(key=lambda r: (r.account_id, r.catalog.catalog_id, r.sku_id, r.variation_id))
    plan = {}
    for r in rows:
        plan.setdefault(r.account, []).append({
            "listing_id": r.pk, "catalog_id": r.catalog.catalog_id, "product_id": r.product_id, "variation_id": r.variation_id,
            "inventory": qty, "sku": r.sku_id, "paused": True})
    ok, problems = _usable(plan)
    work = {a: (plan[a], len(plan[a])) for a in ok}
    if not work:
        return 0, problems
    runs = ms._send(work, ms.KIND_STOCK, ms.STOCK_JOB,
                    lambda n: f"Bringing back {limit.parent_item_id} — stock added ({n} listing{'' if n == 1 else 's'})…",
                    result={"stock_limit": limit.pk})
    limit.runs = [*limit.runs, *({"id": run.pk, "kind": "resume"} for run in runs)][-30:]
    return sum(n for _g, n in work.values()), problems


def _alert(limit, sold, sent, problems, flipkart):
    from . import notify
    lines = [f"{limit.parent_item_id}: {sold['meesho'] + sold['flipkart']} of {limit.quantity} pieces sold since "
             f"{timezone.localtime(limit.started_at, IST):%d %b, %I:%M %p} — the stock is gone."]
    lines.append(f"Pausing {sent} listing{'s' if sent != 1 else ''} on Meesho now." if sent else "Nothing was live on Meesho to pause.")
    lines += [f"⚠ {p}." for p in problems]
    if flipkart:
        lines.append("Flipkart listings aren't paused by the app — stop them on Seller Hub.")
    lines.append("Add stock in the app (Meesho Inventory → Stock limits) to bring them back.")
    try:
        notify.send("Stock limit reached", "\n".join(lines))
    except Exception:                                     # noqa: BLE001 — a channel down mustn't undo the pause
        log.exception("stock limit: sending the alert failed")


def _claim(limit, **was):
    """Take the next step on this limit only if nothing else has since (two orders pulls finishing together)."""
    return StockLimit.objects.filter(pk=limit.pk, **was).update(updated_at=timezone.now()) == 1


def _check_one(limit, now):
    biz = members(limit.business)
    keys = sku_keys(limit, biz)
    sold = count_sold(limit, biz, keys)
    limit.sold = sold["meesho"] + sold["flipkart"]
    limit.checked_at = now
    fields = ["sold", "checked_at"]

    if limit.status == StockLimit.ACTIVE and limit.sold >= limit.quantity:
        if not StockLimit.objects.filter(pk=limit.pk, status=StockLimit.ACTIVE).update(status=StockLimit.STOPPING, stopped_at=now):
            return
        live = live_listings(biz, keys)
        sent, problems = pause(limit, live)
        limit.status = StockLimit.STOPPING if sent else StockLimit.STOPPED
        limit.stopped_at = now
        limit.message = (f"Stock gone — pausing {sent} listing{'s' if sent != 1 else ''} on Meesho." if sent
                         else "Stock gone — nothing was live on Meesho.") + "".join(f" ⚠ {p}." for p in problems)
        fields += ["status", "stopped_at", "message", "runs", "paused_skus", "paused_at"]
        _alert(limit, sold, sent, problems, sold["flipkart"] > 0)
    elif limit.status in (StockLimit.STOPPING, StockLimit.STOPPED) and not _busy(limit):
        failed = _last_failed(limit, "pause")
        if limit.status == StockLimit.STOPPING:
            limit.status = StockLimit.STOPPED
            limit.message = ("Paused on Meesho." if not failed else f"Meesho didn't pause some: {failed[-1]}"[:500])
            fields += ["status", "message"]
        live = live_listings(biz, keys)
        if live and (limit.paused_at is None or now - limit.paused_at >= REPAUSE_AFTER) and _claim(limit, paused_at=limit.paused_at):
            sent, problems = pause(limit, live)
            if sent:
                limit.status = StockLimit.STOPPING
                limit.message = f"Found {sent} listing{'s' if sent != 1 else ''} live again — paused again."
            if problems:
                limit.message = (limit.message + "".join(f" ⚠ {p}." for p in problems))[:1000]
            fields += ["status", "message", "runs", "paused_skus", "paused_at"]
    elif limit.status == StockLimit.RESUMING and not _busy(limit):
        failed = _last_failed(limit, "resume")
        limit.status = StockLimit.ACTIVE
        limit.message = "Back on Meesho — counting again." if not failed else f"Meesho didn't bring some back: {failed[-1]}"[:500]
        fields += ["status", "message"]
    # Only if it's still in the state it was read in (a person may have changed it meanwhile).
    StockLimit.objects.filter(pk=limit.pk, quantity=limit.quantity).exclude(status=StockLimit.ENDED).update(
        updated_at=timezone.now(), **{f: getattr(limit, f) for f in sorted(set(fields))})


def check():
    """Every open limit counted again; any that has run out is paused on Meesho. Never raises. How many were checked."""
    now = timezone.now()
    done = 0
    for limit in StockLimit.objects.filter(status__in=StockLimit.OPEN).select_related("business"):
        try:
            _check_one(limit, now)
            done += 1
        except Exception:                                 # noqa: BLE001 — one limit failing never stops the others
            log.exception("stock limit %s: checking failed", limit.pk)
    return done


# ── The page's API ──────────────────────────────────────────────────────────

def _json(limit, live=None):
    return {
        "id": limit.pk, "business": limit.business_id, "business_name": limit.business.name, "parent": limit.parent_item_id,
        "quantity": limit.quantity, "sold": limit.sold, "left": limit.left, "status": limit.status, "message": limit.message,
        "started_at": limit.started_at, "stopped_at": limit.stopped_at, "checked_at": limit.checked_at, "ended_at": limit.ended_at,
        "paused": len(limit.paused_skus), "live": live,
        "created_by": getattr(limit.created_by, "username", ""),
    }


def _scope(request, business_id):
    v = _views()
    business = v.get_authorized_business(request, business_id)
    return business, members(business)


def _admin(request):
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can set stock limits."}, status=status.HTTP_403_FORBIDDEN)
    return None


def _quantity(data):
    try:
        q = int(str(data.get("quantity", "")).strip())
    except (TypeError, ValueError):
        raise ValueError("Give the pieces in hand as a whole number.")
    if not 1 <= q <= QTY_MAX:
        raise ValueError(f"Pieces must be between 1 and {QTY_MAX}.")
    return q


@api_view(["GET", "POST"])
def limits_view(request, business_id):
    business, biz = _scope(request, business_id)
    if request.method == "POST":
        if (denied := _admin(request)):
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        name = str(data.get("parent") or "").strip()
        parent = ParentItemPrice.objects.filter(business__in=biz, item_id__iexact=name).first()
        if not parent:
            return Response({"error": "Choose a parent from the list."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            qty = _quantity(data)
        except ValueError as e:
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
        if StockLimit.objects.filter(business__in=biz, parent_item_id__iexact=parent.item_id, status__in=StockLimit.OPEN).exists():
            return Response({"error": f"{parent.item_id} has a stock limit already — change its pieces instead."},
                            status=status.HTTP_409_CONFLICT)
        limit = StockLimit.objects.create(business=business, parent_item_id=parent.item_id, quantity=qty,
                                          started_at=timezone.now(), created_by=request.user,
                                          message="Counting every order from now on.")
        return Response(_json(limit, live=len(live_listings(biz, sku_keys(limit, biz)))), status=status.HTTP_201_CREATED)

    limits = list(StockLimit.objects.filter(business__in=biz).select_related("business", "created_by")
                  .order_by("-created_at")[:200])
    open_ = [l for l in limits if l.status in StockLimit.OPEN]
    ended = [l for l in limits if l.status not in StockLimit.OPEN][:30]
    names = {}
    for item_id, image in ParentItemPrice.objects.filter(business__in=biz).values_list("item_id", "image_url"):
        names.setdefault(item_id.casefold(), {"item_id": item_id, "image_url": image or ""})
    counts = {}
    for item_id in FinalPrice.objects.filter(business=business, parent__isnull=False).values_list("parent__item_id", flat=True):
        counts[item_id.casefold()] = counts.get(item_id.casefold(), 0) + 1
    parents = sorted(({**p, "skus": counts.get(k, 0)} for k, p in names.items()), key=lambda p: p["item_id"].casefold())
    return Response({
        "limits": [_json(l) for l in open_], "ended": [_json(l) for l in ended], "parents": parents,
        "can_edit": _views()._is_admin(request.user), "businesses": [b.name for b in biz],
    })


def _one(request, business_id, limit_id):
    business, biz = _scope(request, business_id)
    limit = StockLimit.objects.select_related("business", "created_by").filter(pk=limit_id, business__in=biz).first()
    return biz, limit


@api_view(["GET", "PATCH"])
def limit_view(request, business_id, limit_id):
    biz, limit = _one(request, business_id, limit_id)
    if not limit:
        return Response({"error": "No such stock limit."}, status=status.HTTP_404_NOT_FOUND)
    if request.method == "GET":
        return Response(_json(limit, live=len(live_listings(biz, sku_keys(limit, biz)))))
    if (denied := _admin(request)):
        return denied
    if limit.status not in StockLimit.OPEN:
        return Response({"error": "This limit has ended — set a new one."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        qty = _quantity(request.data if isinstance(request.data, dict) else {})
    except ValueError as e:
        return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)
    stopped = (StockLimit.STOPPING, StockLimit.STOPPED)
    if limit.status in stopped and qty > limit.sold:
        if not StockLimit.objects.filter(pk=limit.pk, status__in=stopped).update(quantity=qty, status=StockLimit.RESUMING):
            return Response({"error": "It changed meanwhile — try again."}, status=status.HTTP_409_CONFLICT)
        limit.quantity = qty
        try:
            sent, problems = resume(limit)
        except _sync().SyncNotConfigured as e:
            StockLimit.objects.filter(pk=limit.pk).update(status=limit.status)
            return Response({"error": str(e)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        limit.status = StockLimit.RESUMING if sent else StockLimit.ACTIVE
        limit.message = (f"Stock added — bringing {sent} listing{'s' if sent != 1 else ''} back on Meesho." if sent
                         else "Stock added — counting again.") + "".join(f" ⚠ {p}." for p in problems)
        limit.stopped_at = None
        limit.save(update_fields=["quantity", "status", "message", "runs", "stopped_at", "updated_at"])
    else:
        limit.quantity = qty
        limit.save(update_fields=["quantity", "updated_at"])
    check()
    limit.refresh_from_db()
    return Response(_json(limit, live=len(live_listings(biz, sku_keys(limit, biz)))))


@api_view(["POST"])
def limit_end_view(request, business_id, limit_id):
    biz, limit = _one(request, business_id, limit_id)
    if not limit:
        return Response({"error": "No such stock limit."}, status=status.HTTP_404_NOT_FOUND)
    if (denied := _admin(request)):
        return denied
    if limit.status not in StockLimit.OPEN:
        return Response(_json(limit))
    data = request.data if isinstance(request.data, dict) else {}
    try:
        sent, problems = resume(limit) if data.get("resume") else (0, [])
    except _sync().SyncNotConfigured as e:
        return Response({"error": str(e)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    limit.status = StockLimit.ENDED
    limit.ended_at = timezone.now()
    limit.message = ((f"Ended — bringing {sent} listing{'s' if sent != 1 else ''} back on Meesho." if sent else "Ended — no longer counted.")
                     + "".join(f" ⚠ {p}." for p in problems))
    limit.save(update_fields=["status", "ended_at", "message", "runs", "updated_at"])
    return Response(_json(limit))
