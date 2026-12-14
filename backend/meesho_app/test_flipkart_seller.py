"""Flipkart Seller Hub connection: password → OTP → session held encrypted, graphql reads, expiry. Flipkart is faked."""

import json
import os
from unittest import mock

import requests
from django.core.management import call_command
from django.test import TestCase
from rest_framework.test import APIClient

from accounts.access import set_user_rule
from accounts.models import Business, Membership, User

from . import flipkart_seller, meesho_sync
from .models import FlipkartSellerAccount as A

KEY = __import__("base64").b64encode(b"k" * 32).decode()


def _resp(code=200, body=None, headers=None):
    r = requests.Response()
    r.status_code = code
    r._content = json.dumps(body if body is not None else {}).encode()
    r.headers.update(headers or {})
    return r


class FakeFlipkart(requests.Session):
    """Answers like Seller Hub: /login → OTP asked; /verifyOtp → session cookies; graphql → data."""
    calls = []
    script = {}

    def request(self, method, url, **kw):
        path = url.split("seller.flipkart.com", 1)[-1].split("?")[0]
        FakeFlipkart.calls.append({"method": method, "path": path, "json": kw.get("json"), "headers": kw.get("headers") or {},
                                   "cookies": {c.name: c.value for c in self.cookies}})
        answer = FakeFlipkart.script.get(path)
        if callable(answer):
            return answer(self, kw)
        if path == "/login":
            self.cookies.set("connect.sid", "pre-otp", domain="seller.flipkart.com")
            return _resp(200, {"otpRequired": True})
        if path == "/verifyOtp":
            if (kw.get("json") or {}).get("otp") != "193575":
                return _resp(400, {"message": "Invalid OTP"})
            for k, v in (("connect.sid", "SESS-7f3q"), ("sellerId", "41ad149fa06e4194"), ("is_login", "true"),
                         (flipkart_seller.CSRF_COOKIE, "csrf-1")):
                self.cookies.set(k, v, domain="seller.flipkart.com")
            return _resp(200, {"status": "OK"})
        if path == "/orchestrator/graphql":
            return FakeFlipkart.orders(kw)
        if path == "/napi/graphql":
            op = (kw.get("json") or {}).get("operationName")
            if op == "sfs_getOTC":
                return _resp(200, {"data": {"sfs_getOTC": {"location_id": "LOC1", "has_error": False, "error_code": None,
                                                           "otc_details": [{"type": "PICKUP", "otc": "4821", "flow": "FORWARD"}]}}})
            if op not in DASHBOARD_OPS:
                return FakeFlipkart.payments(kw)
            data = {
                "GetBusinessSummarySalesUnits": {"getBusinessSummarySalesUnitsData": {"result": json.dumps(
                    {"today": {"gross_units": 12, "gross_gmv": 4100.5}, "yesterday": {"gross_units": 30, "gross_gmv": 9800}})}},
                "GetBusinessSummaryImpressions": {"getBusinessSummaryImpressionsData": {"result": {
                    "impressions_latest": {"numeric": 5000, "date": "2026-11-11"}, "impressions_prev": {"numeric": 4200, "date": "2026-11-10"}}}},
                "Selection_getStockWidget": {"getStockWidget": {"aggregations": [
                    {"aggregation_name": "model-based", "value": 0, "buckets": [{"key": "bring_listing_instock", "aggregation_count": 7}]},
                    {"aggregation_name": "potential_loss", "value": 130, "buckets": []}]}},
            }[op]
            return _resp(200, {"data": data})
        return _resp(200, {})


def _shipment(n, tab, sku="5-inch-golden-plate", qty=1):
    return {"shippingId": f"SH{n}", "orderId": f"OD{n}", "sellerPrice": 85.0, "creationTime": "2026-11-10T07:24:11",
            "dispatchAfterDate": "2026-11-12T16:00:00", "dispatchByDate": "2026-11-13T12:00:00", "dispatchServiceTier": "EXPRESS",
            "shipmentContents": {"shipmentGroupSpecs": [{"listing": {"product": {"sku": sku, "title": "Golden plate", "fsn": "FSN1",
                                                                              "primaryImageUrl": "https://img/x.jpg"}}, "quantity": qty}]},
            "statusHistory": {"acceptedTime": "2026-11-12T17:23:08" if tab != "pendingToAccept" else None},
            "tracking": {"trackingId": f"FMPC{n}", "courierName": "Ekart Logistics"},
            "shipmentOrderItems": [{"orderItemId": f"OI{n}"}]}


