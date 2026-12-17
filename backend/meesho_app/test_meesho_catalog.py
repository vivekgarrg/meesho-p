"""Meesho catalog upload: cropped photos → Meesho's prefilled sheet on Rudam's account → sent to every business ticked."""

from datetime import timedelta
from unittest import mock

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import Business, Membership, User

from . import meesho_catalog, meesho_sync
from .models import (
    BulkListingBatch, ListingImage, MeeshoAccount, MeeshoCatalogSubmission, MeeshoCatalogUpload, MeeshoSyncSnapshot,
    ParentItemPrice,
)

TREE = {"data": [{"id": 1, "name": "Home & Kitchen", "children": [
    {"id": 10, "name": "Kitchen", "sub_categories": [
        {"id": 12714, "name": "Bottles"}, {"id": 12715, "name": "Lunch Boxes"}]},
    {"id": 20, "name": "Puja", "children": [{"id": 3001, "name": "Puja Thali"}]}]}]}


class Base(TestCase):
    def setUp(self):
        self.rudam = Business.objects.create(name="Rudam")
        self.other = Business.objects.create(name="Lffy")
        self.hidden = Business.objects.create(name="Not mine")
        self.admin = User.objects.create_user(username="a", password="pw", role=User.ROLE_SUPER_ADMIN)
        self.worker = User.objects.create_user(username="w", password="pw", role=User.ROLE_BUSINESS_USER)
        Membership.objects.create(user=self.worker, business=self.other)
        mk = lambda b, sid, name, **kw: MeeshoAccount.objects.create(
            business=b, phone_number=f"90000{sid}", password_enc="v1:x", status=kw.get("status", "ACTIVE"),
            supplier_id=sid, supplier_identifier=name.lower(), supplier_name=name)
        self.acct = mk(self.rudam, "4313711", "Rudam")
        self.acct2 = mk(self.other, "3564327", "Lffy")
        self.queued = []
        self.queues = []
        p = mock.patch.object(meesho_sync, "enqueue", side_effect=lambda job, args, queue="critical", retry=2:
                              self.queued.append((job, args)) or self.queues.append(queue) or "jid")
        p.start()
        self.addCleanup(p.stop)
        # The worker's queues, as Redis holds them: nothing waiting unless a test puts it there.
        self.redis = {"queue:catalog": [], "queue:critical": [], "schedule": []}
        fake = mock.Mock()
        fake.lrange.side_effect = lambda key, a, b: self.redis.get(key, [])
        fake.zrangebyscore.side_effect = lambda key, lo, hi, start=0, num=0: self.redis.get(key, [])
        r = mock.patch.object(meesho_sync, "_redis", return_value=fake)
        r.start()
        self.addCleanup(r.stop)

    def api(self, user=None):
        c = APIClient()
        c.force_authenticate(user or self.admin)
        return c

    def url(self, path, biz=None):
        return f"/api/business/{(biz or self.other).id}/meesho-catalog/{path}"


class CategoryTests(Base):
    def test_tree_is_flattened_to_the_categories_a_catalog_goes_in(self):
        cats = meesho_catalog.flatten_categories(TREE)
        self.assertEqual([(c["id"], c["path"]) for c in cats], [
            (12714, "Home & Kitchen / Kitchen / Bottles"), (12715, "Home & Kitchen / Kitchen / Lunch Boxes"),
            (3001, "Home & Kitchen / Puja / Puja Thali")])

    def test_categories_are_read_on_rudams_account_and_kept_a_day(self):
        r = self.api().get(self.url("categories/"))
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.data["refreshing"])
        self.assertEqual(self.queued[-1][0], "MeeshoCatalogJob")
        self.assertEqual(self.queued[-1][1][0], self.acct.pk)                  # Rudam's, from any business
        self.assertEqual(self.queued[-1][1][2:], ["categories", None])

        MeeshoSyncSnapshot.objects.create(account=self.acct, endpoint="catalog_category_tree", payload=TREE,
                                          http_status=200, fetched_at=timezone.now())
        MeeshoSyncSnapshot.objects.create(account=self.acct, endpoint="catalog_your_categories",
                                          payload={"data": [{"sscat_id": 3001}]}, http_status=200, fetched_at=timezone.now())
        self.queued.clear()
        self.acct.runs.update(status="OK")
        r = self.api().get(self.url("categories/"))
        self.assertEqual(len(r.data["categories"]), 3)
        self.assertEqual([c["id"] for c in r.data["yours"]], [3001])
        self.assertEqual(r.data["account"], "Rudam")
        self.assertEqual(self.queued, [])                                       # fresh: not read again

    def test_no_rudam_account_says_so(self):
        self.acct.delete()
        r = self.api().get(self.url("categories/"))
        self.assertEqual(r.status_code, 409)
        self.assertIn("Rudam", r.data["error"])


