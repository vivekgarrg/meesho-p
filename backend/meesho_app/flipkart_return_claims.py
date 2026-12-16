"""
Returns & Claims, Flipkart's side — the same page and the same claim steps as Meesho's returns (ReturnDelivery,
views.return_deliveries_list / _lookup / _detail), over Flipkart's returns synced from Seller Hub (FlipkartReturn,
flipkart_returns.py).

A Flipkart return is shown with the keys a Meesho return has (sub-order = order item id, AWB = the return's
tracking id, came back = completed_date…) plus its own (return id, Flipkart's status, the delivery-proof photos),
so the page reads both alike. Its claim window is Flipkart's (FlipkartReturn.CLAIM_WINDOW_DAYS from the day it
came back). Claim work is the app's own — the sync never writes it.

  ?platform=flipkart on returns/ and returns/lookup/   the list / a scanned code, Flipkart's
  returns/flipkart/<pk>/                               one return: read it, or save the claim work on it
"""

from datetime import timedelta

from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.exceptions import NotFound, PermissionDenied
from rest_framework.response import Response

from . import flipkart_return_desk as desk
from . import flipkart_returns as fr
from .models import FlipkartOrder, FlipkartReturn, ReturnDelivery, ReturnScan
from .permissions import accessible_businesses, get_authorized_business

M = ReturnDelivery
DECIDED = (M.CLAIM_RAISED, M.CLAIM_APPROVED, M.CLAIM_REJECTED)
# Where a return is, in Meesho's stages (the page's filters and banners read those).
STAGE = {"on_the_way": M.STAGE_IN_TRANSIT, "out_for_delivery": M.STAGE_IN_TRANSIT, "delivered": M.STAGE_DELIVERED,
         "lost": M.STAGE_LOST, "not_expected": M.STAGE_DISPOSED, "cancelled": M.STAGE_DISPOSED}
STATE_TEXT = {"on_the_way": "On the way back", "out_for_delivery": "Out for delivery", "delivered": "Delivered back",
              "lost": "Lost (Flipkart)", "not_expected": "Do not expect", "cancelled": "Return cancelled"}
MIN_PARTIAL = 6


def _iso(d):
    return d.isoformat() if d else None


def serialize(r, pics=None, names=None, scans=None):
    """A FlipkartReturn as Returns & Claims shows a return."""
    pics = pics if pics is not None else desk.photos([(r, None)])
    pic = pics.get(("r", r.pk), (None, None))
    scan = (scans or {}).get(r.pk) if scans is not None else ReturnScan.objects.filter(flipkart_return=r).first()
    sub = r.sub_reason if r.sub_reason and r.sub_reason != r.reason else ""
    track = desk.clean_code(r.tracking_id)
    return {
        "id": r.pk,
        "platform": "flipkart",
        "business": r.business_id,
        "business_name": (names or {}).get(r.business_id) or r.business.name,
        "return_id": r.return_id,
        "suborder_no": desk.clean_code(r.order_item_id),
        "order_item_ids": r.order_item_ids,
        "order_no": desk.clean_code(r.order_id),
        "awb_number": track,
        "courier_partner": desk.courier(r),
        "tracking_link": f"https://www.ekartlogistics.com/shipmenttrack/{track}" if track and "ekart" in (r.courier or "").lower() else "",
        "sku": r.sku,
        "product_name": r.title,
        "qty": r.quantity,
        "items": r.items or [],
        "type_of_return": "Courier Return (RTO)" if r.rto else "Customer Return",
        "sub_type": r.return_type,
        "return_reason": r.reason,
        "detailed_return_reason": sub,
        "return_created_date": _iso(r.approved_date or r.requested_date),
        "requested_date": _iso(r.requested_date),
        "picked_up_date": _iso(r.picked_up_date),
        "out_for_delivery_date": _iso(r.out_for_delivery_date),
        "delivered_date": _iso(r.completed_date),
        "expected_delivery_date": _iso(r.promise_date),
        "dispatch_date": None,
        "stage": STAGE.get(r.state, M.STAGE_IN_TRANSIT),
        "flipkart_state": r.state,
        "transit_status": STATE_TEXT.get(r.state, r.state),
        "flipkart_status": " · ".join(x for x in (r.status, r.shipment_status, r.closed_status, r.status_text) if x),
        "image_url": pic[0],
        "image_fallback_url": pic[1],
        "proof_images": fr.proof_images(r),
        "claim_status": r.claim_status,
        "claim_marked_at": r.claim_marked_at,
        "claim_raised_at": r.claim_raised_at,
        "claim_amount": f"{r.claim_amount:.2f}" if r.claim_amount is not None else None,
        "claim_reference": r.claim_reference,
        "claim_notes": r.claim_notes,
        "verify_result": r.verify_result,
        "verified_at": r.verified_at,
        "packet_id": r.packet_id,
        "packet_check": r.packet_check,
        "packet_matched_against": r.packet_matched_against,
        "packet_scanned_at": r.packet_scanned_at,
        "claim_deadline": _iso(r.claim_deadline),
        "days_left": r.days_left(),
        "day_of_window": r.day_of_window(),
        "claim_urgency": r.claim_urgency(),
        "claim_window_days": r.CLAIM_WINDOW_DAYS,
        "received_at": scan.last_scanned_at if scan else None,
        "received_damaged": bool(scan and scan.damaged),
        "damage_note": scan.damage_note if scan else "",
        "synced_at": r.synced_at,
        "updated_at": r.updated_at,
    }


