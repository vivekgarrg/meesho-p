"""Meesho Orders → Order linking: AWB ↔ packet, PACKED in Order Scan, couriers, and the log."""

import json
from datetime import timedelta
import os
from unittest import mock

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from . import meesho_linking, meesho_sync, views
from .models import (LabelOrder, MeeshoAccount, MeeshoCourier, MeeshoLinkLog, MeeshoPacketLink, MeeshoSyncSnapshot,
                     ScannedOrder)


KEY = __import__("base64").b64encode(b"k" * 32).decode()


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class OrderLinkingTests(TestCase):
    def setUp(self):
        # Meesho takes every link unless a test says otherwise.
        self.submit_patch = mock.patch.object(meesho_linking, "_meesho_submit", return_value=("SUCCESS", "req-1"))
        self.submit = self.submit_patch.start()
        self.addCleanup(self.submit_patch.stop)
        # Parcels Meesho already shows linked are adopted on every read (AdoptLinkedOnMeeshoTests);
        # off here, so these tests see only what the desk scanned.
        if getattr(self, "adopt", False) is False:
            p = mock.patch.object(meesho_linking, "adopt_meesho_links", return_value=0)
            p.start()
            self.addCleanup(p.stop)
        self.biz = Business.objects.create(name="Cosmify")
        self.user = User.objects.create_user(username="desk", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=self.user, business=self.biz)
        acct = MeeshoAccount.objects.create(business=self.biz, phone_number="9000000001", password_enc="v1:x", status="ACTIVE")
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_ready_to_ship", http_status=200, fetched_at=timezone.now(), payload=[
            {"sub_order_num": "11_1", "sku": "lota", "awb": "VL1001", "packet_id": "KP4AUSE32034836", "carrier_id": 19},
            {"sub_order_num": "12_1", "sku": "diya", "awb": "VL1002", "packet_id": "KP2SECT43976500", "carrier_id": 19},
            {"sub_order_num": "13_1", "sku": "thali", "awb": "DL2001", "carrier_id": 4},
        ])
        today = views._current_business_date()
        for oid, awb, courier in (("11_1", "VL1001", "Valmo"), ("12_1", "VL1002", "Valmo"), ("13_1", "DL2001", "Delhivery")):
            LabelOrder.objects.create(order_id=oid, awb_number=awb, courier_name=courier, uploaded_date=today, business=self.biz, sku="x")
        self.c = APIClient()
        self.c.force_authenticate(self.user)
        self.base = f"/api/business/{self.biz.id}/meesho-orders/linking/"

    def link(self, awb, packet, **kw):
        return self.c.post(self.base, {"awb": awb, "packet_id": packet, **kw}, format="json")

    def test_a_link_is_checked_stored_and_marks_the_parcel_packed(self):
        MeeshoCourier.objects.create(carrier_id=19, name="Valmo")
        r = self.link(" vl1001 ", "kp4ause32034836")                              # as a scanner might send it
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual((r.data["link"]["check"], r.data["link"]["courier"], r.data["link"]["sub_order_no"]), ("MATCH", "Valmo", "11_1"))
        scan = ScannedOrder.objects.get(business=self.biz, sub_order_no="11_1")
        self.assertEqual(scan.status, ScannedOrder.STATUS_PACKED)                  # packed in Order Scan
        link = MeeshoPacketLink.objects.get()
        self.assertEqual((link.awb_number, link.packet_id, link.scanned_order_id, link.carrier_id), ("VL1001", "KP4AUSE32034836", scan.pk, 19))
        self.assertTrue(MeeshoLinkLog.objects.get().ok)
        d = self.c.get(self.base).data
        self.assertEqual((d["count"], d["matched"], d["by_courier"]), (1, 1, [{"courier": "Valmo", "count": 1}]))

    def test_scanned_the_other_way_round_still_links(self):
        self.assertEqual(self.link("KP4AUSE32034836", "VL1001").status_code, 201)

    def test_a_packet_meesho_doesnt_have_for_that_awb_is_refused_unless_linked_anyway(self):
        r = self.link("VL1001", "KP2SECT43976500")
        self.assertEqual((r.status_code, r.data["code"], r.data["can_override"]), (409, "packet_mismatch", True))
        self.assertFalse(ScannedOrder.objects.exists())                           # nothing marked packed
        log = MeeshoLinkLog.objects.get()
        self.assertEqual((log.ok, log.details["meesho_packet"]), (False, "KP4AUSE32034836"))
        r = self.link("VL1001", "KP2SECT43976500", override=True)
        self.assertEqual((r.status_code, r.data["link"]["check"]), (201, "OVERRIDDEN"))

    def test_a_packet_already_linked_to_another_awb_is_refused(self):
        self.link("DL2001", "KP9ZZZZ12345678")                                    # Meesho knows no packet for it yet
        r = self.link("VL1002", "KP9ZZZZ12345678", override=False)
        self.assertEqual(r.data["code"], "packet_mismatch")                        # Meesho has another packet for VL1002
        MeeshoSyncSnapshot.objects.update(payload=[{"sub_order_num": "12_1", "awb": "VL1002", "carrier_id": 19}],
                                          fetched_at=timezone.now())                # as every sync writes it
        r = self.link("VL1002", "KP9ZZZZ12345678")
        self.assertEqual((r.status_code, r.data["code"], r.data["other_awb"]), (409, "packet_taken", "DL2001"))

    def test_the_days_parcels_linked_and_left_per_courier(self):
        plan = self.c.get(self.base).data["plan"]
        # Nothing scanned here yet: Meesho's lists showing packets for VL1001 / VL1002 count nothing — only pointed out.
        self.assertEqual((plan["total"], plan["linked"], plan["left"], plan["on_meesho_only"]), (3, 0, 3, 2))
        self.assertEqual({c["courier"]: (c["linked"], c["left"]) for c in plan["by_courier"]},
                         {"Valmo": (0, 2), "Delhivery": (0, 1)})
        r = self.link("DL2001", "KP9ZZZZ12345678")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual((r.data["product"]["sku"], r.data["product"]["qty"], r.data["product"]["sub_order_no"]), ("x", 1, "13_1"))
        self.assertIsInstance(r.data["ms"], int)
        self.assertEqual((r.data["counts"]["count"], r.data["counts"]["plan"]["linked"]), (1, 1))     # in the link's own answer
        plan = self.c.get(self.base).data["plan"]
        self.assertEqual((plan["linked"], plan["left"]), (1, 2))
        self.assertEqual({c["courier"]: (c["linked"], c["left"]) for c in plan["by_courier"]},
                         {"Valmo": (0, 2), "Delhivery": (1, 0)})
        self.assertNotIn("DL2001", [o["awb"] for o in plan["left_orders"]])

    def test_only_the_labels_downloaded_here_make_the_days_total(self):
        # Meesho's Ready to ship also holds parcels whose labels were downloaded elsewhere or on earlier days:
        # none of them are in the day's total.
        snap = MeeshoSyncSnapshot.objects.get(endpoint="orders_ready_to_ship")
        snap.payload = snap.payload + [
            {"sub_order_num": "21_1", "sku": "kadai", "awb": "VL3001", "carrier_id": 19, "quantity": 2, "label": "Downloaded"},
            {"sub_order_num": "22_1", "sku": "tawa", "awb": "VL3002", "carrier_id": 19, "label": "Not Downloaded"},
        ]
        snap.save()
        d = self.c.get(self.base).data["plan"]
        self.assertEqual((d["downloaded"], d["total"], d["linked"], d["left"]), (3, 3, 0, 3))
        self.assertNotIn("VL3001", [o["awb"] for o in d["left_orders"]])

    def test_two_downloads_in_one_packing_day_are_one_total(self):
        # A download at 5 pm and another before 1 pm the next morning fall in the same packing day.
        day = views._current_business_date()
        LabelOrder.objects.create(order_id="31_1", awb_number="VL4001", courier_name="Valmo", uploaded_date=day, business=self.biz, sku="y")
        LabelOrder.objects.create(order_id="32_1", awb_number="VL4002", courier_name="Valmo", uploaded_date=day - timedelta(days=1),
                                  business=self.biz, sku="y")                      # yesterday's: not today's
        d = self.c.get(self.base).data["plan"]
        self.assertEqual((d["downloaded"], d["total"]), (4, 4))

    def test_every_green_scan_counts_at_once_and_stays_until_cancelled(self):
        counts = f"{self.base}counts/"
        self.assertEqual(self.c.get(counts).data["count"], 0)
        for n, (awb, packet) in enumerate((("VL1001", "KP4AUSE32034836"), ("VL1002", "KP2SECT43976500"),
                                           ("DL2001", "KP9ZZZZ12345678")), start=1):
            r = self.link(awb, packet)
            self.assertEqual(r.status_code, 201, r.data)
            self.assertEqual(r.data["counts"]["count"], n)                          # each scan's answer has it
            self.assertEqual(self.c.get(counts).data["count"], n)                    # and so does anyone else's screen
        d = self.c.get(counts).data
        self.assertEqual((d["plan"]["total"], d["plan"]["linked"], d["plan"]["left"]), (3, 3, 0))
        # A refused scan adds nothing.
        self.submit.return_value = ("FAILED", "req-2")
        LabelOrder.objects.create(order_id="14_1", awb_number="DL2002", courier_name="Delhivery",
                                  uploaded_date=views._current_business_date(), business=self.biz, sku="y")
        self.assertEqual(self.link("DL2002", "KP7YYYY12345678").status_code, 409)
        self.assertEqual(self.c.get(counts).data["count"], 3)
        # Cancelled after packing: no longer counted packed.
        acct = MeeshoAccount.objects.get()
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_cancelled", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": "12_1"}])
        d = self.c.get(counts).data
        self.assertEqual((d["count"], d["cancelled_after"], d["plan"]["linked"], d["plan"]["cancelled"]), (2, 1, 2, 1))
        self.assertEqual(self.c.get(self.base).data["count"], 2)

    def test_a_green_scan_not_on_the_days_labels_counts_packed_but_not_in_the_total(self):
        LabelOrder.objects.filter(awb_number="DL2001").delete()
        self.assertEqual(self.link("DL2001", "KP9ZZZZ12345678").status_code, 201)
        d = self.c.get(f"{self.base}counts/").data
        # Packed today, but not in the downloaded labels' total — said apart.
        self.assertEqual((d["count"], d["plan"]["total"], d["plan"]["linked"], d["plan"]["not_on_labels"]), (1, 2, 0, 1))

    def test_a_search_doesnt_change_the_count(self):
        self.link("VL1001", "KP4AUSE32034836")
        self.link("DL2001", "KP9ZZZZ12345678")
        d = self.c.get(self.base, {"q": "VL1001"}).data
        self.assertEqual((d["count"], len(d["links"])), (2, 1))

    def test_a_cancelled_label_is_not_left_to_link(self):
        acct = MeeshoAccount.objects.get()
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_cancelled", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": "13_1"}])
        plan = self.c.get(self.base).data["plan"]
        self.assertEqual((plan["total"], plan["left"], plan["cancelled"]), (2, 2, 0))       # 13_1 cancelled before it was scanned: not counted at all
        self.assertEqual(self.link("DL2001", "KP9ZZZZ12345678").data["code"], "cancelled")

    def test_the_kept_alive_connection_keeps_no_cookies(self):
        # Each business's session goes in its own cookie header; nothing Meesho sets is carried to another.
        self.assertTrue(meesho_linking._HTTP.cookies._policy.is_not_allowed(".meesho.com"))
        meesho_linking._HTTP.cookies.clear()
        self.assertEqual(len(meesho_linking._HTTP.cookies), 0)

    def test_an_expired_session_links_through_another_business_on_the_desk(self):
        self.submit_patch.stop()
        other = Business.objects.create(name="Rudam")
        Membership.objects.create(user=self.user, business=other)
        mine = MeeshoAccount.objects.get(business=self.biz)
        mine.cookies_enc = meesho_sync.encrypt(json.dumps({"connect.sid": "expired"}))
        mine.save()
        MeeshoAccount.objects.create(business=other, phone_number="9000000002", password_enc="v1:x", status="ACTIVE",
                                     supplier_id="77", supplier_identifier="rudam",
                                     cookies_enc=meesho_sync.encrypt(json.dumps({"connect.sid": "fresh"})))
        ok = mock.Mock(status_code=200, text="{}")
        ok.json.return_value = {"request_id": "r1", "status_code": "SUCCESS"}
        expired = mock.Mock(status_code=463, text="{}", json=lambda: {})
        with mock.patch.object(meesho_linking._HTTP, "post", side_effect=[expired, ok]) as post:
            r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(r.data["via"], "Rudam")
        self.assertEqual(r.data["link"]["business_name"], "Cosmify")                 # still Cosmify's parcel
        self.assertEqual([c.kwargs["headers"]["identifier"] for c in post.call_args_list][1], "rudam")
        self.assertIn("connect.sid=fresh", post.call_args_list[1].kwargs["headers"]["cookie"])

    def test_a_refusal_from_meesho_is_not_tried_again_elsewhere(self):
        other = Business.objects.create(name="Rudam")
        Membership.objects.create(user=self.user, business=other)
        MeeshoAccount.objects.create(business=other, phone_number="9000000002", password_enc="v1:x", status="ACTIVE")
        self.submit.return_value = ("ERR_INVALID_PACKET_ID", "r2")
        r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual(r.data["code"], "meesho_refused")
        self.assertEqual(self.submit.call_count, 1)

    def test_links_filed_under_two_days_in_one_evening_all_show(self):
        from datetime import timedelta
        self.link("VL1001", "KP4AUSE32034836")
        self.link("DL2001", "KP9ZZZZ12345678")
        # The first scan counted toward the previous day's list (its label was on it); the next started the new day.
        MeeshoPacketLink.objects.filter(awb_number="VL1001").update(pack_day=views._current_business_date() - timedelta(days=1))
        d = self.c.get(self.base).data
        self.assertEqual((d["count"], sorted(l["awb"] for l in d["links"])), (2, ["DL2001", "VL1001"]))

    def test_linked_orders_ready_to_ship_then_shipped(self):
        self.link("VL1001", "KP4AUSE32034836")
        url = f"/api/business/{self.biz.id}/order-scan/linked/"
        d = self.c.get(url).data
        self.assertEqual((d["summary"]["ready_to_ship"], d["rows"][0]["awb"], d["rows"][0]["state"]), (1, "VL1001", "ready_to_ship"))
        # Meesho moves it from Ready to ship to Shipped.
        acct = MeeshoAccount.objects.get()
        MeeshoSyncSnapshot.objects.filter(endpoint="orders_ready_to_ship").update(payload=[], fetched_at=timezone.now())
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_shipped", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": "11_1", "awb": "VL1001", "packet_id": "KP4AUSE32034836"}])
        d = self.c.get(url, {"state": "shipped"}).data
        self.assertEqual((d["summary"]["shipped"], d["summary"]["ready_to_ship"], [r["awb"] for r in d["rows"]]), (1, 0, ["VL1001"]))
        so = ScannedOrder.objects.get(awb_number="VL1001")
        self.assertEqual((so.status, so.ship_status), ("DISPATCHED", "SHIPPED"))

    def test_bad_scans_are_refused_and_logged(self):
        for awb, packet, code in (("VL1001", "", "missing"), ("VL1001", "12345", "not_a_packet"),
                                  ("KP4AUSE32034836", "KP2SECT43976500", "two_packets"), ("NOPE999", "KP1AAAAAA11", "unknown_awb")):
            r = self.link(awb, packet)
            self.assertEqual(r.data["code"], code, (awb, packet))
        self.assertEqual(MeeshoLinkLog.objects.filter(ok=False).count(), 4)
        self.assertFalse(ScannedOrder.objects.exists())

    def test_a_failure_is_retried_from_the_log_with_the_value_put_right(self):
        r = self.link("VL1001", "KP2SECT43976500")                                # wrong packet scanned
        log_id = r.data["log_id"]
        logs = self.c.get(self.base + "logs/?errors=1").data
        self.assertEqual([l["id"] for l in logs["logs"]], [log_id])
        r = self.c.post(f"{self.base}logs/{log_id}/", {"packet_id": "KP4AUSE32034836"}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        self.assertTrue(MeeshoLinkLog.objects.get(pk=log_id).resolved)
        self.assertEqual(self.c.get(self.base + "logs/?errors=1").data["logs"], [])
        self.assertEqual(MeeshoLinkLog.objects.filter(action="RETRY", ok=True).count(), 1)

    def test_couriers_are_learned_from_shipments_and_their_labels(self):
        r = self.c.post(self.base + "couriers/refresh/")
        self.assertEqual(r.status_code, 200, r.data)
        names = {c.carrier_id: (c.name, c.shipments_seen) for c in MeeshoCourier.objects.all()}
        self.assertEqual(names, {19: ("Valmo", 2), 4: ("Delhivery", 1)})
        self.assertEqual(MeeshoLinkLog.objects.get().action, "COURIERS")

    def test_meesho_already_having_the_link_is_an_error_and_marks_nothing_packed(self):
        self.submit.return_value = ("ERR_ALREADY_LINKED_AWB_AND_PACKET_ID", "req-2")
        r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual((r.status_code, r.data["code"]), (409, "already_linked"))
        self.assertIn("scan the next order", r.data["error"])
        self.assertFalse(MeeshoPacketLink.objects.exists())                         # only a link made now is stored
        self.assertFalse(ScannedOrder.objects.exists())                             # …and marks the parcel packed
        log = MeeshoLinkLog.objects.get()
        self.assertEqual((log.ok, log.details["meesho_code"]), (False, "ERR_ALREADY_LINKED_AWB_AND_PACKET_ID"))

    def test_a_cancelled_order_is_refused_at_linking_and_never_counted(self):
        acct = MeeshoAccount.objects.get(business=self.biz)
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_cancelled", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": "13_1", "tab": "cancelled"}])
        r = self.link("DL2001", "KP9ZZZZ12345678")
        self.assertEqual((r.status_code, r.data["code"]), (409, "cancelled"))
        self.assertIn("cancelled on Meesho", r.data["error"])
        self.submit.assert_not_called()                                             # not even sent to Meesho
        self.assertFalse(ScannedOrder.objects.exists())
        self.assertFalse(MeeshoPacketLink.objects.exists())

    def test_any_failure_answer_from_meesho_marks_nothing_packed(self):
        for code in ("FAILED", "INVALID_AWB", "ERR_SOMETHING"):
            self.submit.return_value = (code, "req")
            r = self.link("VL1001", "KP4AUSE32034836")
            self.assertEqual(r.status_code, 409, code)
        self.assertFalse(ScannedOrder.objects.exists())

    def test_an_awb_barcode_with_a_routing_code_after_the_bar_links_by_the_awb(self):
        r = self.link("VL1001|0G349GGK", "KP4AUSE32034836")                          # as some couriers' labels encode it
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self.submit.call_args.args[1:3], ("VL1001", "KP4AUSE32034836"))   # Meesho is sent the AWB alone
        self.assertEqual(MeeshoPacketLink.objects.get().awb_number, "VL1001")
        self.assertEqual(ScannedOrder.objects.get().status, "PACKED")

    def test_meesho_refusing_changes_nothing_here_and_is_logged(self):
        self.submit.return_value = ("ERR_INVALID_PACKET_ID", "req-3")
        r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual((r.status_code, r.data["code"], r.data["meesho_code"]), (409, "meesho_refused", "ERR_INVALID_PACKET_ID"))
        self.assertIn("invalid packet id", r.data["error"])
        self.assertFalse(MeeshoPacketLink.objects.exists())
        self.assertFalse(ScannedOrder.objects.exists())
        self.assertEqual(MeeshoLinkLog.objects.get().details["request_id"], "req-3")

    def test_the_link_goes_to_meesho_as_its_scan_now_page_sends_it(self):
        self.submit_patch.stop()                                                  # the real request, with the HTTP post faked
        acct = MeeshoAccount.objects.get()
        acct.supplier_id, acct.supplier_identifier, acct.browser_id = "3564327", "lffy4", "YnJ3"
        acct.cookies_enc = meesho_sync.encrypt(json.dumps({"connect.sid": "s%3Aabc", "_abck": "x"}))
        acct.save()
        answer = mock.Mock(status_code=200, text="{}")
        answer.json.return_value = {"request_id": "r9", "status_code": "SUCCESS"}
        with mock.patch.object(meesho_linking._HTTP, "post", return_value=answer) as post:
            r = self.c.post(self.base, {"awb": "VL1001", "packet_id": "KP4AUSE32034836", "awb_method": "SCAN",
                                        "awb_ts": 1793455169311, "packet_method": "SCAN", "packet_ts": 1793455171337}, format="json")
        self.assertEqual(r.status_code, 201, r.data)
        url, = post.call_args.args
        body, headers = post.call_args.kwargs["json"], post.call_args.kwargs["headers"]
        self.assertEqual(url, "https://supplier.meesho.com/api/fulfillment/scan-now/submit")
        self.assertEqual(body, {"awb_packet_scan_info": {
            "awb": "VL1001", "awb_input_method": "SCAN", "awb_scan_ts": 1793455169311, "packet_id": "KP4AUSE32034836",
            "packet_id_input_method": "SCAN", "packet_id_scan_ts": 1793455171337,
            "supplier_details": {"id": 3564327, "identifier": "lffy4"}},
            "request_type": "LINKING", "identifier": "lffy4", "child_supplier_identifier": None, "child_supplier_id": None})
        self.assertEqual((headers["identifier"], headers["browser-id"], headers["client-type"]), ("lffy4", "YnJ3", "d-web"))
        self.assertIn("connect.sid=s%3Aabc", headers["cookie"])
        self.assertEqual(MeeshoPacketLink.objects.get().meesho_status, "LINKED")

    def test_an_expired_session_is_said_plainly(self):
        self.submit_patch.stop()                                                  # the real request, with the HTTP post faked
        acct = MeeshoAccount.objects.get()
        acct.cookies_enc = meesho_sync.encrypt(json.dumps({"connect.sid": "old"}))
        acct.save()
        with mock.patch.object(meesho_linking._HTTP, "post", return_value=mock.Mock(status_code=401, text="{}", json=lambda: {})):
            r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual(r.data["code"], "meesho_session")
        self.assertIn("session has expired", r.data["error"])
        self.assertFalse(ScannedOrder.objects.exists())

    def test_unlink_keeps_the_order_scan_record(self):
        link_id = self.link("VL1001", "KP4AUSE32034836").data["link"]["id"]
        self.assertEqual(self.c.delete(f"{self.base}{link_id}/").status_code, 204)
        self.assertFalse(MeeshoPacketLink.objects.exists())
        self.assertTrue(ScannedOrder.objects.filter(status="PACKED").exists())
        self.assertEqual(list(MeeshoLinkLog.objects.order_by("pk").values_list("action", flat=True)), ["LINK", "UNLINK"])

    # ── Where each link stands on Meesho, and relinking ──────────────────────
    def test_the_link_states(self):
        st = meesho_linking.link_state
        self.assertEqual(st("VL1", "KP1", ""), "linked")                 # Meesho has a packet
        self.assertEqual(st("VL1", "kp1", "KP1"), "linked")
        self.assertEqual(st("VL1", "KP1", "KP2"), "other_packet")
        self.assertEqual(st("VL1", "", "KP2"), "linked_here_only")
        self.assertEqual(st("VL1", None, ""), "not_linked")
        self.assertEqual(st("", None, ""), "no_awb")
        self.assertEqual(st("VL1", None, "KP2", on_meesho=False), "not_seen")

    def test_the_days_links_carry_their_state_on_meesho_now(self):
        self.link("VL1001", "KP4AUSE32034836")                            # matches Meesho
        self.link("DL2001", "KP9ZZZZ12345678")                            # Meesho has no packet for it
        d = self.c.get(self.base).data
        got = {l["awb"]: (l["state"], l["meesho_packet"]) for l in d["links"]}
        self.assertEqual(got, {"VL1001": ("linked", "KP4AUSE32034836"), "DL2001": ("linked_here_only", None)})
        self.assertEqual(d["states"], {"linked": 1, "linked_here_only": 1})
        self.assertIsNotNone(d["checked_at"])

    def test_relink_sends_the_same_or_a_new_packet_to_meesho(self):
        link_id = self.link("DL2001", "KP9ZZZZ12345678").data["link"]["id"]
        self.submit.reset_mock()
        r = self.c.post(f"{self.base}{link_id}/relink/", {}, format="json")              # Meesho didn't show it: send again
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(self.submit.call_args.args[1:3], ("DL2001", "KP9ZZZZ12345678"))
        self.assertEqual(self.submit.call_args.kwargs["request_type"], "LINKING")                # the same packet: a link again
        r = self.c.post(f"{self.base}{link_id}/relink/", {"packet_id": " kp7newp11111111 "}, format="json")   # repacked
        self.assertEqual(self.submit.call_args.kwargs["request_type"], "RELINKING")              # a new packet: moved
        self.assertEqual((r.status_code, r.data["link"]["packet_id"], r.data["previous_packet"]), (201, "KP7NEWP11111111", "KP9ZZZZ12345678"))
        self.assertEqual(MeeshoPacketLink.objects.get().packet_id, "KP7NEWP11111111")
        self.assertEqual(list(MeeshoLinkLog.objects.order_by("pk").values_list("action", flat=True)), ["LINK", "RELINK", "RELINK"])
        self.submit.return_value = ("ERR_INVALID_PACKET_ID", "req-9")                    # Meesho refuses: nothing changes
        r = self.c.post(f"{self.base}{link_id}/relink/", {"packet_id": "KP1BADP00000000"}, format="json")
        self.assertEqual(r.status_code, 409)
        self.assertEqual(MeeshoPacketLink.objects.get().packet_id, "KP7NEWP11111111")
        self.assertEqual(self.c.post(f"{self.base}{link_id + 99}/relink/", {}, format="json").status_code, 404)

    def test_a_packet_scanned_with_another_label_is_relinked_on_meesho(self):
        self.link("DL2001", "KP9ZZZZ12345678")
        self.submit.reset_mock()
        # The same packet, now under VL1002's label: refused, with relink offered.
        MeeshoSyncSnapshot.objects.update(payload=[{"sub_order_num": "12_1", "awb": "VL1002", "carrier_id": 19}], fetched_at=timezone.now())
        r = self.link("VL1002", "KP9ZZZZ12345678")
        self.assertEqual((r.data["code"], r.data["can_relink"]), ("packet_taken", True))
        self.submit.assert_not_called()
        r = self.link("VL1002", "KP9ZZZZ12345678", relink=True)
        self.assertEqual((r.status_code, r.data["relinked"]), (201, True), r.data)
        self.assertEqual(self.submit.call_args.kwargs["request_type"], "RELINKING")
        self.assertEqual(list(MeeshoPacketLink.objects.values_list("awb_number", "packet_id")), [("VL1002", "KP9ZZZZ12345678")])
        self.assertTrue(ScannedOrder.objects.filter(sub_order_no="12_1", status="PACKED").exists())
        self.assertEqual(MeeshoLinkLog.objects.order_by("-pk").first().action, "RELINK")

    def test_meesho_refusing_a_link_offers_relink_and_a_refused_relink_does_not(self):
        self.submit.return_value = ("ERR_PACKET_ALREADY_LINKED", "r1")
        r = self.link("VL1001", "KP4AUSE32034836")
        self.assertEqual((r.data["code"], r.data["can_relink"]), ("meesho_refused", True))
        r = self.link("VL1001", "KP4AUSE32034836", relink=True)
        self.assertEqual((r.status_code, r.data["can_relink"], r.data["relinked"]), (409, False, True))
        self.assertFalse(ScannedOrder.objects.exists())
        self.assertEqual(self.link("VL9999", "KP4AUSE32034836").data.get("can_relink"), False)   # unknown AWB: nothing to relink

    def test_the_relink_goes_to_meesho_as_its_scan_now_page_sends_it(self):
        self.submit_patch.stop()
        acct = MeeshoAccount.objects.get()
        acct.supplier_id, acct.supplier_identifier = "3564327", "lffy4"
        acct.cookies_enc = meesho_sync.encrypt(json.dumps({"connect.sid": "s"}))
        acct.save()
        answer = mock.Mock(status_code=200, text="{}")
        answer.json.return_value = {"request_id": "r9", "status_code": "SUCCESS"}
        with mock.patch.object(meesho_linking._HTTP, "post", return_value=answer) as post:
            r = self.link("VL1001", "KP2SECT43976500", relink=True)
        self.assertEqual(r.status_code, 201, r.data)
        self.assertEqual(post.call_args.kwargs["json"]["request_type"], "RELINKING")

    def test_ready_to_ship_and_shipped_orders_show_their_link_state(self):
        self.link("DL2001", "KP9ZZZZ12345678")
        d = self.c.get(f"/api/business/{self.biz.id}/meesho-orders/").data
        rts = {r["sub_order_num"]: r for r in next(t for t in d["tabs"] if t["key"] == "ready_to_ship")["rows"]}
        self.assertEqual(rts["11_1"]["link_state"], "linked")
        self.assertEqual((rts["13_1"]["link_state"], rts["13_1"]["link"]["packet_id"]), ("linked_here_only", "KP9ZZZZ12345678"))
        self.assertEqual(next(t for t in d["tabs"] if t["key"] == "ready_to_ship")["link_states"], {"linked": 2, "linked_here_only": 1})


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class LinkingOnlyAccessTests(TestCase):
    """Order Linking has its own permission: a person given only it can link and check with Meesho, nothing else of Meesho."""

    def setUp(self):
        from accounts.models import BusinessProfile
        self.biz = Business.objects.create(name="Cosmify")
        self.user = User.objects.create_user(username="packer", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=self.user, business=self.biz)
        MeeshoAccount.objects.create(business=self.biz, phone_number="9000000001", password_enc="v1:x", status="ACTIVE")
        BusinessProfile.objects.update_or_create(business=self.biz, defaults={"visible_paths": ["/meesho-linking"]})
        self.c = APIClient()
        self.c.force_authenticate(self.user)
        self.api = f"/api/business/{self.biz.id}"

    def test_linking_and_check_work_the_rest_of_meesho_does_not(self):
        r = self.c.get(f"{self.api}/meesho-orders/linking/")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertIn("syncing", r.data)
        with mock.patch.object(meesho_sync, "_queue_run", return_value=(None, True)) as queued:
            r = self.c.post(f"{self.api}/meesho-orders/linking/check/")
        self.assertEqual((r.status_code, r.data["queued"]), (200, 1))
        self.assertEqual(queued.call_count, 1)
        self.assertEqual(self.c.get(f"{self.api}/meesho-orders/overview/").status_code, 403)


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class WithUsTests(TestCase):
    """The board of every Meesho parcel still here — whatever day it's from — from Meesho's Ready to ship and our links."""
    setUp = OrderLinkingTests.setUp
    link = OrderLinkingTests.link

    def board(self):
        return self.c.get(self.base).data["with_us"]

    def snap(self, endpoint, payload):
        acct = MeeshoAccount.objects.get(business=self.biz)
        MeeshoSyncSnapshot.objects.update_or_create(account=acct, endpoint=endpoint, defaults={
            "http_status": 200, "fetched_at": timezone.now(), "payload": payload})

    def test_every_order_still_here_whatever_day_it_is_from(self):
        old = (views._current_business_date() - timedelta(days=6)).isoformat()
        snap = MeeshoSyncSnapshot.objects.get(endpoint="orders_ready_to_ship")
        snap.payload = snap.payload + [{"sub_order_num": "40_1", "sku": "kadai", "awb": "VL5001", "carrier_id": 19, "dispatch_by": old},
                                       {"sub_order_num": "41_1", "sku": "tawa", "carrier_id": 19}]       # no label yet
        snap.save()
        b = self.board()
        t = b["totals"]
        # Linked on Meesho already (VL1001, VL1002): packed. No label yet (41_1): not listed at all.
        self.assertEqual((t["with_us"], t["packed"], t["to_pack"], t["no_label"], t["meesho_only"], t["overdue"]), (4, 2, 2, 0, 0, 1))
        self.assertNotIn("41_1", json.dumps(b["orders"], default=str))
        self.assertEqual({o["sub_order_no"] for o in b["orders"]["to_pack"]}, {"13_1", "40_1"})
        self.assertTrue(next(o for o in b["orders"]["to_pack"] if o["sub_order_no"] == "40_1")["overdue"])

    def test_a_scan_is_packed_at_once_in_its_own_answer_and_by_the_day_it_was_packed(self):
        r = self.link("DL2001", "KP9ZZZZ12345678")
        self.assertEqual(r.status_code, 201, r.data)
        w = r.data["counts"]["with_us"]
        self.assertEqual((w["totals"]["packed"], w["totals"]["to_pack"]), (3, 0))       # + the two linked on Meesho
        today = str(views._current_business_date())
        self.assertEqual(w["packed_by_day"], [{"day": today, "count": 1}])
        # Packed an earlier day, still not picked up: still here, under that day.
        r = self.link("VL1001", "KP4AUSE32034836")
        MeeshoPacketLink.objects.filter(awb_number="VL1001").update(pack_day=views._current_business_date() - timedelta(days=2))
        b = self.board()
        self.assertEqual(b["totals"]["packed"], 3)
        self.assertEqual([d["count"] for d in b["packed_by_day"]], [1, 1])
        valmo = next(c for c in b["by_courier"] if c["courier"] == "Valmo")
        self.assertEqual((valmo["packed"], valmo["meesho_only"], len(valmo["packed_by_day"])), (2, 0, 1))

    def test_once_every_parcel_is_scanned_nothing_is_left(self):
        for awb, packet in (("VL1001", "KP4AUSE32034836"), ("VL1002", "KP2SECT43976500"), ("DL2001", "KP9ZZZZ12345678")):
            self.assertEqual(self.link(awb, packet).status_code, 201)
        t = self.board()["totals"]
        self.assertEqual((t["packed"], t["to_pack"], t["no_label"], t["meesho_only"], t["with_us"]), (3, 0, 0, 0, 3))

    def test_picked_up_leaves_the_board(self):
        self.link("DL2001", "KP9ZZZZ12345678")
        self.snap("orders_ready_to_ship", [r for r in MeeshoSyncSnapshot.objects.get(endpoint="orders_ready_to_ship").payload
                                           if r["sub_order_num"] != "13_1"])
        self.snap("orders_shipped", [{"sub_order_num": "13_1", "awb": "DL2001", "packet_id": "KP9ZZZZ12345678", "carrier_id": 4}])
        t = self.board()["totals"]
        self.assertEqual((t["packed"], t["with_us"]), (2, 2))               # the two left are linked on Meesho

    def test_cancelled_before_the_scan_is_gone_cancelled_after_is_kept_aside(self):
        self.link("DL2001", "KP9ZZZZ12345678")
        rts = [r for r in MeeshoSyncSnapshot.objects.get(endpoint="orders_ready_to_ship").payload if r["sub_order_num"] not in ("13_1", "12_1")]
        self.snap("orders_ready_to_ship", rts)
        self.snap("orders_cancelled", [{"sub_order_num": "13_1"}, {"sub_order_num": "12_1"}])       # 13_1 packed first; 12_1 never scanned
        b = self.board()
        t = b["totals"]
        self.assertEqual((t["cancelled_after"], t["packed"], t["with_us"]), (1, 1, 1))     # VL1001: linked on Meesho
        self.assertEqual([o["awb"] for o in b["orders"]["cancelled_after"]], ["DL2001"])
        self.assertNotIn("12_1", json.dumps(b["orders"], default=str))
        # The day's packed count leaves it out too.
        self.assertEqual(self.c.get(f"{self.base}counts/").data["count"], 0)


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class AdoptLinkedOnMeeshoTests(TestCase):
    """A parcel Meesho already shows linked to a packet is packed: it leaves "To pack" without a scan here."""
    adopt = True
    setUp = OrderLinkingTests.setUp
    link = OrderLinkingTests.link

    def test_linked_on_meesho_is_recorded_packed_without_sending_anything(self):
        d = self.c.get(self.base).data
        scans = {s.sub_order_no: s for s in ScannedOrder.objects.filter(business=self.biz)}
        self.assertEqual(set(scans), {"11_1", "12_1"})                              # 13_1 has no packet on Meesho
        self.assertTrue(all(s.status == ScannedOrder.STATUS_PACKED for s in scans.values()))
        self.assertIn("KP4AUSE32034836", scans["11_1"].notes)
        links = {l.awb_number: l for l in MeeshoPacketLink.objects.all()}
        self.assertEqual({a: (l.packet_id, l.meesho_status, l.meesho_check) for a, l in links.items()}, {
            "VL1001": ("KP4AUSE32034836", meesho_linking.ON_MEESHO, "MATCH"),
            "VL1002": ("KP2SECT43976500", meesho_linking.ON_MEESHO, "MATCH")})
        self.submit.assert_not_called()                                               # nothing sent to Meesho
        self.assertEqual((d["count"], d["plan"]["linked"], d["plan"]["left"]), (2, 2, 1))
        self.assertEqual((d["with_us"]["totals"]["packed"], d["with_us"]["totals"]["to_pack"]), (2, 1))
        self.c.get(self.base)                                                         # a second read adds nothing
        self.assertEqual((MeeshoPacketLink.objects.count(), ScannedOrder.objects.get(sub_order_no="11_1").scan_count), (2, 1))

    def test_order_scan_moves_them_out_of_to_pack(self):
        r = self.c.get(f"/api/business/{self.biz.id}/order-scan/queue/?platform=meesho")
        self.assertEqual(r.status_code, 200, r.data)
        states = {i["order_id"]: i["state"] for i in r.data["items"]}
        self.assertEqual(states, {"11_1": "PACKED", "12_1": "PACKED", "13_1": "PENDING"})
        self.assertEqual((r.data["summary"]["packed"], r.data["summary"]["remaining"]), (2, 1))

    def test_cancelled_on_meesho_is_not_adopted(self):
        acct = MeeshoAccount.objects.get(business=self.biz)
        MeeshoSyncSnapshot.objects.create(account=acct, endpoint="orders_cancelled", http_status=200,
                                          fetched_at=timezone.now(), payload=[{"sub_order_num": "12_1"}])
        self.c.get(self.base)
        self.assertEqual(list(MeeshoPacketLink.objects.values_list("awb_number", flat=True)), ["VL1001"])

    def test_an_earlier_days_parcel_is_filed_under_its_own_day_not_todays_count(self):
        earlier = views._current_business_date() - timedelta(days=3)
        LabelOrder.objects.filter(order_id="11_1").update(uploaded_date=earlier)
        d = self.c.get(self.base).data
        self.assertEqual(MeeshoPacketLink.objects.get(awb_number="VL1001").pack_day, earlier)
        self.assertEqual(ScannedOrder.objects.get(sub_order_no="11_1").scan_day, earlier)
        self.assertEqual(d["count"], 1)                                               # only VL1002 is today's

    def test_a_parcel_scanned_but_not_packed_is_marked_packed(self):
        self.c.post(f"/api/business/{self.biz.id}/order-scan/", {"code": "VL1001", "platform": "meesho"}, format="json")
        so = ScannedOrder.objects.get(sub_order_no="11_1")
        self.assertEqual(so.status, ScannedOrder.STATUS_SCANNED)
        self.c.get(self.base)
        so.refresh_from_db()
        self.assertEqual((so.status, so.scan_count), (ScannedOrder.STATUS_PACKED, 1))
        self.assertEqual(MeeshoPacketLink.objects.get(awb_number="VL1001").scanned_order_id, so.pk)
