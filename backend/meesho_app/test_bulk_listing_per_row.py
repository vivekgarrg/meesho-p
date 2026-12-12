"""Meesho bulk listing: a price per listing (random within a range, set on each row) and a description per listing."""

import io
import json
from decimal import Decimal

from openpyxl import load_workbook

from . import bulk_listing as bl
from .models import ParentItemPrice
from .test_bulk_listing_parent import ListingParentTestCase

SKUS = ("DIYA-001", "DIYA-002", "DIYA-003")


class PerRowTests(ListingParentTestCase):
    def setUp(self):
        super().setUp()
        ParentItemPrice.objects.create(business=self.business, item_id="BRASS-DIYA", item_price=Decimal("40"),
                                       tax_percent=5, packaging_cost=Decimal("2"), final_price=Decimal("44"))
        f = {x["key"]: x for x in self.spec["fields"]}
        self.price = f["meesho_price"]
        self.disc = bl.find_field(self.spec, role=bl.DISCOUNT_ROLE)
        self.desc = next(x for x in self.spec["fields"] if "description" in x["label"].lower() and not x["role"])

    def post(self, rows, shared):
        payload = {"mode": "new", "shared": shared, "parent": {"parent_id": "BRASS-DIYA"},
                   "image_urls": [f"https://example.com/{s}.jpg" for s in SKUS],
                   "rows": [{"product_name": f"Brass Diya {s}", "sku_id": s, "style_id": s,
                             "images": [f"https://example.com/{s}.jpg"], "overrides": o} for s, o in zip(SKUS, rows)]}
        return self.client.post(f"{self.base}/bulk-listing/generate/", {
            "platform": "meesho", "built_in": "puja_articles", "payload": json.dumps(payload)}, format="multipart")

    def cells(self, r, field):
        ws = load_workbook(io.BytesIO(r.content))[self.spec["sheet_name"]]
        start = self.spec["data_start_row"]
        return [ws[f'{field["column"]}{start + i}'].value for i in range(len(SKUS))]

    def test_each_listing_has_its_own_price_and_discount_and_description(self):
        shared = {k: v for k, v in self.shared.items() if k not in (self.disc["key"], self.desc["key"])}
        rows = [{self.price["key"]: p, self.desc["key"]: f"Brass diya no. {i}, handmade, 4 inch."}
                for i, p in enumerate(("49", "219", "247"))]
        r = self.post(rows, shared)
        self.assertEqual(r.status_code, 200, getattr(r, "data", r.content[:300]))
        self.assertEqual(self.cells(r, self.price), [49, 219, 247])
        self.assertEqual(self.cells(r, self.disc), [14, 20, 20])             # Meesho's default: 30%, at most ₹20
        self.assertEqual(self.cells(r, self.desc), [f"Brass diya no. {i}, handmade, 4 inch." for i in range(3)])

    def test_a_discount_the_seller_gave_is_kept_where_it_fits_the_price(self):
        rows = [{self.price["key"]: p, self.desc["key"]: "d"} for p in ("219", "234", "247")]
        r = self.post(rows, {**self.shared, self.disc["key"]: "22"})
        self.assertEqual(r.status_code, 200, getattr(r, "data", r.content[:300]))
        self.assertEqual(self.cells(r, self.disc), [22, 22, 22])

    def test_a_shared_discount_over_30_percent_of_a_random_price_gets_meeshos_default_there(self):
        rows = [{self.price["key"]: p, self.desc["key"]: "d"} for p in ("59", "219", "247")]
        r = self.post(rows, {**self.shared, self.disc["key"]: "22"})           # 22 is over 30% of ₹59
        self.assertEqual(r.status_code, 200, getattr(r, "data", r.content[:300]))
        self.assertEqual(self.cells(r, self.disc), [17, 22, 22])
        self.assertTrue(all(0 < d <= p * 0.3 for d, p in zip(self.cells(r, self.disc), self.cells(r, self.price))))

    def test_a_discount_that_doesnt_fit_given_for_the_row_or_for_all_is_refused(self):
        rows = [{self.price["key"]: "219", self.disc["key"]: "70", self.desc["key"]: "d"},
                {self.price["key"]: "234", self.desc["key"]: "d"}, {self.price["key"]: "247", self.desc["key"]: "d"}]
        r = self.post(rows, {**self.shared, self.disc["key"]: "20"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("at most 30%", r.data["error"])
        self.assertEqual(r.data["discount_rows"], [1])
        # One Meesho Price for every listing, and a discount over 30% of it.
        r = self.post([{self.desc["key"]: "d"}] * 3, {**self.shared, self.price["key"]: "50", self.disc["key"]: "16"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.data["discount_rows"], [1, 2, 3])

    def test_the_default_discount_follows_meeshos_own_formula(self):
        self.assertEqual(bl.default_discount("219"), 20)
        self.assertEqual(bl.default_discount("49"), 14)
        self.assertEqual(bl.default_discount("3"), "")                         # 30% rounds to 0: left blank
        self.assertEqual(bl.default_discount(""), "")
        self.assertTrue(bl.discount_ok("20", "67"))
        self.assertFalse(bl.discount_ok("20", "66"))
        self.assertFalse(bl.discount_ok("0", "200"))

    def test_a_required_description_missing_on_one_row_is_refused(self):
        if not self.desc["required"]:
            self.skipTest("this template's description isn't required")
        shared = {k: v for k, v in self.shared.items() if k != self.desc["key"]}
        rows = [{self.desc["key"]: "one"}, {self.desc["key"]: "two"}, {}]
        r = self.post(rows, shared)
        self.assertEqual(r.status_code, 400)
        self.assertIn(self.desc["label"], r.data["error"])


class WrongDefectiveDiscountUpgradeTests(ListingParentTestCase):
    """Meesho's templates now take a Wrong/Defective Return Discount: older templates and sheets come out that way."""

    def test_an_older_template_asks_for_the_discount_not_a_price(self):
        wb = bl.load_workbook(bl.built_in_path("puja_articles"))
        spec = bl.parse_template(wb)
        disc = bl.find_field(spec, role=bl.DISCOUNT_ROLE)
        self.assertEqual((disc["label"], disc["type"]), (bl.DISCOUNT_LABEL, "number"))
        self.assertIsNone(bl.find_field(spec, role="wrong_defective_price"))
        ws = wb[spec["sheet_name"]]
        col, price = disc["column"], bl.find_field(spec, key="meesho_price")["column"]
        self.assertEqual(ws[f"{col}5"].value, f'=IF(INT(MIN({price}5*30/100,20))=0,"",INT(MIN({price}5*30/100,20)))')
        dvs = [d for d in ws.data_validations.dataValidation if str(d.sqref).startswith(col)]
        self.assertEqual(len(dvs), 1)
        self.assertIn(f"{col}5<={price}5*30/100", dvs[0].formula1)
        self.assertFalse(bl.upgrade_wrong_defective(wb))                       # already the new form

    def test_a_template_already_on_the_discount_is_left_as_it_is(self):
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.title = "Kurtis-Fill this"
        ws["F3"], ws["G3"] = "\n\nMeesho Price\n\nx", f"\n\n{bl.DISCOUNT_LABEL}\n\ny"
        ws["G5"] = "=IF(INT(MIN(F5*30/100,20))=0,\"\",INT(MIN(F5*30/100,20)))"
        self.assertFalse(bl.upgrade_wrong_defective(wb))
        self.assertEqual(ws["G5"].value, "=IF(INT(MIN(F5*30/100,20))=0,\"\",INT(MIN(F5*30/100,20)))")

    def test_an_old_generated_sheet_downloads_with_the_discount(self):
        from .models import BulkListingBatch
        wb = bl.load_workbook(bl.built_in_path("puja_articles"))
        ws = next(w for w in wb.worksheets if "fill" in w.title.lower())
        ws["F5"], ws["G5"] = 219, 199            # Meesho Price, the old Wrong/Defective Returns Price
        ws["F6"], ws["G6"] = 49, 10              # price − it = ₹39: over 30%, so Meesho's default (₹14)
        buf = io.BytesIO()
        wb.save(buf)
        batch = BulkListingBatch.objects.create(business=self.business, platform=BulkListingBatch.PLATFORM_MEESHO,
                                                filename="old.xlsx", file_data=buf.getvalue(),
                                                source_kind=BulkListingBatch.SOURCE_BUILT_IN)
        r = self.client.get(f"{self.base}/bulk-listing/batches/{batch.pk}/download/")
        self.assertEqual(r.status_code, 200)
        out = load_workbook(io.BytesIO(r.content))
        ws = next(w for w in out.worksheets if "fill" in w.title.lower())
        self.assertIn(bl.DISCOUNT_LABEL, ws["G3"].value)
        self.assertEqual((ws["G5"].value, ws["G6"].value), (20, 14))
        self.assertIn("Discount", load_workbook(io.BytesIO(bytes(BulkListingBatch.objects.get().file_data)))["Validation Sheet"]["G1"].value)