def serialize_many(rows):
    rows = list(rows)
    pics = desk.photos([(r, None) for r in rows])
    scans = {s.flipkart_return_id: s for s in ReturnScan.objects.filter(flipkart_return__in=rows)} if rows else {}
    return [serialize(r, pics, scans=scans) for r in rows]


# ── The list ──────────────────────────────────────────────────────────────────

def _stats(business):
    """As views._return_claim_stats, over the business's Flipkart returns."""
    base = FlipkartReturn.objects.filter(business=business)
    today = timezone.localdate()
    window, warn = FlipkartReturn.CLAIM_WINDOW_DAYS, FlipkartReturn.WARN_FROM_DAY
    open_ = Q(state__in=desk.OPEN)
    by_status = {row["claim_status"]: row["n"] for row in
                 base.exclude(open_ & Q(claim_status=M.CLAIM_UNREVIEWED)).values("claim_status").annotate(n=Count("id"))}
    last_day_on = today - timedelta(days=window)
    warn_start_on = today - timedelta(days=window - 1)
    warn_end_on = today - timedelta(days=warn)

    def count(statuses, **f):
        return base.filter(claim_status__in=statuses, **f).count()
    stats = {
        "total": base.count(),
        "unreviewed": by_status.get(M.CLAIM_UNREVIEWED, 0),
        "claim_required": by_status.get(M.CLAIM_REQUIRED, 0),
        "not_required": by_status.get(M.CLAIM_NOT_REQUIRED, 0),
        "claim_raised": sum(by_status.get(s, 0) for s in DECIDED),
        "expiring": count((M.CLAIM_REQUIRED,), completed_date__gte=warn_start_on, completed_date__lte=warn_end_on),
        "last_day": count((M.CLAIM_REQUIRED,), completed_date=last_day_on),
        "expired": count((M.CLAIM_REQUIRED,), completed_date__lt=last_day_on),
        "unreviewed_expiring": count((M.CLAIM_UNREVIEWED,), completed_date__lte=warn_end_on),
        "open_total": base.filter(claim_status__in=M.OPEN_CLAIM_STATUSES).count(),
        "in_transit": base.filter(open_).count(),
    }
    stats["needs_attention"] = stats["expiring"] + stats["last_day"]
    return stats