def _orders(kw):
    """Seller Hub's orders page: counts, and each tab's shipments 3 to a page in pages of ORDER_PAGE."""
    body = kw["json"]
    if body["operationName"] == "GetStateCount":
        return _resp(200, {"data": {"shipmentStatesCountAndBreakdown": {"shipmentStatesCountMetrics": {"shipmentStatesCount": {
            "pendingToAccept": 0, "upcoming": 2, "pendingToPack": 0, "pendingToDispatch": 3, "inTransit": 1, "completed": 271,
            "pendingService": 0}, "timestamp": "t"}}}, "graphErrors": [], "dataErrors": {}})
    inp = body["variables"]["input"]
    have = {"pendingToAccept": [_shipment(10 + i, "pendingToAccept") for i in range(2)],
            "pendingToDispatch": [_shipment(20 + i, "pendingToDispatch", qty=i + 1) for i in range(3)],
            "inTransit": [_shipment(30, "inTransit")]}.get(inp["status"], [])
    page, size = inp["paginationInput"]["pageNum"], inp["paginationInput"]["pageSize"]
    chunk = have[(page - 1) * size: page * size]
    return _resp(200, {"data": {"filteredShipmentGroups": {"shipmentGroups": [{"shipments": chunk}],
                                                           "pageInfo": {"hasMore": page * size < len(have), "total": len(have)}}},
                       "graphErrors": [], "dataErrors": {}})


DASHBOARD_OPS = ("GetBusinessSummarySalesUnits", "GetBusinessSummaryImpressions", "Selection_getStockWidget")


def _no_payments(kw):
    """Seller Hub's Payments pages with nothing paid or coming (test_flipkart_sync scripts real ones)."""
    op = kw["json"]["operationName"]
    if op == "Payments_Previous_Payments_WEB_getTableData":
        return _resp(200, {"data": {"payments_fetchPreviousPaymentTableData": {"data": [], "show_more": False, "token": "0", "total_count": 0}}})
    return _resp(200, {"data": {"getTransactionTableData": {"transactions": [], "is_next": False, "token": 0, "total_count": 0}}})


