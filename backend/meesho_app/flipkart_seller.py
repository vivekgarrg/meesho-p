"""
Flipkart Seller Hub, connected: a business's Seller Hub login held on the
server (encrypted, never handed to a browser), so the app can read its panel —
and, as each request is added, act on it the way the Meesho automation does.

Connecting (Seller Hub asks for an OTP at every login, so a person does it):

  1. POST flipkart-seller/connect/ {username, password}
       GET  /getStateDetails?username=…   (how this account logs in)
       POST /login {authName: "flipkart", username, password, userNameType}
       → Flipkart sends an OTP to the phone. The half-made session is kept.
  2. POST flipkart-seller/otp/ {otp}
       POST /verifyOtp {otp}  → the session cookies (connect.sid, sellerId, is_login, at / rt)

Every read after that goes to Seller Hub's graphql (/napi/graphql) with the
session's cookies, its CSRF token (the XyZ7… cookie, sent back as
fk-csrf-token) and the pickup location (x-location-id). Cookies Flipkart
renews on a response are saved again, and a refresh every 10 minutes (the
flipkart_refresh command, from the sync's schedule) checks the session and
keeps it alive (the panel opened hourly to renew its tokens). A logout is
checked twice before it's believed. When Flipkart has ended it, the app logs
in again by itself (relogin): straight in when Flipkart allows, else the OTP
is sent — and sent again while nobody enters it — and a banner across the app
asks for it.

Nothing here changes anything on Flipkart: the login, and reads.
"""

import json
import os
from datetime import timedelta
import re

import requests
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import FlipkartSellerAccount

BASE = os.environ.get("FLIPKART_SELLER_BASE_URL", "https://seller.flipkart.com").rstrip("/")
USER_AGENT = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36")
CSRF_COOKIE = "XyZ7pQ9rS2T1uV8wA3bC6dE4fG0h"
TIMEOUT = 25
A = FlipkartSellerAccount

# The dashboard reads (as Seller Hub's home page sends them).
QUERIES = {
    "sales": ("GetBusinessSummarySalesUnits",
              {"fields": ["gross_units", "gross_gmv"], "time_interval": ["today", "yesterday"]},
              "query GetBusinessSummarySalesUnits($fields: [String!]!, $time_interval: [String!]!) {\n"
              "  getBusinessSummarySalesUnitsData(fields: $fields, time_interval: $time_interval) {\n    result\n    __typename\n  }\n}"),
    "impressions": ("GetBusinessSummaryImpressions",
                    {"time_interval": ["impressions_latest", "impressions_prev"]},
                    "query GetBusinessSummaryImpressions($time_interval: [String!]!) {\n"
                    "  getBusinessSummaryImpressionsData(time_interval: $time_interval) {\n    result\n    __typename\n  }\n}"),
    "out_of_stock": ("Selection_getStockWidget",
                     {"filter_by": [{"filter_type": "TEXT_MATCH", "field_name": "stock", "values": ["0"]}]},
                     "query Selection_getStockWidget($filter_by: [GetStockWidgetFilters!]) {\n"
                     "  getStockWidget(filter_by: $filter_by) {\n    aggregations {\n      aggregation_name\n      value\n"
                     "      buckets {\n        key\n        aggregation_count\n        __typename\n      }\n      __typename\n    }\n"
                     "    __typename\n  }\n}"),
}


# The pickup OTC(s) of a location (Seller Hub's "Get OTC" on Active Orders): the code the courier asks for.
OTC_QUERY = ("query sfs_getOTC($locationId: String, $flow: String) {\n  sfs_getOTC(locationId: $locationId, flow: $flow) {\n"
             "    location_id\n    otc_details {\n      type\n      otc\n      flow\n      __typename\n    }\n"
             "    has_error\n    error_code\n    __typename\n  }\n}")


# ── Orders (Seller Hub's Forward Orders page, read through /orchestrator/graphql) ──────────
ORCH = "/orchestrator/graphql?"
# The tabs read in full (up to ORDER_PAGES pages each); Completed is only counted.
ORDER_TABS = ("pendingToAccept", "pendingToPack", "pendingToDispatch", "inTransit", "pendingService")
ORDER_PAGE, ORDER_PAGES = 100, 10
COUNT_QUERY = (
    "query GetStateCount($input: FetchShipmentCountRequestInput) {\n"
    "  shipmentStatesCountAndBreakdown(input: $input) {\n    shipmentStatesCountMetrics {\n"
    "      shipmentStatesCount {\n        pendingToAccept\n        pendingToPack\n        pendingLabel\n"
    "        pendingRTD\n        pendingToDispatch\n        inTransit\n        completed\n        upcoming\n"
    "        underProcessing\n        gettingAccepted\n        gettingMarkedAsRTD\n        pendingService\n"
    "        erroredSellerActionable\n        erroredNonSellerActionable\n        errored\n      }\n"
    "      timestamp\n    }\n  }\n}"
)
LIST_QUERY = (
    "query GetShipmentListByOrderId($input: ShipmentGroupFilterRequestInput!) {\n"
    "  filteredShipmentGroups(input: $input) {\n    shipmentGroups {\n      shipments {\n        shippingId\n"
    "        groupId\n        shipmentContents {\n          shipmentGroupSpecs {\n            listing {\n"
    "              listingId\n              product {\n                productId\n                title\n"
    "                fsn\n                sku\n                primaryImageUrl\n                productUrl\n"
    "              }\n            }\n            quantity\n          }\n          packages {\n"
    "            packageId\n            dimensions {\n              length\n              breadth\n"
    "              height\n              weight\n            }\n          }\n        }\n"
    "        statusHistory {\n          reservationTime\n          gettingAcceptedTime\n"
    "          acceptedTime\n          gettingMarkedAsRTDTime\n          readyToDispatchTime\n"
    "          dispatchTime\n          deliveredTime\n        }\n        tracking {\n          trackingId\n"
    "          pickupReattemptCount\n          courierName\n          pickupVendorName\n"
    "          logisticsPartner\n        }\n        orderId\n        sellerPrice\n        creationTime\n"
    "        shipmentType\n        packagingPolicy\n        dispatchServiceTier\n        dispatchAfterDate\n"
    "        dispatchByDate\n        dispatchByDateWithGrace\n        serviceByDate\n        channelOfSale\n"
    "        isLarge\n        isMps\n        subShipmentCount\n        locationId\n"
    "        shipmentOrderItems {\n          orderItemId\n          enforcedGroupId\n          quantity\n"
    "          pharmaOtcDetails {\n            mandatoryFields\n            otcComplianceValues {\n"
    "              manufacturerName\n              batchNumber\n              quantity\n"
    "              expiryDate\n            }\n          }\n          imeiDetails {\n"
    "            imeiCountPerQuantity\n            imei\n          }\n          tagloopDetails {\n"
    "            tagIds\n            quantity\n          }\n          orderItem {\n            offers {\n"
    "              offerId\n              title\n              adjustmentType\n"
    "              isSellerPromotion\n              offerDescription\n              offerValueInRupees\n"
    "              promotionId\n              sellerContribution\n              fkmpContribution\n"
    "            }\n          }\n        }\n      }\n    }\n    pageInfo {\n      hasMore\n      total\n    }\n"
    "    timestamp\n  }\n}"
)


