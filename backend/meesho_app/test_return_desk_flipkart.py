"""Return Scan, Flipkart: its own tab of the desk — returned parcels matched to Flipkart's returns (or order items)
and checked against Flipkart's status; the day's list, upcoming and missing, Flipkart's alone. Returns & Claims
reads and claims Flipkart's returns as Meesho's."""

from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from .models import FlipkartOrder, ReturnDelivery, ReturnScan


class FlipkartReturnDeskTests(TestCase):
    def setUp(self):
        self.a = Business.objects.create(name="Rudam")
        self.b = Business.objects.create(name="Cosmify")
        self.user = User.objects.create_user(username="desk", password="pw", role=User.ROLE_BUSINESS_USER)
        for biz in (self.a, self.b):
            Membership.objects.create(user=self.user, business=biz)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/api/business/{self.a.id}/return-scan"
        self.today = d = timezone.localdate()
        n = [0]

        def fo(biz, status, tracking, delivered=None, **kw):
            n[0] += 1
            return FlipkartOrder.objects.create(
                business=biz, order_item_id=f"43000{n[0]}", order_id=f"OD10{n[0]}", sku=f"FK-SKU-{n[0]}", quantity=1,
                order_date=d - timedelta(days=12), order_item_status=status, delivery_tracking_id=tracking,
                logistics_partner="Ekart", dispatched_date=d - timedelta(days=11), delivery_date=delivered, **kw)

        self.rto = fo(self.a, "RETURNED", "FMPP0001", return_approval_date=d - timedelta(days=1), return_reason="Undelivered")
        self.cust = fo(self.b, "RETURN_REQUESTED", "FMPC0002", delivered=d - timedelta(days=8), return_id="R77",
                       return_approval_date=d - timedelta(days=3), return_reason="Damaged", return_sub_reason="Broken")
        self.kept = fo(self.a, "DELIVERED", "FMPP0003", delivered=d - timedelta(days=6))
        self.lost = fo(self.a, "RETURNED", "FMPP0004", return_approval_date=d - timedelta(days=5))
        ReturnDelivery.objects.create(business=self.a, suborder_no="M1_1", awb_number="VLR1", courier_partner="Valmo",
                                      sku="M-SKU", delivered_date=d, type_of_return="Customer Return")

    def queue(self, **p):
        return self.client.get(f"{self.base}/queue/", p).data

    def fk(self, **p):
        return self.queue(platform="flipkart", **p)

    def scan(self, code, **kw):
        return self.client.post(f"{self.base}/", {"code": code, **kw}, format="json")

    def test_an_rto_is_matched_by_the_awb_it_went_out_on_and_is_returned_on_flipkart(self):
        r = self.scan("FMPP0001")
        self.assertEqual(r.status_code, 201)
        d = r.data
        self.assertEqual((d["platform"], d["where"]), ("flipkart", "returned"))
        i = d["item"]
        self.assertEqual((i["sku"], i["courier"], i["rto"], i["business_name"]), ("FK-SKU-1", "Ekart", True, "Rudam"))
        self.assertEqual(ReturnScan.objects.get().flipkart_order, self.rto)

    def test_a_customer_return_by_order_item_return_or_order_id_and_still_on_the_way_on_flipkart(self):
        d = self.scan(f"OI:{self.cust.order_item_id}").data
        self.assertEqual((d["where"], d["item"]["rto"], d["item"]["business_name"]), ("on_the_way", False, "Cosmify"))
        self.assertEqual(d["item"]["return_reason"], "Damaged — Broken")
        again = self.scan("R77")
        self.assertEqual((again.status_code, again.data["already_scanned"]), (200, True))
        self.assertEqual(ReturnScan.objects.get().scan_count, 2)                      # one parcel, counted once
        self.assertEqual(self.scan(self.lost.order_id).data["item"]["suborder_no"], self.lost.order_item_id)

    def test_a_parcel_flipkart_shows_no_return_for_is_received_and_flagged(self):
        d = self.scan("FMPP0003").data
        self.assertEqual((d["matched"], d["where"]), (True, "not_a_return"))
        q = self.fk()
        self.assertEqual((q["summary"]["flagged"], q["summary"]["not_on_list"]), (1, 1))
        self.assertEqual([(r["awb"], r["why"]) for r in q["extra"]], [("FMPP0003", "flagged")])

    def test_each_tab_counts_its_own_whichever_tab_scanned_it(self):
        self.assertEqual(self.scan("VLR1", platform="flipkart").data["platform"], "meesho")   # Meesho's, from either tab
        self.assertEqual(self.scan("FMPP0001").data["platform"], "flipkart")
        q = self.queue()
        s = q["summary"]
        self.assertEqual((s["scanned"], s["received"], s["expected"]), (1, 1, 1))
        self.assertEqual({c["courier"]: c["scanned"] for c in s["by_courier"]}, {"Valmo": 1})
        self.assertEqual(q["extra"], [])                                              # a Flipkart return is never "not ours"
        f = self.fk()
        self.assertEqual((f["summary"]["scanned"], f["summary"]["scanned_rto"]), (1, 1))
        self.assertEqual([r["awb"] for r in f["scanned"]], ["FMPP0001"])
        self.assertEqual({c["courier"]: c["scanned"] for c in f["summary"]["by_courier"]}, {"Ekart": 1})

    def test_a_parcel_matching_nothing_waits_on_the_tab_it_was_scanned_on(self):
        self.assertEqual(self.scan("ZZ-NOPE-1", platform="flipkart").data["platform"], "flipkart")
        self.scan("ZZ-NOPE-2")
        self.assertEqual([r["awb"] for r in self.fk()["extra"]], ["ZZ-NOPE-1"])
        self.assertEqual(self.fk()["summary"]["scanned_unknown"], 1)
        self.assertEqual([r["awb"] for r in self.queue()["extra"]], ["ZZ-NOPE-2"])

    def test_flipkart_on_the_way_is_upcoming_and_returned_but_never_received_is_missing(self):
        q = self.fk()
        self.assertEqual([r["suborder_no"] for r in q["upcoming"]], [self.cust.order_item_id])
        self.assertEqual(sorted(r["suborder_no"] for r in q["missing"]), sorted([self.rto.order_item_id, self.lost.order_item_id]))
        self.assertFalse([r for r in self.queue()["upcoming"] if r.get("platform") == "flipkart"])   # not on Meesho's tab
        self.scan("FMPP0001")
        self.scan("FMPC0002")
        q = self.fk()
        self.assertEqual([r["suborder_no"] for r in q["missing"]], [self.lost.order_item_id])
        self.assertEqual(q["upcoming"], [])
        self.assertEqual((q["summary"]["upcoming"], q["summary"]["missing"]), (0, 1))

    def test_a_parcel_scanned_before_flipkart_had_it_links_up_once_it_syncs(self):
        d = self.scan("FMPP0099").data
        self.assertFalse(d["matched"])
        FlipkartOrder.objects.create(business=self.a, order_item_id="439999", order_id="OD999", sku="LATE", quantity=1,
                                     order_item_status="RETURN_REQUESTED", delivery_tracking_id="FMPP0099",
                                     order_date=self.today - timedelta(days=4))
        q = self.fk()
        row = next(r for r in q["scanned"] if r["awb"] == "FMPP0099")
        self.assertEqual((row.get("platform"), row["sku"]), ("flipkart", "LATE"))
        self.assertEqual(self.queue()["summary"]["scanned_unknown"], 0)

    def test_damaged_and_undo_work_for_a_flipkart_parcel(self):
        d = self.scan("FMPP0001", damaged=True, note="Packet torn").data
        q = self.fk()
        self.assertEqual([(r.get("platform"), r["damage_note"]) for r in q["damaged"]], [("flipkart", "Packet torn")])
        self.assertEqual(q["summary"]["damaged_unreported"], 1)
        self.assertEqual(self.queue()["damaged"], [])
        self.assertEqual(self.client.delete(f"{self.base}/{d['item']['scan_id']}/").status_code, 200)
        self.assertIn(self.rto.order_item_id, [r["suborder_no"] for r in self.fk()["missing"]])

    def test_ids_kept_with_the_exports_prefixes_are_matched_by_the_code_on_the_parcel(self):
        FlipkartOrder.objects.filter(pk=self.rto.pk).update(delivery_tracking_id="DTr:FMPP0001")
        FlipkartOrder.objects.filter(pk=self.cust.pk).update(return_id="R:177")
        d = self.scan("FMPP0001").data
        self.assertEqual((d["matched"], d["item"]["awb"]), (True, "FMPP0001"))
        self.assertEqual(self.scan("177").data["item"]["suborder_no"], self.cust.order_item_id)
        self.assertEqual(self.scan("DTr:FMPP0001").data["already_scanned"], True)     # a scan with the prefix too

    def test_another_persons_business_is_never_matched(self):
        other = Business.objects.create(name="Not mine")
        FlipkartOrder.objects.create(business=other, order_item_id="5001", order_id="OD5001", order_item_status="RETURNED",
                                     delivery_tracking_id="FMPX9")
        self.assertFalse(self.scan("FMPX9").data["matched"])


