"""
Return Scan, Flipkart's tab (queue — return_desk.py serves it for ?platform=flipkart; either tab's scan box
matches Flipkart's parcels).

Flipkart's returns are read from Seller Hub's Returns page into FlipkartReturn (flipkart_returns.py): each
parcel coming back, with its tracking id (the reverse AWB — an RTO comes back under the one it went out on),
courier and state. A parcel that isn't a Meesho return is matched to its Flipkart return by tracking id,
return id, order item id or order id — and, for a business whose returns aren't synced, to the order item
(FlipkartOrder) instead. One scan per return (a re-scan just counts). What Flipkart says of it:

  delivered          completed — delivered back to us: on that day's list (completed_date), as Meesho's
                     Delivered sheet
  on_the_way / out_for_delivery
                     still coming on Flipkart — it's with us early
  lost / not_expected / cancelled
                     closed without coming — yet here it is: flagged, raise it with Flipkart

and Flipkart's tab of the desk lists:

  expected   completed (delivered back) on the day — received, or still to receive
  upcoming   on the way / out for delivery, not received yet (out for delivery first, then by promise date)
  missing    completed in the MISSING_DAYS before and never received — the ones to raise with Flipkart (SPF)

A business without synced returns falls back to its orders: on the way = RETURN_REQUESTED / UNDELIVERED,
missing = RETURNED, never received.
"""

from datetime import timedelta

from types import SimpleNamespace

from django.db.models import Q

from . import flipkart_returns as fr
from .models import FlipkartOrder, FlipkartReturn, FlipkartSellerAccount, ReturnScan

RETURNED = "RETURNED"
ON_THE_WAY = ("RETURN_REQUESTED", "UNDELIVERED")
RETURNISH = (RETURNED, *ON_THE_WAY)
OPEN = ("on_the_way", "out_for_delivery")
CLOSED = ("lost", "not_expected", "cancelled")
MISSING_DAYS = 30
UPCOMING_DAYS = 60
LIST_LIMIT = 300
DUE_ORDER = {"out_for_delivery": 0, "overdue": 1, "today": 2, "later": 3}

# Flipkart's exports prefix some ids ("DTr:FMPC…" tracking ids, "R:1…" return ids, "OI:" order item ids); Seller
# Hub's reads keep them bare — both are in the tables, so a code is looked for both ways.
PREFIXES = ("DTR:", "R:", "OI:")


def clean_code(code):
    """A code without an export prefix ("DTr:", "R:", "OI:")."""
    code = (code or "").strip()
    for p in PREFIXES:
        if code.upper().startswith(p):
            return code[len(p):].strip()
    return code


def variants(code):
    """Every way the tables may keep this code: bare, and with each export prefix — as scanned and upper-case."""
    bare = clean_code(code)
    out = set()
    for c in {bare, bare.upper()}:
        out |= {c, f"DTr:{c}", f"R:{c}", f"OI:{c}"}
    return out


# ── Matching ──────────────────────────────────────────────────────────────────

def _order_for(r):
    if not r.order_item_id:
        return None
    return FlipkartOrder.objects.filter(business_id=r.business_id, order_item_id__in=variants(r.order_item_id)).first()


def _order(desk_ids, code, want):
    """The order item a code belongs to (no synced return for it): a return not received yet first."""
    base = FlipkartOrder.objects.filter(business_id__in=desk_ids)
    for field in ("delivery_tracking_id__in", "order_item_id__in", "return_id__in", "order_id__in"):
        rows = list(base.filter(**{field: want}).order_by("-order_date", "-pk")[:20])
        if rows:
            taken = set(ReturnScan.objects.filter(flipkart_order__in=rows).values_list("flipkart_order_id", flat=True))
            return sorted(rows, key=lambda r: (r.pk in taken, r.order_item_status not in RETURNISH))[0]
    return None