class FlipkartError(Exception):
    def __init__(self, message, expired=False, busy=False):
        super().__init__(message)
        self.expired = expired
        self.busy = busy          # another login is under way — nothing was sent


def _crypto():
    from . import meesho_sync
    return meesho_sync.encrypt, meesho_sync.decrypt


def _http():
    """A fresh HTTP session (one per call) — tests replace this."""
    s = requests.Session()
    s.headers.update({"User-Agent": USER_AGENT, "Accept": "application/json, text/javascript, */*; q=0.01",
                      "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8,hi;q=0.7", "X-Requested-With": "XMLHttpRequest",
                      "Origin": BASE, "Referer": f"{BASE}/"})
    return s


def _load(account, s):
    if account.cookies_enc:
        _enc, dec = _crypto()
        for k, v in json.loads(dec(account.cookies_enc)).items():
            s.cookies.set(k, v, domain=".flipkart.com")
    return s


def _save(account, s, fields=None):
    enc, _dec = _crypto()
    # Those loaded from the account first, then any Flipkart set on a response (another domain) over them:
    # the newest of each name wins.
    jar = {c.name: c.value for c in s.cookies if c.domain == ".flipkart.com"}
    jar.update({c.name: c.value for c in s.cookies if c.domain != ".flipkart.com"})
    account.cookies_enc = enc(json.dumps(jar))
    account.save(update_fields=["cookies_enc", "updated_at", *(fields or [])])


def _message(r):
    """What Flipkart said, in a line."""
    try:
        j = r.json()
    except ValueError:
        return (r.text or "").strip()[:200] or f"HTTP {r.status_code}"
    if isinstance(j, dict):
        for k in ("message", "errorMessage", "error_message", "error", "msg", "description"):
            v = j.get(k)
            if isinstance(v, str) and v.strip():
                return v.strip()[:200]
            if isinstance(v, dict) and isinstance(v.get("message"), str):
                return v["message"][:200]
    return f"HTTP {r.status_code}"


def _warm(s):
    """Open the panel as the browser does right after logging in: Seller Hub hands out its CSRF
    token (the XyZ7… cookie) there — without it every graphql read is refused."""
    for path in ("/index.html", "/getFeaturesForSeller"):
        try:
            s.get(f"{BASE}{path}", timeout=TIMEOUT, headers={"Referer": f"{BASE}/index.html"})
        except requests.RequestException:
            pass
    return CSRF_COOKIE in {c.name for c in s.cookies}


def _logged_in(s):
    jar = {c.name: c.value for c in s.cookies}
    return str(jar.get("is_login", "")).lower() == "true" or bool(jar.get("sellerId"))


# ── Connecting ───────────────────────────────────────────────────────────────

# The login itself — dropped when logging in again; every other cookie (the device's: T, SN, S, DID, K-ACTION…)
# is kept, so Flipkart sees the device it already knows — the browser always sends them, and a login without
# them is what Flipkart sometimes answers without sending an OTP.
SESSION_COOKIES = {"connect.sid", "is_login", "sellerId", "at", "rt", CSRF_COOKIE}
LOGIN_GAP = timedelta(seconds=60)      # one login (one OTP) at a time: a second within this cancels the first's OTP
LOGIN_LOG = 20
LOGIN_HEADERS = {"Referer": f"{BASE}/", "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin"}
# A reply that says no OTP went out, though HTTP 200.
REFUSED = re.compile(r"too many|limit|exceed|blocked|locked|try again|not allowed|invalid|incorrect|wrong|unable|fail|captcha|suspicious", re.I)