def list_response(request, business):
    """views.return_deliveries_list for ?platform=flipkart — the same filters and answer."""
    g = request.GET
    qs = FlipkartReturn.objects.filter(business=business).select_related("business")
    stage = g.get("stage", "").strip().upper()
    if stage == M.STAGE_IN_TRANSIT:
        qs = qs.filter(state__in=desk.OPEN)
    else:
        # The period is on the day it came back; a return still on its way has none, and shows under In transit.
        if g.get("date_from", "").strip():
            qs = qs.filter(completed_date__gte=g["date_from"].strip())
        if g.get("date_to", "").strip():
            qs = qs.filter(completed_date__lte=g["date_to"].strip())
        if stage == M.STAGE_DELIVERED:
            qs = qs.filter(state="delivered")
    q = g.get("q", "").strip()
    if q:
        bare = desk.clean_code(q)
        qs = qs.filter(Q(return_id__icontains=bare) | Q(order_id__icontains=bare) | Q(order_item_ids__icontains=bare)
                       | Q(tracking_id__icontains=bare) | Q(packet_id__icontains=bare) | Q(sku__icontains=q)
                       | Q(title__icontains=q))
    cs = g.get("claim_status", "").strip().upper()
    if cs == "OPEN":
        qs = qs.filter(claim_status__in=M.OPEN_CLAIM_STATUSES)
    elif cs:
        qs = qs.filter(claim_status=cs)
    kind = g.get("type", "").strip().lower()
    if kind in ("customer", "rto"):
        qs = qs.filter(rto=kind == "rto")
    urgency = g.get("urgency", "").strip().lower()
    today = timezone.localdate()
    window, warn = FlipkartReturn.CLAIM_WINDOW_DAYS, FlipkartReturn.WARN_FROM_DAY
    if urgency == "attention":
        qs = qs.filter(claim_status__in=M.OPEN_CLAIM_STATUSES, completed_date__gte=today - timedelta(days=window),
                       completed_date__lte=today - timedelta(days=warn))
    elif urgency == "expired":
        qs = qs.filter(claim_status__in=M.OPEN_CLAIM_STATUSES, completed_date__lt=today - timedelta(days=window))
    elif urgency == "unreviewed":
        qs = qs.filter(claim_status=M.CLAIM_UNREVIEWED).exclude(state__in=desk.OPEN)
    qs = qs.order_by("-completed_date", "-approved_date", "-id")
    total = qs.count()
    try:
        page = max(1, int(g.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        size = min(200, max(1, int(g.get("page_size", 50))))
    except (TypeError, ValueError):
        size = 50
    rows = list(qs[(page - 1) * size:page * size])
    return Response({"platform": "flipkart", "total": total, "page": page, "page_size": size,
                     "results": serialize_many(rows), "stats": _stats(business),
                     "claim_window_days": window})


# ── A scanned code ────────────────────────────────────────────────────────────

def search(business_id, code):
    """The Flipkart returns a scanned / typed code belongs to — most specific first. ([rows], matched_by)."""
    base = FlipkartReturn.objects.filter(business_id=business_id).select_related("business")
    want = desk.variants(code)
    for field, by in (("tracking_id__in", "awb"), ("packet_id__in", "packet"), ("return_id__in", "return"),
                      ("order_item_id__in", "suborder"), ("order_id__in", "order")):
        rows = list(base.filter(**{field: want}).order_by("-approved_date")[:10])
        if rows:
            return rows, by
    bare = desk.clean_code(code)
    # The forward AWB (an RTO comes back under the one it went out on), from the order.
    items = list(FlipkartOrder.objects.filter(business_id=business_id, delivery_tracking_id__in=want)
                 .values_list("order_item_id", flat=True)[:5])
    if items:
        wanted = set().union(*(desk.variants(i) for i in items))
        rows = list(base.filter(order_item_id__in=wanted).order_by("-approved_date")[:10])
        if rows:
            return rows, "awb"
    if len(bare) >= MIN_PARTIAL:
        rows = list(base.filter(Q(tracking_id__icontains=bare) | Q(order_item_ids__icontains=bare)
                                | Q(order_id__icontains=bare) | Q(return_id__icontains=bare)).order_by("-approved_date")[:10])
        if rows:
            return rows, "partial"
    return [], None


def lookup(request, business, code):
    """The Flipkart returns a code belongs to, in the business on screen first, then the user's others. None
    when none matches — else what views.return_delivery_lookup answers."""
    owner = business
    rows, by = search(business.pk, code)
    if not rows:
        for b in accessible_businesses(request, include=business):
            if b.pk != business.pk:
                rows, by = search(b.pk, code)
                if rows:
                    owner = b
                    break
    if not rows:
        return None
    return {"found": True, "platform": "flipkart", "scanned": code, "matched_by": by, "match_count": len(rows),
            "cross_business": owner.pk != business.pk, "business_id": owner.pk, "business_name": owner.name,
            "matches": [{**m, "order_context": _context(r)} for r, m in zip(rows, serialize_many(rows))]}


def _context(r):
    """What we shipped for it (the order item), to check the parcel in hand against."""
    o = desk._order_for(r)
    if not o:
        return {"label": None, "payments": None}
    return {"label": {"sku": o.sku, "qty": o.quantity, "courier_name": o.logistics_partner,
                      "awb_number": desk.clean_code(o.delivery_tracking_id), "order_date": o.order_date},
            "payments": None}


# ── One return ────────────────────────────────────────────────────────────────

def _check_packet(r, scanned):
    """As views._check_packet: the packet id on the parcel against the return's tracking id, the forward AWB,
    the order item ids, the order id and the return id — loose (alphanumerics, either containing the other)."""
    def norm(v):
        return "".join(ch for ch in str(v or "").upper() if ch.isalnum())
    s = norm(desk.clean_code(scanned))
    if not s:
        return M.PACKET_UNKNOWN, ""
    o = desk._order_for(r)
    cands = [desk.clean_code(r.tracking_id), desk.clean_code(o.delivery_tracking_id) if o else None,
             *[desk.clean_code(x) for x in (r.order_item_ids or "").split(",")], desk.clean_code(r.order_id),
             desk.clean_code(r.return_id)]
    for c in cands:
        n = norm(c)
        if n and (s == n or s in n or n in s):
            return M.PACKET_MATCH, str(c)
    if not any(norm(c) for c in cands):
        return M.PACKET_UNKNOWN, ""
    return M.PACKET_MISMATCH, str(next(c for c in cands if norm(c)))


@api_view(["GET", "PATCH"])
def flipkart_return_detail(request, business_id, pk):
    """One Flipkart return — read it, or save the claim / check / packet work on it (as return_delivery_detail:
    in whichever of the user's businesses owns it)."""
    from . import views
    selected = get_authorized_business(request, business_id)
    business, r = selected, FlipkartReturn.objects.filter(pk=pk, business=selected).first()
    if r is None:
        owner = FlipkartReturn.objects.filter(pk=pk).values_list("business_id", flat=True).first()
        if owner and any(b.pk == owner for b in accessible_businesses(request, include=selected)):
            try:
                business = get_authorized_business(request, owner)
                r = FlipkartReturn.objects.get(pk=pk, business=business)
            except (NotFound, PermissionDenied):
                r = None
    if r is None:
        return Response({"error": "Return not found."}, status=status.HTTP_404_NOT_FOUND)
    if request.method == "PATCH":
        payload = request.data if isinstance(request.data, dict) else {}
        unknown = set(payload) - views._CLAIM_WRITABLE
        if unknown:
            return Response({"error": f"Not editable: {', '.join(sorted(unknown))}"}, status=status.HTTP_400_BAD_REQUEST)
        bad = views.apply_claim_patch(r, payload, lambda scanned: _check_packet(r, scanned))
        if bad:
            return bad
        # Only the claim work — a sync running at the same moment keeps its own fields.
        r.save(update_fields=["claim_status", "claim_marked_at", "claim_raised_at", "claim_amount", "claim_reference",
                              "claim_notes", "verify_result", "verified_at", "packet_id", "packet_check",
                              "packet_matched_against", "packet_scanned_at", "updated_at"])
    data = serialize(r)
    data["order_context"] = _context(r)
    if r.packet_id:
        data["packet_duplicate_of"] = list(FlipkartReturn.objects.filter(business=business, packet_id__iexact=r.packet_id)
                                           .exclude(pk=r.pk).values_list("order_item_id", flat=True)[:5])
    return Response(data)