def _ret(rid, tracking, item_id, sku, *, rtype="CUSTOMER_RETURN", status="created", shipment="IN_TRANSIT", completed=None,
         approved="2026-12-10", ofd=None, promise=None, closed=None, vendor="Ekart"):
    """One return_item_list entry, shaped as returns_getReturnsV2 answers."""
    return {
        "tracking_id": {"trackingId": tracking, "isLarge": False, "venderName": vendor},
        "order_id": {"orderId": "OD" + item_id, "orderItemIds": [item_id]},
        "product": {"order_item_id": item_id, "sku": sku, "title": "Lota", "quantity": 1, "reason": "Damaged", "sub_reason": "Broken"},
        "return_type": {"returnType": rtype, "returnId": rid},
        "completed_date": completed, "return_approved_on": approved,
        "return_status": {"status": status, "shipmentStatus": shipment},
        "closed_status": {"shipmentStatus": closed, "action": None} if closed else None,
        "mark_DNE": None, "mark_rejected": None, "cancelled_on": None,
        "data": {"tracking_id": tracking, "return_id": rid, "order_id": "OD" + item_id, "return_type": rtype,
                 "order_items": [{"order_item_id": item_id, "sku": f'"SKU:{sku}"', "title": "Lota", "quantity": 1,
                                  "reason": "Damaged", "sub_reason": "Broken", "product_image": "https://img/x.jpg"}],
                 "out_for_delivery_date": ofd, "promise_date": promise, "completed_date": completed, "status": status,
                 "shipment_status": shipment, "transit_type": "", "is_rto_before_pickup": False},
    }