def _device(s):
    """Open Seller Hub's front page as the browser does before logging in — Flipkart hands out the device's cookies there."""
    for path in ("/", "/index.html"):
        try:
            s.get(f"{BASE}{path}", timeout=TIMEOUT, headers={"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
        except requests.RequestException:
            pass


def _refused(r):
    """Flipkart's /login answer, read: (refused?, what it said). A 4xx/5xx, or a 200 whose body says it failed."""
    msg = _message(r)
    if r.status_code >= 400:
        return True, msg
    try:
        j = r.json()
    except ValueError:
        return False, ""
    if not isinstance(j, dict):
        return False, ""
    flag = next((j[k] for k in ("success", "status", "ok") if k in j), None)
    if flag is False or (isinstance(flag, str) and flag.strip().upper() in ("FAILURE", "FAILED", "ERROR", "FALSE")):
        return True, msg
    if any(j.get(k) for k in ("error", "errorCode", "error_code", "errorMessage", "error_message")):
        return True, msg
    said = msg if msg and not msg.startswith("HTTP ") else ""
    return bool(said and REFUSED.search(said)), said


def _log(account, by, http, outcome, message=""):
    entry = {"at": timezone.now().isoformat(), "by": by or "", "http": http, "outcome": outcome, "message": (message or "")[:200]}
    account.login_log = [entry, *(account.login_log or [])][:LOGIN_LOG]


def _claim_login(account):
    """Claim the one login allowed at a time, or say when the next may start."""
    now = timezone.now()
    if not account.pk:
        return
    if A.objects.filter(pk=account.pk).exclude(login_started_at__gt=now - LOGIN_GAP).update(login_started_at=now):
        account.login_started_at = now
        return
    started = A.objects.filter(pk=account.pk).values_list("login_started_at", flat=True).first() or now
    wait = max(1, int((started + LOGIN_GAP - now).total_seconds()))
    raise FlipkartError(f"A login was just started — wait for its OTP. A new one can be asked in {wait} s.", busy=True)


def start_login(account, password=None, keep_device=True, by=""):
    """Password step: Flipkart then sends an OTP (or, for a device it knows, may let it straight in). Returns the account.
    One at a time per account (LOGIN_GAP); what Flipkart answered goes into account.login_log."""
    enc, dec = _crypto()
    password = password if password is not None else dec(account.password_enc)
    _claim_login(account)
    s = _http()
    s.headers.update(LOGIN_HEADERS)
    if keep_device and account.cookies_enc:
        try:
            for k, v in json.loads(dec(account.cookies_enc)).items():
                if k not in SESSION_COOKIES:
                    s.cookies.set(k, v, domain=".flipkart.com")
        except Exception:                                     # noqa: BLE001 — unreadable: start clean
            s = _http()
            s.headers.update(LOGIN_HEADERS)
    _device(s)
    try:
        s.get(f"{BASE}/getStateDetails", params={"username": account.username, "suppressForgotPassword": "true"}, timeout=TIMEOUT)
        r = s.post(f"{BASE}/login", json={"authName": "flipkart", "username": account.username, "password": password,
                                          "userNameType": "email" if "@" in account.username else "mobileNumber"},
                   timeout=TIMEOUT)
    except requests.RequestException as e:
        _log(account, by, None, "unreachable", e.__class__.__name__)
        account.save(update_fields=["login_log", "updated_at"])
        raise FlipkartError(f"Couldn't reach Flipkart: {e.__class__.__name__}. No OTP was sent — try again.")
    refused, said = _refused(r)
    if refused:
        _log(account, by, r.status_code, "refused", said)
        account.status, account.status_message = A.STATUS_FAILED, f"Flipkart refused the login (no OTP sent): {said}"
        # A refusal frees the next try at once — nothing is on its way.
        account.login_started_at = None
        account.save(update_fields=["status", "status_message", "login_log", "login_started_at", "updated_at"])
        raise FlipkartError(account.status_message)
    if _logged_in(s):                                             # no OTP asked this time
        _warm(s)
        _log(account, by, r.status_code, "logged_in", said)
        account.status, account.status_message, account.last_login_at = A.STATUS_ACTIVE, "", timezone.now()
        account.seller_id = {c.name: c.value for c in s.cookies}.get("sellerId", account.seller_id) or ""
        account.logged_out_at, account.relogin_tries = None, 0
        _save(account, s, ["status", "status_message", "last_login_at", "seller_id", "logged_out_at", "relogin_tries", "login_log"])
        return account
    _log(account, by, r.status_code, "otp_sent", said)
    account.status, account.status_message, account.otp_sent_at = (
        A.STATUS_OTP_SENT, "OTP sent to the phone — enter it." + (f" Flipkart said: {said}" if said else ""), timezone.now())
    _save(account, s, ["status", "status_message", "otp_sent_at", "login_log"])
    return account


def verify_otp(account, otp):
    """OTP step: finishes the login and keeps the session."""
    otp = re.sub(r"\D", "", str(otp or ""))
    if not otp:
        raise FlipkartError("Enter the OTP Flipkart sent.")
    if account.status != A.STATUS_OTP_SENT:
        raise FlipkartError("Start with the password — no OTP is waiting.")
    s = _load(account, _http())
    try:
        r = s.post(f"{BASE}/verifyOtp", json={"otp": otp}, timeout=TIMEOUT)
    except requests.RequestException as e:
        raise FlipkartError(f"Couldn't reach Flipkart: {e.__class__.__name__}.")
    if r.status_code >= 400 or not _logged_in(s):
        account.status_message = f"OTP not accepted: {_message(r)}"
        _log(account, "", r.status_code, "otp_refused", _message(r))
        account.save(update_fields=["status_message", "login_log", "updated_at"])
        raise FlipkartError(account.status_message)
    _warm(s)
    jar = {c.name: c.value for c in s.cookies}
    account.status, account.status_message, account.last_login_at = A.STATUS_ACTIVE, "", timezone.now()
    account.seller_id = jar.get("sellerId", "") or account.seller_id
    account.logged_out_at, account.relogin_tries, account.login_started_at = None, 0, None
    _log(account, "", r.status_code, "otp_accepted")
    _save(account, s, ["status", "status_message", "last_login_at", "seller_id", "logged_out_at", "relogin_tries",
                       "login_started_at", "login_log"])
    return account


# ── Reading ──────────────────────────────────────────────────────────────────

def graphql(account, op_name, variables, query, s=None, path="/napi/graphql", extra_headers=None):
    """One Seller Hub graphql query, as the panel sends it. Returns its `data`.
    The dashboard's go to /napi/graphql; the orders page's to /orchestrator/graphql (see orchestrator)."""
    if account.status != A.STATUS_ACTIVE or not account.cookies_enc:
        raise FlipkartError("Flipkart isn't connected.", expired=account.status == A.STATUS_EXPIRED)
    s = s or _load(account, _http())
    if CSRF_COOKIE not in {c.name for c in s.cookies} and not _warm(s):
        raise FlipkartError("Flipkart didn't hand out its security token (CSRF) — the reads can't be sent. "
                            "Log in again; if it keeps happening, copy the request that sets it from the Network tab.")
    # Only a sign that the login itself is gone means "expired"; any other refusal is said as Flipkart said it.
    # Seen once, it's checked again: the panel is opened as the browser does (Flipkart renews the access token and
    # CSRF token there) and the read sent once more — a token that just lapsed isn't taken for a logout.
    for attempt in (1, 2):
        jar = {c.name: c.value for c in s.cookies}
        headers = {"content-type": "application/json", "accept": "*/*", "operation": "query", "operation-name": op_name,
                   "x-internal-env-type": "WEB", "fk-csrf-token": jar.get(CSRF_COOKIE, ""), "Referer": f"{BASE}/index.html"}
        if account.location_id:
            headers["x-location-id"] = account.location_id
        headers.update(extra_headers or {})
        try:
            r = s.post(f"{BASE}{path}", json={"operationName": op_name, "variables": variables, "query": query},
                       headers=headers, timeout=TIMEOUT, allow_redirects=False)
        except requests.RequestException as e:
            raise FlipkartError(f"Couldn't reach Flipkart: {e.__class__.__name__}.")
        ended = r.status_code in (301, 302, 401) or "login" in (r.headers.get("location") or "").lower()
        if not ended:
            break
        if attempt == 1:
            _warm(s)
            continue
        raise FlipkartError("Flipkart ended the session — log in again with a new OTP.", expired=True)
    if r.status_code >= 400:
        raise FlipkartError(f"Flipkart refused the read (HTTP {r.status_code}): {_message(r)}")
    try:
        body = r.json()
    except ValueError:
        raise FlipkartError("Flipkart sent something other than data — the session may have ended.", expired=True)
    errors = (body.get("errors") or body.get("graphErrors")) if isinstance(body, dict) else None
    if errors:
        text = " ".join(str(e.get("message", e)) if isinstance(e, dict) else str(e) for e in errors)[:300]
        if re.search(r"unauth|login|session|forbidden", text, re.I):
            raise FlipkartError("Flipkart ended the session — log in again with a new OTP.", expired=True)
        raise FlipkartError(f"Flipkart said: {text}")
    return (body or {}).get("data") or {}


def orchestrator(account, op_name, variables, query, s=None):
    """A query of Seller Hub's orders page: /orchestrator/graphql, as the seller (x-user-id)."""
    if not account.seller_id:
        raise FlipkartError("The seller id isn't known yet — log in again.")
    return graphql(account, op_name, variables, query, s=s, path=ORCH,
                   extra_headers={"x-client-id": "SD", "x-user-id": account.seller_id})


def _count_params(account):
    return {"seller_id": account.seller_id, "shipment_id": "", "status": {"picked_up": "false", "dispatched": "false", "shipped": "false"},
            "service_profile": "", "on_hold": False, "location_id": account.location_id or "", "dispatch_after_date": {},
            "order_id": "", "order_item_id": "", "tracking_id": "", "order_date": {}, "approval_date": {}, "dispatch_by_date": {},
            "delivered_date": {}, "service_by_date": {}, "upcoming": False, "single": False, "multi": False, "is_large": "false",
            "is_mps": "false", "reattempts": False, "rtd_date": {}}


_LIST_NULLS = ("status", "on_hold", "dispatch_after_date", "sku", "fsn", "order_id", "order_item_id", "tracking_id", "dbd",
               "is_breached", "order_date", "approval_date", "dispatch_by_date", "delivered_date", "service_by_date",
               "dispatch_service_tiers", "upcoming", "single", "multi", "multiple_quantity", "replacement", "multiple_product",
               "multiple_packages", "forms_required", "is_transparent_packaging", "vendor_group_codes", "is_large", "is_mps",
               "pickup_after_date", "reattempts", "rtd_date", "must_dispatch_today", "channel_of_sale", "logistics_partners")


def _list_input(account, tab, page):
    return {"status": tab,
            "viewType": {"groupedByFsn": False, "shipment": True, "shipmentsInGroup": False, "groupedByPricing": False, "shipmentDetails": False},
            "shipmentParams": {"seller_id": account.seller_id, "location_id": account.location_id or None, **{k: None for k in _LIST_NULLS}},
            "paginationInput": {"pageNum": page, "pageSize": ORDER_PAGE},
            "sortInputs": [{"field": "skus", "order": "asc"}, {"field": "dispatch_service_tier", "order": "asc"}]}


def _row(sh, tab):
    """One shipment, as the app shows it (no customer details are read)."""
    specs = (sh.get("shipmentContents") or {}).get("shipmentGroupSpecs") or []
    items = []
    for x in specs:
        p = ((x.get("listing") or {}).get("product") or {})
        items.append({"sku": p.get("sku") or "", "title": p.get("title") or "", "fsn": p.get("fsn") or "",
                      "image": p.get("primaryImageUrl") or "", "url": p.get("productUrl") or "", "qty": x.get("quantity") or 1})
    st = sh.get("statusHistory") or {}
    tr = sh.get("tracking") or {}
    return {"shipment_id": sh.get("shippingId") or "", "order_id": sh.get("orderId") or "",
            "order_item_ids": [i.get("orderItemId") for i in sh.get("shipmentOrderItems") or [] if i.get("orderItemId")],
            "items": items, "qty": sum(i["qty"] for i in items) or 1, "price": sh.get("sellerPrice"),
            "created": sh.get("creationTime"), "dispatch_after": sh.get("dispatchAfterDate"), "dispatch_by": sh.get("dispatchByDate"),
            "tier": sh.get("dispatchServiceTier") or "", "tracking_id": tr.get("trackingId") or "",
            "courier": tr.get("courierName") or tr.get("pickupVendorName") or "", "tab": tab,
            "accepted_at": st.get("acceptedTime"), "rtd_at": st.get("readyToDispatchTime"),
            "dispatched_at": st.get("dispatchTime"), "delivered_at": st.get("deliveredTime"),
            "location_id": sh.get("locationId") or ""}


def read_orders(account, s=None):
    """Every order on the Forward Orders tabs (but Completed, only counted), and each tab's count."""
    s = s or _load(account, _http())
    data = orchestrator(account, "GetStateCount", {"input": {"status": "pendingToPack", "params": _count_params(account)}},
                        COUNT_QUERY, s=s)
    counts = (((data.get("shipmentStatesCountAndBreakdown") or {}).get("shipmentStatesCountMetrics") or {})
              .get("shipmentStatesCount") or {})
    tabs, cut = {}, []
    for tab in ORDER_TABS:
        rows = []
        for page in range(1, ORDER_PAGES + 1):
            d = orchestrator(account, "GetShipmentListByOrderId", {"input": _list_input(account, tab, page)}, LIST_QUERY, s=s)
            f = d.get("filteredShipmentGroups") or {}
            rows += [_row(sh, tab) for g in f.get("shipmentGroups") or [] for sh in g.get("shipments") or []]
            if not (f.get("pageInfo") or {}).get("hasMore"):
                break
        else:
            cut.append(tab)
        tabs[tab] = rows
    return {"counts": {k: v for k, v in counts.items() if isinstance(v, int)}, "tabs": tabs, "cut": cut}


def read_otc(account, s=None, flow="FORWARD"):
    """The pickup OTC(s) of the account's location: {"details": [{type, otc, flow}], "error": str, "at": iso}."""
    if not account.location_id:
        raise FlipkartError("The pickup location isn't known yet — the OTC can't be read.")
    data = graphql(account, "sfs_getOTC", {"locationId": account.location_id, "flow": flow}, OTC_QUERY, s=s,
                   extra_headers={"x-location-id": account.location_id})
    node = data.get("sfs_getOTC") or {}
    details = [{"type": d.get("type") or "", "otc": str(d.get("otc") or ""), "flow": d.get("flow") or flow}
               for d in node.get("otc_details") or [] if isinstance(d, dict)]
    err = f"Flipkart said {node.get('error_code') or 'error'}" if node.get("has_error") else ""
    return {"details": details, "error": err, "at": timezone.now().isoformat()}


def mark_expired(account, e):
    """Flipkart ended the session: mark it. The next refresh (within 10 minutes) logs in again by itself —
    relogin — and the alert goes out with the OTP that sends."""
    now = timezone.now()
    A.objects.filter(pk=account.pk, status=A.STATUS_ACTIVE).update(
        status=A.STATUS_EXPIRED, status_message=str(e)[:500], last_check_at=now, expired_alert_at=now,
        logged_out_at=now, relogin_tries=0, updated_at=now)
    account.status, account.status_message, account.last_check_at = A.STATUS_EXPIRED, str(e)[:500], now
    account.logged_out_at = account.logged_out_at or now


# ── Logging in again ─────────────────────────────────────────────────────────
# A Flipkart login needs the OTP sent to the phone, so a logged-out account can't always be put back by itself.
# What it can do: log in again with the saved password at once — Flipkart sometimes lets a device it knows straight
# in, and the session is open again with nobody asked — and otherwise have the OTP sent, and tell everyone (the
# banner across the app, Telegram / WhatsApp / email) to enter it. An OTP not entered is sent again, less and less
# often: 30 minutes after, then 1 h, 2 h, 4 h, and every 6 h from then on.

RELOGIN_FIRST = timedelta(minutes=30)
RELOGIN_MAX_WAIT = timedelta(hours=6)


def next_relogin_at(account):
    """When the app logs this account in again by itself (sending a new OTP), or None (it's logged in)."""
    if account.status not in (A.STATUS_EXPIRED, A.STATUS_OTP_SENT):
        return None
    if account.status == A.STATUS_EXPIRED and not account.relogin_tries:
        return account.logged_out_at or timezone.now()                    # at once
    last = account.otp_sent_at if account.status == A.STATUS_OTP_SENT else account.updated_at
    wait = min(RELOGIN_FIRST * (2 ** max(account.relogin_tries - 1, 0)), RELOGIN_MAX_WAIT)
    return (last or timezone.now()) + wait


def relogin(account, manual=False, user=None):
    """Log in again with the saved password: straight in (ACTIVE), or an OTP is sent (OTP_SENT).
    By itself only when next_relogin_at has come; manual=True (Send OTP again) at once. Returns the status,
    or None when it isn't time yet. A refused login leaves the account logged out, to be tried again later."""
    now = timezone.now()
    if not manual:
        due = next_relogin_at(account)
        if due is None or due > now:
            return None
    if not account.password_enc:
        raise FlipkartError("No password is saved — log in under Business Settings → Flipkart setup.")
    tries = 1 if manual else account.relogin_tries + 1
    was = account.status
    logged_out = account.logged_out_at or now
    try:
        start_login(account, by=user.get_username() if user else ("you" if manual else "auto"))
    except FlipkartError as e:
        if e.busy:                                        # another login is sending its OTP right now
            if manual:
                raise
            return None
        # start_login marks a refused login FAILED, which nothing retries: it stays logged out, tried again later.
        A.objects.filter(pk=account.pk).update(status=A.STATUS_EXPIRED if was != A.STATUS_OTP_SENT else was,
                                               status_message=f"Couldn't log in again: {e}"[:500], relogin_tries=tries,
                                               logged_out_at=logged_out, updated_at=now)
        account.refresh_from_db()
        if manual:
            raise
        _tell(account, f"⚠ Flipkart logged out — {account.business.name}",
              f"{account.business.name} ({account.username}) is logged out of Flipkart Seller Hub, and logging in again "
              f"was refused: {e}. Trying again later — or log in under Business Settings → Flipkart setup.")
        return account.status
    if account.status == A.STATUS_ACTIVE:
        return account.status                                   # straight in: the session is open again
    A.objects.filter(pk=account.pk).update(relogin_tries=tries, logged_out_at=logged_out)
    account.relogin_tries, account.logged_out_at = tries, logged_out
    who = f" (sent by {user.get_username()})" if user else ""
    _tell(account, f"🔑 Flipkart OTP sent — {account.business.name}",
          f"{account.business.name} ({account.username}) was logged out of Flipkart Seller Hub. A new OTP was sent to "
          f"the phone{who} — enter it in the app (the banner at the top of every page). Nothing is read, accepted "
          f"or printed for it until then." + ("" if manual else " If it isn't entered, a new one is sent later."))
    return account.status


def _tell(account, subject, text):
    try:
        from . import notify
        if notify.channels():
            notify.send(subject, text)
    except Exception:                                  # noqa: BLE001 — an alert never stops anything
        pass


def keepalive(account):
    """Every hour: open Seller Hub as the browser does, so Flipkart renews the session's cookies and CSRF token,
    and keep them. (A lapsed session is logged in again by relogin — with an OTP unless Flipkart lets it in.)"""
    s = _load(account, _http())
    _warm(s)
    account.keepalive_at = timezone.now()
    _save(account, s, ["keepalive_at"])


def _numbers(node, path=()):
    """Every number in a graphql result, as (label, value) — the dashboard's tiles."""
    if isinstance(node, str):
        try:
            node = json.loads(node)
        except ValueError:
            return []
    out = []
    if isinstance(node, dict):
        if "key" in node and "aggregation_count" in node:
            return [(" · ".join([*path, str(node["key"])]), node["aggregation_count"])]
        if "aggregation_name" in node:
            # A stock widget figure: its buckets when it has them ("bring_listing_instock": 1), else its value.
            if node.get("buckets"):
                return _numbers(node["buckets"], path)
            v = node.get("value")
            return [(" · ".join([*path, str(node["aggregation_name"])]), v)] if isinstance(v, (int, float)) and not isinstance(v, bool) else []
        for k, v in node.items():
            if k in ("__typename", "date"):
                continue
            out += _numbers(v, path if k in ("result", "data", "buckets", "aggregations", "numeric") or k.startswith("get") else (*path, k))
    elif isinstance(node, list):
        for v in node:
            out += _numbers(v, path)
    elif isinstance(node, (int, float)) and not isinstance(node, bool):
        out.append((" · ".join(path) or "value", node))
    return out


KEEPALIVE_EVERY = timedelta(hours=1)     # the panel is opened (tokens renewed) this often (keepalive)
SYNC_EVERY = timedelta(minutes=30)     # the 10-minute refresh writes orders & payments into the tables this often


def refresh(account, sync=None):
    """Read the dashboard (and so keep the session alive). Marks the account EXPIRED when Flipkart has ended it.
    Then syncs orders and payments into the Flipkart tables — always when sync=True, else every SYNC_EVERY."""
    s = _load(account, _http())
    summary, problems = {}, []
    for key, (op, variables, query) in QUERIES.items():
        try:
            data = graphql(account, op, variables, query, s=s)
        except FlipkartError as e:
            if e.expired:
                mark_expired(account, e)
                raise
            problems.append(f"{key}: {e}")
            continue
        summary[key] = [{"label": l, "value": v} for l, v in _numbers(data)]
    fields = ["summary", "summary_at", "last_check_at", "status_message"]
    try:
        account.orders, account.orders_at = read_orders(account, s), timezone.now()
        fields += ["orders", "orders_at"]
        if not account.location_id:          # the pickup location, as the orders name it (accepting and RTD need it)
            account.location_id = next((r["location_id"] for rows in account.orders["tabs"].values() for r in rows
                                        if r.get("location_id")), "")
            fields += ["location_id"] if account.location_id else []
    except FlipkartError as e:
        if e.expired:
            mark_expired(account, e)
            raise
        problems.append(f"orders: {e}")
    try:
        account.otc = read_otc(account, s)
        fields.append("otc")
    except FlipkartError as e:
        if e.expired:
            mark_expired(account, e)
            raise
        problems.append(f"OTC: {e}")
    # Then orders and payments into the app's Flipkart tables (flipkart_sync.py), as the Meesho sync does.
    from . import flipkart_sync
    if sync is None:
        sync = account.sync_at is None or timezone.now() - account.sync_at >= SYNC_EVERY
    try:
        out = flipkart_sync.run(account, s) if sync else {"ok": True}
        if not out.get("ok"):
            problems.append(out.get("message") or "the sync wrote nothing")
    except FlipkartError as e:
        if e.expired:
            mark_expired(account, e)
            raise
        problems.append(f"payments: {e}")
    account.summary, account.summary_at, account.last_check_at = summary, timezone.now(), timezone.now()
    account.status_message = "; ".join(problems)[:500]
    _save(account, s, fields)
    return account


def refresh_all():
    """Every Flipkart login (the sync's schedule runs this every 10 minutes). A connected one: its session renewed
    (hourly) and checked by reading the dashboard, and its returns read every half hour (flipkart_returns). One logged out — now, or waiting for its OTP — is logged in
    again when it's due (relogin). Returns {business_id: status}."""
    out = {}
    for a in A.objects.filter(status__in=[A.STATUS_ACTIVE, A.STATUS_EXPIRED, A.STATUS_OTP_SENT]).select_related("business"):
        try:
            if a.status == A.STATUS_ACTIVE:
                try:
                    if a.keepalive_at is None or timezone.now() - a.keepalive_at >= KEEPALIVE_EVERY:
                        keepalive(a)
                    refresh(a)
                    out[a.business_id] = "ok"
                    from . import flipkart_returns
                    if flipkart_returns.due(a):                   # Seller Hub's Returns, every half hour (Return Scan)
                        r = flipkart_returns.sync_account(a)
                        out[a.business_id] = "ok" if "error" not in r else f"ok; returns: {r['error']}"
                    continue
                except FlipkartError as e:
                    if not e.expired:
                        raise
            done = relogin(a)
            out[a.business_id] = {None: "waiting for the OTP" if a.status == A.STATUS_OTP_SENT else "logged out",
                                  A.STATUS_ACTIVE: "logged in again", A.STATUS_OTP_SENT: "OTP sent"}.get(done, "logged out")
        except FlipkartError as e:
            out[a.business_id] = "expired" if e.expired else f"error: {e}"
        except Exception as e:                                    # noqa: BLE001 — one account never stops the rest
            out[a.business_id] = f"error: {e.__class__.__name__}"
    return out


# ── API ──────────────────────────────────────────────────────────────────────
# One Seller Hub login per business, as Meesho: the page shows every business this
# person can open (with this page), each with its own login, and their orders together.
# Each write names its business: {"business": id} (default: the one on screen).

PATH = "flipkart-seller/"


def _views():
    from . import views
    return views


def _desk(request, business_id):
    """(the business on screen, every business this person may see Flipkart for — that one first)."""
    from accounts.access import api_access_denied
    v = _views()
    on_screen = v.get_authorized_business(request, business_id)
    others = [b for b in v.accessible_businesses(request, include=on_screen)
              if b.pk != on_screen.pk and not api_access_denied(request.user, b, PATH)]
    return on_screen, [on_screen, *sorted(others, key=lambda b: b.name.lower())]


def _account_json(business, account):
    out = {"business": business.pk, "business_name": business.name}
    if not account:
        return {**out, "connected": False, "status": None}
    return {**out, "connected": account.status == A.STATUS_ACTIVE, "status": account.status, "status_message": account.status_message,
            "username": account.username, "seller_id": account.seller_id, "location_id": account.location_id,
            "otp_sent_at": account.otp_sent_at, "last_login_at": account.last_login_at, "last_check_at": account.last_check_at,
            "summary": account.summary, "summary_at": account.summary_at, "orders": account.orders, "orders_at": account.orders_at,
            "sync": account.sync, "sync_at": account.sync_at, "rtd_mode": account.rtd_mode,
            "otc": account.otc, "keepalive_at": account.keepalive_at,
            "logged_out_at": account.logged_out_at, "relogin_tries": account.relogin_tries, "next_otp_at": next_relogin_at(account),
            "login_log": account.login_log or []}


def _state(request, business_id):
    _b, desk = _desk(request, business_id)
    accounts = {a.business_id: a for a in A.objects.filter(business__in=desk)}
    return {"accounts": [_account_json(b, accounts.get(b.pk)) for b in desk], "is_admin": _views()._is_admin(request.user)}


def _target(request, business_id):
    """The business a write is for — one shown on this page — or (None, Response)."""
    _b, desk = _desk(request, business_id)
    data = request.data if request.method != "GET" and isinstance(request.data, dict) else request.GET
    try:
        want = int(data.get("business") or desk[0].pk)
    except (TypeError, ValueError):
        return None, Response({"error": "Which business?"}, status=status.HTTP_400_BAD_REQUEST)
    biz = next((b for b in desk if b.pk == want), None)
    if not biz:
        return None, Response({"error": "That business isn't yours to change."}, status=status.HTTP_403_FORBIDDEN)
    return biz, None


def _admin_only(request):
    if not _views()._is_admin(request.user):
        return Response({"error": "Only an admin can connect or change the Flipkart login."}, status=status.HTTP_403_FORBIDDEN)
    return None


def _fail(request, business_id, message, http=status.HTTP_409_CONFLICT):
    return Response({"error": message, **_state(request, business_id)}, status=http)


@api_view(["GET", "PATCH", "DELETE"])
def account_view(request, business_id):
    """
    GET    every business's Flipkart login, its last dashboard read and orders.
    PATCH  {business, location_id} — the pickup location.   DELETE {business} — disconnect it.
    """
    if request.method == "GET":
        return Response(_state(request, business_id))
    denied = _admin_only(request)
    if denied:
        return denied
    biz, err = _target(request, business_id)
    if err:
        return err
    account = A.objects.filter(business=biz).first()
    if not account:
        return _fail(request, business_id, f"Flipkart isn't connected for {biz.name}.", status.HTTP_404_NOT_FOUND)
    if request.method == "DELETE":
        account.delete()
        return Response(_state(request, business_id))
    loc = str(request.data.get("location_id") or "").strip()
    if loc and not re.fullmatch(r"LOC[0-9A-Za-z]{6,60}", loc):
        return _fail(request, business_id, "A pickup location id looks like LOC… (letters and numbers).", status.HTTP_400_BAD_REQUEST)
    account.location_id = loc
    account.save(update_fields=["location_id", "updated_at"])
    return Response(_state(request, business_id))


@api_view(["POST"])
def connect(request, business_id):
    """{business, username, password, location_id?} — save that business's login and send it to Flipkart; an OTP follows."""
    denied = _admin_only(request)
    if denied:
        return denied
    biz, err = _target(request, business_id)
    if err:
        return err
    username = re.sub(r"\s+", "", str(request.data.get("username") or ""))
    password = str(request.data.get("password") or "")
    account = A.objects.filter(business=biz).first()
    if not username or (not password and not account):
        return _fail(request, business_id, "Enter the Seller Hub mobile number (or email) and password.", status.HTTP_400_BAD_REQUEST)
    # One Flipkart seller account belongs to one business: the same login twice would mix two businesses' orders.
    taken = A.objects.filter(username__iexact=username).exclude(business=biz).select_related("business").first()
    if taken:
        return _fail(request, business_id, f"{username} is already connected for {taken.business.name}.", status.HTTP_409_CONFLICT)
    enc, _dec = _crypto()
    try:
        if account is None:
            account = A(business=biz, created_by=request.user)
        account.username = username
        if password:
            account.password_enc = enc(password)
        loc = str(request.data.get("location_id") or "").strip()
        if loc:
            account.location_id = loc
        # The old session's own cookies are dropped by start_login; the device's are kept (Flipkart knows it).
        account.status, account.status_message = A.STATUS_NEW, ""
        account.save()
        start_login(account, password or None, by=request.user.get_username())
    except FlipkartError as e:
        return _fail(request, business_id, f"{biz.name}: {e}")
    except Exception as e:                                        # noqa: BLE001 — e.g. the server's key isn't set
        return _fail(request, business_id, f"Couldn't start the login: {e}", status.HTTP_503_SERVICE_UNAVAILABLE)
    return Response(_state(request, business_id))


@api_view(["POST"])
def otp(request, business_id):
    """{business, otp} — finish that business's login with the OTP Flipkart sent."""
    denied = _admin_only(request)
    if denied:
        return denied
    biz, err = _target(request, business_id)
    if err:
        return err
    account = A.objects.filter(business=biz).first()
    if not account:
        return _fail(request, business_id, "Start with the password.", status.HTTP_404_NOT_FOUND)
    try:
        verify_otp(account, request.data.get("otp"))
        # Two accounts can't be the same Flipkart seller (one login per business).
        dup = A.objects.filter(seller_id=account.seller_id).exclude(pk=account.pk).select_related("business").first() if account.seller_id else None
        if dup:
            A.objects.filter(pk=account.pk).update(status=A.STATUS_FAILED, cookies_enc="",
                                                   status_message=f"This Flipkart seller is already connected for {dup.business.name}.")
            return _fail(request, business_id, f"This Flipkart seller is already connected for {dup.business.name}.")
        try:
            refresh(account)
        except FlipkartError:
            pass                                                  # connected; the first read can come later
    except FlipkartError as e:
        return _fail(request, business_id, f"{biz.name}: {e}")
    return Response(_state(request, business_id))


@api_view(["POST"])
def refresh_view(request, business_id):
    """{business?} — read Seller Hub now: that business, or (no business given) every connected one on the page."""
    _b, desk = _desk(request, business_id)
    want = request.data.get("business") if isinstance(request.data, dict) else None
    if want:
        biz, err = _target(request, business_id)
        if err:
            return err
        accounts = list(A.objects.filter(business=biz))
        if not accounts:
            return _fail(request, business_id, f"Flipkart isn't connected for {biz.name}.", status.HTTP_404_NOT_FOUND)
    else:
        accounts = list(A.objects.filter(business__in=desk, status=A.STATUS_ACTIVE).select_related("business"))
    problems = []
    for a in accounts:
        try:
            # One business: its orders and payments into the tables now (~30 s). All of them: as the schedule
            # would, so the request stays inside the server's time limit.
            refresh(a, sync=True if want else None)
        except FlipkartError as e:
            problems.append(f"{a.business.name}: {e}")
    if problems:
        return _fail(request, business_id, " · ".join(problems))
    return Response(_state(request, business_id))


@api_view(["GET"])
def login_state(request, business_id):
    """
    For the banner across the app: every Flipkart login on this person's businesses that is logged out, waiting
    for its OTP, or refused — with when the next OTP goes out by itself. Empty when all are logged in (or none
    is connected). Admins may enter the OTP or send a new one from the banner.
    """
    from accounts.access import api_access_denied
    v = _views()
    on_screen = v.get_authorized_business(request, business_id)
    mine = [b for b in v.accessible_businesses(request, include=on_screen) if not api_access_denied(request.user, b, PATH)]
    rows = A.objects.filter(business__in=mine, status__in=[A.STATUS_EXPIRED, A.STATUS_OTP_SENT, A.STATUS_FAILED]).select_related("business")
    return Response({"is_admin": v._is_admin(request.user), "accounts": [{
        "business": a.business_id, "business_name": a.business.name, "username": a.username, "status": a.status,
        "message": a.status_message, "otp_sent_at": a.otp_sent_at, "logged_out_at": a.logged_out_at or a.expired_alert_at,
        "relogin_tries": a.relogin_tries, "next_otp_at": next_relogin_at(a),
    } for a in sorted(rows, key=lambda a: a.business.name.lower())]})


@api_view(["POST"])
def resend(request, business_id):
    """{business} — log in again with the saved password now, so Flipkart sends a new OTP (or lets it straight in)."""
    denied = _admin_only(request)
    if denied:
        return denied
    biz, err = _target(request, business_id)
    if err:
        return err
    account = A.objects.filter(business=biz).select_related("business").first()
    if not account:
        return _fail(request, business_id, f"Flipkart isn't connected for {biz.name}.", status.HTTP_404_NOT_FOUND)
    if account.status == A.STATUS_ACTIVE:
        return Response({**_state(request, business_id), "result": "logged_in"})
    try:
        done = relogin(account, manual=True, user=request.user)
    except FlipkartError as e:
        return _fail(request, business_id, f"{biz.name}: {e}")
    if done == A.STATUS_ACTIVE:
        try:
            refresh(account)
        except FlipkartError:
            pass
    return Response({**_state(request, business_id), "result": "logged_in" if done == A.STATUS_ACTIVE else "otp_sent"})