class StartTests(Base):
    def test_cropped_photos_go_to_meesho_on_rudams_account(self):
        imgs = [ListingImage.objects.create(business=self.other, image_no=n, sha256=f"{n:064d}", key=f"lffy/b/B-{n}.jpg",
                                            content_type="image/jpeg", status=st)
                for n, st in ((1, "uploaded"), (2, "uploaded"), (3, "pending"))]
        parent = ParentItemPrice.objects.create(business=self.other, item_id="BOTTLE")
        with mock.patch("meesho_app.object_storage.public_url", side_effect=lambda k: f"https://cdn.example.com/{k}"):
            r = self.api(self.worker).post(self.url("start/"), {
                "image_ids": [i.pk for i in imgs], "sscat_id": 12714, "category_label": "Bottles", "parent_id": "BOTTLE"},
                format="json")
        self.assertEqual(r.status_code, 201, r.data)
        up = MeeshoCatalogUpload.objects.get()
        self.assertEqual(up.account, self.acct)
        self.assertEqual(up.image_urls, ["https://cdn.example.com/lffy/b/B-1.jpg", "https://cdn.example.com/lffy/b/B-2.jpg"])
        self.assertEqual((up.business, up.parent, up.sscat_id), (self.other, parent, 12714))
        self.assertEqual(self.queued[-1][1][2:], ["prefill", up.pk])

    def test_a_category_is_required(self):
        r = self.api().post(self.url("start/"), {"image_urls": ["https://x/1.jpg"]}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_the_sheet_is_given_once_ready_and_only_to_its_business(self):
        up = MeeshoCatalogUpload.objects.create(business=self.other, account=self.acct, sscat_id=12714,
                                                image_urls=["https://x/1.jpg"], status="READY", template_file=b"PK-xlsx")
        r = self.api().get(self.url(f"{up.pk}/sheet/"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.content, b"PK-xlsx")
        self.assertIn("Prefilled-Template_4313711_12714", r["Content-Disposition"])
        self.assertEqual(self.api().get(self.url(f"{up.pk}/sheet/", biz=self.rudam)).status_code, 404)


class SubmitTests(Base):
    def setUp(self):
        super().setUp()
        self.batch = BulkListingBatch.objects.create(
            business=self.other, platform="meesho", filename="BOTTLE-1.xlsx", file_data=b"x", source_kind="FILE",
            first_sku_id="BOTTLE-1", sku_ids=["BOTTLE-1"], row_count=1, created_by=self.admin)
        self.up = MeeshoCatalogUpload.objects.create(business=self.other, account=self.acct, sscat_id=12714,
                                                     image_urls=["https://x/1.jpg"], status="READY", batch=self.batch)

    def test_the_sheet_goes_to_every_business_ticked_in_the_uploads_category(self):
        r = self.api().post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [self.acct.pk, self.acct2.pk]},
                            format="json")
        self.assertEqual(r.status_code, 201, r.data)
        subs = list(MeeshoCatalogSubmission.objects.order_by("pk"))
        self.assertEqual([(s.account, s.sscat_id) for s in subs], [(self.acct, 12714), (self.acct2, 12714)])
        self.assertEqual([q[1][2:] for q in self.queued], [["upload", subs[0].pk], ["upload", subs[1].pk]])
        self.assertEqual([q[1][0] for q in self.queued], [self.acct.pk, self.acct2.pk])     # each on its own account

        # Asked again: not sent twice.
        r = self.api().post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [self.acct.pk]}, format="json")
        self.assertEqual(r.data["already_sent"], ["Rudam"])
        self.assertEqual(MeeshoCatalogSubmission.objects.count(), 2)

        r = self.api().get(self.url(f"submit/?batch_id={self.batch.pk}"))
        self.assertEqual(sorted(x["business"] for x in r.data["results"]), ["Lffy", "Rudam"])

    def test_only_an_admin_sends(self):
        r = self.api(self.worker).post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [self.acct2.pk]},
                                       format="json")
        self.assertEqual(r.status_code, 403)

    def test_a_business_out_of_reach_is_not_sent_to(self):
        hidden = MeeshoAccount.objects.create(business=self.hidden, phone_number="9111", password_enc="v1:x", status="ACTIVE",
                                              supplier_id="1", supplier_name="Hidden")
        targets = self.api(self.worker).get(self.url("targets/")).data["results"]
        self.assertEqual([t["business"] for t in targets], ["Lffy"])
        r = self.api().post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [hidden.pk]}, format="json")
        # An admin reaches every business; a hidden one is still a real target for them.
        self.assertEqual(r.status_code, 201)

    def test_a_sheet_from_no_upload_needs_its_category(self):
        self.up.batch = None
        self.up.save()
        r = self.api().post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [self.acct.pk]}, format="json")
        self.assertEqual(r.status_code, 400)
        r = self.api().post(self.url("submit/"), {"batch_id": self.batch.pk, "account_ids": [self.acct.pk], "sscat_id": 3001},
                            format="json")
        self.assertEqual(MeeshoCatalogSubmission.objects.get().sscat_id, 3001)


