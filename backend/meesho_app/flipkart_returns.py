"""
Flipkart's returns, from Seller Hub's Returns page — returns_getReturnsV2 (/napi/graphql), the query the page
sends (copied from flipkart-api.py, never committed) — into FlipkartReturn, one row per return.

Each return carries the parcel coming back: its tracking id (the reverse AWB — an RTO comes back under the
one it went out on) and courier, what's in it and why, and its dates up to completed (delivered back to us).
Its state, for Return Scan:

  on_the_way         requested / approved / picked up — coming
  out_for_delivery   out for delivery to us
  delivered          completed: delivered back to us — the day's list to receive (completed_date)
  lost / not_expected / cancelled
                     closed without coming (lost, do-not-expect, seller-rejected, cancelled)

Read for every connected account by the 10-minute refresh (flipkart_seller.refresh_all) every EVERY, over
the last DAYS of approved returns, page by page — and by hand (Return Scan → Sync Flipkart returns).
"""

import re
from datetime import timedelta

from django.utils import timezone

from . import flipkart_seller as fs
from .flipkart_sync import _day
from .models import FlipkartReturn

OP = "returns_getReturnsV2"
EVERY = timedelta(minutes=30)
DAYS = 90
PAGE = 50
MAX_PAGES = 60
STATUSES = ["created", "completed"]

QUERY = 'query returns_getReturnsV2($filter: FiltersV2, $pagination: Pagination, $sort: [SortParams], $attributes_required: [String]) {\n  response: returns_getReturnsV2(\n    filter: $filter\n    pagination: $pagination\n    sort: $sort\n    attributes_required: $attributes_required\n  ) {\n    count\n    timeStamp\n    return_item_list {\n      tracking_id {\n        trackingId\n        isLarge\n        venderName\n        __typename\n      }\n      order_id {\n        orderId\n        orderItemIds\n        __typename\n      }\n      product {\n        order_item_id\n        reason\n        sub_reason\n        title\n        fsn\n        quantity\n        sku\n        product_image\n        selling_price\n        listing_id\n        order_id\n        __typename\n      }\n      return_type {\n        returnType\n        returnId\n        __typename\n      }\n      return_tags {\n        isLarge\n        __typename\n      }\n      completed_date\n      return_approved_on\n      return_status {\n        status\n        shipmentStatus\n        __typename\n      }\n      closed_status {\n        shipmentStatus\n        action\n        __typename\n      }\n      mark_DNE\n      mark_rejected {\n        rejectedOn\n        sellerRejectedOn\n        __typename\n      }\n      cancelled_on\n      isAttachedOrder\n      data {\n        action\n        tracking_id\n        transit_type\n        is_rto_before_pickup\n        order_items {\n          order_item_id\n          reason\n          sub_reason\n          title\n          fsn\n          quantity\n          sku\n          product_image\n          selling_price\n          listing_id\n          order_id\n          __typename\n        }\n        oms_status_histories {\n          order_date\n          delivery_date\n          created_date\n          service_requested_date\n          requested_date\n          approved_date\n          completed_date\n          updated_date\n          __typename\n        }\n        order_id\n        return_id\n        return_type\n        is_mps\n        is_large\n        open_box_delivery\n        open_box_delivery_status\n        shipment_type\n        service_profile\n        completed_date\n        requested_date\n        created_date\n        approved_date\n        pickup_by_date\n        picked_up_date\n        out_for_delivery_date\n        shipment_status\n        status\n        location_id\n        flyer_id_details {\n          forward_flyer_id\n          return_flyer_id\n          flyer_id_match\n          actual_flyer\n          captured_flyer\n          status\n          __typename\n        }\n        context {\n          obd_details {\n            open_box_delivery\n            remarks\n            image_links\n            status\n            __typename\n          }\n          shipment_delivery_proof {\n            otc\n            time\n            __typename\n          }\n          bag_metadata {\n            bag_tracking_id\n            __typename\n          }\n          __typename\n        }\n        promise_date\n        is_promise_date_breached\n        return_status_text\n        undelivered_attempt_count\n        __typename\n      }\n      __typename\n    }\n    __typename\n  }\n}'


def _s(v):
    return "" if v in (None, "null") else str(v).strip()


def _bare(v):
    """An id without an export prefix ("OI:", "DTr:", "R:")."""
    v = _s(v)
    m = re.match(r"^(OI|DTr|R):\s*(.+)$", v, re.I)
    return m.group(2) if m else v


def _sku(v):
    """A SKU as the SKU tables keep it: without the quotes and "SKU:" prefix Seller Hub wraps it in."""
    v = _s(v).strip('"').strip()
    return v[4:].strip() if v.upper().startswith("SKU:") else v


IMAGE_SIZE = "416"