def resolve(desk_ids, code):
    """(the Flipkart return, its order item) a scanned code belongs to — either may be None; (None, None) when
    it's not Flipkart's. Among several, one not received yet and still expected is preferred."""
    bare = clean_code(code)
    if not bare:
        return None, None
    want = variants(code)
    rets = FlipkartReturn.objects.filter(business_id__in=desk_ids)
    for field in ("tracking_id__in", "return_id__in", "order_item_id__in", "order_id__in"):
        rows = list(rets.filter(**{field: want}).order_by("-approved_date", "-pk")[:20])
        if rows:
            taken = set(ReturnScan.objects.filter(flipkart_return__in=rows).values_list("flipkart_return_id", flat=True))
            r = sorted(rows, key=lambda r: (r.pk in taken, r.state in CLOSED))[0]
            return r, _order_for(r)
    if len(bare) >= 8:                     # the second item of a return of several
        r = rets.filter(order_item_ids__icontains=bare).order_by("-approved_date").first()
        if r:
            return r, _order_for(r)
    o = _order(desk_ids, code, want)
    if o:
        r = rets.filter(business_id=o.business_id, order_item_id__in=variants(o.order_item_id)).order_by("-approved_date").first()
        return r, o
    return None, None


def link_fields(r, o):
    """A scan's fields for a Flipkart return (r) and/or its order item (o)."""
    return {"flipkart_return": r, "flipkart_order": o, "business_id": (r or o).business_id,
            "suborder_no": clean_code(r.order_item_id if r else o.order_item_id),
            "awb_number": clean_code(r.tracking_id if r and r.tracking_id else o.delivery_tracking_id if o else ""),
            "courier_name": courier(r, o), "sku": (r.sku if r else "") or (o.sku if o else ""),
            "qty": (r.quantity if r else o.quantity) or 1}


def relink(loose):
    """Scans that matched nothing, linked to their Flipkart return (or order item) once it has synced in —
    exact codes, a query each. Returns the scans linked."""
    linked = []
    taken_r = set()
    taken_o = set()
    for s in loose:
        r, o = resolve([s.business_id], s.scanned_code) if clean_code(s.scanned_code) else (None, None)
        if not (r or o) or (r and r.pk in taken_r) or (not r and o.pk in taken_o):
            continue
        if r and ReturnScan.objects.filter(flipkart_return=r).exists():
            continue
        if not r and ReturnScan.objects.filter(flipkart_order=o).exists():
            continue
        if ReturnScan.objects.filter(pk=s.pk, return_delivery__isnull=True, flipkart_order__isnull=True,
                                     flipkart_return__isnull=True).update(**link_fields(r, o)):
            taken_r.add(r.pk) if r else taken_o.add(o.pk)
            linked.append(s)
    return linked


# ── What Flipkart says ────────────────────────────────────────────────────────

def courier(r, o=None):
    name = (r.courier if r else "") or (o.logistics_partner if o else "")
    return " ".join((name or "").split()) or "Flipkart"


def _order_kind(o):
    if o.order_item_status == "UNDELIVERED":
        return "courier"
    return "customer" if o.delivery_date else "courier"


def _order_state(o):
    """For an order item without a synced return: returned | on_the_way | not_a_return."""
    if o.order_item_status == RETURNED:
        return "returned"
    if o.order_item_status in ON_THE_WAY:
        return "on_the_way"
    return "not_a_return"


def state(r, o):
    return r.state if r else _order_state(o)


def where(r, o, day):
    """Where a parcel just received stands on Flipkart: on_list (delivered back that day) | earlier | in_transit
    | not_expected (closed: lost, do not expect, cancelled) — or, from the order alone, returned | on_the_way |
    not_a_return."""
    if not r:
        return _order_state(o)
    if r.state == "delivered":
        if r.completed_date == day or not r.completed_date:
            return "on_list"
        return "earlier" if r.completed_date < day else "later"
    if r.state in OPEN:
        return "in_transit"
    return "not_expected"


def due(r, day):
    if r.state == "out_for_delivery":
        return "out_for_delivery"
    if not r.promise_date:
        return "later"
    if r.promise_date < day:
        return "overdue"
    return "today" if r.promise_date == day else "later"


def _first_sku(sku):
    return (sku or "").split(",")[0].strip()


def photos(pairs):
    """{("r"|"o", pk): (photo, fallback)} for (return, order item) pairs: Flipkart's product photo of the return,
    else the parent SKU's; the fallback is the parent SKU's, for when Flipkart's doesn't load."""
    from .return_images import _norm, return_image_map
    keys = {}
    for r, o in pairs:
        obj = r or o
        if obj is None:
            continue
        keys[("r", r.pk) if r else ("o", o.pk)] = (r, SimpleNamespace(
            business_id=obj.business_id, sku=_first_sku(r.sku if r and r.sku else o.sku if o else "")))
    parents = return_image_map([k for _, k in keys.values()])
    out = {}
    for key, (r, k) in keys.items():
        parent = parents.get((k.business_id, _norm(k.sku))) if k.sku else None
        mine = fr.photo_of(r) if r else ""
        out[key] = (mine or parent, parent if mine else None)
    return out