class FlipkartReturnsSyncTests(TestCase):
    def setUp(self):
        from . import flipkart_seller as fs
        self.fs = fs
        self.biz = Business.objects.create(name="Rudam")
        self.user = User.objects.create_user(username="desk2", password="pw", role=User.ROLE_SUPER_ADMIN)
        Membership.objects.create(user=self.user, business=self.biz)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/api/business/{self.biz.id}/return-scan"
        self.acct = fs.A.objects.create(business=self.biz, username="9000000000", password_enc="x", cookies_enc="x",
                                        status=fs.A.STATUS_ACTIVE, seller_id="41ad149fa06e4194", location_id="LOC1")
        self.today = d = timezone.localdate()
        self.answer = [
            _ret("R1", "FMPR0001", "4381", "LOTA", status="completed", shipment="DELIVERED", completed=d.isoformat()),
            _ret("R2", "FMPP0002", "4382", "KADAI", rtype="COURIER_RETURN", ofd=d.isoformat()),
            _ret("R3", "FMPR0003", "4383", "THALI", status="completed", shipment="DELIVERED",
                 completed=(d - timedelta(days=4)).isoformat()),
            _ret("R4", "FMPR0004", "4384", "BOWL", status="completed", closed="LOST"),
            _ret("R5", "FMPR0005", "4385", "CUP", promise=(d - timedelta(days=1)).isoformat()),
        ]
        self.calls = []

        def fake(account, op, variables, query, s=None, **kw):
            self.calls.append((op, variables))
            page = int(variables["pagination"]["starting_page"])
            return {"response": {"count": len(self.answer), "return_item_list": self.answer if page == 1 else []}}
        from unittest import mock
        for target, name, value in ((fs, "graphql", fake), (fs, "_load", lambda a, s: None), (fs, "_http", lambda: None)):
            p = mock.patch.object(target, name, value)
            p.start()
            self.addCleanup(p.stop)

    def sync(self):
        return self.client.post(f"{self.base}/flipkart-sync/")

    def test_returns_are_read_page_by_page_into_the_table_with_their_state(self):
        from .models import FlipkartReturn
        r = self.sync()
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["results"]["Rudam"]["returns"], 5)
        op, v = self.calls[0]
        self.assertEqual(op, "returns_getReturnsV2")
        self.assertEqual((v["filter"]["seller_id"], v["filter"]["return_status"], v["filter"]["location_ids"]),
                         ("41ad149fa06e4194", ["created", "completed"], ["LOC1"]))
        self.assertIn("shipment.tracking_id", v["attributes_required"])
        got = {x.return_id: (x.state, x.rto, x.tracking_id, x.sku) for x in FlipkartReturn.objects.all()}
        self.assertEqual(got, {"R1": ("delivered", False, "FMPR0001", "LOTA"), "R2": ("out_for_delivery", True, "FMPP0002", "KADAI"),
                               "R3": ("delivered", False, "FMPR0003", "THALI"), "R4": ("lost", False, "FMPR0004", "BOWL"),
                               "R5": ("on_the_way", False, "FMPR0005", "CUP")})
        self.acct.refresh_from_db()
        self.assertEqual(self.acct.returns_message, "5 returns read (5 new)")
        self.sync()                                                         # read again: updated, not doubled
        self.assertEqual(FlipkartReturn.objects.count(), 5)

    def test_the_desk_matches_by_the_reverse_awb_and_lists_flipkarts_day_upcoming_and_missing(self):
        self.sync()
        q = self.client.get(f"{self.base}/queue/", {"platform": "flipkart"}).data
        fk = lambda rows: sorted(r["return_id"] for r in rows if r.get("platform") == "flipkart")  # noqa: E731
        self.assertEqual(fk(q["items"]), ["R1"])                            # delivered back today: today's list
        i = q["items"][0]
        self.assertEqual((i["awb"], i["order_no"], i["suborder_no"], i["image_url"]), ("FMPR0001", "OD4381", "4381", "https://img/x.jpg"))
        self.assertEqual((q["summary"]["expected"], q["summary"]["received"], q["summary"]["left"]), (1, 0, 1))
        self.assertEqual(fk(q["upcoming"]), ["R2", "R5"])
        self.assertEqual([r["due"] for r in q["upcoming"]], ["out_for_delivery", "overdue"])
        self.assertEqual(fk(q["missing"]), ["R3"])                          # delivered 4 days ago, never received
        self.assertEqual(q["flipkart_accounts"][0]["message"], "5 returns read (5 new)")
        self.assertIn(self.today.isoformat(), q["dates"])

        d = self.client.post(f"{self.base}/", {"code": "FMPR0001"}, format="json").data
        self.assertEqual((d["platform"], d["where"], d["item"]["courier"]), ("flipkart", "on_list", "Ekart"))
        self.assertEqual(self.client.post(f"{self.base}/", {"code": "FMPP0002"}, format="json").data["where"], "in_transit")
        self.assertEqual(self.client.post(f"{self.base}/", {"code": "R3"}, format="json").data["where"], "earlier")
        self.assertEqual(self.client.post(f"{self.base}/", {"code": "FMPR0004"}, format="json").data["where"], "not_expected")
        q = self.client.get(f"{self.base}/queue/", {"platform": "flipkart"}).data
        s = q["summary"]
        self.assertEqual((s["scanned"], s["on_list"], s["early"], s["flagged"], s["not_on_list"]), (4, 1, 1, 1, 3))
        self.assertEqual((s["expected"], s["received"], s["left"], s["missing"]), (1, 1, 0, 0))
        self.assertEqual(sorted((r["return_id"], r["why"]) for r in q["extra"]), [("R2", "early"), ("R3", "earlier"), ("R4", "flagged")])
        self.assertEqual(fk(q["upcoming"]), ["R5"])
        self.assertEqual(self.client.get(f"{self.base}/queue/").data["scanned"], [])   # none of it on Meesho's tab

    def test_the_refresh_reads_returns_every_half_hour(self):
        from . import flipkart_returns
        self.assertTrue(flipkart_returns.due(self.acct))
        flipkart_returns.sync_account(self.acct)
        self.acct.refresh_from_db()
        self.assertFalse(flipkart_returns.due(self.acct))
        self.assertTrue(flipkart_returns.due(self.acct, timezone.now() + timedelta(minutes=31)))

    def test_a_logged_out_account_is_said_not_raised(self):
        from . import flipkart_returns

        def gone(*a, **k):
            raise self.fs.FlipkartError("ended", expired=True)
        from unittest import mock
        with mock.patch.object(self.fs, "graphql", gone):
            out = flipkart_returns.sync_account(self.acct)
        self.assertIn("error", out)
        self.acct.refresh_from_db()
        self.assertIn("logged out", self.acct.returns_message)

    def test_seller_hubs_photo_templates_are_made_links_that_load(self):
        from . import flipkart_returns
        self.assertEqual(flipkart_returns.image("//rukminim2.flixcart.com/image/{@width}/{@height}/x/a.jpeg?q={@quality}"),
                         "https://rukminim2.flixcart.com/image/416/416/x/a.jpeg?q=70")
        self.assertEqual(flipkart_returns.image("http://img.fkcdn.com/a.jpg"), "https://img.fkcdn.com/a.jpg")
        self.assertEqual(flipkart_returns.image("not a link"), "")
        self.answer[0]["data"]["order_items"][0]["product_image"] = "//rukminim2.flixcart.com/image/{@width}/{@height}/a.jpeg"
        self.sync()
        q = self.client.get(f"{self.base}/queue/", {"platform": "flipkart"}).data
        self.assertEqual(q["items"][0]["image_url"], "https://rukminim2.flixcart.com/image/416/416/a.jpeg")