def image(url):
    """A product photo Seller Hub gives, as a link that loads: its size placeholders ({@width}, {@height},
    {@quality}) filled in, "//…" made https. "" when it isn't a web link."""
    url = _s(url)
    if not url:
        return ""
    url = (url.replace("{@width}", IMAGE_SIZE).replace("{@height}", IMAGE_SIZE).replace("{@quality}", "70"))
    if url.startswith("//"):
        url = "https:" + url
    elif url.startswith("http://"):
        url = "https://" + url[7:]
    if not url.startswith("https://") or "{" in url or len(url) > 500:
        return ""
    return url


def photo_of(r):
    """A FlipkartReturn's product photo — as synced, else read again from what Seller Hub sent (rows synced
    before the placeholders were filled in)."""
    if r.image_url:
        return image(r.image_url)
    raw = r.raw if isinstance(r.raw, dict) else {}
    data = raw.get("data") or {}
    for i in [raw.get("product") or {}, *(data.get("order_items") or [])]:
        if isinstance(i, dict) and image(i.get("product_image")):
            return image(i.get("product_image"))
    return ""


def proof_images(r):
    """The open-box / delivery proof photos Flipkart keeps for the return, if any."""
    raw = r.raw if isinstance(r.raw, dict) else {}
    ctx = ((raw.get("data") or {}).get("context") or {})
    links = ((ctx.get("obd_details") or {}).get("image_links")) if isinstance(ctx, dict) else None
    if isinstance(links, str):
        links = [x for x in re.split(r"[\s,]+", links) if x]
    return [u for u in (image(x) for x in (links or []) if isinstance(x, str)) if u][:8]


def state_of(row):
    """on_the_way | out_for_delivery | delivered | lost | not_expected | cancelled — from every status Flipkart gives."""
    text = " ".join(_s(x) for x in (row.get("status"), row.get("shipment_status"), row.get("closed_status"),
                                     row.get("closed_action"), row.get("status_text"))).lower().replace("_", " ")
    if row.get("cancelled") or "cancel" in text:
        return "cancelled"
    if "lost" in text:
        return "lost"
    if row.get("dne") or row.get("rejected") or re.search(r"do ?not ?expect|\bdne\b|reject", text):
        return "not_expected"
    if row.get("completed_date") or (re.search(r"\bdelivered\b|\bcompleted?\b", text)
                                     and not re.search(r"undeliver|out ?for ?delivery|not delivered", text)):
        return "delivered"
    if row.get("out_for_delivery_date") or re.search(r"out ?for ?delivery", text):
        return "out_for_delivery"
    return "on_the_way"


def parse(item):
    """One return_item_list entry → FlipkartReturn's fields (without business / synced_at). None without a return id."""
    data = item.get("data") or {}
    rtype = item.get("return_type") or {}
    rid = _bare(rtype.get("returnId") or data.get("return_id"))
    if not rid:
        return None
    track = item.get("tracking_id") or {}
    rstat = item.get("return_status") or {}
    closed = item.get("closed_status") or {}
    rejected = item.get("mark_rejected") or {}
    items = data.get("order_items") or ([item["product"]] if item.get("product") else [])
    items = [i for i in items if isinstance(i, dict)]
    first = items[0] if items else {}
    oid = item.get("order_id") or {}
    hist = (data.get("oms_status_histories") or {}) if isinstance(data.get("oms_status_histories"), dict) else {}
    rt = _s(rtype.get("returnType") or data.get("return_type"))
    transit = _s(data.get("transit_type"))
    row = {
        "return_id": rid,
        "order_id": _bare(oid.get("orderId") or data.get("order_id") or first.get("order_id")),
        "order_item_id": _bare(first.get("order_item_id")),
        "order_item_ids": ",".join(_bare(i.get("order_item_id")) for i in items if i.get("order_item_id"))[:500],
        "tracking_id": _bare(track.get("trackingId") or data.get("tracking_id")),
        "courier": _s(track.get("venderName"))[:100],
        "return_type": rt[:60],
        "rto": bool(re.search(r"courier|rto|logistic", f"{rt} {transit}", re.I) or data.get("is_rto_before_pickup")),
        "status": _s(rstat.get("status") or data.get("status"))[:60],
        "shipment_status": _s(rstat.get("shipmentStatus") or data.get("shipment_status"))[:60],
        "closed_status": _s(closed.get("shipmentStatus"))[:60],
        "status_text": _s(data.get("return_status_text"))[:200],
        "sku": ", ".join(dict.fromkeys(_sku(i.get("sku")) for i in items if _sku(i.get("sku"))))[:300],
        "title": _s(first.get("title"))[:500],
        "quantity": sum(int(i.get("quantity") or 1) for i in items) or 1,
        "reason": _s(first.get("reason"))[:255],
        "sub_reason": _s(first.get("sub_reason"))[:255],
        "image_url": next((image(i.get("product_image")) for i in items if image(i.get("product_image"))), ""),
        "items": [{k: i.get(k) for k in ("order_item_id", "sku", "title", "quantity", "reason", "sub_reason", "fsn")} for i in items],
        "requested_date": _day(data.get("requested_date") or hist.get("requested_date")),
        "approved_date": _day(item.get("return_approved_on") or data.get("approved_date") or hist.get("approved_date")),
        "picked_up_date": _day(data.get("picked_up_date")),
        "out_for_delivery_date": _day(data.get("out_for_delivery_date")),
        "completed_date": _day(item.get("completed_date") or data.get("completed_date") or hist.get("completed_date")),
        "promise_date": _day(data.get("promise_date")),
        "raw": item,
    }
    row["state"] = state_of({**row, "closed_action": closed.get("action"), "cancelled": item.get("cancelled_on"),
                             "dne": item.get("mark_DNE") in (True, "true", "True"),
                             "rejected": bool(rejected.get("rejectedOn") or rejected.get("sellerRejectedOn"))})
    return row