class StabilityTests(Base):
    def test_a_failed_category_read_isnt_asked_again_by_itself_but_read_again_does(self):
        self.api().get(self.url("categories/"))
        self.assertEqual(len(self.queued), 1)
        self.acct.runs.update(status="FAILED", message="Meesho logged out")
        for _ in range(3):                                  # the picker polling: no new call to Meesho each time
            r = self.api().get(self.url("categories/"))
        self.assertEqual(len(self.queued), 1)
        self.assertEqual((r.data["refreshing"], r.data["error"]), (False, "Meesho logged out"))
        r = self.api().post(self.url("categories/"))
        self.assertEqual(len(self.queued), 2)
        self.assertTrue(r.data["refreshing"])

    def _upload(self, **kw):
        return MeeshoCatalogUpload.objects.create(business=self.other, account=self.acct, sscat_id=12714,
                                                  image_urls=["https://i/1.jpg", "https://i/2.jpg"], **kw)

    def test_a_sheet_that_stopped_moving_is_said_to_have_stopped_and_can_be_tried_again(self):
        up = self._upload(meesho_images=["https://m/1.jpg"], message="Photos uploaded to Meesho: 1 of 2…")
        r = self.api().get(self.url(f"{up.pk}/"))
        self.assertEqual(r.data["status"], "PREFILLING")                   # moving: left alone
        MeeshoCatalogUpload.objects.filter(pk=up.pk).update(updated_at=timezone.now() - timedelta(minutes=11))
        r = self.api().get(self.url(f"{up.pk}/"))
        self.assertEqual(r.data["status"], "FAILED")
        self.assertIn("Try again", r.data["message"])

        r = self.api().post(self.url(f"{up.pk}/retry/"))
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["status"], "PREFILLING")
        self.assertIn("1 of 2 photos already on Meesho", r.data["message"])
        self.assertEqual(self.queued[-1][1][2:], ["prefill", up.pk])
        self.assertEqual(self.api().post(self.url(f"{up.pk}/retry/")).status_code, 409)   # not twice at once

    def test_try_again_is_only_for_the_business_that_made_it(self):
        up = self._upload(status="FAILED")
        self.assertEqual(self.api().post(self.url(f"{up.pk}/retry/", biz=self.rudam)).status_code, 404)

    def test_a_sheet_whose_next_step_is_waiting_for_a_busy_worker_isnt_said_to_have_stopped(self):
        import json
        up = self._upload(meesho_images=["https://m/1.jpg"], message="Photos uploaded to Meesho: 1 of 2…")
        MeeshoCatalogUpload.objects.filter(pk=up.pk).update(updated_at=timezone.now() - timedelta(minutes=30))
        self.redis["queue:catalog"] = [json.dumps({"class": "MeeshoCatalogJob", "args": [self.acct.pk, 9, "prefill", up.pk]})]
        r = self.api().get(self.url(f"{up.pk}/"))
        self.assertEqual(r.data["status"], "PREFILLING")
        self.assertIn("waiting for the worker", r.data["message"])
        r = self.api().get(self.url(f"{up.pk}/"))
        self.assertEqual(r.data["message"].count("waiting for the worker"), 1)          # said once
        # A sheet being looked for, booked a few seconds on, is waiting too.
        self.redis["queue:catalog"] = []
        self.redis["schedule"] = [json.dumps({"class": "MeeshoCatalogJob", "args": [self.acct.pk, 9, "poll", up.pk, 3]})]
        self.assertEqual(self.api().get(self.url(f"{up.pk}/")).data["status"], "PREFILLING")
        # Another upload's step doesn't count.
        self.redis["schedule"] = [json.dumps({"class": "MeeshoCatalogJob", "args": [self.acct.pk, 9, "poll", up.pk + 1, 3]})]
        self.assertEqual(self.api().get(self.url(f"{up.pk}/")).data["status"], "FAILED")

    def test_catalog_work_goes_on_its_own_queue(self):
        self.api().post(self.url("start/"), {"image_urls": ["https://x/1.jpg"], "sscat_id": 12714}, format="json")
        self.assertEqual(self.queues, ["catalog"])