FakeFlipkart.orders = staticmethod(_orders)
FakeFlipkart.payments = staticmethod(_no_payments)


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class FlipkartSellerTests(TestCase):
    def setUp(self):
        FakeFlipkart.calls, FakeFlipkart.script = [], {}
        p = mock.patch.object(flipkart_seller, "_http", side_effect=lambda: FakeFlipkart())
        p.start()
        self.addCleanup(p.stop)
        self.admin = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        self.biz = Business.objects.create(name="Rudam")
        Membership.objects.create(user=self.admin, business=self.biz)
        self.c = APIClient()
        self.c.force_authenticate(self.admin)
        self.base = f"/api/business/{self.biz.id}/flipkart-seller/"

    def me(self, data, biz=None):
        """This business's entry in the page's answer."""
        return next(a for a in data["accounts"] if a["business"] == (biz or self.biz).id)

    def connect(self, **kw):
        return self.c.post(f"{self.base}connect/", {"username": "8273343222", "password": "secret-pw", **kw}, format="json")

    def connected(self):
        self.connect(location_id="LOC3695231456da41de87ae9704b810e002")
        return self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json")

    # ── Connecting ───────────────────────────────────────────────────────
    def test_password_then_otp_connects_and_keeps_the_session_encrypted(self):
        r = self.connect()
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (200, "OTP_SENT"), r.data)
        login = next(c for c in FakeFlipkart.calls if c["path"] == "/login")
        self.assertEqual(login["json"], {"authName": "flipkart", "username": "8273343222", "password": "secret-pw",
                                         "userNameType": "mobileNumber"})
        # As the browser: Seller Hub's front page first (the device's cookies), then the account's state, then the login.
        self.assertEqual([c["path"] for c in FakeFlipkart.calls[:4]], ["/", "/index.html", "/getStateDetails", "/login"])
        r = self.c.post(f"{self.base}otp/", {"otp": " 193 575 "}, format="json")
        self.assertEqual((r.status_code, self.me(r.data)["connected"], self.me(r.data)["seller_id"]), (200, True, "41ad149fa06e4194"), r.data)
        # The OTP went with the half-made session from the password step.
        verify = next(c for c in FakeFlipkart.calls if c["path"] == "/verifyOtp")
        self.assertEqual(verify["cookies"]["connect.sid"], "pre-otp")
        a = A.objects.get()
        self.assertNotIn("secret-pw", a.password_enc)
        self.assertEqual(meesho_sync.decrypt(a.password_enc), "secret-pw")
        self.assertNotIn("SESS-7f3q", a.cookies_enc)
        self.assertEqual(json.loads(meesho_sync.decrypt(a.cookies_enc))["connect.sid"], "SESS-7f3q")
        # Nothing secret comes back to the browser.
        body = json.dumps(self.c.get(self.base).data, default=str)
        self.assertNotIn("secret-pw", body)
        self.assertNotIn("SESS-7f3q", body)

    def test_a_wrong_otp_says_so_and_keeps_waiting_for_the_right_one(self):
        self.connect()
        r = self.c.post(f"{self.base}otp/", {"otp": "000000"}, format="json")
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (409, "OTP_SENT"))
        self.assertIn("Invalid OTP", r.data["error"])
        self.assertEqual(self.me(self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json").data)["status"], "ACTIVE")

    # ── The OTP: sent, or said plainly why not ─────────────────────────────
    def test_a_200_that_says_no_otp_went_out_is_not_called_sent(self):
        for body in ({"success": False, "message": "Too many OTP requests, try after some time"},
                     {"status": "FAILURE", "message": "Something went wrong"},
                     {"message": "Maximum OTP limit exceeded for today"}):
            A.objects.filter(business=self.biz).update(login_started_at=None)
            FakeFlipkart.script["/login"] = lambda s, kw, body=body: _resp(200, body)
            r = self.connect()
            self.assertEqual((r.status_code, self.me(r.data)["status"]), (409, "FAILED"), body)
            self.assertIn("no OTP sent", r.data["error"])
            self.assertIn(body["message"], r.data["error"])
        log = A.objects.get().login_log
        self.assertEqual([e["outcome"] for e in log], ["refused"] * 3)
        self.assertEqual(log[0]["by"], "a")

    def test_the_otp_sent_answer_is_logged_and_shown(self):
        FakeFlipkart.script["/login"] = lambda s, kw: (s.cookies.set("connect.sid", "pre-otp", domain="seller.flipkart.com"),
                                                       _resp(200, {"message": "OTP sent to ******3222"}))[1]
        r = self.connect()
        me = self.me(r.data)
        self.assertEqual(me["status"], "OTP_SENT")
        self.assertIn("OTP sent to ******3222", me["status_message"])
        self.assertEqual((me["login_log"][0]["outcome"], me["login_log"][0]["http"]), ("otp_sent", 200))
        self.assertNotIn("secret-pw", json.dumps(me, default=str))
        self.c.post(f"{self.base}otp/", {"otp": "000000"}, format="json")
        self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json")
        self.assertEqual([e["outcome"] for e in A.objects.get().login_log], ["otp_accepted", "otp_refused", "otp_sent"])

    def test_the_login_carries_the_devices_cookies(self):
        def front(s, kw):
            s.cookies.set("T", "device-from-front-page", domain=".flipkart.com")
            return _resp(200, {})
        FakeFlipkart.script["/"] = front
        self.connect()
        login = next(c for c in FakeFlipkart.calls if c["path"] == "/login")
        self.assertEqual(login["cookies"].get("T"), "device-from-front-page")
        # Logging in again (here: by hand, a new password) keeps the device Flipkart knows; the old login doesn't go.
        self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json")
        FakeFlipkart.script = {}
        FakeFlipkart.calls = []
        self.connect()
        login = next(c for c in FakeFlipkart.calls if c["path"] == "/login")
        self.assertEqual(login["cookies"].get("T"), "device-from-front-page")
        self.assertNotIn("is_login", login["cookies"])

    def test_one_login_at_a_time_so_an_otp_isnt_cancelled_by_the_next(self):
        self.connected()
        flipkart_seller.mark_expired(A.objects.get(), flipkart_seller.FlipkartError("gone", expired=True))
        with mock.patch("meesho_app.notify.channels", return_value=[]):
            first = self.c.post(f"{self.base}resend/", {"business": self.biz.id}, format="json")
            second = self.c.post(f"{self.base}resend/", {"business": self.biz.id}, format="json")
            self.assertEqual(flipkart_seller.relogin(A.objects.get(), manual=False), None)   # the schedule waits too
        self.assertEqual((first.status_code, first.data["result"]), (200, "otp_sent"))
        self.assertEqual(second.status_code, 409)
        self.assertIn("wait for its OTP", second.data["error"])
        self.assertEqual(sum(1 for c in FakeFlipkart.calls if c["path"] == "/login"), 2)      # connected() + the first
        # After the gap, a new one may be asked.
        from datetime import timedelta
        A.objects.filter(business=self.biz).update(login_started_at=__import__("django.utils.timezone", fromlist=["now"]).now() - timedelta(seconds=61))
        with mock.patch("meesho_app.notify.channels", return_value=[]):
            self.assertEqual(self.c.post(f"{self.base}resend/", {"business": self.biz.id}, format="json").status_code, 200)

    def test_a_refused_password_is_said_plainly(self):
        FakeFlipkart.script["/login"] = lambda s, kw: _resp(401, {"message": "Invalid username or password"})
        r = self.connect()
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (409, "FAILED"))
        self.assertIn("Invalid username or password", r.data["error"])

    def test_flipkart_unreachable(self):
        def down(s, kw):
            raise requests.ConnectionError("no route")
        FakeFlipkart.script["/login"] = down
        r = self.connect()
        self.assertEqual(r.status_code, 409)
        self.assertIn("Couldn't reach Flipkart", r.data["error"])

    def test_no_otp_without_the_password_step(self):
        self.assertEqual(self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json").status_code, 404)

    # ── Reading ──────────────────────────────────────────────────────────
    def test_the_dashboard_is_read_with_the_sessions_csrf_and_location(self):
        r = self.connected()
        self.assertEqual(r.status_code, 200, r.data)
        s = self.me(r.data)["summary"]
        self.assertIn({"label": "today · gross_units", "value": 12}, s["sales"])
        self.assertIn({"label": "yesterday · gross_gmv", "value": 9800}, s["sales"])
        self.assertEqual(s["impressions"], [{"label": "impressions_latest", "value": 5000}, {"label": "impressions_prev", "value": 4200}])
        self.assertEqual(s["out_of_stock"], [{"label": "bring_listing_instock", "value": 7}, {"label": "potential_loss", "value": 130}])
        q = next(c for c in FakeFlipkart.calls if c["path"] == "/napi/graphql")
        self.assertEqual((q["headers"]["fk-csrf-token"], q["headers"]["x-location-id"], q["headers"]["operation-name"]),
                         ("csrf-1", "LOC3695231456da41de87ae9704b810e002", "GetBusinessSummarySalesUnits"))
        self.assertEqual(q["cookies"]["connect.sid"], "SESS-7f3q")

    def test_the_panel_is_opened_after_the_otp_to_get_the_csrf_token(self):
        # As the real Seller Hub does: /verifyOtp logs in, but the CSRF cookie comes with the panel page.
        def verify(s, kw):
            for k, v in (("connect.sid", "SESS-7f3q"), ("sellerId", "41ad149fa06e4194"), ("is_login", "true")):
                s.cookies.set(k, v, domain="seller.flipkart.com")
            return _resp(200, {})
        def panel(s, kw):
            s.cookies.set(flipkart_seller.CSRF_COOKIE, "csrf-from-panel", domain="seller.flipkart.com")
            return _resp(200, {})
        FakeFlipkart.script.update({"/verifyOtp": verify, "/index.html": panel})
        r = self.connected()
        self.assertEqual((self.me(r.data)["status"], self.me(r.data)["status_message"]), ("ACTIVE", ""), r.data)
        q = next(c for c in FakeFlipkart.calls if c["path"] == "/napi/graphql")
        self.assertEqual(q["headers"]["fk-csrf-token"], "csrf-from-panel")
        self.assertLess([c["path"] for c in FakeFlipkart.calls].index("/index.html"),
                        [c["path"] for c in FakeFlipkart.calls].index("/napi/graphql"))

    def test_no_csrf_token_is_said_plainly_not_called_an_ended_session(self):
        def verify(s, kw):
            for k, v in (("connect.sid", "SESS-7f3q"), ("sellerId", "41"), ("is_login", "true")):
                s.cookies.set(k, v, domain="seller.flipkart.com")
            return _resp(200, {})
        FakeFlipkart.script["/verifyOtp"] = verify
        self.connected()
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (200, "ACTIVE"))
        self.assertIn("security token (CSRF)", self.me(r.data)["status_message"])

    def test_a_403_is_said_as_flipkart_said_it_not_called_expired(self):
        self.connected()
        FakeFlipkart.script["/napi/graphql"] = lambda s, kw: _resp(403, {"message": "Forbidden for location"})
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual(self.me(r.data)["status"], "ACTIVE")
        self.assertIn("HTTP 403): Forbidden for location", self.me(r.data)["status_message"])

    # ── Orders ───────────────────────────────────────────────────────────
    def test_the_orders_page_is_read_every_tab_with_its_count(self):
        r = self.connected()
        o = self.me(r.data)["orders"]
        self.assertEqual((o["counts"]["upcoming"], o["counts"]["pendingToDispatch"], o["counts"]["completed"]), (2, 3, 271))
        self.assertEqual({k: len(v) for k, v in o["tabs"].items()},
                         {"pendingToAccept": 2, "pendingToPack": 0, "pendingToDispatch": 3, "inTransit": 1, "pendingService": 0})
        row = o["tabs"]["pendingToDispatch"][1]
        self.assertEqual({k: row[k] for k in ("order_id", "shipment_id", "qty", "price", "dispatch_by", "tracking_id", "courier", "order_item_ids")},
                         {"order_id": "OD21", "shipment_id": "SH21", "qty": 2, "price": 85.0, "dispatch_by": "2026-11-13T12:00:00",
                          "tracking_id": "FMPC21", "courier": "Ekart Logistics", "order_item_ids": ["OI21"]})
        self.assertEqual(row["items"][0]["sku"], "5-inch-golden-plate")
        self.assertIsNone(o["tabs"]["pendingToAccept"][0]["accepted_at"])
        q = next(c for c in FakeFlipkart.calls if c["path"] == "/orchestrator/graphql")
        self.assertEqual((q["headers"]["x-user-id"], q["headers"]["x-client-id"], q["headers"]["fk-csrf-token"]),
                         ("41ad149fa06e4194", "SD", "csrf-1"))
        self.assertEqual(q["json"]["variables"]["input"]["params"]["seller_id"], "41ad149fa06e4194")
        self.assertIsNotNone(A.objects.get().orders_at)

    def test_every_page_of_a_tab_is_read(self):
        self.connected()
        with mock.patch.object(flipkart_seller, "ORDER_PAGE", 2):
            self.c.post(f"{self.base}refresh/")
        o = A.objects.get().orders
        self.assertEqual([r["order_id"] for r in o["tabs"]["pendingToDispatch"]], ["OD20", "OD21", "OD22"])
        pages = [c["json"]["variables"]["input"]["paginationInput"]["pageNum"] for c in FakeFlipkart.calls
                 if c["path"] == "/orchestrator/graphql" and c["json"]["variables"]["input"].get("status") == "pendingToDispatch"
                 and "paginationInput" in c["json"]["variables"]["input"]]
        self.assertEqual(pages[-2:], [1, 2])
        self.assertEqual(o["cut"], [])
        with mock.patch.object(flipkart_seller, "ORDER_PAGE", 1), mock.patch.object(flipkart_seller, "ORDER_PAGES", 2):
            self.c.post(f"{self.base}refresh/")
        self.assertEqual(A.objects.get().orders["cut"], ["pendingToDispatch"])          # more than it reads: said so

    def test_an_orders_error_keeps_the_dashboard_and_the_last_orders(self):
        self.connected()
        before = A.objects.get().orders
        FakeFlipkart.orders = staticmethod(lambda kw: _resp(200, {"data": None, "graphErrors": [{"message": "orders down"}]}))
        try:
            r = self.c.post(f"{self.base}refresh/")
        finally:
            FakeFlipkart.orders = staticmethod(_orders)
        self.assertEqual(self.me(r.data)["status"], "ACTIVE")
        self.assertIn("orders: Flipkart said: orders down", self.me(r.data)["status_message"])
        self.assertEqual(A.objects.get().orders, before)
        self.assertTrue(self.me(r.data)["summary"]["sales"])

    def test_an_ended_session_on_the_orders_page_marks_it_expired(self):
        self.connected()
        FakeFlipkart.orders = staticmethod(lambda kw: _resp(401, {}))
        try:
            r = self.c.post(f"{self.base}refresh/")
        finally:
            FakeFlipkart.orders = staticmethod(_orders)
        self.assertEqual(self.me(r.data)["status"], "EXPIRED")

    def test_renewed_cookies_are_kept(self):
        self.connected()
        def renew(s, kw):
            s.cookies.set("connect.sid", "renewed", domain="seller.flipkart.com")
            return _resp(200, {"data": {}})
        FakeFlipkart.script["/napi/graphql"] = renew
        self.assertEqual(self.c.post(f"{self.base}refresh/").status_code, 200)
        self.assertEqual(json.loads(meesho_sync.decrypt(A.objects.get().cookies_enc))["connect.sid"], "renewed")

    def test_an_ended_session_marks_the_account_expired(self):
        self.connected()
        FakeFlipkart.script["/napi/graphql"] = lambda s, kw: _resp(401, {"message": "Unauthorized"})
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (409, "EXPIRED"))
        self.assertIn("new OTP", r.data["error"])

    def test_the_otc_is_read_and_shown_with_the_account(self):
        self.connected()
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual(self.me(r.data)["otc"]["details"], [{"type": "PICKUP", "otc": "4821", "flow": "FORWARD"}])
        call = next(c for c in FakeFlipkart.calls if (c["json"] or {}).get("operationName") == "sfs_getOTC")
        self.assertEqual(call["json"]["variables"], {"locationId": "LOC3695231456da41de87ae9704b810e002", "flow": "FORWARD"})

    def test_a_logout_is_checked_again_before_it_is_believed(self):
        self.connected()
        seen = []
        def once(s, kw):                       # the first read finds the token lapsed; after the panel is opened, fine
            seen.append(1)
            return _resp(401, {"message": "Unauthorized"}) if len(seen) == 1 else _resp(200, {"data": {}})
        FakeFlipkart.script["/napi/graphql"] = once
        FakeFlipkart.calls = []
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (200, "ACTIVE"))
        paths = [c["path"] for c in FakeFlipkart.calls]
        i = paths.index("/napi/graphql")
        self.assertEqual(paths[i + 1:i + 3], ["/index.html", "/getFeaturesForSeller"])     # re-opened, then asked again

    def test_a_logged_out_account_gets_a_new_otp_and_one_alert(self):
        self.connected()
        FakeFlipkart.script["/napi/graphql"] = lambda s, kw: _resp(401, {"message": "Unauthorized"})
        with mock.patch("meesho_app.notify.channels", return_value=["telegram"]), mock.patch("meesho_app.notify.send") as send:
            self.c.post(f"{self.base}refresh/")
            a = A.objects.get()
            self.assertEqual(a.status, "EXPIRED")
            self.assertIsNotNone(a.logged_out_at)
            flipkart_seller.mark_expired(a, flipkart_seller.FlipkartError("again", expired=True))   # a second sighting
            self.assertEqual(send.call_count, 0)                  # the alert comes with the OTP
            call_command("flipkart_refresh", stdout=__import__("io").StringIO())
            call_command("flipkart_refresh", stdout=__import__("io").StringIO())     # not again so soon
        self.assertEqual(send.call_count, 1)
        self.assertIn("Flipkart OTP sent", send.call_args[0][0])
        self.assertIn("enter it in the app", send.call_args[0][1])
        a = A.objects.get()
        self.assertEqual((a.status, a.relogin_tries), ("OTP_SENT", 1))
        self.assertIsNotNone(a.expired_alert_at)
        # The OTP finishes it as ever, and the lapse is forgotten.
        FakeFlipkart.script = {}
        self.assertEqual(self.me(self.c.post(f"{self.base}otp/", {"otp": "193575"}, format="json").data)["status"], "ACTIVE")
        a = A.objects.get()
        self.assertEqual((a.relogin_tries, a.logged_out_at), (0, None))

    def test_logging_in_again_keeps_the_device_and_may_go_straight_in(self):
        self.connected()
        a = A.objects.get()
        jar = json.loads(meesho_sync.decrypt(a.cookies_enc))
        jar["T"] = "device-123"
        a.cookies_enc = meesho_sync.encrypt(json.dumps(jar))
        a.save()
        flipkart_seller.mark_expired(a, flipkart_seller.FlipkartError("gone", expired=True))
        def straight_in(s, kw):
            s.cookies.set("is_login", "true", domain="seller.flipkart.com")
            s.cookies.set("sellerId", "41ad149fa06e4194", domain="seller.flipkart.com")
            return _resp(200, {})
        FakeFlipkart.script["/login"] = straight_in
        FakeFlipkart.calls = []
        with mock.patch("meesho_app.notify.channels", return_value=["telegram"]), mock.patch("meesho_app.notify.send") as send:
            out = __import__("io").StringIO()
            call_command("flipkart_refresh", stdout=out)
        self.assertEqual(json.loads(out.getvalue()), {str(self.biz.id): "logged in again"})
        login = next(c for c in FakeFlipkart.calls if c["path"] == "/login")
        self.assertEqual(login["cookies"].get("T"), "device-123")            # the device Flipkart knows
        self.assertNotIn("is_login", login["cookies"])                       # not the old login
        self.assertNotIn("connect.sid", login["cookies"])
        a = A.objects.get()
        self.assertEqual((a.status, a.logged_out_at, a.relogin_tries), ("ACTIVE", None, 0))
        send.assert_not_called()                                             # nobody needed to do anything

    def test_an_otp_not_entered_is_sent_again_less_and_less_often(self):
        from datetime import timedelta
        from django.utils import timezone
        self.connected()
        a = A.objects.get()
        flipkart_seller.mark_expired(a, flipkart_seller.FlipkartError("gone", expired=True))
        now = timezone.now()
        self.assertLessEqual(flipkart_seller.next_relogin_at(A.objects.get()), now)          # at once
        waits = []
        for tries in (1, 2, 3, 4, 5, 6):
            A.objects.filter(pk=a.pk).update(status="OTP_SENT", otp_sent_at=now, relogin_tries=tries)
            waits.append(flipkart_seller.next_relogin_at(A.objects.get()) - now)
        self.assertEqual([w / timedelta(minutes=1) for w in waits], [30, 60, 120, 240, 360, 360])
        A.objects.filter(pk=a.pk).update(otp_sent_at=now - timedelta(hours=7))
        FakeFlipkart.calls = []
        call_command("flipkart_refresh", stdout=__import__("io").StringIO())
        self.assertIn("/login", [c["path"] for c in FakeFlipkart.calls])
        self.assertEqual(A.objects.get().relogin_tries, 7)

    def test_a_refused_relogin_stays_logged_out_to_be_tried_again(self):
        self.connected()
        flipkart_seller.mark_expired(A.objects.get(), flipkart_seller.FlipkartError("gone", expired=True))
        FakeFlipkart.script["/login"] = lambda s, kw: _resp(429, {"message": "Too many attempts"})
        with mock.patch("meesho_app.notify.channels", return_value=["telegram"]), mock.patch("meesho_app.notify.send") as send:
            call_command("flipkart_refresh", stdout=__import__("io").StringIO())
        a = A.objects.get()
        self.assertEqual((a.status, a.relogin_tries), ("EXPIRED", 1))
        self.assertIn("Too many attempts", a.status_message)
        self.assertIn("refused", send.call_args[0][1])
        self.assertGreater(flipkart_seller.next_relogin_at(a), a.updated_at)

    def test_the_banner_lists_logins_needing_an_otp_and_sends_a_new_one(self):
        self.connected()
        self.assertEqual(self.c.get(f"{self.base}login-state/").data["accounts"], [])
        flipkart_seller.mark_expired(A.objects.get(), flipkart_seller.FlipkartError("gone", expired=True))
        d = self.c.get(f"{self.base}login-state/").data
        self.assertEqual([(x["business_name"], x["status"]) for x in d["accounts"]], [("Rudam", "EXPIRED")])
        self.assertTrue(d["is_admin"])
        self.assertNotIn("secret-pw", json.dumps(d, default=str))
        with mock.patch("meesho_app.notify.channels", return_value=[]):
            r = self.c.post(f"{self.base}resend/", {"business": self.biz.id}, format="json")
        self.assertEqual((r.status_code, r.data["result"]), (200, "otp_sent"))
        self.assertEqual(self.c.get(f"{self.base}login-state/").data["accounts"][0]["status"], "OTP_SENT")
        member = User.objects.create_user(username="m", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=member, business=self.biz)
        set_user_rule(member, ["/flipkart-seller"])
        c = APIClient(); c.force_authenticate(member)
        self.assertFalse(c.get(f"{self.base}login-state/").data["is_admin"])
        self.assertEqual(c.post(f"{self.base}resend/", {"business": self.biz.id}, format="json").status_code, 403)
        set_user_rule(member, ["/orders"])
        self.assertEqual(c.get(f"{self.base}login-state/").status_code, 403)     # not their page: no banner

    def test_the_session_is_renewed_hourly_by_the_schedule(self):
        import io
        self.connected()
        for _ in range(2):
            call_command("flipkart_refresh", stdout=io.StringIO())
        a = A.objects.get()
        self.assertIsNotNone(a.keepalive_at)
        first = a.keepalive_at
        call_command("flipkart_refresh", stdout=io.StringIO())     # not again within the hour
        self.assertEqual(A.objects.get().keepalive_at, first)

    def test_a_graphql_error_on_one_read_keeps_the_others(self):
        self.connected()
        def partly(s, kw):
            if kw["json"]["operationName"] == "GetBusinessSummaryImpressions":
                return _resp(200, {"errors": [{"message": "field not available"}]})
            return _resp(200, {"data": {"x": {"result": {"n": 1}}}})
        FakeFlipkart.script["/napi/graphql"] = partly
        r = self.c.post(f"{self.base}refresh/")
        self.assertEqual((r.status_code, self.me(r.data)["status"]), (200, "ACTIVE"))
        self.assertIn("impressions: Flipkart said: field not available", self.me(r.data)["status_message"])
        self.assertNotIn("impressions", self.me(r.data)["summary"])
        self.assertEqual(self.me(r.data)["summary"]["sales"], [{"label": "x · n", "value": 1}])

    def test_the_schedule_refreshes_every_connected_account(self):
        self.connected()
        import io
        out = io.StringIO()
        call_command("flipkart_refresh", stdout=out)
        self.assertEqual(json.loads(out.getvalue()), {str(self.biz.id): "ok"})
        FakeFlipkart.script["/napi/graphql"] = lambda s, kw: _resp(302, {}, {"location": "/login"})
        out = io.StringIO()
        call_command("flipkart_refresh", stdout=out)
        # Logged out: checked twice, then logged in again at once — Flipkart asks for the OTP.
        self.assertEqual(json.loads(out.getvalue()), {str(self.biz.id): "OTP sent"})
        self.assertEqual(A.objects.get().status, "OTP_SENT")
        out = io.StringIO()
        call_command("flipkart_refresh", stdout=out)
        self.assertEqual(json.loads(out.getvalue()), {str(self.biz.id): "waiting for the OTP"})

    # ── Settings and access ──────────────────────────────────────────────
    def test_location_disconnect_and_who_may_do_what(self):
        self.connected()
        self.assertEqual(self.c.patch(self.base, {"location_id": "nope"}, format="json").status_code, 400)
        self.assertEqual(self.me(self.c.patch(self.base, {"location_id": "LOCabc123456"}, format="json").data)["location_id"], "LOCabc123456")
        member = User.objects.create_user(username="m", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=member, business=self.biz)
        set_user_rule(member, ["/flipkart-seller"])
        c = APIClient(); c.force_authenticate(member)
        self.assertEqual(self.me(c.get(self.base).data)["connected"], True)                 # sees it
        self.assertEqual(c.post(f"{self.base}refresh/").status_code, 200)          # may read it now
        self.assertEqual(c.post(f"{self.base}connect/", {"username": "1", "password": "x"}, format="json").status_code, 403)
        self.assertEqual(c.delete(self.base).status_code, 403)
        set_user_rule(member, ["/orders"])
        self.assertEqual(c.get(self.base).status_code, 403)                         # not their page
        self.assertEqual(self.me(self.c.delete(self.base).data)["connected"], False)
        self.assertFalse(A.objects.exists())

    # ── Several businesses, one Seller Hub login each ────────────────────
    def two(self):
        other = Business.objects.create(name="Cosmify")
        Membership.objects.create(user=self.admin, business=other)
        return other

    def test_each_business_has_its_own_login_and_their_orders_come_together(self):
        other = self.two()
        d = self.c.get(self.base).data
        mine = [a for a in d["accounts"] if a["business"] in (self.biz.id, other.id)]
        self.assertEqual([(a["business_name"], a["connected"]) for a in mine], [("Rudam", False), ("Cosmify", False)])
        self.assertEqual(d["accounts"][0]["business"], self.biz.id)                # the one on screen first
        self.connected()                                                    # Rudam
        r = self.c.post(f"{self.base}connect/", {"business": other.id, "username": "9000000002", "password": "pw2"}, format="json")
        self.assertEqual(self.me(r.data, other)["status"], "OTP_SENT")
        self.assertEqual(self.me(r.data)["status"], "ACTIVE")                # Rudam untouched
        def verify_other(s, kw):
            for k, v in (("connect.sid", "SESS-cosmify"), ("sellerId", "c0ffee0000000002"), ("is_login", "true"),
                         (flipkart_seller.CSRF_COOKIE, "csrf-2")):
                s.cookies.set(k, v, domain="seller.flipkart.com")
            return _resp(200, {})
        FakeFlipkart.script["/verifyOtp"] = verify_other
        r = self.c.post(f"{self.base}otp/", {"business": other.id, "otp": "111111"}, format="json")
        self.assertEqual((r.status_code, self.me(r.data, other)["seller_id"]), (200, "c0ffee0000000002"), r.data)
        accounts = {a.business_id: a for a in A.objects.all()}
        self.assertEqual((accounts[self.biz.id].seller_id, accounts[other.id].seller_id), ("41ad149fa06e4194", "c0ffee0000000002"))
        # Each read goes as its own seller, with its own session.
        FakeFlipkart.calls = []
        self.assertEqual(self.c.post(f"{self.base}refresh/").status_code, 200)
        sellers = {c["headers"].get("x-user-id") for c in FakeFlipkart.calls if c["path"] == "/orchestrator/graphql"}
        self.assertEqual(sellers, {"41ad149fa06e4194", "c0ffee0000000002"})
        sessions = {c["cookies"]["connect.sid"] for c in FakeFlipkart.calls if c["path"] == "/orchestrator/graphql"}
        self.assertEqual(sessions, {"SESS-7f3q", "SESS-cosmify"})
        d = self.c.get(self.base).data
        self.assertTrue(all(self.me(d, b)["orders"]["tabs"]["pendingToDispatch"] for b in (self.biz, other)))

    def test_one_business_logging_in_again_or_disconnecting_leaves_the_other(self):
        other = self.two()
        self.connected()
        self.c.post(f"{self.base}connect/", {"business": other.id, "username": "9000000002", "password": "pw2"}, format="json")
        r = self.c.delete(self.base, {"business": other.id}, format="json")
        self.assertEqual((self.me(r.data, other)["connected"], self.me(r.data)["connected"]), (False, True))
        self.assertEqual(list(A.objects.values_list("business_id", flat=True)), [self.biz.id])

    def test_the_same_flipkart_login_or_seller_cant_be_on_two_businesses(self):
        other = self.two()
        self.connected()
        r = self.c.post(f"{self.base}connect/", {"business": other.id, "username": "8273343222", "password": "x"}, format="json")
        self.assertEqual(r.status_code, 409)
        self.assertIn("already connected for Rudam", r.data["error"])
        # A different login that turns out to be the same Flipkart seller.
        self.c.post(f"{self.base}connect/", {"business": other.id, "username": "other@x.in", "password": "x"}, format="json")
        r = self.c.post(f"{self.base}otp/", {"business": other.id, "otp": "193575"}, format="json")
        self.assertEqual((r.status_code, self.me(r.data, other)["status"]), (409, "FAILED"))
        self.assertIn("already connected for Rudam", r.data["error"])
        self.assertEqual(self.me(r.data)["status"], "ACTIVE")

    def test_a_business_not_yours_cant_be_connected_or_seen(self):
        stranger = Business.objects.create(name="Elsewhere")
        member = User.objects.create_user(username="m2", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=member, business=self.biz)
        set_user_rule(member, ["/flipkart-seller"])
        c = APIClient(); c.force_authenticate(member)
        self.assertEqual([a["business"] for a in c.get(self.base).data["accounts"]], [self.biz.id])
        r = self.c.post(f"{self.base}connect/", {"business": 999999, "username": "1", "password": "x"}, format="json")
        self.assertEqual(r.status_code, 403)
        self.assertFalse(A.objects.filter(business=stranger).exists())

    def test_never_served_from_the_api_cache(self):
        # The page combines businesses and is written by the refresh job — a cached answer would be stale.
        from django.core.cache import caches
        from django.test import override_settings
        from .test_api_cache import LOCMEM, jwt_client
        self.connected()
        with override_settings(CACHES=LOCMEM, API_CACHE_ENABLED=True):
            caches["api"].clear()
            c = jwt_client(self.admin)
            read = lambda: self.me(json.loads(c.get(self.base).content))["status"]
            self.assertEqual(read(), "ACTIVE")
            A.objects.filter(business=self.biz).update(status="EXPIRED")          # as the job writes it: no signals
            self.assertEqual(read(), "EXPIRED")