def item(r, o, names, scan=None, bucket="pending", pics=None):
    """A Flipkart return (or order item) as a desk row — the same keys as a Meesho return's, platform "flipkart"."""
    from .return_desk import _damage
    st = state(r, o)
    if pics is None:
        pics = photos([(r, o)])
    pic = pics.get(("r", r.pk) if r else ("o", o.pk), (None, None))
    if r:
        sub = r.sub_reason if r.sub_reason and r.sub_reason != r.reason else ""
        reason = " — ".join(x for x in (r.reason, sub) if x)
        row = {"id": f"fkr-{r.pk}", "suborder_no": clean_code(r.order_item_id), "order_no": r.order_id,
               "awb": clean_code(r.tracking_id) or (clean_code(o.delivery_tracking_id) if o else ""),
               "sku": r.sku or (o.sku if o else ""), "title": r.title, "qty": r.quantity, "rto": r.rto,
               "return_id": r.return_id, "return_type": r.return_type,
               "flipkart_status": " · ".join(x for x in (r.status, r.shipment_status, r.closed_status) if x),
               "delivered_date": r.completed_date.isoformat() if r.completed_date else None,
               "expected_date": r.promise_date.isoformat() if r.promise_date else None,
               "return_date": r.approved_date.isoformat() if r.approved_date else None,
               "return_pk": r.pk, "claim_status": r.claim_status}
    else:
        sub = o.return_sub_reason if o.return_sub_reason and o.return_sub_reason != o.return_reason else ""
        reason = " — ".join(x for x in (o.return_reason, sub) if x)
        row = {"id": f"fk-{o.pk}", "suborder_no": clean_code(o.order_item_id), "order_no": o.order_id,
               "awb": clean_code(o.delivery_tracking_id), "sku": o.sku, "title": o.product_title, "qty": o.quantity,
               "rto": _order_kind(o) == "courier", "return_id": clean_code(o.return_id), "flipkart_status": o.order_item_status,
               "delivered_date": None, "expected_date": None,
               "return_date": o.return_approval_date.isoformat() if o.return_approval_date else None,
               "return_pk": None, "claim_status": None}
    biz = (r or o).business_id
    return {
        **row,
        "platform": "flipkart",
        "business_id": biz,
        "business_name": names.get(biz, ""),
        "courier": courier(r, o),
        "image_url": pic[0],
        "image_fallback_url": pic[1],
        "return_reason": reason,
        "flipkart": st,
        # As the Meesho rows' "meesho": delivered back, still in transit, or what else.
        "meesho": "delivered" if st in ("delivered", "returned") else "in_transit" if st in (*OPEN,) else st,
        "scan_id": scan.pk if scan else None,
        "received_day": scan.scan_day.isoformat() if scan else None,
        "received_at": scan.last_scanned_at.isoformat() if scan else None,
        "scan_count": scan.scan_count if scan else 0,
        "bucket": bucket,
        **_damage(scan),
    }


def is_flipkart(scan):
    return bool(scan.flipkart_return_id or scan.flipkart_order_id)


def scan_item(scan, names, bucket, pics=None):
    return item(scan.flipkart_return, scan.flipkart_order, names, scan, bucket, pics)


# ── The Flipkart tab of the desk ──────────────────────────────────────────────

DAMAGED_DAYS = 7
WHY = {"in_transit": "early", "earlier": "earlier", "later": "later", "not_expected": "flagged",
       "on_the_way": "early", "not_a_return": "flagged", "returned": "earlier"}


def _flipkart_scans(qs):
    """Scans of Flipkart's: linked to a Flipkart return / order item, or scanned on the Flipkart tab and not
    recognised yet."""
    return qs.filter(Q(flipkart_return__isnull=False) | Q(flipkart_order__isnull=False)
                     | Q(return_delivery__isnull=True, platform="flipkart"))