def _variables(account, start, end, page):
    return {"filter": {"seller_id": account.seller_id, "return_status": STATUSES, "shipment_types": ["NORMAL"],
                       "location_ids": [account.location_id] if account.location_id else [],
                       "approved": {"from_date": start.isoformat(), "to_date": end.isoformat()}},
            "pagination": {"starting_page": str(page), "page_size": str(PAGE)},
            "sort": [{"field": "approved_date", "order": "desc"}],
            "attributes_required": ATTRIBUTES}


ATTRIBUTES = ["shipment.tracking_id", "seller_id", "action", "location_id", "marketplace", "marketplace_domain",
              "marketplace_context", "status", "shipment.status", "shipment.promised_delivery_by",
              "shipment.return_transit_type", "return_id", "type", "shipment.is_mps", "is_large",
              "open_box_delivery", "open_box_delivery_status", "shipment.type", "service_profile",
              "oms_status_histories.completed", "requested_date", "oms_status_histories.created",
              "oms_status_histories.approved", "pickup_by_date", "picked_up_date", "out_for_delivery_date",
              "order_items.order_id", "order_items.order_item_id", "order_items.sub_reason", "order_items.title",
              "order_items.fsn", "order_items.sku", "order_items.product_image", "order_items.reason",
              "order_items.quantity", "shipment.delivery_breach", "shipment.id", "shipment.forward_flyer_id",
              "shipment.return_flyer_id", "shipment.flyer_id_match", "context.bag_metadata.bag_tracking_id",
              "context.flyer_details.captured_flyer", "context.flyer_details.actual_flyer",
              "context.flyer_details.status", "context.obd_details.open_box_delivery", "context.obd_details.status",
              "context.obd_details.image_links", "context.obd_details.remarks",
              "context.shipment_delivery_proof.otc", "context.shipment_delivery_proof.time",
              "shipment.undelivered_attempt_count"]


def sync(account, days=DAYS, s=None):
    """Read the account's returns approved in the last `days` and keep them. {"returns": n, "new": n, "pages": n}."""
    if not account.seller_id:
        raise fs.FlipkartError("The seller id isn't known yet — log in again.")
    s = s or fs._load(account, fs._http())
    end = timezone.localdate()
    start = end - timedelta(days=days)
    now = timezone.now()
    seen = new = 0
    page = 1
    total = None
    while page <= MAX_PAGES:
        data = fs.graphql(account, OP, _variables(account, start, end, page), QUERY, s=s)
        resp = data.get("response") or {}
        if total is None:
            try:
                total = int(resp.get("count") or 0)
            except (TypeError, ValueError):
                total = 0
        batch = [x for x in (resp.get("return_item_list") or []) if isinstance(x, dict)]
        for item in batch:
            row = parse(item)
            if not row:
                continue
            _, created = FlipkartReturn.objects.update_or_create(
                business_id=account.business_id, return_id=row.pop("return_id"), defaults={**row, "synced_at": now})
            seen += 1
            new += created
        if len(batch) < PAGE or (total and page * PAGE >= total):
            break
        page += 1
    return {"returns": seen, "new": new, "pages": page, "total": total or seen}


def sync_account(account, days=DAYS):
    """sync, with the outcome kept on the account (Return Scan shows it). Never raises."""
    try:
        out = sync(account, days=days)
        msg = f"{out['returns']} returns read ({out['new']} new)"
    except fs.FlipkartError as e:
        out, msg = {"error": str(e)}, f"Couldn't read the returns: {e}"
        if e.expired:
            msg = "Flipkart is logged out — log in again on Flipkart Seller Hub."
    except Exception as e:                       # noqa: BLE001 — a refresh never stops on the returns
        out, msg = {"error": e.__class__.__name__}, f"Couldn't read the returns ({e.__class__.__name__})."
    fs.A.objects.filter(pk=account.pk).update(returns_synced_at=timezone.now(), returns_message=msg[:300])
    return out


def due(account, now=None):
    return account.returns_synced_at is None or (now or timezone.now()) - account.returns_synced_at >= EVERY
