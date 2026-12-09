"""Keeping Meesho's labels: none lost between runs — carried into the next PDF, checked against the labels table, logged."""

import json
import os
from contextlib import ExitStack
from datetime import timedelta
from io import StringIO
from unittest import mock

from django.core.management import call_command
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from . import label_keep, meesho_sync, views
from .models import LabelOrder, MeeshoAccount, MeeshoLabelFile, MeeshoSyncRun, MeeshoSyncSnapshot
from .test_label_engine import make_labels_pdf

KEY = __import__("base64").b64encode(b"k" * 32).decode()
A, B, C, D = (f"34211887430707814{i}_1" for i in range(4))


def url(name):
    return f"https://storage.googleapis.com/{name}.pdf"


@mock.patch.dict(os.environ, {"MEESHO_SYNC_KEY": KEY})
class LabelKeepTests(TestCase):
    def setUp(self):
        self.biz = Business.objects.create(name="Cosmify")
        self.admin = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        Membership.objects.create(user=self.admin, business=self.biz)
        self.acct = MeeshoAccount.objects.create(business=self.biz, phone_number="9000000001", password_enc="v1:x",
                                                 status="ACTIVE", supplier_id="1", supplier_identifier="x")
        self.pdfs = {url("ab"): make_labels_pdf([("lota", A, "X"), ("diya", B, "Y")]),
                     url("c"): make_labels_pdf([("thali", C, "Z")]),
                     url("cd"): make_labels_pdf([("thali", C, "Z"), ("kadai", D, "W")])}

    def run_(self, batch, link, ago=0, **result):
        r = MeeshoSyncRun.objects.create(account=self.acct, kind="LABELS", status="OK", records=1,
                                         result={"batch": batch, "label_url": url(link), **result})
        if ago:
            MeeshoSyncRun.objects.filter(pk=r.pk).update(queued_at=timezone.now() - timedelta(hours=ago))
        return r

    def keep(self, batch, broken=(), send=True, quiet=False, process=None):
        def fetch(u):
            if u in broken:
                raise ValueError("Meesho's link didn't return a PDF")
            return self.pdfs[u]
        out = StringIO()
        with ExitStack() as stack:
            stack.enter_context(mock.patch.object(meesho_sync, "_fetch_label_pdf", side_effect=fetch))
            self.sent = stack.enter_context(mock.patch("meesho_app.notify.send", return_value={"telegram": "sent"}))
            if process:
                stack.enter_context(mock.patch.object(views, "_process_labels_upload", side_effect=process))
            call_command("meesho_save_labels", batch=batch, send=send, quiet_empty=quiet, stdout=out)
        return json.loads(out.getvalue())

    def test_a_pdf_that_wont_download_doesnt_lose_the_rest_and_comes_with_the_next_labels(self):
        self.run_("auto-1", "ab")
        late = self.run_("auto-1", "c")
        out = self.keep("auto-1", broken={url("c")})
        self.assertEqual((out["labels"], out["waiting"]), (2, 1))                   # A, B kept — not all-or-nothing
        self.assertEqual(set(LabelOrder.objects.values_list("order_id", flat=True)), {A, B})
        late.refresh_from_db()
        self.assertEqual((late.result["keep_tries"], label_keep.run_state(late)), (1, "waiting"))
        self.assertIn("couldn't be downloaded", MeeshoLabelFile.objects.get(batch="auto-1").summary)
        # The next run (a retry with nothing new of its own): C comes with it, merged and sent.
        out = self.keep("auto-2", quiet=True)
        self.assertEqual((out["labels"], out["carried"]), (1, 1))
        self.assertTrue(LabelOrder.objects.filter(order_id=C).exists())
        f = MeeshoLabelFile.objects.get(batch="auto-2")
        self.assertEqual((f.labels, f.order_ids), (1, [C]))
        self.assertIn("from earlier runs", f.summary)
        self.assertTrue(self.sent.call_args_list[0].kwargs["data"].startswith(b"%PDF"))
        late.refresh_from_db()
        self.assertEqual((label_keep.run_state(late), late.result["filed"], late.result["orders"]), ("in_labels", "auto-2", [C]))

    def test_kept_labels_are_never_sent_twice(self):
        self.run_("auto-1", "ab")
        self.keep("auto-1")
        out = self.keep("auto-2", quiet=True)
        self.assertEqual(out["labels"], 0)
        self.assertFalse(MeeshoLabelFile.objects.filter(batch="auto-2").exists())
        self.sent.assert_not_called()                                                # a quiet retry with nothing new

    def test_an_earlier_run_brings_only_the_labels_not_in_labels_yet(self):
        # Made before this was in place: kept once (C is in Labels), D never reached it.
        LabelOrder.objects.create(order_id=C, business=self.biz, uploaded_date=views._current_business_date(), sku="thali")
        old = self.run_("auto-0", "cd", ago=3)
        self.run_("auto-1", "ab")
        out = self.keep("auto-1")
        self.assertEqual((out["labels"], out["carried"]), (3, 1))
        self.assertEqual(sorted(MeeshoLabelFile.objects.get(batch="auto-1").order_ids), sorted([A, B, D]))
        old.refresh_from_db()
        self.assertEqual((old.result["missing"], old.result["filed"]), ([], "auto-1"))

    def test_runs_older_than_the_window_or_a_batch_still_being_made_are_left_alone(self):
        self.run_("auto-0", "c", ago=label_keep.CARRY_HOURS + 1)
        self.run_("manual-1", "cd")
        MeeshoSyncRun.objects.create(account=self.acct, kind="LABELS", status="RUNNING", result={"batch": "manual-1"})
        out = self.keep("auto-1", quiet=True)
        self.assertEqual(out["labels"], 0)
        self.assertFalse(LabelOrder.objects.exists())

    def test_a_label_the_sort_couldnt_save_is_filled_in_from_meeshos_list(self):
        MeeshoSyncSnapshot.objects.create(account=self.acct, endpoint="orders_ready_to_ship", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": A, "awb": "VL1", "sku": "lota", "variation": "M", "quantity": 2,
                                                    "label": "Downloaded"},
                                                   {"sub_order_num": B, "awb": "VL2", "sku": "diya", "label": "Downloaded"}])
        self.run_("auto-1", "ab")
        out = self.keep("auto-1", process=lambda *a, **k: (_ for _ in ()).throw(RuntimeError("parser down")))
        f = MeeshoLabelFile.objects.get()
        self.assertFalse(f.sorted)                                                     # still printed, unsorted
        lo = LabelOrder.objects.get(order_id=A)
        self.assertEqual((lo.awb_number, lo.sku, lo.size, lo.qty, lo.business_id), ("VL1", "lota", "M", 2, self.biz.pk))
        self.assertIn("added to Labels from Meesho's list", f.summary)
        self.assertEqual(out["missing_on_meesho"], 0)

    def test_labels_meesho_made_that_never_reached_labels_are_reported(self):
        MeeshoSyncSnapshot.objects.create(account=self.acct, endpoint="orders_ready_to_ship", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": D, "awb": "VL9", "label": "Downloaded"},
                                                   {"sub_order_num": "9_1", "label": "Not Downloaded"}])
        self.run_("auto-1", "ab")
        out = self.keep("auto-1")
        self.assertEqual(out["missing_on_meesho"], 1)
        self.assertIn(D, MeeshoLabelFile.objects.get().summary)
        self.assertIn(D, self.sent.call_args_list[0].args[1])                           # said on Telegram too

    def test_the_log_shows_each_request_and_where_its_labels_are(self):
        self.run_("auto-1", "ab")
        waiting = self.run_("auto-1", "c")
        MeeshoSyncRun.objects.create(account=self.acct, kind="LABELS", status="FAILED", records=4,
                                     message="Meesho hasn't finished the labels", result={"batch": "auto-1", "request_id": "r9"})
        MeeshoSyncSnapshot.objects.create(account=self.acct, endpoint="orders_ready_to_ship", http_status=200, fetched_at=timezone.now(),
                                          payload=[{"sub_order_num": D, "awb": "VL9", "label": "Downloaded"}])
        self.keep("auto-1", broken={url("c")})
        c = APIClient()
        c.force_authenticate(self.admin)
        d = c.get(f"/api/business/{self.biz.id}/meesho-orders/label-log/").data
        states = {r["state"] for r in d["runs"]}
        self.assertEqual(states, {"in_labels", "waiting", "not_made"})
        row = next(r for r in d["runs"] if r["id"] == waiting.pk)
        self.assertIn("didn't return a PDF", row["keep_error"])
        self.assertEqual((d["totals"]["in_labels"], d["totals"]["waiting"]), (2, 1))
        self.assertEqual(d["made_not_in_labels"], [{"sub_order_no": D, "business": "Cosmify"}])