def _loose_row(s, names):
    from .return_desk import _damage
    return {"id": None, "platform": "flipkart", "scan_id": s.pk, "business_id": s.business_id,
            "business_name": names.get(s.business_id, ""), "suborder_no": s.scanned_code, "awb": s.scanned_code,
            "sku": "", "qty": 1, "courier": "Not recognised", "rto": False, "bucket": "scanned", "why": "unknown",
            "where": "unknown", "flipkart": "unknown", "received_day": s.scan_day.isoformat(),
            "received_at": s.last_scanned_at.isoformat(), "scan_count": s.scan_count, "image_url": None, **_damage(s)}


def scan_row(s, names, pics, bucket="scanned"):
    """A Flipkart scan as a row: its return (or order item) and where it stands against the day it was received."""
    if not is_flipkart(s):
        return {**_loose_row(s, names), "bucket": bucket}
    row = scan_item(s, names, bucket, pics)
    at = where(s.flipkart_return, s.flipkart_order, s.scan_day)
    row["where"] = at
    row["on_list"] = at == "on_list"
    row["why"] = None if at == "on_list" else WHY.get(at, "flagged")
    return row


def queue(ids, names, day, today):
    """The Flipkart tab of the returns desk for one day — the same shape as Meesho's (return_desk.return_scan_queue):

      items     returns Flipkart delivered back that day (completed_date) — received, or still to receive
      scanned   every Flipkart parcel received that day (and the ones scanned on this tab not recognised yet)
      extra     the day's scans not on its list: early (still on the way on Flipkart), from another day's list,
                flagged (lost / do not expect / no return on Flipkart), or not recognised
      upcoming  on the way / out for delivery, not received (out for delivery first)
      missing   delivered back in the MISSING_DAYS before, never received — raise with Flipkart
      damaged   damaged packets: the day's, and earlier ones not yet raised with the delivery boy
    """
    synced = set(FlipkartReturn.objects.filter(business_id__in=ids).values_list("business_id", flat=True).distinct())
    rets = FlipkartReturn.objects.filter(business_id__in=synced)

    day_list = list(rets.filter(state="delivered", completed_date=day).order_by("courier", "sku")[:2000])
    got = {s.flipkart_return_id: s for s in ReturnScan.objects.filter(flipkart_return__in=day_list)} if day_list else {}
    waiting = rets.exclude(return_scans__isnull=False)
    since_up = day - timedelta(days=UPCOMING_DAYS)
    upcoming = list(waiting.filter(state__in=OPEN).filter(Q(approved_date__gte=since_up) | Q(approved_date__isnull=True))
                    .order_by("promise_date")[:1000])
    upcoming.sort(key=lambda r: (DUE_ORDER[due(r, day)], r.promise_date or day, r.courier))
    missing = list(waiting.filter(state="delivered", completed_date__lt=day,
                                  completed_date__gte=day - timedelta(days=MISSING_DAYS)).order_by("-completed_date")[:1000])

    # A business whose returns aren't synced: from its orders.
    rest = [i for i in ids if i not in synced]
    o_up, o_miss = [], []
    if rest:
        base = FlipkartOrder.objects.filter(business_id__in=rest).exclude(return_scans__isnull=False)
        o_up = list(base.filter(order_item_status__in=ON_THE_WAY)
                    .filter(Q(return_approval_date__gte=since_up) | Q(return_approval_date__isnull=True, order_date__gte=since_up))
                    .order_by("-return_approval_date", "-order_date")[:1000])
        since = day - timedelta(days=MISSING_DAYS)
        o_miss = list(base.filter(order_item_status=RETURNED)
                      .filter(Q(return_approval_date__gte=since, return_approval_date__lte=day)
                              | Q(return_approval_date__isnull=True, order_date__gte=since - timedelta(days=15)))
                      .order_by("-return_approval_date", "-order_date")[:1000])

    day_scans = list(_flipkart_scans(ReturnScan.objects.filter(business_id__in=ids, scan_day=day))
                     .select_related("flipkart_order", "flipkart_return").order_by("-last_scanned_at"))
    damaged = list(_flipkart_scans(ReturnScan.objects.filter(business_id__in=ids, damaged=True))
                   .filter(Q(scan_day=day) | Q(reported_at__isnull=True, scan_day__gte=day - timedelta(days=DAMAGED_DAYS),
                                               scan_day__lte=day))
                   .select_related("flipkart_order", "flipkart_return").order_by("courier_name", "-last_scanned_at")[:300])

    pics = photos([(r, None) for r in day_list + upcoming[:LIST_LIMIT] + missing[:LIST_LIMIT]]
                  + [(None, o) for o in o_up[:LIST_LIMIT] + o_miss[:LIST_LIMIT]]
                  + [(s.flipkart_return, s.flipkart_order) for s in day_scans + damaged if is_flipkart(s)])

    items = [{**item(r, None, names, got.get(r.pk), "received" if r.pk in got else "pending", pics), "received_early": False}
             for r in day_list]
    for i in items:
        i["received_early"] = bool(i["received_day"] and i["delivered_date"] and i["received_day"] < i["delivered_date"])
    scanned = [scan_row(s, names, pics) for s in day_scans]
    extra = [{**r, "bucket": "extra"} for r in scanned if not r.get("on_list")]
    up_rows = ([{**item(r, None, names, None, "upcoming", pics), "due": due(r, day)} for r in upcoming[:LIST_LIMIT]]
               + [{**item(None, o, names, None, "upcoming", pics), "due": "later"} for o in o_up[:LIST_LIMIT]])
    miss_rows = ([item(r, None, names, None, "missing", pics) for r in missing[:LIST_LIMIT]]
                 + [item(None, o, names, None, "missing", pics) for o in o_miss[:LIST_LIMIT]])
    damaged_rows = [scan_row(s, names, pics, "damaged") for s in damaged]

    couriers = {}

    def tile(name):
        return couriers.setdefault(name.casefold(), {"courier": name, "expected": 0, "received": 0, "left": 0,
                                                     "scanned": 0, "scanned_rto": 0, "scanned_customer": 0})
    for i in items:
        t = tile(i["courier"])
        t["expected"] += 1
        t["received" if i["bucket"] == "received" else "left"] += 1
    for r in scanned:
        t = tile(r["courier"])
        t["scanned"] += 1
        if r.get("id"):
            t["scanned_rto" if r["rto"] else "scanned_customer"] += 1

    up_rto = sum(1 for r in upcoming if r.rto) + sum(1 for o in o_up if _order_kind(o) == "courier")
    n_up = len(upcoming) + len(o_up)
    summary = {
        "expected": len(items),
        "received": sum(1 for i in items if i["bucket"] == "received"),
        "left": sum(1 for i in items if i["bucket"] == "pending"),
        "rto": sum(1 for i in items if i["rto"]),
        "customer": sum(1 for i in items if not i["rto"]),
        "scanned": len(scanned),
        "scanned_rto": sum(1 for r in scanned if r.get("id") and r["rto"]),
        "scanned_customer": sum(1 for r in scanned if r.get("id") and not r["rto"]),
        "scanned_unknown": sum(1 for r in scanned if not r.get("id")),
        "on_list": sum(1 for r in scanned if r.get("on_list")),
        "not_on_list": len(extra),
        "early": sum(1 for r in extra if r.get("why") == "early"),
        "flagged": sum(1 for r in extra if r.get("why") == "flagged"),
        "upcoming": n_up,
        "upcoming_rto": up_rto,
        "upcoming_customer": n_up - up_rto,
        "out_for_delivery": sum(1 for r in upcoming if r.state == "out_for_delivery"),
        "upcoming_due": sum(1 for r in upcoming if due(r, day) != "later"),
        "missing": len(missing) + len(o_miss),
        "damaged": len(damaged_rows),
        "damaged_unreported": sum(1 for d in damaged_rows if not d.get("reported_at")),
        "by_courier": sorted(couriers.values(), key=lambda c: (-(c["scanned"] + c["expected"]), c["courier"])),
    }
    dates = set(FlipkartReturn.objects.filter(business_id__in=ids, state="delivered", completed_date__lte=today)
                .values_list("completed_date", flat=True).distinct().order_by("-completed_date")[:14])
    dates |= {today, today - timedelta(days=1)}
    accounts = [{"business_id": a.business_id, "business": names.get(a.business_id, ""), "status": a.status,
                 "synced_at": a.returns_synced_at.isoformat() if a.returns_synced_at else None, "message": a.returns_message}
                for a in FlipkartSellerAccount.objects.filter(business_id__in=ids).order_by("business_id")]
    return {"platform": "flipkart", "summary": summary, "items": items, "scanned": scanned, "extra": extra,
            "upcoming": up_rows, "missing": miss_rows, "damaged": damaged_rows, "verified": [], "delivered": [],
            "dates": [d.isoformat() for d in sorted((d for d in dates if d), reverse=True)],
            "flipkart_accounts": accounts, "synced_businesses": sorted(synced)}