class FlipkartReturnsAndClaimsTests(TestCase):
    """Returns & Claims, Flipkart's: the list, a scanned code, and the claim work — as Meesho's returns."""

    def setUp(self):
        from .models import FlipkartReturn
        self.biz = Business.objects.create(name="Rudam")
        self.user = User.objects.create_user(username="claims", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=self.user, business=self.biz)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.base = f"/api/business/{self.biz.id}/returns"
        d = self.today = timezone.localdate()
        now = timezone.now()

        def ret(rid, tracking, item_id, state, completed=None, **kw):
            return FlipkartReturn.objects.create(
                business=self.biz, return_id=rid, order_id="OD" + item_id, order_item_id=item_id, order_item_ids=item_id,
                tracking_id=tracking, courier="Ekart", state=state, completed_date=completed, sku="LOTA", title="Lota",
                reason="Damaged", sub_reason="Broken", approved_date=d - timedelta(days=6), synced_at=now, **kw)
        self.back = ret("R1", "FMPR1", "4381", "delivered", d - timedelta(days=1))
        self.coming = ret("R2", "FMPP2", "4382", "on_the_way", rto=True)
        self.old = ret("R3", "FMPR3", "4383", "delivered", d - timedelta(days=9))
        FlipkartOrder.objects.create(business=self.biz, order_item_id="4381", order_id="OD4381", sku="LOTA", quantity=1,
                                     order_item_status="RETURNED", delivery_tracking_id="FMPF0001", order_date=d - timedelta(days=12))

    def test_the_list_has_flipkarts_returns_with_their_claim_window(self):
        r = self.client.get(f"{self.base}/", {"platform": "flipkart"})
        self.assertEqual(r.status_code, 200)
        rows = {x["return_id"]: x for x in r.data["results"]}
        self.assertEqual(set(rows), {"R1", "R2", "R3"})
        b = rows["R1"]
        self.assertEqual((b["platform"], b["awb_number"], b["suborder_no"], b["order_no"], b["stage"]),
                         ("flipkart", "FMPR1", "4381", "OD4381", "DELIVERED"))
        self.assertEqual((b["days_left"], b["claim_urgency"], b["claim_window_days"]), (1, "warning", 2))
        self.assertEqual(rows["R2"]["stage"], "IN_TRANSIT")
        self.assertEqual(r.data["stats"]["in_transit"], 1)
        self.assertEqual(r.data["stats"]["unreviewed"], 2)                 # the one on its way has nothing to decide
        transit = self.client.get(f"{self.base}/", {"platform": "flipkart", "stage": "in_transit"}).data
        self.assertEqual([x["return_id"] for x in transit["results"]], ["R2"])
        self.assertEqual(self.client.get(f"{self.base}/", {"platform": "flipkart", "q": "OI:4383"}).data["total"], 1)
        self.assertEqual(self.client.get(f"{self.base}/").data["total"], 0)  # Meesho's list stays Meesho's

    def test_a_scanned_code_finds_flipkarts_return_from_either_side(self):
        for code, by in (("FMPR1", "awb"), ("R1", "return"), ("4381", "suborder"), ("FMPF0001", "awb")):
            d = self.client.get(f"{self.base}/lookup/", {"q": code}).data           # Meesho's side: none, then Flipkart's
            self.assertEqual((d["found"], d["platform"], d["matched_by"], d["matches"][0]["return_id"]), (True, "flipkart", by, "R1"), code)
        d = self.client.get(f"{self.base}/lookup/", {"q": "FMPR1", "platform": "flipkart"}).data
        self.assertEqual(d["matches"][0]["order_context"]["label"]["awb_number"], "FMPF0001")
        self.assertEqual(self.client.get(f"{self.base}/lookup/", {"q": "NOPE123", "platform": "flipkart"}).status_code, 404)

    def test_the_claim_steps_save_on_the_flipkart_return(self):
        url = f"{self.base}/flipkart/{self.back.pk}/"
        self.assertEqual(self.client.patch(url, {"verify_result": "MISMATCH"}, format="json").status_code, 200)
        d = self.client.patch(url, {"claim_status": "REQUIRED"}, format="json").data
        self.assertEqual((d["claim_status"], d["claim_urgency"]), ("REQUIRED", "warning"))
        d = self.client.patch(url, {"packet_id": "FMPR1"}, format="json").data
        self.assertEqual(d["packet_check"], "MATCH")
        self.assertEqual(self.client.patch(url, {"packet_id": "XYZ999"}, format="json").data["packet_check"], "MISMATCH")
        d = self.client.patch(url, {"claim_status": "RAISED", "claim_reference": "SPF-1", "claim_amount": "250"}, format="json").data
        self.assertEqual((d["claim_status"], d["claim_reference"], d["claim_amount"], d["claim_urgency"]), ("RAISED", "SPF-1", "250.00", "none"))
        self.assertEqual(self.client.patch(url, {"sku": "X"}, format="json").status_code, 400)
        self.back.refresh_from_db()
        self.assertEqual((self.back.verify_result, self.back.claim_status, self.back.sku), ("MISMATCH", "RAISED", "LOTA"))
        self.assertEqual(self.client.get(f"{self.base}/", {"platform": "flipkart", "claim_status": "RAISED"}).data["total"], 1)

    def test_a_sync_never_undoes_claim_work(self):
        from . import flipkart_returns
        self.client.patch(f"{self.base}/flipkart/{self.back.pk}/", {"claim_status": "REQUIRED"}, format="json")
        row = flipkart_returns.parse(_ret("R1", "FMPR1", "4381", "LOTA", status="completed", shipment="DELIVERED",
                                          completed=self.today.isoformat()))
        from .models import FlipkartReturn
        FlipkartReturn.objects.update_or_create(business=self.biz, return_id=row.pop("return_id"),
                                                defaults={**row, "synced_at": timezone.now()})
        self.back.refresh_from_db()
        self.assertEqual(self.back.claim_status, "REQUIRED")

    def test_another_persons_return_is_never_opened(self):
        from .models import FlipkartReturn
        other = Business.objects.create(name="Not mine")
        x = FlipkartReturn.objects.create(business=other, return_id="RX", tracking_id="FMPX", synced_at=timezone.now())
        self.assertEqual(self.client.get(f"{self.base}/flipkart/{x.pk}/").status_code, 404)
        self.assertEqual(self.client.get(f"{self.base}/lookup/", {"q": "FMPX"}).status_code, 404)

