import pandas as pd
import numpy as np
import openpyxl
from decimal import Decimal, InvalidOperation
from django.db import transaction, IntegrityError
from django.db.models import Sum, Count, Min, Max, ExpressionWrapper, F, DecimalField as DjDecimalField, Q as DQ, Prefetch, ProtectedError
from django.db.models.functions import Coalesce
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view, parser_classes
from rest_framework.parsers import MultiPartParser
from rest_framework.response import Response
from rest_framework.exceptions import NotFound, PermissionDenied
from datetime import datetime, time, timedelta, date as date_cls
import calendar
from collections import defaultdict
import requests as http_requests
import base64
import io
import zipfile
import re
import concurrent.futures
from PIL import Image
from .helpers.helper import status_wise_summary, strip_html
from accounts.models import Business, User
from .permissions import get_authorized_business, accessible_businesses
from .helpers import label_pdf
from .meesho_images import photo_map
from .return_images import return_image_map, _norm as return_image_map_key
from .helpers.label_pdf import extract_all_pages
from . import master_pricing, pricing_sync

from .helpers.label_pdf import extract_all_pages

from .models import OrderPayment, AdsCost, ReferralPayment, CompensationRecovery, FinalPrice, ListingImage, MasterItem, MasterItemComponent, MasterItemPriceHistory, Order, ParentItemPrice, ParentPriceHistory, LabelOrder, LabelDayReset, PurchaseBill, PurchaseItem, BlockedCustomer, InventoryAdjustment, ConsumableItem, ConsumablePurchase, ConsumableUsage, InventoryLog, MeeshoInventory, MeeshoPriceUpdate, ExpenseInvoice, ExpenseInvoiceItem, TransportCharge, PackedStockEvent, EstimatedProfitOrder, ReturnDelivery, GstTransaction, GstInvoiceDetail, ScannedOrder, ListingTemplate, ClaimTicket, WorkerTask, WalletEntry, WalletSettlement, TaskListing, PlatformRate, TaskDocument, BusinessCostSetting, Employee, EmployeePayment, EmployeeAttendance, EmployeeHoliday, BusinessOwner, Product, BulkListingBatch, ReturnVideoBatch, FlipkartOrderPayment, FlipkartOrder, OrderScanSetting
from .serializers import (
    OrderPaymentSerializer, AdsCostSerializer,
    ReferralPaymentSerializer, CompensationRecoverySerializer,
    FinalPriceSerializer,
    MasterItemSerializer,
    MasterItemComponentSerializer,
    MasterItemPriceHistorySerializer,
    ParentItemPriceSerializer,
    ParentPriceHistorySerializer,
    OrderSerializer,
    LabelOrderSerializer,
    ReturnDeliverySerializer,
    ScannedOrderSerializer,
    ListingTemplateSerializer,
    ClaimTicketSerializer,
    WorkerTaskSerializer,
    WalletEntrySerializer,
    WalletSettlementSerializer,
    TaskListingSerializer,
    PlatformRateSerializer,
    TaskDocumentSerializer,
    ProductSerializer,
    ReturnVideoBatchSerializer,
)


def safe_decimal(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    try:
        return Decimal(str(val))
    except (InvalidOperation, ValueError):
        return None


def safe_str(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    return str(val).strip()


def safe_date(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    try:
        return pd.to_datetime(val).date()
    except Exception:
        return None


def safe_datetime(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    try:
        dt = pd.to_datetime(val)
    except Exception:
        return None
    if dt is None or pd.isna(dt):
        return None
    # pandas Timestamp -> stdlib datetime
    if hasattr(dt, "to_pydatetime"):
        dt = dt.to_pydatetime()
    # With USE_TZ active, attach the project timezone so Django stores an
    # aware datetime instead of warning about a naive one.
    from django.conf import settings
    if getattr(settings, "USE_TZ", False) and timezone.is_naive(dt):
        dt = timezone.make_aware(dt, timezone.get_current_timezone())
    return dt


def safe_int(val):
    if val is None or (isinstance(val, float) and np.isnan(val)):
        return None
    try:
        return int(val)
    except (ValueError, TypeError):
        return None


def _workbook_from_upload(uploaded):
    """
    The spreadsheet to parse, unwrapping a .zip if that's what arrived.

    Returns (file_like, extracted_name). Meesho's payment export downloads as a
    zip, and making people unzip it first is a step that only exists because we
    didn't do it for them.

    The catch worth knowing: an .xlsx *is* a zip archive, so "does it start with
    PK" cannot decide this. The test is what's inside — an archive of exports
    contains members ending in .xlsx/.xls, while a workbook contains
    xl/workbook.xml and never another spreadsheet. Checking for members first is
    therefore unambiguous in both directions.
    """
    uploaded.seek(0)
    if uploaded.read(2) != b"PK":
        uploaded.seek(0)
        return uploaded, None          # .xls or anything else — hand it straight on
    uploaded.seek(0)

    try:
        archive = zipfile.ZipFile(uploaded)
        names = archive.namelist()
    except zipfile.BadZipFile:
        uploaded.seek(0)
        return uploaded, None          # let pandas produce the real complaint

    sheets = [
        n for n in names
        if n.lower().endswith((".xlsx", ".xls"))
        and not n.startswith("__MACOSX/")
        and not n.rsplit("/", 1)[-1].startswith(".")
    ]

    if not sheets:
        if "xl/workbook.xml" in names:
            uploaded.seek(0)
            return uploaded, None      # it's the workbook itself
        raise ValueError(
            "That zip has no Excel file in it. Upload the payment .xlsx, or the "
            "zip Meesho gave you with the sheet still inside."
        )

    # Several exports in one zip: the payment sheet is far and away the biggest,
    # so size is a better guess than filename, which Meesho changes freely.
    chosen = max(sheets, key=lambda n: archive.getinfo(n).file_size)
    try:
        data = archive.read(chosen)
    except RuntimeError as exc:
        if "password" in str(exc).lower() or "encrypted" in str(exc).lower():
            raise ValueError(
                "That zip is password-protected. Unzip it yourself and upload the "
                "Excel file directly."
            ) from exc
        raise
    return io.BytesIO(data), chosen


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_excel(request, business_id):
    """
    Upload a Meesho payment Excel file, or the zip it came in.
    Parses all 4 sheets and inserts/updates rows in the DB.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        source, extracted = _workbook_from_upload(file)
    except ValueError as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    try:
        xl = pd.ExcelFile(source)
    except Exception as e:
        hint = f" (from {extracted} inside the zip)" if extracted else ""
        return Response({"error": f"Could not read Excel file{hint}: {e}"},
                        status=status.HTTP_400_BAD_REQUEST)

    results = import_payment_workbook(business, xl)
    return Response({"success": True, "results": results}, status=status.HTTP_201_CREATED)


def _ist_today():
    from zoneinfo import ZoneInfo
    import datetime as _dt
    return _dt.datetime.now(ZoneInfo("Asia/Kolkata")).date()


_NO_TXN = ("", "nan", "None", "none", "-")


def _paid_txn(value):
    """Whether a sheet's transaction id is a real bank transfer (not blank/nan)."""
    v = safe_str(value)
    return bool(v) and v.lower() not in ("nan", "none", "-")


# Meesho's "Order Payments" sheet, column by column (completed and outstanding
# files alike).
ORDER_PAYMENT_COLUMNS = [
    "sub_order_no", "order_date", "dispatch_date", "product_name",
    "supplier_sku", "catalog_id", "order_source", "live_order_status",
    "product_gst_percent", "listing_price_incl_taxes", "quantity",
    "transaction_id", "payment_date", "final_settlement_amount",
    "price_type", "total_sale_amount", "total_sale_return_amount",
    "fixed_fee_revenue", "warehousing_fee", "return_premium",
    "return_premium_of_return", "meesho_commission_percentage",
    "meesho_commission_incl_gst", "meesho_gold_platform_fee",
    "meesho_mall_platform_fee", "fixed_fee_deduction",
    "warehousing_fee_deduction", "return_shipping_charge",
    "gst_compensation_prp_shipping", "shipping_charge_incl_gst",
    "other_support_service_charges", "waivers",
    "net_other_support_service_charges",
    "gst_on_net_other_support_service_charges",
    "tcs", "tds_rate_percent", "tds",
    "compensation", "claims", "recovery",
    "compensation_reason", "claims_reason", "recovery_reason",
]


def _order_payment_defaults(row):
    """One Order Payments sheet row → OrderPayment's fields (payment date and status included)."""
    return {
        "order_date": safe_datetime(row.get("order_date")),
        "dispatch_date": safe_date(row.get("dispatch_date")),
        "product_name": safe_str(row.get("product_name")),
        "supplier_sku": safe_str(row.get("supplier_sku")),
        "catalog_id": safe_int(row.get("catalog_id")),
        "order_source": safe_str(row.get("order_source")),
        "live_order_status": safe_str(row.get("live_order_status")),
        "product_gst_percent": safe_decimal(row.get("product_gst_percent")),
        "listing_price_incl_taxes": safe_decimal(row.get("listing_price_incl_taxes")),
        "quantity": safe_int(row.get("quantity")),
        "transaction_id": safe_str(row.get("transaction_id")),
        "payment_date": safe_date(row.get("payment_date")),
        "final_settlement_amount": safe_decimal(row.get("final_settlement_amount")),
        "price_type": safe_str(row.get("price_type")),
        "total_sale_amount": safe_decimal(row.get("total_sale_amount")),
        "total_sale_return_amount": safe_decimal(row.get("total_sale_return_amount")),
        "fixed_fee_revenue": safe_decimal(row.get("fixed_fee_revenue")),
        "warehousing_fee": safe_decimal(row.get("warehousing_fee")),
        "return_premium": safe_decimal(row.get("return_premium")),
        "return_premium_of_return": safe_decimal(row.get("return_premium_of_return")),
        "meesho_commission_percentage": safe_decimal(row.get("meesho_commission_percentage")),
        "meesho_commission_incl_gst": safe_decimal(row.get("meesho_commission_incl_gst")),
        "meesho_gold_platform_fee": safe_decimal(row.get("meesho_gold_platform_fee")),
        "meesho_mall_platform_fee": safe_decimal(row.get("meesho_mall_platform_fee")),
        "fixed_fee_deduction": safe_decimal(row.get("fixed_fee_deduction")),
        "warehousing_fee_deduction": safe_decimal(row.get("warehousing_fee_deduction")),
        "return_shipping_charge": safe_decimal(row.get("return_shipping_charge")),
        "gst_compensation_prp_shipping": safe_decimal(row.get("gst_compensation_prp_shipping")),
        "shipping_charge_incl_gst": safe_decimal(row.get("shipping_charge_incl_gst")),
        "other_support_service_charges": safe_decimal(row.get("other_support_service_charges")),
        "waivers": safe_decimal(row.get("waivers")),
        "net_other_support_service_charges": safe_decimal(row.get("net_other_support_service_charges")),
        "gst_on_net_other_support_service_charges": safe_decimal(row.get("gst_on_net_other_support_service_charges")),
        "tcs": safe_decimal(row.get("tcs")),
        "tds_rate_percent": safe_decimal(row.get("tds_rate_percent")),
        "tds": safe_decimal(row.get("tds")),
        "compensation": safe_decimal(row.get("compensation")),
        "claims": safe_decimal(row.get("claims")),
        "recovery": safe_decimal(row.get("recovery")),
        "compensation_reason": safe_str(row.get("compensation_reason")),
        "claims_reason": safe_str(row.get("claims_reason")),
        "recovery_reason": safe_str(row.get("recovery_reason")),
    }


def import_payment_workbook(business, xl):
    """
    Read a Meesho payment workbook (pd.ExcelFile) — Order Payments, Ads Cost,
    Referral Payments, Compensation and Recovery — into this business's tables.
    Shared by the upload above and the Meesho sync's payment import
    (management command import_meesho_payments). Returns per-sheet counts.
    """
    results = {}

    # ── 1. Order Payments ───────────────────────────────────────────────────
    if "Order Payments" in xl.sheet_names:
        df = pd.read_excel(xl, sheet_name="Order Payments", header=None, skiprows=2)
        df.columns = ORDER_PAYMENT_COLUMNS
        # Drop the formula-description row (row index 0 has letters like A, B, C...)
        df = df[df["sub_order_no"].notna()]
        df = df[~df["sub_order_no"].astype(str).str.match(r"^[A-Z\s\(\)\+\-\*\/]+$")]

        created = updated = unpaid = superseded = 0
        projections_cleared = set()
        paid_dates = set()
        written_no_txn = set()
        today = _ist_today()
        with transaction.atomic():
            for _, row in df.iterrows():
                pk = safe_str(row["sub_order_no"])
                if not pk:
                    continue
                # A row with no bank transfer and a payment date still to come
                # is outstanding (Meesho's outstanding-payments sheet), not paid:
                # in OrderPayment it would mark the order settled.
                if not _paid_txn(row.get("transaction_id")) and (safe_date(row.get("payment_date")) or today) > today:
                    unpaid += 1
                    continue
                defaults = _order_payment_defaults(row)
                defaults["outstanding"] = False           # in a completed file: paid (or Meesho's own record of it)
                # Composite lookup: (sub_order_no, payment_date, live_order_status)
                # allows multiple rows per order (e.g. affiliate-fee adjustments
                # alongside the main delivery row).
                lookup_payment_date    = defaults.pop("payment_date")
                lookup_live_status     = defaults.pop("live_order_status")
                if _paid_txn(defaults.get("transaction_id")):
                    if lookup_payment_date:
                        paid_dates.add(lookup_payment_date)
                    # A payment Meesho has made replaces what was only expected
                    # of it: an outstanding sheet's rows for the order (no bank
                    # transfer) would count it twice.
                    # (Outstanding rows of the order due on other days are real
                    # money still to come — those go when their own payout does.)
                    if pk not in projections_cleared:
                        projections_cleared.add(pk)
                        superseded += OrderPayment.objects.filter(business=business, sub_order_no=pk, outstanding=False).filter(
                            DQ(transaction_id__isnull=True) | DQ(transaction_id__in=_NO_TXN)).delete()[0]
                    # The same payment read again after the order's live status
                    # moved on (Shipped → Delivered…) is that row, not a new one.
                    same = (OrderPayment.objects.filter(
                        business=business, sub_order_no=pk, payment_date=lookup_payment_date,
                        transaction_id=defaults["transaction_id"], final_settlement_amount=defaults["final_settlement_amount"])
                        .exclude(live_order_status=lookup_live_status).first())
                    if same and not OrderPayment.objects.filter(business=business, sub_order_no=pk, payment_date=lookup_payment_date,
                                                                live_order_status=lookup_live_status).exists():
                        for k, v in defaults.items():
                            setattr(same, k, v)
                        same.live_order_status = lookup_live_status
                        same.save()
                        updated += 1
                        continue
                obj, was_created = OrderPayment.objects.update_or_create(
                    business=business,
                    sub_order_no=pk,
                    payment_date=lookup_payment_date,
                    live_order_status=lookup_live_status,
                    defaults=defaults,
                )
                if not _paid_txn(defaults.get("transaction_id")):
                    written_no_txn.add(obj.pk)            # this file's own row: never taken for a projection
                if was_created:
                    created += 1
                else:
                    updated += 1
        results["order_payments"] = {"created": created, "updated": updated}
        # A payout this file shows as made: any row for that date with no bank
        # transfer — the outstanding rows due that day included — was only
        # what was expected of it.
        if paid_dates:
            superseded += OrderPayment.objects.filter(business=business, payment_date__in=paid_dates).filter(
                DQ(transaction_id__isnull=True) | DQ(transaction_id__in=_NO_TXN)).exclude(pk__in=written_no_txn).delete()[0]
        if unpaid:
            results["order_payments"]["skipped_unpaid"] = unpaid
        if superseded:
            results["order_payments"]["projections_replaced"] = superseded

    # ── 2. Ads Cost ─────────────────────────────────────────────────────────
    if "Ads Cost" in xl.sheet_names:
        df = pd.read_excel(xl, sheet_name="Ads Cost", header=None, skiprows=2)
        df.columns = [
            "deduction_duration", "deduction_date", "campaign_id",
            "ad_cost", "credits_waivers_discounts",
            "ad_cost_incl_credits_waivers", "gst", "total_ads_cost",
        ]
        df = df[df["deduction_date"].notna()]
        df = df[~df["deduction_date"].astype(str).str.strip().str.startswith("No data")]

        created = skipped = 0
        with transaction.atomic():
            for _, row in df.iterrows():
                _, was_created = AdsCost.objects.update_or_create(
                    business=business,
                    deduction_duration=safe_date(row.get("deduction_duration")),
                    deduction_date=safe_date(row.get("deduction_date")),
                    campaign_id=safe_str(row.get("campaign_id")),
                    defaults={
                        "ad_cost": safe_decimal(row.get("ad_cost")),
                        "credits_waivers_discounts": safe_decimal(row.get("credits_waivers_discounts")),
                        "ad_cost_incl_credits_waivers": safe_decimal(row.get("ad_cost_incl_credits_waivers")),
                        "gst": safe_decimal(row.get("gst")),
                        "total_ads_cost": safe_decimal(row.get("total_ads_cost")),
                    },
                )
                if was_created:
                    created += 1
                else:
                    skipped += 1
        results["ads_cost"] = {"created": created, "updated": skipped}

    # ── 3. Referral Payments ─────────────────────────────────────────────────
    if "Referral Payments" in xl.sheet_names:
        df = pd.read_excel(xl, sheet_name="Referral Payments", header=None, skiprows=2)
        df.columns = [
            "reward_id", "payment_date", "store_name",
            "reason", "net_referral_amount", "taxes_gst_tds",
        ]
        df = df[df["reward_id"].notna()]
        df = df[~df["reward_id"].astype(str).str.startswith("No data")]

        created = updated = 0
        with transaction.atomic():
            for _, row in df.iterrows():
                pk = safe_str(row["reward_id"])
                if not pk:
                    continue
                obj, was_created = ReferralPayment.objects.update_or_create(
                    business=business,
                    reward_id=pk,
                    defaults={
                        "payment_date": safe_date(row.get("payment_date")),
                        "store_name": safe_str(row.get("store_name")),
                        "reason": safe_str(row.get("reason")),
                        "net_referral_amount": safe_decimal(row.get("net_referral_amount")),
                        "taxes_gst_tds": safe_decimal(row.get("taxes_gst_tds")),
                    },
                )
                if was_created:
                    created += 1
                else:
                    updated += 1
        results["referral_payments"] = {"created": created, "updated": updated}

    # ── 4. Compensation and Recovery ─────────────────────────────────────────
    if "Compensation and Recovery" in xl.sheet_names:
        df = pd.read_excel(xl, sheet_name="Compensation and Recovery", header=None, skiprows=2)
        df.columns = ["date", "program_name", "reason", "amount_incl_gst"]
        df = df[df["date"].notna()]
        df = df[~df["date"].astype(str).str.startswith("No data")]

        created = skipped = 0
        with transaction.atomic():
            for _, row in df.iterrows():
                # The sheet has no id column, so treat the full row
                # (date + program + reason + amount, scoped to the business)
                # as its natural key. Skip rows that already exist so
                # re-uploading the same sheet doesn't duplicate entries.
                lookup = dict(
                    business=business,
                    date=safe_date(row.get("date")),
                    program_name=safe_str(row.get("program_name")),
                    reason=safe_str(row.get("reason")),
                    amount_incl_gst=safe_decimal(row.get("amount_incl_gst")),
                )
                if CompensationRecovery.objects.filter(**lookup).exists():
                    skipped += 1
                    continue
                CompensationRecovery.objects.create(**lookup)
                created += 1
        results["compensation_recovery"] = {"created": created, "skipped": skipped}

    return results


def _inc(d, key, value=None):
    """Increment dict[key] by value (default 1). Skips None keys."""
    if key is None:
        return
    if key not in d:
        d[key] = 0
    if value is not None:
        d[key] += value
    else:
        d[key] += 1


# ── Order status constants ─────────────────────────────────────────────────────

_DELIVERED_STATUSES = frozenset(["DELIVERED"])

_EXCHANGE_STATUSES = frozenset(["EXCHANGE", "EXCHANGED"])

_RETURN_STATUSES  = frozenset([
    "RETURN", "RETURNED", "PREMIUM_RETURN",
])
_RTO_STATUSES = frozenset([
    "RTO", "RTO_COMPLETE"
])
_SHIPPED_STATUSES = frozenset(["SHIPPED", "IN TRANSIT"])

# Canonical accumulator key mapping (DB value → frontend-visible bucket key)
_STATUS_KEY_NORM = {
    "rto_complete":   "rto",
    "premium_return": "return",
    "returned":       "return",      # order summary uses "Returned"; payments sheet uses "Return"
    "exchanged":      "exchange",    # order summary uses "Exchanged"; payments sheet uses "Exchange"
    "in transit":     "shipped",     # order summary uses "In Transit"; payments sheet uses "Shipped"
}

def _norm_key(raw_lower):
    return _STATUS_KEY_NORM.get(raw_lower, raw_lower)


# ── Row-level helpers ──────────────────────────────────────────────────────────

def _payment_date_key(row):
    """Sort key: payment_date asc, fallback to order_date, fallback to epoch."""
    import datetime as _dt
    pd = row.payment_date
    if pd is not None:
        return pd
    od = row.order_date
    return od.date() if od else _dt.date.min


def _classify_rows(payment_rows):
    rows = sorted(payment_rows, key=_payment_date_key, reverse=True)
    main_all = [r for r in rows if r.live_order_status]
    adj      = [r for r in rows if not r.live_order_status]
    
    _seen: dict = {}
    for r in main_all:
        _seen[r.live_order_status.upper()] = r
        _seen[r.live_order_status.upper()] = r
    main = list(_seen.values())


    _seen2: dict = {}
    for r in adj:
        if r.claims and r.claims > 0:
            _seen2["claim"] = r
        elif r.recovery_reason and r.recovery_reason.lower() == "affiliate fee":
            _seen2["affiliate"] = r
        elif r.recovery_reason and r.recovery_reason.lower() == "return assurance program fees":
            _seen2["return_assurance"] = r
        else:
            _seen2["others"] = r
            _seen2["others"] = r
                
        
    all_known_statuses = (
    _DELIVERED_STATUSES
    | _SHIPPED_STATUSES
    | _RETURN_STATUSES
    | _RTO_STATUSES
    | _EXCHANGE_STATUSES
)

    rto_rows = [r for r in main if r.live_order_status.upper() in _RTO_STATUSES]
    return_rows = [r for r in main if r.live_order_status.upper() in _RETURN_STATUSES]
    shipped        = [r for r in main if r.live_order_status.upper() in _SHIPPED_STATUSES]
    delivered_rows = [r for r in main if r.live_order_status.upper() in _DELIVERED_STATUSES]
    exchange_rows = [r for r in main if r.live_order_status.upper() in _EXCHANGE_STATUSES]
    other_status_rows = [r for r in main if r.live_order_status.upper() not in all_known_statuses]
    
    claim_rows = _seen2.get("claim", [])
    affiliate_rows = _seen2.get("affiliate", [])
    return_assurance_rows = _seen2.get("return_assurance", [])
    other_adj_rows = _seen2.get("others", [])

    return {
        "rows":           rows,
        "main":           main,
        "adj":            adj,

        #status wise rows
        "shipped_rows":   shipped,
        "return_rows":    return_rows,
        "delivered_rows": delivered_rows,
        "rto_rows": rto_rows,
        "exchange_rows": exchange_rows,
        "other_status_rows": other_status_rows,

        #adjustment rows
        "claim_rows": claim_rows,
        "affiliate_rows": affiliate_rows,
        "return_assurance_rows": return_assurance_rows,
        "other_adj_rows": other_adj_rows
    }


def _resolve_settlement(c):
    """
    What one sub-order actually settled to. The single source of truth — every
    screen must agree on this number or the same order shows two different
    profits.

    Meesho's payment sheet is not a ledger of distinct money movements. It
    reports the sub-order's *state* on each payment date, so one payout is
    re-listed as the order progresses: sub-order 303516752403635392_1 carries
    the same +267.53 under two different dates. Summing the rows therefore
    double-counts. Taking only the last row is no better — it throws away
    credits that really were paid.

    Two shapes of closing row have to be told apart, and they need opposite
    handling:

      Reversal        Shipped +290.41, Return -447.41   (= -290.41 - 157 ship)
                      The closing row already contains the clawback, so the two
                      are added:                    net -157.00

      Charge-only     Delivered +190.75, Return -157.00 (shipping alone)
                      Nothing was clawed back, which means the payout was never
                      disbursed — the credit is provisional and superseded:
                      net -157.00, not +33.75

    They separate cleanly on magnitude: a row that reverses a payout is always
    larger than the payout it reverses. The alternative reading — that Meesho
    pays out ₹190.75 and takes back only ₹157 on an item the customer sent
    back, letting the seller keep ₹33.75 — is not something the sheet ever
    means.

    Credit rows are collapsed to the largest single one rather than summed,
    since SHIPPED and DELIVERED are the same advance seen at two moments.
    """
    # _classify_rows already keeps one row per status; this collapses the
    # remaining SHIPPED-vs-DELIVERED duplication of a single payout.
    credit_rows = c["delivered_rows"] + c["shipped_rows"]
    credit = max((Decimal(r.final_settlement_amount or 0) for r in credit_rows),
                 default=Decimal("0"))

    closing_rows = c["return_rows"] + c["rto_rows"] + c["exchange_rows"]
    closing = sum(Decimal(r.final_settlement_amount or 0) for r in closing_rows)

    # Claims, affiliate fees and other blank-status lines are genuinely separate
    # money movements, so they always add on top.
    extra = sum(Decimal(r.final_settlement_amount or 0)
                for r in c["adj"] + c["other_status_rows"])

    if closing_rows:
        if credit > 0 and abs(closing) <= credit:
            return closing + extra          # charge-only: the credit never landed
        return credit + closing + extra     # reversal: both are real
    return credit + extra


def _extract_claims(adj_rows):
    """Total claims money credited from Meesho (info-only, not in P&L)."""
    total = Decimal("0")
    for r in adj_rows:
        total += Decimal(r.claims or 0)
    return total

def _extract_return_fee(main_rows):
    """Total claims money credited from Meesho (info-only, not in P&L)."""
    total = Decimal("0")
    for r in main_rows:
        total += Decimal(r.return_shipping_charge or 0)
    return total


def _output_gst(c, includes_gst):
    """
    GST collected on what was actually sold, for one sub-order.

    Only DELIVERED and EXCHANGE orders are a completed sale. A return or an RTO
    never transferred the goods, so no output tax arises on it — counting those
    would inflate the bill by every order that came back.

    Returns (gst, taxable_value). `taxable_value` is the ex-GST sale, which is
    the figure a GSTR-1 actually carries.
    """
    rows = c["delivered_rows"] or c["exchange_rows"]
    gst = Decimal("0")
    taxable = Decimal("0")
    hundred = Decimal("100")
    for r in rows:
        sale = Decimal(r.total_sale_amount or 0)
        rate = Decimal(r.product_gst_percent or 0)
        if sale <= 0 or rate <= 0:
            continue
        if includes_gst:
            component = sale * rate / (hundred + rate)
            taxable += sale - component
        else:
            component = sale * rate / hundred
            taxable += sale
        gst += component
    return gst, taxable


def _packaging_charge(bucket, rate, cost_setting):
    """
    The packaging an order that ended in `bucket` actually carries.

    The single place the business's policy is applied. Both profit engines go
    through here — the settled one (compute_order_net) and the estimate over
    orders Meesho hasn't paid for yet (_compute_estimated_profit_summary) — so
    the Overview and the Estimated Profit tab cannot disagree about whether a
    box was charged. Adding a third caller means adding it here, not copying
    the rule.
    """
    rate = Decimal(str(rate or 0))
    statuses = set(cost_setting.packaging_statuses if cost_setting
                   else BusinessCostSetting.DEFAULT_PACKAGING_STATUSES)
    if bucket not in statuses:
        return Decimal("0")
    # An exchange ships out a second time, so it consumes a second box.
    double = cost_setting.exchange_uses_two_packets if cost_setting else True
    if bucket == BusinessCostSetting.EXCHANGE and double:
        return rate * Decimal("2")
    return rate


def _cost_setting(business):
    """
    This business's cost policy, created with the historical defaults the first
    time anything asks. Every profit path goes through here so the Overview,
    the SKU breakdown and the daily figures can't disagree about which orders
    were charged for packaging.
    """
    setting, _ = BusinessCostSetting.objects.get_or_create(business=business)
    return setting


def _aware_day_bounds(date_from, date_to):
    """
    (start, end) as aware datetimes for an inclusive [date_from, date_to] range
    — start is midnight of date_from, end is midnight of the day *after*
    date_to (use with __gte / __lt).

    Deliberately not a `__date__gte` / `__date__lte` lookup on a DateTimeField:
    in MySQL that compiles to CONVERT_TZ(field, 'UTC', 'Asia/Kolkata'), which
    silently returns NULL — and so matches zero rows — on a server that hasn't
    had its named-timezone tables loaded (mysql_tzinfo_to_sql). That's true of
    some managed MySQL instances (seen on prod) but not necessarily a local
    dev database, so the same upload can show a different month's numbers on
    each without any error being raised. Aware day-bounds compare the stored
    UTC datetime directly and never invoke CONVERT_TZ.
    """
    start = end = None
    if date_from:
        try:
            start = timezone.make_aware(datetime.strptime(date_from, "%Y-%m-%d"))
        except ValueError:
            pass
    if date_to:
        try:
            end = timezone.make_aware(datetime.strptime(date_to, "%Y-%m-%d") + timedelta(days=1))
        except ValueError:
            pass
    return start, end


def _affiliate_total(adj_rows):
    raw = sum(Decimal(r.final_settlement_amount or 0)
              for r in adj_rows if r.recovery_reason == "Affiliate Fee")
    return raw if raw else Decimal("0")


def _return_assurance_total(adj_rows):
    raw = sum(Decimal(r.final_settlement_amount or 0)
              for r in adj_rows if r.recovery_reason and r.recovery_reason.lower() == "return assurance program fees")
    return raw if raw else Decimal("0")


# ── Per-order profit formula ───────────────────────────────────────────────────

def compute_order_net(payment_rows, sku_final_price, sku_packaging_price, quantity, unique_statuses,
                      sku_item_price=None, sku_tax_percent=None, cost_setting=None):
    # list(["Cancelled", "Delivered", "Return", "RTO", "Shipped", "Exchange", "Unknown"])

    ZERO = Decimal("0")
    TWO  = Decimal("2")
    qty  = Decimal(str(quantity))

    purchase_cost  = Decimal(str(sku_item_price or 0)) * qty   # item_cost × qty
    packaging_cost = Decimal(str(sku_packaging_price or 0))    # fixed per order, not × qty
    # Tax applies to the purchase value, which already includes × qty — so the
    # rate must NOT be multiplied by qty a second time. (It used to be, which
    # squared the quantity and overstated cost on every multi-unit order.)
    tax_cost       = purchase_cost * Decimal(str(sku_tax_percent or 0)) / Decimal("100")

    # Which outcomes consume a box is the owner's call, not a property of the
    # data — see BusinessCostSetting and _packaging_charge.
    def packaging_for(bucket):
        return _packaging_charge(bucket, packaging_cost, cost_setting)

    c = _classify_rows(payment_rows)

    adj_rows      = c["adj"]
    main_rows     = c["main"]
    affiliate_fees = _affiliate_total(adj_rows)
    return_assurance_fees = _return_assurance_total(adj_rows)
    claims         = _extract_claims(adj_rows)
    return_shipping_fee = _extract_return_fee(main_rows)
    sub_order_no   = payment_rows[0].sub_order_no

    total_settlement = _resolve_settlement(c)

    net = 0
    status = ""

    claimed_orders = c["claim_rows"]
    return_orders = c["return_rows"]
    rto_orders = c["rto_rows"]
    exchange_orders = c["exchange_rows"]
    delivered_orders = c["delivered_rows"]
    shipped_orders = c["shipped_rows"]
    
    final_purchasing = 0
    # Packaging actually charged to this order, so the totals can report what
    # was deducted rather than what the SKU's rate happens to be.
    packaging_applied = ZERO

    # Miscellaneous deductions (recoveries such as "missing items", insurance,
    # short-video commission — blank-status rows) are separate money movements:
    # already in total_settlement, they never decide how the order is costed.
    # They used to zero the whole order — dropping its item cost while its
    # settlement still counted as revenue, and the deduction from its SKU.
    if claimed_orders:
        packaging_applied = packaging_for(BusinessCostSetting.CLAIM)
        final_purchasing = purchase_cost + packaging_applied
        net = total_settlement - final_purchasing
        status = unique_statuses[0]
    elif exchange_orders:
        packaging_applied = packaging_for(BusinessCostSetting.EXCHANGE)
        final_purchasing = purchase_cost + packaging_applied + tax_cost
        net = total_settlement - final_purchasing
        status = unique_statuses[-2]
    elif return_orders:
        # The item comes back, so there is no purchase cost to carry — but the
        # box that went out with it is gone, if the owner counts it.
        packaging_applied = packaging_for(BusinessCostSetting.RETURN)
        final_purchasing = packaging_applied
        net = total_settlement - final_purchasing
        status = unique_statuses[-5]
    elif rto_orders:
        packaging_applied = packaging_for(BusinessCostSetting.RTO)
        final_purchasing = packaging_applied
        net = total_settlement - final_purchasing
        status = unique_statuses[-4]
    elif delivered_orders:
        packaging_applied = packaging_for(BusinessCostSetting.DELIVERED)
        final_purchasing =  purchase_cost + packaging_applied + tax_cost
        net = total_settlement - final_purchasing
        status = unique_statuses[-6]
    elif shipped_orders:
        # Not resolved yet — provisional. The item has already gone out, so
        # its cost is charged now (packaging follows the DELIVERED policy,
        # since that's the outcome a shipped order is expected to become,
        # not a claim that it definitely will); the settlement itself is
        # Meesho's advance and can still be reversed by a later return/RTO.
        # This "net" is intentionally kept out of net_profit at the caller —
        # see accumulate_sku_profit / profit_summary's revenue exclusion.
        packaging_applied = packaging_for(BusinessCostSetting.DELIVERED)
        final_purchasing = purchase_cost + packaging_applied + tax_cost
        net = total_settlement - final_purchasing
        status = "Shipped"
    else:
        # No delivered/return/RTO/exchange/shipped row: a cancelled (or other)
        # order's charges, or deductions alone. No goods went out, so no item
        # cost — but every rupee Meesho took or paid counts.
        final_purchasing = 0
        net = total_settlement
        cancelled = any((r.live_order_status or "").upper() == "CANCELLED" for r in c["other_status_rows"])
        status = "Cancelled" if cancelled else unique_statuses[-1]

    return {
        "net": net, 
        "status": status,
        "total_settlement": total_settlement,
        "purchase_cost": purchase_cost,
        # The SKU's packaging rate, and what this order was actually charged —
        # they differ whenever the outcome is one the owner excluded.
        "packaging_rate": packaging_cost,
        "packaging_cost": packaging_applied,
        "tax_cost": tax_cost,
        "quantity": qty,
        "sub_order_no": sub_order_no,
        "affiliate_fees": affiliate_fees,
        "return_assurance_fees": return_assurance_fees,
        "return_shipping_fee" : return_shipping_fee,
        "claims": claims,
        "final_purchase_cost": final_purchasing
    }


# ── SKU accumulator helpers ────────────────────────────────────────────────────

def _init_sku_bucket(key, loss_or_profit, sku):
    """Zero-initialise a status bucket (delivered/return/rto) if not yet seen."""
    field = f"{key}_{loss_or_profit}"
    if sku.get(field) is None:
        sku[field]                    = 0
        sku[f"{key}_purchase_cost"]   = 0
        sku[f"{key}_packaging_cost"]  = 0
        sku[f"{key}_count"]           = 0
        sku[f"{key}_quantity"]        = 0
        sku[f"{key}_final_purchase_cost"] = 0
        sku[f"{key}_tax_cost"] = 0
        sku[f"{key}_total_settlement"] = 0
        sku[f"{key}_payment_rows"] = []


def _ensure_status_buckets(sku, _unique_statuses):
    """Pre-initialise the six main buckets + other_net so no KeyError later."""
    _init_sku_bucket("delivered", "profit", sku)
    _init_sku_bucket("return",    "loss",   sku)
    _init_sku_bucket("rto",       "loss",   sku)
    _init_sku_bucket("exchange",  "net",    sku)
    _init_sku_bucket("claim",     "loss",   sku)
    _init_sku_bucket("unknown",     "loss",   sku)
    # Provisional — not yet resolved. Kept in its own bucket rather than
    # folded into "other" so it can be shown as its own labeled figure and
    # deliberately excluded from net_profit (see profit_summary's revenue
    # exclusion for the matching top-line half of this).
    _init_sku_bucket("shipped",   "profit", sku)
    if sku.get("other_net") is None:
        sku["other_net"]   = 0
        sku["other_count"] = 0


def _inject_order_into_bucket(sku, result, net):
    status_upper = (result["status"] or "").upper()
    raw = _norm_key((result["status"] or "").lower())

    if raw == "claim" or raw == "exchange" :
        _inc(sku, f"{raw}_loss",         net)
    elif raw in ("return", "rto"):
        _inc(sku, f"{raw}_loss",           net)
    elif status_upper in _DELIVERED_STATUSES:
        _inc(sku, "delivered_profit",         net)
    elif raw == "shipped":
        _inc(sku, "shipped_profit",       net)
    else:
        _inc(sku, "other_net",   net)
        _inc(sku, "other_count")

    _inc(sku, f"{raw}_purchase_cost",  result["purchase_cost"])
    _inc(sku, f"{raw}_packaging_cost", result["packaging_cost"])
    _inc(sku, f"{raw}_count")
    _inc(sku, f"{raw}_quantity",       result["quantity"])
    _inc(sku, f"{raw}_final_purchase_cost", result["final_purchase_cost"])
    _inc(sku, f"{raw}_tax_cost", result["tax_cost"])
    _inc(sku, f"{raw}_total_settlement", result["total_settlement"])


# ── Per-SKU accumulator ────────────────────────────────────────────────────────

def accumulate_sku_profit(sku_id, obj, result, price_map, packaging_map, unique_statuses):
    if sku_id not in obj:
        obj[sku_id] = {
            "order_count":    0,
            "one_unit_price": price_map.get(sku_id, Decimal("0")),
            "total_purchase_cost":  0,
            "settled_amount":       0,
            "affiliate_adj":        0,
            "return_assurance_adj": 0,
        }

    sku = obj[sku_id]
    net = result["net"]

    _inc(sku, "affiliate_adj", result["affiliate_fees"])
    _inc(sku, "return_assurance_adj", result["return_assurance_fees"])
    _ensure_status_buckets(sku, unique_statuses)
    _inc(sku, "order_count")
    
    # ── Settled order: route to status bucket (claim-first priority) ─────────
    _inject_order_into_bucket(sku, result, net)
    _inc(sku, "settled_amount", result["total_settlement"])
    
    if result.get("status") == "Claim":
        _inc(sku, "claims_total", result["claims"])

    sku["net_profit"] = (
        Decimal(sku.get("delivered_profit", 0)) +
        Decimal(sku.get("return_loss",      0)) +
        Decimal(sku.get("rto_loss",         0)) +
        Decimal(sku.get("exchange_loss",     0)) +
        Decimal(sku.get("claim_loss",       0))
    )
    # Returns and RTOs carry no item cost — the goods came back — but they do
    # carry packaging once the business opts in, and the bottom line is derived
    # from this figure. Leaving them out would let the setting change the
    # per-outcome buckets while net profit sat still. Both are zero under the
    # default policy, so this is a no-op until somebody turns them on.
    sku["total_purchase_cost"] = (
        Decimal(sku.get("delivered_final_purchase_cost", 0))
        + Decimal(sku.get("exchange_final_purchase_cost", 0))
        + Decimal(sku.get("claim_final_purchase_cost", 0))
        + Decimal(sku.get("return_final_purchase_cost", 0))
        + Decimal(sku.get("rto_final_purchase_cost", 0))
    )
    sku["total_tax_cost"] = Decimal(sku.get("delivered_tax_cost", 0)) +  Decimal(sku.get("exchange_tax_cost", 0)) +  Decimal(sku.get("claim_tax_cost", 0))
    sku["total_packaging_cost"] = Decimal(sku.get("delivered_packaging_cost", 0)) +  Decimal(sku.get("exchange_packaging_cost", 0)) +  Decimal(sku.get("claim_packaging_cost", 0))
    sku["total_packaging_cost_for_returns"] = Decimal(sku.get("return_packaging_cost", 0)) + Decimal(sku.get("rto_packaging_cost", 0))
    # Every box charged to profit, whichever outcome it went out on — this is
    # the figure the Overview card reports.
    sku["total_packaging_cost_all"] = (
        sku["total_packaging_cost"] + sku["total_packaging_cost_for_returns"]
    )
    

@api_view(["GET"])
def available_months(request, business_id):
    """
    Returns distinct order months (YYYY-MM) newest first.
    Primary source: Order.order_date (DateField, reliable).
    Falls back to OrderPayment.order_date if Order table is empty.
    Flipkart's order months (orders report and settlement payments) are
    included too, so a business that only sells there still gets a period list.
    """
    business = get_authorized_business(request, business_id)
    dates = list(Order.objects.filter(business=business).dates("order_date", "month", order="DESC"))
    if not dates:
        # Not .dates() on this DateTimeField: on MySQL that truncates via
        # CONVERT_TZ(), which returns NULL (so every row collapses to month
        # None) on a server without named-timezone tables loaded — see
        # _aware_day_bounds. Bucketing by localtime() in Python sidesteps it.
        raw = (
            OrderPayment.objects
            .filter(business=business)
            .exclude(order_date=None)
            .values_list("order_date", flat=True)
        )
        months = {
            (timezone.localtime(d) if timezone.is_aware(d) else d).strftime("%Y-%m")
            for d in raw
        }
    else:
        months = {d.strftime("%Y-%m") for d in dates}
    for model in (FlipkartOrder, FlipkartOrderPayment):
        months.update(
            d.strftime("%Y-%m")
            for d in model.objects.filter(business=business).dates("order_date", "month")
        )
    return Response(sorted(months, reverse=True))


@api_view(["GET"])
def unsettled_orders(request, business_id):
    """Orders in the Order table that have no matching OrderPayment record."""
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")
    page      = int(request.GET.get("page", 1))
    page_size = int(request.GET.get("page_size", 50))
    search    = request.GET.get("search", "")

    order_qs = Order.objects.filter(business=business)
    if date_from:
        order_qs = order_qs.filter(order_date__gte=date_from)
    if date_to:
        order_qs = order_qs.filter(order_date__lte=date_to)
    if search:
        order_qs = order_qs.filter(
            DQ(sub_order_no__icontains=search) |
            DQ(sku__icontains=search) |
            DQ(product_name__icontains=search)
        )

    settled_nos = set(OrderPayment.objects.filter(business=business, outstanding=False).values_list("sub_order_no", flat=True).distinct())
    # Deduplicate to latest status per sub_order_no before listing
    latest_qs    = Order.latest_per_order(base_qs=order_qs)
    unsettled_qs = (
        latest_qs
        .exclude(sub_order_no__in=settled_nos)
        .exclude(reason_for_credit_entry__iexact="cancelled")
        # RTO orders (RTO/RTO_COMPLETE/RTO_LOCKED/RTO_OFD — see _CUST_RTO_STATUSES)
        # settle through the return flow, not a payment record, so a missing
        # OrderPayment row for one doesn't mean anything is actually pending —
        # it would otherwise never leave this list. Case-sensitive on purpose,
        # matching _CUST_RTO_STATUSES' own values, since reason_for_credit_entry
        # comes through uppercase from Meesho's export.
        .exclude(reason_for_credit_entry__in=_CUST_RTO_STATUSES)
        .order_by("-order_date")
    )

    total       = unsettled_qs.count()
    total_value = unsettled_qs.aggregate(v=Sum("supplier_discounted_price"))["v"] or 0

    start = (page - 1) * page_size
    items = unsettled_qs[start: start + page_size]
    return Response({
        "total": total,
        "total_value": float(total_value),
        "page": page,
        "page_size": page_size,
        "results": OrderSerializer(items, many=True).data,
    })


@api_view(["GET"])
def unscheduled_payments(request, business_id):
    """Expected ("unscheduled") payments for shipped-but-not-yet-settled orders.

    These are orders whose settlement hasn't landed yet (no OrderPayment row).
    For each we estimate the *gross* payout from the order's own discounted
    price and compare it against the SKU's landed cost (FinalPrice) to surface
    a rough margin — so low-margin products can be spotted and stopped before
    the money comes in. This is an estimate, not the final settlement (Meesho
    deductions are not applied here).

    Query params: month (YYYY-MM) or date_from/date_to, search, threshold
    (per-unit margin below which a row/product is flagged; default 50),
    page, page_size.
    """
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")
    month     = request.GET.get("month", "")
    search    = request.GET.get("search", "")
    page      = int(request.GET.get("page", 1))
    page_size = int(request.GET.get("page_size", 50))
    try:
        threshold = Decimal(str(request.GET.get("threshold", "50")))
    except Exception:
        threshold = Decimal("50")

    if month:
        # Convert YYYY-MM to an inclusive date range.
        y, m = (int(x) for x in month.split("-"))
        date_from = f"{y:04d}-{m:02d}-01"
        date_to = f"{y + (m // 12):04d}-{(m % 12) + 1:02d}-01"  # first of next month (exclusive-ish)

    order_qs = Order.objects.filter(business=business)
    if date_from:
        order_qs = order_qs.filter(order_date__gte=date_from)
    if date_to:
        order_qs = order_qs.filter(order_date__lt=date_to) if month else order_qs.filter(order_date__lte=date_to)
    if search:
        order_qs = order_qs.filter(
            DQ(sub_order_no__icontains=search) |
            DQ(sku__icontains=search) |
            DQ(product_name__icontains=search)
        )

    settled_nos = set(OrderPayment.objects.filter(business=business, outstanding=False).values_list("sub_order_no", flat=True).distinct())
    unsettled_qs = (
        Order.latest_per_order(base_qs=order_qs)
        .exclude(sub_order_no__in=settled_nos)
        .exclude(reason_for_credit_entry__iexact="cancelled")
        .order_by("-order_date")
    )

    # SKU -> per-unit landed cost (final_price already bakes in item price,
    # tax and packaging; fall back to item_price when final_price is unset).
    cost_by_sku = _SkuMap()
    for fp in FinalPrice.objects.filter(business=business).only("sku_id", "final_price", "item_price"):
        cost_by_sku[fp.sku_id] = fp.final_price if fp.final_price is not None else fp.item_price
    pricing = _PriceResolver(business)

    def estimate(order):
        qty = order.quantity or 1
        expected = (order.supplier_discounted_price or order.supplier_listed_price or Decimal("0")) * qty
        unit_cost = cost_by_sku.get(order.sku)
        has_cost = unit_cost is not None
        if has_cost:                                   # what it cost on the day it was ordered
            unit_cost = pricing.effective_price(order.sku, order.order_date)[0] or unit_cost
        cost = (unit_cost or Decimal("0")) * qty
        margin = expected - cost if has_cost else None
        margin_pu = (margin / qty) if (has_cost and qty) else None
        return expected, unit_cost, cost, margin, margin_pu, has_cost

    # ── Per-product aggregation across the WHOLE unsettled set ──
    agg = {}
    for o in unsettled_qs.only("sku", "product_name", "quantity", "order_date",
                               "supplier_discounted_price", "supplier_listed_price").iterator():
        expected, unit_cost, cost, margin, margin_pu, has_cost = estimate(o)
        key = o.sku or "—"
        a = agg.setdefault(key, {
            "sku": key, "product_name": o.product_name or "",
            "order_count": 0, "total_quantity": 0,
            "total_expected": Decimal("0"), "total_cost": Decimal("0"),
            "total_margin": Decimal("0"), "has_cost": has_cost,
        })
        a["order_count"] += 1
        a["total_quantity"] += (o.quantity or 1)
        a["total_expected"] += expected
        if has_cost:
            a["total_cost"] += cost
            a["total_margin"] += margin
            a["has_cost"] = True

    by_product = []
    for a in agg.values():
        qty = a["total_quantity"] or 1
        avg_pu = (a["total_margin"] / qty) if a["has_cost"] else None
        by_product.append({
            "sku": a["sku"],
            "product_name": a["product_name"],
            "order_count": a["order_count"],
            "total_quantity": a["total_quantity"],
            "total_expected": float(a["total_expected"]),
            "total_cost": float(a["total_cost"]) if a["has_cost"] else None,
            "total_margin": float(a["total_margin"]) if a["has_cost"] else None,
            "avg_margin_per_unit": float(avg_pu) if avg_pu is not None else None,
            "has_cost": a["has_cost"],
            "is_low_margin": bool(a["has_cost"] and avg_pu is not None and avg_pu < threshold),
        })
    # Low-margin (and priced) products first, worst margin at the top.
    by_product.sort(key=lambda p: (p["avg_margin_per_unit"] is None, p["avg_margin_per_unit"] if p["avg_margin_per_unit"] is not None else 0))

    total = unsettled_qs.count()
    total_expected = sum((p["total_expected"] for p in by_product), 0.0)
    at_risk_margin = sum((p["total_margin"] for p in by_product if p["is_low_margin"] and p["total_margin"] is not None), 0.0)
    low_product_count = sum(1 for p in by_product if p["is_low_margin"])

    # ── Page of order rows ──
    start = (page - 1) * page_size
    results = []
    for o in unsettled_qs[start: start + page_size]:
        expected, unit_cost, cost, margin, margin_pu, has_cost = estimate(o)
        results.append({
            "sub_order_no": o.sub_order_no,
            "order_date": o.order_date.strftime("%Y-%m-%d") if o.order_date else None,
            "sku": o.sku,
            "product_name": o.product_name,
            "size": o.size,
            "quantity": o.quantity,
            "status": o.reason_for_credit_entry or "SHIPPED",
            "expected_payout": float(expected),
            "unit_cost": float(unit_cost) if has_cost else None,
            "cost": float(cost) if has_cost else None,
            "est_margin": float(margin) if has_cost else None,
            "est_margin_per_unit": float(margin_pu) if margin_pu is not None else None,
            "has_cost": has_cost,
            "is_low_margin": bool(has_cost and margin_pu is not None and margin_pu < threshold),
        })

    return Response({
        "total": total,
        "total_expected": total_expected,
        "at_risk_margin": at_risk_margin,
        "low_product_count": low_product_count,
        "threshold": float(threshold),
        "page": page,
        "page_size": page_size,
        "results": results,
        "by_product": by_product,
    })


@api_view(["GET"])
def payment_mismatch(request, business_id):
    """
    Bi-directional mismatch:
      - orders_no_payment: Orders in Order table with no matching OrderPayment row
      - payments_no_order: OrderPayment rows whose sub_order_no has no Order row
    """
    from collections import defaultdict

    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to",   "")
    page      = int(request.GET.get("page",      1))
    page_size = int(request.GET.get("page_size", 50))
    view      = request.GET.get("view", "orders")  # "orders" | "payments"

    # ── Orders with no payment ────────────────────────────────────────────────
    order_qs = Order.objects.filter(business=business)
    if date_from:
        order_qs = order_qs.filter(order_date__gte=date_from)
    if date_to:
        order_qs = order_qs.filter(order_date__lte=date_to)

    payment_sub_nos = set(OrderPayment.objects.filter(business=business, outstanding=False).values_list("sub_order_no", flat=True).distinct())
    latest_orders   = Order.latest_per_order(base_qs=order_qs)
    orders_no_pay   = (
        latest_orders
        .exclude(sub_order_no__in=payment_sub_nos)
        .exclude(reason_for_credit_entry__iexact="cancelled")
        .order_by("-order_date")
    )
    onp_agg = orders_no_pay.aggregate(count=Count("sub_order_no"), total_value=Sum("supplier_discounted_price"))

    # ── Payments with no order ────────────────────────────────────────────────
    pay_qs = OrderPayment.objects.filter(business=business)
    _start, _end = _aware_day_bounds(date_from, date_to)
    if _start:
        pay_qs = pay_qs.filter(order_date__gte=_start)
    if _end:
        pay_qs = pay_qs.filter(order_date__lt=_end)

    order_sub_nos = set(Order.objects.filter(business=business).values_list("sub_order_no", flat=True).distinct())
    orphan_pays   = pay_qs.exclude(sub_order_no__in=order_sub_nos).order_by("-order_date")
    pno_agg       = orphan_pays.aggregate(
        count=Count("sub_order_no", distinct=True),
        total_settlement=Sum("final_settlement_amount"),
    )

    summary = {
        "orders_no_payment": {
            "count":       onp_agg["count"] or 0,
            "total_value": float(onp_agg["total_value"] or 0),
        },
        "payments_no_order": {
            "count":            pno_agg["count"] or 0,
            "total_settlement": float(pno_agg["total_settlement"] or 0),
        },
    }

    start = (page - 1) * page_size
    if view == "payments":
        total   = pno_agg["count"] or 0
        items   = orphan_pays[start: start + page_size]
        results = OrderPaymentSerializer(items, many=True).data
    else:
        total   = onp_agg["count"] or 0
        items   = orders_no_pay[start: start + page_size]
        results = OrderSerializer(items, many=True).data

    return Response({
        **summary,
        "view":      view,
        "total":     total,
        "page":      page,
        "page_size": page_size,
        "results":   results,
    })


@api_view(["GET"])
def return_claims_detail(request, business_id):
    """
    Grouped view of all RETURN / RTO / CLAIM orders.
    Returns one summary row per sub_order_no + all sub-payment rows.
    """
    from collections import defaultdict

    business = get_authorized_business(request, business_id)
    date_from     = request.GET.get("date_from",  "")
    date_to       = request.GET.get("date_to",    "")
    page          = int(request.GET.get("page",      1))
    page_size     = int(request.GET.get("page_size", 30))
    search        = request.GET.get("search",    "")
    status_filter = request.GET.get("status",    "")

    RETURN_STATUSES = ["RETURN", "RETURNED", "RTO", "RTO_COMPLETE"]

    base_qs = OrderPayment.objects.filter(business=business)
    _start, _end = _aware_day_bounds(date_from, date_to)
    if _start:
        base_qs = base_qs.filter(order_date__gte=_start)
    if _end:
        base_qs = base_qs.filter(order_date__lt=_end)

    # Find qualifying sub_order_nos (have a return/RTO status OR a claims row)
    qualifying_ids = (
        base_qs
        .filter(DQ(live_order_status__in=RETURN_STATUSES) | DQ(claims__gt=0))
        .values_list("sub_order_no", flat=True)
        .distinct()
    )

    if search:
        qualifying_ids = (
            OrderPayment.objects
            .filter(
                business=business,
                sub_order_no__in=qualifying_ids,
            )
            .filter(
                DQ(sub_order_no__icontains=search) |
                DQ(supplier_sku__icontains=search) |
                DQ(product_name__icontains=search)
            )
            .values_list("sub_order_no", flat=True)
            .distinct()
        )

    # Claim-first: orders with any claims row are CLAIM, not RETURN or RTO
    _claimed_sub_orders = (
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=qualifying_ids, claims__gt=0)
        .values_list("sub_order_no", flat=True)
    )
    if status_filter == "return":
        # Pure returns: have RETURN status AND no claim payment
        qualifying_ids = (
            OrderPayment.objects
            .filter(business=business, sub_order_no__in=qualifying_ids, live_order_status__in=["RETURN", "RETURNED"])
            .exclude(sub_order_no__in=_claimed_sub_orders)
            .values_list("sub_order_no", flat=True).distinct()
        )
    elif status_filter == "rto":
        # Pure RTOs: have RTO status AND no claim payment
        qualifying_ids = (
            OrderPayment.objects
            .filter(business=business, sub_order_no__in=qualifying_ids, live_order_status__in=["RTO", "RTO_COMPLETE"])
            .exclude(sub_order_no__in=_claimed_sub_orders)
            .values_list("sub_order_no", flat=True).distinct()
        )
    elif status_filter == "claim":
        qualifying_ids = _claimed_sub_orders

    qualifying_list = list(qualifying_ids)
    total = len(qualifying_list)

    # Paginate sub_order_nos
    start          = (page - 1) * page_size
    page_sub_orders = qualifying_list[start: start + page_size]

    # Fetch all payment rows for this page's orders
    all_rows = (
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=page_sub_orders)
        # payment_date sorts ascending so the Return row (latest payment) is last
        .order_by("sub_order_no", "payment_date", "live_order_status")
    )

    groups: dict = defaultdict(list)
    for row in all_rows:
        groups[row.sub_order_no].append(row)

    results = []
    for sub_order_no in page_sub_orders:
        rows = groups.get(sub_order_no, [])

        # Same settlement resolution as compute_order_net — one number per
        # sub-order, whichever screen asks for it.
        c = _classify_rows(rows)
        net_settlement = float(_resolve_settlement(c))
        total_claims     = sum(float(r.claims or 0) for r in rows)
        total_commission = sum(float(r.meesho_commission_incl_gst or 0) for r in rows)
        total_tcs        = sum(float(r.tcs or 0) for r in rows)
        total_tds        = sum(float(r.tds or 0) for r in rows)
        
        # How the order ended: a closing row if it has one, else the payout row.
        _closing = c["return_rows"] + c["rto_rows"] + c["exchange_rows"]
        _latest  = (_closing or c["delivered_rows"] or c["shipped_rows"] or c["main"])
        latest_status = _latest[0].live_order_status if _latest else None
        first = rows[0] if rows else None

        # Claim-first classification for display
        all_statuses = {(r.live_order_status or "").upper() for r in rows}
        if total_claims > 0:
            order_type = "CLAIM"
        elif all_statuses & {"RETURN", "RETURNED"}:
            order_type = "RETURN"
        elif all_statuses & {"RTO", "RTO_COMPLETE"}:
            order_type = "RTO"
        else:
            order_type = "DELIVERED"

        results.append({
            "sub_order_no":    sub_order_no,
            "sku":             first.supplier_sku if first else None,
            "product_name":    first.product_name if first else None,
            "order_date":      str(first.order_date.date()) if first and first.order_date else None,
            "latest_status":   latest_status,
            "order_type":      order_type,
            "net_settlement":  round(net_settlement,   2),
            "total_claims":    round(total_claims,     2),
            "total_commission": round(total_commission, 2),
            "total_tcs":       round(total_tcs,        2),
            "total_tds":       round(total_tds,        2),
            "payment_count":   len(rows),
            "rows":            OrderPaymentSerializer(rows, many=True).data,
        })

    return Response({
        "total":     total,
        "page":      page,
        "page_size": page_size,
        "results":   results,
    })


@api_view(["GET"])
def claimed_orders(request, business_id):
    """
    Orders where Meesho paid a claim (claims > 0 in any payment row).
    Supports: date_from, date_to, page, page_size,
              status (all/return/rto), sku, view (orders/sku)
    """
    from collections import defaultdict

    business = get_authorized_business(request, business_id)
    date_from     = request.GET.get("date_from",  "")
    date_to       = request.GET.get("date_to",    "")
    page          = int(request.GET.get("page",      1))
    page_size     = int(request.GET.get("page_size", 30))
    status_filter = request.GET.get("status", "")   # "" / "return" / "rto"
    sku_filter    = request.GET.get("sku",    "")
    view_mode     = request.GET.get("view",   "orders")  # "orders" / "sku"

    RETURN_STATUSES = ["RETURN", "RETURNED", "RTO", "RTO_COMPLETE", "PREMIUM_RETURN"]

    base_qs = OrderPayment.objects.filter(business=business)
    _start, _end = _aware_day_bounds(date_from, date_to)
    if _start:
        base_qs = base_qs.filter(order_date__gte=_start)
    if _end:
        base_qs = base_qs.filter(order_date__lt=_end)

    # All sub_order_nos that have at least one claims > 0 row
    claimed_qs = base_qs.filter(claims__gt=0).values_list("sub_order_no", flat=True).distinct()

    # Status filter: narrow to orders that also have the matching status row
    if status_filter == "return":
        claimed_qs = (
            OrderPayment.objects
            .filter(business=business, sub_order_no__in=claimed_qs, live_order_status__in=["RETURN", "RETURNED"])
            .values_list("sub_order_no", flat=True).distinct()
        )
    elif status_filter == "rto":
        claimed_qs = (
            OrderPayment.objects
            .filter(business=business, sub_order_no__in=claimed_qs, live_order_status__in=["RTO", "RTO_COMPLETE"])
            .values_list("sub_order_no", flat=True).distinct()
        )

    # SKU filter
    if sku_filter:
        claimed_qs = (
            OrderPayment.objects
            .filter(business=business, sub_order_no__in=claimed_qs, supplier_sku__icontains=sku_filter)
            .values_list("sub_order_no", flat=True).distinct()
        )

    claimed_list = list(claimed_qs)
    total = len(claimed_list)

    # Summary stats across ALL matching orders (not just this page)
    all_rows_qs = OrderPayment.objects.filter(business=business, sub_order_no__in=claimed_list)
    total_claim_amount = float(
        all_rows_qs.aggregate(t=Sum("claims"))["t"] or 0
    )
    return_count = (
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=claimed_list, live_order_status__in=["RETURN", "RETURNED"])
        .values("sub_order_no").distinct().count()
    )
    rto_count = (
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=claimed_list, live_order_status__in=["RTO", "RTO_COMPLETE"])
        .values("sub_order_no").distinct().count()
    )

    # ── SKU-wise view ─────────────────────────────────────────────────────────
    if view_mode == "sku":
        sku_map: dict = defaultdict(lambda: {
            "sku": None, "product_name": None,
            "total_claims": 0.0, "order_count": 0,
            "return_count": 0, "rto_count": 0, "other_count": 0,
        })
        # Aggregate per (sub_order_no, sku) then roll up to sku
        rows_for_agg = (
            all_rows_qs
            .values("sub_order_no", "supplier_sku", "product_name", "live_order_status", "claims")
        )
        order_sku: dict = {}   # sub_order_no → sku
        order_claims: dict = defaultdict(float)
        order_status: dict = {}  # sub_order_no → primary status
        for r in rows_for_agg:
            so = r["sub_order_no"]
            if so not in order_sku:
                order_sku[so] = r["supplier_sku"]
                sku_map[r["supplier_sku"]]["sku"] = r["supplier_sku"]
                sku_map[r["supplier_sku"]]["product_name"] = r["product_name"]
            if r["claims"]:
                order_claims[so] += float(r["claims"])
            st = (r["live_order_status"] or "").upper()
            if st in ("RETURN",):
                order_status[so] = "return"
            elif st in ("RTO", "RTO_COMPLETE"):
                if order_status.get(so) != "return":
                    order_status[so] = "rto"
            elif st and order_status.get(so) not in ("return", "rto"):
                order_status[so] = "other"

        for so, sku in order_sku.items():
            b = sku_map[sku]
            b["order_count"] += 1
            b["total_claims"] = round(b["total_claims"] + order_claims.get(so, 0), 2)
            st = order_status.get(so, "other")
            b[f"{st}_count"] += 1

        sku_rows = sorted(sku_map.values(), key=lambda x: -x["total_claims"])
        start = (page - 1) * page_size
        return Response({
            "total": len(sku_rows), "page": page, "page_size": page_size,
            "total_claim_amount": round(total_claim_amount, 2),
            "return_count": return_count, "rto_count": rto_count,
            "results": sku_rows[start: start + page_size],
        })

    # ── Order-by-order view ───────────────────────────────────────────────────
    start           = (page - 1) * page_size
    page_sub_orders = claimed_list[start: start + page_size]

    page_rows = (
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=page_sub_orders)
        .order_by("sub_order_no", "payment_date", "live_order_status")
    )
    groups: dict = defaultdict(list)
    for row in page_rows:
        groups[row.sub_order_no].append(row)

    results = []
    for so in page_sub_orders:
        rows = groups.get(so, [])
        c = _classify_rows(rows)
        net_settlement = float(_resolve_settlement(c))
        order_claims_total = sum(float(r.claims or 0) for r in rows)
        first = rows[0] if rows else None

        statuses = [r.live_order_status for r in rows if r.live_order_status]
        _STATUS_PREF = {"RETURN": 0, "RTO": 1, "RTO_COMPLETE": 1, "PREMIUM_RETURN": 2,
                        "DELIVERED": 3, "EXCHANGE": 4, "CLAIM": 5, "CANCELLED": 6}
        primary_status = (
            min(statuses, key=lambda s: _STATUS_PREF.get(s.upper(), 99))
            if statuses else None
        )

        results.append({
            "sub_order_no":    so,
            "sku":             first.supplier_sku if first else None,
            "product_name":    first.product_name if first else None,
            "order_date":      str(first.order_date.date()) if first and first.order_date else None,
            "primary_status":  primary_status,
            "net_settlement":  round(net_settlement, 2),
            "total_claims":    round(order_claims_total, 2),
            "quantity":        first.quantity if first else None,
            "rows":            OrderPaymentSerializer(rows, many=True).data,
        })

    return Response({
        "total":              total,
        "page":               page,
        "page_size":          page_size,
        "total_claim_amount": round(total_claim_amount, 2),
        "return_count":       return_count,
        "rto_count":          rto_count,
        "results":            results,
    })


def _build_payout_breakdown(qs):
    """
    Raw per-status settlement for payout CSV reconciliation.
    Groups payment rows by live_order_status and returns count + settlement
    in the same format as the Meesho monthly payout summary.
    """
    from django.db.models import Count, Sum as DSum

    STATUS_LABELS = {
        "delivered":  "Delivered",
        "return":     "Returned",
        "returned":   "Returned",
        "rto":        "RTO",
        "rto_complete": "RTO",
        "exchange":   "Exchanged",
        "exchanged":  "Exchanged",
        "cancelled":  "Cancelled",
        "shipped":    "Shipped (in-transit)",
        "in transit": "Shipped (in-transit)",
    }

    # Status rows (non-null)
    status_rows = (
        qs.exclude(DQ(live_order_status__isnull=True) | DQ(live_order_status=""))
        .values("live_order_status")
        .annotate(
            order_count=Count("sub_order_no", distinct=True),
            settlement=DSum("final_settlement_amount"),
            return_shipping=DSum("return_shipping_charge"),
        )
    )

    buckets = {}
    for row in status_rows:
        raw = (row["live_order_status"] or "").lower()
        label = STATUS_LABELS.get(raw, row["live_order_status"])
        if label not in buckets:
            buckets[label] = {"count": 0, "settlement": Decimal("0"), "return_shipping": Decimal("0")}
        buckets[label]["count"]           += row["order_count"]
        buckets[label]["settlement"]      += Decimal(str(row["settlement"] or 0))
        buckets[label]["return_shipping"] += Decimal(str(row["return_shipping"] or 0))

    # Adj rows — claims and other (affiliate, pickup, etc.)
    adj_rows = qs.filter(DQ(live_order_status__isnull=True) | DQ(live_order_status=""))
    claim_agg = adj_rows.filter(claims__gt=0).aggregate(
        count=Count("sub_order_no", distinct=True),
        total_claims=DSum("claims"),
        settlement=DSum("final_settlement_amount"),
    )
    other_adj_agg = adj_rows.filter(
        DQ(claims__isnull=True) | DQ(claims=0)
    ).values("recovery_reason").annotate(
        count=Count("id"),
        settlement=DSum("final_settlement_amount"),
    )

    result = []
    order_priority = ["Delivered", "Returned", "RTO", "Exchanged", "Cancelled", "Shipped (in-transit)"]
    for label in order_priority:
        if label in buckets:
            b = buckets[label]
            result.append({
                "type": label,
                "count": b["count"],
                "settlement": round(float(b["settlement"]), 2),
                "return_shipping": round(float(b["return_shipping"]), 2),
            })
    # Remaining statuses not in priority list
    for label, b in buckets.items():
        if label not in order_priority:
            result.append({
                "type": label,
                "count": b["count"],
                "settlement": round(float(b["settlement"]), 2),
                "return_shipping": round(float(b["return_shipping"]), 2),
            })

    # Claims
    if claim_agg["count"]:
        result.append({
            "type": "Claims Accepted",
            "count": claim_agg["count"],
            "settlement": round(float(claim_agg["settlement"] or 0), 2),
            "claims_amount": round(float(claim_agg["total_claims"] or 0), 2),
        })

    # Other adj rows (affiliate fees, manual pickup, etc.)
    for row in other_adj_agg:
        reason = row["recovery_reason"] or "Unknown Adj"
        result.append({
            "type": f"Adj: {reason}",
            "count": row["count"],
            "settlement": round(float(row["settlement"] or 0), 2),
        })

    return result



_PROFIT_STATUSES = ("Claim", "Cancelled", "Delivered", "Return", "RTO", "Shipped", "Exchange", "Unknown")

_PROFIT_FIELDS = (
    "sub_order_no", "supplier_sku", "quantity",
    "final_settlement_amount", "live_order_status",
    "recovery_reason", "claims", "return_shipping_charge",
    "order_date", "payment_date",
    # Read by the output-GST step (_output_gst). Left out, Django fetched both
    # again for every payment row — two extra queries a row.
    "total_sale_amount", "product_gst_percent",
)


def _orders_by_sub(business, subs):
    """
    {sub_order_no: {"sub_order_no", "sku", "quantity", "order_date", "placed"}}
    for these sub-orders, in as few queries as it takes — the row `.first()`
    picked one order at a time (newest order_date first), which was one query
    per order. "placed" is the first day the order has a row for.
    """
    subs = list(subs)
    out = {}
    for i in range(0, len(subs), 1000):
        for o in (Order.objects.filter(business=business, sub_order_no__in=subs[i:i + 1000])
                  .order_by("-order_date", "pk").values("sub_order_no", "sku", "quantity", "order_date")):
            row = out.setdefault(o["sub_order_no"], o)
            row["placed"] = o["order_date"] or row.get("placed")      # newest first, so the last one is the earliest
    return out


def _priced_on(order, payment):
    """The day whose price an order is costed at: the day it was placed, as
    every profit period counts it — the payment sheet's date only when the
    order isn't on file."""
    return order.get("placed") or payment.order_date


SETTLEMENT_SETTLED = "settled"
SETTLEMENT_ALL = "all"


def _settlement_mode(request):
    """
    "settled" or "all" (default) — whichever the seller has the global header
    switch set to. Sent on every API call as the X-Settlement-Mode header (see
    frontend/src/lib/authFetch.js), so a view never has to thread a query
    param through just to read it.
    """
    if request is None:
        return SETTLEMENT_ALL
    mode = (request.headers.get("X-Settlement-Mode") or "").strip().lower()
    return SETTLEMENT_SETTLED if mode == SETTLEMENT_SETTLED else SETTLEMENT_ALL


def _apply_settlement_filter(qs, request):
    """
    The one place every OrderPayment query should pass through to respect the
    global Settled-only switch — so a new endpoint can't forget it and two
    endpoints can't silently disagree about what "settled" means.

    The switch only ever narrows the data, never swaps it for a different
    subset: off (default) is every payment row, unfiltered — today's behavior
    from before this switch existed, so nothing changes until a seller opts
    in. On restricts to rows with a transaction_id.

    Meesho's export carries no genuine bank-settlement-confirmation field
    (unlike Flipkart's neft_id) — transaction_id is the proxy chosen instead,
    despite it only being consistently populated by some upload sources rather
    than reflecting true settlement state (e.g. in this business's own data,
    "Delivered" rows are roughly 46%/54% blank/populated). Known-imperfect,
    kept anyway — see the switch's own tooltip on the frontend for this caveat.
    """
    if _settlement_mode(request) != SETTLEMENT_SETTLED:
        return qs                       # overall: paid and outstanding alike
    # Settled: paid by Meesho — never an outstanding (expected) payment.
    return qs.exclude(outstanding=True).exclude(DQ(transaction_id__isnull=True) | DQ(transaction_id=""))


def _profit_payments_qs(business, date_from, date_to, request):
    """
    The payment rows the settled-profit figures are computed over. Shared by
    profit_summary and sku_order_payments so a SKU's order list always adds up
    to the totals shown for it.

    Filters via the Order.order_date join; falls back to
    OrderPayment.order_date if the Order table has no records for the range.
    """
    qs = _apply_settlement_filter(OrderPayment.objects.filter(business=business), request)
    if date_from or date_to:
        # A payment belongs to the month its ORDER was placed — whenever it was
        # paid. The order's date comes from the orders table; a payment whose
        # order isn't there (not uploaded / synced yet) goes by the order date
        # on its own row, and one with neither by when it was paid. Each
        # payment counts in exactly one period, and none is left out — a
        # deduction on an order missing from the orders table used to vanish.
        # An order's date is the day it was placed: its earliest row's (an
        # exchange or a re-delivery adds a row with a later date, which must not
        # put the same order in a second month).
        from django.db.models import Min
        ord_qs = (Order.objects.filter(business=business).values("sub_order_no")
                  .annotate(placed=Min("order_date")))
        if date_from:
            ord_qs = ord_qs.filter(placed__gte=date_from)
        if date_to:
            ord_qs = ord_qs.filter(placed__lte=date_to)
        known = Order.objects.filter(business=business).values("sub_order_no")
        _start, _end = _aware_day_bounds(date_from, date_to)
        own = DQ()
        if _start:
            own &= DQ(order_date__gte=_start)
        if _end:
            own &= DQ(order_date__lt=_end)
        paid = DQ()
        if date_from:
            paid &= DQ(payment_date__gte=date_from)
        if date_to:
            paid &= DQ(payment_date__lte=date_to)
        qs = qs.filter(
            DQ(sub_order_no__in=ord_qs.values("sub_order_no"))
            | (~DQ(sub_order_no__in=known) & DQ(order_date__isnull=False) & own)
            | (~DQ(sub_order_no__in=known) & DQ(order_date__isnull=True) & paid)
        )
    return qs


def _has_unit_price(item_price):
    """
    Whether an order's item has a real unit (purchase) price — the one rule
    every profit figure uses to decide if an order belongs in it at all.

    An item priced at ₹0, or not priced, would otherwise be costed at nothing:
    its whole payout would read as profit and drag every total, margin and SKU
    ranking upward. So such orders are left out of profit and analysis
    entirely — revenue, cost, returns, everything — and reported separately
    as "skipped: no unit price" so they can be priced on SKU Pricing. The
    price is the one in effect on the order's date, so an item that had no
    price then is skipped even if it has one now.
    """
    try:
        return Decimal(str(item_price if item_price is not None else 0)) > 0
    except (InvalidOperation, ValueError):
        return False


class _PriceResolver:
    """Pricing for one business, loaded once, as used by the settled-profit engine."""

    def __init__(self, business):
        from collections import defaultdict

        self.master_book = master_pricing.MasterPriceBook(business)

        # Load pricing once (include item_price + tax_percent for tax cost calculation)
        _fp_all = list(FinalPrice.objects.filter(business=business).only("sku_id", "final_price", "packaging_cost", "parent_id", "item_price", "tax_percent"))
        self.price_map      = _SkuMap((fp.sku_id, fp.final_price    or Decimal("0")) for fp in _fp_all)
        self.packaging_map  = _SkuMap((fp.sku_id, fp.packaging_cost or Decimal("0")) for fp in _fp_all)
        self.item_price_map = _SkuMap((fp.sku_id, fp.item_price     or Decimal("0")) for fp in _fp_all)
        self.tax_map        = _SkuMap((fp.sku_id, fp.tax_percent    or 0)            for fp in _fp_all)
        self.sku_parent_map = _SkuMap((fp.sku_id, fp.parent_id) for fp in _fp_all if fp.parent_id)
        # Any casing of a SKU -> the spelling stored in pricing, so orders that spell
        # the same SKU differently accumulate into one row instead of two.
        self.canonical_sku  = _SkuMap((fp.sku_id, fp.sku_id) for fp in _fp_all)

        # Key parent maps by the parent's surrogate id, matching FinalPrice.parent_id
        # and ParentPriceHistory.parent_id (both now store the integer id).
        self.parent_rows = list(ParentItemPrice.objects.filter(business=business).only("item_id", "item_price", "tax_percent", "packaging_cost", "final_price"))
        self.parent_price_map      = {fp.id: fp.final_price    or Decimal("0") for fp in self.parent_rows}
        self.parent_packaging_map  = {fp.id: fp.packaging_cost or Decimal("0") for fp in self.parent_rows}
        self.parent_item_price_map = {fp.id: fp.item_price     or Decimal("0") for fp in self.parent_rows}
        self.parent_tax_map        = {fp.id: fp.tax_percent    or 0            for fp in self.parent_rows}

        # Date-effective price history: {parent_id: [(effective_from, final_price, packaging_cost, item_price, tax_percent), ...]}
        _hist = (
            ParentPriceHistory.objects
            .filter(business=business)
            .values("parent_id", "effective_from", "final_price", "packaging_cost", "item_price", "tax_percent")
            .order_by("effective_from")
        )
        self.parent_histories = defaultdict(list)
        for h in _hist:
            self.parent_histories[h["parent_id"]].append((
                h["effective_from"],
                h["final_price"]    or Decimal("0"),
                h["packaging_cost"] or Decimal("0"),
                h["item_price"]     or Decimal("0"),
                h["tax_percent"]    or 0,
            ))

    def effective_price(self, sku_id, order_date):
        """
        (final_price, packaging_cost, item_price, tax_percent) for a SKU.

        Priority: master price (parent built from the master list, as of the
        order's date), then the parent's price, then the SKU's own. This wrapper
        adds the master tier over _parent_or_sku_price, which holds the rest.
        """
        fp, pkg, ip, tax = self._parent_or_sku_price(sku_id, order_date)
        pid = self.sku_parent_map.get(sku_id)
        if pid:
            m = self.master_book.price_at(pid, order_date)
            if m:
                return master_pricing.compute_final_price(m, tax, pkg), pkg, m, tax
        return fp, pkg, ip, tax

    def _parent_or_sku_price(self, sku_id, order_date):
        """
        Parent-then-SKU tiers.

        Priority is the parent's price, then the SKU's own — in that order and
        regardless of whether an order date is known. Previously the parent was
        only consulted when an order_date was present, so any order without one
        silently fell back to SKU pricing even when a parent existed.

        A parent counts as "priced" only if it actually carries an item price;
        an empty parent record falls through to the SKU so a missing parent
        price can't zero out a cost.
        """
        pid = self.sku_parent_map.get(sku_id)

        if pid:
            # Dated parent price history wins when we know when the order was placed.
            if order_date:
                entry = _history_entry_at(self.parent_histories[pid], order_date)
                if entry:
                    _, fp, pkg, ip, tax = entry
                    if ip:
                        return fp, pkg, ip, tax

            # Otherwise the parent's current price.
            p_item = self.parent_item_price_map.get(pid, Decimal("0"))
            if p_item:
                return (
                    self.parent_price_map.get(pid,      Decimal("0")),
                    self.parent_packaging_map.get(pid,  Decimal("0")),
                    p_item,
                    self.parent_tax_map.get(pid, 0),
                )

        # No parent, or the parent has no price of its own — use the SKU.
        return (
            self.price_map.get(sku_id,      Decimal("0")),
            self.packaging_map.get(sku_id,  Decimal("0")),
            self.item_price_map.get(sku_id, Decimal("0")),
            self.tax_map.get(sku_id, 0),
        )


@api_view(["GET"])
def sku_order_payments(request, business_id):
    """
    Every settled order of one SKU with all of its payment rows, for the SKU
    Analysis detail view. Selection and per-order P&L go through the same code
    as profit_summary, so these orders sum to that SKU's row there.
    Params: sku, or parent (the orders of every SKU under it); date_from / date_to (YYYY-MM-DD).
    """
    business = get_authorized_business(request, business_id)
    scope = _profit_scope(business, request)
    if not scope:
        return Response({"error": "sku or parent is required"}, status=status.HTTP_400_BAD_REQUEST)
    _kind, sku_param, skus, targets = scope
    cost_setting = _cost_setting(business)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")

    qs = _profit_payments_qs(business, date_from, date_to, request)
    # Candidate orders: anything that names this SKU in either table. The exact
    # SKU per order is then resolved below the same way profit_summary does it
    # (Order.sku wins over the payment sheet's supplier_sku).
    candidates = qs.filter(
        _sku_names("supplier_sku", skus)
        | DQ(sub_order_no__in=Order.objects.filter(_sku_names("sku", skus), business=business).values("sub_order_no"))
    ).values("sub_order_no")
    rows = list(qs.filter(sub_order_no__in=candidates).order_by("-payment_date"))

    from collections import defaultdict
    order_groups = defaultdict(list)
    for r in rows:
        order_groups[r.sub_order_no].append(r)
    order_map = {
        o["sub_order_no"]: o
        for o in Order.objects.filter(business=business, sub_order_no__in=list(order_groups))
        .values("sub_order_no", "sku", "quantity", "order_date", "size")
    }
    for sub_no, o in _orders_by_sub(business, order_groups).items():
        order_map[sub_no]["placed"] = o["placed"]

    pricing = _PriceResolver(business)
    unique_statuses = list(_PROFIT_STATUSES)
    serialized = {r.pk: d for r, d in zip(rows, OrderPaymentSerializer(rows, many=True).data)}

    orders = []
    for sub_no, payments in order_groups.items():
        order = order_map.get(sub_no) or {}
        primary = next((p for p in payments if p.live_order_status), payments[0])
        sku = order.get("sku") or primary.supplier_sku
        if _sku_key(sku) not in targets or sku not in pricing.price_map:
            continue
        qty = order.get("quantity") or primary.quantity
        eff_price, eff_pkg, eff_item_price, eff_tax_pct = pricing.effective_price(sku, _priced_on(order, primary))
        if not _has_unit_price(eff_item_price):
            continue
        result = compute_order_net(payments, eff_price, eff_pkg, qty, unique_statuses,
                                   eff_item_price, eff_tax_pct, cost_setting=cost_setting)
        order_date = order.get("order_date") or (primary.order_date.date() if primary.order_date else None)
        orders.append({
            "sub_order_no":        sub_no,
            "sku":                 pricing.canonical_sku.get(sku, sku),
            "order_date":          str(order_date) if order_date else None,
            "size":                order.get("size"),
            "quantity":            int(result["quantity"]),
            "status":              result["status"],
            "total_settlement":    round(Decimal(result["total_settlement"]), 2),
            "purchase_cost":       round(Decimal(result["purchase_cost"]), 2),
            "packaging_cost":      round(Decimal(result["packaging_cost"]), 2),
            "tax_cost":            round(Decimal(result["tax_cost"]), 2),
            "final_purchase_cost": round(Decimal(result["final_purchase_cost"]), 2),
            "net":                 round(Decimal(result["net"]), 2),
            "payments":            [serialized[p.pk] for p in payments],
        })

    orders.sort(key=lambda o: (o["order_date"] or "", o["sub_order_no"]), reverse=True)
    return Response({"sku": sku_param, "count": len(orders), "orders": orders})


def _profit_scope(business, request):
    """
    What a SKU Analysis detail call is about: ?sku=X (one SKU) or ?parent=Y
    (every SKU priced under that parent — the page's "group by parent" row).
    A parent with no SKUs under it is taken as a SKU: the page shows a SKU
    with no parent as a group of one, under its own name.
    Returns (kind, name, [sku spellings], {sku keys}), or None without either.
    """
    parent = (request.GET.get("parent") or "").strip()
    sku = (request.GET.get("sku") or "").strip()
    if parent:
        skus = list(FinalPrice.objects.filter(business=business, parent__item_id__iexact=parent)
                    .order_by("sku_id").values_list("sku_id", flat=True))
        if skus:
            return "parent", parent, skus, {_sku_key(x) for x in skus}
        sku = parent
    if not sku:
        return None
    return "sku", sku, [sku], {_sku_key(sku)}


def _sku_profit_row(business, groups, targets, pricing, cost_setting, merged=False):
    """
    One SKU's row of profit_summary's sku_wise_profit, over these payment
    groups ({sub_order_no: [rows, newest payment first]}). The same steps as
    profit_summary — the order's SKU (Order.sku over the sheet's), its price on
    the order's date, orders with no unit price left out — so the row matches
    that SKU's row there exactly. {} when no order of the SKU counts.

    targets: the SKU keys taken. merged: all of them in one row (a parent's),
    with "children" — each SKU's own figures — in it.
    """
    orders_by_sub = _orders_by_sub(business, groups)
    statuses = list(_PROFIT_STATUSES)
    out, whole = {}, {}
    for sub_no, payments in groups.items():
        order = orders_by_sub.get(sub_no) or {}
        primary = next((p for p in payments if p.live_order_status), payments[0])
        sku = order.get("sku") or primary.supplier_sku
        if _sku_key(sku) not in targets or sku not in pricing.price_map:
            continue
        eff_price, eff_pkg, eff_item_price, eff_tax_pct = pricing.effective_price(sku, _priced_on(order, primary))
        if not _has_unit_price(eff_item_price):
            continue
        qty = order.get("quantity") or primary.quantity
        result = compute_order_net(payments, eff_price, eff_pkg, qty, statuses,
                                   eff_item_price, eff_tax_pct, cost_setting=cost_setting)
        accumulate_sku_profit(pricing.canonical_sku.get(sku, sku), out, result,
                              pricing.price_map, pricing.packaging_map, statuses)
        if merged:
            accumulate_sku_profit("__parent__", whole, result, pricing.price_map, pricing.packaging_map, statuses)
    if merged:
        row = whole.get("__parent__")
        if not row:
            return {}
        row["children"] = sorted(
            ({"sku_id": k, "order_count": r["order_count"], "net_profit": r["net_profit"],
              "delivered_count": r.get("delivered_count", 0), "return_count": r.get("return_count", 0),
              "rto_count": r.get("rto_count", 0), "delivered_quantity": r.get("delivered_quantity", 0),
              "delivered_profit": r.get("delivered_profit", 0), "one_unit_price": r["one_unit_price"]}
             for k, r in out.items()),
            key=lambda c: -Decimal(str(c["net_profit"])))
        return row
    if not out:
        return {}
    key, row = next(iter(out.items()))
    pid = pricing.sku_parent_map.get(key)
    parent = next((p.item_id for p in pricing.parent_rows if p.id == pid), None) if pid else None
    row["parent_item_id"] = parent
    return row


def _sku_names(field, skus):
    """field matches any of these SKUs, in any casing."""
    q = DQ()
    for x in skus:
        q |= DQ(**{f"{field}__iexact": x})
    return q


def _sku_payment_rows(business, qs, skus):
    """The payment rows of every order that names one of these SKUs in either table, newest payment first."""
    candidates = qs.filter(
        _sku_names("supplier_sku", skus)
        | DQ(sub_order_no__in=Order.objects.filter(_sku_names("sku", skus), business=business).values("sub_order_no"))
    ).values("sub_order_no")
    return qs.filter(sub_order_no__in=candidates).only(*_PROFIT_FIELDS).order_by("-payment_date")


def _payment_month(row, placed):
    """
    The month a payment row counts in — the same rule as _profit_payments_qs:
    its order's placed date when the order is on file, else the order date on
    the row (local day), else the day it was paid. None: in no month.
    """
    if row.sub_order_no in placed:
        day = placed[row.sub_order_no]
    elif row.order_date:
        day = timezone.localtime(row.order_date).date() if timezone.is_aware(row.order_date) else row.order_date.date()
    else:
        day = row.payment_date
    return day.strftime("%Y-%m") if day else None


@api_view(["GET"])
def sku_profit(request, business_id):
    """
    One SKU's profit for the SKU Analysis detail view, without working out
    every other SKU's: the same row /profit/ gives it in sku_wise_profit.
    Params: sku, or parent (every SKU under it in one row, each SKU's own
    figures in "children"); date_from / date_to; months=1 gives the row for
    every month it has orders in — one read for the whole history instead of
    one /profit/ call a month.
    """
    business = get_authorized_business(request, business_id)
    scope = _profit_scope(business, request)
    if not scope:
        return Response({"error": "sku or parent is required"}, status=status.HTTP_400_BAD_REQUEST)
    from collections import defaultdict
    kind, name, skus, targets = scope
    merged = kind == "parent"
    head = {"kind": kind, "sku": name, "skus": skus}
    cost_setting = _cost_setting(business)
    pricing = _PriceResolver(business)
    date_from = request.GET.get("date_from", "")
    date_to = request.GET.get("date_to", "")

    if request.GET.get("months") in ("1", "true"):
        rows = list(_sku_payment_rows(business, _profit_payments_qs(business, "", "", request), skus))
        from django.db.models import Min
        placed = {o["sub_order_no"]: o["placed"] for o in
                  Order.objects.filter(business=business, sub_order_no__in={r.sub_order_no for r in rows})
                  .values("sub_order_no").annotate(placed=Min("order_date"))}
        by_month = defaultdict(lambda: defaultdict(list))
        for r in rows:
            m = _payment_month(r, placed)
            if m:
                by_month[m][r.sub_order_no].append(r)
        months = []
        for m in sorted(by_month):
            row = _sku_profit_row(business, by_month[m], targets, pricing, cost_setting, merged)
            if row:
                months.append({"month": m, "row": row})
        return Response({**head, "months": months})

    groups = defaultdict(list)
    for r in _sku_payment_rows(business, _profit_payments_qs(business, date_from, date_to, request), skus):
        groups[r.sub_order_no].append(r)
    return Response({**head, "row": _sku_profit_row(business, groups, targets, pricing, cost_setting, merged)})


@api_view(["GET"])
def profit_summary(request, business_id):
    """
    Calculate overall Meesho profit.
    Accepts date_from / date_to (YYYY-MM-DD).
    Filters OrderPayment via Order.order_date join; falls back to
    OrderPayment.order_date__date if Order table has no records for range.
    """
    business = get_authorized_business(request, business_id)
    return Response(compute_profit_summary(
        business, request.GET.get("date_from", ""), request.GET.get("date_to", ""), request,
    ))


def compute_profit_summary(business, date_from="", date_to="", request=None):
    """profit_summary's whole calculation, callable without a request — the
    Insights engine runs it for two periods to compare them. Returns the same
    dict the /profit/ endpoint sends. `request` only carries the global
    Settled-only switch; without one, every payment row counts."""
    cost_setting = _cost_setting(business)

    from collections import defaultdict
    qs = _profit_payments_qs(business, date_from, date_to, request)

    pricing        = _PriceResolver(business)
    price_map      = pricing.price_map
    packaging_map  = pricing.packaging_map
    sku_parent_map = pricing.sku_parent_map
    canonical_sku  = pricing.canonical_sku
    _fp_parent     = pricing.parent_rows
    get_eff_price  = pricing.effective_price

    # Pre-fetch distinct statuses ONCE so _ensure_status_buckets can pre-initialise keys
    unique_statuses = list(_PROFIT_STATUSES)

    # Group ALL payment rows by sub_order_no
    order_groups = defaultdict(list)
    for payment in qs.only(*_PROFIT_FIELDS).order_by("-payment_date"):
        order_groups[payment.sub_order_no].append(payment)
    orders_by_sub = _orders_by_sub(business, order_groups)

    order_wise_profit   = {}
    missing_sku         = []
    zero_price_skus     = []    # priced on file, but ₹0 — a subset of missing_sku
    excluded_settlement = Decimal("0")
    orders_with_price   = 0
    orders_missing_price = 0
    output_gst_total     = Decimal("0")
    output_taxable_total = Decimal("0")
    gst_order_count      = 0
    # Headline revenue, resolved per sub-order rather than SUM()'d in SQL. A raw
    # sum reports a delivered-then-returned order as its payout minus the return
    # fee (+33.75) when the payout was never disbursed (-157.00) — the same
    # defect this replaced everywhere else, so the top-line figure has to come
    # from the same resolver or the Overview contradicts its own breakdown.
    resolved_revenue = Decimal("0")

    for sub_no, payments in order_groups.items():
        order = orders_by_sub.get(sub_no) or {}
        primary = next((p for p in payments if p.live_order_status), payments[0])
        sku = order.get("sku") or primary.supplier_sku
        qty = order.get("quantity") or primary.quantity

        # Counted for every order, priced or not — revenue is money that moved,
        # independent of whether the SKU has a purchase price on file.
        # Shipped-only orders are the exception: nothing has resolved yet, so
        # their settlement is provisional (Meesho's advance, still reversible
        # by a later return/RTO) and total_purchase_cost never counts their
        # cost either — folding their settlement in here would inflate
        # net_profit_loss with money that isn't confirmed. That money is
        # surfaced separately via total_shipped_provisional_profit instead.
        _cls = _classify_rows(payments)
        _is_shipped_only = bool(_cls["shipped_rows"]) and not (
            _cls["delivered_rows"] or _cls["return_rows"] or _cls["rto_rows"]
            or _cls["exchange_rows"] or _cls["claim_rows"]
        )
        # No unit price (none on file, or ₹0 on the order's date): the order is
        # left out of profit entirely — its payout too, or a ₹0 cost would let
        # the whole payout read as profit. See _has_unit_price.
        eff_item_price = None
        if sku and sku in price_map:
            eff_price, eff_pkg, eff_item_price, eff_tax_pct = get_eff_price(sku, _priced_on(order, primary))
        if not _has_unit_price(eff_item_price):
            missing_sku.append(sku)
            orders_missing_price += 1
            if sku and sku in price_map:
                zero_price_skus.append(sku)
            if not _is_shipped_only:
                excluded_settlement += _resolve_settlement(_cls)
            continue

        if not _is_shipped_only:
            resolved_revenue += _resolve_settlement(_cls)

        result = compute_order_net(payments, eff_price, eff_pkg, qty, unique_statuses,
                                   eff_item_price, eff_tax_pct, cost_setting=cost_setting)
        accumulate_sku_profit(canonical_sku.get(sku, sku), order_wise_profit, result, price_map, packaging_map, unique_statuses)
        orders_with_price += 1

        # Output GST, accumulated here because this is the only place that has
        # both the raw payment rows and the classification that says whether
        # the order actually completed a sale.
        if _cls["delivered_rows"] or _cls["exchange_rows"]:
            _gst, _taxable = _output_gst(_cls, cost_setting.sale_price_includes_gst)
            output_gst_total     += _gst
            output_taxable_total += _taxable
            gst_order_count      += 1


    missing_sku          = sorted(set(missing_sku), key=str)
    total_loss           = sum(Decimal(str(v.get("return_loss",      0) or 0)) for v in order_wise_profit.values())
    total_rto_loss       = sum(Decimal(str(v.get("rto_loss",         0) or 0)) for v in order_wise_profit.values())
    total_exchange_net   = sum(Decimal(str(v.get("exchange_loss",     0) or 0)) for v in order_wise_profit.values())
    total_other          = sum(Decimal(str(v.get("other_net",        0) or 0)) for v in order_wise_profit.values())
    total_purchase_cost  = sum(Decimal(str(v.get("total_purchase_cost",  0) or 0)) for v in order_wise_profit.values())
    total_packaging_cost = sum(Decimal(str(v.get("total_packaging_cost", 0) or 0)) for v in order_wise_profit.values())
    total_packaging_cost_for_return = sum(Decimal(str(v.get("total_packaging_cost_for_returns", 0) or 0)) for v in order_wise_profit.values())
    total_packaging_cost_all = sum(Decimal(str(v.get("total_packaging_cost_all", 0) or 0)) for v in order_wise_profit.values())
    total_tax_cost = sum(Decimal(str(v.get("total_tax_cost", 0) or 0)) for v in order_wise_profit.values())

    # ── GST position ─────────────────────────────────────────────────────────
    # What was collected on sales, less what was already paid on the stock that
    # was sold. Both sides are restricted to orders that actually completed —
    # otherwise a month of returns would show input credit against no output.
    input_gst_total = sum(
        Decimal(str(v.get("delivered_tax_cost", 0) or 0))
        + Decimal(str(v.get("exchange_tax_cost", 0) or 0))
        for v in order_wise_profit.values()
    )
    input_gst_base = sum(
        Decimal(str(v.get("delivered_purchase_cost", 0) or 0))
        + Decimal(str(v.get("exchange_purchase_cost", 0) or 0))
        for v in order_wise_profit.values()
    )
    gst_summary = {
        "output_gst":     round(output_gst_total, 2),
        "output_base":    round(output_taxable_total, 2),
        "input_gst":      round(input_gst_total, 2),
        "input_base":     round(input_gst_base, 2),
        # Positive = owed to the government, negative = credit carried forward.
        "net_payable":    round(output_gst_total - input_gst_total, 2),
        "orders_counted": gst_order_count,
        "sale_price_includes_gst": cost_setting.sale_price_includes_gst,
    }

    # Counts per outcome (for rate calculations)
    delivered_summary = status_wise_summary(order_wise_profit, "delivered")
    exchanged_summary = status_wise_summary(order_wise_profit, "exchange")
    rto_summary =  status_wise_summary(order_wise_profit, "rto")
    return_summary =  status_wise_summary(order_wise_profit, "return")
    claim_summary = status_wise_summary(order_wise_profit, "claim")
    unknown_summary = status_wise_summary(order_wise_profit, "unknown")
    shipped_summary = status_wise_summary(order_wise_profit, "shipped")

    order_status_summary = {
        "delivered_summary":delivered_summary,
        "exchanged_summary":exchanged_summary,
        "rto_summary": rto_summary,
        "return_summary":return_summary,
        "claim_summary":claim_summary,
        "unknown_summary": unknown_summary,
        "shipped_summary": shipped_summary
    }
    
    
    
    total_return_count     = sum(v.get("return_count",     0) for v in order_wise_profit.values())
    total_rto_count        = sum(v.get("rto_count",        0) for v in order_wise_profit.values())
    total_exchange_count   = sum(v.get("exchange_count",   0) for v in order_wise_profit.values())
    total_other_count      = sum(v.get("other_count",      0) for v in order_wise_profit.values())
    total_claim_count      = sum(v.get("claim_count",      0) for v in order_wise_profit.values())
    total_claim_loss       = sum(Decimal(str(v.get("claim_loss",         0) or 0)) for v in order_wise_profit.values())
    total_claim_purchase_cost  = sum(Decimal(str(v.get("claim_purchase_cost",     0) or 0)) for v in order_wise_profit.values())
    total_exchange_pkg_cost    = sum(Decimal(str(v.get("exchange_packaging_cost",  0) or 0)) for v in order_wise_profit.values())
    total_return_pkg_cost      = sum(Decimal(str(v.get("return_packaging_cost",   0) or 0)) for v in order_wise_profit.values())
    total_rto_pkg_cost         = sum(Decimal(str(v.get("rto_packaging_cost",      0) or 0)) for v in order_wise_profit.values())

    # Shipped/in-transit — provisional only, deliberately kept out of every
    # confirmed total above (see the resolved_revenue exclusion in the main loop).
    total_shipped_count             = sum(v.get("shipped_count", 0) for v in order_wise_profit.values())
    total_shipped_settlement        = sum(Decimal(str(v.get("shipped_total_settlement", 0) or 0)) for v in order_wise_profit.values())
    total_shipped_provisional_profit = sum(Decimal(str(v.get("shipped_profit", 0) or 0)) for v in order_wise_profit.values())

    # Aggregate affiliate fees — blank-status rows, forced negative (always a cost)
    adj_qs = qs.filter(
    (DQ(live_order_status__isnull=True) | DQ(live_order_status="")) &
    DQ(recovery_reason="Affiliate Fee")
    )
    raw_aff = adj_qs.aggregate(total=Sum("final_settlement_amount"))["total"] or Decimal("0")
    total_affiliate_fee = -abs(raw_aff)

    # Aggregate Return Assurance Program fees — same shape as affiliate fees above,
    # case-insensitive match since recovery_reason casing isn't guaranteed upstream.
    adj_qs_ra = qs.filter(
        (DQ(live_order_status__isnull=True) | DQ(live_order_status="")) &
        DQ(recovery_reason__iexact="Return Assurance Program Fees")
    )
    raw_ra = adj_qs_ra.aggregate(total=Sum("final_settlement_amount"))["total"] or Decimal("0")
    total_return_assurance_fee = -abs(raw_ra)

    # Approved claims (positive claims field = money credited to supplier)
    total_claims = (
        qs.filter(claims__gt=0).aggregate(total=Sum("claims"))["total"] or Decimal("0")
    )

    ads_qs = AdsCost.objects.filter(business=business)
    if date_from:
        ads_qs = ads_qs.filter(deduction_date__gte=date_from)
    if date_to:
        ads_qs = ads_qs.filter(deduction_date__lte=date_to)
    raw_ads = ads_qs.aggregate(total=Sum("total_ads_cost"))["total"] or Decimal("0")
    # Ads cost is always a deduction from seller earnings. Meesho's Excel stores it
    # as a positive spend amount. Force negative so the formula: order_net_pl + ads
    # always subtracts the ad spend regardless of how it's stored.
    ads = -abs(raw_ads)

    ref_qs = ReferralPayment.objects.filter(business=business)
    if date_from:
        ref_qs = ref_qs.filter(payment_date__gte=date_from)
    if date_to:
        ref_qs = ref_qs.filter(payment_date__lte=date_to)
    referral = ref_qs.aggregate(total=Sum("net_referral_amount"))["total"] or Decimal("0")

    comp_qs = CompensationRecovery.objects.filter(business=business)
    if date_from:
        comp_qs = comp_qs.filter(date__gte=date_from)
    if date_to:
        comp_qs = comp_qs.filter(date__lte=date_to)
    comp_recovery = comp_qs.aggregate(total=Sum("amount_incl_gst"))["total"] or Decimal("0")

    # SHIPPED rows are PROVISIONAL — exclude them from ALL financial aggregates.
    # Rationale:
    #   • Shipped-only orders: still in transit, payment not yet earned.
    #   • Orders that progressed SHIPPED → DELIVERED/RETURN/RTO: the final
    #     status row has the actual settlement; SHIPPED row was just a preview.
    # Adjustment rows (live_order_status NULL/empty) are claims/affiliate fees
    # and must be INCLUDED — Django's exclude() leaves NULLs in.
    settled_qs = qs.exclude(
        DQ(live_order_status__iexact="shipped") | DQ(live_order_status__iexact="in transit")
    )

    agg = settled_qs.aggregate(
        revenue=Sum("final_settlement_amount"),
        gross_revenue=Sum("total_sale_amount"),
        total_commission=Sum("meesho_commission_incl_gst"),
        total_tcs=Sum("tcs"),
        total_tds=Sum("tds"),
        total_forward_shipping=Sum("shipping_charge_incl_gst"),
        total_return_shipping=Sum("return_shipping_charge"),
    )

    # agg["revenue"] is kept as `raw_settlement` below for reference; the P&L
    # uses the per-sub-order resolution so it agrees with every other screen.
    revenue                  = resolved_revenue
    gross_revenue            = agg["gross_revenue"]            or Decimal("0")
    total_commission         = agg["total_commission"]         or Decimal("0")
    total_tcs                = agg["total_tcs"]                or Decimal("0")
    total_tds                = agg["total_tds"]                or Decimal("0")
    total_forward_shipping   = agg["total_forward_shipping"]   or Decimal("0")
    total_return_shipping    = agg["total_return_shipping"]    or Decimal("0")
    total_shipping_cost      = total_forward_shipping + total_return_shipping

    # ── Transportation charges ────────────────────────────────────────────────
    # A business-level overhead: it can't be attributed to an individual order,
    # so it is applied to the final bottom line rather than to Order Net P&L
    # (which the per-SKU figures reconcile against). Deducted only when this
    # business has the switch on in its profile; the total is always reported so
    # the figure stays visible either way.
    transport_qs = TransportCharge.objects.filter(business=business)
    if date_from:
        transport_qs = transport_qs.filter(date__gte=date_from)
    if date_to:
        transport_qs = transport_qs.filter(date__lte=date_to)
    transport_total = transport_qs.aggregate(t=Sum("amount"))["t"] or Decimal("0")

    profile = getattr(business, "profile", None)
    deduct_transport = bool(profile and profile.deduct_transport_charges)
    transport_deducted = transport_total if deduct_transport else Decimal("0")

    # ── Employee salaries ─────────────────────────────────────────────────────
    # Same treatment as transport: a business-level overhead taken off the
    # final bottom line only when the business has the switch on, and always
    # reported so the figure is visible either way.
    salary = _salary_cost(business, date_from, date_to)
    deduct_salaries = bool(profile and profile.deduct_employee_salaries)
    salary_deducted = salary["total"] if deduct_salaries else Decimal("0")

    # ── Owner spent ───────────────────────────────────────────────────────────
    # What the owner took out of the business ("Spent" payments in Employees).
    # Same rule again: always reported, subtracted only when the switch is on.
    owner_spent_total = _owner_spent(business, date_from, date_to)
    deduct_owner_spent = bool(profile and profile.deduct_owner_spent)
    owner_spent_deducted = owner_spent_total if deduct_owner_spent else Decimal("0")

    # Order-level result: settlement less item cost. `ads` is already negative.
    net_profit_loss = revenue - total_purchase_cost
    net_revenue = (revenue - total_purchase_cost + ads + comp_recovery
                   - transport_deducted - salary_deducted - owner_spent_deducted)

    # Ensure sum(sku.net_profit) == revenue - total_purchase_cost by absorbing the gap
    # (settlement from missing-SKU orders) into a synthetic __unattributed__ bucket.
    total_sku_net = sum(Decimal(str(v.get("net_profit", 0) or 0)) for v in order_wise_profit.values())
    unattributed_gap = (revenue - total_purchase_cost) - total_sku_net
    if abs(unattributed_gap) > Decimal("0.01"):
        order_wise_profit["__unattributed__"] = {
            "net_profit": float(unattributed_gap),
            "order_count": orders_missing_price,
            "sku_id": "__unattributed__",
            "one_unit_price": 0,
            "total_purchase_cost": 0,
        }

    # Attach each row's parent SKU (item_id string, not the raw pk) so the
    # frontend can offer a "group by parent" view without a second request —
    # sku_parent_map (sku_id -> parent pk) was already built above for pricing.
    parent_item_id_map = {p.id: p.item_id for p in _fp_parent}
    for _sid, _row in order_wise_profit.items():
        _pid = sku_parent_map.get(_sid)
        _row["parent_item_id"] = parent_item_id_map.get(_pid) if _pid else None

    # The unresolved SQL sum, kept for reference only. It differs from `revenue`
    # by exactly the double-counted advances and superseded payouts.
    raw_settlement = agg["revenue"] or Decimal("0")

    # Tax summary — what % of gross revenue was withheld as tax
    total_tax_withheld = total_tcs + total_tds
    tax_rate_pct = round(float(total_tax_withheld / gross_revenue * 100), 2) if gross_revenue else 0.0
    commission_rate_pct = round(float(total_commission / gross_revenue * 100), 2) if gross_revenue else 0.0
    total_deduction_rate_pct = round(float((total_tax_withheld + total_commission) / gross_revenue * 100), 2) if gross_revenue else 0.0



    # Of the payments counted, those Meesho hasn't paid yet (its outstanding
    # file) — 0 with the Settled-only switch on, which leaves them out.
    _out = qs.filter(outstanding=True).aggregate(t=Sum("final_settlement_amount"), n=Count("sub_order_no", distinct=True))

    return {
        "gross_revenue":          round(gross_revenue, 2),
        "total_settled":          round(revenue, 2), 
        "outstanding_settlement": round(_out["t"] or Decimal("0"), 2),
        "outstanding_orders":     _out["n"] or 0,
        "total_purchase_cost":    round(total_purchase_cost, 2),
        "total_packaging_cost":   round(total_packaging_cost, 2),
        "total_packaging_cost_for_returns": round(total_packaging_cost_for_return, 2),
        # Every box charged to profit under the business's own policy.
        "total_packaging_cost_all": round(total_packaging_cost_all, 2),
        "packaging_statuses":     list(cost_setting.packaging_statuses or []),
        "gst_summary":            gst_summary,
        "total_tax_cost":         round(total_tax_cost, 2),
        "total_transport_charges":   round(transport_total, 2),
        "transport_charges_deducted": deduct_transport,
        "total_salary_cost":         round(salary["total"], 2),
        "salary_cost_breakdown": {
            "earned_salary": round(salary["earned"], 2),
            "extra_pay":     round(salary["extra_pay"], 2),
            "bonus":         round(salary["bonus"], 2),
            "months":        salary["months"],
        },
        "salary_cost_deducted":      deduct_salaries,
        "total_owner_spent":         round(owner_spent_total, 2),
        "owner_spent_deducted":      deduct_owner_spent,
        "net_profit_loss": round(float(net_profit_loss), 2),
        "order_summary": order_status_summary,
        "total_loss":             round(total_loss, 2),
        "total_rto_loss":         round(total_rto_loss, 2),
        "total_exchange_net":     round(total_exchange_net, 2),
        "total_exchange_count":   total_exchange_count,
        "total_exchange_pkg_cost": round(total_exchange_pkg_cost, 2),
        "total_other":            round(total_other, 2),
        "net_revenue":            round(net_revenue, 2),
        "sku_wise_profit":        order_wise_profit,
        "orders_with_price":      orders_with_price,
        "orders_missing_price":   orders_missing_price,
        # Orders left out of every figure above because their item has no unit
        # price (missing or ₹0) — see _has_unit_price.
        "excluded_no_unit_price": {
            "orders":          orders_missing_price,
            "settlement":      float(excluded_settlement),
            "zero_price_skus": sorted(set(zero_price_skus), key=str),
        },
        "orders_missing_sku":     len(missing_sku),
        "missing_sku":            missing_sku,
        "total_ads_cost":               round(ads, 2),
        "total_referral_income":        round(referral, 2),
        "total_compensation_recovery":  round(comp_recovery, 2),
        "total_commission_paid":        round(total_commission, 2),
        "total_tcs":                    round(total_tcs, 2),
        "total_tds":                    round(total_tds, 2),
        "total_shipping_cost":          round(total_shipping_cost, 2),
        "total_forward_shipping":       round(total_forward_shipping, 2),
        "total_return_shipping":        round(total_return_shipping, 2),
        "net_settlement_revenue":       round(revenue, 2),
        "total_claims":                 round(total_claims, 2),
        "total_affiliate_fee":          round(total_affiliate_fee, 2),
        "total_return_assurance_fee":   round(total_return_assurance_fee, 2),
        "total_pure_returns":           total_return_count,
        "total_other_count":            total_other_count,
        "total_claimed_orders":         qs.filter(claims__gt=0).values("sub_order_no").distinct().count(),
        "order_count":                  len(order_groups),
        "adjustment_count":             adj_qs.count(),
        "return_assurance_adjustment_count": adj_qs_ra.count(),
        "ads_campaigns":                ads_qs.count(),
        "referral_count":               ref_qs.count(),
        "compensation_recovery_count":  comp_qs.count(),
        "total_return_count":          total_return_count,
        "total_rto_count":             total_rto_count,
        "total_claim_count":           total_claim_count,
        "total_claim_loss":            round(total_claim_loss, 2),
        "total_claim_purchase_cost":   round(total_claim_purchase_cost, 2),
        "total_return_pkg_cost":       round(total_return_pkg_cost, 2),
        "total_rto_pkg_cost":          round(total_rto_pkg_cost, 2),
        "total_shipped_count":              total_shipped_count,
        "total_shipped_settlement":         round(total_shipped_settlement, 2),
        "total_shipped_provisional_profit": round(total_shipped_provisional_profit, 2),
        "tax_summary": {
            "total_tax_withheld":       round(float(total_tax_withheld), 2),
            "tax_rate_pct":             tax_rate_pct,
            "commission_rate_pct":      commission_rate_pct,
            "total_deduction_rate_pct": total_deduction_rate_pct,
        },
        "payout_breakdown": _build_payout_breakdown(qs),
    }


@api_view(["GET"])
def profit_overall(request, business_id):
    """
    Lifetime totals for the Overview's hidden "till now" card: revenue, net
    settlement and final profit across every order, ignoring any date filter.

    Reuses profit_summary itself so the figures can never disagree with the rest
    of the Overview. It is the heaviest calculation in the app, so the API cache
    keeps this answer until data changes (see api_cache._LONG_LIVED) rather than
    for a few minutes.
    """
    from django.http import QueryDict
    get_authorized_business(request, business_id)
    raw = request._request
    raw.GET = QueryDict("")             # all time, whatever the caller sent
    data = profit_summary(raw, business_id).data
    return Response({
        "gross_revenue": data.get("gross_revenue", 0),
        "total_settled": data.get("total_settled", 0),
        "net_profit":    data.get("net_revenue", 0),
        "order_count":   data.get("order_count", 0),
    })


@api_view(["GET"])
def profit_daily_summary(request, business_id):
    """
    Per-day profit: for each day orders shipped (Order.order_date), how many
    shipped, how each has settled so far (Delivered/RTO/Return/Exchange/Claim),
    how many are still awaiting a Meesho payment sheet, and the resulting net
    profit for that day's shipments.

    Deliberately settlement-based, not a "T+N days" estimate: an order counts
    toward its ship day's profit only once compute_order_net can classify it
    from real OrderPayment data, same as /profit/. A day's numbers fill in and
    firm up over the following days/weeks as more sheets are uploaded — a
    "shipped today" row legitimately starts as all no_payment_count and settles
    in over time, which is exactly what payment_delay looks like without having
    to model it as a guess.

    Uses its own copy of the SKU/parent pricing lookup (mirrors get_eff_price in
    profit_summary, same as _estimated_profit_pricing_lookup does for the CSV
    estimate) rather than refactoring that function, so this new endpoint can't
    regress the existing /profit/ figures. The actual per-order math is the same
    compute_order_net() used everywhere else — only the grouping key (ship day
    instead of SKU) differs.

    Accepts date_from / date_to (YYYY-MM-DD). Defaults to the last 30 days and
    caps the window at 92 days — a per-day breakdown over someone's entire order
    history isn't useful to render and would be a heavy per-order scan for every
    day in between.
    """
    from collections import defaultdict

    business = get_authorized_business(request, business_id)
    cost_setting = _cost_setting(business)

    today = timezone.localdate()
    d_from = _parse_day(request.GET.get("date_from")) or (today - timedelta(days=29))
    d_to   = _parse_day(request.GET.get("date_to")) or today
    if d_to < d_from:
        d_from, d_to = d_to, d_from
    if (d_to - d_from).days > 92:
        d_from = d_to - timedelta(days=92)

    order_qs = Order.objects.filter(business=business, order_date__gte=d_from, order_date__lte=d_to)

    # Shipped count per day — same grouping dashboard_analytics uses.
    shipped_by_day = {
        row["order_date"]: row["n"]
        for row in order_qs.values("order_date").annotate(n=Count("sub_order_no", distinct=True))
    }
    # A sub-order's rows all share one order_date (see _resolve_ship_status), so
    # any row gives the day it shipped, however its status later progresses.
    order_date_map = dict(order_qs.values_list("sub_order_no", "order_date"))
    sku_qty_map = {
        row["sub_order_no"]: (row["sku"], row["quantity"])
        for row in order_qs.values("sub_order_no", "sku", "quantity")
    }

    # ── Pricing lookup — see docstring: a deliberate copy, not a shared helper. ──
    _fp_all = list(FinalPrice.objects.filter(business=business).only(
        "sku_id", "final_price", "packaging_cost", "parent_id", "item_price", "tax_percent"))
    price_map      = _SkuMap((fp.sku_id, fp.final_price    or Decimal("0")) for fp in _fp_all)
    packaging_map  = _SkuMap((fp.sku_id, fp.packaging_cost or Decimal("0")) for fp in _fp_all)
    item_price_map = _SkuMap((fp.sku_id, fp.item_price     or Decimal("0")) for fp in _fp_all)
    tax_map        = _SkuMap((fp.sku_id, fp.tax_percent    or 0)            for fp in _fp_all)
    sku_parent_map = _SkuMap((fp.sku_id, fp.parent_id) for fp in _fp_all if fp.parent_id)

    _fp_parent = list(ParentItemPrice.objects.filter(business=business).only(
        "item_id", "item_price", "tax_percent", "packaging_cost", "final_price"))
    parent_price_map      = {fp.id: fp.final_price    or Decimal("0") for fp in _fp_parent}
    parent_packaging_map  = {fp.id: fp.packaging_cost or Decimal("0") for fp in _fp_parent}
    parent_item_price_map = {fp.id: fp.item_price     or Decimal("0") for fp in _fp_parent}
    parent_tax_map        = {fp.id: fp.tax_percent    or 0            for fp in _fp_parent}

    _hist = list(
        ParentPriceHistory.objects.filter(business=business)
        .values("parent_id", "effective_from", "final_price", "packaging_cost", "item_price", "tax_percent")
        .order_by("effective_from")
    )
    _parent_histories = defaultdict(list)
    for h in _hist:
        _parent_histories[h["parent_id"]].append((
            h["effective_from"], h["final_price"] or Decimal("0"),
            h["packaging_cost"] or Decimal("0"), h["item_price"] or Decimal("0"),
            h["tax_percent"] or 0,
        ))

    _master_book = master_pricing.MasterPriceBook(business)

    def get_eff_price(sku_id, order_date):
        # Master price (parent built from the master list) outranks parent and SKU price.
        fp, pkg, ip, tax = _parent_or_sku_eff_price(sku_id, order_date)
        pid = sku_parent_map.get(sku_id)
        if pid:
            m = _master_book.price_at(pid, order_date)
            if m:
                return master_pricing.compute_final_price(m, tax, pkg), pkg, m, tax
        return fp, pkg, ip, tax

    def _parent_or_sku_eff_price(sku_id, order_date):
        pid = sku_parent_map.get(sku_id)
        if pid:
            if order_date:
                entry = _history_entry_at(_parent_histories[pid], order_date)
                if entry:
                    _, fp, pkg, ip, tax = entry
                    if ip:
                        return fp, pkg, ip, tax
            p_item = parent_item_price_map.get(pid, Decimal("0"))
            if p_item:
                return (
                    parent_price_map.get(pid, Decimal("0")),
                    parent_packaging_map.get(pid, Decimal("0")),
                    p_item, parent_tax_map.get(pid, 0),
                )
        return (
            price_map.get(sku_id, Decimal("0")), packaging_map.get(sku_id, Decimal("0")),
            item_price_map.get(sku_id, Decimal("0")), tax_map.get(sku_id, 0),
        )

    unique_statuses = ["Claim", "Cancelled", "Delivered", "Return", "RTO", "Shipped", "Exchange", "Unknown"]
    STATUS_TO_KEY = {
        "Delivered": "delivered", "Return": "return", "RTO": "rto",
        "Exchange": "exchange", "Claim": "claim",
        "Unknown": "unknown", "Cancelled": "unknown",
    }
    BUCKET_KEYS = ["delivered", "return", "rto", "exchange", "claim", "unknown", "cancelled"]

    payments = _apply_settlement_filter(OrderPayment.objects.filter(
        business=business, sub_order_no__in=order_date_map.keys()
    ), request).only(
        "sub_order_no", "supplier_sku", "quantity", "final_settlement_amount",
        "live_order_status", "recovery_reason", "claims", "return_shipping_charge",
        "order_date", "payment_date",
    ).order_by("-payment_date")

    order_groups = defaultdict(list)
    for payment in payments:
        order_groups[payment.sub_order_no].append(payment)

    days = {}

    def day_bucket(d):
        if d not in days:
            days[d] = {
                "date": d.isoformat(), "shipped_count": shipped_by_day.get(d, 0),
                "delivered_count": 0, "return_count": 0, "rto_count": 0,
                "exchange_count": 0, "claim_count": 0, "unknown_count": 0,
                "cancelled_count": 0,
                "settled_count": 0, "no_payment_count": 0, "missing_price_count": 0,
                "net_profit": Decimal("0"),
            }
        return days[d]

    # Every day with a shipment appears even if nothing on it has settled yet.
    for d in shipped_by_day:
        day_bucket(d)

    for sub_no, group in order_groups.items():
        d = order_date_map.get(sub_no)
        if d is None:
            continue
        bucket = day_bucket(d)
        sku, qty = sku_qty_map.get(sub_no, (None, None))
        primary = next((p for p in group if p.live_order_status), group[0])
        sku = sku or primary.supplier_sku
        qty = qty or primary.quantity

        eff_item_price = None
        if sku and sku in price_map:
            eff_price, eff_pkg, eff_item_price, eff_tax_pct = get_eff_price(sku, d)
        if not _has_unit_price(eff_item_price):
            bucket["missing_price_count"] += 1
            bucket["unknown_count"] += 1
            continue

        result = compute_order_net(group, eff_price, eff_pkg, qty, unique_statuses,
                                   eff_item_price, eff_tax_pct, cost_setting=cost_setting)
        key = STATUS_TO_KEY.get(result["status"], "unknown")

        # compute_order_net's own status sets are narrower than what the rest
        # of the app already treats as RTO/Return (_CUST_RTO_STATUSES etc. —
        # e.g. RTO_LOCKED/RTO_OFD aren't in its _RTO_STATUSES), and it has no
        # Cancelled bucket at all, so those land in "unknown"/Unresolved.
        # Reclassified here rather than by broadening the shared classifier,
        # so /profit/ (which uses the same function) can't regress — this
        # only ever overrides a row compute_order_net itself couldn't place.
        if key == "unknown":
            raw_statuses = {(p.live_order_status or "").strip().upper() for p in group}
            if raw_statuses & _CUST_RTO_STATUSES:
                key = "rto"
            elif raw_statuses & _CUST_RETURN_STATUSES:
                key = "return"
            elif "CANCELLED" in raw_statuses:
                key = "cancelled"

        bucket[f"{key}_count"] += 1
        if key not in ("unknown", "cancelled"):
            bucket["settled_count"] += 1
            bucket["net_profit"] += result["net"]

    # Orders that shipped this day but have no OrderPayment row at all yet
    # would otherwise all silently count as "awaiting data" — even ones whose
    # fate is already known from the Orders sheet (RTO/Return/Cancelled),
    # which aren't actually awaiting anything; no payment sheet is going to
    # carry new information for them. Reclassify those into their real
    # bucket. Genuinely in-flight statuses (Shipped/Delivered/Ready to
    # Ship/blank) are left alone — they really are still awaiting data.
    zero_payment_ids = set(order_date_map.keys()) - set(order_groups.keys())
    if zero_payment_ids:
        latest_orders = Order.latest_per_order(
            base_qs=Order.objects.filter(business=business, sub_order_no__in=zero_payment_ids)
        ).values("order_date", "reason_for_credit_entry")
        for row in latest_orders:
            d = row["order_date"]
            if d is None:
                continue
            reason = (row["reason_for_credit_entry"] or "").strip().upper()
            if reason in _CUST_RTO_STATUSES:
                day_bucket(d)["rto_count"] += 1
            elif reason in _CUST_RETURN_STATUSES:
                day_bucket(d)["return_count"] += 1
            elif reason == "CANCELLED":
                day_bucket(d)["cancelled_count"] += 1
            # else: still genuinely awaiting a payment sheet — no change.

    for d, count in shipped_by_day.items():
        bucket = day_bucket(d)
        accounted = sum(bucket[f"{k}_count"] for k in BUCKET_KEYS)
        bucket["no_payment_count"] = max(0, count - accounted)

    ordered = sorted(days.values(), key=lambda r: r["date"])
    for row in ordered:
        row["net_profit"] = round(float(row["net_profit"]), 2)

    totals = {key: sum(r[key] for r in ordered) for key in (
        "shipped_count", "delivered_count", "return_count", "rto_count",
        "exchange_count", "claim_count", "unknown_count", "cancelled_count",
        "no_payment_count", "settled_count", "missing_price_count",
    )}
    totals["net_profit"] = round(sum(r["net_profit"] for r in ordered), 2)

    return Response({
        "date_from": d_from.isoformat(),
        "date_to": d_to.isoformat(),
        "days": ordered,
        "totals": totals,
    })


# ── Estimated Profit from an uploaded Order Summary CSV ───────────────────────

_ESTIMATED_PROFIT_EXCLUDED_STATUSES = {"in transit", "ready to ship"}
_ESTIMATED_PROFIT_BUCKETS = ["delivered", "return", "rto", "exchange", "claim", "other"]
_ESTIMATED_PROFIT_STATUS_LABELS = {
    "delivered": "Delivered", "return": "Returned", "rto": "RTO",
    "exchange": "Exchanged", "claim": "Claim", "other": "Other / Cancelled",
}


def _estimated_profit_pricing_lookup(business):
    """
    Build a get_price(sku_id, order_date) -> (item_price, packaging_cost, tax_percent)
    closure using the same effective-date SKU/parent pricing as /profit/, so the
    uploaded-CSV estimate uses identical unit economics to the Overview tab.
    """
    from collections import defaultdict

    fp_all = list(FinalPrice.objects.filter(business=business).only(
        "sku_id", "item_price", "packaging_cost", "tax_percent", "parent_id"))
    item_price_map = _SkuMap((fp.sku_id, fp.item_price or Decimal("0")) for fp in fp_all)
    packaging_map  = _SkuMap((fp.sku_id, fp.packaging_cost or Decimal("0")) for fp in fp_all)
    tax_map        = _SkuMap((fp.sku_id, fp.tax_percent or 0) for fp in fp_all)
    sku_parent_map = _SkuMap((fp.sku_id, fp.parent_id) for fp in fp_all if fp.parent_id)
    # Canonical keys, so membership must be tested with _sku_key() too.
    known_skus     = set(item_price_map.keys())
    # Any casing of a SKU -> the spelling stored in pricing, so the per-SKU
    # aggregation shows one row per SKU rather than one per spelling.
    canonical_sku  = _SkuMap((fp.sku_id, fp.sku_id) for fp in fp_all)

    parent_qs = ParentItemPrice.objects.filter(business=business).only(
        "id", "item_price", "tax_percent", "packaging_cost")
    parent_item_price_map = {p.id: p.item_price or Decimal("0") for p in parent_qs}
    parent_packaging_map  = {p.id: p.packaging_cost or Decimal("0") for p in parent_qs}
    parent_tax_map        = {p.id: p.tax_percent or 0 for p in parent_qs}

    hist = list(
        ParentPriceHistory.objects.filter(business=business)
        .values("parent_id", "effective_from", "packaging_cost", "item_price", "tax_percent")
        .order_by("effective_from")
    )
    parent_histories = defaultdict(list)
    for h in hist:
        parent_histories[h["parent_id"]].append((
            h["effective_from"], h["item_price"] or Decimal("0"),
            h["packaging_cost"] or Decimal("0"), h["tax_percent"] or 0,
        ))

    master_book = master_pricing.MasterPriceBook(business)

    def get_price(sku_id, order_date):
        # Master price (parent built from the master list) outranks parent and SKU price.
        ip, pkg, tax = _parent_or_sku_price(sku_id, order_date)
        pid = sku_parent_map.get(sku_id)
        if pid:
            m = master_book.price_at(pid, order_date)
            if m:
                return m, pkg, tax
        return ip, pkg, tax

    def _parent_or_sku_price(sku_id, order_date):
        # Parent price first, SKU price only as a fallback — and a parent with no
        # price of its own must not zero out the cost.
        pid = sku_parent_map.get(sku_id)
        if pid:
            entry = _history_entry_at(parent_histories[pid], order_date)
            if entry:
                _, ip, pkg, tax = entry
                if ip:
                    return ip, pkg, tax
            p_item = parent_item_price_map.get(pid, Decimal("0"))
            if p_item:
                return (
                    p_item,
                    parent_packaging_map.get(pid, Decimal("0")),
                    parent_tax_map.get(pid, 0),
                )
        return (
            item_price_map.get(sku_id, Decimal("0")),
            packaging_map.get(sku_id, Decimal("0")),
            tax_map.get(sku_id, 0),
        )

    return get_price, known_skus, canonical_sku


def _to_num(v):
    return round(float(v), 2) if isinstance(v, Decimal) else v


def _compute_estimated_profit_summary(business, date_from=None, date_to=None):
    """
    Live aggregate over persisted EstimatedProfitOrder rows — cost/profit is
    recomputed against *current* SKU pricing every call, so adding a missing
    SKU's price (or correcting one) is reflected immediately without needing
    to re-upload the sheet.

    Cost formula (matches Overview / compute_order_net): Delivered and an
    approved Claim both deduct item cost×qty + tax + packaging; Exchanged
    deducts the same but with packaging doubled. Whether each of those actually
    carries its packaging is the business's own setting — applied through
    _packaging_charge, the same function the settled engine uses, so the two
    tabs can't drift apart. Returned, RTO, and a rejected (or otherwise
    non-approved) Claim deduct nothing — the payout stands as-is.

    Those payout-only rows (Returned / RTO / non-approved Claim) only represent
    a real loss when Meesho actually deducted money back — i.e. the settlement
    is negative or zero. A positive settlement doesn't fit that pattern, so the
    row is dropped from the estimate entirely, the same as an In Transit / Ready
    To Ship row.
    """
    get_price, known_skus, canonical_sku = _estimated_profit_pricing_lookup(business)
    cost_setting = _cost_setting(business)

    qs = EstimatedProfitOrder.objects.filter(business=business)
    if date_from:
        qs = qs.filter(order_date__gte=date_from)
    if date_to:
        qs = qs.filter(order_date__lte=date_to)

    missing_price_skus_seen = []
    missing_price_payout = Decimal("0")
    missing_price_count = 0
    total_order_value = Decimal("0")   # informational: Price × Qty, not used in P&L
    non_loss_payout_excluded_count = 0
    non_loss_payout_excluded_sum = Decimal("0")

    bucket_totals = {
        b: {"count": 0, "gross": Decimal("0"), "cost": Decimal("0"), "net": Decimal("0")}
        for b in _ESTIMATED_PROFIT_BUCKETS
    }
    sku_agg = {}

    def _bump_sku(sku_id, bucket, payout_value, final_cost, net, one_unit_price):
        sku_id = canonical_sku.get(sku_id, sku_id)
        if sku_id not in sku_agg:
            sku_agg[sku_id] = {
                "sku_id": sku_id, "order_count": 0,
                "delivered_count": 0, "return_count": 0, "rto_count": 0,
                "exchange_count": 0, "claim_count": 0, "other_count": 0,
                "gross_payout": Decimal("0"), "total_cost": Decimal("0"), "net_profit": Decimal("0"),
                "one_unit_price": one_unit_price,
            }
        s = sku_agg[sku_id]
        s["order_count"] += 1
        s[f"{bucket}_count"] += 1
        s["gross_payout"] += payout_value
        s["total_cost"]  += final_cost
        s["net_profit"]  += net

    for row in qs.iterator():
        sku_id = row.sku_id
        order_status = (row.order_status or "").lower()
        claim_status = (row.claim_status or "").strip()
        claim_status_lower = claim_status.lower()
        payout_value = row.payout_value or Decimal("0")
        qty_d = Decimal(str(row.quantity or 0))

        is_claim = bool(claim_status)
        claim_approved = is_claim and claim_status_lower == "approved"

        # Returned / RTO / a Claim that isn't explicitly "approved" (rejected, or
        # any other non-blank claim status) all deduct nothing — payout stands
        # as-is, and only counts when it's actually a loss (<= 0).
        payout_only_bucket = None
        if is_claim and not claim_approved:
            payout_only_bucket = "claim"
        elif not is_claim and order_status == "returned":
            payout_only_bucket = "return"
        elif not is_claim and order_status == "rto":
            payout_only_bucket = "rto"

        # No unit price on the order's date: left out of the estimate entirely,
        # returns and RTOs included (see _has_unit_price).
        if _sku_key(sku_id) not in known_skus or not _has_unit_price(get_price(sku_id, row.order_date)[0]):
            missing_price_skus_seen.append(sku_id)
            missing_price_payout += payout_value
            missing_price_count += 1
            continue

        if payout_only_bucket:
            if payout_value > 0:
                non_loss_payout_excluded_count += 1
                non_loss_payout_excluded_sum += payout_value
                continue
            final_cost = Decimal("0")
            net = payout_value
            total_order_value += (row.price or Decimal("0")) * qty_d
            bt = bucket_totals[payout_only_bucket]
            bt["count"] += 1
            bt["gross"] += payout_value
            bt["cost"]  += final_cost
            bt["net"]   += net
            _bump_sku(sku_id, payout_only_bucket, payout_value, final_cost, net, Decimal("0"))
            continue

        # Remaining rows deduct cost: Delivered, Exchanged, an approved Claim
        # (all priced — unpriced rows were skipped above).
        item_price, packaging_cost, tax_pct = get_price(sku_id, row.order_date)
        item_price = Decimal(str(item_price or 0))
        packaging_cost = Decimal(str(packaging_cost or 0))
        tax_pct = Decimal(str(tax_pct or 0))

        purchase_cost = item_price * qty_d
        # purchase_cost already carries × qty, so the rate must not be
        # multiplied by qty again — same fix as compute_order_net().
        tax_cost = purchase_cost * tax_pct / Decimal("100")

        if claim_approved:
            bucket = "claim"
            final_cost = purchase_cost + tax_cost + _packaging_charge(
                BusinessCostSetting.CLAIM, packaging_cost, cost_setting)
        elif order_status == "exchanged":
            bucket = "exchange"
            final_cost = purchase_cost + tax_cost + _packaging_charge(
                BusinessCostSetting.EXCHANGE, packaging_cost, cost_setting)
        elif order_status == "delivered":
            bucket = "delivered"
            final_cost = purchase_cost + tax_cost + _packaging_charge(
                BusinessCostSetting.DELIVERED, packaging_cost, cost_setting)
        else:
            bucket = "other"  # cancelled / anything else
            final_cost = Decimal("0")

        net = payout_value - final_cost
        total_order_value += (row.price or Decimal("0")) * qty_d

        bt = bucket_totals[bucket]
        bt["count"] += 1
        bt["gross"] += payout_value
        bt["cost"]  += final_cost
        bt["net"]   += net

        _bump_sku(sku_id, bucket, payout_value, final_cost, net, item_price)

    processed_count = sum(v["count"] for v in bucket_totals.values())
    total_gross = sum(v["gross"] for v in bucket_totals.values())
    total_cost  = sum(v["cost"]  for v in bucket_totals.values())
    total_net   = sum(v["net"]   for v in bucket_totals.values())

    sku_list = []
    for s in sku_agg.values():
        row_out = {k: _to_num(v) for k, v in s.items()}
        row_out["avg_profit_per_order"] = round(row_out["net_profit"] / row_out["order_count"], 2)
        sku_list.append(row_out)
    # Sorted by profit, best performers first — losses sink to the bottom.
    sku_list.sort(key=lambda r: r["net_profit"], reverse=True)

    status_breakdown = [
        {
            "status": _ESTIMATED_PROFIT_STATUS_LABELS[b],
            "bucket": b,
            "count":  bucket_totals[b]["count"],
            "gross":  _to_num(bucket_totals[b]["gross"]),
            "cost":   _to_num(bucket_totals[b]["cost"]),
            "net":    _to_num(bucket_totals[b]["net"]),
        }
        for b in _ESTIMATED_PROFIT_BUCKETS
    ]

    missing_price_sku_list = sorted(set(missing_price_skus_seen))

    return {
        "saved_order_count": qs.count(),
        "processed_count":  processed_count,
        "missing_price_count":      missing_price_count,
        "missing_price_skus":       missing_price_sku_list,
        "missing_price_payout_sum": _to_num(missing_price_payout),
        "non_loss_payout_excluded_count": non_loss_payout_excluded_count,
        "non_loss_payout_excluded_sum":   _to_num(non_loss_payout_excluded_sum),
        "totals": {
            "order_count":       processed_count,
            "gross_payout":      _to_num(total_gross),
            "total_cost":        _to_num(total_cost),
            "net_profit":        _to_num(total_net),
            "total_order_value": _to_num(total_order_value),
        },
        "status_breakdown": status_breakdown,
        "sku_wise":         sku_list,
        "top_profit_skus":  [r for r in sku_list[:10] if r["net_profit"] > 0],
        "top_loss_skus":    [r for r in sku_list[::-1][:10] if r["net_profit"] < 0],
    }


@api_view(["GET"])
def estimated_profit_summary(request, business_id):
    """Current live estimate over every previously-uploaded Order Summary row for this business."""
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "") or None
    date_to = request.GET.get("date_to", "") or None
    return Response(_compute_estimated_profit_summary(business, date_from, date_to))


@api_view(["POST"])
@parser_classes([MultiPartParser])
def estimated_profit_upload(request, business_id):
    """
    Upload a Meesho 'Order Summary' CSV (Sub orderId, Catalog ID, Quantity, Price,
    Order Date, Order Status, Payout Value, Payout Status, Claim Status, SKU ID).
    Rows are saved to EstimatedProfitOrder, keyed by (business, sub_order_no,
    order_status) — re-uploading the same sheet (or an updated export covering the
    same orders) updates those rows in place instead of duplicating them. The
    returned P&L is then computed live from every row saved so far — see
    _compute_estimated_profit_summary for the cost formula (item + packaging on
    Delivered/Claim, item + 2×packaging on Exchanged, no cost on Returned/RTO).

    In Transit / Ready To Ship rows are excluded (payment not yet settled) and are
    not saved. Delivered / Returned / RTO / Exchanged rows are included at face
    value; Cancelled (and any other status) lands in the "Other" bucket. A
    non-blank Claim Status overrides Order Status — claim-first.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided"}, status=status.HTTP_400_BAD_REQUEST)

    try:
        df = pd.read_csv(file, dtype=str)
    except Exception as e:
        return Response({"error": f"Unable to read CSV: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)

    df.columns = [c.strip() for c in df.columns]
    required_cols = {"Sub orderId", "Order Status", "Payout Value", "SKU ID", "Quantity", "Order Date"}
    missing_cols = required_cols - set(df.columns)
    if missing_cols:
        return Response(
            {"error": f"Missing required columns: {', '.join(sorted(missing_cols))}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    excluded_count = 0
    invalid_rows = 0
    created = 0
    updated = 0

    with transaction.atomic():
        for _, row in df.iterrows():
            order_status_raw = safe_str(row.get("Order Status")) or ""
            if order_status_raw.lower() in _ESTIMATED_PROFIT_EXCLUDED_STATUSES:
                excluded_count += 1
                continue

            sub_order_no = safe_str(row.get("Sub orderId")) or ""
            sku_id = safe_str(row.get("SKU ID")) or ""
            try:
                qty = int(float(row.get("Quantity")))
            except (TypeError, ValueError):
                qty = None
            payout_value = safe_decimal(row.get("Payout Value"))

            if not sub_order_no or not sku_id or sku_id.lower() == "null" or not qty or payout_value is None:
                invalid_rows += 1
                continue

            try:
                order_date = pd.to_datetime(row.get("Order Date")).date()
            except Exception:
                order_date = None

            _, was_created = EstimatedProfitOrder.objects.update_or_create(
                business=business,
                sub_order_no=sub_order_no,
                order_status=order_status_raw,
                defaults={
                    "catalog_id":    safe_str(row.get("Catalog ID")),
                    "sku_id":        sku_id,
                    "quantity":      qty,
                    "price":         safe_decimal(row.get("Price")),
                    "order_date":    order_date,
                    "payout_value":  payout_value,
                    "payout_status": safe_str(row.get("Payout Status")),
                    "claim_status":  safe_str(row.get("Claim Status")) or "",
                },
            )
            if was_created:
                created += 1
            else:
                updated += 1

    summary = _compute_estimated_profit_summary(business)
    summary.update({
        "total_rows":     len(df),
        "excluded_count": excluded_count,
        "invalid_rows":   invalid_rows,
        "created":        created,
        "updated":        updated,
    })
    return Response(summary)


# ── Flipkart Profit from an uploaded Settlement Report (xlsx) ─────────────────

def _flipkart_orders_header(ws):
    """
    Locate the real header row of the "Orders" sheet and map normalised column
    names to their 0-based index. Flipkart's export puts a grouping row above
    the header row and a blank separator row below it, and several header
    cells wrap onto a second line (a formula note) — normalising to the first
    line, stripped and lower-cased, keeps the lookup stable without depending
    on exact whitespace/newlines.
    """
    for row in ws.iter_rows(min_row=1, max_row=5):
        values = [c.value for c in row]
        if any(v == "Order item ID" for v in values):
            index = {}
            for i, v in enumerate(values):
                if v is None:
                    continue
                norm = str(v).split("\n")[0].strip().lower()
                if norm not in index:
                    index[norm] = i
            return row[0].row, index
    return None, None


@api_view(["POST"])
@parser_classes([MultiPartParser])
def flipkart_profit_upload(request, business_id):
    """
    Upload a Flipkart Settlement Report (.xlsx) and save every order-item row
    from its "Orders" sheet to FlipkartOrderPayment, keyed by (business,
    order_item_id, neft_id) — re-uploading the same (or an updated) report
    refreshes those rows in place instead of duplicating them. Returns the
    live profit summary computed against current SKU pricing (see
    _compute_flipkart_profit_summary).
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided"}, status=status.HTTP_400_BAD_REQUEST)

    try:
        # Not read_only: some Flipkart exports declare an incorrect per-row
        # column span, which truncates rows to a single cell in read_only mode.
        wb = openpyxl.load_workbook(file, data_only=True)
    except Exception as e:
        return Response({"error": f"Unable to read Excel file: {str(e)}"}, status=status.HTTP_400_BAD_REQUEST)

    if "Orders" not in wb.sheetnames:
        return Response(
            {"error": "This file has no 'Orders' sheet — is it a Flipkart settlement report?"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    ws = wb["Orders"]
    header_row_num, col = _flipkart_orders_header(ws)
    required = {"order id", "order item id", "seller sku", "bank settlement value (rs.)"}
    if header_row_num is None or not required.issubset(col.keys()):
        return Response(
            {"error": "Could not find the expected columns in the 'Orders' sheet"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    def get(row, key):
        i = col.get(key)
        return row[i] if i is not None and i < len(row) else None

    total_rows = 0
    invalid_rows = 0
    created = 0
    updated = 0
    report_nefts = set()

    with transaction.atomic():
        for row in ws.iter_rows(min_row=header_row_num + 1, values_only=True):
            order_item_id = safe_str(get(row, "order item id"))
            if not order_item_id:
                continue
            total_rows += 1

            seller_sku = safe_str(get(row, "seller sku"))
            if not seller_sku:
                invalid_rows += 1
                continue

            try:
                qty = int(float(get(row, "quantity")))
            except (TypeError, ValueError):
                qty = 1

            _, was_created = FlipkartOrderPayment.objects.update_or_create(
                business=business,
                order_item_id=order_item_id,
                neft_id=safe_str(get(row, "neft id")) or "",
                defaults={
                    "payment_date":         safe_date(get(row, "payment date")),
                    "order_id":             safe_str(get(row, "order id")) or "",
                    "order_date":           safe_date(get(row, "order date")),
                    "dispatch_date":        safe_date(get(row, "dispatch date")),
                    "seller_sku":           seller_sku,
                    "quantity":             qty or 1,
                    "fulfilment_type":      safe_str(get(row, "fulfilment type")),
                    "product_sub_category": safe_str(get(row, "product sub category")),
                    "sale_amount":          safe_decimal(get(row, "sale amount (rs.)")),
                    "total_offer_amount":   safe_decimal(get(row, "total offer amount (rs.)")),
                    "my_share":             safe_decimal(get(row, "my share (rs.)")),
                    "marketplace_fee":      safe_decimal(get(row, "marketplace fee (rs.)")),
                    "taxes":                safe_decimal(get(row, "taxes (rs.)")),
                    "offer_adjustments":    safe_decimal(get(row, "offer adjustments (rs.)")),
                    "protection_fund":      safe_decimal(get(row, "protection fund (rs.)")),
                    "refund":               safe_decimal(get(row, "refund (rs.)")),
                    "settlement_value":     safe_decimal(get(row, "bank settlement value (rs.)")) or Decimal("0"),
                    "tcs":                  safe_decimal(get(row, "tcs (rs.)")),
                    "tds":                  safe_decimal(get(row, "tds (rs.)")),
                    "gst_on_mp_fees":       safe_decimal(get(row, "gst on mp fees (rs.)")),
                    "return_type":          safe_str(get(row, "return type")),
                    "item_return_status":  safe_str(get(row, "item return status")),
                    "invoice_id":           safe_str(get(row, "invoice id")),
                    "invoice_date":         safe_date(get(row, "invoice date")),
                    # The report speaks for this row now, even where Seller Hub's payments wrote it first.
                    "source":               FlipkartOrderPayment.SOURCE_REPORT,
                },
            )
            report_nefts.add(safe_str(get(row, "neft id")) or "")
            if was_created:
                created += 1
            else:
                updated += 1

        # The report's non-order sheets (ads, fines, SPF...) — same NEFT
        # batches, so they land in the same transaction as the order rows.
        from .flipkart_views import import_flipkart_other_charges
        other_charges = import_flipkart_other_charges(wb, business, report_nefts)

    date_from = request.GET.get("date_from", "") or None
    date_to = request.GET.get("date_to", "") or None
    summary = _compute_flipkart_profit_summary(business, date_from, date_to)
    summary.update({
        "total_rows":   total_rows,
        "invalid_rows": invalid_rows,
        "created":      created,
        "updated":      updated,
        "other_charges_created": other_charges["created"],
        "other_charges_updated": other_charges["updated"],
    })
    return Response(summary)


@api_view(["GET"])
def flipkart_profit_summary(request, business_id):
    """Current live P&L over every previously-uploaded Flipkart settlement row for this business."""
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "") or None
    date_to = request.GET.get("date_to", "") or None
    return Response(_compute_flipkart_profit_summary(business, date_from, date_to))


def _flipkart_parent_link_map(business):
    """sku_key -> linked parent's item_id (or None), for every seller_sku that
    already has a FinalPrice row — lets the P&L surface which SKUs are using a
    shared parent's price vs. a one-off standalone price, and which have none."""
    return _SkuMap(
        (fp.sku_id, fp.parent.item_id if fp.parent_id else None)
        for fp in FinalPrice.objects.filter(business=business)
        .select_related("parent").only("sku_id", "parent_id", "parent__item_id")
    )


def _flipkart_breakeven_adjustment(net_profit, delivered_count):
    """
    How far off breakeven a loss-making SKU is, and the minimum per-unit move
    that would close the gap.

    In this model every rupee of cost comes from delivered rows — a return
    either carries zero cost (it's a real loss, counted at the settlement
    value alone) or isn't counted at all (non-loss return). So the only lever
    that can turn a loss into a profit is the per-unit economics (item price +
    tax + packaging, or equivalently the selling price) on the SKU's delivered
    orders: shrinking cost or growing settlement by `required_adjustment_per_unit`
    on each of them closes exactly the `required_total_adjustment` gap. If
    there are no delivered orders at all, the loss is purely from returns and
    no per-unit price/cost change can fix it.
    """
    if net_profit >= 0:
        return {
            "is_loss_making": False,
            "required_total_adjustment": 0.0,
            "required_adjustment_per_unit": None,
            "loss_all_from_returns": False,
        }
    shortfall = round(-net_profit, 2)
    if not delivered_count:
        return {
            "is_loss_making": True,
            "required_total_adjustment": shortfall,
            "required_adjustment_per_unit": None,
            "loss_all_from_returns": True,
        }
    return {
        "is_loss_making": True,
        "required_total_adjustment": shortfall,
        "required_adjustment_per_unit": round(shortfall / delivered_count, 2),
        "loss_all_from_returns": False,
    }


_FLIPKART_PAYMENT_COMPONENTS = [
    "sale_amount", "total_offer_amount", "my_share", "marketplace_fee", "taxes",
    "offer_adjustments", "protection_fund", "refund", "tcs", "tds", "gst_on_mp_fees",
    "settlement_value",
]


def flipkart_report_statuses(business):
    """{order_item_id: order_item_status} from the uploaded Flipkart Orders report."""
    return dict(FlipkartOrder.objects.filter(business=business).values_list("order_item_id", "order_item_status"))


def flipkart_returned(rows):
    """Whether any settlement row of an order item is a return (return_type not "NA")."""
    return any(bool(r.return_type) and r.return_type.strip().upper() != "NA" for r in rows)


FK_DELIVERED, FK_RETURN, FK_RTO, FK_CANCELLED = "delivered", "return", "rto", "cancelled"


def flipkart_outcome(rows, report_status=None):
    """
    What happened to one order item — the Flipkart Orders report decides; its
    settlement rows are counted according to that:

      DELIVERED                   -> delivered (costed as a sale, whatever the payment rows say)
      CANCELLED                   -> cancelled (no item cost)
      RETURNED / RETURN_REQUESTED -> return, or rto when Flipkart's payment says "Logistics Return"
      UNDELIVERED                 -> rto

    Only an item the Orders report doesn't have (or still shows on its way)
    goes by its payments: a return row decides return / rto; settled at
    exactly 0 with no return, it was cancelled; otherwise delivered.
    Returns (outcome, "orders" | "payments") — which of the two decided.
    """
    types = {r.return_type.strip().upper() for r in rows if r.return_type and r.return_type.strip().upper() != "NA"}
    payment_rto = any("LOGISTIC" in t or "COURIER" in t or "RTO" in t for t in types)
    st = (report_status or "").strip().upper()
    if st in ("DELIVERED", "RETURN_CANCELLED"):          # a cancelled return: the customer kept it
        return FK_DELIVERED, "orders"
    if st == "CANCELLED":
        return FK_CANCELLED, "orders"
    if st == "UNDELIVERED":
        return FK_RTO, "orders"
    if st in ("RETURNED", "RETURN_REQUESTED"):
        return (FK_RTO if payment_rto else FK_RETURN), "orders"
    if types:
        return (FK_RTO if payment_rto else FK_RETURN), "payments"
    if sum((r.settlement_value or Decimal("0") for r in rows), Decimal("0")) == 0:
        return FK_CANCELLED, "payments"
    return FK_DELIVERED, "payments"


def flipkart_cancelled(rows, report_status=None):
    return flipkart_outcome(rows, report_status)[0] == FK_CANCELLED


def _compute_flipkart_profit_summary(business, date_from=None, date_to=None, sku=None):
    """
    Live P&L over every saved FlipkartOrderPayment row, using the same SKU
    pricing (FinalPrice / ParentItemPrice) and packaging policy
    (BusinessCostSetting) as the Meesho profit engines — the cost of goods is
    the same regardless of which marketplace sold it.

    `sku` narrows everything to that one SKU (used by the SKU full report).

    Revenue is `settlement_value` — Flipkart's own "Bank Settlement Value",
    the actual net payout for that order item. A normal (non-returned) row
    deducts item cost×qty + tax + packaging, the same as a Delivered Meesho
    order. A returned row (return_type not "NA") deducts nothing, and only
    counts when the settlement itself is negative — a real loss — mirroring
    the "non-loss payout excluded" rule used for Meesho Returns/RTO.
    """
    get_price, known_skus, canonical_sku = _estimated_profit_pricing_lookup(business)
    parent_link_map = _flipkart_parent_link_map(business)
    cost_setting = _cost_setting(business)
    report_status = flipkart_report_statuses(business)
    cancelled_count = 0
    cancelled_settlement = Decimal("0")

    all_rows_qs = FlipkartOrderPayment.objects.filter(business=business)
    has_any_rows = all_rows_qs.exists()

    qs = all_rows_qs
    if date_from:
        qs = qs.filter(order_date__gte=date_from)
    if date_to:
        qs = qs.filter(order_date__lte=date_to)
    if sku:     # one SKU's report: the same maths, just over that SKU's rows
        qs = qs.filter(seller_sku__iexact=sku)

    # Raw payment-component reconciliation (sale amount -> fees/taxes/offers ->
    # bank settlement) — independent of SKU pricing, so it's available even
    # for rows whose SKU has no cost set yet.
    payment_breakdown = {
        field: _to_num(val or Decimal("0"))
        for field, val in qs.aggregate(**{f: Sum(f) for f in _FLIPKART_PAYMENT_COMPONENTS}).items()
    }

    # Full payment list, one row per SKU — every settlement component plus the
    # final Bank Settlement Value, for every SKU that appears in the uploaded
    # reports. Unlike sku_wise below, this is raw settlement reporting: it is
    # not filtered by whether the SKU has a cost price, and isn't net of cost.
    sku_payment_list = []
    for row in (
        qs.values("seller_sku")
        .annotate(order_count=Count("id"), **{f: Sum(f) for f in _FLIPKART_PAYMENT_COMPONENTS})
        .order_by("-settlement_value")
    ):
        sku_id = row["seller_sku"] or ""
        entry = {
            "sku_id": sku_id or "(blank SKU)",
            "order_count": row["order_count"],
            "parent_id": parent_link_map.get(sku_id),
            # No usable unit price today (not priced, or priced at 0): its orders are
            # left out of profit until a price is added or it is linked to a parent.
            "missing_price": bool(sku_id) and (
                _sku_key(sku_id) not in known_skus or not _has_unit_price(get_price(sku_id, None)[0])
            ),
        }
        for f in _FLIPKART_PAYMENT_COMPONENTS:
            entry[f] = _to_num(row[f] or Decimal("0"))
        sku_payment_list.append(entry)

    missing_price_skus_seen = []
    missing_price_settlement = Decimal("0")
    missing_price_count = 0
    non_loss_excluded_count = 0
    non_loss_excluded_sum = Decimal("0")
    processed_count = 0
    total_gross = Decimal("0")
    total_cost = Decimal("0")
    total_net = Decimal("0")

    bucket_totals = {
        b: {"count": 0, "gross": Decimal("0"), "cost": Decimal("0"), "net": Decimal("0")}
        for b in ("delivered", "return")
    }
    sku_agg = {}
    fulfilment_agg = {}
    category_agg = {}
    monthly_agg = {}

    # Flipkart can settle one order item across several rows — e.g. the main
    # sale on one NEFT batch and a separate "offer" reimbursement on another,
    # both carrying the same order_item_id. Those rows are instalments of the
    # same physical unit, not separate units, so they must be grouped and
    # costed *once* per order_item_id — costing every row independently would
    # charge the same unit's cost again on its second (offer-only) instalment
    # and manufacture a loss that was never real.
    fields = ("order_item_id", "seller_sku", "sale_amount", "quantity", "settlement_value",
              "return_type", "order_date", "fulfilment_type", "product_sub_category")
    order_groups = {}
    for row in qs.only(*fields):
        order_groups.setdefault(row.order_item_id, []).append(row)

    for group_rows in order_groups.values():
        primary = max(group_rows, key=lambda r: abs(r.sale_amount or Decimal("0")))
        sku_id = primary.seller_sku or next((r.seller_sku for r in group_rows if r.seller_sku), "") or ""
        settlement = sum((r.settlement_value or Decimal("0") for r in group_rows), Decimal("0"))
        outcome, _source = flipkart_outcome(group_rows, report_status.get(primary.order_item_id))
        returned = outcome in (FK_RETURN, FK_RTO)
        order_date = primary.order_date or next((r.order_date for r in group_rows if r.order_date), None)
        quantity = primary.quantity or next((r.quantity for r in group_rows if r.quantity), 1)
        # Cancelled — never delivered: no item cost. Settled at 0, it's left out; a cancellation
        # charge (or credit) counts as it is, with no cost.
        if outcome == FK_CANCELLED:
            cancelled_count += 1
            cancelled_settlement += settlement
            if settlement == 0:
                continue
        fulfilment_type = primary.fulfilment_type or next((r.fulfilment_type for r in group_rows if r.fulfilment_type), None)
        product_sub_category = primary.product_sub_category or next(
            (r.product_sub_category for r in group_rows if r.product_sub_category), None)
        bucket = "return" if returned else "delivered"

        # No unit price on the order's date: left out entirely, returns
        # included (see _has_unit_price).
        if _sku_key(sku_id) not in known_skus or not _has_unit_price(get_price(sku_id, order_date)[0]):
            missing_price_skus_seen.append(sku_id or "(blank SKU)")
            missing_price_settlement += settlement
            missing_price_count += 1
            continue

        if returned:
            if settlement >= 0:
                non_loss_excluded_count += 1
                non_loss_excluded_sum += settlement
                continue
            gross, cost, net = settlement, Decimal("0"), settlement
        elif outcome == FK_CANCELLED:
            bucket = "return"                         # no sale: counted with the returns, at what was settled
            gross, cost, net = settlement, Decimal("0"), settlement
        else:
            item_price, packaging_cost, tax_pct = get_price(sku_id, order_date)
            item_price = Decimal(str(item_price or 0))
            packaging_cost = Decimal(str(packaging_cost or 0))
            tax_pct = Decimal(str(tax_pct or 0))
            qty_d = Decimal(str(quantity or 1))

            purchase_cost = item_price * qty_d
            tax_cost = purchase_cost * tax_pct / Decimal("100")
            packaging = _packaging_charge(BusinessCostSetting.DELIVERED, packaging_cost, cost_setting)
            cost = purchase_cost + tax_cost + packaging
            gross, net = settlement, settlement - cost

        processed_count += 1
        total_gross += gross
        total_cost += cost
        total_net += net

        bt = bucket_totals[bucket]
        bt["count"] += 1
        bt["gross"] += gross
        bt["cost"] += cost
        bt["net"] += net

        display_sku = canonical_sku.get(sku_id, sku_id) or "(blank SKU)"
        agg = sku_agg.setdefault(display_sku, {
            "sku_id": display_sku, "order_count": 0, "delivered_count": 0, "return_count": 0,
            "gross_payout": Decimal("0"), "total_cost": Decimal("0"), "net_profit": Decimal("0"),
            "parent_id": parent_link_map.get(sku_id),
            # Same split Meesho's SKU analysis shows: what the delivered units made,
            # what the returns cost, and the per-unit figures that follow.
            "delivered_profit": Decimal("0"), "return_loss": Decimal("0"),
            "delivered_quantity": 0, "delivered_cost": Decimal("0"),
        })
        agg["order_count"] += 1
        agg[f"{bucket}_count"] += 1
        agg["gross_payout"] += gross
        agg["total_cost"] += cost
        agg["net_profit"] += net
        if bucket == "delivered":
            agg["delivered_profit"] += net
            agg["delivered_cost"] += cost
            agg["delivered_quantity"] += int(quantity or 1)
        else:
            agg["return_loss"] += net

        fu = fulfilment_agg.setdefault(fulfilment_type or "Unknown", {
            "label": fulfilment_type or "Unknown", "count": 0,
            "gross": Decimal("0"), "cost": Decimal("0"), "net": Decimal("0"),
        })
        fu["count"] += 1
        fu["gross"] += gross
        fu["cost"] += cost
        fu["net"] += net

        ca = category_agg.setdefault(product_sub_category or "Unknown", {
            "label": product_sub_category or "Unknown", "count": 0,
            "gross": Decimal("0"), "cost": Decimal("0"), "net": Decimal("0"),
        })
        ca["count"] += 1
        ca["gross"] += gross
        ca["cost"] += cost
        ca["net"] += net

        month_key = order_date.strftime("%Y-%m") if order_date else "Unknown"
        mo = monthly_agg.setdefault(month_key, {
            "month": month_key, "count": 0,
            "gross": Decimal("0"), "cost": Decimal("0"), "net": Decimal("0"),
        })
        mo["count"] += 1
        mo["gross"] += gross
        mo["cost"] += cost
        mo["net"] += net

    sku_list = list(sku_agg.values())
    for r in sku_list:
        r["gross_payout"] = _to_num(r["gross_payout"])
        r["total_cost"]   = _to_num(r["total_cost"])
        r["net_profit"]   = _to_num(r["net_profit"])
        r["delivered_profit"] = _to_num(r["delivered_profit"])
        r["return_loss"]      = _to_num(r["return_loss"])
        r["delivered_cost"]   = _to_num(r["delivered_cost"])
        # Today's unit cost for the SKU (for the "Unit Cost" column).
        r["one_unit_price"] = _to_num(Decimal(str(get_price(r["sku_id"], None)[0] or 0)))
        r.update(_flipkart_breakeven_adjustment(r["net_profit"], r["delivered_count"]))
    sku_list.sort(key=lambda r: r["net_profit"], reverse=True)

    status_breakdown = [
        {
            "status": "Delivered" if b == "delivered" else "Returned",
            "count":  bucket_totals[b]["count"],
            "gross":  _to_num(bucket_totals[b]["gross"]),
            "cost":   _to_num(bucket_totals[b]["cost"]),
            "net":    _to_num(bucket_totals[b]["net"]),
        }
        for b in ("delivered", "return")
    ]

    def _finalize(agg_dict, key_field, sort_key=None):
        rows = list(agg_dict.values())
        for r in rows:
            r["gross"] = _to_num(r["gross"])
            r["cost"]  = _to_num(r["cost"])
            r["net"]   = _to_num(r["net"])
        rows.sort(key=sort_key or (lambda r: r[key_field]))
        return rows

    fulfilment_breakdown = _finalize(fulfilment_agg, "label", sort_key=lambda r: -r["count"])
    category_breakdown   = _finalize(category_agg, "label", sort_key=lambda r: -r["count"])
    monthly_trend        = _finalize(monthly_agg, "month", sort_key=lambda r: r["month"])

    missing_price_sku_list = sorted(set(missing_price_skus_seen))

    return {
        "saved_order_count": qs.count(),
        "has_any_rows": has_any_rows,
        "processed_count": processed_count,
        "missing_price_count": missing_price_count,
        "missing_price_skus": missing_price_sku_list,
        "missing_price_settlement_sum": _to_num(missing_price_settlement),
        "non_loss_excluded_count": non_loss_excluded_count,
        # Cancelled before delivery (Orders report, or settled at exactly 0): never costed as a sale.
        "cancelled_count": cancelled_count,
        "cancelled_settlement": _to_num(cancelled_settlement),
        "non_loss_excluded_sum": _to_num(non_loss_excluded_sum),
        "totals": {
            "order_count":  processed_count,
            "gross_payout": _to_num(total_gross),
            "total_cost":   _to_num(total_cost),
            "net_profit":   _to_num(total_net),
            **_flipkart_breakeven_adjustment(_to_num(total_net), bucket_totals["delivered"]["count"]),
        },
        "status_breakdown": status_breakdown,
        "payment_breakdown": payment_breakdown,
        "sku_payment_list": sku_payment_list,
        "fulfilment_breakdown": fulfilment_breakdown,
        "category_breakdown": category_breakdown,
        "monthly_trend": monthly_trend,
        "sku_wise":        sku_list,
        "top_profit_skus": [r for r in sku_list[:10] if r["net_profit"] > 0],
        "top_loss_skus":   [r for r in sku_list[::-1][:10] if r["net_profit"] < 0],
    }


def _flipkart_payment_row_dict(row):
    return {
        "order_id": row.order_id,
        "order_item_id": row.order_item_id,
        "neft_id": row.neft_id,
        "payment_date": str(row.payment_date) if row.payment_date else None,
        "dispatch_date": str(row.dispatch_date) if row.dispatch_date else None,
        "return_type": row.return_type,
        "item_return_status": row.item_return_status,
        "sale_amount": _to_num(row.sale_amount or Decimal("0")),
        "total_offer_amount": _to_num(row.total_offer_amount or Decimal("0")),
        "my_share": _to_num(row.my_share or Decimal("0")),
        "marketplace_fee": _to_num(row.marketplace_fee or Decimal("0")),
        "taxes": _to_num(row.taxes or Decimal("0")),
        "offer_adjustments": _to_num(row.offer_adjustments or Decimal("0")),
        "protection_fund": _to_num(row.protection_fund or Decimal("0")),
        "refund": _to_num(row.refund or Decimal("0")),
        "tcs": _to_num(row.tcs or Decimal("0")),
        "tds": _to_num(row.tds or Decimal("0")),
        "gst_on_mp_fees": _to_num(row.gst_on_mp_fees or Decimal("0")),
        "settlement_value": _to_num(row.settlement_value or Decimal("0")),
        "invoice_id": row.invoice_id,
        "invoice_date": str(row.invoice_date) if row.invoice_date else None,
    }


@api_view(["GET"])
def flipkart_profit_sku_payments(request, business_id):
    """
    Every order item of one Flipkart seller_sku, cost/net computed the same
    way as _compute_flipkart_profit_summary — the line-by-line detail behind
    that SKU's row in /flipkart-profit/'s sku_wise and sku_payment_list tables.

    One order_item_id can settle across several rows (e.g. the main sale on
    one NEFT batch and a separate "offer" reimbursement on another), so rows
    are grouped by order_item_id and costed once per group — never once per
    row, which would double-charge a unit's cost on its second instalment and
    show a loss that was never real. Each group's raw settlement rows are
    still returned in full under "payments", for "every payment one by one".
    Params: sku (required), date_from / date_to (YYYY-MM-DD).
    """
    business = get_authorized_business(request, business_id)
    sku_param = (request.GET.get("sku") or "").strip()
    if not sku_param:
        return Response({"error": "sku is required"}, status=status.HTTP_400_BAD_REQUEST)
    date_from = request.GET.get("date_from", "") or None
    date_to = request.GET.get("date_to", "") or None

    get_price, known_skus, _ = _estimated_profit_pricing_lookup(business)
    cost_setting = _cost_setting(business)

    qs = FlipkartOrderPayment.objects.filter(business=business, seller_sku__iexact=sku_param)
    if date_from:
        qs = qs.filter(order_date__gte=date_from)
    if date_to:
        qs = qs.filter(order_date__lte=date_to)
    report_status = flipkart_report_statuses(business)

    order_groups = {}
    for row in qs:
        order_groups.setdefault(row.order_item_id, []).append(row)

    orders = []
    for order_item_id, group_rows in order_groups.items():
        primary = max(group_rows, key=lambda r: abs(r.sale_amount or Decimal("0")))
        sku_id = primary.seller_sku or sku_param
        settlement = sum((r.settlement_value or Decimal("0") for r in group_rows), Decimal("0"))
        outcome, source = flipkart_outcome(group_rows, report_status.get(order_item_id))
        returned = outcome in (FK_RETURN, FK_RTO)
        cancelled = outcome == FK_CANCELLED
        order_date = primary.order_date or next((r.order_date for r in group_rows if r.order_date), None)
        quantity = primary.quantity or next((r.quantity for r in group_rows if r.quantity), 1)

        cost = Decimal("0")
        net = settlement
        excluded_reason = None

        if cancelled:
            if settlement == 0:
                excluded_reason = "cancelled"
        elif _sku_key(sku_id) not in known_skus or not _has_unit_price(get_price(sku_id, order_date)[0]):
            excluded_reason = "missing_price"
        elif returned:
            if settlement >= 0:
                excluded_reason = "non_loss_return"
        else:
            item_price, packaging_cost, tax_pct = get_price(sku_id, order_date)
            item_price = Decimal(str(item_price or 0))
            packaging_cost = Decimal(str(packaging_cost or 0))
            tax_pct = Decimal(str(tax_pct or 0))
            qty_d = Decimal(str(quantity or 1))
            purchase_cost = item_price * qty_d
            tax_cost = purchase_cost * tax_pct / Decimal("100")
            packaging = _packaging_charge(BusinessCostSetting.DELIVERED, packaging_cost, cost_setting)
            cost = purchase_cost + tax_cost + packaging
            net = settlement - cost

        group_rows.sort(key=lambda r: r.payment_date or r.order_date or date_cls.min, reverse=True)
        order_entry = {
            "order_item_id": order_item_id,
            "order_id": primary.order_id,
            "order_date": str(order_date) if order_date else None,
            "quantity": quantity,
            "fulfilment_type": primary.fulfilment_type,
            "product_sub_category": primary.product_sub_category,
            "is_return": returned,
            "is_cancelled": cancelled,
            "outcome": outcome, "outcome_from": source,
            "report_status": report_status.get(order_item_id),
            "return_type": next((r.return_type for r in group_rows if r.return_type and r.return_type.strip().upper() != "NA"), "NA"),
            "excluded_reason": excluded_reason,
            "cost": _to_num(cost),
            "net_profit": _to_num(net),
        }
        for f in _FLIPKART_PAYMENT_COMPONENTS:
            order_entry[f] = _to_num(sum((getattr(r, f) or Decimal("0") for r in group_rows), Decimal("0")))
        order_entry["payments"] = [_flipkart_payment_row_dict(r) for r in group_rows]
        orders.append(order_entry)

    orders.sort(key=lambda o: (o["order_date"] or "", o["order_item_id"]), reverse=True)
    return Response({"sku": sku_param, "count": len(orders), "orders": orders})


def _pricing_engine(business):
    """
    The per-SKU price lookups profit is worked out with — SKU price, parent price
    (dated history first), master price — as ads_sku_analysis and the Ads
    dashboard (meesho_ads.py) use them. get_eff_price(sku, order_date) gives
    (final_price, packaging_cost, item_price, tax_percent).
    """
    # Pricing lookups — mirrors profit_summary
    _fp_all        = list(FinalPrice.objects.filter(business=business).only("sku_id", "final_price", "packaging_cost", "parent_id", "item_price", "tax_percent"))
    price_map      = _SkuMap((fp.sku_id, fp.final_price    or Decimal("0")) for fp in _fp_all)
    packaging_map  = _SkuMap((fp.sku_id, fp.packaging_cost or Decimal("0")) for fp in _fp_all)
    item_price_map = _SkuMap((fp.sku_id, fp.item_price     or Decimal("0")) for fp in _fp_all)
    tax_map        = _SkuMap((fp.sku_id, fp.tax_percent    or 0)            for fp in _fp_all)
    sku_parent_map = _SkuMap((fp.sku_id, fp.parent_id) for fp in _fp_all if fp.parent_id)
    # Any casing of a SKU -> the spelling stored in pricing, so orders that spell
    # the same SKU differently accumulate into one row instead of two.
    canonical_sku  = _SkuMap((fp.sku_id, fp.sku_id) for fp in _fp_all)

    _fp_parent     = list(ParentItemPrice.objects.filter(business=business).only("item_id", "item_price", "tax_percent", "packaging_cost", "final_price"))
    parent_price_map      = {fp.id: fp.final_price    or Decimal("0") for fp in _fp_parent}
    parent_packaging_map  = {fp.id: fp.packaging_cost or Decimal("0") for fp in _fp_parent}
    parent_item_price_map = {fp.id: fp.item_price     or Decimal("0") for fp in _fp_parent}
    parent_tax_map        = {fp.id: fp.tax_percent    or 0            for fp in _fp_parent}
    parent_name_map        = {fp.id: fp.item_id for fp in _fp_parent}

    from collections import defaultdict
    _hist = list(
        ParentPriceHistory.objects
        .filter(business=business)
        .values("parent_id", "effective_from", "final_price", "packaging_cost", "item_price", "tax_percent")
        .order_by("effective_from")
    )
    _parent_histories = defaultdict(list)
    for h in _hist:
        _parent_histories[h["parent_id"]].append((
            h["effective_from"],
            h["final_price"]    or Decimal("0"),
            h["packaging_cost"] or Decimal("0"),
            h["item_price"]     or Decimal("0"),
            h["tax_percent"]    or 0,
        ))

    _master_book = master_pricing.MasterPriceBook(business)

    def get_eff_price(sku_id, order_date):
        # Master price (parent built from the master list) outranks parent and SKU price.
        fp, pkg, ip, tax = _parent_or_sku_eff_price(sku_id, order_date)
        pid = sku_parent_map.get(sku_id)
        if pid:
            m = _master_book.price_at(pid, order_date)
            if m:
                return master_pricing.compute_final_price(m, tax, pkg), pkg, m, tax
        return fp, pkg, ip, tax

    def _parent_or_sku_eff_price(sku_id, order_date):
        """
        (final_price, packaging_cost, item_price, tax_percent) for a SKU.

        Priority is the parent's price, then the SKU's own — in that order and
        regardless of whether an order date is known. Previously the parent was
        only consulted when an order_date was present, so any order without one
        silently fell back to SKU pricing even when a parent existed.

        A parent counts as "priced" only if it actually carries an item price;
        an empty parent record falls through to the SKU so a missing parent
        price can't zero out a cost.
        """
        pid = sku_parent_map.get(sku_id)

        if pid:
            # Dated parent price history wins when we know when the order was placed.
            if order_date:
                entry = _history_entry_at(_parent_histories[pid], order_date)
                if entry:
                    _, fp, pkg, ip, tax = entry
                    if ip:
                        return fp, pkg, ip, tax

            # Otherwise the parent's current price.
            p_item = parent_item_price_map.get(pid, Decimal("0"))
            if p_item:
                return (
                    parent_price_map.get(pid,      Decimal("0")),
                    parent_packaging_map.get(pid,  Decimal("0")),
                    p_item,
                    parent_tax_map.get(pid, 0),
                )

        # No parent, or the parent has no price of its own — use the SKU.
        return (
            price_map.get(sku_id,      Decimal("0")),
            packaging_map.get(sku_id,  Decimal("0")),
            item_price_map.get(sku_id, Decimal("0")),
            tax_map.get(sku_id, 0),
        )


    return {"price_map": price_map, "packaging_map": packaging_map, "canonical_sku": canonical_sku,
            "sku_parent_map": sku_parent_map, "parent_name_map": parent_name_map, "get_eff_price": get_eff_price}


@api_view(["GET"])
def ads_sku_analysis(request, business_id):
    """
    Per-SKU breakdown of orders placed through Meesho Ads (OrderPayment.order_source
    == "Ad order") vs organic — order counts, delivery outcome, and profit, computed
    with the same P&L engine as /profit/. Also reports total ads spend for the period.

    Meesho's Ads Cost export only has a campaign_id (no SKU/catalog link), so ad
    spend can only be compared in aggregate against total ad-driven profit — not
    attributed to individual SKUs.
    """
    business = get_authorized_business(request, business_id)
    cost_setting = _cost_setting(business)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")

    qs = _profit_payments_qs(business, date_from, date_to, request)

    # sub_order_nos where any row is flagged as coming through ads
    ad_sub_orders = set(qs.filter(order_source="Ad order").values_list("sub_order_no", flat=True))

    _pe = _pricing_engine(business)
    price_map, packaging_map, canonical_sku = _pe["price_map"], _pe["packaging_map"], _pe["canonical_sku"]
    sku_parent_map, parent_name_map, get_eff_price = _pe["sku_parent_map"], _pe["parent_name_map"], _pe["get_eff_price"]

    unique_statuses = ["Claim", "Cancelled", "Delivered", "Return", "RTO", "Shipped", "Exchange", "Unknown"]

    _FIELDS = _PROFIT_FIELDS

    order_groups = defaultdict(list)
    for payment in qs.only(*_FIELDS).order_by("-payment_date"):
        order_groups[payment.sub_order_no].append(payment)
    orders_by_sub = _orders_by_sub(business, order_groups)

    ad_profit  = {}
    org_profit = {}
    ad_monthly  = {}
    org_monthly = {}

    for sub_no, payments in order_groups.items():
        order = orders_by_sub.get(sub_no) or {}
        primary = next((p for p in payments if p.live_order_status), payments[0])
        sku = order.get("sku") or primary.supplier_sku
        qty = order.get("quantity") or primary.quantity

        if not sku or sku not in price_map:
            continue

        eff_price, eff_pkg, eff_item_price, eff_tax_pct = get_eff_price(sku, _priced_on(order, primary))
        if not _has_unit_price(eff_item_price):
            continue
        result = compute_order_net(payments, eff_price, eff_pkg, qty, unique_statuses,
                                   eff_item_price, eff_tax_pct, cost_setting=cost_setting)

        is_ad = sub_no in ad_sub_orders
        bucket = ad_profit if is_ad else org_profit
        accumulate_sku_profit(canonical_sku.get(sku, sku), bucket, result, price_map, packaging_map, unique_statuses)

        # Same order, grouped by month instead of SKU — reuses the identical
        # accumulator so the monthly trend stays consistent with the per-SKU totals.
        od = primary.order_date
        month_key = od.strftime("%Y-%m") if od else "Unknown"
        monthly_bucket = ad_monthly if is_ad else org_monthly
        accumulate_sku_profit(month_key, monthly_bucket, result, price_map, packaging_map, unique_statuses)

    def build_rows(bucket):
        rows = []
        for sku_id, v in bucket.items():
            del_qty    = float(v.get("delivered_quantity", 0) or 0)
            del_profit = float(v.get("delivered_profit", 0) or 0)
            rows.append({
                "sku_id":                sku_id,
                "parent_sku":            parent_name_map.get(sku_parent_map.get(sku_id)),
                "order_count":           v.get("order_count", 0),
                "delivered_count":       v.get("delivered_count", 0),
                "return_count":          v.get("return_count", 0),
                "rto_count":             v.get("rto_count", 0),
                "exchange_count":        v.get("exchange_count", 0),
                "claim_count":           v.get("claim_count", 0),
                "other_count":           v.get("other_count", 0),
                "delivered_quantity":    del_qty,
                "one_unit_price":        float(v.get("one_unit_price", 0) or 0),
                "delivered_profit":      round(del_profit, 2),
                "avg_profit_per_piece":  round(del_profit / del_qty, 2) if del_qty > 0 else None,
                "net_profit":            round(float(v.get("net_profit", 0) or 0), 2),
            })
        return rows

    ad_rows  = build_rows(ad_profit)
    org_by_sku = {r["sku_id"]: r for r in build_rows(org_profit)}

    # Organic comparison, attached per row so the UI can judge "did ads actually help".
    for r in ad_rows:
        o = org_by_sku.get(r["sku_id"])
        r["organic_avg_profit_per_piece"] = o["avg_profit_per_piece"] if o else None
        r["organic_delivered_count"]      = o["delivered_count"] if o else 0

    ad_rows.sort(key=lambda r: r["net_profit"])

    ads_qs = AdsCost.objects.filter(business=business)
    if date_from:
        ads_qs = ads_qs.filter(deduction_date__gte=date_from)
    if date_to:
        ads_qs = ads_qs.filter(deduction_date__lte=date_to)
    # Meesho's export can store this as a positive spend or a negative deduction
    # depending on the sheet — normalize to a positive "amount spent" figure.
    total_ads_spend = abs(float(ads_qs.aggregate(t=Sum("total_ads_cost"))["t"] or 0))

    total_ad_orders    = sum(r["order_count"]     for r in ad_rows)
    total_ad_delivered = sum(r["delivered_count"] for r in ad_rows)
    total_ad_net_profit = round(sum(r["net_profit"] for r in ad_rows), 2)
    net_benefit = round(total_ad_net_profit - total_ads_spend, 2)
    roi_pct = round((total_ad_net_profit / total_ads_spend) * 100, 1) if total_ads_spend > 0 else None

    total_org_orders    = sum(v.get("order_count", 0) for v in org_profit.values())
    total_org_delivered = sum(v.get("delivered_count", 0) for v in org_profit.values())

    # ── Monthly trend: ad orders/profit vs ad spend, month over month ──────────
    spend_by_month = {}
    for row in ads_qs.values("deduction_date", "total_ads_cost"):
        d = row["deduction_date"]
        if not d:
            continue
        mk = d.strftime("%Y-%m")
        spend_by_month[mk] = spend_by_month.get(mk, 0) + abs(float(row["total_ads_cost"] or 0))

    months = sorted(set(ad_monthly.keys()) | set(org_monthly.keys()) | set(spend_by_month.keys()))
    months = [m for m in months if m != "Unknown"]
    monthly_trend = []
    for m in months:
        a = ad_monthly.get(m, {})
        o = org_monthly.get(m, {})
        spend = round(spend_by_month.get(m, 0), 2)
        profit = round(float(a.get("net_profit", 0) or 0), 2)
        monthly_trend.append({
            "month":              m,
            "ad_orders":          a.get("order_count", 0),
            "ad_delivered":       a.get("delivered_count", 0),
            "ad_profit":          profit,
            "ads_spend":          spend,
            "net_benefit":        round(profit - spend, 2),
            "organic_orders":     o.get("order_count", 0),
            "organic_delivered":  o.get("delivered_count", 0),
            "organic_profit":     round(float(o.get("net_profit", 0) or 0), 2),
        })

    # ── Campaign spend breakdown (no SKU link in Meesho's export, cost only) ──
    campaign_agg = (
        ads_qs.values("campaign_id")
        .annotate(total_cost=Sum("total_ads_cost"), entries=Count("id"))
        .order_by("-total_cost")
    )
    campaigns = [{
        "campaign_id": c["campaign_id"] or "—",
        "total_cost":  round(abs(float(c["total_cost"] or 0)), 2),
        "entries":     c["entries"],
    } for c in campaign_agg][:25]

    return Response({
        "summary": {
            "total_ad_orders":       total_ad_orders,
            "total_ad_delivered":    total_ad_delivered,
            "total_ad_return":       sum(r["return_count"]    for r in ad_rows),
            "total_ad_rto":          sum(r["rto_count"]       for r in ad_rows),
            "total_ad_claim":        sum(r["claim_count"]     for r in ad_rows),
            "total_ad_net_profit":   total_ad_net_profit,
            "total_ads_spend":       round(total_ads_spend, 2),
            "net_benefit":           net_benefit,
            "roi_pct":               roi_pct,
            "sku_count":             len(ad_rows),
            "ad_delivery_rate_pct":  round(total_ad_delivered / total_ad_orders * 100, 1) if total_ad_orders else None,
            "organic_delivery_rate_pct": round(total_org_delivered / total_org_orders * 100, 1) if total_org_orders else None,
            "total_organic_orders": total_org_orders,
        },
        "results": ad_rows,
        "monthly_trend": monthly_trend,
        "campaigns": campaigns,
    })


@api_view(["GET"])
def orders_grouped(request, business_id):
    """
    Returns OrderPayment rows grouped by sub_order_no with a derived classified status.
    Filters: ?month=YYYY-MM, ?date_from=, ?date_to=, ?status=DELIVERED|RETURN|RTO|EXCHANGE|SHIPPED|UNKNOWN
    Also returns KPI summary for the filtered set.
    """
    from collections import defaultdict
    import calendar as _cal

    business = get_authorized_business(request, business_id)
    month      = request.GET.get("month", "").strip()
    date_from  = request.GET.get("date_from", "").strip()
    date_to    = request.GET.get("date_to", "").strip()
    status_f   = request.GET.get("status", "").strip().upper()
    page       = int(request.GET.get("page", 1))
    page_size  = int(request.GET.get("page_size", 50))
    search = request.GET.get("search", "").strip()

    qs = _apply_settlement_filter(OrderPayment.objects.filter(business=business), request)

    if month:
        year, mo = (int(x) for x in month.split("-"))
        first_day = datetime(year, mo, 1).date()
        last_day  = datetime(year, mo, _cal.monthrange(year, mo)[1]).date()
        qs = qs.filter(
            order_date__gte=datetime.combine(first_day, time.min),
            order_date__lte=datetime.combine(last_day,  time.max),
        )
    else:
        if date_from:
            d = datetime.strptime(date_from, "%Y-%m-%d").date()
            qs = qs.filter(order_date__gte=datetime.combine(d, time.min))
        if date_to:
            d = datetime.strptime(date_to, "%Y-%m-%d").date()
            qs = qs.filter(order_date__lte=datetime.combine(d, time.max))
            
    if search:
        qs = qs.filter(
            DQ(sub_order_no__icontains=search) |
            DQ(supplier_sku__icontains=search) | 
            DQ(product_name__icontains=search)
        )    

    all_rows = list(qs.order_by("sub_order_no", "payment_date", "id"))

    # ── Group by sub_order_no ─────────────────────────────────────────────────
    groups: dict = defaultdict(list)
    for r in all_rows:
        groups[r.sub_order_no].append(r)

    def _effective_status(row_list):
        statuses = {(r.live_order_status or "").upper() for r in row_list}
        has_claim = any((r.claims or 0) > 0 for r in row_list)
        if has_claim:                                    return "CLAIM"
        if statuses & _EXCHANGE_STATUSES:                return "EXCHANGE"
        if statuses & _RETURN_STATUSES:                  return "RETURN"
        if statuses & _RTO_STATUSES:                     return "RTO"
        if statuses & _DELIVERED_STATUSES:               return "DELIVERED"
        if statuses & _SHIPPED_STATUSES:                 return "SHIPPED"
        return "UNKNOWN"

    def _group_settlement(row_list):
        # Was summing every row, which reported +33.75 on a delivered-then-
        # returned order whose payout was never actually disbursed.
        return float(_resolve_settlement(_classify_rows(row_list)))

    # ── Classify every group ──────────────────────────────────────────────────
    classified = []
    for sub_no, rows in groups.items():
        eff = _effective_status(rows)
        first = rows[0]
        classified.append({
            "sub_order_no":   sub_no,
            "status":         eff,
            "settlement":     _group_settlement(rows),
            "sku":            first.supplier_sku,
            "catalog_id":     first.catalog_id,
            "product_name":   first.product_name,
            "order_date":     str(first.order_date.date()) if first.order_date else None,
            "row_count":      len(rows),
            "updated_at":     max((r.updated_at or r.uploaded_at for r in rows if r.updated_at or r.uploaded_at), default=None),
            # Expected from Meesho's outstanding file, nothing of it paid yet.
            "outstanding":    all(r.outstanding for r in rows),
            "rows":           [],     # filled below for the requested page only
        })

    # ── KPI summary (all groups, before pagination) ───────────────────────────
    from collections import Counter
    status_counts = Counter(g["status"] for g in classified)
    status_settlement = {}
    for g in classified:
        status_settlement[g["status"]] = round(
            status_settlement.get(g["status"], 0) + g["settlement"], 2
        )
    kpi = {
        "total_groups":     len(classified),
        "total_settlement": round(sum(g["settlement"] for g in classified), 2),
        "by_status":        [
            {"status": s, "count": status_counts[s], "settlement": status_settlement.get(s, 0)}
            for s in ["DELIVERED", "RETURN", "RTO", "EXCHANGE", "CLAIM", "SHIPPED", "UNKNOWN"]
            if status_counts.get(s, 0) > 0
        ],
    }

    # ── Apply status filter ───────────────────────────────────────────────────
    if status_f:
        classified = [g for g in classified if g["status"] == status_f]

    # Sort newest first
    classified.sort(key=lambda g: g["order_date"] or "", reverse=True)

    total = len(classified)
    page_groups = classified[(page - 1) * page_size: page * page_size]

    # Attach full row detail only for page groups (avoid serializing thousands of rows)
    sub_nos_page = {g["sub_order_no"] for g in page_groups}
    detail_map: dict = defaultdict(list)
    for r in all_rows:
        if r.sub_order_no in sub_nos_page:
            detail_map[r.sub_order_no].append({
                "id":                          r.id,
                "sub_order_no":                r.sub_order_no,
                "live_order_status":           r.live_order_status,
                "payment_date":                str(r.payment_date) if r.payment_date else None,
                "order_date":                  str(r.order_date.date()) if r.order_date else None,
                "final_settlement_amount":     float(r.final_settlement_amount or 0),
                "total_sale_amount":           float(r.total_sale_amount or 0),
                "meesho_commission_incl_gst":  float(r.meesho_commission_incl_gst or 0),
                "tcs":                         float(r.tcs or 0),
                "tds":                         float(r.tds or 0),
                "claims":                      float(r.claims or 0),
                "return_shipping_charge":      float(r.return_shipping_charge or 0),
                "listing_price_incl_taxes":    float(r.listing_price_incl_taxes or 0),
            })

    for g in page_groups:
        g["rows"] = detail_map.get(g["sub_order_no"], [])

    return Response({
        "total":     total,
        "page":      page,
        "page_size": page_size,
        "kpi":       kpi,
        "groups":    page_groups,
    })


@api_view(["GET"])
def order_payments_list(request, business_id):
    business = get_authorized_business(request, business_id)
    page = int(request.GET.get("page", 1))
    page_size = int(request.GET.get("page_size", 50))
    status_filter = request.GET.get("status", "")
    sku_filter = request.GET.get("sku", "")
    date_from = request.GET.get("date_from", "")
    date_to = request.GET.get("date_to", "")

    qs = _apply_settlement_filter(OrderPayment.objects.filter(business=business), request)
    if status_filter:
        qs = qs.filter(live_order_status__iexact=status_filter)
    if sku_filter:
        qs = qs.filter(DQ(supplier_sku__icontains=sku_filter) | DQ(sub_order_no__icontains=sku_filter))
    if date_from:
        date_from = datetime.strptime(date_from, "%Y-%m-%d").date()
        qs = qs.filter(order_date__gte=datetime.combine(date_from, time.min))
    if date_to:
        date_to = datetime.strptime(date_to, "%Y-%m-%d").date()
        qs = qs.filter(order_date__lte=datetime.combine(date_to, time.max))

    total = qs.count()
    start = (page - 1) * page_size
    items = qs[start: start + page_size]
    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "results": OrderPaymentSerializer(items, many=True).data,
    })


@api_view(["GET"])
def ads_cost_list(request, business_id):
    business = get_authorized_business(request, business_id)
    qs = AdsCost.objects.filter(business=business)
    return Response(AdsCostSerializer(qs, many=True).data)


@api_view(["GET"])
def referral_list(request, business_id):
    business = get_authorized_business(request, business_id)
    qs = ReferralPayment.objects.filter(business=business)
    return Response(ReferralPaymentSerializer(qs, many=True).data)


@api_view(["GET"])
def compensation_recovery_list(request, business_id):
    business = get_authorized_business(request, business_id)
    qs = CompensationRecovery.objects.filter(business=business)
    return Response(CompensationRecoverySerializer(qs, many=True).data)


@api_view(["GET"])
def order_status_breakdown(request, business_id):
    business = get_authorized_business(request, business_id)
    breakdown = (
        OrderPayment.objects
        .filter(business=business)
        .values("live_order_status")
        .annotate(count=Count("sub_order_no"), total_revenue=Sum("final_settlement_amount"))
        .order_by("-count")
    )
    return Response(list(breakdown))


def _compute_purchase_cost():
    """Sum final_price × quantity for orders matched by supplier_sku → sku_id."""
    price_map = _SkuMap(
        (fp.sku_id, fp.final_price or Decimal("0"))
        for fp in FinalPrice.objects.all()
    )
    total = Decimal("0")
    matched = 0
    missing = 0
    missing_list = []
    for order in OrderPayment.objects.only("supplier_sku", "quantity"):
        sku = order.supplier_sku
        qty = order.quantity or 1
        if sku and sku in price_map:
            if price_map[sku] > 0:
                total += price_map[sku] * qty
            matched += 1
        elif sku:
            missing += 1
            missing_list.append(sku)
    return total, matched, missing, list(set(missing_list))


@api_view(["GET", "POST"])
def final_price_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        search = request.GET.get("search", "")
        qs = FinalPrice.objects.filter(business=business)
        if search:
            qs = qs.filter(sku_id__icontains=search)
        items = qs
        return Response({
            "results": FinalPriceSerializer(items, many=True).data,
        })

    # Save = create-or-update. Posting a SKU that already has a price row used to
    # raise a duplicate-key IntegrityError and 500, which the UI could only show
    # as "Save failed". That bit hardest with a casing difference: MySQL compares
    # these case-insensitively (utf8mb4_unicode_ci), so saving
    # "brass_wooden_panchaarti_155555" collided with the stored
    # "BRASS_WOODEN_panchaarti_155555" even though no visible duplicate existed.
    sku_id = (request.data.get("sku_id") or "").strip()
    if not sku_id:
        return Response({"sku_id": ["This field is required."]},
                        status=status.HTTP_400_BAD_REQUEST)

    # Case-insensitive so the lookup finds the row the database would collide with.
    existing = FinalPrice.objects.filter(business=business, sku_id__iexact=sku_id).first()

    payload = dict(request.data)
    payload["sku_id"] = existing.sku_id if existing else sku_id   # keep the stored spelling

    serializer = FinalPriceSerializer(existing, data=payload, partial=bool(existing))
    serializer.is_valid(raise_exception=True)

    # Only touch the parent link when the caller actually sent one — the
    # SKU-analysis dialog doesn't, and it must not silently unlink the parent.
    extra = {"business": business}
    if "parent" in request.data:
        extra["parent"] = _resolve_parent(request.data.get("parent"), business)

    serializer.save(**extra)
    return Response(
        serializer.data,
        status=status.HTTP_200_OK if existing else status.HTTP_201_CREATED,
    )


def _resolve_parent(parent_item_id, business):
    """Resolve an incoming `parent` value (a parent item_id string, or falsy for
    unlink) to the business-scoped ParentItemPrice object (or None)."""
    if not parent_item_id:
        return None
    return ParentItemPrice.objects.filter(business=business, item_id=parent_item_id).first()


@api_view(["GET", "POST"])
def parent_price_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        search = request.GET.get("search", "")
        qs = ParentItemPrice.objects.filter(business=business)
        if search:
            # Matching the children too is what makes searching useful — you
            # usually remember the variant you sell, not the group you filed it
            # under. Done here rather than in the browser because the list no
            # longer ships every child to the client.
            # Matched via a subquery rather than a join: joining on children
            # makes the sku_count annotation below count only the *matching*
            # children, so a search would quietly report "1 SKU" on a parent
            # that has three.
            matched_parents = (
                FinalPrice.objects
                .filter(business=business, sku_id__icontains=search, parent__isnull=False)
                .values("parent_id")
            )
            qs = qs.filter(DQ(item_id__icontains=search) | DQ(pk__in=matched_parents))

        # The full serializer walks every parent's children and price history —
        # one query per parent per relation. On a catalogue of any size that is
        # the slowest thing on the page, and the list view only needs a count.
        # Children arrive from /parent-prices/<id>/children/ when a parent is
        # actually opened. ?detail=1 restores the old eager payload for any
        # caller that still wants it.
        if request.GET.get("detail") == "1":
            items = qs.prefetch_related("sku_prices", "price_history")
            return Response({"results": ParentItemPriceSerializer(items, many=True).data})

        rows = (
            qs.annotate(sku_count=Count("sku_prices", distinct=True),
                        history_count=Count("price_history", distinct=True),
                        component_count=Count("master_components", distinct=True),
                        # Photos uploaded from the Quadrant Cropper; only ones
                        # confirmed in the bucket count — see ListingImage.
                        listing_image_count=Count(
                            "listing_images",
                            filter=DQ(listing_images__status=ListingImage.STATUS_UPLOADED),
                            distinct=True))
              .values("id", "item_id", "item_price", "tax_percent", "packaging_cost",
                      "final_price", "image_url", "sku_count", "history_count", "component_count",
                      "listing_image_count")
              .order_by("item_id")
        )
        return Response({"results": list(rows), "slim": True})

    pricing, errors = clean_new_parent_pricing(request.data)
    image_error = parent_image_error(request.data)
    if image_error:
        errors = {**errors, "image_url": [image_error]}
    if errors:
        return Response(errors, status=status.HTTP_400_BAD_REQUEST)
    data = request.data.copy() if hasattr(request.data, "copy") else dict(request.data)
    # The server computes final_price rather than trusting the form's preview,
    # so a parent's price can never disagree with its own components.
    data.update({k: str(v) for k, v in pricing.items()})
    serializer = ParentItemPriceSerializer(data=data)
    serializer.is_valid(raise_exception=True)
    serializer.save(business=business)
    return Response(serializer.data, status=status.HTTP_201_CREATED)


def parent_image_error(data):
    """A parent SKU needs a picture: either a pasted image link, or an upload.

    `image_upload_pending` is how the form says "the file goes up right after
    this" — the upload needs the parent to exist first, so the link isn't there
    yet. Returns a message, or None when the parent is fine.
    """
    pending = str(data.get("image_upload_pending") or "").strip().lower() in ("1", "true", "yes")
    url = str(data.get("image_url") or "").strip()
    if pending and not url:
        return None
    if not url:
        return "Add an image link, or upload an image — every parent SKU needs one."
    if not re.match(r"^https?://\S+$", url, re.I):
        return "The image link must start with http:// or https://."
    return None


def clean_new_parent_pricing(data):
    """Price, tax and packaging — all required to create a parent SKU.

    A parent's price is what every child SKU under it is costed at, so a
    parent created without one silently zeroes the cost of everything linked
    to it and every profit figure built on those SKUs reads as pure margin.
    Required everywhere a parent is created from scratch: SKU Pricing's Add
    Parent form and the Quadrant Cropper's "Create new". (Flows that derive a
    parent from an existing SKU inherit that SKU's pricing instead.)

    Returns (cleaned, errors): cleaned has item_price / tax_percent /
    packaging_cost / final_price, with final_price computed here; errors is a
    DRF-style {field: [message]} dict, empty when everything is valid.
    """
    from . import master_pricing

    def raw(name):
        value = data.get(name) if hasattr(data, "get") else None
        return "" if value is None else str(value).strip()

    errors = {}

    def money(name, label, minimum, allow_zero):
        text = raw(name)
        if text == "":
            errors[name] = [f"{label} is required."]
            return None
        value = safe_decimal(text)
        if value is None or not value.is_finite():
            errors[name] = [f"{label} must be a number."]
            return None
        if value < minimum or (not allow_zero and value == 0):
            errors[name] = [f"{label} must be {'more than' if not allow_zero else 'at least'} {minimum}."]
            return None
        if value > Decimal("10000000"):
            errors[name] = [f"{label} looks too large."]
            return None
        if value != value.quantize(Decimal("0.01")):
            errors[name] = [f"{label} can have at most 2 decimal places."]
            return None
        return value

    item_price = money("item_price", "Item price", Decimal("0"), allow_zero=False)
    packaging = money("packaging_cost", "Packaging cost", Decimal("0"), allow_zero=True)

    tax = None
    tax_text = raw("tax_percent")
    if tax_text == "":
        errors["tax_percent"] = ["Tax % is required (use 0 if the product is GST-exempt)."]
    else:
        try:
            tax_value = Decimal(tax_text)
        except (InvalidOperation, ValueError):
            tax_value = None
        if tax_value is None or tax_value != tax_value.to_integral_value():
            errors["tax_percent"] = ["Tax % must be a whole number."]
        elif not 0 <= tax_value <= 28:
            errors["tax_percent"] = ["Tax % must be between 0 and 28."]
        else:
            tax = int(tax_value)

    if errors:
        return None, errors
    return {
        "item_price": item_price,
        "tax_percent": tax,
        "packaging_cost": packaging,
        "final_price": master_pricing.compute_final_price(item_price, tax, packaging),
    }, {}



@api_view(["GET", "PUT", "PATCH", "DELETE"])
def final_price_detail(request, business_id, sku_id):
    business = get_authorized_business(request, business_id)
    try:
        obj = FinalPrice.objects.get(sku_id=sku_id, business=business)
    except FinalPrice.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        return Response(FinalPriceSerializer(obj).data)

    if request.method == "DELETE":
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    partial = request.method == "PATCH"
    serializer = FinalPriceSerializer(obj, data=request.data, partial=partial)
    serializer.is_valid(raise_exception=True)
    # Only touch parent when the caller sent it (supports partial PATCH unlink
    # with {"parent": null} as well as re-parenting by item_id).
    if "parent" in request.data:
        serializer.save(parent=_resolve_parent(request.data.get("parent"), business))
    else:
        serializer.save()
    return Response(serializer.data)

@api_view(["GET", "PUT", "PATCH", "DELETE"])
def parent_price_detail(request, business_id, item_id):
    business = get_authorized_business(request, business_id)
    try:
        obj = ParentItemPrice.objects.get(item_id=item_id, business=business)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        return Response(ParentItemPriceSerializer(obj).data)

    if request.method == "DELETE":
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    partial = request.method == "PATCH"
    serializer = ParentItemPriceSerializer(obj, data=request.data, partial=partial)
    serializer.is_valid(raise_exception=True)
    # DRF's auto-generated UniqueTogetherValidator skips any constraint that
    # touches a read-only field, and `business` is read-only here — so a
    # rename (item_id) colliding with another parent in the same business
    # was reaching the DB unchecked and surfacing as a raw IntegrityError
    # (500) instead of a clean validation error. Belt-and-braces check here.
    new_item_id = serializer.validated_data.get("item_id")
    if new_item_id and new_item_id != obj.item_id:
        if ParentItemPrice.objects.filter(business=business, item_id=new_item_id).exclude(pk=obj.pk).exists():
            return Response(
                {"item_id": [f"'{new_item_id}' is already used by another parent SKU."]},
                status=status.HTTP_400_BAD_REQUEST,
            )
    try:
        serializer.save()
    except IntegrityError:
        return Response(
            {"item_id": ["That name is already in use."]}, status=status.HTTP_400_BAD_REQUEST,
        )
    # A parent built from the master list (see master_pricing.py) has its
    # item_price owned by that recipe, not by hand — if this request tried
    # to set one anyway (a stale UI, a raw API call), put it straight back
    # rather than let the two drift until the next unrelated recompute.
    if obj.master_components.exists():
        master_pricing.reprice_parent(obj)
        obj.refresh_from_db()
        master_pricing.push_children_and_mirror(obj)
        return Response(ParentItemPriceSerializer(obj).data)
    # A child FinalPrice mirrors its parent's pricing — linking a SKU, adding
    # a price-history entry and a master-list cascade all maintain that. A
    # hand edit here has to as well, or the children (which are what profit
    # is actually computed from) keep the old price until some unrelated
    # write happens to refresh them.
    obj.refresh_from_db()
    master_pricing.push_children_and_mirror(obj)
    return Response(serializer.data)

@api_view(["POST", "PUT"])
def parent_linking_to_sku(request, business_id):
    business = get_authorized_business(request, business_id)
    try:

        if request.method == "POST":
            serializer = ParentItemPriceSerializer(data=request.data)
        else:
            obj = ParentItemPrice.objects.get(item_id=request.data["item_id"], business=business)
            serializer = ParentItemPriceSerializer(obj, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        parent = serializer.save(business=business)
    except Exception as e:
        return Response(
        {
            "message": f"Not Valid Parent {e}",
            "parent_id": request.data.get("item_id")
        },
        status=status.HTTP_400_BAD_REQUEST,
    )

    if request.method == "PUT":
        sku_ids = request.data.get("sku_ids", "")

        sku_ids = [
            sku.strip()
            for sku in sku_ids.split(",")
            if sku.strip()
        ]

        updated_count = FinalPrice.objects.filter(
            business=business, sku_id__in=sku_ids
        ).update(
            parent=parent,
            item_price=parent.item_price,
            tax_percent=parent.tax_percent,
            packaging_cost=parent.packaging_cost,
            final_price=parent.final_price,
        )
        # Same reason as _sync_parent_current_price: QuerySet.update() above
        # never fires post_save, so a linked sibling business needs telling.
        pricing_sync.sync_parent_and_children(business, parent.item_id)

        return Response(
            {
                "message": f"{updated_count} SKU(s) linked successfully",
                "parent_id": parent.item_id,
                "sku_ids": sku_ids,
            },
            status=status.HTTP_200_OK,
        )
    else:
        return Response(
            {
                "message": "Parent Created successfully",
                "parent_id": parent.item_id
            },
            status=status.HTTP_200_OK,
        )
def _sync_parent_current_price(item_id, business):
    """After adding/deleting a history entry, keep ParentItemPrice + linked FinalPrices in sync.

    `item_id` is the parent's item_id string (scoped to the business).
    """
    history = (
        ParentPriceHistory.objects
        .filter(parent__item_id=item_id, business=business)
        .order_by("-effective_from").first()
    )
    if not history:
        return
    ParentItemPrice.objects.filter(item_id=item_id, business=business).update(
        item_price=history.item_price,
        tax_percent=history.tax_percent,
        packaging_cost=history.packaging_cost,
        final_price=history.final_price,
    )
    FinalPrice.objects.filter(parent__item_id=item_id, business=business).update(
        item_price=history.item_price,
        tax_percent=history.tax_percent,
        packaging_cost=history.packaging_cost,
        final_price=history.final_price,
    )
    # QuerySet.update() never sends post_save, so a business sharing a
    # pricing_group with another needs this told explicitly — see
    # pricing_sync.sync_parent_and_children's docstring. And if this parent
    # is built from the master list, its item_price belongs to that recipe
    # (see master_pricing.py) — the bulk update above just overwrote it with
    # the history entry's, so put the computed one straight back, exactly as
    # parent_price_detail does after a hand edit. A parent with no
    # components is a no-op here.
    pricing_sync.sync_parent_and_children(business, item_id)
    refreshed = ParentItemPrice.objects.filter(item_id=item_id, business=business).first()
    if refreshed:
        master_pricing.reprice_parent(refreshed)


@api_view(["GET", "POST"])
def parent_price_history_list(request, business_id, item_id):
    business = get_authorized_business(request, business_id)
    try:
        parent = ParentItemPrice.objects.get(item_id=item_id, business=business)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=404)

    if request.method == "GET":
        return Response(ParentPriceHistorySerializer(parent.price_history.all(), many=True).data)

    data = request.data.copy()
    data["parent"] = parent.pk
    if "item_price" in data and "final_price" not in data:
        ip  = Decimal(str(data.get("item_price") or 0))
        tax = Decimal(str(data.get("tax_percent") or 0)) / 100
        pkg = Decimal(str(data.get("packaging_cost") or 0))
        data["final_price"] = str((ip + ip * tax + pkg).quantize(Decimal("0.01")))

    serializer = ParentPriceHistorySerializer(data=data)
    serializer.is_valid(raise_exception=True)
    # A parent's first dated price: also record the price it replaces, dated
    # before it, so orders placed earlier keep being costed at that — not at
    # this new one. See pricing_history.
    from . import pricing_history
    current = pricing_history.price_snapshot(parent)
    incoming = (serializer.validated_data.get("item_price"), serializer.validated_data.get("tax_percent"),
                serializer.validated_data.get("packaging_cost"), serializer.validated_data.get("final_price"))
    if not pricing_history.same_price(current[:3], incoming[:3]):
        pricing_history.ensure_baseline(parent, current, serializer.validated_data["effective_from"])
    serializer.save(business=business)
    _sync_parent_current_price(item_id, business)
    return Response(serializer.data, status=201)


@api_view(["DELETE"])
def parent_price_history_detail(request, business_id, item_id, pk):
    business = get_authorized_business(request, business_id)
    try:
        obj = ParentPriceHistory.objects.get(pk=pk, parent__item_id=item_id, business=business)
    except ParentPriceHistory.DoesNotExist:
        return Response({"error": "Not found."}, status=404)
    obj.delete()
    _sync_parent_current_price(item_id, business)
    return Response({"deleted": True})


# ── Master price list (bill-of-materials pricing, meesho_app/master_pricing.py) ──

def _sync_master_item_current_price(item):
    """A master item's current unit_price IS its latest price-history entry.

    Mirrors _sync_parent_current_price one level up the chain: the write to
    MasterItem.unit_price goes through .save(), so the existing post_save
    signal cascades it to every parent built from this item (and on to their
    FinalPrice children, and across linked businesses) with no extra wiring —
    see master_pricing.py. With no entries left, the price is left exactly as
    it is rather than cleared: deleting the trail is not the same as saying
    "this item has no price".
    """
    latest = item.price_history.order_by("-effective_from").first()
    if not latest or item.unit_price == latest.unit_price:
        return
    item.unit_price = latest.unit_price
    # The parents built from it date their own change the same day.
    item._price_effective_on = latest.effective_from
    item.save(update_fields=["unit_price", "updated_at"])


@api_view(["GET", "POST"])
def master_item_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        search = request.GET.get("search", "")
        qs = MasterItem.objects.filter(business=business).prefetch_related(
            "price_history", "used_in__parent",
        )
        if search:
            qs = qs.filter(name__icontains=search)
        return Response({"results": MasterItemSerializer(qs, many=True).data})

    serializer = MasterItemSerializer(data=request.data)
    serializer.is_valid(raise_exception=True)
    try:
        serializer.save(business=business)
    except IntegrityError:
        return Response({"name": ["A master item with that name already exists."]}, status=status.HTTP_400_BAD_REQUEST)
    return Response(serializer.data, status=status.HTTP_201_CREATED)


@api_view(["GET", "PUT", "PATCH", "DELETE"])
def master_item_detail(request, business_id, pk):
    business = get_authorized_business(request, business_id)
    try:
        obj = MasterItem.objects.get(pk=pk, business=business)
    except MasterItem.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        return Response(MasterItemSerializer(obj).data)

    if request.method == "DELETE":
        try:
            obj.delete()
        except ProtectedError:
            return Response(
                {"error": f"\"{obj.name}\" is used in one or more parent SKUs — remove it from their bill of materials first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    partial = request.method == "PATCH"
    serializer = MasterItemSerializer(obj, data=request.data, partial=partial)
    serializer.is_valid(raise_exception=True)
    new_price = serializer.validated_data.get("unit_price")
    repriced = new_price is not None and new_price != obj.unit_price
    try:
        with transaction.atomic():
            # Editing the price inline IS a price update — log it against today
            # so the trail is complete however the change was made, rather than
            # only when someone remembers to use the price-update form. Before
            # the save, while the price it replaces is still there to be kept.
            if repriced:
                master_pricing.record_price(obj, timezone.localdate(), new_price, "Edited inline")
            serializer.save()
    except IntegrityError:
        return Response({"name": ["A master item with that name already exists."]}, status=status.HTTP_400_BAD_REQUEST)
    obj.refresh_from_db()
    if repriced:
        # The trail is the single authority on what the price is, so that the
        # two can never disagree — which also means a price already dated
        # ahead of today still wins over an edit made today.
        _sync_master_item_current_price(obj)
        obj.refresh_from_db()
    return Response(MasterItemSerializer(obj).data)


@api_view(["GET", "POST"])
def master_item_price_history_list(request, business_id, pk):
    """A master item's price-update trail.

    POST {"effective_from": "2026-10-01", "unit_price": "35", "notes": "..."}
    records an update; the latest entry becomes the item's current price and
    cascades to every parent built from it.
    """
    business = get_authorized_business(request, business_id)
    try:
        item = MasterItem.objects.get(pk=pk, business=business)
    except MasterItem.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        qs = item.price_history.all()
        return Response({"results": MasterItemPriceHistorySerializer(qs, many=True).data})

    data = request.data.copy()
    data.setdefault("effective_from", str(timezone.localdate()))
    serializer = MasterItemPriceHistorySerializer(data=data)
    serializer.is_valid(raise_exception=True)
    # A second entry for a date already recorded is a correction of that day's
    # price, not a duplicate — so replace it rather than 400 on the
    # unique_together.
    with transaction.atomic():
        entry = master_pricing.record_price(
            item, serializer.validated_data["effective_from"], serializer.validated_data["unit_price"],
            serializer.validated_data.get("notes", ""),
        )
        _sync_master_item_current_price(item)
    item.refresh_from_db()
    return Response(
        {
            "entry": MasterItemPriceHistorySerializer(entry).data,
            "item": MasterItemSerializer(item).data,
        },
        status=status.HTTP_201_CREATED,
    )


@api_view(["DELETE"])
def master_item_price_history_detail(request, business_id, pk, hid):
    business = get_authorized_business(request, business_id)
    try:
        entry = MasterItemPriceHistory.objects.select_related("master_item").get(
            pk=hid, master_item__pk=pk, master_item__business=business,
        )
    except MasterItemPriceHistory.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)
    item = entry.master_item
    with transaction.atomic():
        master_pricing.remove_price(item, entry.effective_from)
        _sync_master_item_current_price(item)
    item.refresh_from_db()
    return Response({"deleted": True, "item": MasterItemSerializer(item).data})


@api_view(["GET", "POST"])
def master_item_component_list(request, business_id, item_id):
    """A parent SKU's bill of materials — GET lists it, POST adds one line
    ({"master_item_name": "...", "quantity": 2})."""
    business = get_authorized_business(request, business_id)
    try:
        parent = ParentItemPrice.objects.get(item_id=item_id, business=business)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        qs = MasterItemComponent.objects.filter(parent=parent).select_related("master_item")
        return Response({"results": MasterItemComponentSerializer(qs, many=True).data})

    master_item, err = master_pricing.resolve_master_item(request.data.get("master_item_name"), business)
    if err:
        return Response({"master_item_name": [err]}, status=status.HTTP_400_BAD_REQUEST)
    quantity = request.data.get("quantity") or 1
    obj, created = MasterItemComponent.objects.get_or_create(
        parent=parent, master_item=master_item, defaults={"quantity": quantity},
    )
    if not created:
        obj.quantity = quantity
        obj.save()
    return Response(
        MasterItemComponentSerializer(obj).data,
        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
    )


@api_view(["PATCH", "DELETE"])
def master_item_component_detail(request, business_id, item_id, pk):
    business = get_authorized_business(request, business_id)
    try:
        obj = MasterItemComponent.objects.get(pk=pk, parent__item_id=item_id, parent__business=business)
    except MasterItemComponent.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "DELETE":
        obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    if "quantity" in request.data:
        obj.quantity = request.data["quantity"]
        obj.save()
    return Response(MasterItemComponentSerializer(obj).data)


@api_view(["GET"])
def unlinked_skus(request, business_id):
    """SKUs available to link to a parent.

    Two sources, merged:
      1. FinalPrice rows that have no parent yet (priced but unlinked).
      2. SKUs seen in the orders table that have no linked FinalPrice entry —
         i.e. brand-new SKUs that were never priced/linked ("new" SKUs).

    Each result carries `order_count` (how many orders reference the SKU) and
    `has_price` (whether a FinalPrice row already exists). Response shape stays
    backward compatible ({"results": [{sku_id, item_price, final_price, ...}]}).
    """
    business = get_authorized_business(request, business_id)
    q = request.GET.get("q", "").strip().lower()
    # A SKU the owner has said will never have a parent still has a FinalPrice
    # row; it just stops cluttering the pile. ?opted_out=1 lists exactly those,
    # so the decision is reviewable and reversible rather than a black hole.
    only_opted_out = request.GET.get("opted_out") == "1"

    opted_out_keys = {
        _sku_key(sku) for sku in
        FinalPrice.objects.filter(business=business, parent_opt_out=True)
        .values_list("sku_id", flat=True)
    }

    # Compared on the canonical key, not the raw string: a SKU stored as
    # "BRASS_WOODEN_x" is the same SKU as an order's "brass_wooden_x", and
    # matching case-sensitively left a freshly-linked SKU showing here forever.
    linked = {
        _sku_key(sku) for sku in
        FinalPrice.objects
        .filter(business=business, parent__isnull=False)
        .values_list("sku_id", flat=True)
    }

    results = {}

    # 1) Priced FinalPrice rows not yet attached to a parent.
    for row in (
        FinalPrice.objects
        .filter(business=business, parent__isnull=True)
        .values("id", "sku_id", "item_price", "final_price")
    ):
        results[_sku_key(row["sku_id"])] = {
            "id": row["id"],                 # stable row id — safe to key a UI row on
            "sku_id": row["sku_id"],         # the stored spelling
            "item_price": row["item_price"],
            "final_price": row["final_price"],
            "has_price": True,
            "order_count": 0,
        }

    # 2) SKUs from the orders table with no linked entry — the "new" SKUs.
    order_counts = (
        Order.objects
        .filter(business=business)
        .exclude(sku__isnull=True)
        .exclude(sku="")
        .values("sku")
        .annotate(n=Count("sku"))
    )
    for row in order_counts:
        sku = row["sku"]
        key = _sku_key(sku)
        if key in linked:
            continue
        if key in results:
            # Same SKU, possibly a different casing in the orders table — add the
            # order count to the existing entry instead of listing it twice.
            results[key]["order_count"] += row["n"]
        else:
            results[key] = {
                "id": None,                  # not priced yet, so no row id exists
                "sku_id": sku,
                "item_price": None,
                "final_price": None,
                "has_price": False,
                "order_count": row["n"],
            }

    tagged = [
        {**r, "opt_out": _sku_key(r["sku_id"]) in opted_out_keys}
        for r in results.values()
    ]
    hidden_count = sum(1 for r in tagged if r["opt_out"])
    out = [r for r in tagged if r["opt_out"] == only_opted_out]
    if q:
        out = [r for r in out if q in r["sku_id"].lower()]
    # Most-ordered first, then alphabetical — surfaces the SKUs that matter most.
    out.sort(key=lambda r: (-r["order_count"], r["sku_id"]))
    return Response({
        "results": out,
        "count": len(out),
        # Always reported, whichever list was asked for, so the panel can offer
        # "show N hidden" without a second round trip.
        "hidden_count": hidden_count,
    })


@api_view(["POST"])
def link_sku_to_parent(request, business_id):
    """Link a single SKU to a parent, creating the FinalPrice row if it does not
    exist yet (e.g. a SKU that only appears in the orders table). The child
    inherits the parent's current pricing. Used by the drag-and-drop UI.

    Body: {"sku_id": "...", "parent_id": "..."}
    """
    business = get_authorized_business(request, business_id)
    sku_id = (request.data.get("sku_id") or "").strip()
    parent_id = (request.data.get("parent_id") or "").strip()

    if not sku_id:
        return Response({"error": "sku_id is required."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        parent = ParentItemPrice.objects.get(item_id=parent_id, business=business)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    result = _bulk_link_skus_to_parent(business=business, parent=parent, sku_ids=[sku_id])
    if result["failed"]:
        return Response({
            "error": "SKU belongs to another business and cannot be linked here.",
            "sku_id": sku_id,
            "parent_id": parent.item_id,
        }, status=status.HTTP_409_CONFLICT)

    return Response({
        "message": f"{sku_id} linked to {parent.item_id}",
        "sku_id": sku_id,
        "parent_id": parent.item_id,
        "created": result["created"] > 0,
    }, status=status.HTTP_200_OK)


@api_view(["POST"])
def create_parent_from_sku(request, business_id):
    """Create a brand-new parent group *from* an existing child/unlinked SKU and
    link that SKU to it in one atomic step.

    The new parent inherits its pricing from the SKU's existing FinalPrice row
    (if any) unless overridden in the request body. Used by the "New parent from
    this SKU" action in the pricing UI.

    Body: {"sku_id": "...", "parent_id": "..." (optional, defaults to sku_id),
           "item_price", "tax_percent", "packaging_cost", "final_price" (all optional)}
    """
    business = get_authorized_business(request, business_id)
    sku_id = (request.data.get("sku_id") or "").strip()
    parent_id = (request.data.get("parent_id") or sku_id).strip()

    if not sku_id:
        return Response({"error": "sku_id is required."}, status=status.HTTP_400_BAD_REQUEST)
    if not parent_id:
        return Response({"error": "parent_id is required."}, status=status.HTTP_400_BAD_REQUEST)
    if ParentItemPrice.objects.filter(business=business, item_id=parent_id).exists():
        return Response(
            {"error": f"A parent named '{parent_id}' already exists."},
            status=status.HTTP_409_CONFLICT,
        )

    image_error = parent_image_error(request.data)
    if image_error:
        return Response({"error": image_error, "image_url": [image_error]}, status=status.HTTP_400_BAD_REQUEST)

    existing = FinalPrice.objects.filter(business=business, sku_id=sku_id).first()

    def pick(key, default):
        v = request.data.get(key)
        return v if v not in (None, "") else default

    item_price = pick("item_price", existing.item_price if existing else 0)
    tax_percent = pick("tax_percent", (existing.tax_percent if existing else 0) or 0)
    packaging_cost = pick("packaging_cost", (existing.packaging_cost if existing else 0) or 0)
    final_price = pick("final_price", None)
    if final_price in (None, ""):
        ip = Decimal(str(item_price or 0))
        tax = Decimal(str(tax_percent or 0)) / 100
        pkg = Decimal(str(packaging_cost or 0))
        final_price = str((ip + ip * tax + pkg).quantize(Decimal("0.01")))

    with transaction.atomic():
        parent = ParentItemPrice.objects.create(
            business=business,
            item_id=parent_id,
            item_price=item_price or 0,
            tax_percent=tax_percent or 0,
            packaging_cost=packaging_cost or 0,
            final_price=final_price,
            image_url=str(request.data.get("image_url") or "").strip() or None,
        )
        _bulk_link_skus_to_parent(business=business, parent=parent, sku_ids=[sku_id])

    return Response(ParentItemPriceSerializer(parent).data, status=status.HTTP_201_CREATED)


def _history_entry_at(entries, on_date):
    """The price-history entry in effect on `on_date` — an order's date.

    `entries` are tuples sorted by date with the effective_from date first.
    Returns the last entry dated on or before `on_date`; for an order older
    than every entry, the EARLIEST entry rather than None.

    That fallback is the point. Returning None sent the caller to the parent's
    *current* price, so an order from before the first recorded change was
    costed at the newest price — raise a price today and last month's orders
    were silently recosted at it. The earliest entry is the closest thing on
    record to what the price was then (and since price changes now record the
    price they replace — see pricing_history — it is usually exactly that).

    None when the order date is unknown or there is no history at all: the
    caller then uses the current price, as before.
    """
    if not entries or on_date is None:
        return None
    on_date = master_pricing.order_day(on_date)
    chosen = None
    for entry in entries:
        if entry[0] <= on_date:
            chosen = entry
        else:
            break
    return chosen or entries[0]


def _sku_key(sku_id):
    """
    Canonical form used whenever two SKU ids are compared in Python.

    The database compares sku_id case-insensitively (the schema uses
    utf8mb4_unicode_ci), so "Foo" and "foo" are the *same* SKU as far as the
    unique key on (business, sku_id) is concerned. Python's `==`/`in` are
    case-sensitive, and that mismatch caused two real bugs: a linked SKU kept
    appearing in the unlinked list, and linking one whose casing differed from
    the stored row tried to insert a duplicate. Comparing on this key keeps the
    application's idea of identity the same as the database's.
    """
    return (sku_id or "").strip().casefold()


def meesho_sku(sku_id, variation=""):
    """
    A SKU as Meesho's inventory spells it, back to ours. For many listings
    Meesho glues the variation onto the SKU — "long-carving-lota-001Free Size"
    for our "long-carving-lota-001" (variation "Free Size") — so the variation
    is taken off the end when it's there.
    """
    sku, variation = (sku_id or "").strip(), (variation or "").strip()
    if variation and len(sku) > len(variation) and sku.casefold().endswith(variation.casefold()):
        return sku[: -len(variation)].strip()
    return sku


class _SkuMap(dict):
    """
    A dict keyed by SKU id that matches keys the way the database does.

    Orders and pricing rows don't always agree on the casing of a SKU — Meesho's
    exports have changed spelling over time, and the DB's case-insensitive
    collation happily treats them as one SKU. Plain dicts don't, so a lookup of
    the order's spelling against a map keyed on the pricing row's spelling
    missed, and the order was costed at zero. Keying through _sku_key() makes the
    lookup agree with the database.

    Note keys()/items() yield the canonical (case-folded) form, so use the value
    from the database when a SKU needs to be displayed.
    """

    def __init__(self, source=()):
        super().__init__()
        pairs = source.items() if isinstance(source, dict) else source
        for k, v in pairs:
            self[k] = v

    def __setitem__(self, key, value):
        super().__setitem__(_sku_key(key), value)

    def __getitem__(self, key):
        return super().__getitem__(_sku_key(key))

    def __contains__(self, key):
        return super().__contains__(_sku_key(key))

    def get(self, key, default=None):
        return super().get(_sku_key(key), default)

    def setdefault(self, key, default=None):
        return super().setdefault(_sku_key(key), default)

    def pop(self, key, *args):
        return super().pop(_sku_key(key), *args)


def _normalize_sku_ids(raw_sku_ids):
    """Trim, drop blanks, and de-duplicate case-insensitively (first spelling wins)."""
    seen = set()
    out = []
    for sku in raw_sku_ids or []:
        s = (sku or "").strip()
        k = _sku_key(s)
        if not s or k in seen:
            continue
        seen.add(k)
        out.append(s)
    return out


def _bulk_link_skus_to_parent(*, business, parent, sku_ids):
    """Fast in-memory planning + bulk DB writes for linking SKUs to a parent."""
    sku_ids = _normalize_sku_ids(sku_ids)
    if not sku_ids:
        return {"requested": 0, "linked": 0, "created": 0, "updated": 0, "failed": 0, "failed_skus": []}

    # sku_id is unique per-business now, so a SKU existing in another business
    # is not a conflict — we only look at this business's rows.
    conflicts = []
    # Keyed on the canonical form: the DB lookup below is case-insensitive, so
    # keying on the stored spelling would miss a row that differs only in case
    # and then try to insert a duplicate.
    existing_business_rows = {
        _sku_key(row.sku_id): row
        for row in FinalPrice.objects.filter(business=business, sku_id__in=sku_ids)
    }

    to_create_ids = [sku for sku in sku_ids if _sku_key(sku) not in existing_business_rows]
    to_update = [
        existing_business_rows[_sku_key(sku)]
        for sku in sku_ids if _sku_key(sku) in existing_business_rows
    ]

    for row in to_update:
        row.parent = parent
        row.item_price = parent.item_price
        row.tax_percent = parent.tax_percent
        row.packaging_cost = parent.packaging_cost
        row.final_price = parent.final_price
        row.buffer_amount = parent.buffer_amount

    created = 0
    updated = 0
    with transaction.atomic():
        if to_update:
            FinalPrice.objects.bulk_update(
                to_update,
                ["parent", "item_price", "tax_percent", "packaging_cost", "final_price", "buffer_amount"],
                batch_size=500,
            )
            updated = len(to_update)

        if to_create_ids:
            to_create = [
                FinalPrice(
                    sku_id=sku,
                    business=business,
                    parent=parent,
                    item_price=parent.item_price,
                    tax_percent=parent.tax_percent,
                    packaging_cost=parent.packaging_cost,
                    final_price=parent.final_price,
                    buffer_amount=parent.buffer_amount,
                )
                for sku in to_create_ids
            ]
            try:
                FinalPrice.objects.bulk_create(to_create, batch_size=500)
                created = len(to_create)
            except IntegrityError:
                # Graceful fallback for race/conflict edges.
                for obj in to_create:
                    try:
                        FinalPrice.objects.create(
                            sku_id=obj.sku_id,
                            business=business,
                            parent=parent,
                            item_price=parent.item_price,
                            tax_percent=parent.tax_percent,
                            packaging_cost=parent.packaging_cost,
                            final_price=parent.final_price,
                            buffer_amount=parent.buffer_amount,
                        )
                        created += 1
                    except IntegrityError:
                        conflicts.append(obj.sku_id)

    linked = created + updated
    if linked:
        # The same SKUs under the parent of the same name in every business sharing pricing.
        from . import pricing_sync
        transaction.on_commit(lambda: pricing_sync.align_group(business, sku_ids))
    return {
        "requested": len(sku_ids),
        "linked": linked,
        "created": created,
        "updated": updated,
        "failed": len(conflicts),
        "failed_skus": sorted(set(conflicts)),
    }


def _approve_listing(*, business, listing, reviewer, comment=""):
    """
    Approve one TaskListing: join the pricing catalogue (inheriting the
    task's parent SKU if it has one, same as _bulk_link_skus_to_parent) and
    pay reward_amount. Shared by the single-SKU review endpoint (still used
    by Legacy Listings) and the batch-approve endpoint (Bulk Listing's "approve
    once" path) so the crediting logic exists in exactly one place.

    Returns (catalog_sku_created, parent_linked, credited) — same shape
    task_listing_review already returned, now just callable per-listing from
    a loop.
    """
    now = timezone.now()
    listing.review_comment = comment
    listing.reviewed_by = reviewer
    listing.reviewed_at = now
    listing.status = TaskListing.STATUS_APPROVED
    credited = None
    catalog_created = False
    parent_linked = False

    with transaction.atomic():
        if listing.added_to_catalog_at is None:
            if listing.task.parent_sku_id:
                result = _bulk_link_skus_to_parent(
                    business=business, parent=listing.task.parent_sku, sku_ids=[listing.sku_id],
                )
                catalog_created = bool(result.get("created"))
                parent_linked = result.get("failed", 0) == 0
            else:
                catalog_sku, catalog_created = FinalPrice.objects.get_or_create(
                    business=business, sku_id=listing.sku_id,
                    defaults={"tax_percent": int(listing.tax_percent) if listing.tax_percent is not None else None},
                )
                if not catalog_created and catalog_sku.tax_percent is None and listing.tax_percent is not None:
                    catalog_sku.tax_percent = int(listing.tax_percent)
                    catalog_sku.save(update_fields=["tax_percent"])
            listing.added_to_catalog_at = now

        if listing.reward_credited_at is None:
            listing.reward_amount = listing.task.reward_amount
            entry = _credit(listing.task, WalletEntry.KIND_LISTING, listing.reward_amount,
                            reviewer, listing.created_by,
                            note=f"{listing.sku_id} ({listing.task.platform})", listing=listing)
            if entry:
                listing.reward_credited_at = now
                credited = float(entry.amount)

        listing.save()

    return catalog_created, parent_linked, credited


def _reject_listing(*, listing, reviewer, comment=""):
    listing.review_comment = comment
    listing.reviewed_by = reviewer
    listing.reviewed_at = timezone.now()
    listing.status = TaskListing.STATUS_REJECTED
    listing.save()


# ══════════════════════════════════════════════════════════════════════════════
# Products — the Team Tasks redesign's central object. See Product's own
# docstring in models.py. Reuses _bulk_link_skus_to_parent above for the
# actual "SKU joins this product's catalogue" mechanics; the only new thing
# here is making that trigger when a batch is linked to a product, instead of
# only from task_listing_review's existing parent_sku check.
# ══════════════════════════════════════════════════════════════════════════════

@api_view(["GET", "POST"])
def products_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        search = request.GET.get("search", "").strip()
        qs = Product.objects.filter(business=business).select_related("parent_sku", "created_by")
        if search:
            qs = qs.filter(
                DQ(name__icontains=search) | DQ(parent_sku__item_id__icontains=search)
            )
        products = list(qs)
        data = ProductSerializer(products, many=True, context={"request": request, "business_id": business_id}).data
        return Response({"results": data, "total": len(data)})

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can create products."}, status=status.HTTP_403_FORBIDDEN)

    payload = request.data if isinstance(request.data, dict) else {}
    name = str(payload.get("name") or "").strip()
    if not name:
        return Response({"error": "Give the product a name."}, status=status.HTTP_400_BAD_REQUEST)

    parent_item_id = str(payload.get("parent_sku_item_id") or "").strip()
    parent_name = str(payload.get("parent_sku_name") or "").strip()
    if not parent_item_id and not parent_name:
        return Response({"error": "Pick an existing parent SKU or name a new one."},
                        status=status.HTTP_400_BAD_REQUEST)

    if parent_item_id:
        try:
            parent = ParentItemPrice.objects.get(business=business, item_id=parent_item_id)
        except ParentItemPrice.DoesNotExist:
            return Response({"error": f"No parent SKU '{parent_item_id}' in this business."},
                            status=status.HTTP_400_BAD_REQUEST)
        if Product.objects.filter(parent_sku=parent).exists():
            return Response({"error": f"'{parent_item_id}' is already linked to another product."},
                            status=status.HTTP_400_BAD_REQUEST)
    else:
        if ParentItemPrice.objects.filter(business=business, item_id=parent_name).exists():
            return Response({"error": f"'{parent_name}' already exists — pick it instead of naming a new one."},
                            status=status.HTTP_400_BAD_REQUEST)
        parent = ParentItemPrice.objects.create(business=business, item_id=parent_name)

    product = Product.objects.create(
        business=business, name=name, parent_sku=parent,
        size=str(payload.get("size") or ""), weight=str(payload.get("weight") or ""),
        hsn_code=str(payload.get("hsn_code") or ""), drive_link=str(payload.get("drive_link") or ""),
        description=str(payload.get("description") or ""), created_by=request.user,
    )
    return Response(
        ProductSerializer(product, context={"request": request, "business_id": business_id}).data,
        status=status.HTTP_201_CREATED,
    )


@api_view(["GET", "PUT", "DELETE"])
def product_detail(request, business_id, pk):
    business = get_authorized_business(request, business_id)
    try:
        product = Product.objects.select_related("parent_sku").get(pk=pk, business=business)
    except Product.DoesNotExist:
        return Response({"error": "Not found"}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "GET":
        return Response(ProductSerializer(product, context={"request": request, "business_id": business_id}).data)

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit products."}, status=status.HTTP_403_FORBIDDEN)

    if request.method == "DELETE":
        product.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    payload = request.data if isinstance(request.data, dict) else {}
    for field in ("name", "size", "weight", "hsn_code", "drive_link", "description"):
        if field in payload:
            setattr(product, field, payload[field])
    product.save()
    return Response(ProductSerializer(product, context={"request": request, "business_id": business_id}).data)


@api_view(["GET"])
def product_listings(request, business_id, pk):
    """
    Every SKU that belongs to this product — the review queue on the Product
    detail page. Membership is "the listing's task is linked to this
    product's parent SKU", the same field product_link_batch sets and
    task_listing_review already reads, so a SKU shows up here the instant
    it's linkable, whether or not it's been approved yet.
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)
    try:
        product = Product.objects.get(pk=pk, business=business)
    except Product.DoesNotExist:
        return Response({"error": "Product not found"}, status=status.HTTP_404_NOT_FOUND)

    qs = TaskListing.objects.filter(
        business=business, task__parent_sku_id=product.parent_sku_id,
    ).select_related("task", "created_by", "reviewed_by").order_by("-created_at")
    if not admin:
        qs = qs.filter(created_by=request.user)

    rows = list(qs)
    return Response({
        "results": TaskListingSerializer(rows, many=True, context={"request": request}).data,
        "total": len(rows),
    })


@api_view(["GET"])
def legacy_listings(request, business_id):
    """
    Listing SKUs not tied to any product — almost always ones added the old
    way, before Bulk Listing became the only path in. Kept reachable here so
    nothing already in the pipeline (pending, or long since approved) becomes
    invisible just because the page reorganised around Product.

    Excludes anything with a `batch` even if that batch isn't linked to a
    product yet — those belong to the batch-level "Approve batch" flow on the
    Product page (see bulk_listing_batch_approve), not per-SKU review here.
    Without this, a freshly generated, not-yet-linked batch would show up
    with its own per-SKU Approve/Reject, defeating the point of batch-level
    approval.
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    qs = TaskListing.objects.filter(
        business=business, task__task_type=WorkerTask.TYPE_LISTING, task__parent_sku_id__isnull=True,
        batch__isnull=True,
    ).select_related("task", "created_by", "reviewed_by").order_by("-created_at")
    if not admin:
        qs = qs.filter(created_by=request.user)

    rows = list(qs[:500])
    return Response({
        "results": TaskListingSerializer(rows, many=True, context={"request": request}).data,
        "total": len(rows),
    })


@api_view(["POST"])
def bulk_link_skus_to_parent(request, business_id):
    """Bulk-link many SKUs to a parent in one fast request.

    Body:
      {
        "parent_id": "PARENT_1",
        "sku_ids": ["SKU1", "SKU2", ...]
      }
    """
    business = get_authorized_business(request, business_id)
    parent_id = (request.data.get("parent_id") or "").strip()
    sku_ids = request.data.get("sku_ids") or []

    if not parent_id:
        return Response({"error": "parent_id is required."}, status=status.HTTP_400_BAD_REQUEST)
    if not isinstance(sku_ids, list):
        return Response({"error": "sku_ids must be a list."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        parent = ParentItemPrice.objects.get(item_id=parent_id, business=business)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    result = _bulk_link_skus_to_parent(business=business, parent=parent, sku_ids=sku_ids)
    return Response({
        "message": f"Linked {result['linked']} SKU(s) to {parent_id}",
        "parent_id": parent_id,
        **result,
    }, status=status.HTTP_200_OK)


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_final_price(request, business_id):
    """
    Upload an Excel or CSV sheet to upsert FinalPrice rows.
    Expected columns: sku_id, item_price, tax_percent, packaging_cost, final_price
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        if file.name.lower().endswith((".xlsx", ".xls")):
            df = pd.read_excel(file)
        else:
            df = pd.read_csv(file)
    except Exception as e:
        return Response({"error": f"Could not read file: {e}"}, status=status.HTTP_400_BAD_REQUEST)

    df.columns = [str(c).strip().lower().replace(" ", "_") for c in df.columns]
    if "sku_id" not in df.columns:
        return Response(
            {"error": "Missing required column: sku_id"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    created = updated = skipped = 0
    # Rows are matched by product + variation, as the Meesho sync matches them
    # (meesho_stock_sheet.rb): a sheet's SERIAL NO is only its row number in
    # that export, so matching on it would write one product over another.
    existing = {(r.product_id, r.variation_id): r for r in MeeshoInventory.objects.filter(business=business)}
    serials = set(MeeshoInventory.objects.filter(business=business).values_list("serial_no", flat=True))
    next_serial = max(serials, default=0) + 1
    with transaction.atomic():
        for _, row in df.iterrows():
            pk = safe_str(row.get("sku_id"))
            if not pk:
                skipped += 1
                continue
            defaults = {}
            for col in ("item_price", "packaging_cost", "final_price", "tax_percent"):
                if col in df.columns:
                    if col == "tax_percent":
                        defaults[col] = safe_int(row.get(col))
                    else:
                        defaults[col] = safe_decimal(row.get(col))
            _, was_created = FinalPrice.objects.update_or_create(
                business=business, sku_id=pk, defaults=defaults
            )
            if was_created:
                created += 1
            else:
                updated += 1

    return Response(
        {"success": True, "created": created, "updated": updated, "skipped": skipped},
        status=status.HTTP_201_CREATED,
    )


@api_view(["GET"])
def download_final_price(request, business_id):
    """
    Download all SKU pricing rows as an Excel sheet, plus a read-only "Price
    History" sheet of every dated price change their parents have had.

    The "SKU Pricing" sheet's column headers normalize (lower-cased, spaces ->
    underscores) to exactly the columns `upload_final_price` expects, so a
    downloaded file can be edited and re-uploaded as-is. An empty DB yields a
    header-only template.
    """
    from io import BytesIO
    from django.http import HttpResponse
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment

    business = get_authorized_business(request, business_id)
    qs = FinalPrice.objects.filter(business=business).select_related("parent").order_by("sku_id")
    history = (
        ParentPriceHistory.objects.filter(business=business)
        .select_related("parent")
        .order_by("parent__item_id", "effective_from")
    )

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "SKU Pricing"

    headers = ["SKU ID", "Item Price", "Tax Percent", "Packaging Cost", "Final Price", "Parent ID"]
    ws.append(headers)

    header_fill = PatternFill("solid", fgColor="4F46E5")
    header_font = Font(bold=True, color="FFFFFF")

    def style_header(sheet):
        for cell in sheet[1]:
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center")
        sheet.freeze_panes = "A2"

    for fp in qs:
        ws.append([
            fp.sku_id,
            fp.item_price,
            fp.tax_percent,
            fp.packaging_cost,
            fp.final_price,
            # export the parent's item_id (not the surrogate id) so the file
            # round-trips on import.
            fp.parent.item_id if fp.parent_id else None,
        ])

    col_widths = [30, 14, 14, 16, 14, 20]
    for i, w in enumerate(col_widths, 1):
        ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    style_header(ws)

    ws_h = wb.create_sheet("Price History")
    ws_h.append(["Parent ID", "Effective From", "Item Price", "Tax Percent", "Packaging Cost", "Final Price", "Notes"])
    for h in history:
        ws_h.append([
            h.parent.item_id, h.effective_from, h.item_price, h.tax_percent, h.packaging_cost, h.final_price, h.notes,
        ])
    for i, w in enumerate([30, 16, 14, 14, 16, 14, 30], 1):
        ws_h.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    style_header(ws_h)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    response = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = 'attachment; filename="sku_pricing.xlsx"'
    return response


@api_view(["GET"])
def download_pricing_workbook(request, business_id):
    """
    Download parents AND child SKUs together in a single Excel workbook.

    Three sheets:
      - "Parents":       Item ID, Item Price, Tax Percent, Packaging Cost, Final Price
      - "SKUs":           SKU ID, Item Price, Tax Percent, Packaging Cost, Final Price, Parent ID
      - "Price History":  Parent ID, Effective From, Item Price, Tax Percent, Packaging Cost,
                          Final Price, Notes — every dated price change a parent has ever had
                          (see pricing_history.py / signals.py for how these entries get written),
                          read-only (not re-imported by upload_pricing_workbook).

    "Parents"/"SKUs" column headers normalize to the columns `upload_pricing_workbook`
    expects, so a downloaded file can be edited and re-uploaded as-is. Empty tables
    yield header-only sheets (a blank template).
    """
    from io import BytesIO
    from django.http import HttpResponse
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment

    business = get_authorized_business(request, business_id)
    parents = ParentItemPrice.objects.filter(business=business).order_by("item_id")
    skus = FinalPrice.objects.filter(business=business).select_related("parent").order_by("sku_id")
    history = (
        ParentPriceHistory.objects.filter(business=business)
        .select_related("parent")
        .order_by("parent__item_id", "effective_from")
    )

    header_fill = PatternFill("solid", fgColor="4F46E5")
    header_font = Font(bold=True, color="FFFFFF")

    def style_header(ws):
        for cell in ws[1]:
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center")
        ws.freeze_panes = "A2"

    wb = openpyxl.Workbook()

    ws_p = wb.active
    ws_p.title = "Parents"
    ws_p.append(["Item ID", "Item Price", "Tax Percent", "Packaging Cost", "Final Price"])
    for p in parents:
        ws_p.append([p.item_id, p.item_price, p.tax_percent, p.packaging_cost, p.final_price])
    for i, w in enumerate([30, 14, 14, 16, 14], 1):
        ws_p.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    style_header(ws_p)

    ws_s = wb.create_sheet("SKUs")
    ws_s.append(["SKU ID", "Item Price", "Tax Percent", "Packaging Cost", "Final Price", "Parent ID"])
    for s in skus:
        # export the parent's item_id (not the surrogate id) so the file
        # round-trips on import.
        parent_item = s.parent.item_id if s.parent_id else None
        ws_s.append([s.sku_id, s.item_price, s.tax_percent, s.packaging_cost, s.final_price, parent_item])
    for i, w in enumerate([30, 14, 14, 16, 14, 20], 1):
        ws_s.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    style_header(ws_s)

    ws_h = wb.create_sheet("Price History")
    ws_h.append(["Parent ID", "Effective From", "Item Price", "Tax Percent", "Packaging Cost", "Final Price", "Notes"])
    for h in history:
        ws_h.append([
            h.parent.item_id, h.effective_from, h.item_price, h.tax_percent, h.packaging_cost, h.final_price, h.notes,
        ])
    for i, w in enumerate([30, 16, 14, 14, 16, 14, 30], 1):
        ws_h.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    style_header(ws_h)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    response = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = 'attachment; filename="pricing_parents_and_skus.xlsx"'
    return response


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_pricing_workbook(request, business_id):
    """
    Upload the combined workbook to upsert parents AND child SKUs in one go.

    Sheets are identified by their columns, not their names: a sheet with an
    `item_id` column is treated as parents; a sheet with a `sku_id` column as
    SKUs. Parents are upserted first so SKUs can link to them via `parent_id`.
    A single-sheet .csv is also accepted and routed the same way.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    def normalize(df):
        df.columns = [str(c).strip().lower().replace(" ", "_") for c in df.columns]
        return df

    try:
        if file.name.lower().endswith(".csv"):
            sheets = {"sheet1": pd.read_csv(file)}
        else:
            sheets = pd.read_excel(file, sheet_name=None)  # dict of all sheets
    except Exception as e:
        return Response({"error": f"Could not read file: {e}"}, status=status.HTTP_400_BAD_REQUEST)

    sheets = {name: normalize(df) for name, df in sheets.items()}
    parent_sheets = [df for df in sheets.values() if "item_id" in df.columns]
    sku_sheets = [df for df in sheets.values() if "sku_id" in df.columns]

    if not parent_sheets and not sku_sheets:
        return Response(
            {"error": "No recognizable sheet found. Expected a column named 'item_id' (parents) or 'sku_id' (SKUs)."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    p_created = p_updated = s_created = s_updated = skipped = unlinked = 0

    with transaction.atomic():
        # Parents first, so SKUs can resolve parent_id against them.
        for df in parent_sheets:
            for _, row in df.iterrows():
                pk = safe_str(row.get("item_id"))
                if not pk:
                    skipped += 1
                    continue
                defaults = {}
                for col in ("item_price", "packaging_cost", "final_price", "tax_percent"):
                    if col in df.columns:
                        defaults[col] = safe_int(row.get(col)) if col == "tax_percent" else safe_decimal(row.get(col))
                _, created = ParentItemPrice.objects.update_or_create(
                    business=business, item_id=pk, defaults=defaults
                )
                p_created += 1 if created else 0
                p_updated += 0 if created else 1

        # Then SKUs, linking to parents by parent_id where possible.
        for df in sku_sheets:
            for _, row in df.iterrows():
                pk = safe_str(row.get("sku_id"))
                if not pk:
                    skipped += 1
                    continue
                defaults = {}
                for col in ("item_price", "packaging_cost", "final_price", "tax_percent"):
                    if col in df.columns:
                        defaults[col] = safe_int(row.get(col)) if col == "tax_percent" else safe_decimal(row.get(col))
                if "parent_id" in df.columns:
                    parent_id = safe_str(row.get("parent_id"))
                    if parent_id:
                        parent = ParentItemPrice.objects.filter(business=business, item_id=parent_id).first()
                        if parent:
                            defaults["parent"] = parent
                        else:
                            unlinked += 1  # parent_id given but no matching parent
                    else:
                        defaults["parent"] = None
                _, created = FinalPrice.objects.update_or_create(
                    business=business, sku_id=pk, defaults=defaults
                )
                s_created += 1 if created else 0
                s_updated += 0 if created else 1

    return Response(
        {
            "success": True,
            "parents_created": p_created,
            "parents_updated": p_updated,
            "skus_created": s_created,
            "skus_updated": s_updated,
            "skipped": skipped,
            "unlinked_parent_refs": unlinked,
        },
        status=status.HTTP_201_CREATED,
    )


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_orders_csv(request, business_id):
    """
    Upload Orders CSV file and create/update Order records.
    """
    business = get_authorized_business(request, business_id)

    file = request.FILES.get("file")

    if not file:
        return Response(
            {"error": "No file provided"},
            status=status.HTTP_400_BAD_REQUEST
        )

    try:
        df = pd.read_csv(file)
    except Exception as e:
        return Response(
            {"error": f"Unable to read CSV: {str(e)}"},
            status=status.HTTP_400_BAD_REQUEST
        )

    # Clean column names
    df.columns = [col.strip() for col in df.columns]

    created = 0
    updated = 0

    with transaction.atomic():
        for _, row in df.iterrows():

            sub_order_no = str(row.get("Sub Order No", "")).strip()

            if not sub_order_no:
                continue

            defaults = {
                "reason_for_credit_entry": str(
                    row.get("Reason for Credit Entry", "")
                ).strip(),
                "catalog_id": int(row.get("Catalog ID"))
                if pd.notna(row.get("Catalog ID"))
                else None,
                "order_date": pd.to_datetime(
                    row.get("Order Date")
                ).date()
                if pd.notna(row.get("Order Date"))
                else None,
                "order_source": str(
                    row.get("Order source", "")
                ).strip(),
                "customer_state": str(
                    row.get("Customer State", "")
                ).strip(),
                "product_name": str(
                    row.get("Product Name", "")
                ).strip(),
                "sku": str(
                    row.get("SKU", "")
                ).strip(),
                "size": str(
                    row.get("Size", "")
                ).strip(),
                "quantity": int(row.get("Quantity", 0))
                if pd.notna(row.get("Quantity"))
                else 0,
                "supplier_listed_price": row.get(
                    "Supplier Listed Price (Incl. GST + Commission)",
                    0
                ),
                "supplier_discounted_price": row.get(
                    "Supplier Discounted Price (Incl GST and Commision)",
                    0
                ),
                "packet_id": str(
                    row.get("Packet Id", "")
                ).strip(),
            }

            # Composite lookup: (sub_order_no, status, order_date).
            # A new status change on the same order creates a new row so that
            # the full lifecycle history is preserved.
            lookup_status     = defaults.pop("reason_for_credit_entry")
            lookup_order_date = defaults.pop("order_date")
            _, was_created = Order.objects.update_or_create(
                business=business,
                sub_order_no=sub_order_no,
                reason_for_credit_entry=lookup_status,
                order_date=lookup_order_date,
                defaults=defaults,
            )

            if was_created:
                created += 1
            else:
                updated += 1

    subs = df["Sub Order No"].astype(str).str.strip().tolist() if "Sub Order No" in df.columns else []
    return Response(
        {
            "success": True,
            "created": created,
            "updated": updated,
            "total_rows": len(df),
            # What this sheet says about the parcels we scanned and dispatched.
            "scan_check": _scan_ship_check(business, subs),
        },
        status=status.HTTP_201_CREATED,
    )


# ── Full Orders (Order model) ─────────────────────────────────────────────────

@api_view(["GET"])
def full_orders_list(request, business_id):
    """
    Paginated list of orders — one row per sub-order, at its current status
    (Order.latest_per_order) — with date/status/sku/state/search/month filters.
    Each row carries the statuses it went through ("history") when there was
    more than one, oldest first.
    """
    business = get_authorized_business(request, business_id)
    page      = int(request.GET.get("page", 1))
    page_size = int(request.GET.get("page_size", 50))
    status_filter = request.GET.get("status", "")
    sku_filter    = request.GET.get("sku", "")
    state_filter  = request.GET.get("state", "")
    search        = request.GET.get("search", "")
    month         = request.GET.get("month", "")   # YYYY-MM
    date_from     = request.GET.get("date_from", "")
    date_to       = request.GET.get("date_to", "")

    # month shortcut overrides explicit date_from/date_to
    if month:
        try:
            y, m = int(month[:4]), int(month[5:7])
            import calendar
            last_day = calendar.monthrange(y, m)[1]
            date_from = f"{y:04d}-{m:02d}-01"
            date_to   = f"{y:04d}-{m:02d}-{last_day:02d}"
        except (ValueError, IndexError):
            pass

    qs = Order.latest_per_order(base_qs=Order.objects.filter(business=business))
    if status_filter:
        qs = qs.filter(reason_for_credit_entry__iexact=status_filter)
    if sku_filter:
        qs = qs.filter(sku__icontains=sku_filter)
    if state_filter:
        qs = qs.filter(customer_state__iexact=state_filter)
    if search:
        qs = qs.filter(
            DQ(sub_order_no__icontains=search) |
            DQ(product_name__icontains=search) |
            DQ(sku__icontains=search)
        )
    if date_from:
        qs = qs.filter(order_date__gte=date_from)
    if date_to:
        qs = qs.filter(order_date__lte=date_to)

    total = qs.count()
    start = (page - 1) * page_size
    items = list(qs.order_by("-order_date", "-id")[start: start + page_size])
    history = {}
    for sub, st in (Order.objects.filter(business=business, sub_order_no__in=[o.sub_order_no for o in items])
                    .order_by("order_date", "created_at", "id").values_list("sub_order_no", "reason_for_credit_entry")):
        h = history.setdefault(sub, [])
        if not h or h[-1] != st:
            h.append(st)
    results = OrderSerializer(items, many=True).data
    for r in results:
        h = history.get(r["sub_order_no"], [])
        r["history"] = h if len(h) > 1 else []
    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "results": results,
    })


@api_view(["GET"])
def full_orders_analytics(request, business_id):
    """Aggregate stats for Order model — drives the Orders tab summary cards."""
    business = get_authorized_business(request, business_id)
    date_from     = request.GET.get("date_from", "")
    date_to       = request.GET.get("date_to", "")
    status_filter = request.GET.get("status", "")
    month         = request.GET.get("month", "")

    if month:
        try:
            y, m = int(month[:4]), int(month[5:7])
            import calendar
            last_day = calendar.monthrange(y, m)[1]
            date_from = f"{y:04d}-{m:02d}-01"
            date_to   = f"{y:04d}-{m:02d}-{last_day:02d}"
        except (ValueError, IndexError):
            pass

    base = Order.objects.filter(business=business)
    if date_from:
        base = base.filter(order_date__gte=date_from)
    if date_to:
        base = base.filter(order_date__lte=date_to)
    if status_filter:
        base = base.filter(reason_for_credit_entry__iexact=status_filter)

    qs = Order.latest_per_order(base_qs=base)

    by_status = list(
        qs.values("reason_for_credit_entry")
        .annotate(
            count=Count("sub_order_no", distinct=True),
            total_listed=Sum("supplier_listed_price"),
            total_discounted=Sum("supplier_discounted_price"),
        )
    )

    by_state = list(
        qs.values("customer_state")
        .annotate(count=Count("sub_order_no", distinct=True))
        .order_by("-count")[:10]
    )

    by_sku = list(
        qs.values("sku")
        .annotate(count=Count("sub_order_no", distinct=True), total_qty=Sum("quantity"))
        .order_by("-count")[:15]
    )

    daily = list(
        qs.values("order_date")
        .annotate(count=Count("sub_order_no", distinct=True))
        .order_by("order_date")
    )

    # Available months — always from unfiltered base for the month picker
    all_months = list(
        Order.objects.filter(business=business).values_list("order_date", flat=True)
        .exclude(order_date__isnull=True)
        .order_by("order_date")
        .distinct()
    )
    months = sorted({str(d)[:7] for d in all_months})

    return Response({
        "total": qs.count(),
        "by_status": by_status,
        "by_state": by_state,
        "by_sku": by_sku,
        "daily": daily,
        "months": months,
    })


# ── Breached orders — still "Ready to Ship" too long after order_date ─────────
# No courier ever confirms pickup anywhere in this app's data, so "breached" is
# necessarily an inference: Meesho's own export still shows the order as
# READY_TO_SHIP (never advanced to Shipped/Delivered/RTO/Cancelled) and more
# than BREACH_DAYS have passed since order_date. Courier is looked up
# separately from LabelOrder (joined on order_id == sub_order_no — the two
# models share that key, confirmed elsewhere in this file) since Order itself
# never carries a courier — an order breached before ever getting a label
# uploaded here will show no courier, which is itself useful signal, not a bug.
BREACH_DAYS = 2


def _breached_orders_qs(business):
    cutoff = timezone.now().date() - timedelta(days=BREACH_DAYS)
    base = Order.objects.filter(
        business=business, order_date__lt=cutoff,
    ).filter(reason_for_credit_entry__iregex=r"^ready[ _]?to[ _]?ship$")
    return Order.latest_per_order(base_qs=base)


def _attach_couriers(business, rows):
    """rows: list of dicts with a sub_order_no key — adds 'courier_name' from
    LabelOrder in one query rather than N+1."""
    ids = [r["sub_order_no"] for r in rows]
    courier_by_id = dict(
        LabelOrder.objects.filter(business=business, order_id__in=ids)
        .values_list("order_id", "courier_name")
    )
    for r in rows:
        r["courier_name"] = courier_by_id.get(r["sub_order_no"]) or ""
    return rows


@api_view(["GET"])
def breached_orders_list(request, business_id):
    """
    Every order still "Ready to Ship" more than BREACH_DAYS after order_date —
    optionally narrowed to one courier — plus a per-courier breakdown so the
    UI can show which courier is actually responsible for the backlog before
    the seller decides who to export a report against.
    """
    business = get_authorized_business(request, business_id)
    courier_filter = request.GET.get("courier", "").strip()

    today = timezone.now().date()
    qs = _breached_orders_qs(business)
    rows = list(qs.values(
        "sub_order_no", "order_date", "sku", "product_name", "quantity", "customer_state",
    ).order_by("order_date"))
    rows = _attach_couriers(business, rows)

    by_courier = {}
    for r in rows:
        r["days_breached"] = (today - r["order_date"]).days
        key = r["courier_name"] or "Unknown"
        by_courier[key] = by_courier.get(key, 0) + 1

    if courier_filter:
        rows = [r for r in rows
                if (r["courier_name"] or "Unknown").lower() == courier_filter.lower()]

    return Response({
        "results": rows,
        "total": len(rows),
        "by_courier": by_courier,
        "breach_days": BREACH_DAYS,
    })


@api_view(["GET"])
def breached_orders_export(request, business_id):
    """
    The same list as breached_orders_list, as a .xlsx matching Meesho's own
    "orders not picked up" bulk-action template exactly (a single "Sub Order
    Num" column, nothing else) — so the download can be re-uploaded to Meesho
    with no editing. ?courier= narrows the export the same way the list does.
    """
    business = get_authorized_business(request, business_id)
    courier_filter = request.GET.get("courier", "").strip()

    qs = _breached_orders_qs(business)
    rows = list(qs.values("sub_order_no").order_by("order_date"))
    if courier_filter:
        rows = _attach_couriers(business, [{**r} for r in rows])
        rows = [r for r in rows if (r["courier_name"] or "Unknown").lower() == courier_filter.lower()]

    import openpyxl
    from io import BytesIO
    from django.http import HttpResponse
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Sheet1"
    ws.append(["Sub Order Num"])
    for r in rows:
        ws.append([r["sub_order_no"]])

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    response = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = 'attachment; filename="My-orders-are-not-picked-up-yet.xlsx"'
    return response


@api_view(["GET"])
def dashboard_analytics(request, business_id):
    """
    Primary filter: Order.order_date (reliable DateField).
    Then join OrderPayment by sub_order_no to find settled orders.
    Unsettled = orders in date range with no matching payment.
    """
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")

    # ── Step 1: filter Orders by placement date, then deduplicate to latest ──
    date_filtered_qs = Order.objects.filter(business=business)
    if date_from:
        date_filtered_qs = date_filtered_qs.filter(order_date__gte=date_from)
    if date_to:
        date_filtered_qs = date_filtered_qs.filter(order_date__lte=date_to)

    # latest_per_order ensures each sub_order_no appears once (most-recent status row)
    order_qs  = Order.latest_per_order(base_qs=date_filtered_qs)
    order_nos = set(order_qs.values_list("sub_order_no", flat=True))

    # ── Step 2: find payments for those orders ────────────────────────────────
    payment_qs = (
        _apply_settlement_filter(OrderPayment.objects.filter(business=business, sub_order_no__in=order_nos), request)
        if order_nos
        else OrderPayment.objects.none()
    )

    payment_nos = set(payment_qs.values_list("sub_order_no", flat=True).distinct())
    matched     = order_nos & payment_nos
    match_rate  = round(len(matched) / len(order_nos) * 100, 1) if order_nos else 0.0

    # ── Order aggregates (on latest-per-order queryset) ───────────────────────
    order_by_status = list(
        order_qs.values("reason_for_credit_entry")
        .annotate(
            count=Count("sub_order_no", distinct=True),
            total_value=Sum("supplier_discounted_price"),
        )
    )

    order_daily = list(
        order_qs.values("order_date")
        .annotate(count=Count("sub_order_no", distinct=True))
        .order_by("order_date")
        .values("order_date", "count")
    )

    # ── Payment aggregates ────────────────────────────────────────────────────
    payment_agg = payment_qs.aggregate(
        total_settlement=Sum("final_settlement_amount"),
        total_sale=Sum("total_sale_amount"),
        total_commission=Sum("meesho_commission_incl_gst"),
        total_tcs=Sum("tcs"),
        total_tds=Sum("tds"),
        settled_count=Count("sub_order_no", distinct=True),
    )

    payment_by_status = list(
        payment_qs.values("live_order_status")
        .annotate(
            count=Count("sub_order_no", distinct=True),
            total_settlement=Sum("final_settlement_amount"),
            total_sale=Sum("total_sale_amount"),
        )
    )

    payment_daily = list(
        payment_qs.exclude(payment_date=None)
        .values("payment_date")
        .annotate(
            count=Count("sub_order_no", distinct=True),
            total=Sum("final_settlement_amount"),
        )
        .order_by("payment_date")
        .values("payment_date", "count", "total")
    )

    # ── Per-status crosswalk ──────────────────────────────────────────────────
    status_settlement = []
    for row in order_by_status:
        status_val = row["reason_for_credit_entry"]
        sub_nos = list(
            order_qs.filter(reason_for_credit_entry=status_val)
            .values_list("sub_order_no", flat=True)
        )
        agg = payment_qs.filter(DQ(sub_order_no__in=sub_nos), DQ(claims=0) | DQ(claims__isnull=True)).aggregate(
            total=Sum("final_settlement_amount"),
            
            count=Count("sub_order_no", distinct=True),
        )
        status_settlement.append({
            "status": status_val,
            "order_count": row["count"],
            "settled_count": agg["count"] or 0,
            "settlement_amount": float(agg["total"] or 0),
            "order_value": float(row["total_value"] or 0),
        })

    # ── Unsettled orders summary (latest status per order, no payment row) ────
    # Same exclusions as unsettled_orders (the dedicated tab): a cancelled order
    # was never going to be paid, and an RTO settles through the return flow
    # rather than an OrderPayment row, so neither is really "unsettled" — without
    # these this card over-counted against the tab it links to.
    unsettled_qs  = (
        order_qs
        .exclude(sub_order_no__in=payment_nos)
        .exclude(reason_for_credit_entry__iexact="cancelled")
        .exclude(reason_for_credit_entry__in=_CUST_RTO_STATUSES)
    )
    unsettled_agg = unsettled_qs.aggregate(total_value=Sum("supplier_discounted_price"))

    return Response({
        "order_stats": {
            "total": len(order_nos),
            "by_status": order_by_status,
            "daily": order_daily,
        },
        "payment_stats": {
            "total": len(payment_nos),
            "by_status": payment_by_status,
            "daily": payment_daily,
            "total_settlement": float(payment_agg["total_settlement"] or 0),
            "total_sale": float(payment_agg["total_sale"] or 0),
            "total_commission": float(payment_agg["total_commission"] or 0),
            "total_tcs": float(payment_agg["total_tcs"] or 0),
            "total_tds": float(payment_agg["total_tds"] or 0),
            "settled_count": payment_agg["settled_count"] or 0,
        },
        "join_stats": {
            "matched_count": len(matched),
            "unmatched_count": len(order_nos) - len(matched),
            "match_rate": match_rate,
        },
        "status_settlement": status_settlement,
        "unsettled": {
            "count": unsettled_qs.count(),
            "total_value": float(unsettled_agg["total_value"] or 0),
        },
    })


# ── Meesho Labels PDF helpers ─────────────────────────────────────────────────

def _parse_label_page(label_text, full_text, tables):
    """
    Extract all structured fields from a single label page.

    label_text  – pdfplumber text from label region only (above TAX INVOICE line)
    full_text   – full page text (needed for order date buried in invoice section)
    tables      – pdfplumber tables from the full page
    """
    import re
    from datetime import datetime as _dt

    r = {
        "customer_name": "", "customer_address": "",
        "customer_city": "", "customer_state": "", "customer_pincode": "",
        "courier_name": "", "awb_number": "", "payment_type": "", "pickup_date": "",
        "sku": "", "size": "", "qty": 1, "color": "", "order_id": "", "order_date": None,
    }

    lines = [l.strip() for l in label_text.split("\n") if l.strip()]

    # ── Customer address section ──────────────────────────────────────────────
    ca_idx    = next((i for i, l in enumerate(lines) if "Customer Address" in l), -1)
    undel_idx = next((i for i, l in enumerate(lines) if "If undelivered" in l), -1)
    if ca_idx >= 0 and undel_idx > ca_idx + 1:
        addr = lines[ca_idx + 1 : undel_idx]
        if addr:
            r["customer_name"] = addr[0]
            r["customer_address"] = "\n".join(addr[1:])
            last = addr[-1]
            m = re.match(r"^(.*),\s*([^,]{3,}),\s*(\d{6})\s*$", last)
            if m:
                r["customer_city"]    = m.group(1).strip().rstrip(",")
                r["customer_state"]   = m.group(2).strip()
                r["customer_pincode"] = m.group(3)

    # ── Payment type ──────────────────────────────────────────────────────────
    r["payment_type"] = (
        "Prepaid" if re.search(r"\bPrepaid\b", label_text, re.I)
        else "COD" if re.search(r"\bCOD\b", label_text, re.I)
        else ""
    )

    # ── Courier name ──────────────────────────────────────────────────────────
    for c in ("Shadowfax", "Delhivery", "Xpress Bees", "Valmo", "BlueDart", "Ekart", "DTDC"):
        if re.search(r"\b" + re.escape(c) + r"\b", label_text, re.I):
            r["courier_name"] = c
            break

    # ── Pickup date (Valmo prints "Pickup DD/MM" on the label) ───────────────
    pm = re.search(r"Pickup\s+(\d{2}/\d{2})", label_text)
    if pm:
        r["pickup_date"] = pm.group(1)

    # ── AWB number (standalone string just above "Product Details") ───────────
    # Each courier has a distinctive format:
    #   Valmo:       VL + 13 digits
    #   Shadowfax:   SF + digits + optional letters (e.g. SF3451319161FPL)
    #   Delhivery:   16-digit number
    #   Xpress Bees: 13-15 digit number
    for pat in (
        r"\b(VL\d{10,16})\b",
        r"\b(SF[0-9A-Z]{8,18})\b",
        r"\b(\d{16})\b",
        r"\b(\d{13,15})\b",
    ):
        m = re.search(pat, label_text)
        if m:
            r["awb_number"] = m.group(1)
            break

    # ── Pass 1: Product Details via pdfplumber table extraction ──────────────
    # The table header is: SKU | Size | Qty | Color | Order No.
    for table in (tables or []):
        for ri, row in enumerate(table or []):
            hdr = [str(c or "").strip().upper() for c in row]
            if "SKU" in hdr and "QTY" in hdr and ri + 1 < len(table):
                dr   = table[ri + 1]
                hdr_ = hdr   # capture for closure
                dr_  = dr

                def _g(name, _h=hdr_, _d=dr_):
                    try:
                        return str(_d[_h.index(name)] or "").strip()
                    except (ValueError, IndexError):
                        return ""

                r["sku"]      = " ".join(_g("SKU").split())
                r["size"]     = _g("SIZE")
                r["color"]    = _g("COLOR")
                r["order_id"] = _g("ORDER NO.")
                try:
                    r["qty"] = max(1, int(_g("QTY")))
                except ValueError:
                    pass
                break
        if r["sku"]:   # break on sku found, not order_id (order_id may be empty)
            break

    # ── Pass 2: text fallback when table extraction finds nothing ─────────────
    # Handles PDFs where Product Details has no border lines (pdfplumber can't
    # detect borderless text as a table). Looks for the header line then data.
    if not r["sku"]:
        # Pattern: after "SKU  Size  Qty  Color  Order No." header, parse data line
        m = re.search(
            r"SKU\s+Size\s+Qty\s+Color\s+Order\s*No\.\s*\n(.+?)(?:\n|$)",
            label_text, re.IGNORECASE,
        )
        if m:
            data_line = m.group(1).strip()
            # Most Meesho SKUs have no spaces; size field is "Free Size" or "X cm"
            size_m = re.search(r"\s+(Free\s+Size|\d+\s*[Cc][Mm])\s+", data_line, re.I)
            if size_m:
                r["sku"]  = data_line[:size_m.start()].strip()
                r["size"] = size_m.group(1).strip()
                after     = data_line[size_m.end():].strip()
                parts     = after.split()
                if parts:
                    try:
                        r["qty"] = max(1, int(parts[0]))
                    except ValueError:
                        pass
                    if len(parts) >= 2:
                        r["color"]    = parts[1]
                    if len(parts) >= 3:
                        r["order_id"] = parts[-1]
            else:
                # Last-resort: treat the last token as the order ID
                parts = data_line.split()
                if len(parts) >= 2 and re.match(r"\d+_\d+", parts[-1]):
                    r["order_id"] = parts[-1]
                    r["sku"]      = parts[0]

    # ── Order date from invoice section ───────────────────────────────────────
    dm = re.search(r"Order Date\s+(\d{2}\.\d{2}\.\d{4})", full_text)
    if dm:
        try:
            r["order_date"] = _dt.strptime(dm.group(1), "%d.%m.%Y").date()
        except ValueError:
            pass

    return r


# ── Flipkart labels ───────────────────────────────────────────────────────────
# Flipkart ships its own label sheet: the shipping label on the top half of the
# page (E-Kart / courier block, customer address, "SKU ID | Description | QTY"
# table) and the tax invoice below a dashed line — the same two-part page as
# Meesho's, so they share the crop/sort machinery and differ only in how the
# fields are read.

_IN_STATE_CODES = {
    "AN": "Andaman and Nicobar Islands", "AP": "Andhra Pradesh", "AR": "Arunachal Pradesh",
    "AS": "Assam", "BR": "Bihar", "CH": "Chandigarh", "CG": "Chhattisgarh",
    "DD": "Daman and Diu", "DL": "Delhi", "DN": "Dadra and Nagar Haveli", "GA": "Goa",
    "GJ": "Gujarat", "HP": "Himachal Pradesh", "HR": "Haryana", "JH": "Jharkhand",
    "JK": "Jammu and Kashmir", "KA": "Karnataka", "KL": "Kerala", "LA": "Ladakh",
    "LD": "Lakshadweep", "MH": "Maharashtra", "ML": "Meghalaya", "MN": "Manipur",
    "MP": "Madhya Pradesh", "MZ": "Mizoram", "NL": "Nagaland", "OD": "Odisha",
    "OR": "Odisha", "PB": "Punjab", "PY": "Puducherry", "RJ": "Rajasthan",
    "SK": "Sikkim", "TN": "Tamil Nadu", "TR": "Tripura", "TS": "Telangana",
    "UK": "Uttarakhand", "UP": "Uttar Pradesh", "WB": "West Bengal",
}


def _is_flipkart_label(full_text):
    return bool(re.search(r"SKU ID\s*\|\s*Description", full_text)) or "E-Kart" in full_text


def _parse_flipkart_label(label_text, full_text):
    """Fields from one Flipkart label page, in the same shape as _parse_label_page."""
    from datetime import datetime as _dt

    r = {
        "customer_name": "", "customer_address": "",
        "customer_city": "", "customer_state": "", "customer_pincode": "",
        "courier_name": "", "awb_number": "", "payment_type": "", "pickup_date": "",
        "sku": "", "size": "", "qty": 1, "color": "", "order_id": "", "order_date": None,
    }
    lines = [l.strip() for l in label_text.split("\n") if l.strip()]

    # Order id + payment mode: "OD438885307422194100 COD"
    m = re.search(r"\b(OD\d{15,25})\b", label_text)
    if m:
        r["order_id"] = m.group(1)
    pm = re.search(r"\b(COD|PREPAID)\b", label_text)
    if pm:
        r["payment_type"] = "COD" if pm.group(1) == "COD" else "Prepaid"

    # Courier: Flipkart's own logistics prints "E-Kart Logistics".
    if re.search(r"E-?Kart", label_text, re.I):
        r["courier_name"] = "Ekart"
    else:
        for c in ("Shadowfax", "Delhivery", "Xpress Bees", "Valmo", "BlueDart", "Ekart", "DTDC"):
            if re.search(r"\b" + re.escape(c) + r"\b", label_text, re.I):
                r["courier_name"] = c
                break

    # AWB: the rotated "AWB No." text is broken into fragments by the line
    # grouping, so take the first tracking-looking token after "No." (skipping
    # the zone code in brackets). The code under the barcode is the fallback.
    awb_pat = re.compile(r"^(?:[A-Z]{3,5})?\d{10,16}$")
    for i, l in enumerate(lines):
        if l == "No." or l.endswith("WB No.") or l == "WB No.":
            for tok in " ".join(lines[i + 1:i + 6]).split():
                if awb_pat.match(tok) and not tok.startswith("OD"):
                    r["awb_number"] = tok
                    break
            break
    if not r["awb_number"]:
        for l in reversed(lines):
            if awb_pat.match(l):
                r["awb_number"] = l
                break

    # Handover-by date: "HBD: 15 - 10"
    hm = re.search(r"HBD:\s*(\d{1,2})\s*-\s*(\d{1,2})", label_text)
    if hm:
        r["pickup_date"] = f"{int(hm.group(1)):02d}/{int(hm.group(2)):02d}"

    # Customer block: between "Shipping/Customer address:" and "Sold By:".
    start = next((i for i, l in enumerate(lines) if "Shipping/Customer address" in l), -1)
    end = next((i for i, l in enumerate(lines) if i > start and l.startswith("Sold By")), len(lines))
    if start >= 0:
        block = []
        for l in lines[start + 1:end]:
            # HBD / CPD dates sit beside the address and land on its lines.
            l = re.sub(r"\b(?:HBD|CPD):\s*\d+\s*-\s*\d+", "", l).strip()
            if l:
                block.append(l)
        if block:
            first = re.sub(r"^Name:\s*", "", block[0])
            r["customer_name"] = first.split(",")[0].strip()
            rest = block[1:]
            tail = first.split(",", 1)[1].strip() if "," in first else ""
            if tail:
                rest = [tail] + rest
            r["customer_address"] = "\n".join(rest)
            for l in reversed(block):
                cm = re.match(r"^(.*?)\s*-\s*(\d{6}),\s*IN-([A-Z]{2})\b", l)
                if cm:
                    r["customer_city"] = re.sub(r"\s+District$", "", cm.group(1).split(",")[-1].strip())
                    r["customer_pincode"] = cm.group(2)
                    r["customer_state"] = _IN_STATE_CODES.get(cm.group(3), cm.group(3))
                    break

    # Product row: "1 pooja-thali-2katori-006 | rudam Brass Pooja Small Thali Brass 1"
    for l in lines:
        pm2 = re.match(r"^\d\s*(.+?)\s*\|\s*(.*)$", l)
        if pm2 and not l.startswith("SKU ID"):
            r["sku"] = " ".join(pm2.group(1).split())
            qm = re.search(r"\s(\d{1,3})$", pm2.group(2))
            if qm:
                r["qty"] = max(1, int(qm.group(1)))
            break

    dm = re.search(r"Order Date:\s*(\d{2})-(\d{2})-(\d{4})", full_text)
    if dm:
        try:
            r["order_date"] = _dt.strptime("-".join(dm.groups()), "%d-%m-%Y").date()
        except ValueError:
            pass
    return r


def _label_view_platform(request):
    """The marketplace a Labels screen is showing ("meesho" / "flipkart"), read
    from ?platform= (or the body of a POST) — None means every label, which is
    what the combined dashboard wants."""
    value = request.GET.get("platform", "")
    if not value and isinstance(getattr(request, "data", None), dict):
        value = request.data.get("platform", "")
    value = str(value or "").strip().lower()
    return value if value in ("meesho", "flipkart") else None


def _scope_labels(request, qs):
    """Narrow a LabelOrder queryset to the marketplace the screen is showing."""
    platform = _label_view_platform(request)
    return qs.filter(platform=platform) if platform else qs


def _label_platform_param(request):
    """"meesho" / "flipkart" from the upload form, else None (take every page)."""
    value = str(request.data.get("platform", "") or "").strip().lower()
    return value if value in ("meesho", "flipkart") else None


def _parse_label_any(label_text, full_text, tables):
    """Parse a label page whichever marketplace printed it."""
    if _is_flipkart_label(full_text):
        parsed = _parse_flipkart_label(label_text, full_text)
        parsed["platform"] = "flipkart"
    else:
        parsed = _parse_label_page(label_text, full_text, tables)
        parsed["platform"] = "meesho"
    return parsed


# ── Meesho Labels PDF upload ──────────────────────────────────────────────────

def _sku_business_owners(businesses, sku_ids, default):
    """
    Which business owns each SKU, across the ones this user can reach.

    Returns (owner_by_sku, ambiguous) where `ambiguous` lists SKUs priced by more
    than one business — the same SKU name genuinely exists in two catalogues, and
    there is no honest way to pick. Those fall back to `default` and are reported
    so the UI can show both business names rather than silently choosing.

    Ownership is read from FinalPrice (the pricing catalogue) because that is
    where a business declares "this SKU is mine"; label history would be
    circular, since it is what we are trying to write.
    """
    wanted = {s for s in sku_ids if s}
    if not wanted:
        return {}, []

    by_sku = {}
    for b in businesses:
        for sku in FinalPrice.objects.filter(
            business=b, sku_id__in=wanted
        ).values_list("sku_id", flat=True):
            by_sku.setdefault(sku, []).append(b)

    owner_by_sku, ambiguous = {}, []
    for sku, owners in by_sku.items():
        if len(owners) == 1:
            owner_by_sku[sku] = owners[0]
        else:
            ambiguous.append({"sku": sku, "businesses": [o.name for o in owners]})
            owner_by_sku[sku] = default
    return owner_by_sku, ambiguous


def _sku_parent_map_pooled(businesses, sku_ids):
    """
    Parent name per SKU, looked up across every reachable business.

    A label batch spanning businesses needs each SKU grouped under *its own*
    catalogue's parent; resolving only against the selected business would leave
    the other business's SKUs looking unparented and break the grouping the
    labels view is built around.
    """
    wanted = {s for s in sku_ids if s}
    if not wanted:
        return {}

    mapping = {}
    for b in businesses:
        rows = (
            FinalPrice.objects.filter(business=b, sku_id__in=wanted)
            .select_related("parent").values("sku_id", "parent__item_id")
        )
        for row in rows:
            # First business to claim a SKU wins; the selected business is first
            # in `businesses`, so its own catalogue always takes precedence.
            if row["sku_id"] not in mapping and row["parent__item_id"]:
                mapping[row["sku_id"]] = row["parent__item_id"]
    return mapping


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_labels_pdf(request, business_id):
    """
    Upload a Meesho shipping labels PDF (one label per page).

    Each label page has two sections separated by "TAX INVOICE":
      - Upper half: shipping label with Product Details table (SKU, Size, Qty, Color, Order No.)
      - Lower half: tax invoice (excluded from cropped output)

    Strategy:
      1. Use pdfplumber table extraction to find the "Product Details" table and
         extract SKU + Qty precisely (handles multi-word/wrapped SKUs).
      2. Locate "TAX INVOICE" text to determine crop boundary per page.
      3. Use pypdf to crop each page to the label-only region and return as base64 PDF.

    The actual parsing/sorting/cropping work is in _process_labels_upload, shared
    with upload_bulk_labels_pdf (multiple files, merged into one PDF first — see
    that view's docstring for why merging up front means this shared logic never
    has to know it's looking at more than one source file).
    """
    business = get_authorized_business(request, business_id)

    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)
    if not file.name.lower().endswith(".pdf"):
        return Response({"error": "Only PDF files are accepted."}, status=status.HTTP_400_BAD_REQUEST)
    pdf_bytes = file.read()

    upload_date_str = request.data.get("upload_date", "").strip()
    return _process_labels_upload(request, business, pdf_bytes, upload_date_str,
                                  platform=_label_platform_param(request))


def _process_labels_upload(request, business, pdf_bytes, upload_date_str, crop_labels=True, platform=None):
    """
    Parse, business-sort, DB-write and crop a (possibly just-merged) labels
    PDF. Lifted verbatim out of upload_labels_pdf so upload_bulk_labels_pdf
    can reuse it unchanged — behavior for the original single-file endpoint
    is unaffected since this is the exact same code that used to run inline,
    called with crop_labels defaulted to True exactly as before.

    crop_labels=False (used by Bulk Labels) still sorts pages the same way —
    most-dispatched parent/SKU group first — but returns them full-page,
    ready to print as-is, instead of cropped to the label-only region. The one
    exception is platform="flipkart", which is cropped either way.

    platform ("meesho" | "flipkart" | None): when set, only that marketplace's
    labels are processed — saved, sorted and cropped — and pages from the other
    one are left out and reported in `skipped_pages`. Keeping the two apart means
    a Meesho tray and a Flipkart tray are never sorted into one stack. None keeps
    the original behaviour of taking every page.
    """
    import io, re, base64

    try:
        import pdfplumber
    except ImportError:
        return Response({"error": "pdfplumber not installed. Run: pip install pdfplumber"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    try:
        from pypdf import PdfReader, PdfWriter
        HAS_PYPDF = True
    except ImportError:
        HAS_PYPDF = False

    # ── Batch date: accept back-dated uploads ─────────────────────────────────
    # Caller can pass upload_date=YYYY-MM-DD in the form to record historical
    # label batches under a past date. Must be ≤ today; defaults to today.
    from datetime import date as _date_cls
    # Today's noon-to-noon packing day, as the screens send it and Order Scan reads it.
    today = _current_business_date()
    if upload_date_str:
        try:
            candidate = _date_cls.fromisoformat(upload_date_str)
            if candidate <= today:
                today = candidate
        except ValueError:
            pass  # invalid format — fall back to today

    sku_data = {}
    page_details   = []
    crop_y_list    = []   # pdfplumber top-y for TAX INVOICE, per page
    crop_box_list  = []   # (x0, x1, top) of the label's own edges — Flipkart pages only
    kept_idx       = []   # original PDF page index of each page that was kept
    skipped_pages  = {}   # platform -> pages left out because they belong to the other one
    pl_heights     = []   # pdfplumber page heights
    db_rows        = []   # parsed dicts ready for LabelOrder.update_or_create
    total_pages    = 0

    extract_meta = {}
    try:
        # Page extraction (pdfminer layout + table detection) is the expensive
        # part of an upload and is independent per page, so it runs across a
        # process pool for larger batches. Field parsing below is unchanged and
        # still runs here, serially — there is only one parser either way.
        extracted, extract_meta = extract_all_pages(pdf_bytes)
        total_pages = extract_meta["total_pages"]

        for page_num, pg in enumerate(extracted, 1):
            def _parse_extracted(page):
                full_text = page["full_text"]
                # Derive label-only text by splitting at "TAX INVOICE"
                tax_pos    = full_text.upper().find("TAX INVOICE")
                label_text = full_text[:tax_pos].strip() if tax_pos > 0 else full_text
                return _parse_label_any(label_text, full_text, page["tables"])

            # ── Parse all fields via helper ───────────────────────────────
            parsed = _parse_extracted(pg)
            # The fast engine reads every known label layout identically to
            # pdfplumber, but a page it can't find an order or SKU on is re-read
            # the slow, thorough way before being trusted — an unfamiliar layout
            # costs time, never a wrong or missing label.
            if pg.get("fast") and not (parsed["sku"] and parsed["order_id"]):
                pg = label_pdf.extract_page_exact(pdf_bytes, pg["index"])
                parsed = _parse_extracted(pg)
                extract_meta["rechecked_pages"] = extract_meta.get("rechecked_pages", 0) + 1

            if platform and parsed.get("platform") != platform:
                other = parsed.get("platform") or "unknown"
                skipped_pages[other] = skipped_pages.get(other, 0) + 1
                continue
            kept_idx.append(pg["index"])
            pl_heights.append(pg["height"])
            crop_y_list.append(pg["crop_y"])
            crop_box_list.append(pg.get("label_bbox") if parsed.get("platform") == "flipkart" else None)

            # ── Accumulate SKU analytics ──────────────────────────────────
            sku, qty = parsed["sku"], parsed["qty"]
            if sku:
                if sku not in sku_data:
                    sku_data[sku] = {"count": 0, "total_qty": 0, "max_qty": 0, "high_qty_orders": 0}
                sku_data[sku]["count"]    += 1
                sku_data[sku]["total_qty"] += qty
                sku_data[sku]["max_qty"]   = max(sku_data[sku]["max_qty"], qty)
                if qty > 1:
                    sku_data[sku]["high_qty_orders"] += 1

            page_details.append({
                "page":             page_num,
                "sku":              sku,
                "qty":              qty,
                "courier":          parsed["courier_name"],
                "awb":              parsed["awb_number"],
                "order_id":         parsed["order_id"],
                "customer_name":    parsed["customer_name"],
                "customer_pincode": parsed["customer_pincode"],
                "customer_address": parsed["customer_address"],
                "customer_city":    parsed["customer_city"],
                "customer_state":   parsed["customer_state"],
                "platform":         parsed["platform"],
            })

            # ── Queue DB row (only if we have an order_id) ────────────────
            if parsed["order_id"]:
                db_rows.append({
                    "order_id":        parsed["order_id"],
                    "customer_name":   parsed["customer_name"],
                    "customer_address":parsed["customer_address"],
                    "customer_city":   parsed["customer_city"],
                    "customer_state":  parsed["customer_state"],
                    "customer_pincode":parsed["customer_pincode"],
                    "courier_name":    parsed["courier_name"],
                    "awb_number":      parsed["awb_number"],
                    "payment_type":    parsed["payment_type"],
                    "pickup_date":     parsed["pickup_date"],
                    "sku":             parsed["sku"],
                    "size":            parsed["size"],
                    "qty":             parsed["qty"],
                    "color":           parsed["color"],
                    "order_date":      parsed["order_date"],
                    "uploaded_date":   today,
                    "platform":        parsed["platform"],
                })

    except Exception as exc:
        return Response({"error": f"Could not parse PDF: {exc}"},
                        status=status.HTTP_400_BAD_REQUEST)

    if platform and not kept_idx:
        names = {"meesho": "Meesho", "flipkart": "Flipkart"}
        others = ", ".join(f"{n} {names.get(k, k)}" for k, n in skipped_pages.items())
        hint = next((names[k] for k in skipped_pages if k in names), None)
        return Response(
            {"error": f"No {names[platform]} labels found in this file"
                      + (f" — it has {others} label(s). Use the {hint} tab for it." if hint else ".")},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # ── Save parsed rows to DB ────────────────────────────────────────────────
    # Rule: uploaded_date is SET only when a record is FIRST created.
    # On re-upload the row's data (courier, AWB, SKU, address…) is refreshed
    # but uploaded_date stays untouched — so orders remain on their original
    # day and don't "move" when the same order appears in a later batch.
    #
    # Written in bulk: one SELECT for what already exists, then one bulk_create
    # and one bulk_update. The previous row-at-a-time get_or_create + update did
    # two queries per label, which dominated the non-parsing time of a large
    # batch. Semantics are unchanged.
    # ── Which business owns each SKU in this PDF ─────────────────────────────
    # One tray of labels covers several businesses, so a single upload has to
    # split itself. Ownership is decided by which business already prices the
    # SKU; a SKU nobody prices, or one priced by more than one business, stays
    # with the business the operator had selected — guessing between two owners
    # would file parcels somewhere they'd never be found.
    scope = accessible_businesses(request, include=business)
    sku_owner, ambiguous_skus = _sku_business_owners(
        scope, {r.get("sku") or "" for r in db_rows}, default=business
    )

    saved = updated = 0
    per_business = {}
    if db_rows:
        # Last occurrence wins if the same order appears twice in one PDF —
        # matching the old loop, where the later row's update ran last.
        by_id = {}
        for row in db_rows:
            by_id[row["order_id"]] = row

        # Group by owning business so each still gets one SELECT and one write.
        rows_by_owner = {}
        for oid, row in by_id.items():
            owner = sku_owner.get(row.get("sku") or "", business)
            rows_by_owner.setdefault(owner.pk, (owner, {}))[1][oid] = row

        with transaction.atomic():
            for owner, owner_rows in rows_by_owner.values():
                # order_id is the model's GLOBAL primary key (not scoped to
                # business — see LabelOrder.order_id), so this must check
                # across all businesses. Scoping it to business=owner missed
                # orders already saved under a different business, and the
                # subsequent bulk_create then tried to INSERT a duplicate
                # primary key and raised IntegrityError 1062.
                existing_ids = set(
                    LabelOrder.objects
                    .filter(order_id__in=list(owner_rows.keys()))
                    .values_list("order_id", flat=True)
                )

                to_create, to_update = [], []
                for oid, row in owner_rows.items():
                    data = {k: v for k, v in row.items() if k not in ("order_id", "uploaded_date")}
                    if oid in existing_ids:
                        # uploaded_date deliberately absent: an order keeps the day
                        # it first arrived and must not move to a later batch.
                        obj = LabelOrder(order_id=oid, business=owner, **data)
                        # bulk_update bypasses auto_now, so it has to be set here —
                        # otherwise a re-processed label never looks "touched" to
                        # anything keyed off updated_at (see label_today_reset).
                        obj.updated_at = timezone.now()
                        to_update.append(obj)
                    else:
                        to_create.append(LabelOrder(
                            order_id=oid, business=owner,
                            uploaded_date=row["uploaded_date"], **data,
                        ))

                if to_create:
                    LabelOrder.objects.bulk_create(to_create, batch_size=500)
                    saved += len(to_create)
                if to_update:
                    LabelOrder.objects.bulk_update(
                        to_update,
                        [
                            "customer_name", "customer_address", "customer_city",
                            "customer_state", "customer_pincode", "courier_name",
                            "awb_number", "payment_type", "pickup_date",
                            "sku", "size", "qty", "color", "order_date", "platform", "updated_at",
                        ],
                        batch_size=500,
                    )
                    updated += len(to_update)

                per_business[owner.name] = len(owner_rows)
                # bulk_create / bulk_update send no model signals: tell the
                # response cache this business's labels changed (label counts,
                # the day's packing list, the Overview).
                from . import api_cache
                api_cache.note_change(owner.pk)

        # Selling below cost? Each Meesho SKU just labelled is checked against its price on Meesho and its
        # cost (sale_loss) — an alert, and a pause on Meesho if auto-pause is on. Never stops the labels.
        from . import sale_loss
        for owner, owner_rows in rows_by_owner.values():
            meesho_rows = [{"order_id": oid, **r} for oid, r in owner_rows.items() if (r.get("platform") or "meesho") == "meesho"]
            if meesho_rows:
                sale_loss.check(owner, meesho_rows)

    # ── Resolve parent NAME (ParentItemPrice.item_id) for each child SKU ─────────
    # Use the human parent name (not the surrogate parent_id) so the upload
    # preview/analytics group and label by parent instead of the variant SKU.
    # Pooled across businesses: a batch can contain another business's SKUs, and
    # those must still group under their own catalogue's parent.
    sku_to_parent = _SkuMap(
        _sku_parent_map_pooled(scope, list(sku_data.keys())).items()
    )

    # Enrich page_details with parent SKU and, when the label belongs to another
    # business, which one — so the operator sorting the printed stack can tell.
    for _pd in page_details:
        _sku = _pd.get("sku") or ""
        _pd["parent_sku"] = sku_to_parent.get(_sku)
        _owner = sku_owner.get(_sku)
        _pd["business_name"] = _owner.name if _owner and _owner.pk != business.pk else None

    # Build parent-level rank: aggregate child counts under each parent so the
    # most-dispatched parent group appears first in the cropped PDF.
    parent_count: dict = {}
    for _sku, _data in sku_data.items():
        _parent = sku_to_parent.get(_sku) or _sku
        parent_count[_parent] = parent_count.get(_parent, 0) + _data["count"]
    parent_rank = {
        _p: _r for _r, (_p, _) in enumerate(
            sorted(parent_count.items(), key=lambda x: -x[1])
        )
    }

    # ── Generate cropped PDF (label region only, sorted by parent→child count) ─
    # Sort: parent group (most labels first) → child SKU rank → original page idx
    sku_rank = {
        sku: rank
        for rank, (sku, _) in enumerate(
            sorted(sku_data.items(), key=lambda x: -x[1]["count"])
        )
    }

    cropped_pdf_b64 = None
    # Original (0-based) page indices in the same order used to build
    # cropped_pdf_b64 — exposed so a caller can later ask for just a subset
    # of that same order (see extract_label_pages / Bulk Labels' per-parent
    # and per-AWB download) without re-deriving this sort itself. Purely
    # additive to the response — the existing single-file Labels tab doesn't
    # read this key, so this changes nothing for it.
    page_order_out = None
    if HAS_PYPDF:
        try:
            reader = PdfReader(io.BytesIO(pdf_bytes))
            writer = PdfWriter()
            page_order = sorted(
                range(len(kept_idx)),
                key=lambda i: (
                    parent_rank.get(
                        sku_to_parent.get(
                            (page_details[i]["sku"] if i < len(page_details) else "") or ""
                        ) or (page_details[i]["sku"] if i < len(page_details) else "") or "",
                        len(parent_count),
                    ),
                    sku_rank.get(
                        page_details[i]["sku"] if i < len(page_details) else "",
                        len(sku_data),
                    ),
                    i,
                ),
            )
            for i in page_order:
                pg = reader.pages[kept_idx[i]]
                # crop_labels=False (Bulk Labels — see upload_bulk_labels_pdf)
                # skips the cropbox adjustment below and keeps the full page
                # (tax invoice half included) — sorted, not cropped, since
                # that batch is going straight to print as-is.
                # Flipkart labels are always cropped: its sheet is the label on top
                # and the tax invoice below, and only the label goes on the parcel.
                if crop_labels or platform == "flipkart":
                    ph   = float(pg.mediabox.height)
                    pw   = float(pg.mediabox.width)
                    pl_h = pl_heights[i] if i < len(pl_heights) else ph
                    scale = ph / pl_h if pl_h else 1.0
                    crop  = crop_y_list[i] if i < len(crop_y_list) else ph * 0.54
                    y_bot = max(0.0, ph - crop * scale)
                    box   = crop_box_list[i] if i < len(crop_box_list) else None
                    if box:
                        # A Flipkart label sits in the middle of an A4 page, so
                        # trim its sides and top to the label's own edges too.
                        pad = 10.0
                        y_bot = min(ph, y_bot + 4.0)   # keep the dashed cut line out of the print
                        pg.cropbox.lower_left  = (max(0.0, box[0] * scale - pad), y_bot)
                        pg.cropbox.upper_right = (min(pw, box[1] * scale + pad),
                                                  min(ph, ph - box[2] * scale + pad))
                    else:
                        pg.cropbox.lower_left  = (0, y_bot)
                        pg.cropbox.upper_right = (pw, ph)
                writer.add_page(pg)
            buf = io.BytesIO()
            writer.write(buf)
            cropped_pdf_b64 = base64.b64encode(buf.getvalue()).decode("utf-8")
            page_order_out = list(page_order)
        except Exception:
            cropped_pdf_b64 = None
            page_order_out = None

    # ── Build analytics response ──────────────────────────────────────────────
    sku_table = sorted(
        [{"sku": k, "parent_sku": sku_to_parent.get(k),
          "count": v["count"], "total_qty": v["total_qty"],
          "max_qty": v["max_qty"], "high_qty_orders": v["high_qty_orders"]}
         for k, v in sku_data.items()],
        key=lambda x: -x["count"],
    )
    total_labels = sum(v["count"] for v in sku_data.values())

    # ── Flag blocked customers found in this upload ───────────────────────────
    blocked_set = set(
        BlockedCustomer.objects.filter(business=business, is_active=True)
        .values_list("customer_name", "customer_pincode")
    )
    blocked_in_batch = []
    for _pd in page_details:
        _name    = _pd.get("customer_name", "")
        _pincode = _pd.get("customer_pincode", "")
        if _name and (_name, _pincode) in blocked_set:
            blocked_in_batch.append({
                "order_id":         _pd.get("order_id", ""),
                "customer_name":    _name,
                "customer_pincode": _pincode,
                "sku":              _pd.get("sku", ""),
            })

    # ── Repeated customers: find prior-history customers in this batch ────────
    # Build (name, pincode) → batch info map
    batch_customers: dict = {}
    batch_order_ids: set  = set()
    for _pd in page_details:
        _name = (_pd.get("customer_name") or "").strip().lower()
        _pincode = str(_pd.get("customer_pincode") or "").strip()
        _oid    = _pd.get("order_id", "")
        if _oid:
            batch_order_ids.add(_oid)
        if not _name or not _pincode:
            continue
        _key = (_name, _pincode)
        if _key not in batch_customers:
            batch_customers[_key] = {
                "customer_name":    _name,
                "customer_pincode": _pincode,
                "customer_address": _pd.get("customer_address", "") or "",
                "customer_city":    _pd.get("customer_city", "") or "",
                "customer_state":   _pd.get("customer_state", "") or "",
                "batch_orders": [],
            }
        batch_customers[_key]["batch_orders"].append({
            "order_id": _oid,
            "sku":      _pd.get("sku", ""),
            "qty":      _pd.get("qty", 1),
        })

    repeated_customers = []
    if batch_customers:
        _all_names    = [k[0] for k in batch_customers]
        _all_pincodes = [k[1] for k in batch_customers]

        # Prior orders = same customer, NOT in this batch
        _prior_rows = list(
            LabelOrder.objects
            .filter(business=business, customer_name__in=_all_names, customer_pincode__in=_all_pincodes)
            .exclude(order_id__in=list(batch_order_ids))
            .values("order_id", "customer_name", "customer_pincode",
                    "sku", "qty", "order_date", "uploaded_date")
        )

        # Group prior rows by customer key
        _prior_by_customer: dict = {}
        for _row in _prior_rows:
            _k = (_row["customer_name"], _row["customer_pincode"])
            _prior_by_customer.setdefault(_k, []).append(_row)

        # Only process customers that actually have prior history
        _prior_order_ids = [_r["order_id"] for _r in _prior_rows]
        _outcomes: dict  = {}
        if _prior_order_ids:
            for _o in (Order.objects
                       .filter(business=business, sub_order_no__in=_prior_order_ids)
                       .values("sub_order_no", "reason_for_credit_entry")):
                _outcomes.setdefault(_o["sub_order_no"], []).append(
                    _o["reason_for_credit_entry"]
                )

        _RETURN_S = {"RETURN", "RETURNED"}

        for _key, _prior in _prior_by_customer.items():
            if not _prior:
                continue
            # _bc = batch_customers[_key]

            # Resolve status for each prior order
            _enriched = []
            for _r in _prior:
                _sts = _outcomes.get(_r["order_id"], [])
                if "DELIVERED" in _sts:
                    _resolved = "DELIVERED"
                elif any(_s in _RETURN_S for _s in _sts):
                    _resolved = "RETURN"
                elif "RTO_COMPLETE" in _sts:
                    _resolved = "RTO"
                elif "CANCELLED" in _sts:
                    _resolved = "CANCELLED"
                else:
                    _resolved = "PENDING"
                _enriched.append({
                    "order_id":   _r["order_id"],
                    "sku":        _r["sku"] or "",
                    "qty":        _r["qty"] or 1,
                    "order_date": str(_r["order_date"]) if _r["order_date"] else "",
                    "status":     _resolved,
                })

            _enriched.sort(key=lambda x: x["order_date"], reverse=True)

            _total     = len(_enriched)
            _delivered = sum(1 for _o in _enriched if _o["status"] == "DELIVERED")
            _returned  = sum(1 for _o in _enriched if _o["status"] == "RETURN")
            _rto       = sum(1 for _o in _enriched if _o["status"] == "RTO")
            _ret_rate  = round(_returned / _total, 3) if _total > 0 else 0.0

            # SKU breakdown
            _sku_stats: dict = {}
            for _o in _enriched:
                _s_sku = _o["sku"] or "Unknown"
                _s     = _sku_stats.setdefault(_s_sku, {
                    "sku": _s_sku, "orders": 0, "qty": 0,
                    "delivered": 0, "returned": 0, "rto": 0,
                })
                _s["orders"] += 1
                _s["qty"]    += int(_o["qty"] or 1)
                if _o["status"] == "DELIVERED": _s["delivered"] += 1
                elif _o["status"] == "RETURN":  _s["returned"]  += 1
                elif _o["status"] == "RTO":     _s["rto"]       += 1

            repeated_customers.append({
                "customer_name":     _key[0],
                "customer_pincode":  _key[1],
                # "customer_address":  _bc["customer_address"],
                # "customer_city":     _bc["customer_city"],
                # "customer_state":    _bc["customer_state"],
                # "batch_orders":      _bc["batch_orders"],
                "prior_order_count": _total,
                "delivered":         _delivered,
                "returned":          _returned,
                "rto":               _rto,
                "return_rate":       _ret_rate,
                "risk_level":        _risk_level(_ret_rate, _returned),
                "is_blocked":        _key in blocked_set,
                "sku_breakdown":     sorted(_sku_stats.values(), key=lambda x: -x["orders"]),
                "orders":            _enriched[:50],
                "last_seen":         _enriched[0]["order_date"] if _enriched else "",
            })

        # Sort: blocked first, then high risk, then by return rate desc
        _rl_order = {"high": 0, "medium": 1, "low": 2}
        repeated_customers.sort(key=lambda r: (
            0 if r["is_blocked"] else 1,
            _rl_order.get(r["risk_level"], 3),
            -r["return_rate"],
        ))

    return Response({
        "success": True,
        "upload_date":      str(today),
        # How this batch split across businesses, and any SKU whose owner was
        # genuinely ambiguous (same name priced by two catalogues).
        "per_business":     per_business,
        "ambiguous_skus":   ambiguous_skus,
        "total_pages":      total_pages,
        "total_unique_skus":len(sku_data),
        "total_labels":     total_labels,
        "has_results":      total_labels > 0,
        "has_high_qty":     any(v["high_qty_orders"] > 0 for v in sku_data.values()),
        "sku_table":        sku_table,
        "page_details":     page_details,
        "cropped_pdf_b64":  cropped_pdf_b64,
        "page_order":       page_order_out,
        "db_saved":         saved,
        "db_updated":       updated,
        "blocked_customers_found": blocked_in_batch,
        "repeated_customers":      repeated_customers,
        # Which engine read the PDF and how long it took (and any page that had
        # to be re-read the slow way) — for spotting a deploy that lost the fast path.
        "extract":                 extract_meta,
        "platform":                platform or "all",
        # Pages left out because they belong to the other marketplace.
        "skipped_pages":           skipped_pages,
    })


_BULK_LABELS_MAX_FILES = 20


@api_view(["POST"])
@parser_classes([MultiPartParser])
def upload_bulk_labels_pdf(request, business_id):
    """
    Upload several Meesho shipping-labels PDFs at once (e.g. one export per
    supplier account) and get them back merged and sorted as if they were a
    single upload — full pages, not cropped, since this batch is meant to go
    straight to print as-is.

    The merge happens here, before any parsing: every page from every file is
    concatenated into one combined PDF first. From that point on this is
    handled by the exact same _process_labels_upload that the single-file
    upload_labels_pdf uses (with crop_labels=False) — business-sorting,
    ambiguous-SKU detection, LabelOrder writes and the parent-grouped page
    ordering all already work page-by-page on "however many pages this PDF
    has", so merging up front means none of that logic has to be taught
    anything about multiple source files. Existing single-file behavior is
    untouched by this endpoint existing at all.
    """
    business = get_authorized_business(request, business_id)

    files = request.FILES.getlist("files")
    if not files:
        return Response({"error": "No files provided."}, status=status.HTTP_400_BAD_REQUEST)
    if len(files) > _BULK_LABELS_MAX_FILES:
        return Response(
            {"error": f"That's {len(files)} files — {_BULK_LABELS_MAX_FILES} is the most one upload can merge."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    for f in files:
        if not f.name.lower().endswith(".pdf"):
            return Response({"error": f"'{f.name}' isn't a PDF."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        return Response({"error": "pypdf not installed. Run: pip install pypdf"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    import io
    blobs = [(f.name, f.read()) for f in files]
    merged_bytes = None
    # pdfium appends pages ~7× faster than pypdf; any trouble with it just
    # falls through to the pypdf merge below, which reports unreadable files.
    if label_pdf.pdfium_available():
        try:
            import pypdfium2 as pdfium
            dst = pdfium.PdfDocument.new()
            for _name, data in blobs:
                src = pdfium.PdfDocument(data)
                dst.import_pages(src)
                src.close()
            buf = io.BytesIO()
            dst.save(buf)
            dst.close()
            merged_bytes = buf.getvalue()
        except Exception:  # noqa: BLE001
            merged_bytes = None
    if merged_bytes is None:
        writer = PdfWriter()
        for name, data in blobs:
            try:
                reader = PdfReader(io.BytesIO(data))
                for page in reader.pages:
                    writer.add_page(page)
            except Exception as exc:
                return Response({"error": f"Could not read '{name}': {exc}"},
                                status=status.HTTP_400_BAD_REQUEST)
        buf = io.BytesIO()
        writer.write(buf)
        merged_bytes = buf.getvalue()

    upload_date_str = request.data.get("upload_date", "").strip()
    response = _process_labels_upload(request, business, merged_bytes, upload_date_str, crop_labels=False,
                                      platform=_label_platform_param(request))
    if response.status_code == 200:
        response.data["files_merged"] = len(files)
        # Renamed from cropped_pdf_b64 (the shared helper's own field name,
        # unchanged for upload_labels_pdf) — this one is sorted, full-page,
        # not cropped, so the key should say what it actually is.
        response.data["sorted_pdf_b64"] = response.data.pop("cropped_pdf_b64", None)
    return response


_EXTRACT_MAX_PAGES = 2000


@api_view(["POST"])
def extract_label_pages(request, business_id):
    """
    Pull a subset of pages out of a PDF the caller already has (its own
    base64), in whatever order asked for — e.g. Bulk Labels' "download this
    parent group" or "download this one label by AWB" buttons, both of which
    already have the full sorted PDF and know (from `page_order` +
    `page_details` in the original upload response) exactly which page
    positions they want, without the server needing to know anything about
    parents or AWBs at all. Nothing about the source PDF is stored — it's
    read, sliced, and discarded within this one request, the same
    stateless-per-request shape as the rest of this feature.
    """
    get_authorized_business(request, business_id)

    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:
        return Response({"error": "pypdf not installed. Run: pip install pypdf"},
                        status=status.HTTP_500_INTERNAL_SERVER_ERROR)

    import io, base64
    pdf_b64 = request.data.get("pdf_b64")
    pages = request.data.get("pages")
    if not pdf_b64:
        return Response({"error": "pdf_b64 is required."}, status=status.HTTP_400_BAD_REQUEST)
    if not isinstance(pages, list) or not pages:
        return Response({"error": "pages must be a non-empty list of page indices."},
                        status=status.HTTP_400_BAD_REQUEST)
    if len(pages) > _EXTRACT_MAX_PAGES:
        return Response({"error": f"That's {len(pages)} pages — {_EXTRACT_MAX_PAGES} is the most one request can extract."},
                        status=status.HTTP_400_BAD_REQUEST)

    try:
        reader = PdfReader(io.BytesIO(base64.b64decode(pdf_b64)))
    except Exception as exc:
        return Response({"error": f"Could not read that PDF: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

    writer = PdfWriter()
    for i in pages:
        if not isinstance(i, int) or i < 0 or i >= len(reader.pages):
            return Response({"error": f"Page index {i} is out of range for a {len(reader.pages)}-page PDF."},
                            status=status.HTTP_400_BAD_REQUEST)
        writer.add_page(reader.pages[i])

    buf = io.BytesIO()
    writer.write(buf)
    return Response({"pdf_b64": base64.b64encode(buf.getvalue()).decode("utf-8"), "page_count": len(pages)})


# ── Label Orders — read endpoints ─────────────────────────────────────────────

@api_view(["GET"])
def label_orders_list(request, business_id):
    """
    Paginated LabelOrder list.
    Query params: date (YYYY-MM-DD), date_from, date_to, courier, payment_type,
                  page, page_size
    """
    business = get_authorized_business(request, business_id)
    page        = int(request.GET.get("page", 1))
    page_size   = int(request.GET.get("page_size", 50))
    date_single = request.GET.get("date", "")
    date_from   = request.GET.get("date_from", "")
    date_to     = request.GET.get("date_to", "")
    courier     = request.GET.get("courier", "")
    pay_type    = request.GET.get("payment_type", "")
    search      = request.GET.get("q", "").strip()
    sort        = (request.GET.get("sort") or "").strip()

    qs = _scope_labels(request, LabelOrder.objects.filter(business=business))

    if date_single:
        qs = qs.filter(uploaded_date=date_single)
    else:
        if date_from:
            qs = qs.filter(uploaded_date__gte=date_from)
        if date_to:
            qs = qs.filter(uploaded_date__lte=date_to)

    if courier:
        qs = qs.filter(courier_name__iexact=courier)
    if pay_type:
        qs = qs.filter(payment_type__iexact=pay_type)
    if search:
        qs = qs.filter(
            DQ(sku__icontains=search) |
            DQ(order_id__icontains=search) |
            DQ(awb_number__icontains=search) |
            DQ(customer_name__icontains=search) |
            DQ(customer_city__icontains=search) |
            DQ(customer_pincode__icontains=search)
        )

    # Explicit sort, so the table's column headers can drive ordering. Unknown
    # keys fall through to the model's own default (uploaded_date, courier).
    _SORTS = {
        "sku":      ("sku", "order_id"),
        "-sku":     ("-sku", "order_id"),
        "courier":  ("courier_name", "sku"),
        "-courier": ("-courier_name", "sku"),
        "qty":      ("qty", "sku"),
        "-qty":     ("-qty", "sku"),
        "date":     ("uploaded_date", "courier_name"),
        "-date":    ("-uploaded_date", "courier_name"),
        "name":     ("customer_name", "order_id"),
        "-name":    ("-customer_name", "order_id"),
        "city":     ("customer_city", "customer_name"),
        "-city":    ("-customer_city", "customer_name"),
        "order":    ("order_id",),
        "-order":   ("-order_id",),
    }
    if sort in _SORTS:
        qs = qs.order_by(*_SORTS[sort])

    total = qs.count()
    start = (page - 1) * page_size
    items = list(qs[start : start + page_size])

    # Annotate blocked status: build lookup set from active blocked customers
    blocked_set = set(
        BlockedCustomer.objects.filter(business=business, is_active=True)
        .values_list("customer_name", "customer_pincode")
    )

    serialized = LabelOrderSerializer(items, many=True).data

    # Resolve each label's SKU to its parent name (ParentItemPrice.item_id) so
    # the UI can show the parent instead of the variant-level SKU. Bulk map to
    # avoid N+1; falls back to None when the SKU isn't linked to a parent.
    skus = {row.get("sku") for row in serialized if row.get("sku")}
    sku_to_parent = _SkuMap(
        FinalPrice.objects.filter(business=business, sku_id__in=skus)
        .select_related("parent")
        .values_list("sku_id", "parent__item_id")
    ) if skus else _SkuMap()

    for row in serialized:
        row["is_blocked"] = (row.get("customer_name", ""), row.get("customer_pincode", "")) in blocked_set
        row["parent_sku"] = sku_to_parent.get(row.get("sku")) or None

    return Response({
        "total":     total,
        "page":      page,
        "page_size": page_size,
        "results":   serialized,
    })


@api_view(["GET"])
def label_couriers_summary(request, business_id):
    """
    Courier-wise order count for a date range.
    Query params: date (single day), date_from, date_to
    No date params = return all records.
    Also returns the list of available uploaded dates for the date-picker.
    """
    business = get_authorized_business(request, business_id)
    date_single = request.GET.get("date", "")
    date_from   = request.GET.get("date_from", "")
    date_to     = request.GET.get("date_to", "")

    qs = _scope_labels(request, LabelOrder.objects.filter(business=business))
    if date_single:
        qs = qs.filter(uploaded_date=date_single)
        filter_label = date_single
    elif date_from or date_to:
        if date_from:
            qs = qs.filter(uploaded_date__gte=date_from)
        if date_to:
            qs = qs.filter(uploaded_date__lte=date_to)
        filter_label = f"{date_from or '…'} → {date_to or '…'}"
    else:
        filter_label = "All"

    courier_rows = list(
        qs.values("courier_name")
        .annotate(
            count       = Count("order_id"),
            prepaid     = Count("order_id", filter=DQ(payment_type="Prepaid")),
            cod         = Count("order_id", filter=DQ(payment_type="COD")),
            total_items = Sum("qty"),
        )
        .order_by("-count")
    )

    sku_rows = list(
        qs.values("sku")
        .annotate(count=Count("order_id"), total_items=Sum("qty"))
        .order_by("-count")
    )

    available_dates = list(
        _scope_labels(request, LabelOrder.objects.filter(business=business))
        .values_list("uploaded_date", flat=True)
        .distinct()
        .order_by("-uploaded_date")
    )

    return Response({
        "filter":          filter_label,
        "total":           qs.count(),
        "courier_summary": courier_rows,
        "sku_summary":     sku_rows,
        "available_dates": [str(d) for d in available_dates],
    })


@api_view(["GET"])
def label_batch_history(request, business_id):
    """
    Day-by-day record of labels processed, broken down by delivery partner —
    "on this date we processed N orders, this many via each courier". Computed
    live from LabelOrder (uploaded_date + courier_name are already stored and
    indexed per label), not a separate snapshot table, so it can never drift
    from what's actually on file — re-processing a date's labels just updates
    the same rows and the history reflects that automatically.

    Query params: date_from, date_to (both optional; unfiltered = full history).
    """
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")

    qs = _scope_labels(request, LabelOrder.objects.filter(business=business))
    if date_from:
        qs = qs.filter(uploaded_date__gte=date_from)
    if date_to:
        qs = qs.filter(uploaded_date__lte=date_to)

    rows = (
        qs.values("uploaded_date", "courier_name")
        .annotate(count=Count("order_id"), total_items=Sum("qty"))
    )

    days: dict = {}
    courier_totals: dict = {}
    for r in rows:
        d = r["uploaded_date"].isoformat() if r["uploaded_date"] else "unknown"
        courier = r["courier_name"] or "Unknown"
        count = r["count"]
        day = days.setdefault(d, {"date": d, "total": 0, "total_items": 0, "couriers": []})
        day["couriers"].append({"courier_name": courier, "count": count, "total_items": r["total_items"] or 0})
        day["total"] += count
        day["total_items"] += r["total_items"] or 0
        courier_totals[courier] = courier_totals.get(courier, 0) + count

    for day in days.values():
        day["couriers"].sort(key=lambda c: -c["count"])

    return Response({
        "days": sorted(days.values(), key=lambda d: d["date"], reverse=True),
        "courier_totals": sorted(
            [{"courier_name": c, "count": n} for c, n in courier_totals.items()],
            key=lambda x: -x["count"],
        ),
        "total_labels": sum(courier_totals.values()),
    })


# The hour a new packing / labels day starts (IST): the day runs 1 pm to 1 pm.
PACKING_DAY_STARTS = 13


def _packing_day_window(day):
    """(start, end) aware datetimes of a packing day: 1 pm of `day` to 1 pm of
    the next day — so counts start fresh at 1 pm."""
    start = timezone.make_aware(datetime.combine(day, time(PACKING_DAY_STARTS, 0)))
    return start, start + timedelta(days=1)


def _current_business_date():
    """
    A 1 pm-to-1 pm "business day", not midnight-to-midnight: before 1 pm,
    "today" is still yesterday's date, since a batch processed late at night
    and topped up the next morning before 1 pm is one night's work. Shared by
    label_today_summary / label_today_reset and BulkLabelsTab's date-picker
    default (see businessDateISO() there) so both sides agree on which date
    "today" means at any given moment.
    """
    now = timezone.localtime()
    return now.date() if now.hour >= PACKING_DAY_STARTS else now.date() - timedelta(days=1)


def _compute_label_today_summary(business, business_date, platform=None):
    """
    Labels processed for `business_date`, honouring a manual reset checkpoint
    if one was set for that date (see label_today_reset) — in that case only
    rows touched since the reset count, and 0 is a real answer, not "nothing
    happened yet, fall back". Without a reset, falls back to the most recent
    date at or before `business_date` that actually has rows — however many
    separate batches make it up — so the KPI doesn't drop to a misleading 0
    the moment the clock crosses into a new business day with nothing in it.
    """
    # Each marketplace has its own "today" and its own reset; platform=None is
    # the combined count the dashboard shows.
    scope = {"platform": platform} if platform else {}
    reset = LabelDayReset.objects.filter(
        business=business, business_date=business_date, platform=platform or "all").first()
    if reset:
        target_date = business_date
        qs = LabelOrder.objects.filter(
            business=business, uploaded_date=business_date, updated_at__gte=reset.reset_at, **scope,
        )
    else:
        target_date = (
            LabelOrder.objects
            .filter(business=business, uploaded_date__lte=business_date, **scope)
            .aggregate(d=Max("uploaded_date"))["d"]
        )
        if target_date is None:
            return {"business_date": business_date.isoformat(), "total": 0, "total_items": 0, "couriers": [], "reset_at": None}
        qs = LabelOrder.objects.filter(business=business, uploaded_date=target_date, **scope)

    courier_rows = list(
        qs.values("courier_name")
        .annotate(count=Count("order_id"), total_items=Sum("qty"))
        .order_by("-count")
    )

    return {
        "business_date": target_date.isoformat(),
        "total":         qs.count(),
        "total_items":   qs.aggregate(v=Sum("qty"))["v"] or 0,
        "couriers": [
            {
                "courier_name": r["courier_name"] or "Unknown",
                "count":        r["count"],
                "total_items":  r["total_items"] or 0,
            }
            for r in courier_rows
        ],
        "reset_at": reset.reset_at.isoformat() if reset else None,
    }


@api_view(["GET"])
def label_today_summary(request, business_id):
    """
    Labels processed for the CURRENT business day — for the Overview
    dashboard's "how many will the courier pick up today" quick-check, not the
    lifetime total (that's label_batch_history / the Labels page). See
    _current_business_date / _compute_label_today_summary for the rules.
    """
    business = get_authorized_business(request, business_id)
    return Response(_compute_label_today_summary(business, _current_business_date(),
                                                 _label_view_platform(request)))


@api_view(["POST"])
def label_today_reset(request, business_id):
    """
    Manual checkpoint: "everything processed so far today has been handed to
    the courier — start counting from zero again for the rest of this
    business day." Doesn't touch any LabelOrder row, just records when the
    reset happened for today's business date; label_today_summary then only
    counts rows saved/updated after that moment. Returns the (now fresh)
    summary so the caller can update its display immediately.
    """
    business = get_authorized_business(request, business_id)
    business_date = _current_business_date()
    platform = _label_view_platform(request)
    LabelDayReset.objects.update_or_create(
        business=business, business_date=business_date, platform=platform or "all")
    return Response(_compute_label_today_summary(business, business_date, platform))


@api_view(["GET"])
def label_duplicate_customers(request, business_id):
    """
    Find repeat customers by ADDRESS (city + state + pincode) — NOT by name.
    Returns addresses that appear in more than one LabelOrder.

    For each duplicate address, returns every order's full details so the
    frontend can display a complete history drawer.

    Query params: date_from, date_to (optional)
    """
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to",   "")

    # Step 1: addresses that appear in the selected period
    period_qs = _scope_labels(request, LabelOrder.objects.filter(business=business)).exclude(customer_pincode="").exclude(customer_city="")
    if date_from:
        period_qs = period_qs.filter(uploaded_date__gte=date_from)
    if date_to:
        period_qs = period_qs.filter(uploaded_date__lte=date_to)

    # Step 2: find which (pincode, city, state) tuples appear > 1 time all-time,
    # but only for addresses that show up in the requested period.
    period_addrs = set(
        period_qs.values_list("customer_pincode", "customer_city", "customer_state").distinct()
    )
    if not period_addrs:
        return Response({"total": 0, "results": []})

    from django.db.models import Q
    addr_filter = Q()
    for pin, city, state in period_addrs:
        addr_filter |= Q(customer_pincode=pin, customer_city=city, customer_state=state)

    all_time_qs = _scope_labels(request, LabelOrder.objects.filter(addr_filter, business=business))

    # Aggregate per address
    addr_agg = list(
        all_time_qs
        .values("customer_pincode", "customer_city", "customer_state")
        .annotate(
            order_count=Count("order_id"),
            first_ordered=Min("uploaded_date"),
            last_ordered=Max("uploaded_date"),
        )
        .filter(order_count__gt=1)
        .order_by("-order_count")
    )

    results = []
    for agg in addr_agg:
        pin   = agg["customer_pincode"]
        city  = agg["customer_city"]
        state = agg["customer_state"]
        orders = list(
            LabelOrder.objects
            .filter(business=business, customer_pincode=pin, customer_city=city, customer_state=state)
            .values(
                "order_id", "customer_name", "customer_city", "customer_state",
                "customer_pincode", "uploaded_date", "courier_name", "awb_number",
                "payment_type", "sku", "qty", "is_packed",
            )
            .order_by("-uploaded_date")
        )
        results.append({
            "address_key":      f"{city}, {state} – {pin}",
            "customer_pincode": pin,
            "customer_city":    city,
            "customer_state":   state,
            "order_count":      agg["order_count"],
            "first_ordered":    str(agg["first_ordered"]),
            "last_ordered":     str(agg["last_ordered"]),
            "orders":           orders,
        })

    return Response({"total": len(results), "results": results})


@api_view(["GET"])
def label_customer_history(request, business_id):
    """
    Full order + settlement history for one customer.

    Query params (at least one required):
      name    – customer name (case-insensitive exact match)
      pincode – customer pincode (exact)

    Joins:
      LabelOrder  →  Order        (via order_id = sub_order_no) for delivery status
      LabelOrder  →  OrderPayment (via order_id = sub_order_no) for settlement
    """
    from datetime import date as _date, datetime as _datetime

    business = get_authorized_business(request, business_id)
    name    = request.GET.get("name", "").strip()
    pincode = request.GET.get("pincode", "").strip()
    address = request.GET.get("address", "").strip()

    if not name and not pincode and not address:
        return Response({"error": "Provide at least name, pincode or address."}, status=400)

    qs = _scope_labels(request, LabelOrder.objects.filter(business=business))
    if name:
        qs = qs.filter(customer_name__iexact=name)
    if pincode:
        qs = qs.filter(customer_pincode=pincode)
    # Address narrows a same-name match down to one household. Optional and
    # additive, so existing name/pincode-only callers behave exactly as before.
    if address:
        qs = qs.filter(customer_address=address)

    label_list = list(qs.order_by("-uploaded_date").values())
    if not label_list:
        return Response({"orders": [], "summary": {}, "customer_name": name})

    order_ids = [r["order_id"] for r in label_list]

    # Join OrderPayment
    payment_map = {
        p.sub_order_no: {
            "live_order_status":  p.live_order_status or "",
            "settlement_amount":  float(p.final_settlement_amount or 0),
            "total_sale_amount":  float(p.total_sale_amount or 0),
            "payment_date":       str(p.payment_date) if p.payment_date else None,
        }
        for p in OrderPayment.objects.filter(business=business, sub_order_no__in=order_ids)
    }

    # Join Order (lifecycle status)
    status_map = {
        o.sub_order_no: o.reason_for_credit_entry
        for o in Order.objects.filter(business=business, sub_order_no__in=order_ids)
    }

    # ── Enrich and accumulate ────────────────────────────────────────────────
    delivered = rto = cancelled = settled_count = 0
    total_settlement = 0.0
    enriched = []

    for lo in label_list:
        oid             = lo["order_id"]
        pmt             = payment_map.get(oid)
        delivery_status = status_map.get(oid, "")
        is_settled      = oid in payment_map
        amt             = pmt["settlement_amount"] if pmt else None

        if delivery_status == "DELIVERED":
            delivered += 1
        elif delivery_status == "RTO_COMPLETE":
            rto += 1
        elif delivery_status == "CANCELLED":
            cancelled += 1

        if is_settled:
            settled_count    += 1
            total_settlement += (amt or 0)

        # Serialize dates to strings
        row = {}
        for k, v in lo.items():
            if isinstance(v, (_date, _datetime)):
                row[k] = str(v)
            else:
                row[k] = v

        row.update({
            "delivery_status":   delivery_status,
            "live_order_status": pmt["live_order_status"] if pmt else "",
            "settlement_amount": amt,
            "total_sale_amount": pmt["total_sale_amount"] if pmt else None,
            "payment_date":      pmt["payment_date"] if pmt else None,
            "is_settled":        is_settled,
        })
        enriched.append(row)

    first = label_list[0]
    total = len(label_list)

    return Response({
        "customer_name":    first.get("customer_name", ""),
        "customer_address": first.get("customer_address", ""),
        "customer_city":    first.get("customer_city", ""),
        "customer_state":   first.get("customer_state", ""),
        "customer_pincode": first.get("customer_pincode", ""),
        "summary": {
            "total_orders":     total,
            "total_items":      sum(r.get("qty", 1) for r in label_list),
            "delivered":        delivered,
            "rto":              rto,
            "cancelled":        cancelled,
            "pending":          total - delivered - rto - cancelled,
            "settled_count":    settled_count,
            "total_settlement": round(total_settlement, 2),
        },
        "orders": enriched,
    })


def _log_inventory(business, entity_type, entity_id, action, description,
                   parent_sku_id="", quantity_change=None, metadata=None):
    """Write one immutable audit-log entry."""
    InventoryLog.objects.create(
        business=business,
        entity_type=entity_type,
        entity_id=str(entity_id),
        action=action,
        parent_sku_id=parent_sku_id or "",
        quantity_change=quantity_change,
        description=description,
        metadata=metadata or {},
    )

# ── Purchases & Inventory ─────────────────────────────────────────────────────

def _purchase_bills_qs(business):
    """Bills with items and each item's parent preloaded (avoids N+1 when
    resolving the parent's item_id name for display)."""
    return PurchaseBill.objects.filter(business=business).prefetch_related(
        Prefetch("items", queryset=PurchaseItem.objects.select_related("parent_sku"))
    )


def _bill_to_dict(bill):
    """Serialize a PurchaseBill (with pre-fetched items) to a plain dict.

    parent_sku_id is exposed as the parent's item_id string (the human name),
    not the surrogate FK id, so the UI shows/round-trips the SKU name.
    """
    total = Decimal("0")
    items = []
    for item in bill.items.all():
        item_total = item.quantity * item.price_per_unit if not item.is_exchange else Decimal("0")
        total += item_total
        items.append({
            "id":                  item.id,
            "parent_sku_id":       item.parent_sku.item_id if item.parent_sku_id else None,
            "product_description": item.product_description,
            "quantity":            item.quantity,
            "price_per_unit":      str(item.price_per_unit),
            "is_exchange":         item.is_exchange,
            "total_amount":        str(item_total),
        })
    return {
        "id":           bill.id,
        "date":         str(bill.date),
        "seller_name":  bill.seller_name,
        "bill_number":  bill.bill_number,
        "notes":        bill.notes,
        "total_amount": str(total),
        "items":        items,
        "created_at":   bill.created_at.isoformat(),
    }


@api_view(["GET", "POST"])
def purchases_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        qs = _purchase_bills_qs(business).order_by("-date", "-created_at")
        date_from = request.GET.get("date_from")
        date_to   = request.GET.get("date_to")
        seller    = request.GET.get("seller", "").strip()
        if date_from:
            qs = qs.filter(date__gte=date_from)
        if date_to:
            qs = qs.filter(date__lte=date_to)
        if seller:
            qs = qs.filter(seller_name__icontains=seller)
        bills = [_bill_to_dict(b) for b in qs]
        return Response({"results": bills, "total": len(bills)})

    # POST — create new bill with nested items
    data = request.data
    with transaction.atomic():
        bill = PurchaseBill.objects.create(
            business=business,
            date=data["date"],
            seller_name=data["seller_name"],
            bill_number=data.get("bill_number", ""),
            notes=data.get("notes", ""),
        )
        for it in data.get("items", []):
            # parent_sku arrives as the parent's item_id string; resolve it to
            # the business-scoped ParentItemPrice object (None if unlinked/new).
            PurchaseItem.objects.create(
                business=business,
                bill=bill,
                parent_sku=_resolve_parent(it.get("parent_sku_id"), business),
                product_description=it.get("product_description", ""),
                quantity=int(it["quantity"]),
                price_per_unit=Decimal(str(it["price_per_unit"])),
                is_exchange=bool(it.get("is_exchange", False)),
            )
    bill.refresh_from_db()
    for it in bill.items.select_related("parent_sku").all():
        if it.parent_sku_id:
            parent_name = it.parent_sku.item_id
            _log_inventory(
                business,
                "PURCHASE", it.id, "CREATE",
                f"Added {it.quantity} units of {parent_name} from {bill.seller_name}",
                parent_sku_id=parent_name,
                quantity_change=it.quantity,
                metadata={"bill_id": bill.id, "price_per_unit": str(it.price_per_unit), "is_exchange": it.is_exchange},
            )
    return Response(_bill_to_dict(_purchase_bills_qs(business).get(pk=bill.pk)), status=201)


@api_view(["GET", "PUT", "DELETE"])
def purchase_detail(request, business_id, bill_id):
    business = get_authorized_business(request, business_id)
    try:
        bill = PurchaseBill.objects.prefetch_related("items").get(pk=bill_id, business=business)
    except PurchaseBill.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        return Response(_bill_to_dict(bill))

    if request.method == "PUT":
        data = request.data
        with transaction.atomic():
            bill.date        = data.get("date", bill.date)
            bill.seller_name = data.get("seller_name", bill.seller_name)
            bill.bill_number = data.get("bill_number", bill.bill_number)
            bill.notes       = data.get("notes", bill.notes)
            bill.save()
            # Replace all items
            bill.items.all().delete()
            for it in data.get("items", []):
                PurchaseItem.objects.create(
                    business=business,
                    bill=bill,
                    parent_sku=_resolve_parent(it.get("parent_sku_id"), business),
                    product_description=it.get("product_description", ""),
                    quantity=int(it["quantity"]),
                    price_per_unit=Decimal(str(it["price_per_unit"])),
                    is_exchange=bool(it.get("is_exchange", False)),
                )
        bill = _purchase_bills_qs(business).get(pk=bill_id)
        return Response(_bill_to_dict(bill))

    # DELETE
    bill.delete()
    return Response({"message": "Deleted"})


@api_view(["GET"])
def purchase_pdf(request, business_id, bill_id):
    """Generate and stream a PDF receipt for one purchase bill."""
    from io import BytesIO
    from django.http import HttpResponse
    from reportlab.lib.pagesizes import A4
    from reportlab.lib import colors
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import (
        SimpleDocTemplate, Table, TableStyle, Paragraph, Spacer, HRFlowable,
    )
    from reportlab.lib.enums import TA_CENTER, TA_RIGHT

    business = get_authorized_business(request, business_id)
    try:
        bill = PurchaseBill.objects.prefetch_related("items").get(pk=bill_id, business=business)
    except PurchaseBill.DoesNotExist:
        return HttpResponse("Not found", status=404)

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=20*mm, rightMargin=20*mm,
        topMargin=18*mm, bottomMargin=18*mm,
    )
    W = A4[0] - 40*mm  # usable width

    orange = colors.HexColor("#E8510A")
    gray50 = colors.HexColor("#F9FAFB")
    gray200 = colors.HexColor("#E5E7EB")
    gray700 = colors.HexColor("#374151")

    title_style  = ParagraphStyle("title",  fontSize=20, fontName="Helvetica-Bold", textColor=orange, spaceAfter=2)
    sub_style    = ParagraphStyle("sub",    fontSize=10, fontName="Helvetica",      textColor=colors.HexColor("#6B7280"), spaceAfter=4)
    label_style  = ParagraphStyle("lbl",    fontSize=9,  fontName="Helvetica-Bold", textColor=gray700)
    value_style  = ParagraphStyle("val",    fontSize=9,  fontName="Helvetica",      textColor=gray700)
    total_style  = ParagraphStyle("tot",    fontSize=12, fontName="Helvetica-Bold", textColor=orange, alignment=TA_RIGHT)

    elems = []

    # Header
    # Brand header: Rudam + bill title on same line
    brand_style = ParagraphStyle("brand", fontSize=26, fontName="Helvetica-Bold",
                                  textColor=colors.HexColor("#E8510A"), spaceAfter=0)
    tagline_style = ParagraphStyle("tagline", fontSize=9, fontName="Helvetica",
                                   textColor=colors.HexColor("#9CA3AF"), spaceAfter=6)
    brand_tbl = Table(
        [[Paragraph("RUDAM", brand_style), Paragraph("PURCHASE BILL", title_style)]],
        colWidths=[W * 0.4, W * 0.6],
    )
    brand_tbl.setStyle(TableStyle([
        ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
        ("ALIGN",  (1, 0), (1, 0),  "RIGHT"),
    ]))
    elems.append(brand_tbl)
    elems.append(Paragraph("Official Purchase Record", tagline_style))
    elems.append(HRFlowable(width=W, thickness=1, color=orange, spaceAfter=10))

    # Meta info table (left: labels, right: values)
    bill_no_display = bill.bill_number or f"#{bill.id}"
    meta = [
        [Paragraph("Bill No:", label_style),   Paragraph(bill_no_display, value_style),
         Paragraph("Date:", label_style),       Paragraph(str(bill.date), value_style)],
        [Paragraph("Seller:", label_style),     Paragraph(bill.seller_name, value_style),
         Paragraph("", label_style),            Paragraph("", value_style)],
    ]
    if bill.notes:
        meta.append([Paragraph("Notes:", label_style), Paragraph(bill.notes, value_style), Paragraph("", label_style), Paragraph("", value_style)])
    meta_tbl = Table(meta, colWidths=[22*mm, W/2 - 22*mm, 22*mm, W/2 - 22*mm])
    meta_tbl.setStyle(TableStyle([
        ("VALIGN",    (0, 0), (-1, -1), "TOP"),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    elems.append(meta_tbl)
    elems.append(Spacer(1, 10))
    elems.append(HRFlowable(width=W, thickness=0.5, color=gray200, spaceAfter=8))

    # Items table
    col_w = [W * f for f in (0.20, 0.35, 0.10, 0.15, 0.15, 0.05)]
    hdr = [
        Paragraph("<b>SKU</b>", label_style),
        Paragraph("<b>Description</b>", label_style),
        Paragraph("<b>Qty</b>", label_style),
        Paragraph("<b>Price/Unit</b>", label_style),
        Paragraph("<b>Total</b>", label_style),
        Paragraph("<b>Exch</b>", label_style),
    ]
    rows = [hdr]
    grand_total = Decimal("0")
    for item in bill.items.select_related("parent_sku").all():
        line_total = item.quantity * item.price_per_unit if not item.is_exchange else Decimal("0")
        grand_total += line_total
        rows.append([
            Paragraph((item.parent_sku.item_id if item.parent_sku_id else None) or "—", value_style),
            Paragraph(item.product_description or "—", value_style),
            Paragraph(str(item.quantity), value_style),
            Paragraph(f"₹{item.price_per_unit}", value_style),
            Paragraph(f"₹{line_total}", value_style),
            Paragraph("Y" if item.is_exchange else "N", value_style),
        ])
    # Total row
    rows.append([
        Paragraph("", value_style), Paragraph("", value_style),
        Paragraph("", value_style), Paragraph("<b>TOTAL</b>", label_style),
        Paragraph(f"<b>₹{grand_total}</b>", label_style),
        Paragraph("", value_style),
    ])

    items_tbl = Table(rows, colWidths=col_w)
    items_tbl.setStyle(TableStyle([
        ("BACKGROUND",    (0, 0), (-1, 0),  gray50),
        ("GRID",          (0, 0), (-1, -2), 0.4, gray200),
        ("LINEABOVE",     (0, -1), (-1, -1), 1, orange),
        ("BACKGROUND",    (0, -1), (-1, -1), colors.HexColor("#FFF0EA")),
        ("TOPPADDING",    (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING",   (0, 0), (-1, -1), 5),
        ("RIGHTPADDING",  (0, 0), (-1, -1), 5),
        ("VALIGN",        (0, 0), (-1, -1), "TOP"),
    ]))
    elems.append(items_tbl)
    elems.append(Spacer(1, 14))

    # Grand total callout
    elems.append(Paragraph(f"Grand Total: ₹{grand_total}", total_style))
    elems.append(Spacer(1, 6))
    elems.append(HRFlowable(width=W, thickness=0.5, color=gray200))
    elems.append(Spacer(1, 8))
    elems.append(Paragraph("Rudam — Generated by Meesho Profit Tracker", sub_style))

    doc.build(elems)
    buf.seek(0)
    filename = f"purchase_bill_{bill.bill_number or bill.id}.pdf"
    resp = HttpResponse(buf.read(), content_type="application/pdf")
    resp["Content-Disposition"] = f'attachment; filename="{filename}"'
    return resp


@api_view(["GET"])
def inventory_view(request, business_id):
    """
    Compute current stock per parent SKU:
      current_stock = purchased_qty (non-exchange) - sold_qty (DELIVERED) + rto_qty (RTO_COMPLETE) + net_adjustments
    Also returns parent SKUs that have only adjustments (no purchases) so manual-only SKUs appear.
    """
    from django.db.models import ExpressionWrapper, F, DecimalField as DField

    business = get_authorized_business(request, business_id)

    # 1. Purchases per parent SKU
    purchase_agg = (
        PurchaseItem.objects
        .filter(business=business, is_exchange=False, parent_sku__isnull=False)
        .values("parent_sku_id")
        .annotate(
            purchased_qty=Sum("quantity"),
            purchase_value=Sum(
                ExpressionWrapper(F("quantity") * F("price_per_unit"), output_field=DField(max_digits=14, decimal_places=2))
            ),
        )
    )
    purchased_by_parent = {
        r["parent_sku_id"]: {"qty": r["purchased_qty"], "value": r["purchase_value"]}
        for r in purchase_agg
    }

    # 2. Manual adjustments per parent SKU
    adj_agg = (
        InventoryAdjustment.objects
        .filter(business=business)
        .values("parent_sku_id")
        .annotate(net_adj=Sum("quantity"))
    )
    adj_by_parent = {r["parent_sku_id"]: r["net_adj"] for r in adj_agg}

    # Merge: all parent SKUs that appear in either purchases or adjustments
    all_parent_ids = set(purchased_by_parent.keys()) | set(adj_by_parent.keys())
    if not all_parent_ids:
        return Response({"results": [], "total": 0})

    # Map surrogate parent id -> human item_id (name) for display.
    parent_name = dict(
        ParentItemPrice.objects.filter(business=business, id__in=all_parent_ids)
        .values_list("id", "item_id")
    )

    # 3. Map child SKU → parent SKU. Case-insensitive, because step 5 rolls up
    # using the *orders* spelling of the SKU, which doesn't always match the
    # pricing row's — a plain dict dropped those quantities from the parent.
    sku_to_parent = _SkuMap(
        FinalPrice.objects
        .filter(business=business, parent_id__in=all_parent_ids)
        .values_list("sku_id", "parent_id")
    )

    # 4. Sold qty (DELIVERED) and returned qty (RTO_COMPLETE) per child SKU
    child_skus = list(sku_to_parent.keys())
    delivered_by_sku = dict(
        Order.objects
        .filter(business=business, reason_for_credit_entry="DELIVERED", sku__in=child_skus)
        .values("sku")
        .annotate(qty=Sum("quantity"))
        .values_list("sku", "qty")
    )
    rto_by_sku = dict(
        Order.objects
        .filter(business=business, reason_for_credit_entry="RTO_COMPLETE", sku__in=child_skus)
        .values("sku")
        .annotate(qty=Sum("quantity"))
        .values_list("sku", "qty")
    )

    # 5. Roll up child → parent
    sold_by_parent = {}
    rto_by_parent  = {}
    for sku, qty in delivered_by_sku.items():
        parent = sku_to_parent.get(sku)
        if parent:
            sold_by_parent[parent] = sold_by_parent.get(parent, 0) + qty
    for sku, qty in rto_by_sku.items():
        parent = sku_to_parent.get(sku)
        if parent:
            rto_by_parent[parent] = rto_by_parent.get(parent, 0) + qty

    # 6. Last purchase date per parent SKU
    last_purchase = dict(
        PurchaseItem.objects
        .filter(business=business, parent_sku_id__in=all_parent_ids)
        .values("parent_sku_id")
        .annotate(last=Max("bill__date"))
        .values_list("parent_sku_id", "last")
    )

    results = []
    for parent_id in all_parent_ids:
        pdata    = purchased_by_parent.get(parent_id, {"qty": 0, "value": Decimal("0")})
        purchased = pdata["qty"]
        sold      = sold_by_parent.get(parent_id, 0)
        rto       = rto_by_parent.get(parent_id, 0)
        net_adj   = adj_by_parent.get(parent_id, 0)
        results.append({
            "sku_id":          parent_name.get(parent_id, str(parent_id)),
            "purchased_qty":   purchased,
            "sold_qty":        sold,
            "rto_qty":         rto,
            "adjustment_qty":  net_adj,
            "current_stock":   purchased - sold + rto + net_adj,
            "purchase_value":  str(pdata["value"] or 0),
            "last_purchase":   str(last_purchase.get(parent_id, "")),
        })

    results.sort(key=lambda r: r["current_stock"])
    return Response({"results": results, "total": len(results)})


@api_view(["GET", "POST"])
def inventory_adjustment_list(request, business_id):
    """List or create manual inventory adjustments for a parent SKU."""
    business = get_authorized_business(request, business_id)
    parent_sku_id = request.GET.get("parent_sku", "").strip() if request.method == "GET" else request.data.get("parent_sku_id", "").strip()

    if request.method == "GET":
        if not parent_sku_id:
            return Response({"error": "parent_sku required"}, status=400)
        adjs = InventoryAdjustment.objects.filter(business=business, parent_sku__item_id=parent_sku_id).order_by("-date", "-created_at")
        results = [{
            "id":         a.id,
            "quantity":   a.quantity,
            "reason":     a.reason,
            "reason_display": dict(InventoryAdjustment.REASON_CHOICES).get(a.reason, a.reason),
            "notes":      a.notes,
            "date":       str(a.date),
            "created_at": a.created_at.isoformat(),
        } for a in adjs]
        return Response({"results": results, "total": len(results)})

    # POST
    data = request.data
    parent_sku_id = data.get("parent_sku_id", "").strip()
    if not parent_sku_id:
        return Response({"error": "parent_sku_id required"}, status=400)
    try:
        qty = int(data.get("quantity", 0))
    except (TypeError, ValueError):
        return Response({"error": "quantity must be an integer"}, status=400)
    if qty == 0:
        return Response({"error": "quantity cannot be zero"}, status=400)

    parent = ParentItemPrice.objects.filter(item_id=parent_sku_id, business=business).first()
    if not parent:
        return Response({"error": f"Parent SKU '{parent_sku_id}' not found"}, status=404)

    adj = InventoryAdjustment.objects.create(
        business=business,
        parent_sku=parent,
        quantity=qty,
        reason=data.get("reason", "OTHER"),
        notes=data.get("notes", ""),
        date=data.get("date"),
    )
    _log_inventory(
        business,
        "ADJUSTMENT", adj.id, "CREATE",
        f"Manual adjustment: {'+' if adj.quantity >= 0 else ''}{adj.quantity} units of {parent_sku_id} ({adj.reason})",
        parent_sku_id=parent_sku_id,
        quantity_change=adj.quantity,
        metadata={"reason": adj.reason, "notes": adj.notes},
    )
    return Response({
        "id":         adj.id,
        "quantity":   adj.quantity,
        "reason":     adj.reason,
        "reason_display": dict(InventoryAdjustment.REASON_CHOICES).get(adj.reason, adj.reason),
        "notes":      adj.notes,
        "date":       str(adj.date),
        "created_at": adj.created_at.isoformat(),
    }, status=201)


@api_view(["PUT", "DELETE"])
def inventory_adjustment_detail(request, business_id, adj_id):
    """Update or delete a single inventory adjustment."""
    business = get_authorized_business(request, business_id)
    try:
        adj = InventoryAdjustment.objects.get(pk=adj_id, business=business)
    except InventoryAdjustment.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    apname = adj.parent_sku.item_id if adj.parent_sku_id else ""

    if request.method == "PUT":
        data = request.data
        try:
            qty = int(data.get("quantity", adj.quantity))
        except (TypeError, ValueError):
            return Response({"error": "quantity must be an integer"}, status=400)
        if qty == 0:
            return Response({"error": "quantity cannot be zero"}, status=400)
        adj.quantity = qty
        adj.reason   = data.get("reason", adj.reason)
        adj.notes    = data.get("notes", adj.notes)
        if data.get("date"):
            adj.date = data["date"]
        adj.save()
        _log_inventory(
            business,
            "ADJUSTMENT", adj.id, "UPDATE",
            f"Updated adjustment for {apname}: qty→{adj.quantity} reason={adj.reason}",
            parent_sku_id=apname,
            quantity_change=adj.quantity,
        )
        return Response({
            "id":           adj.id,
            "quantity":     adj.quantity,
            "reason":       adj.reason,
            "reason_display": dict(InventoryAdjustment.REASON_CHOICES).get(adj.reason, adj.reason),
            "notes":        adj.notes,
            "date":         str(adj.date),
            "created_at":   adj.created_at.isoformat(),
        })

    # DELETE
    _log_inventory(
        business,
        "ADJUSTMENT", adj.id, "DELETE",
        f"Deleted adjustment: {apname} {adj.quantity} ({adj.reason})",
        parent_sku_id=apname,
        quantity_change=-adj.quantity,
    )
    adj.delete()
    return Response({"message": "Deleted"})


@api_view(["POST"])
def inventory_create_sku(request, business_id):
    """Create a new Parent SKU directly from the inventory screen."""
    business = get_authorized_business(request, business_id)
    data = request.data
    sku_id = (data.get("sku_id") or "").strip()
    if not sku_id:
        return Response({"error": "sku_id is required"}, status=400)
    if ParentItemPrice.objects.filter(item_id=sku_id, business=business).exists():
        return Response({"error": f"Parent SKU '{sku_id}' already exists"}, status=409)

    with transaction.atomic():
        parent = ParentItemPrice.objects.create(
            business=business,
            item_id=sku_id,
            item_price=data.get("item_price") or None,
            tax_percent=data.get("tax_percent") or None,
            packaging_cost=data.get("packaging_cost") or None,
            final_price=data.get("final_price") or None,
        )
        _log_inventory(business, "SKU", parent.item_id, "CREATE", f"Created Parent SKU: {parent.item_id}", parent_sku_id=parent.item_id)
        # Optional: add initial stock as a purchase bill
        init_qty = int(data.get("initial_qty") or 0)
        if init_qty > 0:
            price_per_unit = Decimal(str(data.get("initial_price") or "0"))
            bill = PurchaseBill.objects.create(
                business=business,
                date=data.get("initial_date") or timezone.now().date(),
                seller_name=data.get("initial_seller") or "Opening Stock",
                bill_number="",
                notes="Initial stock — created from Inventory",
            )
            PurchaseItem.objects.create(
                business=business,
                bill=bill,
                parent_sku=parent,
                product_description="Opening stock",
                quantity=init_qty,
                price_per_unit=price_per_unit,
                is_exchange=False,
            )

    return Response({"sku_id": parent.item_id, "message": "Created"}, status=201)


# ── Inventory Labels / Barcodes & Packed Stock ────────────────────────────────

@api_view(["GET"])
def inventory_labels_list(request, business_id):
    """
    Parent SKUs available for label/barcode printing. The barcode encodes the
    SKU id itself (no separate code system) — this just lists SKUs plus their
    current packed-stock count so the tab can show what's already labelled.
    """
    business = get_authorized_business(request, business_id)
    search = request.GET.get("search", "").strip()
    qs = ParentItemPrice.objects.filter(business=business)
    if search:
        qs = qs.filter(item_id__icontains=search)
    parents = list(qs.values("id", "item_id").order_by("item_id"))
    parent_ids = [p["id"] for p in parents]

    packed_by_parent = dict(
        PackedStockEvent.objects.filter(business=business, parent_sku_id__in=parent_ids)
        .values("parent_sku_id").annotate(total=Sum("quantity"))
        .values_list("parent_sku_id", "total")
    )

    results = [{
        "sku_id":       p["item_id"],
        "code":         p["item_id"],
        "packed_stock": packed_by_parent.get(p["id"], 0) or 0,
    } for p in parents]

    return Response({"results": results, "total": len(results)})


@api_view(["GET", "POST"])
def packed_stock_list(request, business_id):
    """
    GET: current packed-stock total per parent SKU + recent scan/entry events.
    POST: record one scan/entry event against a SKU's printed barcode —
    {code, quantity, notes}. quantity may be negative to correct a mistake.
    """
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        totals = (
            PackedStockEvent.objects.filter(business=business)
            .values("parent_sku__item_id").annotate(total=Sum("quantity"))
        )
        events = list(
            PackedStockEvent.objects.filter(business=business)
            .select_related("parent_sku").order_by("-created_at")[:50]
        )
        return Response({
            "totals": [
                {"sku_id": t["parent_sku__item_id"], "packed_stock": t["total"]}
                for t in totals if t["total"]
            ],
            "events": [{
                "id":         e.id,
                "sku_id":     e.parent_sku.item_id,
                "quantity":   e.quantity,
                "notes":      e.notes,
                "created_at": e.created_at.isoformat(),
            } for e in events],
        })

    data = request.data
    code = (data.get("code") or "").strip()
    if not code:
        return Response({"error": "code is required"}, status=400)
    try:
        qty = int(data.get("quantity", 1))
    except (TypeError, ValueError):
        return Response({"error": "quantity must be an integer"}, status=400)
    if qty == 0:
        return Response({"error": "quantity cannot be zero"}, status=400)

    parent = ParentItemPrice.objects.filter(business=business, item_id=code).first()
    if not parent:
        return Response({"error": f"No SKU found for code '{code}'"}, status=404)

    event = PackedStockEvent.objects.create(
        business=business, parent_sku=parent, quantity=qty,
        code_scanned=code, notes=(data.get("notes") or "").strip(),
    )
    _log_inventory(
        business, "PACKED_STOCK", event.id, "CREATE",
        f"{'Packed' if qty > 0 else 'Removed'} {abs(qty)} units of {parent.item_id}",
        parent_sku_id=parent.item_id, quantity_change=qty,
    )
    total = (
        PackedStockEvent.objects.filter(business=business, parent_sku=parent)
        .aggregate(t=Sum("quantity"))["t"] or 0
    )
    return Response({
        "id": event.id, "sku_id": parent.item_id, "quantity": qty,
        "packed_stock": total, "created_at": event.created_at.isoformat(),
    }, status=201)


@api_view(["DELETE"])
def packed_stock_detail(request, business_id, event_id):
    """Undo a scan/entry event (deletes it and reverses the running total)."""
    business = get_authorized_business(request, business_id)
    try:
        event = PackedStockEvent.objects.get(pk=event_id, business=business)
    except PackedStockEvent.DoesNotExist:
        return Response({"error": "Not found"}, status=404)
    sku_id = event.parent_sku.item_id
    event.delete()
    _log_inventory(
        business, "PACKED_STOCK", event_id, "DELETE",
        f"Removed packed-stock entry for {sku_id}", parent_sku_id=sku_id,
    )
    return Response(status=204)


# ── Purchase item-level CRUD ──────────────────────────────────────────────────

@api_view(["GET"])
def purchase_sku_items(request, business_id):
    """All PurchaseItems for a given parent_sku, with bill metadata."""
    business = get_authorized_business(request, business_id)
    parent_sku = request.GET.get("parent_sku", "").strip()
    if not parent_sku:
        return Response({"error": "parent_sku required"}, status=400)
    items = (
        PurchaseItem.objects
        .filter(business=business, parent_sku__item_id=parent_sku)
        .select_related("bill")
        .order_by("-bill__date", "-bill__id")
    )
    results = []
    for it in items:
        results.append({
            "id":                  it.id,
            "bill_id":             it.bill_id,
            "bill_number":         it.bill.bill_number or f"#{it.bill_id}",
            "bill_date":           str(it.bill.date),
            "seller_name":         it.bill.seller_name,
            "product_description": it.product_description,
            "quantity":            it.quantity,
            "price_per_unit":      str(it.price_per_unit),
            "is_exchange":         it.is_exchange,
            "total_amount":        str(it.quantity * it.price_per_unit if not it.is_exchange else 0),
        })
    return Response({"results": results, "total": len(results)})


@api_view(["PUT", "DELETE"])
def purchase_item_detail(request, business_id, item_id):
    business = get_authorized_business(request, business_id)
    try:
        item = PurchaseItem.objects.select_related("bill").get(pk=item_id, business=business)
    except PurchaseItem.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    pname = item.parent_sku.item_id if item.parent_sku_id else ""

    if request.method == "PUT":
        data = request.data
        item.product_description = data.get("product_description", item.product_description)
        item.quantity            = int(data.get("quantity", item.quantity))
        item.price_per_unit      = Decimal(str(data.get("price_per_unit", item.price_per_unit)))
        item.is_exchange         = bool(data.get("is_exchange", item.is_exchange))
        item.save()
        _log_inventory(
            business,
            "PURCHASE", item.id, "UPDATE",
            f"Updated purchase item: {pname} qty→{item.quantity} price→{item.price_per_unit}",
            parent_sku_id=pname,
            quantity_change=item.quantity,
        )
        return Response({
            "id":             item.id,
            "quantity":       item.quantity,
            "price_per_unit": str(item.price_per_unit),
            "is_exchange":    item.is_exchange,
            "total_amount":   str(item.quantity * item.price_per_unit if not item.is_exchange else 0),
        })

    # DELETE
    bill = item.bill
    _log_inventory(
        business,
        "PURCHASE", item.id, "DELETE",
        f"Deleted purchase item: {pname} ×{item.quantity}",
        parent_sku_id=pname,
        quantity_change=-item.quantity,
    )
    item.delete()
    # If no items left on the bill, delete the bill too
    if not bill.items.exists():
        bill.delete()
    return Response({"message": "Item deleted"})


@api_view(["GET"])
def purchase_sku_monthly(request, business_id):
    """Monthly purchase aggregates for a parent SKU."""
    business = get_authorized_business(request, business_id)
    parent_sku = request.GET.get("parent_sku", "").strip()
    if not parent_sku:
        return Response({"error": "parent_sku required"}, status=400)
    from django.db.models.functions import TruncMonth
    from django.db.models import ExpressionWrapper as EW, F as Fld, DecimalField as DField
    rows = (
        PurchaseItem.objects
        .filter(business=business, parent_sku__item_id=parent_sku, is_exchange=False)
        .annotate(month=TruncMonth("bill__date"))
        .values("month")
        .annotate(
            total_qty=Sum("quantity"),
            total_value=Sum(
                EW(Fld("quantity") * Fld("price_per_unit"), output_field=DField(max_digits=14, decimal_places=2))
            ),
            bill_count=Count("bill_id", distinct=True),
        )
        .order_by("month")
    )
    results = [{
        "month":       r["month"].strftime("%Y-%m") if r["month"] else "",
        "label":       r["month"].strftime("%b %Y") if r["month"] else "",
        "total_qty":   r["total_qty"],
        "total_value": str(r["total_value"] or 0),
        "bill_count":  r["bill_count"],
    } for r in rows]
    return Response({"results": results, "sku_id": parent_sku})


# ── Consumable Items ──────────────────────────────────────────────────────────

@api_view(["GET", "POST"])
def consumable_items_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        items = ConsumableItem.objects.filter(business=business)
        results = []
        for item in items:
            purchased  = item.purchases.aggregate(t=Sum("quantity"))["t"] or Decimal("0")
            used       = item.usages.filter(event_type__in=["USE", "WASTE"]).aggregate(t=Sum("quantity"))["t"] or Decimal("0")
            total_spend = item.purchases.aggregate(
                t=Sum(ExpressionWrapper(F("quantity") * F("price_per_unit"), output_field=DjDecimalField(max_digits=14, decimal_places=2)))
            )["t"] or Decimal("0")
            last_purchase = item.purchases.aggregate(last=Max("date"))["last"]
            last_usage    = item.usages.aggregate(last=Max("date"))["last"]
            results.append({
                "id":               item.id,
                "name":             item.name,
                "category":         item.category,
                "category_display": item.get_category_display(),
                "unit":             item.unit,
                "notes":            item.notes,
                "purchased_qty":    float(purchased),
                "used_qty":         float(used),
                "current_stock":    float(purchased - used),
                "total_spend":      str(total_spend),
                "last_purchase":    str(last_purchase) if last_purchase else "",
                "last_usage":       str(last_usage) if last_usage else "",
            })
        return Response({"results": results, "total": len(results)})

    data = request.data
    if not data.get("name"):
        return Response({"error": "name is required"}, status=400)
    item = ConsumableItem.objects.create(
        business=business,
        name=data["name"],
        category=data.get("category", "OTHER"),
        unit=data.get("unit", "pieces"),
        notes=data.get("notes", ""),
    )
    _log_inventory(business, "CONSUMABLE_ITEM", item.id, "CREATE", f"Created consumable item: {item.name}")
    return Response({"id": item.id, "name": item.name, "category": item.category, "unit": item.unit}, status=201)


@api_view(["GET", "PUT", "DELETE"])
def consumable_item_detail(request, business_id, item_id):
    business = get_authorized_business(request, business_id)
    try:
        item = ConsumableItem.objects.get(pk=item_id, business=business)
    except ConsumableItem.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        purchases = [{"id": p.id, "date": str(p.date), "quantity": float(p.quantity), "price_per_unit": str(p.price_per_unit), "total": str(p.quantity * p.price_per_unit), "seller_name": p.seller_name, "notes": p.notes} for p in item.purchases.order_by("-date")]
        usages    = [{"id": u.id, "date": str(u.date), "event_type": u.event_type, "event_display": u.get_event_type_display(), "quantity": float(u.quantity), "notes": u.notes} for u in item.usages.order_by("-date")]
        return Response({"id": item.id, "name": item.name, "category": item.category, "unit": item.unit, "notes": item.notes, "purchases": purchases, "usages": usages})

    if request.method == "PUT":
        old_name = item.name
        item.name     = request.data.get("name", item.name)
        item.category = request.data.get("category", item.category)
        item.unit     = request.data.get("unit", item.unit)
        item.notes    = request.data.get("notes", item.notes)
        item.save()
        _log_inventory(business, "CONSUMABLE_ITEM", item.id, "UPDATE", f"Updated consumable: {old_name} → {item.name}")
        return Response({"id": item.id, "name": item.name, "category": item.category, "unit": item.unit})

    name = item.name
    item.delete()
    _log_inventory(business, "CONSUMABLE_ITEM", item_id, "DELETE", f"Deleted consumable item: {name}")
    return Response({"message": "Deleted"})


@api_view(["GET", "POST"])
def consumable_purchases_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        item_id = request.GET.get("item_id")
        qs = ConsumablePurchase.objects.filter(business=business).select_related("item").order_by("-date")
        if item_id:
            qs = qs.filter(item_id=item_id)
        results = [{
            "id": p.id, "item_id": p.item_id, "item_name": p.item.name, "item_unit": p.item.unit,
            "date": str(p.date), "quantity": float(p.quantity),
            "price_per_unit": str(p.price_per_unit),
            "total_amount": str(p.quantity * p.price_per_unit),
            "seller_name": p.seller_name, "notes": p.notes,
        } for p in qs]
        return Response({"results": results})

    data = request.data
    try:
        item = ConsumableItem.objects.get(pk=data.get("item_id"), business=business)
    except ConsumableItem.DoesNotExist:
        return Response({"error": "Consumable item not found"}, status=404)

    p = ConsumablePurchase.objects.create(
        business=business,
        item=item,
        date=data["date"],
        quantity=Decimal(str(data.get("quantity", 1))),
        price_per_unit=Decimal(str(data.get("price_per_unit", 0))),
        seller_name=data.get("seller_name", ""),
        notes=data.get("notes", ""),
    )
    _log_inventory(
        business,
        "CONSUMABLE_PURCHASE", p.id, "CREATE",
        f"Purchased {float(p.quantity)} {item.unit} of {item.name} from {p.seller_name or 'unknown'}",
        quantity_change=int(p.quantity),
        metadata={"item_id": item.id, "item_name": item.name, "quantity": float(p.quantity), "price_per_unit": str(p.price_per_unit)},
    )
    return Response({"id": p.id, "item_id": p.item_id, "date": str(p.date), "quantity": float(p.quantity), "price_per_unit": str(p.price_per_unit)}, status=201)


@api_view(["PUT", "DELETE"])
def consumable_purchase_detail(request, business_id, purchase_id):
    business = get_authorized_business(request, business_id)
    try:
        p = ConsumablePurchase.objects.select_related("item").get(pk=purchase_id, business=business)
    except ConsumablePurchase.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "PUT":
        old_qty = float(p.quantity)
        data = request.data
        p.date           = data.get("date", p.date)
        p.quantity       = Decimal(str(data.get("quantity", p.quantity)))
        p.price_per_unit = Decimal(str(data.get("price_per_unit", p.price_per_unit)))
        p.seller_name    = data.get("seller_name", p.seller_name)
        p.notes          = data.get("notes", p.notes)
        p.save()
        _log_inventory(business, "CONSUMABLE_PURCHASE", p.id, "UPDATE",
            f"Updated {p.item.name} purchase: qty {old_qty} → {float(p.quantity)}", quantity_change=int(p.quantity) - int(old_qty))
        return Response({"id": p.id, "quantity": float(p.quantity), "price_per_unit": str(p.price_per_unit)})

    item_name = p.item.name
    qty = float(p.quantity)
    p.delete()
    _log_inventory(business, "CONSUMABLE_PURCHASE", purchase_id, "DELETE",
        f"Deleted purchase of {qty} {item_name}", quantity_change=-int(qty))
    return Response({"message": "Deleted"})


@api_view(["GET", "POST"])
def consumable_usages_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        item_id = request.GET.get("item_id")
        qs = ConsumableUsage.objects.filter(business=business).select_related("item").order_by("-date")
        if item_id:
            qs = qs.filter(item_id=item_id)
        results = [{
            "id": u.id, "item_id": u.item_id, "item_name": u.item.name, "item_unit": u.item.unit,
            "date": str(u.date), "event_type": u.event_type,
            "event_display": u.get_event_type_display(),
            "quantity": float(u.quantity), "notes": u.notes,
        } for u in qs]
        return Response({"results": results})

    data = request.data
    try:
        item = ConsumableItem.objects.get(pk=data.get("item_id"), business=business)
    except ConsumableItem.DoesNotExist:
        return Response({"error": "Consumable item not found"}, status=404)

    event_type = data.get("event_type", "USE")
    qty = Decimal(str(data.get("quantity", 1)))
    u = ConsumableUsage.objects.create(
        business=business,
        item=item, date=data["date"], event_type=event_type, quantity=qty,
        notes=data.get("notes", ""),
    )
    desc_map = {
        "USE":   f"Used {float(qty)} {item.unit} of {item.name}",
        "OPEN":  f"Opened new package of {item.name} ({float(qty)} {item.unit})",
        "WASTE": f"Wasted/damaged {float(qty)} {item.unit} of {item.name}",
    }
    _log_inventory(business, "CONSUMABLE_USAGE", u.id, "CREATE",
        desc_map.get(event_type, f"Used {float(qty)} of {item.name}"),
        quantity_change=-int(qty) if event_type in ["USE", "WASTE"] else 0,
        metadata={"item_id": item.id, "item_name": item.name, "event_type": event_type, "quantity": float(qty)})
    return Response({"id": u.id, "item_id": u.item_id, "date": str(u.date), "event_type": u.event_type, "quantity": float(u.quantity)}, status=201)


@api_view(["DELETE"])
def consumable_usage_detail(request, business_id, usage_id):
    business = get_authorized_business(request, business_id)
    try:
        u = ConsumableUsage.objects.select_related("item").get(pk=usage_id, business=business)
    except ConsumableUsage.DoesNotExist:
        return Response({"error": "Not found"}, status=404)
    item_name, qty, event_type = u.item.name, float(u.quantity), u.event_type
    u.delete()
    _log_inventory(business, "CONSUMABLE_USAGE", usage_id, "DELETE",
        f"Deleted usage record: {qty} of {item_name} ({event_type})")
    return Response({"message": "Deleted"})


# ── Inventory Audit Log ───────────────────────────────────────────────────────

@api_view(["GET"])
def inventory_logs_list(request, business_id):
    business = get_authorized_business(request, business_id)
    qs = InventoryLog.objects.filter(business=business)
    parent_sku  = request.GET.get("parent_sku",  "").strip()
    entity_type = request.GET.get("entity_type", "").strip()
    action      = request.GET.get("action",      "").strip()
    date_from   = request.GET.get("date_from",   "").strip()
    date_to     = request.GET.get("date_to",     "").strip()

    if parent_sku:  qs = qs.filter(parent_sku_id=parent_sku)
    if entity_type: qs = qs.filter(entity_type=entity_type)
    if action:      qs = qs.filter(action=action)
    if date_from:   qs = qs.filter(created_at__date__gte=date_from)
    if date_to:     qs = qs.filter(created_at__date__lte=date_to)

    page      = max(1, int(request.GET.get("page", 1)))
    page_size = max(1, min(200, int(request.GET.get("page_size", 50))))
    total     = qs.count()
    offset    = (page - 1) * page_size

    results = [{
        "id":              log.id,
        "entity_type":     log.entity_type,
        "entity_id":       log.entity_id,
        "action":          log.action,
        "parent_sku_id":   log.parent_sku_id,
        "quantity_change": log.quantity_change,
        "description":     log.description,
        "metadata":        log.metadata,
        "created_at":      log.created_at.isoformat(),
    } for log in qs[offset:offset + page_size]]

    return Response({"results": results, "total": total, "page": page, "page_size": page_size})


# ── Inventory Charts ──────────────────────────────────────────────────────────

@api_view(["GET"])
def inventory_charts(request, business_id):
    """Aggregated data for inventory dashboard charts."""
    import datetime
    from django.db.models.functions import TruncMonth
    from django.db.models import ExpressionWrapper as EW, F as Fld, DecimalField as DField2

    business = get_authorized_business(request, business_id)

    # ── 1. Current stock by SKU ───────────────────────────────────────────────
    purchase_agg = (
        PurchaseItem.objects.filter(business=business, is_exchange=False, parent_sku__isnull=False)
        .values("parent_sku_id")
        .annotate(
            purchased_qty=Sum("quantity"),
            purchase_value=Sum(EW(Fld("quantity") * Fld("price_per_unit"), output_field=DField2(max_digits=14, decimal_places=2))),
        )
    )
    purchased_by_parent = {r["parent_sku_id"]: {"qty": r["purchased_qty"], "value": float(r["purchase_value"] or 0)} for r in purchase_agg}

    adj_agg = {r["parent_sku_id"]: r["net_adj"] for r in InventoryAdjustment.objects.filter(business=business).values("parent_sku_id").annotate(net_adj=Sum("quantity"))}

    all_parents = set(purchased_by_parent.keys()) | set(adj_agg.keys())
    parent_name = dict(ParentItemPrice.objects.filter(business=business, id__in=all_parents).values_list("id", "item_id"))
    sku_to_parent = _SkuMap(FinalPrice.objects.filter(business=business, parent_id__in=all_parents).values_list("sku_id", "parent_id"))
    child_skus = list(sku_to_parent.keys())

    del_by_sku = dict(Order.objects.filter(business=business, reason_for_credit_entry="DELIVERED", sku__in=child_skus).values("sku").annotate(q=Sum("quantity")).values_list("sku", "q"))
    rto_by_sku = dict(Order.objects.filter(business=business, reason_for_credit_entry="RTO_COMPLETE", sku__in=child_skus).values("sku").annotate(q=Sum("quantity")).values_list("sku", "q"))

    sold_by_parent = {}
    rto_by_parent  = {}
    for sku, qty in del_by_sku.items():
        p = sku_to_parent.get(sku)
        if p: sold_by_parent[p] = sold_by_parent.get(p, 0) + qty
    for sku, qty in rto_by_sku.items():
        p = sku_to_parent.get(sku)
        if p: rto_by_parent[p] = rto_by_parent.get(p, 0) + qty

    stock_by_sku = []
    for parent_id in all_parents:
        pdata   = purchased_by_parent.get(parent_id, {"qty": 0, "value": 0})
        current = pdata["qty"] - sold_by_parent.get(parent_id, 0) + rto_by_parent.get(parent_id, 0) + adj_agg.get(parent_id, 0)
        status  = "out" if current <= 0 else "low" if current <= 3 else "instock"
        stock_by_sku.append({"sku_id": parent_name.get(parent_id, str(parent_id)), "current_stock": current, "purchase_value": pdata["value"], "status": status})
    stock_by_sku.sort(key=lambda x: -x["current_stock"])

    stock_status = {
        "instock": sum(1 for s in stock_by_sku if s["status"] == "instock"),
        "low":     sum(1 for s in stock_by_sku if s["status"] == "low"),
        "out":     sum(1 for s in stock_by_sku if s["status"] == "out"),
    }

    # ── 2. Monthly purchases last 12 months ───────────────────────────────────
    twelve_ago = datetime.date.today() - datetime.timedelta(days=365)
    monthly_qs = (
        PurchaseItem.objects.filter(business=business, is_exchange=False, bill__date__gte=twelve_ago)
        .annotate(month=TruncMonth("bill__date"))
        .values("month")
        .annotate(total_qty=Sum("quantity"), total_value=Sum(EW(Fld("quantity") * Fld("price_per_unit"), output_field=DField2(max_digits=14, decimal_places=2))), bill_count=Count("bill_id", distinct=True))
        .order_by("month")
    )
    monthly_purchases = [{"month": r["month"].strftime("%Y-%m"), "label": r["month"].strftime("%b %y"), "total_qty": r["total_qty"], "total_value": float(r["total_value"] or 0), "bill_count": r["bill_count"]} for r in monthly_qs if r["month"]]

    # ── 3. Consumable monthly spend last 6 months ─────────────────────────────
    six_ago = datetime.date.today() - datetime.timedelta(days=180)
    consumable_monthly = []
    if ConsumableItem.objects.filter(business=business).exists():
        cons_qs = (
            ConsumablePurchase.objects.filter(business=business, date__gte=six_ago)
            .annotate(month=TruncMonth("date"))
            .values("month", "item__category")
            .annotate(total_spend=Sum(EW(Fld("quantity") * Fld("price_per_unit"), output_field=DField2(max_digits=14, decimal_places=2))))
            .order_by("month")
        )
        by_month = {}
        for r in cons_qs:
            key = r["month"].strftime("%Y-%m") if r["month"] else ""
            if not key: continue
            if key not in by_month:
                by_month[key] = {"month": key, "label": r["month"].strftime("%b %y"), "total": 0}
            by_month[key][r["item__category"]] = float(r["total_spend"] or 0)
            by_month[key]["total"] += float(r["total_spend"] or 0)
        consumable_monthly = sorted(by_month.values(), key=lambda x: x["month"])

    # ── 4. Top SKUs by purchase value ─────────────────────────────────────────
    top_by_value = sorted(stock_by_sku, key=lambda x: -x["purchase_value"])[:10]

    return Response({
        "stock_by_sku":       stock_by_sku[:20],
        "top_by_value":       top_by_value,
        "stock_status":       stock_status,
        "monthly_purchases":  monthly_purchases,
        "consumable_monthly": consumable_monthly,
        "total_skus":         len(stock_by_sku),
        "total_stock":        sum(s["current_stock"] for s in stock_by_sku),
        "total_value":        sum(s["purchase_value"] for s in stock_by_sku),
    })


# ── Label packing ──────────────────────────────────────────────────────────────

@api_view(["PATCH"])
def label_order_pack(request, business_id, order_id):
    """Toggle or set is_packed on a LabelOrder."""
    business = get_authorized_business(request, business_id)
    try:
        lo = LabelOrder.objects.get(pk=order_id, business=business)
    except LabelOrder.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    force = request.data.get("packed")   # None = toggle, True/False = set
    if force is None:
        lo.is_packed = not lo.is_packed
    else:
        lo.is_packed = bool(force)

    lo.packed_at = timezone.now() if lo.is_packed else None
    lo.save(update_fields=["is_packed", "packed_at"])
    return Response({"order_id": order_id, "is_packed": lo.is_packed})


@api_view(["POST"])
def label_bulk_pack(request, business_id):
    """Mark a list of order_ids as packed=True/False."""
    business = get_authorized_business(request, business_id)
    order_ids = request.data.get("order_ids", [])
    packed    = bool(request.data.get("packed", True))
    packed_at = timezone.now() if packed else None
    updated   = LabelOrder.objects.filter(business=business, order_id__in=order_ids).update(
        is_packed=packed, packed_at=packed_at
    )
    return Response({"updated": updated, "packed": packed})


@api_view(["GET"])
def label_unpacked(request, business_id):
    """List unpacked LabelOrders, optionally filtered by uploaded_date."""
    business = get_authorized_business(request, business_id)
    qs = _scope_labels(request, LabelOrder.objects.filter(business=business, is_packed=False))
    date = request.GET.get("date", "").strip()
    if date:
        qs = qs.filter(uploaded_date=date)
    results = list(qs.values(
        "order_id", "customer_name", "customer_pincode",
        "customer_city", "customer_state",
        "sku", "qty", "courier_name", "uploaded_date", "order_date",
    ))
    return Response({"results": results, "total": len(results)})


# ── Fraud Customers & Blocked Customers ──────────────────────────────────────

def _risk_level(return_rate, return_count):
    """Return 'high' / 'medium' / 'low' based on RETURN behaviour (not RTO)."""
    if return_rate >= 0.5 or return_count >= 3:
        return "high"
    if return_rate >= 0.25 or return_count >= 2:
        return "medium"
    return "low"


@api_view(["GET"])
def fraud_customers(request, business_id):
    """
    Per-customer analysis: identity = customer_name + customer_pincode.
    Groups orders by same name + same address, returns full order history,
    per-SKU breakdown, and return-based risk level.
    """
    business = get_authorized_business(request, business_id)
    min_orders = int(request.GET.get("min_orders", 2))

    # 1. Load every LabelOrder row with full detail in one query
    all_label_rows = list(
        LabelOrder.objects
        .filter(business=business)
        .exclude(customer_name="")
        .values(
            "order_id", "customer_name", "customer_pincode",
            "customer_address", "customer_city", "customer_state",
            "sku", "qty", "order_date",
        )
    )
    if not all_label_rows:
        return Response({"results": [], "total": 0})

    # 2. Group by (name, pincode); build per-order detail list
    customer_orders = {}
    all_order_ids   = []
    for lo in all_label_rows:
        key = (lo["customer_name"], lo["customer_pincode"])
        customer_orders.setdefault(key, []).append({
            "order_id":   lo["order_id"],
            "sku":        lo["sku"] or "",
            "qty":        lo["qty"] or 1,
            "order_date": str(lo["order_date"]) if lo["order_date"] else "",
            "address":    lo["customer_address"] or "",
            "city":       lo["customer_city"] or "",
            "state":      lo["customer_state"] or "",
            "status":     "PENDING",
        })
        all_order_ids.append(lo["order_id"])

    # 3. Outcomes from Order table  (DELIVERED / RETURN / RETURNED / RTO_COMPLETE / CANCELLED)
    outcome_map = {}
    for row in Order.objects.filter(business=business, sub_order_no__in=all_order_ids).values("sub_order_no", "reason_for_credit_entry"):
        outcome_map.setdefault(row["sub_order_no"], []).append(row["reason_for_credit_entry"])

    # 4. Claims lookup
    claimed_ids = set(
        OrderPayment.objects
        .filter(business=business, sub_order_no__in=all_order_ids, claims__isnull=False)
        .exclude(claims=0)
        .values_list("sub_order_no", flat=True)
        .distinct()
    )

    # 5. Blocked lookup
    blocked_set = set(
        BlockedCustomer.objects.filter(business=business, is_active=True)
        .values_list("customer_name", "customer_pincode")
    )

    RETURN_STATUSES = {"RETURN", "RETURNED"}

    results = []
    for (name, pincode), orders in customer_orders.items():
        # Deduplicate order_ids (same order can appear twice if multi-item)
        seen_ids: dict = {}
        for o in orders:
            oid = o["order_id"]
            if oid not in seen_ids:
                seen_ids[oid] = o
        unique_orders = list(seen_ids.values())
        if len(unique_orders) < min_orders:
            continue

        # Resolve statuses
        enriched = []
        for o in unique_orders:
            statuses = outcome_map.get(o["order_id"], [])
            if "DELIVERED" in statuses:
                resolved = "DELIVERED"
            elif any(s in RETURN_STATUSES for s in statuses):
                resolved = "RETURN"
            elif "RTO_COMPLETE" in statuses:
                resolved = "RTO"
            elif "CANCELLED" in statuses:
                resolved = "CANCELLED"
            else:
                resolved = "PENDING"
            enriched.append({**o, "status": resolved})

        enriched.sort(key=lambda x: x["order_date"], reverse=True)

        delivered = sum(1 for o in enriched if o["status"] == "DELIVERED")
        returned  = sum(1 for o in enriched if o["status"] == "RETURN")
        rto       = sum(1 for o in enriched if o["status"] == "RTO")
        cancelled = sum(1 for o in enriched if o["status"] == "CANCELLED")
        pending   = sum(1 for o in enriched if o["status"] == "PENDING")
        total     = len(enriched)
        claim_count = sum(1 for o in enriched if o["order_id"] in claimed_ids)

        return_rate = round(returned / total, 3) if total > 0 else 0.0
        rto_rate    = round(rto    / total, 3) if total > 0 else 0.0

        # Per-SKU breakdown
        sku_stats: dict = {}
        for o in enriched:
            sku = o["sku"] or "Unknown"
            s   = sku_stats.setdefault(sku, {"sku": sku, "orders": 0, "qty": 0,
                                              "delivered": 0, "returned": 0, "rto": 0})
            s["orders"] += 1
            s["qty"]    += int(o["qty"] or 1)
            if o["status"] == "DELIVERED": s["delivered"] += 1
            elif o["status"] == "RETURN":  s["returned"]  += 1
            elif o["status"] == "RTO":     s["rto"]       += 1

        sample = enriched[0] if enriched else {}
        results.append({
            "customer_name":    name,
            "customer_pincode": pincode,
            "customer_address": sample.get("address", ""),
            "customer_city":    sample.get("city", ""),
            "customer_state":   sample.get("state", ""),
            "total_orders":     total,
            "delivered":        delivered,
            "returned":         returned,
            "rto":              rto,
            "cancelled":        cancelled,
            "pending":          pending,
            "return_rate":      return_rate,
            "rto_rate":         rto_rate,
            "claim_count":      claim_count,
            "risk_level":       _risk_level(return_rate, returned),
            "last_order":       enriched[0]["order_date"] if enriched else "",
            "is_blocked":       (name, pincode) in blocked_set,
            "sku_breakdown":    sorted(sku_stats.values(), key=lambda x: -x["orders"]),
            "orders":           enriched[:60],
        })

    order_map = {"high": 0, "medium": 1, "low": 2}
    results.sort(key=lambda r: (order_map[r["risk_level"]], -r["return_rate"], -r["returned"]))

    risk_filter = request.GET.get("risk", "")
    if risk_filter in ("high", "medium", "low"):
        results = [r for r in results if r["risk_level"] == risk_filter]

    return Response({"results": results, "total": len(results)})


@api_view(["GET", "POST"])
def blocked_customers_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        qs = BlockedCustomer.objects.filter(business=business, is_active=True).order_by("-blocked_at")
        results = [{
            "id":               bc.id,
            "id":               bc.id,
            "customer_name":    bc.customer_name,
            "customer_pincode": bc.customer_pincode,
            "customer_city":    bc.customer_city,
            "customer_state":   bc.customer_state,
            "customer_address": getattr(bc, "customer_address", ""),
            "reason":           bc.reason,
            "blocked_at":       bc.blocked_at.isoformat(),
        } for bc in qs]
        return Response({"results": results, "total": len(results)})

    # POST — block a customer
    data = request.data
    name    = (data.get("customer_name") or "").strip()
    pincode = (data.get("customer_pincode") or "").strip()
    if not name or not pincode:
        return Response({"error": "customer_name and customer_pincode are required."}, status=400)

    bc, created = BlockedCustomer.objects.update_or_create(
        business=business,
        customer_name=name,
        customer_pincode=pincode,
        defaults={
            "customer_city":  data.get("customer_city", ""),
            "customer_state": data.get("customer_state", ""),
            "reason":         data.get("reason", ""),
            "is_active":      True,
        },
    )
    return Response({
        "id":            bc.id,
        "customer_name": bc.customer_name,
        "created":       created,
    }, status=201 if created else 200)


@api_view(["DELETE", "PATCH"])
def blocked_customer_detail(request, business_id, bc_id):
    business = get_authorized_business(request, business_id)
    try:
        bc = BlockedCustomer.objects.get(pk=bc_id, business=business)
    except BlockedCustomer.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "DELETE":
        # Soft-unblock
        bc.is_active = False
        bc.save()
        return Response({"message": "Unblocked"})

    # PATCH — update reason
    bc.reason = request.data.get("reason", bc.reason)
    bc.save()
    return Response({"id": bc.id, "reason": bc.reason})


def _percentile(sorted_vals, p):
    """Nearest-rank percentile of an already-sorted list. p in [0, 1]."""
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, int(round(p * (len(sorted_vals) - 1))))
    return sorted_vals[idx]


CUSTOMER_SEGMENT_LABELS = {
    "vip":                "VIP",
    "at_risk":            "At Risk",
    "frequent_returner":  "Frequent Returner",
    "growing":            "Growing",
    "steady":             "Steady",
}


def _customer_segment(total_value, return_rate, value_threshold, value_median):
    """
    Value x reliability, not return-rate alone — a high-value loyal customer
    and a low-value one aren't the same story commercially. VIP and At Risk
    split on the same "high value" line, so the only difference between them
    is reliability; Frequent Returner catches unreliable customers regardless
    of value, since a low-value serial returner is still worth flagging.
    """
    high_value = total_value >= value_threshold
    mid_value  = total_value >= value_median
    if return_rate >= 0.30:
        return "at_risk" if high_value else "frequent_returner"
    if high_value:
        return "vip"
    if mid_value:
        return "growing"
    return "steady"


@api_view(["GET"])
def customer_insights(request, business_id):
    """
    Repeat-customer value & return analytics. Same identity convention as
    fraud_customers (customer_name + customer_pincode via LabelOrder — there's
    no real Customer model) and reuses its order-outcome resolution, extended
    with order value (from OrderPayment) and a value x return-rate segment
    instead of return-rate alone, so this answers "who's worth the most /
    costing the most", not just "who's risky" (that's still Fraud Watch's job
    — this endpoint doesn't touch `_risk_level` or replace it).

    Two modes, same endpoint:
    - List (default): date_from/date_to window everything — eligibility,
      totals, segments, trend. Powers the dashboard.
    - Detail (customer_name + customer_pincode both given): ignores the date
      window and min_orders, returns that one customer's full lifetime
      record — powers the detail modal, same "list is windowed, detail is
      lifetime" split SKUDetailModal already uses elsewhere in this app.
    """
    business = get_authorized_business(request, business_id)
    date_from = request.GET.get("date_from", "").strip()
    date_to   = request.GET.get("date_to", "").strip()
    min_orders = int(request.GET.get("min_orders", 2))
    # Presence, not truthiness — a customer can genuinely have a blank pincode
    # on file (confirmed common in real data), so requiring it non-empty would
    # silently fall through to list mode for exactly those customers and leave
    # their detail modal stuck loading forever. Detail mode is "the caller
    # supplied both params, whatever their value", not "both happen to be
    # non-empty" — customer_name itself still can't be blank, since every
    # LabelOrder row this endpoint reads is already filtered to non-blank names.
    detail_mode = request.GET.get("customer_name") is not None and request.GET.get("customer_pincode") is not None
    detail_name    = request.GET.get("customer_name", "").strip()
    detail_pincode = request.GET.get("customer_pincode", "").strip()

    empty_list_response = {
        "results": [], "summary": {}, "segment_counts": {}, "monthly_trend": [],
        "top_return_skus": [], "insights": [],
    }

    label_qs = LabelOrder.objects.filter(business=business).exclude(customer_name="")
    if detail_mode:
        label_qs = label_qs.filter(customer_name=detail_name, customer_pincode=detail_pincode)
    all_label_rows = list(label_qs.values(
        "order_id", "customer_name", "customer_pincode",
        "customer_address", "customer_city", "customer_state",
        "sku", "qty", "order_date", "uploaded_date",
    ))
    if not all_label_rows:
        return Response({"customer": None} if detail_mode else empty_list_response)

    customer_orders = {}
    all_order_ids = []
    for lo in all_label_rows:
        key = (lo["customer_name"], lo["customer_pincode"])
        # order_date comes from parsing the label PDF's invoice section, and is
        # NULL whenever that parse didn't find one (confirmed against real
        # data: entirely absent for some businesses) — uploaded_date is always
        # set, so falling back to it keeps every order usable for sorting/
        # trend-grouping instead of silently dropping out of "recent"/monthly
        # views with a blank date.
        best_date = lo["order_date"] or lo["uploaded_date"]
        customer_orders.setdefault(key, []).append({
            "order_id":   lo["order_id"], "sku": lo["sku"] or "", "qty": lo["qty"] or 1,
            "order_date": str(best_date) if best_date else "",
            "address":    lo["customer_address"] or "", "city": lo["customer_city"] or "",
            "state":      lo["customer_state"] or "",
        })
        all_order_ids.append(lo["order_id"])

    outcome_map = {}
    for row in Order.objects.filter(business=business, sub_order_no__in=all_order_ids).values("sub_order_no", "reason_for_credit_entry"):
        outcome_map.setdefault(row["sub_order_no"], []).append(row["reason_for_credit_entry"])

    # A business whose Orders export never carries a RETURN/RETURNED status
    # and has never uploaded a Returns report has genuinely no way to tell
    # "zero returns" from "returns aren't tracked here yet" — confirmed
    # against real data where this silently produced a misleading 0% return
    # rate. Surfaced as `return_data_available` so the UI can say so honestly
    # instead of presenting an absence of data as a confirmed metric.
    return_data_available = any(
        "RETURN" in statuses or "RETURNED" in statuses for statuses in outcome_map.values()
    ) or ReturnDelivery.objects.filter(business=business).exists()

    claimed_ids = set(
        OrderPayment.objects.filter(business=business, sub_order_no__in=all_order_ids, claims__isnull=False)
        .exclude(claims=0).values_list("sub_order_no", flat=True).distinct()
    )

    # Meesho re-lists the same order on every payment-sheet row as it moves
    # through statuses — a SHIPPED row and a later DELIVERED row for the same
    # sub_order_no carry the *same* advance, not two separate payments (see
    # _resolve_settlement's docstring). Blindly summing every row therefore
    # double-counts any order that has both, inflating "shipping" amounts on
    # top of the real settlement — exactly what this must not do. Reusing the
    # same _classify_rows/_resolve_settlement the rest of the app's P&L goes
    # through keeps this endpoint's numbers consistent with SKU Analysis and
    # Overview instead of quietly disagreeing with them.
    payment_groups = {}
    for row in OrderPayment.objects.filter(business=business, sub_order_no__in=all_order_ids).only(
        "sub_order_no", "live_order_status", "payment_date", "order_date",
        "final_settlement_amount", "total_sale_amount", "claims", "recovery_reason",
    ):
        payment_groups.setdefault(row.sub_order_no, []).append(row)

    value_map, settled_map = {}, {}
    for sid, rows in payment_groups.items():
        c = _classify_rows(rows)
        settled_map[sid] = _resolve_settlement(c)
        # Sale amount is a re-listed attribute of the order, not a distinct
        # movement — one canonical value across whichever de-duplicated status
        # rows carry it (already one row per status via _classify_rows), not
        # a sum across them.
        value_map[sid] = max((Decimal(r.total_sale_amount or 0) for r in c["main"]), default=Decimal("0"))

    return_reason_map = {
        row["suborder_no"]: row["return_reason"]
        for row in ReturnDelivery.objects.filter(business=business, suborder_no__in=all_order_ids).values("suborder_no", "return_reason")
    }

    blocked_set = set(
        BlockedCustomer.objects.filter(business=business, is_active=True)
        .values_list("customer_name", "customer_pincode")
    )

    RETURN_STATUSES = {"RETURN", "RETURNED"}

    def in_window(order_date_str):
        if not (date_from or date_to):
            return True
        if not order_date_str:
            return False
        if date_from and order_date_str < date_from:
            return False
        if date_to and order_date_str > date_to:
            return False
        return True

    # One pass: dedupe, resolve status/value/return-reason per order, per customer.
    built = []
    for key, orders in customer_orders.items():
        seen = {}
        for o in orders:
            seen.setdefault(o["order_id"], o)
        enriched = []
        for o in seen.values():
            statuses = outcome_map.get(o["order_id"], [])
            if "DELIVERED" in statuses: resolved = "DELIVERED"
            elif any(s in RETURN_STATUSES for s in statuses): resolved = "RETURN"
            elif "RTO_COMPLETE" in statuses: resolved = "RTO"
            elif "CANCELLED" in statuses: resolved = "CANCELLED"
            else: resolved = "PENDING"
            enriched.append({
                **o, "status": resolved,
                "value":   float(value_map.get(o["order_id"], 0)),
                "settled": float(settled_map.get(o["order_id"], 0)),
                "claimed": o["order_id"] in claimed_ids,
                "return_reason": return_reason_map.get(o["order_id"], "") or "",
            })
        enriched.sort(key=lambda x: x["order_date"], reverse=True)
        built.append((key, enriched))

    def summarize(orders):
        delivered = sum(1 for o in orders if o["status"] == "DELIVERED")
        returned  = sum(1 for o in orders if o["status"] == "RETURN")
        rto       = sum(1 for o in orders if o["status"] == "RTO")
        cancelled = sum(1 for o in orders if o["status"] == "CANCELLED")
        pending   = sum(1 for o in orders if o["status"] == "PENDING")
        total     = len(orders)
        total_value   = sum(o["value"] for o in orders)
        total_settled = sum(o["settled"] for o in orders)
        sku_stats = {}
        for o in orders:
            sku = o["sku"] or "Unknown"
            s = sku_stats.setdefault(sku, {"sku": sku, "orders": 0, "qty": 0, "delivered": 0, "returned": 0, "rto": 0})
            s["orders"] += 1
            s["qty"]    += int(o["qty"] or 1)
            if o["status"] == "DELIVERED": s["delivered"] += 1
            elif o["status"] == "RETURN":  s["returned"]  += 1
            elif o["status"] == "RTO":     s["rto"]       += 1
        return {
            "total_orders": total, "delivered": delivered, "returned": returned, "rto": rto,
            "cancelled": cancelled, "pending": pending,
            "return_rate": round(returned / total, 3) if total else 0.0,
            "rto_rate":    round(rto / total, 3) if total else 0.0,
            "claim_count": sum(1 for o in orders if o["claimed"]),
            "total_order_value":   round(total_value, 2),
            "total_settled_value": round(total_settled, 2),
            "avg_order_value":     round(total_value / total, 2) if total else 0.0,
            "sku_breakdown": sorted(sku_stats.values(), key=lambda x: -x["orders"]),
        }

    if detail_mode:
        key, enriched = built[0]
        name, pincode = key
        s = summarize(enriched)
        sample = enriched[0] if enriched else {}
        return Response({"customer": {
            "customer_name": name, "customer_pincode": pincode,
            "customer_address": sample.get("address", ""), "customer_city": sample.get("city", ""),
            "customer_state": sample.get("state", ""),
            **s,
            "first_order_date": enriched[-1]["order_date"] if enriched else "",
            "last_order":       enriched[0]["order_date"] if enriched else "",
            "is_blocked": key in blocked_set,
            "orders": enriched,
        }})

    # ── List mode ────────────────────────────────────────────────────────
    # The date window applies before eligibility is decided, so "repeat" and
    # every figure shown genuinely describes the selected period rather than
    # a customer's lifetime leaking into a filtered view.
    all_windowed = []          # every customer's windowed orders, repeat or not — for the overall-rate comparison
    candidates = []            # (key, windowed) for customers meeting min_orders in this window
    for key, enriched in built:
        windowed = [o for o in enriched if in_window(o["order_date"])]
        if not windowed:
            continue
        all_windowed.extend(windowed)
        if len(windowed) >= min_orders:
            candidates.append((key, windowed))

    if not candidates:
        return Response(empty_list_response)

    per_customer = []
    for key, windowed in candidates:
        name, pincode = key
        s = summarize(windowed)
        sample = windowed[0]
        per_customer.append({
            "customer_name": name, "customer_pincode": pincode,
            "customer_address": sample.get("address", ""), "customer_city": sample.get("city", ""),
            "customer_state": sample.get("state", ""),
            **s,
            "last_order":  windowed[0]["order_date"],
            "is_blocked":  key in blocked_set,
        })

    values_sorted   = sorted(r["total_order_value"] for r in per_customer)
    value_threshold = _percentile(values_sorted, 0.75)
    value_median    = _percentile(values_sorted, 0.5)
    for r in per_customer:
        seg = _customer_segment(r["total_order_value"], r["return_rate"], value_threshold, value_median)
        r["segment"] = seg
        r["segment_label"] = CUSTOMER_SEGMENT_LABELS[seg]

    per_customer.sort(key=lambda r: -r["total_order_value"])

    # ── Summary, segment distribution, trend, top-returned SKUs — all off
    # the full (unfiltered-by-segment-chip) repeat-customer set, so the KPI
    # cards and charts don't shift under a table filter the user picked. ──
    repeat_customer_count = len(per_customer)
    total_repeat_revenue  = round(sum(r["total_order_value"] for r in per_customer), 2)
    total_repeat_orders   = sum(r["total_orders"] for r in per_customer)
    repeat_returned       = sum(r["returned"] for r in per_customer)
    repeat_return_rate    = round(repeat_returned / total_repeat_orders, 3) if total_repeat_orders else 0.0

    overall_total    = len(all_windowed)
    overall_returned = sum(1 for o in all_windowed if o["status"] == "RETURN")
    overall_return_rate = round(overall_returned / overall_total, 3) if overall_total else 0.0

    segment_counts = {seg: 0 for seg in CUSTOMER_SEGMENT_LABELS}
    for r in per_customer:
        segment_counts[r["segment"]] += 1

    monthly = {}
    for key, windowed in candidates:
        for o in windowed:
            month = o["order_date"][:7]
            if not month:
                continue
            m = monthly.setdefault(month, {"month": month, "revenue": 0.0, "customers": set()})
            m["revenue"] += o["value"]
            m["customers"].add(key)
    monthly_trend = [
        {"month": m["month"], "revenue": round(m["revenue"], 2), "repeat_customers": len(m["customers"])}
        for m in sorted(monthly.values(), key=lambda x: x["month"])
    ]

    return_sku_stats = {}
    for key, windowed in candidates:
        for o in windowed:
            if o["status"] != "RETURN":
                continue
            sku = o["sku"] or "Unknown"
            rs = return_sku_stats.setdefault(sku, {"sku": sku, "returned": 0, "value": 0.0})
            rs["returned"] += 1
            rs["value"] += o["value"]
    top_return_skus = sorted(return_sku_stats.values(), key=lambda x: -x["returned"])[:10]
    for rs in top_return_skus:
        rs["value"] = round(rs["value"], 2)

    # ── Insights — a handful of rule-based, plain-English call-outs, not a
    # wall of text. This is the "what should be done" section. ──────────────
    insights = []
    vip_recent_returns = [
        r for r in per_customer if r["segment"] == "vip" and r["returned"] > 0
    ]
    if vip_recent_returns:
        insights.append({
            "type": "warning",
            "text": f"{len(vip_recent_returns)} VIP customer{'s' if len(vip_recent_returns) != 1 else ''} had at least one return this period — worth a quick check before it becomes a pattern.",
        })
    at_risk = [r for r in per_customer if r["segment"] == "at_risk"]
    if at_risk:
        at_risk_value = round(sum(r["total_order_value"] for r in at_risk), 2)
        insights.append({
            "type": "danger",
            "text": f"{len(at_risk)} high-value customer{'s are' if len(at_risk) != 1 else ' is'} At Risk (₹{at_risk_value:,.0f} in order value, return rate ≥ 30%) — a manual outreach could save this revenue before it churns or costs more.",
        })
    frequent = [r for r in per_customer if r["segment"] == "frequent_returner"]
    if frequent:
        insights.append({
            "type": "danger",
            "text": f"{len(frequent)} repeat customer{'s' if len(frequent) != 1 else ''} return{'s' if len(frequent) == 1 else ''} ≥ 30% of their orders regardless of value — consider reviewing them in Fraud Watch.",
        })
    if overall_total > 0 and return_data_available:
        if repeat_return_rate <= overall_return_rate:
            insights.append({
                "type": "success",
                "text": f"Repeat customers return {repeat_return_rate * 100:.1f}% of orders vs {overall_return_rate * 100:.1f}% overall — your repeat base is more reliable than average.",
            })
        else:
            insights.append({
                "type": "warning",
                "text": f"Repeat customers return {repeat_return_rate * 100:.1f}% of orders vs {overall_return_rate * 100:.1f}% overall — repeating doesn't currently mean more reliable here.",
            })
    elif not return_data_available:
        insights.append({
            "type": "warning",
            "text": "No return data on file for this business yet (no Returns export uploaded, and no order carries a RETURN status) — return rates below read as 0% because it's untracked, not because nothing is ever returned.",
        })
    vip_count = segment_counts.get("vip", 0)
    if vip_count:
        vip_revenue = round(sum(r["total_order_value"] for r in per_customer if r["segment"] == "vip"), 2)
        insights.append({
            "type": "success",
            "text": f"{vip_count} VIP customer{'s' if vip_count != 1 else ''} account{'s' if vip_count == 1 else ''} for ₹{vip_revenue:,.0f} of repeat revenue this period — your highest-value, most reliable group.",
        })

    segment_filter = request.GET.get("segment", "")
    results = per_customer
    if segment_filter in CUSTOMER_SEGMENT_LABELS:
        results = [r for r in per_customer if r["segment"] == segment_filter]

    return Response({
        "results": results,
        "summary": {
            "repeat_customer_count": repeat_customer_count,
            "total_repeat_revenue":  total_repeat_revenue,
            "avg_orders_per_customer": round(total_repeat_orders / repeat_customer_count, 2) if repeat_customer_count else 0.0,
            "repeat_return_rate":  repeat_return_rate,
            "overall_return_rate": overall_return_rate,
            "return_data_available": return_data_available,
        },
        "segment_counts": {CUSTOMER_SEGMENT_LABELS[k]: v for k, v in segment_counts.items()},
        "monthly_trend": monthly_trend,
        "top_return_skus": top_return_skus,
        "insights": insights,
    })


@api_view(["DELETE"])
def inventory_delete_sku(request, business_id, sku_id):
    """Delete all purchase items for a parent SKU; also delete bills that become empty."""
    business = get_authorized_business(request, business_id)
    items = PurchaseItem.objects.filter(business=business, parent_sku_id=sku_id)
    bill_ids = list(items.values_list("bill_id", flat=True).distinct())
    count = items.count()
    _log_inventory(business, "SKU", sku_id, "DELETE", f"Deleted all {count} purchase entries for {sku_id}", parent_sku_id=sku_id, quantity_change=-count)
    items.delete()
    for bid in bill_ids:
        if not PurchaseItem.objects.filter(bill_id=bid, business=business).exists():
            PurchaseBill.objects.filter(pk=bid, business=business).delete()
    return Response({"deleted": True})


# ── Product Photography AI ────────────────────────────────────────────────────

_PHOTO_STYLES = [
    {"index": 0, "name": "White Studio",    "prompt": "professional product photography, clean white background, soft box studio lighting, crisp shadows, commercial quality, sharp focus"},
    {"index": 1, "name": "Marble Luxury",   "prompt": "product on white marble surface, luxury brand aesthetic, soft diffused natural light, minimalist high-end photography, elegant"},
    {"index": 2, "name": "Dark Dramatic",   "prompt": "product photography, dark charcoal background, dramatic moody cinematic lighting, premium contrast shadows, bold artistic"},
    {"index": 3, "name": "Wooden Table",    "prompt": "product on rustic light wooden table, warm cozy interior, soft golden natural light, lifestyle photography, homely aesthetic"},
    {"index": 4, "name": "Nature Outdoor",  "prompt": "product in lush green outdoor nature setting, bokeh foliage background, golden hour sunlight, fresh organic aesthetic"},
    {"index": 5, "name": "Pastel Flat Lay", "prompt": "product flat lay overhead shot, soft pastel pink background, Instagram aesthetic, minimalist styling, clean composition"},
    {"index": 6, "name": "Navy Premium",    "prompt": "product on deep navy blue background, premium luxury brand aesthetic, subtle gradient, professional commercial shot, rich tones"},
    {"index": 7, "name": "Botanical",       "prompt": "product surrounded by tropical leaves and flowers, botanical garden aesthetic, lush vibrant greens, artistic lifestyle shot"},
    {"index": 8, "name": "Warm Gradient",   "prompt": "product photography, warm orange and amber gradient background, sunset tones, lifestyle brand shot, soft glowing light"},
    {"index": 9, "name": "Minimal Concrete","prompt": "product on smooth concrete surface, Scandinavian minimalist aesthetic, cool neutral tones, editorial photography, clean modern look"},
]


def _resize_for_sdxl(image_bytes):
    """Resize and pad image to 1024x1024 for SDXL img2img."""
    img = Image.open(io.BytesIO(image_bytes)).convert("RGBA")
    img.thumbnail((1024, 1024), Image.LANCZOS)
    bg = Image.new("RGBA", (1024, 1024), (255, 255, 255, 255))
    offset = ((1024 - img.width) // 2, (1024 - img.height) // 2)
    bg.paste(img, offset, img)
    final = bg.convert("RGB")
    buf = io.BytesIO()
    final.save(buf, format="PNG")
    return buf.getvalue()


def _call_stability(api_key, image_bytes, style):
    try:
        resp = http_requests.post(
            "https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/image-to-image",
            headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"},
            files={"init_image": ("product.png", image_bytes, "image/png")},
            data={
                "image_strength": 0.40,
                "text_prompts[0][text]": style["prompt"],
                "text_prompts[0][weight]": 1,
                "text_prompts[1][text]": "blurry, low quality, watermark, text, logo, deformed, ugly, distorted",
                "text_prompts[1][weight]": -1,
                "cfg_scale": 7,
                "steps": 30,
                "samples": 1,
            },
            timeout=120,
        )
        if resp.status_code == 200:
            img_b64 = resp.json()["artifacts"][0]["base64"]
            return {"index": style["index"], "name": style["name"], "image": img_b64, "status": "ok"}
        return {"index": style["index"], "name": style["name"], "status": "error", "error": resp.text[:300]}
    except Exception as exc:
        return {"index": style["index"], "name": style["name"], "status": "error", "error": str(exc)}


@api_view(["POST"])
@parser_classes([MultiPartParser])
def generate_product_images(request, business_id):
    business = get_authorized_business(request, business_id)
    image_file = request.FILES.get("image")
    api_key = request.data.get("api_key", "").strip()

    if not image_file:
        return Response({"error": "No image file provided."}, status=400)
    if not api_key:
        return Response({"error": "Stability AI API key is required."}, status=400)

    try:
        resized_bytes = _resize_for_sdxl(image_file.read())
    except Exception as exc:
        return Response({"error": f"Could not process image: {exc}"}, status=400)

    results = [None] * len(_PHOTO_STYLES)
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        future_map = {
            pool.submit(_call_stability, api_key, resized_bytes, style): style["index"]
            for style in _PHOTO_STYLES
        }
        for future in concurrent.futures.as_completed(future_map):
            result = future.result()
            results[result["index"]] = result

    return Response({"results": results})


# ── Meesho Inventory ───────────────────────────────────────────────────────────

_INV_COL_MAP = {
    "serial no":           "serial_no",
    "serial_no":           "serial_no",
    "catalog name":        "catalog_name",
    "catalog_name":        "catalog_name",
    "catalog id":          "catalog_id",
    "catalog_id":          "catalog_id",
    "product name":        "product_name",
    "product_name":        "product_name",
    "product id":          "product_id",
    "product_id":          "product_id",
    "style id":            "style_id",
    "style_id":            "style_id",
    "variation id":        "variation_id",
    "variation_id":        "variation_id",
    "variation":           "variation",
    "stock":               "stock_type",
    "stock_type":          "stock_type",
    "system stock count":  "system_stock_count",
    "system_stock_count":  "system_stock_count",
    "your stock count":    "seller_stock_count",
    "seller_stock_count":  "seller_stock_count",
}

_DESCRIPTION_ROW_MARKERS = {
    "row identifier", "catalog name", "catalog id", "product id/style id",
}


def _safe_inv_int(val, default=None):
    try:
        v = int(float(str(val).strip()))
        return v
    except Exception:
        return default


class InventorySheetError(ValueError):
    """A Meesho inventory sheet that can't be read."""


def import_meesho_inventory_sheet(business, file):
    """
    Meesho's inventory sheet (the panel's Inventory → Download, or the sync
    fetching it) → Meesho Stock, matched by product + variation. `file` is a
    file object with a .name. Returns {created, updated, skipped, keys} — keys
    being the (product, variation) pairs the sheet lists. Raises
    InventorySheetError when the file can't be read.
    """
    from .api_cache import deferred_bumps
    try:
        if file.name.lower().endswith((".xlsx", ".xls")):
            import openpyxl as _opxl
            file.seek(0)
            wb = _opxl.load_workbook(file, read_only=True, data_only=True)
            # Find the sheet whose name contains "fill this" (case-insensitive)
            sheet_name = None
            for name in wb.sheetnames:
                if "fill this" in name.lower():
                    sheet_name = name
                    break
            wb.close()
            file.seek(0)
            df = pd.read_excel(file, sheet_name=sheet_name, dtype=str)
        else:
            df = pd.read_csv(file, dtype=str)
    except Exception as exc:
        raise InventorySheetError(f"Could not read file: {exc}")

    df.columns = [str(c).strip().lower() for c in df.columns]
    df.rename(columns=_INV_COL_MAP, inplace=True)

    if "serial_no" not in df.columns:
        raise InventorySheetError("Missing required column: SERIAL NO")

    def _is_description_row(row):
        val = str(row.get("serial_no", "")).strip().lower()
        return val in _DESCRIPTION_ROW_MARKERS or not val.lstrip("-").lstrip().replace(".", "").isdigit()

    df = df[~df.apply(_is_description_row, axis=1)].reset_index(drop=True)

    created = updated = skipped = 0
    # Rows are matched by product + variation, as the Meesho sync matches them
    # (meesho_stock_sheet.rb): a sheet's SERIAL NO is only its row number in
    # that export, so matching on it would write one product over another.
    existing = {(r.product_id, r.variation_id): r for r in MeeshoInventory.objects.filter(business=business)}
    serials = set(MeeshoInventory.objects.filter(business=business).values_list("serial_no", flat=True))
    next_serial = max(serials, default=0) + 1
    keys = []
    with deferred_bumps(business.pk), transaction.atomic():
        for _, row in df.iterrows():
            sno     = _safe_inv_int(row.get("serial_no"))
            cat_id  = _safe_inv_int(row.get("catalog_id"))
            prod_id = _safe_inv_int(row.get("product_id"))
            if sno is None or cat_id is None or prod_id is None:
                skipped += 1
                continue

            raw_seller = row.get("seller_stock_count", "")
            seller_count = _safe_inv_int(raw_seller) if str(raw_seller).strip() not in ("", "nan") else None

            defaults = {
                "catalog_name":       str(row.get("catalog_name", "")).strip(),
                "catalog_id":         cat_id,
                "product_name":       str(row.get("product_name", "")).strip(),
                "product_id":         prod_id,
                "style_id":           str(row.get("style_id", "")).strip(),
                "variation_id":       _safe_inv_int(row.get("variation_id")),
                "variation":          str(row.get("variation", "")).strip(),
                "stock_type":         str(row.get("stock_type", "ALL")).strip().upper() or "ALL",
                "system_stock_count": _safe_inv_int(row.get("system_stock_count"), 0),
                "seller_stock_count": seller_count,
            }
            keys.append([prod_id, defaults["variation_id"]])
            inv = existing.get((prod_id, defaults["variation_id"])) or existing.get((prod_id, None))
            if inv:
                for k, v in defaults.items():
                    setattr(inv, k, v)
                inv.save()
                updated += 1
                continue
            if sno in serials:
                sno, next_serial = next_serial, next_serial + 1
            inv = MeeshoInventory.objects.create(business=business, serial_no=sno, **defaults)
            serials.add(sno)
            next_serial = max(next_serial, sno + 1)
            existing[(prod_id, defaults["variation_id"])] = inv
            created += 1

    return {"created": created, "updated": updated, "skipped": skipped, "keys": keys}


@api_view(["POST"])
@parser_classes([MultiPartParser])
def meesho_inventory_upload(request, business_id):
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)
    try:
        res = import_meesho_inventory_sheet(business, file)
    except InventorySheetError as exc:
        return Response({"error": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
    return Response(
        {"success": True, "created": res["created"], "updated": res["updated"], "skipped": res["skipped"]},
        status=status.HTTP_201_CREATED,
    )


@api_view(["GET", "PATCH"])
def meesho_inventory_list(request, business_id):
    business = get_authorized_business(request, business_id)
    if request.method == "PATCH":
        updates = request.data if isinstance(request.data, list) else []
        count = 0
        with transaction.atomic():
            for item in updates:
                pk  = item.get("id")
                val = item.get("seller_stock_count")
                if pk is None:
                    continue
                MeeshoInventory.objects.filter(pk=pk, business=business).update(
                    seller_stock_count=_safe_inv_int(val)
                )
                count += 1
        return Response({"updated": count})

    qs = MeeshoInventory.objects.filter(business=business).order_by("serial_no")
    if request.GET.get("low_stock") == "1":
        qs = qs.filter(system_stock_count__lt=100)

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(catalog_name__icontains=search) |
            DQ(product_name__icontains=search) |
            DQ(style_id__icontains=search)
        )

    data = list(qs.values(
        "id", "serial_no", "catalog_name", "catalog_id",
        "product_name", "product_id", "style_id",
        "variation_id", "variation", "stock_type",
        "system_stock_count", "seller_stock_count",
    ))
    total           = MeeshoInventory.objects.filter(business=business).count()
    low_stock_count = MeeshoInventory.objects.filter(business=business, system_stock_count__lt=100).count()
    return Response({"items": data, "total": total, "low_stock_count": low_stock_count,
                     "sync": _meesho_stock_sync_state(business)})


def _meesho_stock_sync_state(business):
    """Whether this page is kept up to date from the Meesho panel (the sync
    worker's inventory pull, MeeshoInventoryJob) and how its last pull went."""
    from .models import MeeshoAccount, MeeshoSyncRun
    a = MeeshoAccount.objects.filter(business=business).exclude(status=MeeshoAccount.STATUS_DISABLED).first()
    if not a:
        return {"connected": False}
    runs = a.runs.filter(kind="INVENTORY")
    last = runs.first()
    ok = runs.filter(status=MeeshoSyncRun.STATUS_OK).first()
    return {
        "connected": a.status == MeeshoAccount.STATUS_ACTIVE,
        "last_ok_at": ok.finished_at if ok else None,
        "last_status": last.status if last else None,
        "last_message": last.message if last else "",
        "running": bool(last and last.status in (MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING)),
    }


# ── Meesho's "Inventory Update File" format ───────────────────────────────────
# Two header rows then data, exactly as Meesho's own export writes it (see
# Inventory-Update-File_*.xlsx). Kept in one place because two endpoints now
# emit this sheet — the whole-inventory download below and the parent-level
# stock sheet — and a column that drifts between them is a sheet Meesho
# silently refuses.
_INV_SHEET_HEADERS = [
    "SERIAL NO", "CATALOG NAME", "CATALOG ID", "PRODUCT NAME",
    "PRODUCT ID", "STYLE ID", "VARIATION ID", "VARIATION",
    "STOCK", "SYSTEM STOCK COUNT", "YOUR STOCK COUNT",
]
_INV_SHEET_DESC = [
    "Row identifier", "Catalog name", "Catalog id", "Product name",
    "Product id", "Product ID/Style ID", "Variation id", "Variation",
    "Stock type (IN_STOCK / OUT_OF_STOCK / ALL)",
    "Current system stock count",
    "Edit this (keep empty if no change in stock)",
]
_INV_SHEET_WIDTHS = [10, 28, 14, 50, 14, 30, 14, 14, 10, 22, 22]

# Meesho's uploader (and meesho_inventory_upload) finds the data sheet by
# looking for "fill this" in its name, so any title here has to contain it.
_INV_SHEET_TITLE = "Inventory-Update-Data-Fill This"


def _new_inventory_workbook(title=_INV_SHEET_TITLE):
    """An empty workbook carrying Meesho's two inventory header rows."""
    import openpyxl
    from openpyxl.styles import Alignment, Font, PatternFill

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = title
    ws.append(_INV_SHEET_HEADERS)
    ws.append(_INV_SHEET_DESC)

    fill = PatternFill("solid", fgColor="4F46E5")
    font = Font(bold=True, color="FFFFFF")
    for cell in ws[1]:
        cell.font = font
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center")
    for cell in ws[2]:
        cell.font = Font(italic=True, size=9, color="64748B")

    for i, w in enumerate(_INV_SHEET_WIDTHS, 1):
        ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    return wb, ws


def _append_inventory_row(ws, inv, your_stock):
    """One inventory line. `your_stock` None leaves YOUR STOCK COUNT empty,
    which is how Meesho is told "no change to this row" — so 0 (stop selling)
    has to stay a real 0 and never collapse into the empty case."""
    ws.append([
        inv.serial_no,
        inv.catalog_name,
        inv.catalog_id,
        inv.product_name,
        inv.product_id,
        inv.style_id,
        inv.variation_id,
        inv.variation,
        inv.stock_type,
        inv.system_stock_count,
        "" if your_stock is None else int(your_stock),
    ])


def _resolve_parent_skus(business, parent_id, sku_ids):
    """The SKUs a parent-level stock sheet should cover.

    SKU Analysis groups rows by `parent_item_id || sku_id`, so a "parent group"
    there is sometimes a real ParentItemPrice and sometimes a lone SKU that has
    no parent on file. Both have to work, so: resolve a real parent to *every*
    child on file, and fall back to treating the id as a single SKU.

    Deliberately read from FinalPrice rather than from whatever the caller has
    on screen — the analysis table is date-filtered, and a SKU with no sales in
    the chosen window is exactly the one you still need in the sheet when you
    are taking a product off sale.

    Returns (sku_ids_in_stored_spelling, parent_label).
    """
    pid = (parent_id or "").strip()
    parent = (
        ParentItemPrice.objects.filter(business=business, item_id=pid).first() if pid else None
    )

    explicit = [str(s).strip() for s in (sku_ids or []) if str(s).strip()]
    if explicit:
        keys = {_sku_key(s) for s in explicit}
        if parent:
            # Both given (the Stock Update panel on a parent card sends the
            # ticked subset): keep the sheet inside that parent. A typo'd or
            # stale id silently zeroing the stock of some *other* product is
            # the worst thing this endpoint could do — same reasoning as
            # parent_price_sheet, with more at stake.
            stored = FinalPrice.objects.filter(business=business, parent=parent)
        else:
            stored = FinalPrice.objects.filter(business=business)
        matched = [
            s for s in stored.order_by("sku_id").values_list("sku_id", flat=True)
            if _sku_key(s) in keys
        ]
        if not parent:
            # A SKU with no FinalPrice row can still have Meesho inventory, so
            # keep any the caller named that we did not find priced.
            seen = {_sku_key(s) for s in matched}
            matched += [s for s in explicit if _sku_key(s) not in seen]
        return matched, (pid or "selection")

    if not pid:
        return [], ""

    if parent:
        children = list(
            FinalPrice.objects.filter(business=business, parent=parent)
            .order_by("sku_id").values_list("sku_id", flat=True)
        )
        return children, parent.item_id

    # Not a parent — a group of one, under its own SKU id.
    own = (
        FinalPrice.objects.filter(business=business, sku_id=pid)
        .values_list("sku_id", flat=True).first()
    )
    return ([own] if own else [pid]), pid


def _inventory_by_sku(business):
    """MeeshoInventory keyed the way SKU ids compare, one list per SKU: a SKU
    listed under several variations is several rows, and Meesho's template is
    keyed by variation, so each is its own line."""
    by_sku = {}
    for inv in (MeeshoInventory.objects.filter(business=business)
                .exclude(style_id="").order_by("serial_no")):
        by_sku.setdefault(_sku_key(inv.style_id), []).append(inv)
    return by_sku


def _plan_stock_sheet(business, parent_id, sku_ids):
    """Shared by the preview and the download so what the dialog promises and
    what the file contains can never disagree."""
    skus, label = _resolve_parent_skus(business, parent_id, sku_ids)
    by_sku = _inventory_by_sku(business)
    matched, missing = [], []
    for sku in skus:
        rows = by_sku.get(_sku_key(sku)) or []
        if rows:
            matched.append((sku, rows))
        else:
            missing.append(sku)
    return label, matched, missing


def _clean_stock_count(raw):
    """The value that goes in YOUR STOCK COUNT. 0 is the whole point of this
    feature (stop selling), so it must survive as 0 and never be read as
    "blank" / "no change"."""
    if raw is None or str(raw).strip() == "":
        return None, "Enter a stock quantity (0 to take the product off sale)."
    try:
        n = int(str(raw).strip())
    except (TypeError, ValueError):
        return None, "Stock quantity must be a whole number."
    if n < 0:
        return None, "Stock quantity cannot be negative."
    if n > 100000:
        return None, "Stock quantity looks too large (max 100000)."
    return n, None


@api_view(["GET"])
def parent_stock_sheet_preview(request, business_id):
    """What a parent-level stock sheet would contain, before generating it.

    ?parent_id=<parent or SKU id>   — every SKU on file under that parent
    ?sku_ids=a,b,c                  — an explicit list instead

    The UI needs this to say "12 SKUs, 10 ready, 2 missing from the inventory
    upload" *before* the seller commits to a file they are about to push to
    Meesho.
    """
    business = get_authorized_business(request, business_id)
    raw_ids = request.GET.get("sku_ids", "")
    sku_ids = [s for s in (raw_ids.split(",") if raw_ids else []) if s.strip()]
    label, matched, missing = _plan_stock_sheet(
        business, request.GET.get("parent_id"), sku_ids,
    )
    return Response({
        "parent": label,
        "sku_count": len(matched) + len(missing),
        "rows_ready": sum(len(rows) for _sku, rows in matched),
        "matched": [
            {
                "sku_id": sku,
                "catalog_ids": sorted({r.catalog_id for r in rows}),
                "variations": [
                    {
                        "catalog_id": r.catalog_id,
                        "catalog_name": r.catalog_name,
                        "product_id": r.product_id,
                        "variation": r.variation or "Free Size",
                        "variation_id": r.variation_id,
                        "system_stock_count": r.system_stock_count,
                    }
                    for r in rows
                ],
            }
            for sku, rows in matched
        ],
        "missing": missing,
    })


@api_view(["POST"])
def parent_stock_sheet(request, business_id):
    """Build a ready-to-upload Meesho stock sheet for every SKU under a parent.

    Body: {"parent_id": "...", "stock_count": 0}
          {"sku_ids": ["...", "..."], "stock_count": 25}

    stock_count 0 is the "stop selling this product now" case this exists for;
    any other number sets that quantity. Every SKU under the parent, across
    every variation Meesho lists it under, becomes a line — which is the part
    that is slow and error-prone to do by hand.

    SERIAL NO keeps the number from Meesho's own export rather than being
    renumbered 1..N, so each line still identifies the row it came from. That
    matches what the whole-inventory download already does.
    """
    from io import BytesIO

    from django.http import HttpResponse

    business = get_authorized_business(request, business_id)
    payload = request.data if isinstance(request.data, dict) else {}

    stock, err = _clean_stock_count(payload.get("stock_count"))
    if err:
        return Response({"error": err}, status=status.HTTP_400_BAD_REQUEST)

    label, matched, missing = _plan_stock_sheet(
        business, payload.get("parent_id"), payload.get("sku_ids"),
    )
    if not matched:
        return Response(
            {
                "error": (
                    "None of these SKUs are in the Meesho inventory on file — "
                    "upload the inventory sheet on the Meesho Inventory tab first."
                ),
                "missing": missing,
            },
            status=status.HTTP_400_BAD_REQUEST,
        )

    wb, ws = _new_inventory_workbook()
    written = 0
    for _sku, rows in matched:
        for inv in rows:
            _append_inventory_row(ws, inv, stock)
            written += 1

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", label)[:60] or "parent"
    verb = "stop" if stock == 0 else f"stock{stock}"
    resp = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    resp["Content-Disposition"] = f'attachment; filename="{verb}_{safe_name}.xlsx"'
    # The UI reports these so a partial sheet is never mistaken for a full one.
    resp["X-Rows-Written"] = str(written)
    resp["X-Skus-Written"] = str(len(matched))
    resp["X-Skus-Missing"] = str(len(missing))
    resp["X-Stock-Count"] = str(stock)
    return resp


@api_view(["GET"])
def meesho_inventory_download(request, business_id):
    from io import BytesIO
    from django.http import HttpResponse

    business = get_authorized_business(request, business_id)
    qs = MeeshoInventory.objects.filter(business=business).order_by("serial_no")

    wb, ws = _new_inventory_workbook(title="Inventory-Fill this")
    for item in qs:
        # YOUR STOCK COUNT: filled only where the seller has set a new value,
        # empty otherwise so Meesho skips those rows
        _append_inventory_row(ws, item, item.seller_stock_count)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    response = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = 'attachment; filename="meesho_inventory_updated.xlsx"'
    return response


# ── Meesho Price Update ────────────────────────────────────────────────────────

@api_view(["GET", "PATCH"])
def meesho_price_update_list(request, business_id):
    """
    GET  — return all inventory items enriched with profit data.
           ?max_profit=<n>  filters to SKUs with avg_profit_per_unit < n
           ?q=<search>      filters by catalog/product/style
    PATCH — bulk-save price updates: [{inventory_id, new_msp, new_wdrp, new_mrp}, ...]
    """
    business = get_authorized_business(request, business_id)
    if request.method == "PATCH":
        updates = request.data if isinstance(request.data, list) else []
        inv_ids = [u.get("inventory_id") for u in updates if u.get("inventory_id") is not None]
        inv_ids = list({int(i) for i in inv_ids})

        inventory_map = {
            inv.id: inv
            for inv in MeeshoInventory.objects.filter(business=business, id__in=inv_ids)
        }
        existing_updates = {
            pu.inventory_id: pu
            for pu in MeeshoPriceUpdate.objects.filter(business=business, inventory_id__in=inv_ids)
        }

        to_create = []
        to_update = []
        touched_ids = set()

        for item in updates:
            inv_id = item.get("inventory_id")
            if inv_id is None:
                continue
            inv_id = int(inv_id)
            inv = inventory_map.get(inv_id)
            if not inv:
                continue

            payload = {}
            for field in ("new_msp", "new_wdrp", "new_mrp"):
                raw = item.get(field)
                payload[field] = safe_decimal(raw) if raw not in (None, "", "null") else None

            existing = existing_updates.get(inv_id)
            if existing:
                existing.new_msp = payload["new_msp"]
                existing.new_wdrp = payload["new_wdrp"]
                existing.new_mrp = payload["new_mrp"]
                to_update.append(existing)
            else:
                to_create.append(MeeshoPriceUpdate(business=business, inventory=inv, **payload))
            touched_ids.add(inv_id)

        with transaction.atomic():
            if to_create:
                MeeshoPriceUpdate.objects.bulk_create(to_create, batch_size=500)
            if to_update:
                MeeshoPriceUpdate.objects.bulk_update(to_update, ["new_msp", "new_wdrp", "new_mrp"], batch_size=500)

        return Response({"updated": len(touched_ids)})

    # ── GET ──────────────────────────────────────────────────────────────────
    from django.db.models import Avg, Count, Sum as DjSum

    # Per-SKU delivery stats from OrderPayment
    delivered_agg = (
        OrderPayment.objects
        .filter(business=business, live_order_status__iexact="delivered")
        .values("supplier_sku")
        .annotate(
            avg_settlement=Avg("final_settlement_amount"),
            delivery_count=Count("id"),
        )
    )
    delivered_map = {r["supplier_sku"]: r for r in delivered_agg}

    # Current listing price per SKU
    listing_agg = (
        OrderPayment.objects
        .filter(business=business)
        .exclude(listing_price_incl_taxes=None)
        .values("supplier_sku")
        .annotate(last_price=Avg("listing_price_incl_taxes"))
    )
    listing_map = {r["supplier_sku"]: float(r["last_price"] or 0) for r in listing_agg}

    # Cost from FinalPrice
    fp_map = _SkuMap((fp.sku_id, float(fp.final_price or 0))
                     for fp in FinalPrice.objects.filter(business=business).only("sku_id", "final_price"))

    # Existing price updates
    pu_map = {pu.inventory_id: pu
              for pu in MeeshoPriceUpdate.objects.filter(business=business).select_related("inventory")}

    qs = MeeshoInventory.objects.filter(business=business).order_by("serial_no")

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(catalog_name__icontains=search) |
            DQ(product_name__icontains=search) |
            DQ(style_id__icontains=search)
        )

    max_profit_str = request.GET.get("max_profit", "").strip()
    max_profit = None
    try:
        if max_profit_str != "":
            max_profit = float(max_profit_str)
    except ValueError:
        pass

    results = []
    for inv in qs:
        sid = inv.style_id.strip() if inv.style_id else ""
        d   = delivered_map.get(sid, {})

        avg_settlement = float(d.get("avg_settlement") or 0)
        delivery_count = int(d.get("delivery_count") or 0)
        cost           = fp_map.get(sid, None)
        current_price  = listing_map.get(sid, None)

        avg_profit = None
        if cost is not None and avg_settlement:
            avg_profit = round(avg_settlement - cost, 2)

        # Apply profit threshold filter
        if max_profit is not None:
            if avg_profit is None or avg_profit >= max_profit:
                continue

        pu = pu_map.get(inv.id)
        results.append({
            "inventory_id":    inv.id,
            "serial_no":       inv.serial_no,
            "catalog_name":    inv.catalog_name,
            "catalog_id":      inv.catalog_id,
            "product_name":    inv.product_name,
            "product_id":      inv.product_id,
            "style_id":        inv.style_id,
            "variation":       inv.variation,
            "variation_id":    inv.variation_id,
            "system_stock":    inv.system_stock_count,
            "delivery_count":  delivery_count,
            "avg_settlement":  round(avg_settlement, 2) if avg_settlement else None,
            "cost":            cost,
            "current_price":   current_price,
            "avg_profit":      avg_profit,
            # saved price updates
            "new_msp":         float(pu.new_msp)  if pu and pu.new_msp  is not None else None,
            "new_wdrp":        float(pu.new_wdrp) if pu and pu.new_wdrp is not None else None,
            "new_mrp":         float(pu.new_mrp)  if pu and pu.new_mrp  is not None else None,
        })

    return Response({
        "items": results,
        "total": len(results),
    })


@api_view(["GET"])
def meesho_price_update_download(request, business_id):
    """
    Download the Meesho price update sheet.
    Only rows where new_msp has been set are included.
    Columns match Meesho's bulk price update template exactly.
    """
    from io import BytesIO
    from django.http import HttpResponse
    import openpyxl

    business = get_authorized_business(request, business_id)
    rows = (
        MeeshoPriceUpdate.objects
        .filter(business=business, new_msp__isnull=False)
        .select_related("inventory")
        .order_by("inventory__serial_no")
    )

    wb, ws = _new_msp_workbook()
    for pu in rows:
        _append_msp_row(ws, pu.inventory, pu.new_msp, pu.new_wdrp, pu.new_mrp)

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    resp = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    resp["Content-Disposition"] = 'attachment; filename="meesho_price_update.xlsx"'
    return resp


# ═══════════════════════════════════════════════════════════════════════════
#  Expenses: packaging / other expense invoices + daily transport charges
# ═══════════════════════════════════════════════════════════════════════════

def _month_range(month):
    """'YYYY-MM' -> (first_of_month, first_of_next_month) as ISO strings, or (None, None)."""
    if not month:
        return None, None
    y, m = (int(x) for x in month.split("-"))
    start = f"{y:04d}-{m:02d}-01"
    ny, nm = (y + 1, 1) if m == 12 else (y, m + 1)
    end = f"{ny:04d}-{nm:02d}-01"
    return start, end


def _expense_invoice_to_dict(inv):
    """Serialize an ExpenseInvoice (with prefetched items) + computed totals."""
    _q = Decimal("0.01")
    total = Decimal("0")
    by_category = {}
    items = []
    for it in inv.items.all():
        amt = ((it.quantity or Decimal("0")) * (it.unit_rate or Decimal("0"))).quantize(_q)
        gst_amt = (amt * (it.gst_percent or Decimal("0")) / 100).quantize(_q)
        line_total = amt + gst_amt
        total += line_total
        by_category[it.category] = by_category.get(it.category, Decimal("0")) + line_total
        items.append({
            "id": it.id,
            "description": it.description,
            "category": it.category,
            "quantity": str(it.quantity),
            "unit_rate": str(it.unit_rate),
            "gst_percent": str(it.gst_percent or Decimal("0")),
            "amount": str(amt),
            "gst_amount": str(gst_amt),
            "total": str(line_total),
        })
    return {
        "id": inv.id,
        "invoice_no": inv.invoice_no,
        "vendor": inv.vendor,
        "title": inv.title,
        "date": str(inv.date),
        "notes": inv.notes,
        "items": items,
        "total_amount": str(total),
        "by_category": {k: str(v) for k, v in by_category.items()},
        "created_at": inv.created_at.isoformat(),
    }


@api_view(["GET", "POST"])
def expense_invoices_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = ExpenseInvoice.objects.filter(business=business).prefetch_related("items")
        month = request.GET.get("month", "")
        search = request.GET.get("search", "").strip()
        start, end = _month_range(month)
        if start:
            qs = qs.filter(date__gte=start, date__lt=end)
        if request.GET.get("date_from"):
            qs = qs.filter(date__gte=request.GET["date_from"])
        if request.GET.get("date_to"):
            qs = qs.filter(date__lte=request.GET["date_to"])
        if search:
            qs = qs.filter(
                DQ(vendor__icontains=search) | DQ(title__icontains=search) |
                DQ(invoice_no__icontains=search) | DQ(items__description__icontains=search)
            ).distinct()
        invoices = [_expense_invoice_to_dict(i) for i in qs.order_by("-date", "-created_at")]
        grand_total = sum((Decimal(i["total_amount"]) for i in invoices), Decimal("0"))
        cat_total = {}
        for i in invoices:
            for k, v in i["by_category"].items():
                cat_total[k] = cat_total.get(k, Decimal("0")) + Decimal(v)
        return Response({
            "results": invoices,
            "total": len(invoices),
            "grand_total": str(grand_total),
            "by_category": {k: str(v) for k, v in cat_total.items()},
        })

    # POST — create invoice with nested line items
    data = request.data
    with transaction.atomic():
        inv = ExpenseInvoice.objects.create(
            business=business,
            invoice_no=data.get("invoice_no", ""),
            vendor=data.get("vendor", ""),
            title=data.get("title", ""),
            date=data["date"],
            notes=data.get("notes", ""),
        )
        for it in data.get("items", []):
            if not (it.get("description") or "").strip():
                continue
            ExpenseInvoiceItem.objects.create(
                business=business,
                invoice=inv,
                description=it.get("description", ""),
                category=it.get("category", "packaging"),
                quantity=Decimal(str(it.get("quantity") or 0)),
                unit_rate=Decimal(str(it.get("unit_rate") or 0)),
                gst_percent=Decimal(str(it.get("gst_percent") or 0)),
            )
    inv = ExpenseInvoice.objects.prefetch_related("items").get(pk=inv.pk, business=business)
    return Response(_expense_invoice_to_dict(inv), status=status.HTTP_201_CREATED)


@api_view(["GET", "PUT", "DELETE"])
def expense_invoice_detail(request, business_id, invoice_id):
    business = get_authorized_business(request, business_id)
    try:
        inv = ExpenseInvoice.objects.prefetch_related("items").get(pk=invoice_id, business=business)
    except ExpenseInvoice.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        return Response(_expense_invoice_to_dict(inv))

    if request.method == "DELETE":
        inv.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    # PUT — replace fields + items
    data = request.data
    with transaction.atomic():
        inv.invoice_no = data.get("invoice_no", inv.invoice_no)
        inv.vendor = data.get("vendor", inv.vendor)
        inv.title = data.get("title", inv.title)
        inv.date = data.get("date", inv.date)
        inv.notes = data.get("notes", inv.notes)
        inv.save()
        inv.items.all().delete()
        for it in data.get("items", []):
            if not (it.get("description") or "").strip():
                continue
            ExpenseInvoiceItem.objects.create(
                business=business,
                invoice=inv,
                description=it.get("description", ""),
                category=it.get("category", "packaging"),
                quantity=Decimal(str(it.get("quantity") or 0)),
                unit_rate=Decimal(str(it.get("unit_rate") or 0)),
                gst_percent=Decimal(str(it.get("gst_percent") or 0)),
            )
    inv = ExpenseInvoice.objects.prefetch_related("items").get(pk=inv.pk, business=business)
    return Response(_expense_invoice_to_dict(inv))


@api_view(["GET", "POST"])
def transport_charges_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = TransportCharge.objects.filter(business=business)
        month = request.GET.get("month", "")
        start, end = _month_range(month)
        if start:
            qs = qs.filter(date__gte=start, date__lt=end)
        if request.GET.get("date_from"):
            qs = qs.filter(date__gte=request.GET["date_from"])
        if request.GET.get("date_to"):
            qs = qs.filter(date__lte=request.GET["date_to"])
        rows = list(qs.order_by("-date", "-created_at"))
        total = sum((r.amount for r in rows), Decimal("0"))
        return Response({
            "results": [
                {"id": r.id, "date": str(r.date), "amount": str(r.amount), "note": r.note}
                for r in rows
            ],
            "total": len(rows),
            "total_amount": str(total),
        })

    # POST — add a daily transport charge
    data = request.data
    r = TransportCharge.objects.create(
        business=business,
        date=data["date"],
        amount=Decimal(str(data.get("amount") or 0)),
        note=data.get("note", ""),
    )
    return Response({"id": r.id, "date": str(r.date), "amount": str(r.amount), "note": r.note},
                    status=status.HTTP_201_CREATED)


@api_view(["PUT", "DELETE"])
def transport_charge_detail(request, business_id, charge_id):
    business = get_authorized_business(request, business_id)
    try:
        r = TransportCharge.objects.get(pk=charge_id, business=business)
    except TransportCharge.DoesNotExist:
        return Response({"error": "Not found"}, status=404)
    if request.method == "DELETE":
        r.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
    data = request.data
    r.date = data.get("date", r.date)
    if "amount" in data:
        r.amount = Decimal(str(data.get("amount") or 0))
    r.note = data.get("note", r.note)
    r.save()
    return Response({"id": r.id, "date": str(r.date), "amount": str(r.amount), "note": r.note})


@api_view(["GET"])
def expenses_summary(request, business_id):
    """Combined expense totals (invoices + transport) for a period."""
    business = get_authorized_business(request, business_id)
    month = request.GET.get("month", "")
    date_from = request.GET.get("date_from", "")
    date_to   = request.GET.get("date_to", "")
    start, end = _month_range(month)

    inv_items = ExpenseInvoiceItem.objects.filter(business=business)
    transport = TransportCharge.objects.filter(business=business)
    if start:
        inv_items = inv_items.filter(invoice__date__gte=start, invoice__date__lt=end)
        transport = transport.filter(date__gte=start, date__lt=end)
    if date_from:
        inv_items = inv_items.filter(invoice__date__gte=date_from)
        transport = transport.filter(date__gte=date_from)
    if date_to:
        inv_items = inv_items.filter(invoice__date__lte=date_to)
        transport = transport.filter(date__lte=date_to)

    packaging = Decimal("0")
    other = Decimal("0")
    for it in inv_items.only("category", "quantity", "unit_rate", "gst_percent"):
        amt = ((it.quantity or Decimal("0")) * (it.unit_rate or Decimal("0"))).quantize(Decimal("0.01"))
        gst_amt = (amt * (it.gst_percent or Decimal("0")) / 100).quantize(Decimal("0.01"))
        line_total = amt + gst_amt
        if it.category == "packaging":
            packaging += line_total
        else:
            other += line_total
    transport_total = transport.aggregate(s=Sum("amount"))["s"] or Decimal("0")
    grand = packaging + other + transport_total
    return Response({
        "packaging": str(packaging),
        "other": str(other),
        "transport": str(transport_total),
        "grand_total": str(grand),
    })


# ══════════════════════════════════════════════════════════════════════════════
# Employee directory + owner details — standalone payroll log, separate from
# the piecework WorkerTask/WalletEntry system used on the Team Tasks tab.
# ══════════════════════════════════════════════════════════════════════════════

def _employee_to_dict(emp):
    """Serialize an Employee (with prefetched payments) + computed totals."""
    total_paid = Decimal("0")
    spent = Decimal("0")
    last_payment_date = None
    for p in emp.payments.all():
        # Owner draws aren't wages — keep them out of "total paid".
        if p.payment_type == "spent":
            spent += p.amount
            continue
        total_paid += p.amount
        if last_payment_date is None or p.paid_on > last_payment_date:
            last_payment_date = p.paid_on
    return {
        "id": emp.id,
        "full_name": emp.full_name,
        "phone": emp.phone,
        "email": emp.email,
        "designation": emp.designation,
        "department": emp.department,
        "date_of_joining": str(emp.date_of_joining) if emp.date_of_joining else None,
        "date_of_leaving": str(emp.date_of_leaving) if emp.date_of_leaving else None,
        "status": emp.status,
        "salary_type": emp.salary_type,
        "monthly_salary": str(emp.monthly_salary),
        "weekly_off_day": emp.weekly_off_day,
        "paid_leave_per_month": str(emp.paid_leave_per_month),
        "address_line1": emp.address_line1,
        "address_line2": emp.address_line2,
        "city": emp.city,
        "state": emp.state,
        "pincode": emp.pincode,
        "account_holder_name": emp.account_holder_name,
        "bank_name": emp.bank_name,
        "account_number": emp.account_number,
        "ifsc_code": emp.ifsc_code,
        "upi_id": emp.upi_id,
        "emergency_contact_name": emp.emergency_contact_name,
        "emergency_contact_phone": emp.emergency_contact_phone,
        "notes": emp.notes,
        "total_paid": str(total_paid),
        "spent": str(spent),
        "last_payment_date": str(last_payment_date) if last_payment_date else None,
        "created_at": emp.created_at.isoformat(),
    }


def _employee_payment_to_dict(p):
    return {
        "id": p.id,
        "employee_id": p.employee_id,
        "amount": str(p.amount),
        "paid_on": str(p.paid_on),
        "payment_type": p.payment_type,
        "method": p.method,
        "reference": p.reference,
        "note": p.note,
        "salary_month": p.salary_month.strftime("%Y-%m") if p.salary_month else None,
        "created_at": p.created_at.isoformat(),
    }


def _owner_to_dict(o):
    return {
        "id": o.id,
        "name": o.name,
        "phone": o.phone,
        "email": o.email,
        "pan": o.pan,
        "address_line1": o.address_line1,
        "address_line2": o.address_line2,
        "city": o.city,
        "state": o.state,
        "pincode": o.pincode,
        "account_holder_name": o.account_holder_name,
        "bank_name": o.bank_name,
        "account_number": o.account_number,
        "ifsc_code": o.ifsc_code,
        "upi_id": o.upi_id,
        "ownership_percent": str(o.ownership_percent) if o.ownership_percent is not None else None,
        "notes": o.notes,
        "created_at": o.created_at.isoformat(),
    }


_EMPLOYEE_FIELDS = [
    "full_name", "phone", "email", "designation", "department", "status", "salary_type",
    "address_line1", "address_line2", "city", "state", "pincode",
    "account_holder_name", "bank_name", "account_number", "ifsc_code", "upi_id",
    "emergency_contact_name", "emergency_contact_phone", "notes",
]
# Payroll terms are typed, so they can't ride along with the plain-text fields
# above — an empty string would fail to coerce on the DecimalField.
_EMPLOYEE_NUMERIC_FIELDS = ["monthly_salary", "paid_leave_per_month"]


def _apply_employee_payroll_fields(emp, data):
    """Coerce the typed payroll terms off a request body onto an Employee."""
    for k in _EMPLOYEE_NUMERIC_FIELDS:
        if k in data:
            raw = data.get(k)
            setattr(emp, k, Decimal(str(raw)) if raw not in (None, "") else Decimal("0"))
    if "weekly_off_day" in data:
        raw = data.get("weekly_off_day")
        # "" / null both mean "no weekly off", which is a real answer, not a blank.
        emp.weekly_off_day = int(raw) if raw not in (None, "") else None

_OWNER_FIELDS = [
    "name", "phone", "email", "pan",
    "address_line1", "address_line2", "city", "state", "pincode",
    "account_holder_name", "bank_name", "account_number", "ifsc_code", "upi_id", "notes",
]


@api_view(["GET", "POST"])
def employees_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = Employee.objects.filter(business=business).prefetch_related("payments")
        status_filter = request.GET.get("status", "")
        search = request.GET.get("search", "").strip()
        if status_filter:
            qs = qs.filter(status=status_filter)
        if search:
            qs = qs.filter(
                DQ(full_name__icontains=search) | DQ(phone__icontains=search) |
                DQ(designation__icontains=search)
            )
        results = [_employee_to_dict(e) for e in qs]
        return Response({"results": results, "total": len(results)})

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can add employees."}, status=403)

    data = request.data
    if not (data.get("full_name") or "").strip():
        return Response({"error": "full_name is required."}, status=400)
    fields = {k: data.get(k, "") for k in _EMPLOYEE_FIELDS if k in data}
    for k in ("date_of_joining", "date_of_leaving"):
        if data.get(k):
            fields[k] = data[k]
    emp = Employee(business=business, created_by=request.user, **fields)
    _apply_employee_payroll_fields(emp, data)
    emp.save()
    return Response(_employee_to_dict(emp), status=status.HTTP_201_CREATED)


@api_view(["GET", "PUT", "DELETE"])
def employee_detail(request, business_id, employee_id):
    business = get_authorized_business(request, business_id)
    try:
        emp = Employee.objects.prefetch_related("payments").get(pk=employee_id, business=business)
    except Employee.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        return Response(_employee_to_dict(emp))

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit employees."}, status=403)

    if request.method == "DELETE":
        try:
            emp.delete()
        except ProtectedError:
            return Response(
                {"error": "This employee has recorded payments and can't be deleted — mark them inactive instead."},
                status=400,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)

    # PUT
    data = request.data
    for k in _EMPLOYEE_FIELDS:
        if k in data:
            setattr(emp, k, data[k])
    for k in ("date_of_joining", "date_of_leaving"):
        if k in data:
            setattr(emp, k, data[k] or None)
    _apply_employee_payroll_fields(emp, data)
    emp.save()
    return Response(_employee_to_dict(emp))


@api_view(["GET", "POST"])
def employee_payments_list(request, business_id, employee_id):
    business = get_authorized_business(request, business_id)
    try:
        emp = Employee.objects.get(pk=employee_id, business=business)
    except Employee.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        rows = list(emp.payments.all())
        return Response({
            "results": [_employee_payment_to_dict(p) for p in rows],
            "total_paid": str(sum((p.amount for p in rows if p.payment_type != "spent"), Decimal("0"))),
            "spent": str(sum((p.amount for p in rows if p.payment_type == "spent"), Decimal("0"))),
        })

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can record payments."}, status=403)

    data = request.data
    amount = Decimal(str(data.get("amount") or 0))
    if amount <= 0:
        return Response({"error": "amount must be greater than 0."}, status=400)
    paid_on = data.get("paid_on") or timezone.localdate()
    payment_type = data.get("payment_type", "salary")
    try:
        salary_month = _resolve_salary_month(data.get("salary_month"), paid_on, payment_type)
    except ValueError as e:
        return Response({"error": str(e)}, status=400)
    p = EmployeePayment.objects.create(
        business=business,
        employee=emp,
        created_by=request.user,
        amount=amount,
        paid_on=paid_on,
        payment_type=payment_type,
        method=data.get("method", "cash"),
        reference=data.get("reference", ""),
        note=data.get("note", ""),
        salary_month=salary_month,
    )
    return Response(_employee_payment_to_dict(p), status=status.HTTP_201_CREATED)


@api_view(["PUT", "DELETE"])
def employee_payment_detail(request, business_id, payment_id):
    business = get_authorized_business(request, business_id)
    try:
        p = EmployeePayment.objects.get(pk=payment_id, business=business)
    except EmployeePayment.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit payments."}, status=403)

    if request.method == "DELETE":
        p.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    data = request.data
    if "amount" in data:
        amount = Decimal(str(data.get("amount") or 0))
        if amount <= 0:
            return Response({"error": "amount must be greater than 0."}, status=400)
        p.amount = amount
    for k in ("paid_on", "payment_type", "method", "reference", "note"):
        if k in data:
            setattr(p, k, data[k])
    if "salary_month" in data:
        try:
            p.salary_month = _resolve_salary_month(data.get("salary_month"), p.paid_on, p.payment_type)
        except ValueError as e:
            return Response({"error": str(e)}, status=400)
    p.save()
    return Response(_employee_payment_to_dict(p))


@api_view(["GET"])
def employees_summary(request, business_id):
    business = get_authorized_business(request, business_id)
    active_count = Employee.objects.filter(business=business, status="active").count()

    all_payments = EmployeePayment.objects.filter(business=business)
    payments = all_payments.exclude(payment_type="spent")
    all_time = payments.aggregate(s=Sum("amount"))["s"] or Decimal("0")

    start, end = _month_range(timezone.localdate().strftime("%Y-%m"))
    this_month = payments.filter(paid_on__gte=start, paid_on__lt=end).aggregate(s=Sum("amount"))["s"] or Decimal("0")
    spent_qs = all_payments.filter(payment_type="spent")
    spent_all_time = spent_qs.aggregate(s=Sum("amount"))["s"] or Decimal("0")
    spent_this_month = spent_qs.filter(paid_on__gte=start, paid_on__lt=end).aggregate(s=Sum("amount"))["s"] or Decimal("0")

    by_type = {}
    for ptype, total in payments.values_list("payment_type").annotate(s=Sum("amount")):
        by_type[ptype] = str(total)

    return Response({
        "active_employees": active_count,
        "total_paid_this_month": str(this_month),
        "total_paid_all_time": str(all_time),
        "spent_this_month": str(spent_this_month),
        "spent_all_time": str(spent_all_time),
        "by_payment_type": by_type,
    })


# ══════════════════════════════════════════════════════════════════════════════
# Payroll: attendance, per-employee holidays, and the monthly salary run.
#
# The model of the world here is deliberately small, because the people using
# it run a warehouse, not an HR department:
#
#   · Salary is quoted per month. The day rate is monthly_salary ÷ the calendar
#     days in that month, so a 30-day and a 31-day month both pay the quoted
#     figure when nobody is absent — which is what "monthly salary" means to
#     the person receiving it.
#   · Weekly offs and holidays are paid. They're days off, not deductions.
#   · A day with no attendance row is a day worked. Only exceptions get typed
#     in, so an empty register means a full month, not an unpaid one.
#   · Salary is paid in arrears — the money that moves on 1 October settles
#     September — so a month becomes due the moment it ends.
# ══════════════════════════════════════════════════════════════════════════════

_PAYROLL_LOOKBACK_MONTHS = 6                        # how far back "due" reaches
_PAISE = Decimal("0.01")


def _days(value):
    """Day counts as a clean string — '30' not '30.0', but '26.5' kept.

    Decimal arithmetic carries the scale of its widest operand, so a month with
    one half-day would otherwise report every other month's days to one decimal
    place too. Normalising here keeps the payslip readable.
    """
    d = Decimal(value)
    return str(d.quantize(Decimal("1")) if d == d.to_integral_value() else d.normalize())


def _to_date(value):
    """Accept a date or an ISO 'YYYY-MM-DD' string; raise ValueError otherwise."""
    if isinstance(value, date_cls):
        return value
    return datetime.strptime(str(value), "%Y-%m-%d").date()


def _month_start(d):
    return d.replace(day=1)


def _shift_month(d, n):
    """First of the month n months away from d's month (n may be negative)."""
    total = (d.year * 12 + d.month - 1) + n
    return date_cls(total // 12, total % 12 + 1, 1)


def _parse_month_start(raw):
    """'YYYY-MM' (or 'YYYY-MM-DD') -> first of that month."""
    s = str(raw).strip()
    parts = s.split("-")
    if len(parts) < 2:
        raise ValueError("month must look like YYYY-MM.")
    try:
        return date_cls(int(parts[0]), int(parts[1]), 1)
    except ValueError:
        raise ValueError("month must look like YYYY-MM.")


def _resolve_salary_month(raw, paid_on, payment_type):
    """Which month a payment settles.

    Only salary and advance rows carry a month — a bonus or a reimbursement is
    money on top, not a wage being cleared, and tagging it to a month would
    silently cancel out real salary owed. When the month isn't given for a
    salary row we assume the previous one, since that is what paying on the 1st
    means in practice; the caller can always override.
    """
    if payment_type not in ("salary", "advance"):
        return None
    if raw not in (None, ""):
        return _parse_month_start(raw)
    if payment_type == "advance":
        # An advance is drawn against the month you're standing in.
        return _month_start(_to_date(paid_on))
    return _shift_month(_month_start(_to_date(paid_on)), -1)


def _employment_window(emp, month_start, month_end):
    """The slice of [month_start, month_end] this employee was actually employed for.

    Returns (start, end) or None when they hadn't joined yet / had already left,
    so a mid-month joiner is paid from their joining date rather than the 1st.
    """
    start = month_start
    end = month_end
    if emp.date_of_joining and emp.date_of_joining > start:
        start = emp.date_of_joining
    if emp.date_of_leaving and emp.date_of_leaving < end:
        end = emp.date_of_leaving
    return (start, end) if start <= end else None


_EXTRA_PAY_REASON_LABELS = dict(EmployeeAttendance.EXTRA_PAY_REASON_CHOICES)


def _compute_payroll(emp, month_start, attendance, holiday_dates, payments):
    """Build one employee's payslip for one month.

    `attendance` is {date: EmployeeAttendance}, `holiday_dates` a set of dates
    that count as holidays for this employee, and `payments` the EmployeePayment
    rows already tagged to this month. All three are passed in rather than
    queried here so the monthly register can load them once for everybody.
    """
    days_in_month = calendar.monthrange(month_start.year, month_start.month)[1]
    month_end = month_start.replace(day=days_in_month)
    ym = month_start.strftime("%Y-%m")

    day_rate = (emp.monthly_salary / Decimal(days_in_month)) if emp.monthly_salary else Decimal("0")

    window = _employment_window(emp, month_start, month_end)
    if window is None:
        return {
            "month": ym, "employee_id": emp.id, "employee_name": emp.full_name,
            "employed": False, "monthly_salary": str(emp.monthly_salary),
            "days_in_month": days_in_month, "eligible_days": 0,
            "present_days": 0, "half_days": 0, "paid_leave_days": "0.0",
            "unpaid_leave_days": "0.0", "absent_days": 0,
            "week_off_days": 0, "holiday_days": 0,
            "lop_days": "0.0", "payable_days": "0.0",
            "day_rate": str(day_rate.quantize(_PAISE)),
            "earned_salary": "0.00", "extra_pay": "0.00", "extra_pay_breakdown": [], "overtime_hours": "0.00",
            "net_payable": "0.00", "settled": "0.00", "due": "0.00",
            "advances": "0.00", "bonus": "0.00",
        }

    start, end = window
    eligible_days = (end - start).days + 1

    present = half = absent = 0
    paid_leave = unpaid_leave = 0
    week_offs = holidays = 0
    extra_pay = Decimal("0")
    overtime_hours = Decimal("0")
    # {reason: {"amount", "days"}} — why the extra pay was earned. Rows saved
    # before reasons existed land under "" and show as "unspecified".
    extra_by_reason = {}

    day = start
    while day <= end:
        row = attendance.get(day)
        if row:
            extra_pay += row.extra_pay
            overtime_hours += row.overtime_hours
            if row.extra_pay:
                slot = extra_by_reason.setdefault(row.extra_pay_reason or "", {"amount": Decimal("0"), "days": 0})
                slot["amount"] += row.extra_pay
                slot["days"] += 1

        # A holiday outranks a weekly off (they can coincide), and both outrank
        # attendance: you can't be marked absent on a day you weren't due in.
        if day in holiday_dates:
            holidays += 1
        elif emp.weekly_off_day is not None and day.weekday() == emp.weekly_off_day:
            week_offs += 1
        else:
            status_ = row.status if row else "present"
            if status_ == "half_day":
                half += 1
            elif status_ == "paid_leave":
                paid_leave += 1
            elif status_ == "unpaid_leave":
                unpaid_leave += 1
            elif status_ == "absent":
                absent += 1
            else:
                present += 1
        day += timedelta(days=1)

    # Paid leave is only paid up to the monthly quota; the rest falls to LOP.
    quota = emp.paid_leave_per_month or Decimal("0")
    paid_leave_honoured = min(Decimal(paid_leave), quota)
    excess_leave = Decimal(paid_leave) - paid_leave_honoured

    lop_days = Decimal(unpaid_leave) + Decimal(absent) + excess_leave + (Decimal(half) * Decimal("0.5"))
    payable_days = Decimal(eligible_days) - lop_days
    if payable_days < 0:
        payable_days = Decimal("0")

    earned = (day_rate * payable_days).quantize(_PAISE)
    net_payable = (earned + extra_pay).quantize(_PAISE)

    settled = Decimal("0")
    advances = Decimal("0")
    bonus = Decimal("0")
    for p in payments:
        if p.payment_type in ("salary", "advance"):
            settled += p.amount
            if p.payment_type == "advance":
                advances += p.amount
        elif p.payment_type == "bonus":
            bonus += p.amount

    return {
        "month": ym,
        "employee_id": emp.id,
        "employee_name": emp.full_name,
        "designation": emp.designation,
        "employed": True,
        "monthly_salary": str(emp.monthly_salary),
        "days_in_month": days_in_month,
        "eligible_days": eligible_days,
        "present_days": present,
        "half_days": half,
        "paid_leave_days": _days(paid_leave),
        "paid_leave_honoured": _days(paid_leave_honoured),
        "unpaid_leave_days": _days(Decimal(unpaid_leave) + excess_leave),
        "absent_days": absent,
        "week_off_days": week_offs,
        "holiday_days": holidays,
        "lop_days": _days(lop_days),
        "payable_days": _days(payable_days),
        "day_rate": str(day_rate.quantize(_PAISE)),
        "earned_salary": str(earned),
        "extra_pay": str(extra_pay.quantize(_PAISE)),
        "extra_pay_breakdown": [
            {"reason": reason, "label": _EXTRA_PAY_REASON_LABELS.get(reason, "Unspecified"),
             "amount": str(v["amount"].quantize(_PAISE)), "days": v["days"]}
            for reason, v in sorted(extra_by_reason.items(), key=lambda kv: -kv[1]["amount"])
        ],
        "overtime_hours": _days(overtime_hours),
        "net_payable": str(net_payable),
        "settled": str(settled.quantize(_PAISE)),
        "advances": str(advances.quantize(_PAISE)),
        "bonus": str(bonus.quantize(_PAISE)),
        "due": str((net_payable - settled).quantize(_PAISE)),
    }


def _holiday_dates_for(emp, rows):
    """Dates off for one employee: the business-wide holidays plus their own."""
    return {r.date for r in rows if r.employee_id is None or r.employee_id == emp.id}


def _payroll_register(business, month_start, employees=None):
    """Payslips for every employee for one month, with one query per table."""
    days_in_month = calendar.monthrange(month_start.year, month_start.month)[1]
    month_end = month_start.replace(day=days_in_month)

    if employees is None:
        employees = list(Employee.objects.filter(business=business))
    emp_ids = [e.id for e in employees]

    att_rows = EmployeeAttendance.objects.filter(
        business=business, employee_id__in=emp_ids, date__gte=month_start, date__lte=month_end
    )
    by_emp_att = {}
    for r in att_rows:
        by_emp_att.setdefault(r.employee_id, {})[r.date] = r

    holiday_rows = list(EmployeeHoliday.objects.filter(
        business=business, date__gte=month_start, date__lte=month_end
    ))

    pay_rows = EmployeePayment.objects.filter(
        business=business, employee_id__in=emp_ids, salary_month=month_start
    )
    by_emp_pay = {}
    for p in pay_rows:
        by_emp_pay.setdefault(p.employee_id, []).append(p)

    return [
        _compute_payroll(
            emp, month_start,
            by_emp_att.get(emp.id, {}),
            _holiday_dates_for(emp, holiday_rows),
            by_emp_pay.get(emp.id, []),
        )
        for emp in employees
    ]


def _owner_spent(business, date_from="", date_to=""):
    """Total of "spent" (owner draw) payments paid on a day inside the range."""
    qs = EmployeePayment.objects.filter(business=business, payment_type="spent")
    if date_from:
        qs = qs.filter(paid_on__gte=date_from)
    if date_to:
        qs = qs.filter(paid_on__lte=date_to)
    return qs.aggregate(t=Sum("amount"))["t"] or Decimal("0")


def _salary_cost(business, date_from="", date_to=""):
    """What the business's employees cost over [date_from, date_to] (YYYY-MM-DD,
    either may be blank), for deducting salaries from profit.

    Built from the same payslips as the Payroll Run, so the two can't disagree:
      · earned salary — each month's earned figure, pro-rated by the share of
        that month's days inside the range (a full month counts in full);
      · extra pay — exactly what was entered on days inside the range
        (Sunday working, holiday working, overtime);
      · bonuses — paid on a date inside the range.
    Accrual, not cash: September's wage is September's cost even though it is
    paid on 1 October. Days that haven't happened yet are never counted.
    """
    employees = list(Employee.objects.filter(business=business))
    zero = Decimal("0")
    empty = {"total": zero, "earned": zero, "extra_pay": zero, "bonus": zero, "months": []}
    if not employees:
        return empty

    today = timezone.localdate()
    try:
        start = _to_date(date_from) if date_from else None
        end = _to_date(date_to) if date_to else today
    except ValueError:
        return empty
    if start is None:
        start = min(e.date_of_joining or timezone.localdate(e.created_at) for e in employees)
    end = min(end, today)
    if start > end:
        return empty

    earned_total = zero
    months = []
    month = _month_start(start)
    while month <= end:
        days_in_month = calendar.monthrange(month.year, month.month)[1]
        month_end = month.replace(day=days_in_month)
        overlap = (min(end, month_end) - max(start, month)).days + 1
        rows = [r for r in _payroll_register(business, month, employees) if r["employed"]]
        month_earned = sum((Decimal(r["earned_salary"]) for r in rows), zero)
        share = (month_earned * Decimal(overlap) / Decimal(days_in_month)).quantize(_PAISE)
        earned_total += share
        months.append({
            "month": month.strftime("%Y-%m"),
            "earned": str(share),
            "days_counted": overlap,
            "days_in_month": days_in_month,
        })
        month = _shift_month(month, 1)

    extra_pay = EmployeeAttendance.objects.filter(
        business=business, date__gte=start, date__lte=end,
    ).aggregate(t=Sum("extra_pay"))["t"] or zero
    bonus = EmployeePayment.objects.filter(
        business=business, payment_type="bonus", paid_on__gte=start, paid_on__lte=end,
    ).aggregate(t=Sum("amount"))["t"] or zero

    return {
        "total": (earned_total + extra_pay + bonus).quantize(_PAISE),
        "earned": earned_total.quantize(_PAISE),
        "extra_pay": Decimal(extra_pay).quantize(_PAISE),
        "bonus": Decimal(bonus).quantize(_PAISE),
        "months": months,
        "from": str(start),
        "to": str(end),
    }


def _attendance_to_dict(a):
    return {
        "id": a.id,
        "employee_id": a.employee_id,
        "date": str(a.date),
        "status": a.status,
        "overtime_hours": str(a.overtime_hours),
        "extra_pay": str(a.extra_pay),
        "extra_pay_reason": a.extra_pay_reason,
        "note": a.note,
    }


def _holiday_to_dict(h):
    return {
        "id": h.id,
        "date": str(h.date),
        "name": h.name,
        "employee_id": h.employee_id,
        "employee_name": h.employee.full_name if h.employee_id else None,
        "scope": "employee" if h.employee_id else "business",
    }


@api_view(["GET"])
def employee_payroll(request, business_id, employee_id):
    """One employee's payslip for ?month=YYYY-MM (defaults to last month)."""
    business = get_authorized_business(request, business_id)
    try:
        emp = Employee.objects.get(pk=employee_id, business=business)
    except Employee.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    raw_month = request.GET.get("month")
    try:
        month_start = (_parse_month_start(raw_month) if raw_month
                       else _shift_month(_month_start(timezone.localdate()), -1))
    except ValueError as e:
        return Response({"error": str(e)}, status=400)

    slip = _payroll_register(business, month_start, employees=[emp])[0]

    days_in_month = calendar.monthrange(month_start.year, month_start.month)[1]
    att = EmployeeAttendance.objects.filter(
        employee=emp, date__gte=month_start, date__lte=month_start.replace(day=days_in_month)
    )
    holidays = EmployeeHoliday.objects.filter(
        business=business, date__gte=month_start, date__lte=month_start.replace(day=days_in_month)
    ).select_related("employee")

    slip["attendance"] = [_attendance_to_dict(a) for a in att]
    slip["holidays"] = [_holiday_to_dict(h) for h in holidays
                        if h.employee_id in (None, emp.id)]
    return Response(slip)


@api_view(["GET"])
def payroll_register(request, business_id):
    """The whole month's salary run — one row per employee."""
    business = get_authorized_business(request, business_id)

    raw_month = request.GET.get("month")
    try:
        month_start = (_parse_month_start(raw_month) if raw_month
                       else _shift_month(_month_start(timezone.localdate()), -1))
    except ValueError as e:
        return Response({"error": str(e)}, status=400)

    employees = list(Employee.objects.filter(business=business))
    rows = [r for r in _payroll_register(business, month_start, employees) if r["employed"]]

    totals = {
        "earned_salary": sum((Decimal(r["earned_salary"]) for r in rows), Decimal("0")),
        "extra_pay": sum((Decimal(r["extra_pay"]) for r in rows), Decimal("0")),
        "net_payable": sum((Decimal(r["net_payable"]) for r in rows), Decimal("0")),
        "settled": sum((Decimal(r["settled"]) for r in rows), Decimal("0")),
        "due": sum((Decimal(r["due"]) for r in rows), Decimal("0")),
    }
    return Response({
        "month": month_start.strftime("%Y-%m"),
        "results": rows,
        "totals": {k: str(v.quantize(_PAISE)) for k, v in totals.items()},
        # The month can only be paid out once it's over — that's the arrears rule.
        "is_closed": month_start < _month_start(timezone.localdate()),
        # So the Salary tab can say whether this cost is coming off profit.
        "deducted_from_profit": bool(getattr(business, "profile", None)
                                     and business.profile.deduct_employee_salaries),
    })


@api_view(["GET"])
def salary_due(request, business_id):
    """Outstanding salary across the recent closed months — the Overview reminder.

    Only closed months count: this month's wage isn't late, it isn't owed yet.
    """
    business = get_authorized_business(request, business_id)
    today = timezone.localdate()
    this_month = _month_start(today)

    employees = [e for e in Employee.objects.filter(business=business)
                 if e.monthly_salary and e.monthly_salary > 0]
    if not employees:
        return Response({"total_due": "0.00", "months": [], "employees": [],
                         "employee_count": 0, "oldest_month": None})

    months = [_shift_month(this_month, -n) for n in range(1, _PAYROLL_LOOKBACK_MONTHS + 1)]

    per_employee = {}
    month_totals = []
    total_due = Decimal("0")

    for month_start in months:
        rows = _payroll_register(business, month_start, employees)
        month_due = Decimal("0")
        for r in rows:
            due = Decimal(r["due"])
            if due <= 0:
                continue
            month_due += due
            slot = per_employee.setdefault(
                r["employee_id"], {"employee_id": r["employee_id"], "employee_name": r["employee_name"],
                                   "due": Decimal("0"), "months": []})
            slot["due"] += due
            slot["months"].append({"month": r["month"], "due": str(due)})
        if month_due > 0:
            month_totals.append({"month": month_start.strftime("%Y-%m"), "due": str(month_due.quantize(_PAISE))})
            total_due += month_due

    people = sorted(per_employee.values(), key=lambda x: -x["due"])
    for p in people:
        p["due"] = str(p["due"].quantize(_PAISE))

    month_totals.sort(key=lambda m: m["month"])
    return Response({
        "total_due": str(total_due.quantize(_PAISE)),
        "employee_count": len(people),
        "employees": people,
        "months": month_totals,
        "oldest_month": month_totals[0]["month"] if month_totals else None,
    })


@api_view(["GET", "POST"])
def attendance_list(request, business_id):
    """Read a month of attendance, or mark a day.

    POST is an upsert on (employee, date) — marking the same day twice corrects
    it rather than stacking a second row, which the unique constraint forbids
    anyway.
    """
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = EmployeeAttendance.objects.filter(business=business)
        raw_month = request.GET.get("month")
        if raw_month:
            try:
                month_start = _parse_month_start(raw_month)
            except ValueError as e:
                return Response({"error": str(e)}, status=400)
            last = calendar.monthrange(month_start.year, month_start.month)[1]
            qs = qs.filter(date__gte=month_start, date__lte=month_start.replace(day=last))
        if request.GET.get("employee_id"):
            qs = qs.filter(employee_id=request.GET["employee_id"])
        return Response({"results": [_attendance_to_dict(a) for a in qs]})

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can mark attendance."}, status=403)

    data = request.data
    try:
        emp = Employee.objects.get(pk=data.get("employee_id"), business=business)
    except (Employee.DoesNotExist, ValueError, TypeError):
        return Response({"error": "employee_id is required and must belong to this business."}, status=400)
    try:
        day = _to_date(data.get("date"))
    except (ValueError, TypeError):
        return Response({"error": "date is required, as YYYY-MM-DD."}, status=400)

    status_ = data.get("status", "present")
    if status_ not in dict(EmployeeAttendance.STATUS_CHOICES):
        return Response({"error": f"Unknown status '{status_}'."}, status=400)

    try:
        extra_pay = Decimal(str(data.get("extra_pay") or 0))
    except InvalidOperation:
        return Response({"error": "extra_pay must be a number."}, status=400)
    if extra_pay < 0:
        return Response({"error": "extra_pay can't be negative."}, status=400)
    # A reason only means something when there is extra pay to explain.
    extra_pay_reason = (data.get("extra_pay_reason") or "") if extra_pay > 0 else ""
    if extra_pay_reason and extra_pay_reason not in dict(EmployeeAttendance.EXTRA_PAY_REASON_CHOICES):
        return Response({"error": f"Unknown extra pay reason '{extra_pay_reason}'."}, status=400)
    if extra_pay > 0 and not extra_pay_reason:
        return Response({"error": "Pick what the extra pay is for (e.g. Sunday working)."}, status=400)

    row, _created = EmployeeAttendance.objects.update_or_create(
        employee=emp, date=day,
        defaults={
            "business": business,
            "status": status_,
            "overtime_hours": Decimal(str(data.get("overtime_hours") or 0)),
            "extra_pay": extra_pay,
            "extra_pay_reason": extra_pay_reason,
            "note": data.get("note", ""),
            "created_by": request.user,
        },
    )
    return Response(_attendance_to_dict(row), status=status.HTTP_201_CREATED)


@api_view(["DELETE"])
def attendance_detail(request, business_id, attendance_id):
    """Clear a marked day, returning it to the default 'worked'."""
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit attendance."}, status=403)
    deleted, _ = EmployeeAttendance.objects.filter(pk=attendance_id, business=business).delete()
    if not deleted:
        return Response({"error": "Not found"}, status=404)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["GET", "POST"])
def holidays_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = EmployeeHoliday.objects.filter(business=business).select_related("employee")
        raw_month = request.GET.get("month")
        if raw_month:
            try:
                month_start = _parse_month_start(raw_month)
            except ValueError as e:
                return Response({"error": str(e)}, status=400)
            last = calendar.monthrange(month_start.year, month_start.month)[1]
            qs = qs.filter(date__gte=month_start, date__lte=month_start.replace(day=last))
        if request.GET.get("year"):
            qs = qs.filter(date__year=request.GET["year"])
        return Response({"results": [_holiday_to_dict(h) for h in qs]})

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can add holidays."}, status=403)

    data = request.data
    try:
        day = _to_date(data.get("date"))
    except (ValueError, TypeError):
        return Response({"error": "date is required, as YYYY-MM-DD."}, status=400)
    name = (data.get("name") or "").strip()
    if not name:
        return Response({"error": "name is required."}, status=400)

    emp = None
    if data.get("employee_id"):
        try:
            emp = Employee.objects.get(pk=data["employee_id"], business=business)
        except (Employee.DoesNotExist, ValueError, TypeError):
            return Response({"error": "That employee doesn't belong to this business."}, status=400)

    row, _created = EmployeeHoliday.objects.update_or_create(
        business=business, employee=emp, date=day, defaults={"name": name},
    )
    return Response(_holiday_to_dict(row), status=status.HTTP_201_CREATED)


@api_view(["DELETE"])
def holiday_detail(request, business_id, holiday_id):
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can delete holidays."}, status=403)
    deleted, _ = EmployeeHoliday.objects.filter(pk=holiday_id, business=business).delete()
    if not deleted:
        return Response({"error": "Not found"}, status=404)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(["GET", "POST"])
def owners_list(request, business_id):
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        rows = BusinessOwner.objects.filter(business=business)
        return Response({"results": [_owner_to_dict(o) for o in rows], "total": rows.count()})

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can add owners."}, status=403)

    data = request.data
    if not (data.get("name") or "").strip():
        return Response({"error": "name is required."}, status=400)
    fields = {k: data.get(k, "") for k in _OWNER_FIELDS if k in data}
    if data.get("ownership_percent") not in (None, ""):
        fields["ownership_percent"] = Decimal(str(data["ownership_percent"]))
    owner = BusinessOwner.objects.create(business=business, **fields)
    return Response(_owner_to_dict(owner), status=status.HTTP_201_CREATED)


@api_view(["GET", "PUT", "DELETE"])
def owner_detail(request, business_id, owner_id):
    business = get_authorized_business(request, business_id)
    try:
        owner = BusinessOwner.objects.get(pk=owner_id, business=business)
    except BusinessOwner.DoesNotExist:
        return Response({"error": "Not found"}, status=404)

    if request.method == "GET":
        return Response(_owner_to_dict(owner))

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit owners."}, status=403)

    if request.method == "DELETE":
        owner.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    data = request.data
    for k in _OWNER_FIELDS:
        if k in data:
            setattr(owner, k, data[k])
    if "ownership_percent" in data:
        owner.ownership_percent = Decimal(str(data["ownership_percent"])) if data["ownership_percent"] not in (None, "") else None
    owner.save()
    return Response(_owner_to_dict(owner))


@api_view(["GET"])
def tax_check(request, business_id):
    """Compare the tax % set on each SKU (FinalPrice.tax_percent) against the
    GST % Meesho actually reports on that SKU's payments
    (OrderPayment.product_gst_percent), and flag mismatches.

    Query params: status = mismatch|match|no_data|unset|all (default all),
    search (sku / parent).
    """
    from collections import defaultdict, Counter
    business = get_authorized_business(request, business_id)
    status_filter = request.GET.get("status", "all")
    search = request.GET.get("search", "").strip().lower()

    # Meesho GST per SKU (bucketed to whole-percent) from payment rows.
    gst_counts = defaultdict(Counter)
    for sku, gst in (
        OrderPayment.objects
        .filter(business=business)
        .exclude(product_gst_percent__isnull=True)
        .exclude(supplier_sku__isnull=True).exclude(supplier_sku="")
        .values_list("supplier_sku", "product_gst_percent")
        .iterator()
    ):
        gst_counts[sku][int(round(float(gst)))] += 1

    results = []
    counts = {"priced": 0, "matched": 0, "mismatched": 0, "no_data": 0, "unset": 0}

    for fp in FinalPrice.objects.filter(business=business).select_related("parent"):
        counts["priced"] += 1
        set_tax = fp.tax_percent
        counter = gst_counts.get(fp.sku_id)
        parent = fp.parent.item_id if fp.parent_id else None

        if not counter:
            row_status = "no_data"
            meesho = None
            values = []
            order_count = 0
        else:
            meesho = counter.most_common(1)[0][0]
            values = sorted(counter.keys())
            order_count = sum(counter.values())
            if set_tax is None:
                row_status = "unset"
            elif int(set_tax) == meesho:
                row_status = "match"
            else:
                row_status = "mismatch"

        counts_key = {"no_data": "no_data", "match": "matched", "mismatch": "mismatched", "unset": "unset"}[row_status]
        counts[counts_key] += 1

        row = {
            "sku_id": fp.sku_id,
            "parent": parent,
            "set_tax": set_tax,
            "meesho_gst": meesho,
            "meesho_values": values,
            "multiple_meesho": len(values) > 1,
            "diff": (int(set_tax) - meesho) if (set_tax is not None and meesho is not None) else None,
            "order_count": order_count,
            "status": row_status,
        }
        if status_filter != "all" and row_status != status_filter:
            continue
        if search and search not in fp.sku_id.lower() and not (parent and search in parent.lower()):
            continue
        results.append(row)

    # SKUs Meesho charges GST on but that have no FinalPrice row (unpriced).
    priced_skus = {
        _sku_key(s) for s in
        FinalPrice.objects.filter(business=business).values_list("sku_id", flat=True)
    }
    unpriced_with_orders = sum(1 for s in gst_counts if _sku_key(s) not in priced_skus)

    # Mismatches first, biggest |diff| first.
    order_rank = {"mismatch": 0, "unset": 1, "no_data": 2, "match": 3}
    results.sort(key=lambda r: (order_rank.get(r["status"], 9), -(abs(r["diff"]) if r["diff"] is not None else 0)))

    return Response({
        "kpi": {
            "priced_skus": counts["priced"],
            "matched": counts["matched"],
            "mismatched": counts["mismatched"],
            "no_meesho_data": counts["no_data"],
            "unset": counts["unset"],
            "unpriced_with_orders": unpriced_with_orders,
        },
        "results": results,
    })


# ══════════════════════════════════════════════════════════════════════════════
# Return deliveries — returns physically received back, and their 7-day claims
# ══════════════════════════════════════════════════════════════════════════════

# Header names in the Meesho "Returns → Completed/Delivered" CSV → model fields.
_RETURN_COL_MAP = {
    "product name":           "product_name",
    "sku":                    "sku",
    "variation":              "variation",
    "meesho pid":             "meesho_pid",
    "category":               "category",
    "qty":                    "qty",
    "order number":           "order_no",
    "suborder number":        "suborder_no",
    "sub order number":       "suborder_no",
    "dispatch date":          "dispatch_date",
    "return created date":    "return_created_date",
    "type of return":         "type_of_return",
    "sub type":               "sub_type",
    "delivered date":         "delivered_date",
    "courier partner":        "courier_partner",
    "awb number":             "awb_number",
    "tracking link":          "tracking_link",
    "proof of delivery":      "proof_of_delivery",
    "return price type":      "return_price_type",
    "return reason":          "return_reason",
    "detailed return reason": "detailed_return_reason",
    "otp verified at":        "otp_verified_at",
    # Only on the "In transit" export.
    "expected delivery date": "expected_delivery_date",
    "status":                 "transit_status",
    "attempt":                "delivery_attempt",
}

# Cells Meesho writes to mean "nothing here".
_RETURN_BLANK_VALUES = {"", "nan", "none", "null", "na", "n/a", "-", "--"}

# Claim fields a client may write, and the statuses that mean the claim has
# already been dealt with (so no countdown applies any more).
_CLAIM_WRITABLE = {
    "claim_status", "claim_amount", "claim_reference", "claim_notes", "verify_result",
    "packet_id",
}


def _check_packet(business, row, scanned):
    """
    Verify a scanned packet id against what we know went out for this sub-order.

    Compared against, in order: the return's own reverse AWB, then the outbound
    label's AWB, then the sub-order number itself — because what is printed on a
    returned parcel varies by courier, and any of the three is a legitimate match.

    Matching is loose on purpose: scanners pick up carrier prefixes and separators
    that aren't part of the number, so both sides are reduced to their
    alphanumerics and a containment test either way counts as a hit. A strict
    equality test would flag genuine matches as mismatches, and a mismatch here
    tells the operator to stop and look — it must not cry wolf.
    """
    def norm(value):
        return "".join(ch for ch in str(value or "").upper() if ch.isalnum())

    scanned_n = norm(scanned)
    if not scanned_n:
        return ReturnDelivery.PACKET_UNKNOWN, ""

    label = LabelOrder.objects.filter(business=business, order_id=row.suborder_no).first()
    candidates = [
        row.awb_number,
        label.awb_number if label else None,
        row.suborder_no,
        row.order_no,
    ]

    for candidate in candidates:
        cand_n = norm(candidate)
        if not cand_n:
            continue
        if scanned_n == cand_n or scanned_n in cand_n or cand_n in scanned_n:
            return ReturnDelivery.PACKET_MATCH, str(candidate)

    # Nothing to compare against is materially different from a real mismatch:
    # one is missing data, the other is a wrong parcel in your hand.
    if not any(norm(c) for c in candidates):
        return ReturnDelivery.PACKET_UNKNOWN, ""

    return ReturnDelivery.PACKET_MISMATCH, str(next((c for c in candidates if norm(c)), ""))
_CLAIM_DECIDED  = (
    ReturnDelivery.CLAIM_RAISED,
    ReturnDelivery.CLAIM_APPROVED,
    ReturnDelivery.CLAIM_REJECTED,
)

# A scanned code shorter than this is too ambiguous to fuzzy-match — a stray
# keystroke shouldn't pull back ten unrelated returns.
_MIN_PARTIAL_SCAN_LEN = 6


def _return_text(val, blank_as_empty=True):
    """Sheet cell → clean string. Meesho's literal 'NA' placeholders become ''."""
    s = safe_str(val) or ""
    if blank_as_empty and s.strip().lower() in _RETURN_BLANK_VALUES:
        return ""
    return s.strip()


def _is_return_header(text):
    """The header row of either returns export: Delivered, or In transit (which
    has an expected delivery date instead of a delivered one)."""
    low = text.lower()
    return "suborder number" in low and ("delivered date" in low or "expected delivery date" in low)


def _find_return_header_row(lines):
    """
    The export starts with 6 lines of supplier metadata before the real header,
    and Meesho has moved that block around before — so locate the header by its
    content instead of hardcoding a skiprows count.
    """
    for idx, line in enumerate(lines[:60]):
        if _is_return_header(line):
            return idx
    return None


def _read_return_sheet(file):
    """Parse the uploaded returns export into a DataFrame with mapped columns."""
    name = (file.name or "").lower()

    if name.endswith((".xlsx", ".xls")):
        file.seek(0)
        raw = pd.read_excel(file, header=None, dtype=str)
        header_idx = None
        for idx, row in raw.iterrows():
            joined = " ".join(str(c).lower() for c in row.tolist() if c is not None)
            if _is_return_header(joined):
                header_idx = idx
                break
        if header_idx is None:
            raise ValueError("Could not find the header row (expected 'Suborder Number' and "
                             "'Delivered Date' or 'Expected Delivery Date').")
        df = raw.iloc[header_idx + 1:].copy()
        df.columns = [str(c) for c in raw.iloc[header_idx].tolist()]
    else:
        blob = file.read()
        text = None
        for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
            try:
                text = blob.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            text = blob.decode("utf-8", errors="replace")

        lines = text.splitlines()
        header_idx = _find_return_header_row(lines)
        if header_idx is None:
            raise ValueError("Could not find the header row (expected 'Suborder Number' and "
                             "'Delivered Date' or 'Expected Delivery Date').")
        df = pd.read_csv(io.StringIO("\n".join(lines[header_idx:])), dtype=str)

    df.columns = [str(c).strip().lower() for c in df.columns]
    df.rename(columns=_RETURN_COL_MAP, inplace=True)
    return df


@api_view(["POST"])
@parser_classes([MultiPartParser])
def return_deliveries_upload(request, business_id):
    """
    Upload a Meesho returns export (CSV or Excel): "Returns → Completed/Delivered"
    or "Returns → In transit". Which one it is comes from its columns (the
    in-transit one has an expected delivery date and a status, no delivered
    date); `kind` = delivered | in_transit, when sent, must agree.

    Keyed on (suborder_no, awb_number), so re-uploading an overlapping export
    updates rows in place, and a return first seen in transit becomes the same
    row once the delivered export lists it. Claim fields are deliberately left
    out of the update payload — an upload can never overwrite claim work
    already recorded. An in-transit sheet never touches a delivered return's
    delivered date, proof of delivery or stage.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        df = _read_return_sheet(file)
    except Exception as exc:
        return Response({"error": f"Could not read file: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

    if "suborder_no" not in df.columns:
        return Response(
            {"error": "Missing required column: Suborder Number"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    in_transit = "delivered_date" not in df.columns
    sheet_kind = "in_transit" if in_transit else "delivered"
    asked = str(request.data.get("kind") or "").strip().lower()
    if asked in ("delivered", "in_transit") and asked != sheet_kind:
        return Response(
            {"error": ("This is the In transit returns export — upload it under “In transit”."
                       if in_transit else
                       "This is the Delivered returns export — upload it under “Delivered”.")},
            status=status.HTTP_400_BAD_REQUEST,
        )

    counts = upsert_return_rows(business, (row for _, row in df.iterrows()), sheet_kind)
    return Response({"success": True, **counts, "kind": sheet_kind}, status=status.HTTP_201_CREATED)


# Which stage each kind of report puts a return in. A return delivered back to
# us stays delivered; lost/disposed only take over from in transit.
_RETURN_STAGE_OF = {
    "in_transit": ReturnDelivery.STAGE_IN_TRANSIT,
    "delivered":  ReturnDelivery.STAGE_DELIVERED,
    "lost":       ReturnDelivery.STAGE_LOST,
    "disposed":   ReturnDelivery.STAGE_DISPOSED,
}


def upsert_return_rows(business, rows, kind, now=None):
    """
    Write Meesho returns into ReturnDelivery — the rows of a returns export
    (return_deliveries_upload) or the Meesho sync's returns, already put in the
    export's shape (meesho_returns.normalize). `kind`: in_transit | delivered |
    lost | disposed. Keyed on (suborder_no, awb_number). Claim fields are never
    written, so neither can overwrite claim work; a delivered return never goes
    back to in transit, and a lost/disposed one only takes over from in transit.
    Returns the counts.
    """
    in_transit = kind == "in_transit"
    created = updated = skipped = unchanged = 0
    no_delivered_date = 0
    already_delivered = 0
    seen_keys = set()
    now = now or timezone.now()

    with transaction.atomic():
        for row in rows:
            suborder = _return_text(row.get("suborder_no"))
            if not suborder:
                skipped += 1
                continue

            awb = _return_text(row.get("awb_number"))
            key = (suborder, awb)
            if key in seen_keys:
                skipped += 1
                continue
            seen_keys.add(key)

            delivered = safe_date(row.get("delivered_date"))
            if delivered is None and kind == "delivered":
                no_delivered_date += 1

            qty = safe_int(row.get("qty"))

            defaults = {
                "order_no":               _return_text(row.get("order_no")),
                "product_name":           _return_text(row.get("product_name")),
                "sku":                    _return_text(row.get("sku")),
                "variation":              _return_text(row.get("variation")),
                "meesho_pid":             _return_text(row.get("meesho_pid")),
                "category":               _return_text(row.get("category")),
                "qty":                    1 if qty is None else max(0, qty),
                "dispatch_date":          safe_date(row.get("dispatch_date")),
                "return_created_date":    safe_date(row.get("return_created_date")),
                "type_of_return":         _return_text(row.get("type_of_return")),
                "sub_type":               _return_text(row.get("sub_type")),
                "courier_partner":        _return_text(row.get("courier_partner")),
                "tracking_link":          _return_text(row.get("tracking_link")),
                "return_price_type":      _return_text(row.get("return_price_type")),
                "return_reason":          _return_text(row.get("return_reason")),
                "detailed_return_reason": _return_text(row.get("detailed_return_reason")),
            }
            # Read by the Meesho sync only — an export doesn't have these.
            if row.get("synced") is True:
                defaults.update({
                    "meesho_status":     _return_text(row.get("meesho_status"))[:60],
                    "delivery_attempts": safe_int(row.get("delivery_attempts")),
                    "meesho_note":       _return_text(row.get("meesho_note"))[:200],
                    "synced_at":         now,
                })
                if row.get("meesho_image_url"):
                    defaults["meesho_image_url"] = row["meesho_image_url"]
            existing = ReturnDelivery.objects.filter(business=business, suborder_no=suborder, awb_number=awb).first()
            if in_transit:
                defaults.update({
                    "transit_status":         _return_text(row.get("transit_status"))[:60],
                    "expected_delivery_date": safe_date(row.get("expected_delivery_date")),
                    "delivery_attempt":       _return_text(row.get("delivery_attempt"))[:30],
                    "transit_updated_at":     now,
                })
                if existing and existing.stage != ReturnDelivery.STAGE_IN_TRANSIT:
                    already_delivered += 1     # already back with us (or closed): keep it so
                else:
                    defaults["stage"] = ReturnDelivery.STAGE_IN_TRANSIT
            elif kind == "delivered":
                defaults.update({
                    "delivered_date":    delivered,
                    "proof_of_delivery": _return_text(row.get("proof_of_delivery")),
                    "otp_verified_at":   safe_datetime(row.get("otp_verified_at")),
                    "stage":             ReturnDelivery.STAGE_DELIVERED,
                })
            else:                              # lost | disposed: it isn't coming back
                defaults["closed_at"] = safe_datetime(row.get("closed_at"))
                if existing and existing.stage == ReturnDelivery.STAGE_DELIVERED:
                    already_delivered += 1
                else:
                    defaults["stage"] = _RETURN_STAGE_OF[kind]
                    # Nothing came back to claim on: keep it out of the claim workload.
                    if not existing or existing.claim_status == ReturnDelivery.CLAIM_UNREVIEWED:
                        defaults["claim_status"] = ReturnDelivery.CLAIM_NOT_REQUIRED

            # The same as what's stored (bar when it was read): just note the
            # read — no save, so the cached screens aren't recomputed for nothing.
            stamps = ("synced_at", "transit_updated_at")
            if existing and all(getattr(existing, k) == v for k, v in defaults.items() if k not in stamps):
                ReturnDelivery.objects.filter(pk=existing.pk).update(**{k: v for k, v in defaults.items() if k in stamps})
                unchanged += 1
                continue
            _, was_created = ReturnDelivery.objects.update_or_create(
                business=business, suborder_no=suborder, awb_number=awb,
                defaults=defaults,
            )
            if was_created:
                created += 1
            else:
                updated += 1
    return {"created": created, "updated": updated, "unchanged": unchanged, "skipped": skipped,
            "without_delivered_date": no_delivered_date, "already_delivered": already_delivered}


def _return_claim_stats(business):
    """
    Claim workload for the whole business — deliberately never narrowed by the
    period filter, so a claim about to expire can't hide behind the selected
    month. Counted in the database (not in Python) so it stays cheap as the
    returns table grows.
    """
    base   = ReturnDelivery.objects.filter(business=business)
    today  = timezone.localdate()
    window = ReturnDelivery.CLAIM_WINDOW_DAYS
    warn   = ReturnDelivery.WARN_FROM_DAY

    # A return still in transit has nothing to decide yet, so it isn't counted
    # as "not reviewed" — it gets its own count.
    in_transit = base.filter(stage=ReturnDelivery.STAGE_IN_TRANSIT)
    by_status = {
        row["claim_status"]: row["n"]
        for row in base.exclude(stage=ReturnDelivery.STAGE_IN_TRANSIT, claim_status=ReturnDelivery.CLAIM_UNREVIEWED)
        .values("claim_status").annotate(n=Count("id"))
    }

    # Day-of-window boundaries, as delivered_date ranges:
    #   deadline today          → delivered exactly `window` days ago
    #   1–2 days left (day 5–6) → delivered between `window` and `warn` days ago
    #   window closed           → delivered more than `window` days ago
    last_day_on   = today - timedelta(days=window)
    warn_start_on = today - timedelta(days=window - 1)   # day 6 → 1 day left
    warn_end_on   = today - timedelta(days=warn)         # day 5 → 2 days left

    def _count(statuses, **date_filters):
        return base.filter(claim_status__in=statuses, **date_filters).count()

    required = (ReturnDelivery.CLAIM_REQUIRED,)
    open_all = ReturnDelivery.OPEN_CLAIM_STATUSES

    stats = {
        "total":          base.count(),
        "unreviewed":     by_status.get(ReturnDelivery.CLAIM_UNREVIEWED, 0),
        "claim_required": by_status.get(ReturnDelivery.CLAIM_REQUIRED, 0),
        "not_required":   by_status.get(ReturnDelivery.CLAIM_NOT_REQUIRED, 0),
        "claim_raised":   sum(by_status.get(s, 0) for s in _CLAIM_DECIDED),

        # Flagged as needing a claim, still not raised:
        "expiring": _count(required,
                           delivered_date__gte=warn_start_on,
                           delivered_date__lte=warn_end_on),
        "last_day": _count(required, delivered_date=last_day_on),
        "expired":  _count(required, delivered_date__lt=last_day_on),

        # Never reviewed and already at day 5 or beyond — nobody has even
        # decided whether these need a claim.
        "unreviewed_expiring": _count(
            (ReturnDelivery.CLAIM_UNREVIEWED,), delivered_date__lte=warn_end_on
        ),
        "open_total": base.filter(claim_status__in=open_all).count(),
        "in_transit": in_transit.count(),
    }

    # Everything that needs someone to act today.
    stats["needs_attention"] = stats["expiring"] + stats["last_day"]
    return stats


def _order_context(business, suborder_no):
    """
    What we know about this sub-order from the rest of the app, so the person
    at the scanning desk can cross-check the parcel in their hands: what was
    shipped (label) and what Meesho settled / already paid as a claim.
    """
    context = {"label": None, "payments": None}

    label = LabelOrder.objects.filter(business=business, order_id=suborder_no).first()
    if label:
        context["label"] = {
            "sku": label.sku,
            "qty": label.qty,
            "size": label.size,
            "color": label.color,
            "courier_name": label.courier_name,
            "awb_number": label.awb_number,
            "customer_name": label.customer_name,
            "customer_city": label.customer_city,
            "customer_state": label.customer_state,
            "customer_pincode": label.customer_pincode,
            "order_date": label.order_date,
        }

    rows = list(
        OrderPayment.objects.filter(business=business, sub_order_no=suborder_no)
        .order_by("payment_date", "live_order_status")
    )
    if rows:
        context["payments"] = {
            "row_count": len(rows),
            "statuses": [r.live_order_status for r in rows if r.live_order_status],
            "supplier_sku": next((r.supplier_sku for r in rows if r.supplier_sku), None),
            "quantity": next((r.quantity for r in rows if r.quantity), None),
            "listing_price": next(
                (float(r.listing_price_incl_taxes) for r in rows if r.listing_price_incl_taxes is not None), None
            ),
            "net_settlement": round(sum(float(r.final_settlement_amount or 0) for r in rows), 2),
            "claims_paid": round(sum(float(r.claims or 0) for r in rows), 2),
            "return_shipping_charge": round(sum(float(r.return_shipping_charge or 0) for r in rows), 2),
            "last_payment_date": max((r.payment_date for r in rows if r.payment_date), default=None),
        }

    return context


@api_view(["GET"])
def return_deliveries_list(request, business_id):
    """
    Paginated list of received returns.

    Query params:
      q            — matches suborder / order no / AWB / SKU / product name
      date_from / date_to  — on delivered_date
      claim_status — one of the CLAIM_* values, or "open" for anything still owed
      urgency      — "attention" (expiring or last day), "expired", "unreviewed"
      type         — "customer" | "rto"
      stage        — "in_transit" | "delivered"
      page, page_size
    """
    business = get_authorized_business(request, business_id)
    if request.GET.get("platform") == "flipkart":
        from . import flipkart_return_claims
        return flipkart_return_claims.list_response(request, business)

    qs = ReturnDelivery.objects.filter(business=business)

    date_from = request.GET.get("date_from", "").strip()
    date_to   = request.GET.get("date_to", "").strip()
    if date_from:
        qs = qs.filter(delivered_date__gte=date_from)
    if date_to:
        qs = qs.filter(delivered_date__lte=date_to)

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(suborder_no__icontains=search) |
            DQ(order_no__icontains=search) |
            DQ(awb_number__icontains=search) |
            DQ(packet_id__icontains=search) |
            DQ(sku__icontains=search) |
            DQ(product_name__icontains=search)
        )

    claim_status = request.GET.get("claim_status", "").strip().upper()
    if claim_status == "OPEN":
        qs = qs.filter(claim_status__in=ReturnDelivery.OPEN_CLAIM_STATUSES)
    elif claim_status:
        qs = qs.filter(claim_status=claim_status)

    stage = request.GET.get("stage", "").strip().upper()
    if stage in (ReturnDelivery.STAGE_IN_TRANSIT, ReturnDelivery.STAGE_DELIVERED) + ReturnDelivery.CLOSED_STAGES:
        qs = qs.filter(stage=stage)

    return_type = request.GET.get("type", "").strip().lower()
    if return_type == "customer":
        qs = qs.filter(type_of_return__icontains="customer")
    elif return_type == "rto":
        qs = qs.filter(type_of_return__icontains="rto")

    # Urgency depends on today's date vs delivered_date, so translate it into a
    # delivered_date range rather than filtering in Python over the whole table.
    urgency = request.GET.get("urgency", "").strip().lower()
    today  = timezone.localdate()
    window = ReturnDelivery.CLAIM_WINDOW_DAYS
    warn   = ReturnDelivery.WARN_FROM_DAY
    if urgency == "attention":
        # Day WARN_FROM_DAY..window of the claim window, claim still owed.
        qs = qs.filter(
            claim_status__in=ReturnDelivery.OPEN_CLAIM_STATUSES,
            delivered_date__gte=today - timedelta(days=window),
            delivered_date__lte=today - timedelta(days=warn),
        )
    elif urgency == "expired":
        qs = qs.filter(
            claim_status__in=ReturnDelivery.OPEN_CLAIM_STATUSES,
            delivered_date__lt=today - timedelta(days=window),
        )
    elif urgency == "unreviewed":
        # Still on its way: nothing to decide until it's back with us.
        qs = qs.filter(claim_status=ReturnDelivery.CLAIM_UNREVIEWED).exclude(stage=ReturnDelivery.STAGE_IN_TRANSIT)

    total = qs.count()

    try:
        page = max(1, int(request.GET.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        page_size = min(200, max(1, int(request.GET.get("page_size", 50))))
    except (TypeError, ValueError):
        page_size = 50

    start = (page - 1) * page_size
    rows  = qs[start:start + page_size]

    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "results": ReturnDeliverySerializer(rows, many=True, context={"photo_map": photo_map(rows)}).data,
        "stats": _return_claim_stats(business),
        "claim_window_days": window,
    })


# Customer-return reason → decision bucket. Order matters: the first match wins,
# so Meesho's "Received wrong product (different color / size / product)" lands
# in Wrong item rather than Size/fit.
_RETURN_REASON_GROUPS = [
    ("wrong_missing", "Wrong / missing item",  ("wrong", "incorrect", "missing", "incomplete", "not received", "empty", "different product", "other item")),
    ("size_fit",      "Size / fit",            ("size", "fit", "small", "large", "tight", "loose", "length", "short", "long")),
    ("quality",       "Quality / damaged",     ("defect", "damag", "quality", "broken", "torn", "poor", "faulty", "not working", "stain", "crack", "leak", "dirty", "used")),
    ("not_as_listed", "Not as described",      ("not as", "different", "description", "image", "picture", "photo", "colour", "color", "design", "looks", "expect")),
    ("changed_mind",  "Changed mind",          ("no longer", "anymore", "changed", "don't want", "dont want", "don't need", "dont need", "not need", "no need", "mistake", "better price", "do not like", "don't like", "not like")),
    ("delivery",      "Delivery issue",        ("late", "delay", "delivery", "courier", "too long")),
]
_RETURN_REASON_GROUP_LABEL = {k: l for k, l, _ in _RETURN_REASON_GROUPS}
_RETURN_REASON_GROUP_LABEL.update({"unspecified": "Not specified", "other": "Other"})

# What to do about each kind of return reason.
_RETURN_REASON_FIX = {
    "size_fit":      "add or correct the size chart and measurements, and say clearly how it fits",
    "wrong_missing": "tighten packing/QC so the right item and full set ships — check the dispatch checklist",
    "quality":       "inspect the supplier batch and QC before dispatch; consider switching supplier or packaging",
    "not_as_listed": "refresh the photos, colour and description so they match what arrives",
    "changed_mind":  "mostly buyer remorse — little to fix on the listing; watch the share of prepaid vs COD",
    "delivery":      "courier/delivery speed issue — not a product problem",
}


# Payment-sheet text that is a fee label or a note about the parcel that came
# back to us — neither is the customer's reason for returning.
_NOT_A_RETURN_REASON = ("return assurance program fees", "affiliate fee")


def _clean_return_reason(text):
    t = (text or "").strip()
    low = t.lower()
    if not t or low in _NOT_A_RETURN_REASON or "for awb" in low or "returned order" in low:
        return ""
    return t


def _return_reason_group(reason):
    r = (reason or "").strip().lower()
    if not r or r == "not specified":
        return "unspecified"
    for key, _label, words in _RETURN_REASON_GROUPS:
        if any(w in r for w in words):
            return key
    return "other"


def _return_trend(month_map):
    """Latest vs previous month return rate, from {month: {orders, returns}}.

    Needs a few orders in the month to mean anything; returns None otherwise.
    """
    pts = [(m, v) for m, v in sorted(month_map.items()) if v.get("orders", 0) >= 5]
    if len(pts) < 2:
        return None
    (pm, pv), (lm, lv) = pts[-2], pts[-1]
    prev_rate = pv["returns"] * 100.0 / pv["orders"]
    last_rate = lv["returns"] * 100.0 / lv["orders"]
    return {
        "latest_month": lm, "prev_month": pm,
        "latest_rate": round(last_rate, 1), "prev_rate": round(prev_rate, 1),
        "delta_pts": round(last_rate - prev_rate, 1),
    }


def _return_action(row, avg_rate):
    """
    Turn one parent/SKU's customer-return numbers into a decision: a verdict
    (fix / watch / healthy / star), the money at stake, and what to do about
    the dominant reason. `avg_rate` is the whole business's return rate for the
    period, so "high" means high *for this business*, not against a fixed bar.
    """
    rate    = row.get("return_rate")
    orders  = row["orders_total"]
    trend   = row.get("trend") or {}
    group   = row.get("top_reason_group") or ""
    parts, level, verdict = [], "ok", "healthy"
    enough = orders >= 10 and rate is not None

    if enough and rate >= max(25.0, avg_rate * 1.5):
        level, verdict = "high", "fix"
        parts.append(f"{rate}% of {orders} delivered orders come back — {rate / avg_rate:.1f}× your average ({avg_rate}%).")
    elif enough and rate >= max(15.0, avg_rate * 1.2):
        level, verdict = "warn", "watch"
        parts.append(f"{rate}% return rate is above your {avg_rate}% average.")

    if (trend.get("delta_pts") or 0) >= 5 and level != "high":
        level = "warn" if level == "ok" else level
        verdict = "watch" if verdict == "healthy" else verdict
        parts.append(f"Getting worse: {trend['prev_rate']}% → {trend['latest_rate']}% last month.")

    if row["excess_loss"] > 0:
        parts.append(f"Bringing it to your average would save about ₹{row['excess_loss']:,.0f} ({row['excess_returns']:.0f} fewer returns).")

    if row["net_settlement"] < 0 and level == "ok":
        level, verdict = "warn", "watch"
    if row["net_settlement"] < 0:
        parts.append(f"Returns cost ₹{abs(row['net_settlement']):,.0f} net so far.")

    if row["return_shipping_cost"] and row["claim_recovered"] <= 0:
        parts.append(f"₹{abs(row['return_shipping_cost']):,.0f} return shipping with nothing claimed back — raise claims within 7 days of delivery.")

    if level != "ok" and group in _RETURN_REASON_FIX:
        parts.append(f"Main cause is “{_RETURN_REASON_GROUP_LABEL[group]}” — {_RETURN_REASON_FIX[group]}.")
    elif row.get("top_reason") and row["top_reason"] != "Not specified" and level != "ok":
        parts.append(f"Most common reason: “{row['top_reason']}”.")

    if level == "ok" and enough and rate <= avg_rate * 0.6 and orders >= 20:
        verdict = "star"
        parts.append(f"Only {rate}% return rate on {orders} orders — well below your {avg_rate}% average. A safe product to push and advertise.")

    if not parts:
        parts.append("Within a normal range — keep monitoring." if enough else "Too few orders to judge yet.")
    return {"level": level, "verdict": verdict, "text": " ".join(parts)}


@api_view(["GET"])
def return_analysis(request, business_id):
    """
    Customer-return analytics at parent-SKU and SKU level, built for decisions.

    Customer returns only — RTO (parcels that never reached the buyer) is
    deliberately left out, both from the counts and from the denominator, since
    an RTO says nothing about the product. An order is a customer return when
    any of its payment rows is RETURN/RETURNED and none is RTO.

    Return rate = returns ÷ orders that reached the customer (delivered +
    returned + exchanged); in-transit, cancelled and RTO orders are excluded so
    they can't dilute the rate.

    Per parent and per SKU: rate vs the business average, month-on-month trend,
    reason groups (size, quality, …), net money lost, the "excess loss" a
    product costs over an average one, and a verdict with a concrete action.

    Business-scoped; the date range applies to order_date.
    """
    business = get_authorized_business(request, business_id)

    date_from = request.GET.get("date_from", "").strip()
    date_to   = request.GET.get("date_to", "").strip()
    try:
        limit = min(200, max(1, int(request.GET.get("limit", 60))))
    except (TypeError, ValueError):
        limit = 60

    RETURN_STATUSES = sorted(_RETURN_STATUSES)
    RTO_SET         = {"RTO", "RTO_COMPLETE", "RTO_LOCKED", "RTO_OFD"}
    REACHED         = sorted(_DELIVERED_STATUSES | _RETURN_STATUSES | _EXCHANGE_STATUSES)

    def _status_q(names):
        q = DQ()
        for n in names:
            q |= DQ(live_order_status__iexact=n)
        return q

    status_q  = _status_q(RETURN_STATUSES)
    reached_q = _status_q(REACHED)

    base = OrderPayment.objects.filter(business=business)
    # Raw datetime bounds, not order_date__date — see the MySQL CONVERT_TZ note
    # in the earlier version: a __date lookup silently matches zero rows here.
    if date_from:
        try:
            base = base.filter(order_date__gte=timezone.make_aware(datetime.strptime(date_from, "%Y-%m-%d")))
        except ValueError:
            pass
    if date_to:
        try:
            end = timezone.make_aware(datetime.strptime(date_to, "%Y-%m-%d") + timedelta(days=1))
            base = base.filter(order_date__lt=end)
        except ValueError:
            pass

    # Orders that reached the customer — the return-rate denominator.
    reached_rows = list(base.filter(reached_q).values_list("sub_order_no", "supplier_sku", "order_date"))
    reached = {}
    for so, sku, od in reached_rows:
        cur = reached.get(so)
        if cur is None:
            reached[so] = [sku or "", od]
        elif od and (cur[1] is None or od < cur[1]):
            cur[1] = od
    total_orders = len(reached)
    orders_per_sku = {}
    for sku, _od in reached.values():
        orders_per_sku[sku] = orders_per_sku.get(sku, 0) + 1

    ret_sub_orders = list(base.filter(status_q).values_list("sub_order_no", flat=True).distinct())

    rd_reason = {}
    for so, reason in (ReturnDelivery.objects
                       .filter(business=business, suborder_no__in=ret_sub_orders)
                       .exclude(return_reason="")
                       .values_list("suborder_no", "return_reason")):
        rd_reason.setdefault(so, reason)

    rows = OrderPayment.objects.filter(
        business=business, sub_order_no__in=ret_sub_orders
    ).values(
        "sub_order_no", "supplier_sku", "product_name", "live_order_status", "order_date",
        "final_settlement_amount", "total_sale_return_amount", "return_shipping_charge",
        "claims", "quantity", "claims_reason", "recovery_reason",
    )

    orders = {}
    for r in rows:
        so = r["sub_order_no"]
        o = orders.get(so)
        if o is None:
            o = orders[so] = {
                "sku": "", "product_name": "", "statuses": set(), "order_date": None,
                "qty": 0, "net_settlement": 0.0, "return_shipping": 0.0,
                "refunded": 0.0, "claims": 0.0, "reason": "",
            }
        st = (r["live_order_status"] or "").upper()
        o["statuses"].add(st)
        o["net_settlement"] += float(r["final_settlement_amount"] or 0)
        o["claims"]         += float(r["claims"] or 0)
        if st in RETURN_STATUSES:
            if not o["sku"] and r["supplier_sku"]:
                o["sku"] = r["supplier_sku"]
            if not o["product_name"] and r["product_name"]:
                o["product_name"] = r["product_name"]
            o["return_shipping"] += float(r["return_shipping_charge"] or 0)
            o["refunded"]        += float(r["total_sale_return_amount"] or 0)
            o["qty"] = max(o["qty"], int(r["quantity"] or 0))
        if r["order_date"] and (o["order_date"] is None or r["order_date"] < o["order_date"]):
            o["order_date"] = r["order_date"]
        if not o["reason"]:
            o["reason"] = _clean_return_reason(r["recovery_reason"]) or _clean_return_reason(r["claims_reason"])

    # Customer returns only: an order that also went RTO never reached the buyer.
    orders = {so: o for so, o in orders.items() if not (o["statuses"] & RTO_SET)}
    for so, o in orders.items():
        o["reason"] = rd_reason.get(so) or o["reason"] or "Not specified"
        o["group"]  = _return_reason_group(o["reason"])

    total_returns = len(orders)
    total_qty     = sum(o["qty"] for o in orders.values())
    overall_rate  = round(total_returns * 100.0 / total_orders, 1) if total_orders else 0.0

    net_return_settlement  = round(sum(o["net_settlement"] for o in orders.values()), 2)
    return_shipping_cost   = round(sum(o["return_shipping"] for o in orders.values()), 2)
    refunded_amount        = round(sum(o["refunded"] for o in orders.values()), 2)
    claims_recovered       = round(sum(o["claims"] for o in orders.values()), 2)
    claims_recovered_count = sum(1 for o in orders.values() if o["claims"] > 0)

    # ── Per-SKU aggregation (period-scoped) ───────────────────────────────
    prod = {}
    for o in orders.values():
        key = o["sku"] or "—"
        p = prod.get(key)
        if p is None:
            p = prod[key] = {
                "sku": o["sku"], "product_name": o["product_name"],
                "returns": 0, "qty": 0, "net_settlement": 0.0, "return_shipping": 0.0,
                "claims": 0.0, "refunded": 0.0, "reasons": {}, "groups": {},
            }
        p["returns"]         += 1
        p["qty"]             += o["qty"]
        p["net_settlement"]  += o["net_settlement"]
        p["return_shipping"] += o["return_shipping"]
        p["claims"]          += o["claims"]
        p["refunded"]        += o["refunded"]
        if not p["product_name"] and o["product_name"]:
            p["product_name"] = o["product_name"]
        p["reasons"][o["reason"]] = p["reasons"].get(o["reason"], 0) + 1
        p["groups"][o["group"]]   = p["groups"].get(o["group"], 0) + 1

    # ── SKU → parent resolution ───────────────────────────────────────────
    _fp = list(FinalPrice.objects.filter(business=business).only("sku_id", "parent_id"))
    sku_parent_map = _SkuMap((fp.sku_id, fp.parent_id) for fp in _fp if fp.parent_id)
    parent_item_id = {pp.id: pp.item_id for pp in ParentItemPrice.objects.filter(business=business).only("item_id")}

    def _group_of(sku):
        pk = sku_parent_map.get(sku or "")
        if pk and pk in parent_item_id:
            return parent_item_id[pk], True
        return (sku or "—"), False

    _iso = lambda d: d.date().isoformat() if d else None

    # ── All-time lifecycle + monthly history (deliberately not date-filtered) ─
    sku_list  = [p["sku"] for p in prod.values() if p["sku"]]
    sku_first, sku_last = _SkuMap(), _SkuMap()
    sku_month = {}   # canonical sku -> {"YYYY-MM": {orders, returns}}
    if sku_list:
        life = OrderPayment.objects.filter(business=business, supplier_sku__in=sku_list)
        for r in (life.exclude(order_date__isnull=True)
                  .values("supplier_sku").annotate(first=Min("order_date"), last=Max("order_date"))):
            sku_first[r["supplier_sku"]] = r["first"]
            sku_last[r["supplier_sku"]]  = r["last"]

        # One order = one sub-order: fold its rows together before bucketing
        # into the month it was ordered.
        seen_orders = {}
        for r in (life.filter(reached_q).exclude(order_date__isnull=True)
                  .values("supplier_sku", "sub_order_no", "order_date")):
            ck = _sku_key(r["supplier_sku"] or "")
            k = (ck, r["sub_order_no"])
            if k not in seen_orders or r["order_date"] < seen_orders[k]:
                seen_orders[k] = r["order_date"]
        for (ck, _so), od in seen_orders.items():
            b = sku_month.setdefault(ck, {}).setdefault(od.date().replace(day=1).isoformat(), {"orders": 0, "returns": 0})
            b["orders"] += 1

        seen_returns = {}
        for r in (life.filter(status_q).exclude(order_date__isnull=True)
                  .values("supplier_sku", "sub_order_no", "order_date")):
            ck = _sku_key(r["supplier_sku"] or "")
            k = (ck, r["sub_order_no"])
            if k not in seen_returns or r["order_date"] < seen_returns[k]:
                seen_returns[k] = r["order_date"]
        # An order that went RTO isn't a customer return — drop it here too.
        rto_orders = set(OrderPayment.objects.filter(business=business, supplier_sku__in=sku_list)
                         .filter(_status_q(sorted(RTO_SET))).values_list("sub_order_no", flat=True))
        for (ck, so), od in seen_returns.items():
            if so in rto_orders:
                continue
            b = sku_month.setdefault(ck, {}).setdefault(od.date().replace(day=1).isoformat(), {"orders": 0, "returns": 0})
            b["returns"] += 1

    def _top(d):
        return max(d.items(), key=lambda kv: kv[1])[0] if d else ""

    # ── Group SKUs into parents ───────────────────────────────────────────
    parents = {}
    sku_rows = []
    for p in prod.values():
        gkey, is_parent = _group_of(p["sku"])
        pg = parents.get(gkey)
        if pg is None:
            pg = parents[gkey] = {
                "parent": gkey, "is_grouped": is_parent, "product_name": "",
                "returns": 0, "qty": 0, "net_settlement": 0.0, "return_shipping": 0.0,
                "claims": 0.0, "refunded": 0.0, "orders_total": 0, "reasons": {}, "groups": {},
                "children": [], "first": None, "last": None, "month": {},
            }
        for f in ("returns", "qty", "net_settlement", "return_shipping", "claims", "refunded"):
            pg[f] += p[f]
        for rk, rv in p["reasons"].items():
            pg["reasons"][rk] = pg["reasons"].get(rk, 0) + rv
        for gk, gv in p["groups"].items():
            pg["groups"][gk] = pg["groups"].get(gk, 0) + gv
        if not pg["product_name"] and p["product_name"]:
            pg["product_name"] = p["product_name"]

        sku = p["sku"]
        c_orders = orders_per_sku.get(sku or "", 0)
        pg["orders_total"] += c_orders
        c_first, c_last = sku_first.get(sku), sku_last.get(sku)
        if c_first and (pg["first"] is None or c_first < pg["first"]):
            pg["first"] = c_first
        if c_last and (pg["last"] is None or c_last > pg["last"]):
            pg["last"] = c_last
        child_month = sku_month.get(_sku_key(sku or ""), {})
        for m, mv in child_month.items():
            b = pg["month"].setdefault(m, {"orders": 0, "returns": 0})
            b["orders"]  += mv["orders"]
            b["returns"] += mv["returns"]

        rate = round(p["returns"] * 100.0 / c_orders, 1) if c_orders else None
        loss_per = (-p["net_settlement"] / p["returns"]) if p["returns"] and p["net_settlement"] < 0 else 0.0
        excess_ret = max(0.0, p["returns"] - overall_rate * c_orders / 100.0) if c_orders >= 10 else 0.0
        child = {
            "sku": sku or "—", "parent": gkey,
            "product_name": p["product_name"] or "",
            "returns": p["returns"], "qty": p["qty"], "orders_total": c_orders,
            "return_rate": rate,
            "vs_avg": round(rate / overall_rate, 2) if rate is not None and overall_rate else None,
            "top_reason": _top(p["reasons"]), "top_reason_group": _top(p["groups"]),
            "reason_groups": [{"group": g, "label": _RETURN_REASON_GROUP_LABEL.get(g, g), "count": c}
                              for g, c in sorted(p["groups"].items(), key=lambda kv: kv[1], reverse=True)],
            "net_settlement": round(p["net_settlement"], 2),
            "refunded": round(p["refunded"], 2),
            "loss_per_return": round(loss_per, 2),
            "return_shipping_cost": round(p["return_shipping"], 2),
            "claim_recovered": round(p["claims"], 2),
            "excess_returns": round(excess_ret, 1),
            "excess_loss": round(excess_ret * loss_per, 2),
            "trend": _return_trend(child_month),
            "first_order_date": _iso(c_first), "last_order_date": _iso(c_last),
        }
        child["action"] = _return_action(child, overall_rate)
        pg["children"].append(child)
        sku_rows.append(child)

    parent_all = []
    for gkey, pg in parents.items():
        rate = round(pg["returns"] * 100.0 / pg["orders_total"], 1) if pg["orders_total"] else None
        loss_per = (-pg["net_settlement"] / pg["returns"]) if pg["returns"] and pg["net_settlement"] < 0 else 0.0
        excess_ret = max(0.0, pg["returns"] - overall_rate * pg["orders_total"] / 100.0) if pg["orders_total"] >= 10 else 0.0
        top_reasons_p = sorted(pg["reasons"].items(), key=lambda kv: kv[1], reverse=True)[:3]
        row = {
            "parent": gkey, "is_grouped": pg["is_grouped"], "child_count": len(pg["children"]),
            "product_name": pg["product_name"] or "",
            "returns": pg["returns"], "qty": pg["qty"], "orders_total": pg["orders_total"],
            "return_rate": rate,
            "vs_avg": round(rate / overall_rate, 2) if rate is not None and overall_rate else None,
            "top_reason": _top(pg["reasons"]), "top_reason_group": _top(pg["groups"]),
            "top_reasons": [{"reason": k, "count": v} for k, v in top_reasons_p],
            "reason_groups": [{"group": g, "label": _RETURN_REASON_GROUP_LABEL.get(g, g), "count": c}
                              for g, c in sorted(pg["groups"].items(), key=lambda kv: kv[1], reverse=True)],
            "net_settlement": round(pg["net_settlement"], 2),
            "refunded": round(pg["refunded"], 2),
            "loss_per_return": round(loss_per, 2),
            "return_shipping_cost": round(pg["return_shipping"], 2),
            "claim_recovered": round(pg["claims"], 2),
            "excess_returns": round(excess_ret, 1),
            "excess_loss": round(excess_ret * loss_per, 2),
            "trend": _return_trend(pg["month"]),
            "first_order_date": _iso(pg["first"]), "last_order_date": _iso(pg["last"]),
            "monthly": [{"month": m, "orders": pg["month"][m]["orders"], "returns": pg["month"][m]["returns"],
                         "rate": round(pg["month"][m]["returns"] * 100.0 / pg["month"][m]["orders"], 1)
                                 if pg["month"][m]["orders"] else 0}
                        for m in sorted(pg["month"])],
            "children": sorted(pg["children"], key=lambda c: c["returns"], reverse=True),
        }
        row["action"] = _return_action(row, overall_rate)
        parent_all.append(row)
    parent_all.sort(key=lambda r: r["returns"], reverse=True)

    # Prioritised to-do list: biggest money first.
    def _priority(r):
        return (r["action"]["level"] != "high", -r["excess_loss"], -r["returns"])
    insights = [
        {"parent": r["parent"], "returns": r["returns"], "return_rate": r["return_rate"],
         "net_settlement": r["net_settlement"], "excess_loss": r["excess_loss"],
         "level": r["action"]["level"], "text": r["action"]["text"]}
        for r in sorted(parent_all, key=_priority) if r["action"]["level"] in ("high", "warn")
    ][:8]
    stars = [
        {"parent": r["parent"], "orders_total": r["orders_total"], "return_rate": r["return_rate"],
         "product_name": r["product_name"]}
        for r in sorted((r for r in parent_all if r["action"]["verdict"] == "star"),
                        key=lambda r: -r["orders_total"])
    ][:5]
    # Stars can have zero returns and so never appear in `parent_all`; that's fine —
    # they only show here when they do have some returns but a low rate.

    parent_list = parent_all[:limit]
    sku_rows.sort(key=lambda r: r["returns"], reverse=True)

    # ── Reasons (overall) ─────────────────────────────────────────────────
    reason_counts, group_counts = {}, {}
    for o in orders.values():
        reason_counts[o["reason"]] = reason_counts.get(o["reason"], 0) + 1
        group_counts[o["group"]]   = group_counts.get(o["group"], 0) + 1
    top_reasons = [
        {"reason": k, "count": v, "pct": round(v * 100.0 / total_returns, 1) if total_returns else 0}
        for k, v in sorted(reason_counts.items(), key=lambda kv: kv[1], reverse=True)[:15]
    ]
    reason_groups = [
        {"group": g, "label": _RETURN_REASON_GROUP_LABEL.get(g, g), "count": c,
         "pct": round(c * 100.0 / total_returns, 1) if total_returns else 0}
        for g, c in sorted(group_counts.items(), key=lambda kv: kv[1], reverse=True)
    ]

    # ── Monthly trend (order_date, within the period): orders, returns, rate ─
    month_map = {}
    for _sku, od in reached.values():
        if od:
            month_map.setdefault(od.date().replace(day=1).isoformat(), {"orders": 0, "returns": 0})["orders"] += 1
    for o in orders.values():
        if o["order_date"]:
            month_map.setdefault(o["order_date"].date().replace(day=1).isoformat(), {"orders": 0, "returns": 0})["returns"] += 1
    trend = [{"month": m, "orders": v["orders"], "returns": v["returns"],
              "rate": round(v["returns"] * 100.0 / v["orders"], 1) if v["orders"] else 0}
             for m, v in sorted(month_map.items())]

    excess_loss_total = round(sum(r["excess_loss"] for r in parent_all), 2)
    avg_loss_per_return = round(-net_return_settlement / total_returns, 2) if total_returns and net_return_settlement < 0 else 0.0

    return Response({
        "period": {"date_from": date_from, "date_to": date_to},
        "summary": {
            "total_orders": total_orders,
            "total_returns": total_returns,
            "total_qty": total_qty,
            "return_rate": overall_rate,
            "distinct_products": len(parents),
            "distinct_skus": len(sku_rows),
            "distinct_reasons": len([k for k in reason_counts if k and k != "Not specified"]),
            "net_return_settlement": net_return_settlement,
            "avg_loss_per_return": avg_loss_per_return,
            "excess_loss_total": excess_loss_total,
            "return_shipping_cost": return_shipping_cost,
            "refunded_amount": refunded_amount,
            "claim_recovered_amount": claims_recovered,
            "claim_recovered_count": claims_recovered_count,
            "fix_now_count": sum(1 for r in parent_all if r["action"]["verdict"] == "fix"),
            "watch_count": sum(1 for r in parent_all if r["action"]["verdict"] == "watch"),
        },
        "insights": insights,
        "stars": stars,
        "parents": parent_list,
        "skus": sku_rows[:limit * 3],
        "top_reasons": top_reasons,
        "reason_groups": reason_groups,
        "trend": trend,
    })


@api_view(["GET"])
def return_delivery_lookup(request, business_id):
    """
    Barcode-scanner endpoint: resolve a scanned AWB / sub-order / order number
    to the return(s) it belongs to, with cross-check context for each.

    A scanned *order* number can cover several sub-orders, so this always
    returns a list and lets the UI pick when there's more than one.
    """
    business = get_authorized_business(request, business_id)

    raw = request.GET.get("q", "")
    # Scanners often append whitespace/newlines, and some encode the AWB with
    # surrounding junk characters — keep it to what a code can actually contain.
    code = raw.strip().strip("\r\n\t ").strip('"').strip("'")
    if not code:
        return Response({"error": "Nothing scanned."}, status=status.HTTP_400_BAD_REQUEST)

    # Flipkart's returns too: on the Flipkart side first, else after Meesho's finds nothing — one scan box
    # takes any parcel.
    from . import flipkart_return_claims
    flipkart_first = request.GET.get("platform") == "flipkart"
    if flipkart_first:
        found = flipkart_return_claims.lookup(request, business, code)
        if found:
            return Response(found)

    def _search(scope_business):
        """Most specific match first, so a code that is both an AWB and a
        sub-order prefix resolves to the AWB."""
        base = ReturnDelivery.objects.filter(business=scope_business)
        rows = list(base.filter(awb_number__iexact=code))
        if rows:
            return rows, "awb"
        # A packet id stored earlier (for a claim) finds the same return again.
        rows = list(base.filter(packet_id__iexact=code))
        if rows:
            return rows, "packet"
        rows = list(base.filter(suborder_no__iexact=code))
        if rows:
            return rows, "suborder"
        rows = list(base.filter(order_no__iexact=code))
        if rows:
            return rows, "order"
        if len(code) >= _MIN_PARTIAL_SCAN_LEN:
            # Fall back to a contains search — handles scanners that prepend a
            # carrier prefix, and lets a partially-read code still resolve.
            rows = list(
                base.filter(
                    DQ(awb_number__icontains=code) |
                    DQ(suborder_no__icontains=code) |
                    DQ(order_no__icontains=code)
                )[:10]
            )
            if rows:
                return rows, "partial"
        return [], None

    # Selected business first; a returned parcel for a sibling business still
    # resolves rather than reading as unknown, because one desk receives for all
    # of them. Only businesses this user already belongs to are searched.
    owner = business
    rows, matched_by = _search(business)
    if not rows:
        for sibling in accessible_businesses(request, include=business):
            if sibling.pk == business.pk:
                continue
            rows, matched_by = _search(sibling)
            if rows:
                owner = sibling
                break

    if not rows and not flipkart_first:
        found = flipkart_return_claims.lookup(request, business, code)
        if found:
            return Response(found)
    if not rows:
        return Response({
            "found": False,
            "scanned": code,
            "message": "No return matches this code. Sync Flipkart's returns (↻ Sync from Flipkart), or upload the "
                       "latest Meesho Delivered and In transit returns exports, then scan it again."
                       if flipkart_first else
                       "No return matches this code. Upload the latest Delivered "
                       "and In transit returns exports, then scan it again.",
        }, status=status.HTTP_404_NOT_FOUND)

    matches = []
    photos = photo_map(rows)
    for row in rows:
        data = ReturnDeliverySerializer(row, context={"photo_map": photos}).data
        data["order_context"] = _order_context(owner, row.suborder_no)
        matches.append(data)

    return Response({
        "found": True,
        "platform": "meesho",
        "scanned": code,
        "matched_by": matched_by,
        "match_count": len(matches),
        # Which business the parcel actually belongs to — the UI badges it when
        # it isn't the one currently selected.
        "cross_business": owner.pk != business.pk,
        "business_id": owner.pk,
        "business_name": owner.name,
        "matches": matches,
    })


def apply_claim_patch(row, payload, check_packet):
    """Claim / verification / packet changes from a PATCH onto a return row (ReturnDelivery or FlipkartReturn —
    the same claim fields), not yet saved. `check_packet(scanned)` → (packet_check, matched_against).
    An error Response for a bad value, else None."""
    now = timezone.now()

    if "claim_status" in payload:
        new_status = str(payload["claim_status"] or "").strip().upper()
        valid = {c[0] for c in ReturnDelivery.CLAIM_STATUS_CHOICES}
        if new_status not in valid:
            return Response(
                {"error": f"Invalid claim_status. Expected one of: {', '.join(sorted(valid))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        row.claim_status = new_status

        # Stamp when the claim was flagged, and when it was actually raised.
        if new_status == ReturnDelivery.CLAIM_REQUIRED and not row.claim_marked_at:
            row.claim_marked_at = now
        if new_status in _CLAIM_DECIDED:
            if not row.claim_marked_at:
                row.claim_marked_at = now
            if not row.claim_raised_at:
                row.claim_raised_at = now
        else:
            # Reopened / reset — the claim is owed again, so drop the
            # raised stamp or the countdown would stay hidden.
            row.claim_raised_at = None
        if new_status == ReturnDelivery.CLAIM_UNREVIEWED:
            row.claim_marked_at = None

    if "claim_amount" in payload:
        raw_amount = payload["claim_amount"]
        row.claim_amount = None if raw_amount in (None, "") else safe_decimal(raw_amount)

    if "claim_reference" in payload:
        row.claim_reference = (str(payload["claim_reference"] or "")).strip()[:150]

    if "claim_notes" in payload:
        row.claim_notes = str(payload["claim_notes"] or "").strip()

    if "verify_result" in payload:
        verify = str(payload["verify_result"] or "").strip().upper()
        valid_verify = {c[0] for c in ReturnDelivery.VERIFY_CHOICES}
        if verify and verify not in valid_verify:
            return Response(
                {"error": f"Invalid verify_result. Expected one of: {', '.join(sorted(valid_verify))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        row.verify_result = verify
        row.verified_at = now if verify else None

    if "packet_id" in payload:
        scanned = _clean_scan_code(payload["packet_id"])[:150]
        row.packet_id = scanned
        if scanned:
            row.packet_check, row.packet_matched_against = check_packet(scanned)
            row.packet_scanned_at = now
        else:
            # Cleared — drop the verdict too, or a stale MATCH would keep
            # vouching for a packet that is no longer recorded.
            row.packet_check = ""
            row.packet_matched_against = ""
            row.packet_scanned_at = None
    return None


@api_view(["GET", "PATCH"])
def return_delivery_detail(request, business_id, pk):
    """Read one return, or record claim / verification progress against it.

    The return may belong to another business than the one selected: one desk
    receives parcels for several businesses, and the scan lookup already finds
    a sibling's parcel. So a return is opened — and claim work saved on it —
    in whichever of the user's businesses owns it, as long as the user is
    assigned to that business and may use Returns there (checked by
    get_authorized_business for that business, same as switching to it)."""
    selected = get_authorized_business(request, business_id)

    business, row = selected, ReturnDelivery.objects.filter(pk=pk, business=selected).first()
    if row is None:
        owner_id = ReturnDelivery.objects.filter(pk=pk).values_list("business_id", flat=True).first()
        if owner_id and any(b.pk == owner_id for b in accessible_businesses(request, include=selected)):
            try:
                business = get_authorized_business(request, owner_id)
                row = ReturnDelivery.objects.get(pk=pk, business=business)
            except (NotFound, PermissionDenied):
                row = None
    if row is None:
        return Response({"error": "Return not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "PATCH":
        payload = request.data if isinstance(request.data, dict) else {}
        unknown = set(payload) - _CLAIM_WRITABLE
        if unknown:
            return Response(
                {"error": f"Not editable: {', '.join(sorted(unknown))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        bad = apply_claim_patch(row, payload, lambda scanned: _check_packet(business, row, scanned))
        if bad:
            return bad
        row.save()

    data = ReturnDeliverySerializer(row).data
    data["order_context"] = _order_context(business, row.suborder_no)
    if row.packet_id:
        # Every parcel's packet id is different — the same one on two returns means
        # a mis-scan (or the same parcel scanned against the wrong row).
        data["packet_duplicate_of"] = list(
            ReturnDelivery.objects.filter(business=business, packet_id__iexact=row.packet_id)
            .exclude(pk=row.pk).values_list("suborder_no", flat=True)[:5]
        )
    return Response(data)


# ══════════════════════════════════════════════════════════════════════════════
# Order scanning — record outgoing parcels at the desk and track their status
# ══════════════════════════════════════════════════════════════════════════════

# The only fields a client may change on a recorded scan. Everything else is
# either identity or scan bookkeeping: letting the UI rewrite those would make
# the log unreliable, which is the one thing it exists to be.
_SCAN_WRITABLE = {"status", "notes", "courier_name"}

_SCAN_STATUSES = {c[0] for c in ScannedOrder.STATUS_CHOICES}

# Meesho's own live_order_status strings, normalised to the buckets the UI
# colours. Anything unrecognised is passed through as-is rather than dropped.
def _meesho_bucket(raw):
    """
    Which coarse bucket a Meesho status string falls into.

    Matched on meaning, not on stray substrings: READY_TO_SHIP contains "SHIP"
    and used to be read as shipped. Order: cancelled; returned (starts RTO or
    RETURN); not yet shipped (READY_TO_SHIP, PENDING); delivered; shipped.
    """
    s = (raw or "").strip().upper().replace(" ", "_")
    if not s:
        return None
    if "CANCEL" in s:
        return "cancelled"
    if s.startswith("RTO"):
        return "rto"
    if s.startswith("RETURN"):
        return "return"
    if "READY_TO_SHIP" in s or "PENDING" in s:
        return "pending"
    if "DELIVERED" in s and "EXCHANGE" not in s:
        return "delivered"
    if "SHIPPED" in s or "DOOR" in s or "EXCHANGE" in s:
        return "shipped"
    return "other"


def _local_day_start(day):
    """
    The aware datetime at which a local calendar day begins.

    Used instead of filtering a DateTimeField with `__date`: on MySQL that
    compiles to CONVERT_TZ(), which returns NULL unless the server's timezone
    tables have been loaded (`mysql_tzinfo_to_sql`) — and they are not on this
    deployment, so such a filter silently matches *nothing* rather than erroring.
    An explicit half-open datetime range is correct on every backend.
    """
    return timezone.make_aware(datetime.combine(day, time.min))


def _parse_day(raw):
    """A "YYYY-MM-DD" query param as a date, or None when absent/unparseable."""
    text = (raw or "").strip()
    if not text:
        return None
    try:
        return datetime.strptime(text, "%Y-%m-%d").date()
    except ValueError:
        return None


def _order_scan_code(raw):
    """The code to look an outgoing parcel up by. Some couriers' labels encode
    the AWB and a routing code in one barcode — "VL0085867529935|BO0VNP32" —
    and only the part before the "|" is the AWB."""
    return _clean_scan_code(_clean_scan_code(raw).split("|", 1)[0])


def _clean_scan_code(raw):
    """
    Scanners append whitespace/newlines and sometimes wrap the value in quotes.
    Trim to what a barcode can actually contain before matching on it.
    """
    return (raw or "").strip().strip("\r\n\t ").strip('"').strip("'")


# How far back a partially-read code is searched for. Exact AWB / order id
# matches have no limit; a partial match is a guess, and guessing across every
# label ever uploaded was the slow path on every unrecognised scan.
_PARTIAL_SCAN_DAYS = 60


def _empty_scan_snapshot(code, platform=None):
    return {
        "sub_order_no": code,
        "awb_number": "",
        "matched_from": ScannedOrder.MATCH_NONE,
        "platform": platform if platform in ("meesho", "flipkart") else "meesho",
        "sku": "", "product_name": "", "size": "", "qty": 1,
        "courier_name": "", "payment_type": "",
        "customer_name": "", "customer_city": "", "customer_state": "",
        "customer_pincode": "", "order_date": None,
    }


def _label_snapshot(code, label):
    snap = _empty_scan_snapshot(code, label.platform)
    snap.update({
        "sub_order_no": label.order_id,
        "awb_number": label.awb_number or "",
        "matched_from": ScannedOrder.MATCH_LABEL,
        "sku": label.sku or "",
        "size": label.size or "",
        "qty": label.qty or 1,
        "courier_name": label.courier_name or "",
        "payment_type": label.payment_type or "",
        "customer_name": label.customer_name or "",
        "customer_city": label.customer_city or "",
        "customer_state": label.customer_state or "",
        "customer_pincode": label.customer_pincode or "",
        "order_date": label.order_date,
    })
    return snap


def _flipkart_snapshot(code, fo):
    snap = _empty_scan_snapshot(code, "flipkart")
    snap.update({
        "sub_order_no": fo.order_item_id,
        "awb_number": fo.delivery_tracking_id or "",
        "matched_from": ScannedOrder.MATCH_FLIPKART,
        "sku": fo.sku or "",
        "product_name": (fo.product_title or "")[:500],
        "qty": fo.quantity or 1,
        "courier_name": fo.logistics_partner or "",
        "order_date": fo.order_date,
    })
    return snap


def _resolve_scan_in(scope, business, code, platform=None):
    """
    (owning business, snapshot) for a scanned code, searched across `scope`.

    Built for speed at the desk: every source is asked once for an *exact* hit
    across all the user's businesses — on indexed columns (label AWB, label
    order id, Flipkart tracking / order ids, payment / order sub-orders) — and
    only when nothing anywhere matches exactly is a partial match tried, over
    recent labels only. The selected business wins a tie. A code nothing knows
    is returned as-is (matched_from NONE) so the scan is still recorded.
    """
    ids = [b.pk for b in scope] or [business.pk]
    by_id = {b.pk: b for b in scope}
    by_id.setdefault(business.pk, business)

    def pick(rows):
        rows = list(rows)
        if not rows:
            return None
        return next((r for r in rows if r.business_id == business.pk), rows[0])

    def done(row, snap):
        return by_id.get(row.business_id, business), snap

    labels = LabelOrder.objects.filter(business_id__in=ids)
    for field in ("awb_number__iexact", "order_id__iexact"):
        hit = pick(labels.filter(**{field: code})[:10])
        if hit:
            return done(hit, _label_snapshot(code, hit))

    def flipkart_exact():
        fos = FlipkartOrder.objects.filter(business_id__in=ids)
        for field in ("delivery_tracking_id__iexact", "order_item_id__iexact", "order_id__iexact"):
            hit = pick(fos.filter(**{field: code})[:10])
            if hit:
                return hit
        return None

    def meesho_exact():
        pay = pick(OrderPayment.objects.filter(business_id__in=ids, sub_order_no__iexact=code)
                   .order_by("-order_date")[:10])
        if pay:
            snap = _empty_scan_snapshot(code, "meesho")
            snap.update({
                "sub_order_no": pay.sub_order_no, "matched_from": ScannedOrder.MATCH_PAYMENT,
                "sku": pay.supplier_sku or "", "product_name": pay.product_name or "", "qty": pay.quantity or 1,
                "order_date": timezone.localtime(pay.order_date).date() if pay.order_date else None,
            })
            return pay, snap
        order = pick(Order.objects.filter(business_id__in=ids, sub_order_no__iexact=code).order_by("-order_date")[:10])
        if order:
            snap = _empty_scan_snapshot(code, "meesho")
            snap.update({
                "sub_order_no": order.sub_order_no, "matched_from": ScannedOrder.MATCH_ORDER,
                "sku": order.sku or "", "product_name": order.product_name or "", "size": order.size or "",
                "qty": order.quantity or 1, "customer_state": order.customer_state or "", "order_date": order.order_date,
            })
            return order, snap
        return None

    # The marketplace the desk is scanning for is asked first; the other still
    # answers, so a Flipkart parcel scanned on the Meesho screen is not lost.
    if platform == "flipkart":
        fo = flipkart_exact()
        if fo:
            return done(fo, _flipkart_snapshot(code, fo))
        found = meesho_exact()
        if found:
            return done(*found)
    else:
        found = meesho_exact()
        if found:
            return done(*found)
        fo = flipkart_exact()
        if fo:
            return done(fo, _flipkart_snapshot(code, fo))

    # Partial: a code the courier prefixed, or one read short. Recent only.
    if len(code) >= _MIN_PARTIAL_SCAN_LEN:
        since = timezone.localdate() - timedelta(days=_PARTIAL_SCAN_DAYS)
        hit = pick(labels.filter(uploaded_date__gte=since)
                   .filter(DQ(awb_number__icontains=code) | DQ(order_id__icontains=code))[:10])
        if hit:
            return done(hit, _label_snapshot(code, hit))
        fo = pick(FlipkartOrder.objects.filter(business_id__in=ids, order_date__gte=since,
                                               delivery_tracking_id__icontains=code)[:10])
        if fo:
            return done(fo, _flipkart_snapshot(code, fo))

    return business, _empty_scan_snapshot(code, platform)


def _resolve_scan_code_pooled(request, business, code, platform=None):
    """Resolve a scanned code against every business the user can reach — see
    _resolve_scan_in. The scan is filed against the business that owns the
    order, not whichever one the dropdown shows."""
    return _resolve_scan_in(accessible_businesses(request, include=business), business, code, platform)


def _resolve_scan_code(business, code, platform=None):
    """Resolve a scanned code within one business."""
    return _resolve_scan_in([business], business, code, platform)[1]


def _meesho_status_map(business, sub_order_nos):
    """
    Meesho's own status for a batch of sub-orders, in two queries rather than
    two per row.

    This is the half of "what happened to it" we can't know at the desk: it only
    becomes available once the payment / orders sheet for that period is
    uploaded. Absent from the map means Meesho hasn't reported on it yet.
    """
    nos = [n for n in sub_order_nos if n]
    if not nos:
        return {}

    resolved = {}

    # Orders sheet is the coarser source — fill from it first so the payments
    # sheet (which carries the live status verbatim) can overwrite it.
    for row in Order.objects.filter(
        business=business, sub_order_no__in=nos
    ).values("sub_order_no", "reason_for_credit_entry", "order_date").order_by("order_date"):
        raw = row["reason_for_credit_entry"]
        if not raw:
            continue
        resolved[row["sub_order_no"]] = {
            "status": raw.replace("_", " ").title(),
            "bucket": _meesho_bucket(raw),
            "source": "orders",
            "as_of": row["order_date"],
        }

    for row in OrderPayment.objects.filter(
        business=business, sub_order_no__in=nos, live_order_status__isnull=False
    ).exclude(live_order_status="").values(
        "sub_order_no", "live_order_status", "payment_date"
    ).order_by("payment_date"):
        resolved[row["sub_order_no"]] = {
            "status": row["live_order_status"],
            "bucket": _meesho_bucket(row["live_order_status"]),
            "source": "payments",
            "as_of": row["payment_date"],
        }

    return resolved


def _attach_meesho_status(business, rows):
    """
    Hang the resolved Meesho status on each row for the serializer to pick up.

    Rows are grouped by their *own* business rather than resolved against the
    passed one: a pooled list mixes businesses, and looking a Rudam 2 sub-order
    up in Rudam's orders would report "not reported yet" for something we
    actually know. One query pair per business present, not per row.
    """
    rows = list(rows)
    by_business = {}
    for row in rows:
        by_business.setdefault(row.business_id, []).append(row)

    for business_id, group in by_business.items():
        status_map = _meesho_status_map(
            business if business_id == business.pk else Business.objects.get(pk=business_id),
            [r.sub_order_no for r in group],
        )
        for row in group:
            row.meesho_status = status_map.get(row.sub_order_no)
    return rows


# Most-advanced-wins ordering. "Did it leave the building" is monotonic: once a
# parcel has shipped, no later row makes it un-shipped. CANCELLED outranks
# NOT_SHIPPED because a cancelled order is settled, not still waiting.
_SHIP_PRIORITY = {
    ScannedOrder.SHIP_RETURNED: 4,
    ScannedOrder.SHIP_SHIPPED: 3,
    ScannedOrder.SHIP_CANCELLED: 2,
    ScannedOrder.SHIP_NOT_SHIPPED: 1,
    ScannedOrder.SHIP_UNKNOWN: 0,
}


def _status_raws(businesses, sub_orders):
    """
    Every status string recorded against these sub-orders, with the business it
    came from — two queries per business rather than per sub-order.
    """
    subs = [s for s in sub_orders if s]
    if not subs:
        return []

    found = []
    for b in businesses:
        for raw in (
            Order.objects.filter(business=b, sub_order_no__in=subs)
            .values_list("reason_for_credit_entry", flat=True)
        ):
            if raw:
                found.append((raw, b, "orders"))
        for raw in (
            OrderPayment.objects.filter(business=b, sub_order_no__in=subs)
            .exclude(live_order_status__isnull=True).exclude(live_order_status="")
            .values_list("live_order_status", flat=True)
        ):
            found.append((raw, b, "payments"))
        # Flipkart's orders sheet: its item status, and a dispatch date is proof
        # it left even when the status column lags.
        for raw, dispatched in (
            FlipkartOrder.objects.filter(business=b)
            .filter(DQ(order_item_id__in=subs) | DQ(order_id__in=subs))
            .values_list("order_item_status", "dispatched_date")
        ):
            if raw:
                found.append((raw, b, "flipkart orders"))
            if dispatched:
                found.append(("SHIPPED", b, "flipkart dispatch date"))
    return found


def _sheet_status_raws(business_ids, sub_orders):
    """
    {(business_id, sub_order_no): raw status} — the most advanced status either
    uploaded sheet gives each order (Orders sheet reason_for_credit_entry, and the
    Payments sheet's live_order_status), so a list built from this agrees with
    what the scan record shows. An order has several rows over its life
    (READY_TO_SHIP, then SHIPPED, then DELIVERED / RTO_*): the furthest wins,
    never merely the last row read.
    """
    subs = [x for x in sub_orders if x]
    best = {}

    def offer(biz, sub, raw):
        if not raw:
            return
        bucket = ScannedOrder.classify_ship_status(raw)
        cur = best.get((biz, sub))
        if cur is None or _SHIP_PRIORITY[bucket] > _SHIP_PRIORITY[ScannedOrder.classify_ship_status(cur)]:
            best[(biz, sub)] = raw

    for i in range(0, len(subs), 800):
        chunk = subs[i:i + 800]
        for biz, sub, raw in Order.objects.filter(business_id__in=business_ids, sub_order_no__in=chunk) \
                .values_list("business_id", "sub_order_no", "reason_for_credit_entry"):
            offer(biz, sub, raw)
        for biz, sub, raw in OrderPayment.objects.filter(business_id__in=business_ids, sub_order_no__in=chunk) \
                .exclude(live_order_status__isnull=True).exclude(live_order_status="") \
                .values_list("business_id", "sub_order_no", "live_order_status"):
            offer(biz, sub, raw)
    return best


def _suborders_for_codes(businesses, codes):
    """
    Sub-order numbers reachable from a set of AWB / packet codes.

    Two bridges exist and both are needed: the shipping label maps AWB →
    sub-order for outbound parcels, and a return maps its reverse AWB →
    sub-order. A scan that only ever carried an AWB is otherwise a dead end,
    which is the main reason orders sat at "no status".
    """
    wanted = {c for c in codes if c}
    if not wanted:
        return set()

    subs = set()
    for b in businesses:
        subs.update(
            LabelOrder.objects.filter(business=b, awb_number__in=wanted)
            .values_list("order_id", flat=True)
        )
        subs.update(
            ReturnDelivery.objects.filter(business=b, awb_number__in=wanted)
            .values_list("suborder_no", flat=True)
        )
        subs.update(
            FlipkartOrder.objects.filter(business=b, delivery_tracking_id__in=wanted)
            .values_list("order_item_id", flat=True)
        )
    return subs


def _returned_suborders(businesses, sub_orders):
    """
    Which of these sub-orders have a return on file.

    A parcel that came back is proof it went out, whatever the Orders sheet says
    — and for an order whose sheet was never uploaded, this may be the only
    evidence we hold.
    """
    subs = [s for s in sub_orders if s]
    if not subs:
        return set()
    found = set()
    for b in businesses:
        found.update(
            ReturnDelivery.objects.filter(business=b, suborder_no__in=subs)
            .values_list("suborder_no", flat=True)
        )
    return found


def _resolve_ship_status(business, sub_order_no, status_hint=None, row=None, scope=None):
    """
    Whether this order actually shipped, per everything we hold.

    Returns (ship_status, raw_value, source).

    Resolution widens only as far as it has to, so the common case stays at two
    queries and only genuinely unknown orders pay for the rest:

      1. the sub-order, in its own business
      2. the sub-order, in every business the user can reach — the parcel may be
         filed under one business while its Orders sheet was uploaded to another
      3. the AWB and the raw scanned code, mapped to sub-orders via labels and
         returns, then looked up again across all of them
      4. a return on file for any candidate, which proves it shipped

    A sub-order legitimately has several Orders rows — SHIPPED, then RTO_LOCKED,
    then RTO_COMPLETE — and in this data they all carry the *same* order_date, so
    "the latest row" is decided only by upload time. Picking one row would let a
    re-uploaded old export flip a shipped parcel back to READY_TO_SHIP, so every
    status found is classified and the most-advanced bucket wins.
    """
    own = [business]
    candidates = {sub_order_no}
    if row is not None:
        candidates.add(row.sub_order_no)

    def _best(raws):
        best, best_raw, best_src = ScannedOrder.SHIP_UNKNOWN, "", ""
        for raw, biz, table in raws:
            bucket = ScannedOrder.classify_ship_status(raw)
            if _SHIP_PRIORITY[bucket] > _SHIP_PRIORITY[best]:
                best, best_raw = bucket, (raw or "")
                best_src = table if biz.pk == business.pk else f"{table} · {biz.name}"
        return best, best_raw, best_src

    # 1 — the hint the caller already has, plus this business's own sheets.
    raws = []
    if status_hint and status_hint.get("status"):
        raws.append((status_hint["status"], business, "orders"))
    raws += _status_raws(own, candidates)
    best, best_raw, best_src = _best(raws)
    if best != ScannedOrder.SHIP_UNKNOWN:
        return best, best_raw, best_src

    # Everything below is the widening path, reached only when we'd otherwise
    # have to report "no status".
    if scope is None:
        scope = own
    siblings = [b for b in scope if b.pk != business.pk]

    # 2 — the same sub-order, in the other businesses.
    if siblings:
        best, best_raw, best_src = _best(_status_raws(siblings, candidates))
        if best != ScannedOrder.SHIP_UNKNOWN:
            return best, best_raw, best_src

    # 3 — reach the sub-order through the AWB or the raw code.
    codes = {sub_order_no}
    if row is not None:
        codes.update({row.awb_number, row.scanned_code})
    extra = _suborders_for_codes(scope, codes) - candidates
    if extra:
        candidates |= extra
        best, best_raw, best_src = _best(_status_raws(scope, extra))
        if best != ScannedOrder.SHIP_UNKNOWN:
            return best, best_raw, f"{best_src} · via AWB"

    # 4 — it came back (a return is on file).
    if _returned_suborders(scope, candidates):
        return ScannedOrder.SHIP_RETURNED, "RETURNED", "return on file"

    return ScannedOrder.SHIP_UNKNOWN, "", ""


def _refresh_ship_status(business, row, status_hint=None, save=True, scope=None):
    """
    Re-resolve and store a row's shipping status.

    Worth re-running rather than trusting the stored value: a parcel scanned
    before its sheet was uploaded is UNKNOWN, and only becomes answerable later.
    """
    ship, raw, source = _resolve_ship_status(
        business, row.sub_order_no, status_hint, row=row, scope=scope
    )
    changed = (row.ship_status != ship) or (row.ship_status_raw != raw)
    row.ship_status = ship
    row.ship_status_raw = raw[:100]
    row.ship_source = (source or "")[:100]
    row.ship_checked_at = timezone.now()
    if save:
        row.save(update_fields=[
            "ship_status", "ship_status_raw", "ship_source", "ship_checked_at", "updated_at",
        ])
    return changed


def _scan_ship_check(business, codes):
    """
    After a marketplace orders sheet is uploaded: re-check the shipping status
    of every parcel we scanned that the sheet reports on, and say how many of
    the ones we dispatched the marketplace now shows as shipped.

    Done in bulk (a few queries per 500 orders, not several per row) because a
    weekly sheet carries thousands of orders. Only a status the sheets actually
    report is written; a row they say nothing about keeps what it had.
    """
    S = ScannedOrder
    codes = sorted({c for c in codes if c})
    rows = []
    for i in range(0, len(codes), 500):
        rows += list(S.objects.filter(business=business, sub_order_no__in=codes[i:i + 500]))

    best = {}   # sub-order -> (bucket, raw, source)

    def offer(sub, raw, source):
        bucket = S.classify_ship_status(raw)
        if bucket == S.SHIP_UNKNOWN:
            return
        cur = best.get(sub)
        if cur is None or _SHIP_PRIORITY[bucket] > _SHIP_PRIORITY[cur[0]]:
            best[sub] = (bucket, raw or "", source)

    subs = [r.sub_order_no for r in rows]
    for i in range(0, len(subs), 500):
        chunk = subs[i:i + 500]
        for sub, raw in Order.objects.filter(business=business, sub_order_no__in=chunk) \
                .values_list("sub_order_no", "reason_for_credit_entry"):
            offer(sub, raw, "orders")
        for sub, raw in OrderPayment.objects.filter(business=business, sub_order_no__in=chunk) \
                .exclude(live_order_status__isnull=True).exclude(live_order_status="") \
                .values_list("sub_order_no", "live_order_status"):
            offer(sub, raw, "payments")
        for item, raw, dispatched in FlipkartOrder.objects.filter(business=business, order_item_id__in=chunk) \
                .values_list("order_item_id", "order_item_status", "dispatched_date"):
            offer(item, raw, "flipkart orders")
            if dispatched:
                offer(item, "SHIPPED", "flipkart dispatch date")

    now = timezone.now()
    changed, newly_shipped = [], 0
    for row in rows:
        found = best.get(row.sub_order_no)
        if not found:
            continue
        bucket, raw, source = found
        # Only ever moves forward: an old export re-uploaded must not turn a
        # shipped (or returned) parcel back into READY_TO_SHIP.
        if _SHIP_PRIORITY[bucket] < _SHIP_PRIORITY[row.ship_status]:
            continue
        if bucket == row.ship_status and raw[:100] == (row.ship_status_raw or ""):
            continue
        if bucket in (S.SHIP_SHIPPED, S.SHIP_RETURNED) and row.ship_status not in (S.SHIP_SHIPPED, S.SHIP_RETURNED):
            newly_shipped += 1
        row.ship_status, row.ship_status_raw, row.ship_source, row.ship_checked_at = bucket, raw[:100], source[:100], now
        changed.append(row)
    if changed:
        S.objects.bulk_update(changed, ["ship_status", "ship_status_raw", "ship_source", "ship_checked_at"], batch_size=500)

    dispatched = [r for r in rows if r.status == S.STATUS_DISPATCHED]
    count = lambda rs, ship: sum(1 for r in rs if r.ship_status == ship)
    waiting = [r for r in dispatched if r.ship_status in (S.SHIP_NOT_SHIPPED, S.SHIP_UNKNOWN)]
    return {
        "scanned_in_file": len(rows),
        "dispatched": len(dispatched),
        "dispatched_shipped": count(dispatched, S.SHIP_SHIPPED),
        "dispatched_not_shipped": count(dispatched, S.SHIP_NOT_SHIPPED),
        "dispatched_cancelled": count(dispatched, S.SHIP_CANCELLED),
        "dispatched_no_status": count(dispatched, S.SHIP_UNKNOWN),
        "packed_not_dispatched": sum(1 for r in rows if r.status in (S.STATUS_SCANNED, S.STATUS_PACKED)),
        "newly_shipped": newly_shipped,
        "status_changes": len(changed),
        # The dispatched parcels the marketplace still doesn't show as shipped —
        # the ones to chase with the courier.
        "waiting": [{"order": r.sub_order_no, "awb": r.awb_number or "", "courier": r.courier_name or "",
                     "status": r.ship_status_raw or "No status yet"}
                    for r in sorted(waiting, key=lambda r: r.last_scanned_at or now)[:50]],
    }


def _meesho_labels_not_downloaded(business_ids):
    """(business, sub-order) of the orders the Meesho panel (as the sync last
    read it) lists as ready to ship with their label not downloaded."""
    from .models import MeeshoSyncSnapshot
    out = set()
    for business_id, payload in (MeeshoSyncSnapshot.objects.filter(account__business_id__in=business_ids,
                                                                    endpoint="orders_ready_to_ship")
                                 .values_list("account__business_id", "payload")):
        for r in payload if isinstance(payload, list) else []:
            if isinstance(r, dict) and r.get("sub_order_num") and str(r.get("label") or "").strip().lower() == "not downloaded":
                out.add((business_id, r["sub_order_num"]))
    return out


def _labels_on_day(qs, day):
    """Labels whose packing day is `day`: uploaded that day and not moved, or
    moved to it by an admin (LabelOrder.pack_day)."""
    return qs.filter(DQ(pack_day=day) | DQ(pack_day__isnull=True, uploaded_date=day))


def _with_pack_day(qs):
    """Annotate each label with its packing day (`eff_day`), for ranges and lists."""
    return qs.annotate(eff_day=Coalesce("pack_day", "uploaded_date"))


def _following_day(request, desk_ids):
    """
    The packing day the desk opens on when nobody picked one.

    The day turns at 1 pm, but the screen doesn't go blank then: it keeps
    showing the last day's scans and counts until the new day has work — a
    scan (at the desk, or a link on Order linking) or its labels downloaded.
    Returns (day, carried_over).
    """
    today = _current_business_date()
    labels = _scope_labels(request, LabelOrder.objects.filter(business_id__in=desk_ids))
    scans = ScannedOrder.objects.filter(business_id__in=desk_ids)
    platform = _label_view_platform(request)
    if platform:
        scans = scans.filter(platform=platform)
    # A scan, a link (it records a scan) or the day's labels start the new day.
    if scans.filter(scan_day=today).exists() or _labels_on_day(labels, today).exists():
        return today, False
    since = today - timedelta(days=7)
    last = [d for d in (
        _with_pack_day(labels).filter(eff_day__lt=today, eff_day__gte=since).aggregate(d=Max("eff_day"))["d"],
        scans.filter(scan_day__lt=today, scan_day__gte=since).aggregate(d=Max("scan_day"))["d"],
    ) if d]
    return (max(last), True) if last else (today, False)


def _scan_desk_scope(request, business, api_path="order-scan/"):
    """
    The businesses this person's Order Scan desk combines.

    Everyone's desk merges every business they are assigned to and may use
    Order Scan in. An admin may narrow that to a chosen set, saved to their
    account (OrderScanSetting) — never wider than what they can access.
    """
    from accounts.access import api_access_denied
    allowed = [b for b in accessible_businesses(request, include=business)
               if b.pk == business.pk or not api_access_denied(request.user, b, api_path)]
    setting = OrderScanSetting.objects.filter(user=request.user).first()
    if setting and setting.business_ids and _is_admin(request.user):
        wanted = {int(i) for i in setting.business_ids}
        chosen = [b for b in allowed if b.pk in wanted]
        if chosen:
            return chosen
    return allowed


def _scanned_order_stats(scope):
    """
    Scan workload across the desk's businesses, in one aggregate query — it
    runs after every scan, so it must stay cheap as the log grows. Never
    narrowed by the period filter, so nothing on hold can hide behind the
    selected month. `scope` is one business or a list of them.
    """
    ids = [b.pk for b in scope] if isinstance(scope, (list, tuple)) else [scope.pk]
    S = ScannedOrder
    c = lambda **flt: Count("id", filter=DQ(**flt))
    agg = S.objects.filter(business_id__in=ids).aggregate(
        total=Count("id"),
        scanned=c(status=S.STATUS_SCANNED), packed=c(status=S.STATUS_PACKED),
        dispatched=c(status=S.STATUS_DISPATCHED), on_hold=c(status=S.STATUS_ON_HOLD),
        issue=c(status=S.STATUS_ISSUE), cancelled=c(status=S.STATUS_CANCELLED),
        open=c(status__in=S.OPEN_STATUSES), needs_attention=c(status__in=S.ATTENTION_STATUSES),
        unrecognised=c(matched_from=S.MATCH_NONE),
        # Today's packing day (noon to noon), not the calendar day.
        scanned_today=c(scan_day=_current_business_date()),
        rescanned=c(scan_count__gt=1),
        # Shipping cross-check: scanned by us, but what does the marketplace say?
        ship_shipped=c(ship_status=S.SHIP_SHIPPED), ship_not_shipped=c(ship_status=S.SHIP_NOT_SHIPPED),
        ship_cancelled=c(ship_status=S.SHIP_CANCELLED), ship_unknown=c(ship_status=S.SHIP_UNKNOWN),
        ship_returned=c(ship_status=S.SHIP_RETURNED),
        ship_problem=c(ship_status__in=[S.SHIP_NOT_SHIPPED, S.SHIP_CANCELLED]),
        meesho=c(platform="meesho"), flipkart=c(platform="flipkart"),
    )
    return {k: v or 0 for k, v in agg.items()}


@api_view(["GET", "POST"])
def scanned_orders_list(request, business_id):
    """
    GET — the scan log, paginated, with each row's current Meesho status attached.

      q          — matches sub-order / AWB / scanned code / SKU / product / customer
      status     — a STATUS_* value, or "OPEN" for anything still in our hands
      matched    — "yes" | "no" (whether the code resolved to a known order)
      date_from / date_to — on the scan date
      page, page_size

    POST — record a scan: {"code": "...", "status": "...", "notes": "..."}.
      Re-scanning an order already in the log bumps its scan_count and returns
      already_scanned=true instead of creating a second row, so the desk is told
      about the duplicate rather than silently logging it twice.
    """
    business = get_authorized_business(request, business_id)
    desk = _scan_desk_scope(request, business)

    if request.method == "POST":
        payload = request.data if isinstance(request.data, dict) else {}
        return _record_scan(request, business, desk, payload)
    # The record covers every business the desk combines (see _scan_desk_scope).
    qs = ScannedOrder.objects.filter(business__in=desk).select_related("scanned_by", "business")

    # Half-open datetime bounds rather than __date — see _local_day_start.
    date_from = _parse_day(request.GET.get("date_from"))
    date_to   = _parse_day(request.GET.get("date_to"))
    if date_from:
        qs = qs.filter(last_scanned_at__gte=_local_day_start(date_from))
    if date_to:
        qs = qs.filter(last_scanned_at__lt=_local_day_start(date_to + timedelta(days=1)))

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(sub_order_no__icontains=search) |
            DQ(scanned_code__icontains=search) |
            DQ(awb_number__icontains=search) |
            DQ(sku__icontains=search) |
            DQ(product_name__icontains=search) |
            DQ(customer_name__icontains=search)
        )

    wanted = request.GET.get("status", "").strip().upper()
    if wanted == "OPEN":
        qs = qs.filter(status__in=ScannedOrder.OPEN_STATUSES)
    elif wanted == "ATTENTION":
        qs = qs.filter(status__in=ScannedOrder.ATTENTION_STATUSES)
    elif wanted:
        qs = qs.filter(status=wanted)

    matched = request.GET.get("matched", "").strip().lower()
    if matched == "no":
        qs = qs.filter(matched_from=ScannedOrder.MATCH_NONE)
    elif matched == "yes":
        qs = qs.exclude(matched_from=ScannedOrder.MATCH_NONE)

    scan_platform = request.GET.get("platform", "").strip().lower()
    if scan_platform in ("meesho", "flipkart"):
        qs = qs.filter(platform=scan_platform)

    # ?ship=shipped | not_shipped | cancelled | unknown | problem
    ship = request.GET.get("ship", "").strip().upper()
    if ship == "PROBLEM":
        qs = qs.filter(ship_status__in=[
            ScannedOrder.SHIP_NOT_SHIPPED, ScannedOrder.SHIP_CANCELLED,
        ])
    elif ship in {c[0] for c in ScannedOrder.SHIP_STATUS_CHOICES}:
        qs = qs.filter(ship_status=ship)

    total = qs.count()

    try:
        page = max(1, int(request.GET.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        page_size = min(200, max(1, int(request.GET.get("page_size", 50))))
    except (TypeError, ValueError):
        page_size = 50

    start = (page - 1) * page_size
    rows  = _attach_meesho_status(business, qs[start:start + page_size])

    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "results": ScannedOrderSerializer(rows, many=True).data,
        "stats": _scanned_order_stats(desk),
        "statuses": [{"value": v, "label": l} for v, l in ScannedOrder.STATUS_CHOICES],
        "businesses": [{"id": b.pk, "name": b.name} for b in desk],
    })


# How many days back an unsent order can be found and moved onto the latest
# day's packing list.
SCAN_SHIFT_DAYS = 7


def _earlier_day_of(owner, snapshot, scan_day):
    """
    When the scanned parcel's label belongs to an EARLIER packing day than the
    one being scanned for, that day — so the desk can ask whether to add it to
    today's list. Nothing is moved here: an order from another day only joins
    today's list when someone says so (scan_queue_shift).
    """
    if snapshot["matched_from"] == ScannedOrder.MATCH_NONE:
        return None
    on = DQ(order_id=snapshot["sub_order_no"])
    if snapshot.get("awb_number"):
        on |= DQ(awb_number=snapshot["awb_number"])
    label = _with_pack_day(LabelOrder.objects.filter(business=owner)).filter(on).order_by("-eff_day").first()
    if label and label.eff_day < scan_day:
        return {"day": label.eff_day.isoformat(), "order_id": label.order_id, "business_id": owner.pk}
    return None


def _earlier_unsent(request, desk_ids, day, names):
    """
    Orders from the SCAN_SHIFT_DAYS before `day` that still haven't gone out:
    not dispatched or cancelled by us, and not shipped or cancelled per the
    marketplace. These are what an admin may move onto `day` (scan_queue_shift).
    """
    labels = list(
        _with_pack_day(_scope_labels(request, LabelOrder.objects.filter(business_id__in=desk_ids)))
        .filter(eff_day__lt=day, eff_day__gte=day - timedelta(days=SCAN_SHIFT_DAYS))
        .order_by("-eff_day", "courier_name", "sku", "order_id")[:3000]
    )
    if not labels:
        return {"count": 0, "by_day": [], "items": []}
    ids = [l.order_id for l in labels]
    awbs = [l.awb_number for l in labels if l.awb_number]
    q = DQ(sub_order_no__in=ids) | (DQ(awb_number__in=awbs) if awbs else DQ(pk__in=[]))
    scans = list(ScannedOrder.objects.filter(business_id__in=desk_ids).filter(q)
                 .only("business_id", "sub_order_no", "awb_number", "status", "ship_status"))
    by_sub = {(s.business_id, s.sub_order_no): s for s in scans}
    by_awb = {(s.business_id, s.awb_number): s for s in scans if s.awb_number}
    sheet = {k: ScannedOrder.classify_ship_status(v) for k, v in _sheet_status_raws(desk_ids, ids).items()}
    # Only a parcel the marketplace shows as shipped is settled — marking it
    # dispatched here is a hand-over, not proof it shipped. A CANCELLED order is not: if it was scanned and
    # packed, it is still physically in the bag and has to be counted on the
    # next day too — so a scanned cancelled order is offered like any unsent
    # one, flagged as cancelled. A cancelled label nobody ever scanned is not
    # in the bag and stays out.
    out = []
    for l in labels:
        sc = by_sub.get((l.business_id, l.order_id)) or (by_awb.get((l.business_id, l.awb_number)) if l.awb_number else None)
        sheet_ship = sheet.get((l.business_id, l.order_id), ScannedOrder.SHIP_UNKNOWN)
        ship = sheet_ship
        if sc and _SHIP_PRIORITY[sc.ship_status] > _SHIP_PRIORITY[ship]:
            ship = sc.ship_status
        if ship in (ScannedOrder.SHIP_SHIPPED, ScannedOrder.SHIP_RETURNED):
            continue
        cancelled = ship == ScannedOrder.SHIP_CANCELLED or (sc and sc.status == ScannedOrder.STATUS_CANCELLED)
        if cancelled and not sc:
            continue
        out.append({
            "order_id": l.order_id, "business_id": l.business_id, "business_name": names.get(l.business_id, ""),
            "awb": l.awb_number, "sku": l.sku, "qty": l.qty, "courier": l.courier_name,
            "day": l.eff_day.isoformat(), "state": sc.status if sc else "PENDING",
            "ship_status": ScannedOrder.SHIP_CANCELLED if cancelled else ship,
        })
    by_day = {}
    for i in out:
        by_day[i["day"]] = by_day.get(i["day"], 0) + 1
    return {"count": len(out), "by_day": [{"day": d, "count": n} for d, n in sorted(by_day.items(), reverse=True)],
            "items": out[:500]}



def _record_scan(request, business, desk, payload):
    """
    Record one scan at the desk — Order Scan's POST, and Meesho Orders' Order
    linking (which records the linked parcel as PACKED). See scanned_orders_list.
    """
    code = _order_scan_code(payload.get("code") or payload.get("q"))
    if not code:
        return Response({"error": "Nothing scanned."}, status=status.HTTP_400_BAD_REQUEST)
    if len(code) > 200:
        return Response({"error": "That code is too long to be a barcode."},
                        status=status.HTTP_400_BAD_REQUEST)

    new_status = str(payload.get("status") or ScannedOrder.STATUS_SCANNED).strip().upper()
    if new_status not in _SCAN_STATUSES:
        return Response(
            {"error": f"Invalid status. Expected one of: {', '.join(sorted(_SCAN_STATUSES))}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # Pooled: a code belonging to a sibling business resolves and is filed
    # against that business, not the one in the dropdown.
    # The packing day this scan counts toward: the day the desk has open —
    # today's (noon to noon) unless someone picked an earlier day to scan
    # its orders on purpose. Never a day that hasn't started.
    current_day = _current_business_date()
    scan_day = current_day
    if payload.get("day"):
        scan_day = _parse_day(str(payload["day"]))
        if scan_day is None:
            return Response({"error": "day must be YYYY-MM-DD."}, status=status.HTTP_400_BAD_REQUEST)
        if scan_day > current_day:
            return Response({"error": "That packing day hasn't started yet — scans count from 1 pm."},
                            status=status.HTTP_400_BAD_REQUEST)

    scan_platform = str(payload.get("platform") or "").strip().lower() or None
    owner, snapshot = _resolve_scan_code_pooled(request, business, code, scan_platform)
    cross_business = owner.pk != business.pk
    now = timezone.now()

    # Past 12 pm, until the new day has work, the desk still shows the
    # previous day's list: a leftover parcel from that list counts toward
    # it, not as the first scan of the new day.
    if not payload.get("day") and snapshot["matched_from"] != ScannedOrder.MATCH_NONE:
        shown, carried = _following_day(request, [b.pk for b in _scan_desk_scope(request, business)])
        if carried:
            on_list = DQ(order_id=snapshot["sub_order_no"])
            if snapshot.get("awb_number"):
                on_list |= DQ(awb_number=snapshot["awb_number"])
            if _labels_on_day(LabelOrder.objects.filter(business=owner), shown).filter(on_list).exists():
                scan_day = shown

    existing = ScannedOrder.objects.filter(
        business=owner, sub_order_no=snapshot["sub_order_no"]
    ).first()

    if existing:
        # Already logged. Bump the scan, and only move the status when the
        # caller actually asked for one — a plain re-scan must not quietly
        # reset a parcel that was already marked dispatched.
        existing.scan_count += 1
        existing.last_scanned_at = now
        existing.scanned_code = code
        existing.scanned_by = request.user
        existing.scan_day = scan_day
        fields = ["scan_count", "last_scanned_at", "scanned_code", "scanned_by", "scan_day", "updated_at"]

        if payload.get("status") and new_status != existing.status:
            existing.status = new_status
            existing.status_updated_at = now
            fields += ["status", "status_updated_at"]
        if "notes" in payload:
            existing.notes = str(payload["notes"] or "").strip()
            fields.append("notes")

        existing.save(update_fields=fields)
        row = _attach_meesho_status(business, [existing])[0]
        # Re-check on every scan: the sheet that answers this may have been
        # uploaded since the parcel was first seen. Resolved against the
        # owning business, which for a pooled scan is not the selected one.
        _refresh_ship_status(owner, row, row.meesho_status,
                             scope=accessible_businesses(request, include=owner))
        return Response({
            "earlier_day": _earlier_day_of(owner, snapshot, scan_day),
            "already_scanned": True,
            "scan_count": row.scan_count,
            "matched_from": row.matched_from,
            "ship_status": row.ship_status,
            "cross_business": cross_business,
            "business_id": owner.pk,
            "business_name": owner.name,
            "row": ScannedOrderSerializer(row).data,
            "stats": _scanned_order_stats(desk),
        })

    row = ScannedOrder.objects.create(
        business=owner,
        scanned_code=code,
        status=new_status,
        status_updated_at=now if new_status != ScannedOrder.STATUS_SCANNED else None,
        notes=str(payload.get("notes") or "").strip(),
        last_scanned_at=now,
        scanned_by=request.user,
        scan_day=scan_day,
        **snapshot,
    )
    row = _attach_meesho_status(business, [row])[0]
    _refresh_ship_status(owner, row, row.meesho_status,
                         scope=accessible_businesses(request, include=owner))
    return Response({
        "earlier_day": _earlier_day_of(owner, snapshot, scan_day),
        "already_scanned": False,
        "scan_count": 1,
        "matched_from": row.matched_from,
        "ship_status": row.ship_status,
        "cross_business": cross_business,
        "business_id": owner.pk,
        "business_name": owner.name,
        "row": ScannedOrderSerializer(row).data,
        "stats": _scanned_order_stats(desk),
    }, status=status.HTTP_201_CREATED)

@api_view(["GET"])
def scan_queue(request, business_id):
    """
    The orders assigned to be packed on a day — every label uploaded for it — each
    marked with where it stands: not scanned yet, packed, dispatched, on hold, or
    already cancelled / shipped according to Meesho's sheets.

    This is what the packing desk works down: scan a parcel and it leaves "to pack".
    The summary is the running record of how many were assigned, packed, and how
    many Meesho says shipped, were cancelled or never went out.

    Query params: date (YYYY-MM-DD, default today's business day), platform.

    Combines every business on this person's desk (see _scan_desk_scope).
    """
    business = get_authorized_business(request, business_id)
    desk = _scan_desk_scope(request, business)
    desk_ids = [b.pk for b in desk]
    names = {b.pk: b.name for b in desk}
    day = _parse_day(request.GET.get("date"))
    carried_over = False
    if not day:
        day, carried_over = _following_day(request, desk_ids)

    # Parcels Meesho already shows linked to a packet are packed: recorded so
    # before the list is read, so they leave "To pack".
    if _label_view_platform(request) != "flipkart":
        from .meesho_linking import adopt_meesho_links
        adopt_meesho_links(request, desk)
    labels = list(
        _labels_on_day(_scope_labels(request, LabelOrder.objects.filter(business_id__in=desk_ids)), day)
        .order_by("courier_name", "sku", "order_id")[:4000]
    )
    # The desk lists the packages whose labels were downloaded — every label
    # here came from a downloaded labels PDF. Meesho's own "Not Downloaded"
    # flag lags (telling it can fail; a PDF fetched elsewhere never tells it),
    # so it never hides a package: those it still flags are only pointed out.
    not_downloaded = _meesho_labels_not_downloaded(desk_ids)
    flagged = [l for l in labels if l.platform != "flipkart" and (l.business_id, l.order_id) in not_downloaded]
    ids = [l.order_id for l in labels]
    awbs = [l.awb_number for l in labels if l.awb_number]

    scan_q = DQ(sub_order_no__in=ids)
    if awbs:
        scan_q |= DQ(awb_number__in=awbs)
    scans = list(ScannedOrder.objects.filter(business_id__in=desk_ids).filter(scan_q))
    by_sub = {(s.business_id, s.sub_order_no): s for s in scans}
    by_awb = {(s.business_id, s.awb_number): s for s in scans if s.awb_number}

    # What the uploaded sheets say (Orders and Payments), for every order on the
    # list — the most advanced status wins, so READY_TO_SHIP never hides a later
    # SHIPPED / DELIVERED / RTO row.
    sheet_status = _sheet_status_raws(desk_ids, ids)
    # Meesho's photo of the order, else the parent SKU's.
    photos = photo_map(labels, sub_of=lambda l: l.order_id, own=lambda l: "")

    items = []
    for l in labels:
        sc = by_sub.get((l.business_id, l.order_id)) or (by_awb.get((l.business_id, l.awb_number)) if l.awb_number else None)
        sheet = sheet_status.get((l.business_id, l.order_id))
        # The stored status is what the desk was told at scan time; a sheet
        # uploaded since may know more (shipped, cancelled). Take whichever is
        # further along, so a parcel Meesho has since shipped leaves "Packed".
        ship = ScannedOrder.classify_ship_status(sheet)
        ship_raw = sheet or ""
        if sc and _SHIP_PRIORITY[sc.ship_status] > _SHIP_PRIORITY[ship]:
            ship, ship_raw = sc.ship_status, sc.ship_status_raw
        items.append({
            # Moved here by an admin from the day it was uploaded for.
            "shifted_from": l.uploaded_date.isoformat() if l.pack_day and l.pack_day != l.uploaded_date else None,
            "order_id": l.order_id,
            "business_id": l.business_id,
            "business_name": names.get(l.business_id, ""),
            "awb": l.awb_number,
            "sku": l.sku,
            "size": l.size,
            "qty": l.qty,
            "courier": l.courier_name,
            "platform": l.platform,
            "customer_name": l.customer_name,
            "customer_city": l.customer_city,
            "image_url": photos.get((l.business_id, l.order_id), (None, None))[0],
            "image_fallback_url": photos.get((l.business_id, l.order_id), (None, None))[1],
            "scan_id": sc.id if sc else None,
            "state": sc.status if sc else "PENDING",
            "scan_count": sc.scan_count if sc else 0,
            "scanned_at": sc.last_scanned_at.isoformat() if sc else None,
            "ship_status": ship,
            "ship_status_raw": ship_raw,
        })

    # Packed: scanned at the desk or linked — and it stays packed if the order
    # is cancelled afterwards, or marked cancelled at the desk. Only a label
    # cancelled before anyone scanned it counts as cancelled.
    packed_states = (ScannedOrder.STATUS_PACKED, ScannedOrder.STATUS_DISPATCHED, ScannedOrder.STATUS_SCANNED,
                     ScannedOrder.STATUS_CANCELLED)
    summary = {
        "assigned":   len(items),
        # Of those, moved here from earlier days by an admin.
        "moved_in":   sum(1 for i in items if i["shifted_from"]),
        "scanned":    sum(1 for i in items if i["scan_id"]),
        "packed":     sum(1 for i in items if i["state"] in packed_states),
        "remaining":  sum(1 for i in items if i["state"] == "PENDING" and i["ship_status"] != ScannedOrder.SHIP_CANCELLED),
        "on_hold":    sum(1 for i in items if i["state"] in ScannedOrder.ATTENTION_STATUSES),
        "shipped":    sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_SHIPPED),
        "returned":   sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_RETURNED),
        "not_shipped": sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_NOT_SHIPPED),
        "cancelled":  sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_CANCELLED and not i["scan_id"]),
        "cancelled_after_packing": sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_CANCELLED and i["scan_id"]),
        "unknown":    sum(1 for i in items if i["ship_status"] == ScannedOrder.SHIP_UNKNOWN),
        "pieces":     sum(i["qty"] or 0 for i in items),
        # On the list, but Meesho still flags their labels "Not Downloaded".
        "meesho_not_downloaded": len(flagged),
        "meesho_not_downloaded_orders": [{"order_id": l.order_id, "business": names.get(l.business_id, ""), "sku": l.sku}
                                         for l in flagged[:50]],
        "pieces_packed": sum(i["qty"] or 0 for i in items if i["state"] in packed_states),
    }
    # Per courier: how many it has to take today, how many are scanned, how many
    # are left — what the desk checks before the pickup van arrives.
    couriers = {}
    for i in items:
        name = " ".join((i["courier"] or "").split()) or "No courier on label"
        c = couriers.setdefault(name.casefold(), {"courier": name, "assigned": 0, "scanned": 0, "packed": 0,
                                                  "dispatched": 0, "left": 0, "cancelled": 0})
        if i["ship_status"] == ScannedOrder.SHIP_CANCELLED and not i["scan_id"]:
            c["cancelled"] += 1
            continue
        c["assigned"] += 1
        if i["scan_id"]:
            c["scanned"] += 1
            if i["state"] in packed_states:
                c["packed"] += 1
            if i["state"] == ScannedOrder.STATUS_DISPATCHED:
                c["dispatched"] += 1
        else:
            c["left"] += 1
    summary["by_courier"] = sorted(couriers.values(), key=lambda c: (-c["assigned"], c["courier"]))

    # Parcels scanned on this day that aren't on the day's list — usually a code
    # nothing recognised (no label uploaded yet). Kept, and counted, so they
    # can be found later.
    listed_subs = {(i["business_id"], i["order_id"]) for i in items}
    listed_awbs = {(i["business_id"], i["awb"]) for i in items if i["awb"]}
    day_scans = ScannedOrder.objects.filter(business_id__in=desk_ids, scan_day=day)
    platform = _label_view_platform(request)
    if platform:
        day_scans = day_scans.filter(platform=platform)
    extra = [r for r in day_scans.only("business_id", "sub_order_no", "awb_number", "matched_from", "courier_name")
             if (r.business_id, r.sub_order_no) not in listed_subs
             and not (r.awb_number and (r.business_id, r.awb_number) in listed_awbs)]
    summary["off_list"] = len(extra)
    summary["off_list_unrecognised"] = sum(1 for r in extra if r.matched_from == ScannedOrder.MATCH_NONE)
    # The same off-list scans per courier, so the courier tiles still show
    # what was scanned on a day with no (or only some) labels uploaded.
    off_by_courier = {}
    for r in extra:
        name = " ".join((r.courier_name or "").split()) or (
            "Not recognised" if r.matched_from == ScannedOrder.MATCH_NONE else "No courier on record")
        off_by_courier[name] = off_by_courier.get(name, 0) + 1
    summary["off_list_by_courier"] = sorted(({"courier": k, "scanned": v} for k, v in off_by_courier.items()),
                                            key=lambda c: (-c["scanned"], c["courier"]))

    # Pending first (grouped by courier then SKU, as sorted above), finished after.
    items.sort(key=lambda i: (i["state"] != "PENDING",))
    current_day = _current_business_date()
    dates = set(
        _with_pack_day(_scope_labels(request, LabelOrder.objects.filter(business_id__in=desk_ids)))
        .filter(eff_day__lte=current_day)
        .values_list("eff_day", flat=True).distinct().order_by("-eff_day")[:14]
    )
    # Today's and yesterday's packing days are always offered, so the desk can
    # switch back to the previous day and scan its orders even with no labels.
    dates |= {current_day, current_day - timedelta(days=1)}
    start, end = _packing_day_window(day)
    latest_labels = (_with_pack_day(_scope_labels(request, LabelOrder.objects.filter(business_id__in=desk_ids)))
                     .filter(eff_day__lte=current_day).order_by("-eff_day").values_list("eff_day", flat=True).first())
    # Orders from earlier days that never went out: an admin can move them onto
    # the latest day's list. Offered only on the latest day, and only to an admin.
    is_admin = _is_admin(request.user)
    latest_day = day == current_day or carried_over or (latest_labels and day >= latest_labels)
    earlier_unsent = _earlier_unsent(request, desk_ids, day, names) if is_admin and latest_day else None
    # Scans nothing recognised and nobody has assigned a courier to yet — an
    # admin checks each and files it under the right courier (scanned_order_detail).
    unrec_qs = ScannedOrder.objects.filter(business_id__in=desk_ids, matched_from=ScannedOrder.MATCH_NONE,
                                           courier_name="", scan_day__gte=day - timedelta(days=SCAN_SHIFT_DAYS),
                                           scan_day__lte=day)
    if platform:
        unrec_qs = unrec_qs.filter(platform=platform)
    unrecognised = [{
        "id": r.id, "code": r.scanned_code, "order_id": r.sub_order_no, "business_id": r.business_id,
        "scanned_at": r.last_scanned_at.isoformat(), "day": r.scan_day.isoformat() if r.scan_day else None,
        "scan_count": r.scan_count,
    } for r in unrec_qs.order_by("-last_scanned_at")[:200]]
    return Response({
        "unrecognised": unrecognised,
        "latest_label_day": latest_labels.isoformat() if latest_labels else None,
        "businesses": [{"id": b.pk, "name": b.name} for b in desk],
        "date": day.isoformat(),
        "current_day": current_day.isoformat(),
        "is_current_day": day == current_day,
        # Past 12 pm with nothing scanned or labelled for the new day yet: the
        # previous day's list stays up until the first scan replaces it.
        "carried_over": carried_over,
        # An admin may set any order's status by hand (scan_queue_admin_status)
        # and move earlier days' unsent orders onto this day (scan_queue_shift).
        "is_admin": is_admin,
        "earlier_unsent": earlier_unsent,
        "window": {"start": start.isoformat(), "end": end.isoformat()},
        "summary": summary,
        "items": items,
        "dates": [d.isoformat() for d in sorted(dates, reverse=True)],
    })


@api_view(["GET", "PATCH", "DELETE"])
def scanned_order_detail(request, business_id, pk):
    """Read one recorded scan, update its status/notes, or delete a mis-scan —
    in any business this person's desk combines."""
    business = get_authorized_business(request, business_id)
    desk = _scan_desk_scope(request, business)

    try:
        row = ScannedOrder.objects.select_related("scanned_by").get(pk=pk, business__in=desk)
    except ScannedOrder.DoesNotExist:
        return Response({"error": "Scan not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "DELETE":
        row.delete()
        return Response({"deleted": True, "stats": _scanned_order_stats(desk)})

    if request.method == "PATCH":
        payload = request.data if isinstance(request.data, dict) else {}
        unknown = set(payload) - _SCAN_WRITABLE
        if unknown:
            return Response(
                {"error": f"Not editable: {', '.join(sorted(unknown))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if "status" in payload:
            new_status = str(payload["status"] or "").strip().upper()
            if new_status not in _SCAN_STATUSES:
                return Response(
                    {"error": f"Invalid status. Expected one of: {', '.join(sorted(_SCAN_STATUSES))}"},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if new_status != row.status:
                row.status = new_status
                row.status_updated_at = timezone.now()

        if "notes" in payload:
            row.notes = str(payload["notes"] or "").strip()

        # Which courier a parcel goes with is the admin's call — it is how a
        # code the system didn't recognise gets counted under the right courier.
        if "courier_name" in payload:
            if not _is_admin(request.user):
                return Response({"error": "Only an admin can assign a courier."}, status=status.HTTP_403_FORBIDDEN)
            row.courier_name = " ".join(str(payload["courier_name"] or "").split())[:100]

        row.save()

    row = _attach_meesho_status(business, [row])[0]
    data = ScannedOrderSerializer(row).data
    data["stats"] = _scanned_order_stats(desk)
    return Response(data)


@api_view(["POST"])
def scanned_orders_refresh_ship(request, business_id):
    """
    Re-check every scan's shipping status against the sheets we now hold.

    Needed because a parcel is usually scanned *before* the sheet that reports on
    it exists, so a freshly-scanned row is legitimately UNKNOWN. Uploading this
    week's Orders export is what turns those into real answers, and nothing else
    would notice.

    Only rows that could still change are touched: a SHIPPED row is terminal for
    this purpose, so re-resolving thousands of them every time would be waste.
    """
    business = get_authorized_business(request, business_id)
    desk = _scan_desk_scope(request, business)
    scope = accessible_businesses(request, include=business)

    relinked = checked = changed = 0
    for biz in desk:
        # Codes nothing recognised when scanned: their label / orders sheet may
        # have been uploaded since. Link them now, so the record says what was
        # packed. A code whose order already has its own scan row stays as it is.
        for row in ScannedOrder.objects.filter(business=biz, matched_from=ScannedOrder.MATCH_NONE):
            owner, snap = _resolve_scan_in(scope, biz, _order_scan_code(row.scanned_code or row.sub_order_no), row.platform)
            if snap["matched_from"] == ScannedOrder.MATCH_NONE or owner.pk != biz.pk:
                continue
            if ScannedOrder.objects.filter(business=biz, sub_order_no=snap["sub_order_no"]).exclude(pk=row.pk).exists():
                continue
            for k, v in snap.items():
                setattr(row, k, v)
            row.save()
            relinked += 1

        qs = ScannedOrder.objects.filter(business=biz).exclude(ship_status=ScannedOrder.SHIP_RETURNED)
        if request.data.get("all"):
            qs = ScannedOrder.objects.filter(business=biz)
        rows = list(qs)
        status_map = _meesho_status_map(biz, [r.sub_order_no for r in rows])
        for row in rows:
            if _refresh_ship_status(biz, row, status_map.get(row.sub_order_no), scope=scope):
                changed += 1
        checked += len(rows)

    return Response({
        "checked": checked,
        "changed": changed,
        "relinked": relinked,
        "stats": _scanned_order_stats(desk),
    })


@api_view(["GET", "PUT"])
def scan_desk_settings(request, business_id):
    """
    Which businesses the Order Scan desk combines for this person.

    GET — the businesses they could combine, the ones combined now, and
          whether they may change it.
    PUT — admins only: {"business_ids": [...]} — saved to their account, so it
          holds on every device. An empty list, or every business, means "all".
    """
    from accounts.access import api_access_denied
    business = get_authorized_business(request, business_id)
    available = [b for b in accessible_businesses(request, include=business)
                 if b.pk == business.pk or not api_access_denied(request.user, b, "order-scan/")]
    admin = _is_admin(request.user)

    if request.method == "PUT":
        if not admin:
            return Response({"error": "Only an admin can choose which businesses are combined."},
                            status=status.HTTP_403_FORBIDDEN)
        raw = request.data.get("business_ids") if isinstance(request.data, dict) else None
        if not isinstance(raw, list):
            return Response({"error": "business_ids must be a list."}, status=status.HTTP_400_BAD_REQUEST)
        allowed_ids = {b.pk for b in available}
        try:
            ids = sorted({int(i) for i in raw})
        except (TypeError, ValueError):
            return Response({"error": "business_ids must be numbers."}, status=status.HTTP_400_BAD_REQUEST)
        unknown = [i for i in ids if i not in allowed_ids]
        if unknown:
            return Response({"error": "You can only combine businesses you have access to."},
                            status=status.HTTP_400_BAD_REQUEST)
        if raw and not ids:
            return Response({"error": "Pick at least one business."}, status=status.HTTP_400_BAD_REQUEST)
        # Every business ticked is the same as "all", and stays "all" when a
        # new business is added later.
        OrderScanSetting.objects.update_or_create(
            user=request.user, defaults={"business_ids": [] if set(ids) == allowed_ids else ids})

    desk = _scan_desk_scope(request, business)
    setting = OrderScanSetting.objects.filter(user=request.user).first()
    return Response({
        "is_admin": admin,
        "available": [{"id": b.pk, "name": b.name} for b in available],
        "selected": [b.pk for b in desk],
        "all": not (setting and setting.business_ids),
    })


_ALERT_DAYS = 7          # how far back unsent orders are chased
_ALERT_GRACE_HOURS = 24  # a parcel packed today isn't "late" yet


@api_view(["GET"])
def scan_alerts(request, business_id):
    """
    Orders that should have gone out but, as far as we can tell, haven't —
    for the alert on the Overview dashboard and the Order Scan screen.

      not_packed      — labels from earlier days never scanned at the desk
                        (and not cancelled / already shipped per the sheets)
      not_dispatched  — scanned / packed over a day ago but never marked
                        dispatched
      not_shipped     — we marked it packed or dispatched over a day ago, yet
                        the marketplace's sheet still says it hasn't shipped:
                        the status was never updated there
      unrecognised    — scanned in the last week but matching no order — a
                        label or orders sheet still to upload

    Each comes with a count and the first few orders. ?platform= narrows it.
    ?scope=desk covers every business the Order Scan desk combines (see
    _scan_desk_scope); without it, just this business (the Overview card).
    """
    business = get_authorized_business(request, business_id)
    if request.GET.get("scope") == "desk":
        ids = [b.pk for b in _scan_desk_scope(request, business)]
    else:
        ids = [business.pk]
    platform = _label_view_platform(request)
    today = _current_business_date()
    since = today - timedelta(days=_ALERT_DAYS)
    late = timezone.now() - timedelta(hours=_ALERT_GRACE_HOURS)
    week_ago = timezone.now() - timedelta(days=_ALERT_DAYS)

    def label_row(l):
        return {"order_id": l.order_id, "awb": l.awb_number, "sku": l.sku, "qty": l.qty,
                "courier": l.courier_name, "platform": l.platform, "date": l.eff_day.isoformat()}

    def scan_row(r):
        return {"id": r.id, "order_id": r.sub_order_no, "awb": r.awb_number, "sku": r.sku, "qty": r.qty,
                "courier": r.courier_name, "platform": r.platform, "status": r.status,
                "ship_status_raw": r.ship_status_raw, "scanned_at": r.last_scanned_at.isoformat() if r.last_scanned_at else None}

    labels = _with_pack_day(LabelOrder.objects.filter(business_id__in=ids)).filter(eff_day__gte=since, eff_day__lt=today)
    if platform:
        labels = labels.filter(platform=platform)
    labels = list(labels.only("order_id", "business_id", "awb_number", "sku", "qty", "courier_name", "platform",
                              "uploaded_date", "pack_day")[:5000])
    order_ids = [l.order_id for l in labels]
    awbs = [l.awb_number for l in labels if l.awb_number]
    scanned_subs, scanned_awbs = set(), set()
    if labels:
        q = DQ(sub_order_no__in=order_ids) | (DQ(awb_number__in=awbs) if awbs else DQ(pk__in=[]))
        for biz, sub, awb in (ScannedOrder.objects.filter(business_id__in=ids).filter(q)
                              .values_list("business_id", "sub_order_no", "awb_number")):
            scanned_subs.add((biz, sub))
            if awb:
                scanned_awbs.add((biz, awb))
    sheet = _sheet_status_raws(ids, order_ids) if order_ids else {}
    settled_ship = (ScannedOrder.SHIP_CANCELLED, ScannedOrder.SHIP_SHIPPED, ScannedOrder.SHIP_RETURNED)
    not_packed = [l for l in labels
                  if (l.business_id, l.order_id) not in scanned_subs
                  and not (l.awb_number and (l.business_id, l.awb_number) in scanned_awbs)
                  and ScannedOrder.classify_ship_status(sheet.get((l.business_id, l.order_id))) not in settled_ship]

    scans = ScannedOrder.objects.filter(business_id__in=ids, last_scanned_at__gte=week_ago)
    if platform:
        scans = scans.filter(platform=platform)
    not_dispatched = list(scans.filter(
        last_scanned_at__lt=late, status__in=[ScannedOrder.STATUS_SCANNED, ScannedOrder.STATUS_PACKED],
    ).exclude(ship_status__in=settled_ship).exclude(matched_from=ScannedOrder.MATCH_NONE).order_by("last_scanned_at"))
    not_shipped = list(scans.filter(
        last_scanned_at__lt=late, ship_status=ScannedOrder.SHIP_NOT_SHIPPED,
        status__in=[ScannedOrder.STATUS_PACKED, ScannedOrder.STATUS_DISPATCHED],
    ).order_by("last_scanned_at"))
    unrecognised = list(scans.filter(matched_from=ScannedOrder.MATCH_NONE).order_by("-last_scanned_at"))

    by_day = {}
    for l in not_packed:
        by_day[l.eff_day.isoformat()] = by_day.get(l.eff_day.isoformat(), 0) + 1
    out = {
        "not_packed": {"count": len(not_packed), "by_day": by_day, "items": [label_row(l) for l in not_packed[:20]]},
        "not_dispatched": {"count": len(not_dispatched), "items": [scan_row(r) for r in not_dispatched[:20]]},
        "not_shipped": {"count": len(not_shipped), "items": [scan_row(r) for r in not_shipped[:20]]},
        "unrecognised": {"count": len(unrecognised), "items": [scan_row(r) for r in unrecognised[:20]]},
        "since": since.isoformat(),
    }
    out["total"] = sum(v["count"] for k, v in out.items() if isinstance(v, dict))
    return Response(out)


@api_view(["POST"])
def scanned_orders_bulk_status(request, business_id):
    """
    Move a list of recorded scans to one status — the "select the day's pile and
    mark it all dispatched" action.
    """
    business = get_authorized_business(request, business_id)
    payload  = request.data if isinstance(request.data, dict) else {}

    ids = payload.get("ids") or []
    if not isinstance(ids, list) or not ids:
        return Response({"error": "Give a non-empty list of scan ids."},
                        status=status.HTTP_400_BAD_REQUEST)

    new_status = str(payload.get("status") or "").strip().upper()
    if new_status not in _SCAN_STATUSES:
        return Response(
            {"error": f"Invalid status. Expected one of: {', '.join(sorted(_SCAN_STATUSES))}"},
            status=status.HTTP_400_BAD_REQUEST,
        )

    desk = _scan_desk_scope(request, business)
    updated = ScannedOrder.objects.filter(business__in=desk, id__in=ids).exclude(
        status=new_status
    ).update(status=new_status, status_updated_at=timezone.now())

    return Response({
        "updated": updated,
        "status": new_status,
        "stats": _scanned_order_stats(desk),
    })


@api_view(["POST"])
def scan_queue_shift(request, business_id):
    """
    Move orders that didn't go out on their own day onto a later packing day's
    list — or back to their own day. Nothing moves by itself. An admin moves any
    order; anyone else only orders they have scanned (the "add to today's list?"
    question after scanning an earlier day's parcel).

    Body: {"to_day": "YYYY-MM-DD", "items": [{"business_id": 1, "order_id": "123_1"}, …]}
          {"undo": true, "items": [...]}  — back to the day they were uploaded for

    Only the packing day moves (LabelOrder.pack_day); the label's upload date
    and everything scanned stay as they are.
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)
    data = request.data if isinstance(request.data, dict) else {}
    if not admin and data.get("undo"):
        return Response({"error": "Only an admin can move orders between days."}, status=status.HTTP_403_FORBIDDEN)
    items = data.get("items") or []
    if not isinstance(items, list) or not items or len(items) > 3000:
        return Response({"error": "Give a list of orders (business_id + order_id)."}, status=status.HTTP_400_BAD_REQUEST)
    undo = bool(data.get("undo"))
    # "keep": answer No to "add to today's list?" — the scan stays counted on
    # the order's own day instead of today's.
    keep = bool(data.get("keep")) and not undo
    current_day = _current_business_date()
    to_day = None
    if not undo and not keep:
        to_day = _parse_day(str(data.get("to_day") or ""))
        if not to_day:
            return Response({"error": "to_day must be YYYY-MM-DD."}, status=status.HTTP_400_BAD_REQUEST)
        if to_day > current_day:
            return Response({"error": "That packing day hasn't started yet."}, status=status.HTTP_400_BAD_REQUEST)

    desk_ids = {b.pk for b in _scan_desk_scope(request, business)}
    wanted = {}
    for it in items:
        try:
            biz = int(it.get("business_id"))
        except (TypeError, ValueError, AttributeError):
            continue
        if biz in desk_ids and str(it.get("order_id") or "").strip():
            wanted.setdefault(biz, set()).add(str(it["order_id"]).strip())

    # A worker may add an order they have just scanned to the day's list (the
    # "add to today's list?" question after a scan). Orders nobody scanned are
    # the admin's to move.
    if not admin:
        for biz in list(wanted):
            scanned = set(ScannedOrder.objects.filter(business_id=biz, sub_order_no__in=wanted[biz])
                          .values_list("sub_order_no", flat=True))
            wanted[biz] &= scanned
            if not wanted[biz]:
                del wanted[biz]
        if not wanted:
            return Response({"error": "Only an admin can move orders that haven't been scanned."},
                            status=status.HTTP_403_FORBIDDEN)

    moved = skipped = 0
    with transaction.atomic():
        for biz, orders in wanted.items():
            for label in LabelOrder.objects.filter(business_id=biz, order_id__in=orders):
                if undo:
                    if label.pack_day is not None:
                        label.pack_day = None
                        label.save(update_fields=["pack_day", "updated_at"])
                        # Its scan goes back to the day it was uploaded for, so
                        # it isn't left counting on the day it was moved to.
                        ScannedOrder.objects.filter(business_id=biz, sub_order_no=label.order_id).update(scan_day=label.uploaded_date)
                        moved += 1
                    continue
                own_day = label.pack_day or label.uploaded_date
                if keep:
                    # "Keep it on its own day": the scan counts there, not today.
                    ScannedOrder.objects.filter(business_id=biz, sub_order_no=label.order_id).update(scan_day=own_day)
                    moved += 1
                    continue
                # An admin moves an order to any day, forwards or back; anyone
                # else only forwards (adding an earlier order they just scanned).
                if own_day == to_day or (not admin and own_day > to_day):
                    skipped += 1
                    continue
                label.pack_day = None if to_day == label.uploaded_date else to_day
                label.save(update_fields=["pack_day", "updated_at"])
                # Its scan counts for the day it now belongs to, so that day's
                # courier counts and hand-over labels include it.
                ScannedOrder.objects.filter(business_id=biz, sub_order_no=label.order_id).update(scan_day=to_day)
                moved += 1
    asked = sum(len(v) for v in wanted.values())
    return Response({"moved": moved, "skipped": skipped, "not_found": max(0, asked - moved - skipped),
                     "to_day": to_day.isoformat() if to_day else None, "undo": undo, "keep": keep})


def _money_or_none(v):
    return float(v) if v is not None else None


@api_view(["GET"])
def scan_lookup(request, business_id):
    """
    Everything the system knows about the listing behind a scanned AWB / order
    number — the order, its SKU, the parent SKU, the photo(s), the bill of
    materials with each master item, and the prices. Read-only: a lookup is
    not a scan and records nothing.

    Query params: code (AWB or order no, required), platform.
    """
    from . import object_storage

    business = get_authorized_business(request, business_id)
    code = (request.GET.get("code") or "").strip()
    if not code:
        return Response({"error": "code is required"}, status=status.HTTP_400_BAD_REQUEST)
    platform = (request.GET.get("platform") or "").strip().lower() or None
    owner, snap = _resolve_scan_code_pooled(request, business, code, platform)
    if snap["matched_from"] == ScannedOrder.MATCH_NONE:
        return Response({"found": False, "code": code})

    order = {
        "order_id": snap["sub_order_no"], "awb": snap["awb_number"], "platform": snap["platform"],
        "business": owner.name, "business_id": owner.pk,
        "courier": snap["courier_name"], "qty": snap["qty"], "size": snap["size"],
        "payment_type": snap["payment_type"], "product_name": snap["product_name"],
        "customer_city": snap["customer_city"], "customer_state": snap["customer_state"],
        "order_date": snap["order_date"].isoformat() if snap["order_date"] else None,
        "matched_from": snap["matched_from"],
    }
    scan = ScannedOrder.objects.filter(business=owner, sub_order_no=snap["sub_order_no"]).first()
    if scan:
        order.update({"scan_status": scan.status, "ship_status": scan.ship_status, "scan_count": scan.scan_count,
                      "last_scanned_at": scan.last_scanned_at.isoformat()})

    sku = snap["sku"]
    result = {"found": True, "code": code, "order": order, "sku": sku, "parent": None, "components": [],
              "photos": [], "siblings": [], "pricing": None}
    if not sku:
        return Response(result)

    fp = FinalPrice.objects.filter(business=owner, sku_id__iexact=sku).select_related("parent").first()
    parent = fp.parent if fp else None
    photos = []
    if parent:
        for img in ListingImage.objects.filter(parent=parent, status=ListingImage.STATUS_UPLOADED).order_by("image_no")[:12]:
            photos.append({"url": object_storage.public_url(img.key), "image_no": img.image_no, "product_name": img.product_name})
        main = (parent.image_url or "").strip() or (photos[0]["url"] if photos else None)
        result["parent"] = {"id": parent.id, "item_id": parent.item_id, "image_url": main}
        for c in MasterItemComponent.objects.filter(parent=parent).select_related("master_item").order_by("id"):
            unit = c.master_item.unit_price
            result["components"].append({
                "master_id": c.master_item_id, "name": c.master_item.name, "image_url": c.master_item.image_url,
                "quantity": float(c.quantity), "unit_price": _money_or_none(unit),
                "line_total": float(c.quantity * unit) if unit is not None else None,
                "notes": c.master_item.notes,
            })
        result["siblings"] = list(
            FinalPrice.objects.filter(business=owner, parent=parent).order_by("sku_id").values_list("sku_id", flat=True)[:40])
    result["photos"] = photos
    src = parent or fp
    if src:
        result["pricing"] = {
            "source": "parent" if parent and parent.item_price else "sku",
            "item_price": _money_or_none(src.item_price), "tax_percent": src.tax_percent,
            "packaging_cost": _money_or_none(src.packaging_cost), "final_price": _money_or_none(src.final_price),
            "from_master_list": bool(result["components"]),
        }
    result["sku_row_found"] = bool(fp)
    return Response(result)


@api_view(["GET"])
def scan_courier_summary(request, business_id):
    """
    How many parcels were packed on a packing day, per courier — the count the
    desk hands over with each courier's pickup, printable as a 4×6 label.

    Query: date (YYYY-MM-DD, default today's packing day), platform.
    Counts every scan filed to that day across the desk's businesses: packed
    (packed or dispatched), of those dispatched, and pieces.
    """
    business = get_authorized_business(request, business_id)
    desk = _scan_desk_scope(request, business)
    names = {b.pk: b.name for b in desk}
    day = _parse_day(request.GET.get("date")) or _current_business_date()
    S = ScannedOrder
    qs = S.objects.filter(business__in=desk, scan_day=day,
                          status__in=(S.STATUS_PACKED, S.STATUS_DISPATCHED, S.STATUS_SCANNED))
    platform = _label_view_platform(request)
    if platform:
        qs = qs.filter(platform=platform)

    couriers = {}
    for business_id_, courier, st, qty, at in qs.values_list("business_id", "courier_name", "status", "qty", "last_scanned_at"):
        name = " ".join((courier or "").split()) or "No courier"
        c = couriers.setdefault(name.casefold(), {"courier": name, "packed": 0, "dispatched": 0, "pieces": 0,
                                                  "by_business": {}, "first": at, "last": at})
        if c["courier"].islower() and not name.islower():
            c["courier"] = name          # show "Valmo", not a scan's "valmo"
        c["packed"] += 1
        c["pieces"] += qty or 1
        if st == S.STATUS_DISPATCHED:
            c["dispatched"] += 1
        biz = names.get(business_id_, "")
        c["by_business"][biz] = c["by_business"].get(biz, 0) + 1
        if at and (not c["first"] or at < c["first"]):
            c["first"] = at
        if at and (not c["last"] or at > c["last"]):
            c["last"] = at
    rows = sorted(couriers.values(), key=lambda c: (-c["packed"], c["courier"]))
    for c in rows:
        c["by_business"] = [{"business": k, "packed": v} for k, v in sorted(c["by_business"].items(), key=lambda kv: -kv[1])]
        c["first"] = c["first"].isoformat() if c["first"] else None
        c["last"] = c["last"].isoformat() if c["last"] else None
    return Response({
        "date": day.isoformat(),
        "current_day": _current_business_date().isoformat(),
        "platform": platform or "",
        "businesses": [{"id": b.pk, "name": b.name} for b in desk],
        "couriers": rows,
        "total": {"packed": sum(c["packed"] for c in rows), "dispatched": sum(c["dispatched"] for c in rows),
                  "pieces": sum(c["pieces"] for c in rows)},
        "printed_by": request.user.get_full_name() or request.user.get_username(),
    })


@api_view(["POST"])
def scan_queue_admin_status(request, business_id):
    """
    Admin only: set the status of orders on the day's list by hand — mark a
    parcel dispatched (or packed, on hold…) without scanning it, change any
    status, or put it back to "to pack".

    Body: {"status": PACKED | DISPATCHED | … | PENDING,
           "day": "YYYY-MM-DD" (the packing day the list is for),
           "items": [{"business_id": 1, "order_id": "123_1"}, …]}

    An order nobody scanned gets a scan row built from its label, noted as
    marked by hand. PENDING removes the order's scan row, so it is back on the
    to-pack list.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can change order statuses by hand."},
                        status=status.HTTP_403_FORBIDDEN)
    payload = request.data if isinstance(request.data, dict) else {}

    new_status = str(payload.get("status") or "").strip().upper()
    if new_status != "PENDING" and new_status not in _SCAN_STATUSES:
        return Response({"error": f"Invalid status. Expected PENDING or one of: {', '.join(sorted(_SCAN_STATUSES))}"},
                        status=status.HTTP_400_BAD_REQUEST)
    items = payload.get("items") or []
    if not isinstance(items, list) or not items or len(items) > 2000:
        return Response({"error": "Give a list of orders (business_id + order_id)."},
                        status=status.HTTP_400_BAD_REQUEST)

    current_day = _current_business_date()
    day = _parse_day(str(payload.get("day") or "")) or current_day
    if day > current_day:
        return Response({"error": "That packing day hasn't started yet."}, status=status.HTTP_400_BAD_REQUEST)

    desk = {b.pk: b for b in _scan_desk_scope(request, business)}
    scope = accessible_businesses(request, include=business)
    now = timezone.now()
    note = f"Marked {new_status.replace('_', ' ').lower()} by hand by {request.user.get_username()}"
    updated = created = reset = missing = 0

    for it in items:
        try:
            biz = desk.get(int(it.get("business_id")))
        except (TypeError, ValueError, AttributeError):
            biz = None
        order_id = str((it or {}).get("order_id") or "").strip() if isinstance(it, dict) else ""
        if not biz or not order_id:
            missing += 1
            continue
        label = LabelOrder.objects.filter(business=biz, order_id=order_id).first()
        match = DQ(sub_order_no=order_id)
        if label and label.awb_number:
            match |= DQ(awb_number=label.awb_number)
        row = ScannedOrder.objects.filter(business=biz).filter(match).first()

        if new_status == "PENDING":
            if row:
                row.delete()
                reset += 1
            continue
        if row:
            if row.status != new_status:
                row.status, row.status_updated_at = new_status, now
                row.notes = f"{row.notes}\n{note}".strip()[:2000]
                row.save(update_fields=["status", "status_updated_at", "notes", "updated_at"])
                updated += 1
            continue
        if not label:
            missing += 1
            continue
        owner, snap = _resolve_scan_in([biz], biz, label.awb_number or order_id, label.platform or None)
        if snap["matched_from"] == ScannedOrder.MATCH_NONE:
            missing += 1
            continue
        row = ScannedOrder.objects.create(
            business=biz, scanned_code=label.awb_number or order_id, status=new_status,
            status_updated_at=now, notes=note, last_scanned_at=now, scanned_by=request.user,
            scan_day=day, **snap,
        )
        _refresh_ship_status(biz, row, scope=scope)
        created += 1

    return Response({
        "status": new_status,
        "updated": updated,
        "created": created,
        "reset": reset,
        "not_found": missing,
        "stats": _scanned_order_stats(list(desk.values())),
    })


# ══════════════════════════════════════════════════════════════════════════════
# Worker tasks + wallet — paid piecework for the team
# ══════════════════════════════════════════════════════════════════════════════

def _is_admin(user):
    """
    Who may create, review and pay.

    Workers are ordinary business_user accounts (no separate role), so the
    dividing line is super_admin. Everything below treats a non-admin as a
    worker who can only ever see and act on their own tasks — enforced here in
    the queryset, not just hidden in the UI.
    """
    return getattr(user, "role", None) == User.ROLE_SUPER_ADMIN


def _credit(task, kind, amount, by_user, earner, note="", listing=None):
    """
    Write one ledger line, or nothing if there's nothing to pay.

    `earner` is explicit rather than read off the task: a task now has several
    assignees, so who gets paid depends on who did that particular listing.

    Returns the entry (or None). Callers guard against double-payment with the
    *_credited_at stamps; this stays dumb on purpose so "has it been paid" has
    exactly one owner.
    """
    amount = safe_decimal(amount) or Decimal("0")
    if amount == 0:
        return None
    return WalletEntry.objects.create(
        business=task.business,
        user=earner,
        task=task,
        listing=listing,
        kind=kind,
        amount=amount,
        note=note,
        created_by=by_user,
    )


def _wallet_totals(qs):
    """(earned, settled, pending) for a set of ledger entries."""
    earned = qs.aggregate(t=Sum("amount"))["t"] or Decimal("0")
    settled = qs.filter(settlement__isnull=False).aggregate(t=Sum("amount"))["t"] or Decimal("0")
    return float(earned), float(settled), float(earned - settled)


def _resolve_rate(business, platform, task_type, user=None):
    """
    The rate to use for a new task: that specific worker's override if the
    admin has set one, else the business-wide standing rate. Same lookup for
    both — a missing user-specific row falls straight through to today's
    (business, platform, task_type) rate, so a business with no per-user rates
    set behaves exactly as before.
    """
    if user is not None:
        rate = PlatformRate.objects.filter(
            business=business, platform=platform, task_type=task_type, user=user
        ).first()
        if rate:
            return rate
    return PlatformRate.objects.filter(
        business=business, platform=platform, task_type=task_type, user__isnull=True
    ).first()


# ══════════════════════════════════════════════════════════════════════════════
# Return video batches — one Drive folder of unboxing videos covering many
# sub-orders, self-serve: whoever is personally raising a claim finds their
# sub-order in the folder and claims it themselves (see return_video_batch_claim),
# rather than an admin pre-assigning one video per person.
# ══════════════════════════════════════════════════════════════════════════════

@api_view(["GET", "POST"])
def return_video_batches_list(request, business_id):
    """
    GET  — every batch for the business (open and closed, so a worker can
           still see history) — the pick-list ReturnClaimsPanel shows above
           its kanban board.
    POST — create a batch (admin-only): one Drive folder covering many
           sub-orders' unboxing videos, for workers to self-claim from.
    """
    business = get_authorized_business(request, business_id)

    if request.method == "GET":
        qs = ReturnVideoBatch.objects.filter(business=business).select_related("created_by")
        batches = list(qs)
        return Response({
            "results": ReturnVideoBatchSerializer(batches, many=True).data,
            "total": len(batches),
        })

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can create a return batch."}, status=status.HTTP_403_FORBIDDEN)

    payload = request.data if isinstance(request.data, dict) else {}
    drive_link = str(payload.get("drive_link") or "").strip()
    if not drive_link:
        return Response({"error": "Paste the Drive folder link."}, status=status.HTTP_400_BAD_REQUEST)
    platform = str(payload.get("platform") or WorkerTask.PLATFORM_MEESHO).strip().upper()
    if platform not in {c[0] for c in WorkerTask.PLATFORM_CHOICES}:
        return Response({"error": "Unknown platform."}, status=status.HTTP_400_BAD_REQUEST)

    batch = ReturnVideoBatch.objects.create(
        business=business, platform=platform, drive_link=drive_link,
        note=str(payload.get("note") or "").strip()[:255], created_by=request.user,
    )
    return Response(ReturnVideoBatchSerializer(batch).data, status=status.HTTP_201_CREATED)


@api_view(["PATCH"])
def return_video_batch_detail(request, business_id, pk):
    """Admin-only: open/close a batch (e.g. once every video in the folder
    has been claimed) — nothing else about a batch is editable."""
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can edit a return batch."}, status=status.HTTP_403_FORBIDDEN)
    try:
        batch = ReturnVideoBatch.objects.get(pk=pk, business=business)
    except ReturnVideoBatch.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)

    payload = request.data if isinstance(request.data, dict) else {}
    if "is_open" in payload:
        batch.is_open = bool(payload["is_open"])
        batch.save(update_fields=["is_open"])
    return Response(ReturnVideoBatchSerializer(batch).data)


@api_view(["POST"])
def return_video_batch_claim(request, business_id, pk):
    """
    The self-serve step: whoever is personally raising a claim for a
    sub-order in this batch's folder claims it here, creating their own
    WorkerTask — no admin pre-assignment. Everything downstream (submit,
    review) is the existing worker_task_submit/worker_task_review, untouched.
    """
    business = get_authorized_business(request, business_id)
    try:
        batch = ReturnVideoBatch.objects.get(pk=pk, business=business)
    except ReturnVideoBatch.DoesNotExist:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)
    if not batch.is_open:
        return Response({"error": "This batch is closed."}, status=status.HTTP_400_BAD_REQUEST)

    payload = request.data if isinstance(request.data, dict) else {}
    suborder_no = str(payload.get("suborder_no") or "").strip()[:100]
    if not suborder_no:
        return Response({"error": "Enter the sub-order number you're raising a claim for."},
                        status=status.HTTP_400_BAD_REQUEST)

    # Same spirit as the SKU-uniqueness check task_listing_add used to do —
    # one sub-order, one claimant, a clear conflict instead of a silent
    # duplicate task.
    clash = WorkerTask.objects.filter(
        business=business, task_type=WorkerTask.TYPE_RETURN_CLAIM, suborder_no__iexact=suborder_no,
    ).first()
    if clash:
        who = clash.assignees.first()
        return Response({
            "error": f"'{suborder_no}' has already been claimed" + (f" by {who.username}." if who else "."),
        }, status=status.HTTP_409_CONFLICT)

    rate = _resolve_rate(business, batch.platform, WorkerTask.TYPE_RETURN_CLAIM, user=request.user)
    task = WorkerTask.objects.create(
        business=business, task_type=WorkerTask.TYPE_RETURN_CLAIM, platform=batch.platform,
        title=f"Return claim — {suborder_no}", source_link=batch.drive_link,
        suborder_no=suborder_no, video_batch=batch, created_by=request.user,
        reward_amount=rate.reward_amount if rate else Decimal("0"),
        bonus_amount=rate.bonus_amount if rate else Decimal("0"),
    )
    task.assignees.set([request.user])
    return Response(WorkerTaskSerializer(task, context={"request": request}).data, status=status.HTTP_201_CREATED)


@api_view(["GET", "POST"])
def worker_tasks_list(request, business_id):
    """
    GET  — tasks. Admins see everything for the business; a worker sees only
           their own, whatever they ask for.
           Filters: status, task_type, assigned_to (admin only), q
    POST — create and assign a task (admin only).
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    if request.method == "POST":
        if not admin:
            return Response({"error": "Only an admin can create tasks."},
                            status=status.HTTP_403_FORBIDDEN)
        payload = request.data if isinstance(request.data, dict) else {}

        task_type = str(payload.get("task_type") or "").strip().upper()
        if task_type not in {c[0] for c in WorkerTask.TYPE_CHOICES}:
            return Response({"error": "task_type must be LISTING or RETURN_CLAIM."},
                            status=status.HTTP_400_BAD_REQUEST)

        raw_ids = payload.get("assignees") or payload.get("assigned_to")
        if not isinstance(raw_ids, list):
            raw_ids = [raw_ids] if raw_ids else []
        assignees = list(User.objects.filter(pk__in=[i for i in raw_ids if i]))
        if not assignees:
            return Response({"error": "Pick at least one person for this task."},
                            status=status.HTTP_400_BAD_REQUEST)

        platform = str(payload.get("platform") or WorkerTask.PLATFORM_MEESHO).strip().upper()
        if platform not in {c[0] for c in WorkerTask.PLATFORM_CHOICES}:
            return Response({"error": "Unknown platform."}, status=status.HTTP_400_BAD_REQUEST)

        # The rate is whatever is currently set for this platform, unless the
        # caller overrides it. A task with exactly one assignee prefers that
        # person's own standing rate (if the admin set one) over the business
        # default; a shared task with several people still pays one flat rate,
        # since there's nowhere on a single task to hold a rate per assignee.
        # Copied onto the task either way, so a later rate change can never
        # re-price work that has already been handed out.
        rate = _resolve_rate(business, platform, task_type,
                             user=assignees[0] if len(assignees) == 1 else None)
        reward = safe_decimal(payload.get("reward_amount"))
        if reward is None:
            reward = rate.reward_amount if rate else Decimal("0")
        bonus = safe_decimal(payload.get("bonus_amount"))
        if bonus is None:
            bonus = rate.bonus_amount if rate else Decimal("0")
        if reward < 0 or bonus < 0:
            return Response({"error": "Amounts can't be negative."},
                            status=status.HTTP_400_BAD_REQUEST)

        parent_sku = None
        parent_item_id = str(payload.get("parent_sku_item_id") or "").strip()
        if parent_item_id:
            try:
                parent_sku = ParentItemPrice.objects.get(business=business, item_id=parent_item_id)
            except ParentItemPrice.DoesNotExist:
                return Response({"error": f"No parent SKU '{parent_item_id}' in this business."},
                                status=status.HTTP_400_BAD_REQUEST)

        listing_template = None
        template_id = payload.get("listing_template")
        if template_id:
            try:
                listing_template = ListingTemplate.objects.get(pk=template_id, business=business)
            except (ListingTemplate.DoesNotExist, ValueError, TypeError):
                return Response({"error": "That listing template doesn't exist."},
                                status=status.HTTP_400_BAD_REQUEST)

        task = WorkerTask.objects.create(
            business=business,
            task_type=task_type,
            platform=platform,
            title=str(payload.get("title") or "").strip()[:200],
            source_link=str(payload.get("source_link") or "").strip(),
            instructions=str(payload.get("instructions") or "").strip(),
            suborder_no=str(payload.get("suborder_no") or "").strip()[:100],
            return_packet_id=str(payload.get("return_packet_id") or "").strip()[:150],
            created_by=request.user,
            reward_amount=reward,
            bonus_amount=bonus if task_type == WorkerTask.TYPE_RETURN_CLAIM else Decimal("0"),
            listing_defaults=payload.get("listing_defaults") or {},
            parent_sku=parent_sku,
            listing_template=listing_template,
        )
        task.assignees.set(assignees)
        return Response(WorkerTaskSerializer(task, context={"request": request}).data, status=status.HTTP_201_CREATED)

    qs = WorkerTask.objects.filter(business=business).select_related(
        "created_by", "reviewed_by", "business"
    ).prefetch_related("wallet_entries", "assignees", "listings")

    if not admin:
        qs = qs.filter(assignees=request.user)
    elif request.GET.get("assigned_to"):
        qs = qs.filter(assignees__id=request.GET["assigned_to"])

    platform = request.GET.get("platform", "").strip().upper()
    if platform:
        qs = qs.filter(platform=platform)

    wanted = request.GET.get("status", "").strip().upper()
    if wanted == "OPEN":
        qs = qs.filter(status__in=WorkerTask.OPEN_STATUSES)
    elif wanted:
        qs = qs.filter(status=wanted)

    task_type = request.GET.get("task_type", "").strip().upper()
    if task_type:
        qs = qs.filter(task_type=task_type)

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(title__icontains=search) |
            DQ(submitted_sku__icontains=search) |
            DQ(suborder_no__icontains=search) |
            DQ(submitted_reference__icontains=search) |
            DQ(return_packet_id__icontains=search)
        )

    rows = list(qs[:500])
    by_status = {
        r["status"]: r["n"]
        for r in qs.values("status").annotate(n=Count("id"))
    }

    # The wallet summary alongside the tasks, scoped the same way — a worker
    # sees their own balance, an admin sees the whole business's liability.
    ledger = WalletEntry.objects.filter(business=business)
    if not admin:
        ledger = ledger.filter(user=request.user)
    earned, settled, pending = _wallet_totals(ledger)

    return Response({
        "is_admin": admin,
        "total": len(rows),
        "results": WorkerTaskSerializer(rows, many=True, context={"request": request}).data,
        "stats": {
            "assigned":  by_status.get(WorkerTask.STATUS_ASSIGNED, 0),
            "submitted": by_status.get(WorkerTask.STATUS_SUBMITTED, 0),
            "approved":  by_status.get(WorkerTask.STATUS_APPROVED, 0),
            "rejected":  by_status.get(WorkerTask.STATUS_REJECTED, 0),
            "awaiting_bonus": qs.filter(
                task_type=WorkerTask.TYPE_RETURN_CLAIM,
                status=WorkerTask.STATUS_APPROVED,
                bonus_credited_at__isnull=True,
            ).exclude(bonus_amount=0).count(),
            "earned": earned,
            "settled": settled,
            "pending": pending,
        },
    })


@api_view(["GET", "PATCH", "DELETE"])
def worker_task_detail(request, business_id, pk):
    """Read one task; an admin may edit its brief or delete it before work starts."""
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    try:
        task = WorkerTask.objects.select_related(
            "created_by", "reviewed_by", "business"
        ).prefetch_related("assignees", "listings").get(pk=pk, business=business)
    except WorkerTask.DoesNotExist:
        return Response({"error": "Task not found."}, status=status.HTTP_404_NOT_FOUND)

    if not admin and not task.assignees.filter(pk=request.user.pk).exists():
        return Response({"error": "That task isn't yours."}, status=status.HTTP_403_FORBIDDEN)

    if request.method == "DELETE":
        if not admin:
            return Response({"error": "Only an admin can delete a task."},
                            status=status.HTTP_403_FORBIDDEN)
        # Deleting a paid task is allowed: the ledger survives it. WalletEntry
        # keeps the money with the worker and nulls its task link, so balances
        # and settlement history are unaffected — only the brief disappears.
        paid = float(task.wallet_entries.aggregate(t=Sum("amount"))["t"] or 0)
        task.delete()
        return Response({"deleted": True, "wallet_entries_kept": paid > 0, "amount_kept": paid})

    if request.method == "PATCH":
        if not admin:
            return Response({"error": "Only an admin can edit a task."},
                            status=status.HTTP_403_FORBIDDEN)
        editable = {"title", "source_link", "instructions", "suborder_no", "return_packet_id",
                    "reward_amount", "bonus_amount", "assignees", "platform", "is_paused",
                    "listing_defaults", "parent_sku_item_id", "listing_template"}
        payload = request.data if isinstance(request.data, dict) else {}
        unknown = set(payload) - editable
        if unknown:
            return Response({"error": f"Not editable: {', '.join(sorted(unknown))}"},
                            status=status.HTTP_400_BAD_REQUEST)

        for field in ("title", "source_link", "instructions", "suborder_no", "return_packet_id"):
            if field in payload:
                setattr(task, field, str(payload[field] or "").strip())
        for field in ("reward_amount", "bonus_amount"):
            if field in payload:
                value = safe_decimal(payload[field]) or Decimal("0")
                if value < 0:
                    return Response({"error": "Amounts can't be negative."},
                                    status=status.HTTP_400_BAD_REQUEST)
                setattr(task, field, value)
        if "listing_defaults" in payload:
            defaults = payload["listing_defaults"]
            if not isinstance(defaults, dict):
                return Response({"error": "listing_defaults must be an object."},
                                status=status.HTTP_400_BAD_REQUEST)
            task.listing_defaults = defaults
        if "platform" in payload:
            platform = str(payload["platform"] or "").strip().upper()
            if platform not in {c[0] for c in WorkerTask.PLATFORM_CHOICES}:
                return Response({"error": "Unknown platform."}, status=status.HTTP_400_BAD_REQUEST)
            task.platform = platform
        if "is_paused" in payload:
            paused = bool(payload["is_paused"])
            task.is_paused = paused
            task.paused_at = timezone.now() if paused else None
        if "parent_sku_item_id" in payload:
            parent_item_id = str(payload["parent_sku_item_id"] or "").strip()
            if not parent_item_id:
                task.parent_sku = None
            else:
                try:
                    task.parent_sku = ParentItemPrice.objects.get(business=business, item_id=parent_item_id)
                except ParentItemPrice.DoesNotExist:
                    return Response({"error": f"No parent SKU '{parent_item_id}' in this business."},
                                    status=status.HTTP_400_BAD_REQUEST)
        if "listing_template" in payload:
            template_id = payload["listing_template"]
            if not template_id:
                task.listing_template = None
            else:
                try:
                    task.listing_template = ListingTemplate.objects.get(pk=template_id, business=business)
                except (ListingTemplate.DoesNotExist, ValueError, TypeError):
                    return Response({"error": "That listing template doesn't exist."},
                                    status=status.HTTP_400_BAD_REQUEST)
        task.save()
        if "assignees" in payload:
            ids = payload["assignees"] if isinstance(payload["assignees"], list) else [payload["assignees"]]
            people = list(User.objects.filter(pk__in=[i for i in ids if i]))
            if not people:
                return Response({"error": "A task needs at least one person."},
                                status=status.HTTP_400_BAD_REQUEST)
            task.assignees.set(people)

    return Response(WorkerTaskSerializer(task, context={"request": request}).data)


@api_view(["POST"])
def worker_task_submit(request, business_id, pk):
    """
    The worker reporting the job done — the SKU they listed, or the claim they
    raised. Re-submitting a rejected task is allowed and puts it back in the
    review queue, because "fix it and send it again" is the normal path.
    """
    business = get_authorized_business(request, business_id)

    try:
        task = WorkerTask.objects.select_related("business").get(pk=pk, business=business)
    except WorkerTask.DoesNotExist:
        return Response({"error": "Task not found."}, status=status.HTTP_404_NOT_FOUND)

    if not task.assignees.filter(pk=request.user.pk).exists() and not _is_admin(request.user):
        return Response({"error": "That task isn't yours."}, status=status.HTTP_403_FORBIDDEN)
    if task.status == WorkerTask.STATUS_APPROVED:
        return Response({"error": "This task is already approved."},
                        status=status.HTTP_400_BAD_REQUEST)

    payload = request.data if isinstance(request.data, dict) else {}
    sku = str(payload.get("submitted_sku") or "").strip()[:300]
    reference = str(payload.get("submitted_reference") or "").strip()[:200]

    if task.task_type == WorkerTask.TYPE_LISTING and not sku:
        return Response({"error": "Enter the SKU id of the listing you created."},
                        status=status.HTTP_400_BAD_REQUEST)

    task.submitted_sku = sku
    task.submitted_reference = reference
    task.submitted_note = str(payload.get("submitted_note") or "").strip()
    # Either party may own this field, so a blank submission never clobbers a
    # value the admin already set — unlike submitted_reference, which is
    # always the worker's own and always overwrites.
    packet = str(payload.get("return_packet_id") or "").strip()[:150]
    if packet:
        task.return_packet_id = packet
    task.submitted_at = timezone.now()
    task.submitted_by = request.user
    task.status = WorkerTask.STATUS_SUBMITTED
    # A resubmission is a fresh ask, so the previous verdict shouldn't linger.
    task.review_comment = ""
    task.reviewed_by = None
    task.reviewed_at = None
    task.save()

    return Response(WorkerTaskSerializer(task, context={"request": request}).data)


@api_view(["POST"])
def worker_task_review(request, business_id, pk):
    """
    Approve or reject submitted work. Approving is what pays:

      LISTING       → the task's reward
      RETURN_CLAIM  → the raise fee now; the Meesho-approval bonus is released
                      later by the claim sheet (see _auto_resolve_return_claims)
                      — this is the fallback for a task whose sheet never
                      shows up; most claims now auto-resolve from the sheet
                      upload directly, without ever reaching this endpoint

    Rejecting pays nothing and records why. Money already credited is never
    clawed back automatically — use a manual adjustment, so a reversal is always
    a deliberate, attributable act.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can review work."},
                        status=status.HTTP_403_FORBIDDEN)

    try:
        task = WorkerTask.objects.select_related("business").get(pk=pk, business=business)
    except WorkerTask.DoesNotExist:
        return Response({"error": "Task not found."}, status=status.HTTP_404_NOT_FOUND)

    payload = request.data if isinstance(request.data, dict) else {}
    decision = str(payload.get("decision") or "").strip().upper()
    if decision not in ("APPROVE", "REJECT"):
        return Response({"error": "decision must be APPROVE or REJECT."},
                        status=status.HTTP_400_BAD_REQUEST)

    now = timezone.now()
    task.review_comment = str(payload.get("comment") or "").strip()
    task.reviewed_by = request.user
    task.reviewed_at = now
    credited = None

    if decision == "REJECT":
        task.status = WorkerTask.STATUS_REJECTED
        task.save()
        return Response({"task": WorkerTaskSerializer(task, context={"request": request}).data, "credited": None})

    task.status = WorkerTask.STATUS_APPROVED
    # Listing pay happens per SKU (see task_listing_review); only claim work is
    # paid at the task level, and it goes to whoever submitted it.
    if task.task_type == WorkerTask.TYPE_RETURN_CLAIM and task.reward_credited_at is None:
        earner = task.submitted_by or task.assignees.first()
        entry = _credit(task, WalletEntry.KIND_CLAIM_RAISED, task.reward_amount,
                        request.user, earner,
                        note=task.title or task.suborder_no) if earner else None
        if entry:
            task.reward_credited_at = now
            credited = float(entry.amount)
    task.save()

    return Response({
        "task": WorkerTaskSerializer(task, context={"request": request}).data,
        "credited": credited,
        "awaiting_bonus": task.awaiting_bonus,
    })


def _auto_resolve_return_claims(business, user=None):
    """
    Runs after every claim-ticket sheet import — the only thing that can
    tell us what Meesho actually decided. Two passes, both keyed on
    sub-order and each idempotent on its own `*_credited_at` guard:

    1. A claim task still SUBMITTED (nobody has manually reviewed it) whose
       sub-order now has a decided ticket (Approved or Rejected) is
       auto-approved and paid the base reward either way — raising the
       claim correctly is the worker's job; Meesho's decision on the claim
       itself isn't. Manual admin approve/reject (worker_task_review)
       stays as the fallback for a task whose ticket never shows up.
    2. Whichever way a task got to APPROVED (this auto-step or a manual
       click), if its ticket reads Approved it also gets the bonus on top
       — this is the bonus release that already existed before this
       function grew step 1; now both happen from one sheet upload instead
       of needing an admin click in between.
    """
    now = timezone.now()

    # ── Step 1: auto-approve anything still awaiting review ──────────────
    submitted = list(WorkerTask.objects.filter(
        business=business, task_type=WorkerTask.TYPE_RETURN_CLAIM,
        status=WorkerTask.STATUS_SUBMITTED,
    ).exclude(suborder_no="").select_related("submitted_by"))

    auto_resolved = 0
    if submitted:
        subs = [t.suborder_no for t in submitted]
        # Model default ordering is (-created_at_meesho, -uploaded_at), so the
        # first ticket seen per sub-order here is the most recent one.
        tickets_by_sub = {}
        for ticket in ClaimTicket.objects.filter(
            business=business, suborder_no__in=subs,
            ticket_status__in=[ClaimTicket.STATUS_APPROVED, ClaimTicket.STATUS_REJECTED],
        ):
            tickets_by_sub.setdefault(ticket.suborder_no, ticket)

        for task in submitted:
            ticket = tickets_by_sub.get(task.suborder_no)
            if ticket is None:
                continue
            earner = task.submitted_by or task.assignees.first()
            if earner is None:
                continue
            task.status = WorkerTask.STATUS_APPROVED
            task.reviewed_by = user
            task.reviewed_at = now
            task.review_comment = (
                "Auto-approved — Meesho approved the claim."
                if ticket.ticket_status == ClaimTicket.STATUS_APPROVED else
                "Auto-approved — claim raised correctly; Meesho rejected the claim itself, base fee still paid."
            )
            if task.reward_credited_at is None:
                entry = _credit(task, WalletEntry.KIND_CLAIM_RAISED, task.reward_amount, user, earner,
                                note=task.title or task.suborder_no)
                if entry:
                    task.reward_credited_at = now
            task.save()
            auto_resolved += 1

    # ── Step 2: bonus on top for anything Approved (just now, or already,
    #    by a manual click) whose ticket says Meesho approved it. ─────────
    pending_bonus = WorkerTask.objects.filter(
        business=business, task_type=WorkerTask.TYPE_RETURN_CLAIM,
        status=WorkerTask.STATUS_APPROVED, bonus_credited_at__isnull=True,
    ).exclude(bonus_amount=0).exclude(suborder_no="")

    bonus_count, bonus_total = 0, Decimal("0")
    if pending_bonus:
        approved_subs = set(
            ClaimTicket.objects.filter(
                business=business, ticket_status=ClaimTicket.STATUS_APPROVED,
                suborder_no__in=[t.suborder_no for t in pending_bonus],
            ).values_list("suborder_no", flat=True)
        )
        for task in pending_bonus:
            if task.suborder_no not in approved_subs:
                continue
            earner = task.submitted_by or task.assignees.first()
            if earner is None:
                continue
            entry = _credit(task, WalletEntry.KIND_CLAIM_BONUS, task.bonus_amount, user, earner,
                            note=f"Meesho approved claim for {task.suborder_no}")
            if entry:
                task.bonus_credited_at = now
                task.save(update_fields=["bonus_credited_at", "updated_at"])
                bonus_count += 1
                bonus_total += entry.amount

    return {"auto_resolved": auto_resolved, "bonus_count": bonus_count, "bonus_total": float(bonus_total)}


@api_view(["GET"])
def wallet_summary(request, business_id):
    """
    Balances. An admin gets one row per worker plus the ledger; a worker gets
    only their own, because a wallet is nobody else's business.
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    entries = WalletEntry.objects.filter(business=business).select_related(
        "user", "task", "business"
    )
    if not admin:
        entries = entries.filter(user=request.user)

    per_user = []
    grouped = entries.values("user_id", "user__username").annotate(
        earned=Sum("amount"), n=Count("id"),
    ).order_by("user__username")
    for row in grouped:
        user_entries = entries.filter(user_id=row["user_id"])
        earned, settled, pending = _wallet_totals(user_entries)
        per_user.append({
            "user_id": row["user_id"],
            "username": row["user__username"],
            "entries": row["n"],
            "earned": earned,
            "settled": settled,
            "pending": pending,
        })

    earned, settled, pending = _wallet_totals(entries)
    return Response({
        "is_admin": admin,
        "totals": {"earned": earned, "settled": settled, "pending": pending},
        "per_user": per_user,
        "entries": WalletEntrySerializer(entries[:300], many=True).data,
        "settlements": WalletSettlementSerializer(
            WalletSettlement.objects.filter(business=business).select_related("user", "created_by")[:100]
            if admin else
            WalletSettlement.objects.filter(business=business, user=request.user).select_related("user", "created_by")[:100],
            many=True,
        ).data,
    })


@api_view(["POST"])
def wallet_settle(request, business_id):
    """
    Record a payout: stamps this worker's unsettled entries as covered.

    The amount is computed from the entries rather than taken from the client —
    paying against a number the browser supplied would let a stale page settle
    the wrong balance.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can settle payments."},
                        status=status.HTTP_403_FORBIDDEN)

    payload = request.data if isinstance(request.data, dict) else {}
    try:
        worker = User.objects.get(pk=payload.get("user_id"))
    except (User.DoesNotExist, ValueError, TypeError):
        return Response({"error": "Pick a worker to settle."},
                        status=status.HTTP_400_BAD_REQUEST)

    with transaction.atomic():
        outstanding = (
            WalletEntry.objects
            .select_for_update()
            .filter(business=business, user=worker, settlement__isnull=True)
        )
        total = outstanding.aggregate(t=Sum("amount"))["t"] or Decimal("0")
        if total <= 0:
            return Response({"error": "Nothing outstanding for that worker."},
                            status=status.HTTP_400_BAD_REQUEST)

        settlement = WalletSettlement.objects.create(
            business=business,
            user=worker,
            amount=total,
            paid_on=_parse_day(payload.get("paid_on")) or timezone.localdate(),
            method=str(payload.get("method") or "").strip()[:60],
            reference=str(payload.get("reference") or "").strip()[:150],
            note=str(payload.get("note") or "").strip(),
            created_by=request.user,
        )
        covered = outstanding.update(settlement=settlement)

    return Response({
        "settlement": WalletSettlementSerializer(settlement).data,
        "entries_covered": covered,
    })


@api_view(["POST"])
def wallet_adjust(request, business_id):
    """
    A manual ledger line — a bonus, a correction, or a clawback (negative).

    Exists so that fixing a mistake is a recorded event with a reason, rather
    than someone editing a balance.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can adjust a wallet."},
                        status=status.HTTP_403_FORBIDDEN)

    payload = request.data if isinstance(request.data, dict) else {}
    try:
        worker = User.objects.get(pk=payload.get("user_id"))
    except (User.DoesNotExist, ValueError, TypeError):
        return Response({"error": "Pick a worker."}, status=status.HTTP_400_BAD_REQUEST)

    amount = safe_decimal(payload.get("amount"))
    if amount is None or amount == 0:
        return Response({"error": "Enter a non-zero amount."},
                        status=status.HTTP_400_BAD_REQUEST)
    note = str(payload.get("note") or "").strip()
    if not note:
        return Response({"error": "Say why — an unexplained adjustment is worse than none."},
                        status=status.HTTP_400_BAD_REQUEST)

    entry = WalletEntry.objects.create(
        business=business, user=worker, kind=WalletEntry.KIND_ADJUSTMENT,
        amount=amount, note=note, created_by=request.user,
    )
    return Response(WalletEntrySerializer(entry).data, status=status.HTTP_201_CREATED)


# India's GST slabs. Fixed by law rather than by us, so they are a closed list —
# a free-text tax field is how you end up with 5.5% on an invoice.
GST_SLABS = ["0", "0.25", "3", "5", "12", "18", "28"]

_LISTING_WRITABLE = {
    "sku_id", "listing_price", "wrong_defective_price", "mrp",
    "min_settlement_amount", "sku_prefix", "hsn_code", "tax_percent", "notes",
}

# What a worker is allowed to send. Prices, HSN, tax and the required prefix are
# decided by the admin on the task and inherited by every SKU — a worker typing
# their own price would make the catalogue unreliable, and these are commercial
# decisions rather than data entry. Enforced here, not merely hidden in the UI.
_LISTING_WORKER_WRITABLE = {"sku_id", "notes"}
_LISTING_MONEY = {"listing_price", "wrong_defective_price", "mrp", "min_settlement_amount"}


@api_view(["GET"])
def listing_reference(request, business_id):
    """
    The dropdown data for a listing form: GST slabs, and the HSN codes this
    business actually uses with the rate it has actually charged against each.

    Derived from your own GST filings rather than a bundled HSN table: a generic
    list would be thousands of irrelevant codes, and any rate in it would be our
    guess. What you have invoiced is the honest answer for what you sell.
    """
    business = get_authorized_business(request, business_id)

    # The tax lines carry both the HSN and the rate charged, so the suggestion
    # is simply the rate this business has most often filed under that code.
    tally = {}
    for hsn, rate in (
        GstTransaction.objects.filter(business=business).exclude(hsn_code="")
        .values_list("hsn_code", "gst_rate")
    ):
        bucket = tally.setdefault(hsn, {"count": 0, "rates": {}})
        bucket["count"] += 1
        if rate is not None:
            key = str(int(rate)) if rate == int(rate) else str(rate)
            bucket["rates"][key] = bucket["rates"].get(key, 0) + 1

    # Codes that appear on invoices but never on a tax line still belong in the
    # dropdown — they're things this business genuinely sells.
    for hsn in (
        GstInvoiceDetail.objects.filter(business=business).exclude(hsn="")
        .values_list("hsn", flat=True).distinct()
    ):
        tally.setdefault(hsn, {"count": 0, "rates": {}})

    hsn_codes = []
    for hsn, info in sorted(tally.items(), key=lambda kv: -kv[1]["count"]):
        common = max(info["rates"].items(), key=lambda kv: kv[1])[0] if info["rates"] else None
        hsn_codes.append({"hsn": hsn, "used": info["count"], "suggested_tax_percent": common})

    return Response({
        "gst_slabs": GST_SLABS,
        "hsn_codes": hsn_codes,
        "platforms": [{"value": v, "label": l} for v, l in WorkerTask.PLATFORM_CHOICES],
    })


@api_view(["GET", "PATCH", "DELETE"])
def task_listing_detail(request, business_id, pk):
    """Edit or remove one SKU. A paused task, or an approved listing, is frozen."""
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    try:
        listing = TaskListing.objects.select_related("task", "created_by", "reviewed_by").get(
            pk=pk, business=business
        )
    except TaskListing.DoesNotExist:
        return Response({"error": "Listing not found."}, status=status.HTTP_404_NOT_FOUND)

    mine = listing.created_by_id == request.user.pk
    if not admin and not mine:
        return Response({"error": "That listing isn't yours."}, status=status.HTTP_403_FORBIDDEN)

    if request.method == "GET":
        return Response(TaskListingSerializer(listing, context={"request": request}).data)

    frozen = listing.task.is_paused or listing.status == TaskListing.STATUS_APPROVED
    if frozen and not admin:
        reason = ("This task is paused — its listings are read-only."
                  if listing.task.is_paused else "This listing is approved and can't be changed.")
        return Response({"error": reason}, status=status.HTTP_400_BAD_REQUEST)

    if request.method == "DELETE":
        if listing.wallet_entries.exists():
            return Response({"error": "This listing has already been paid for."},
                            status=status.HTTP_400_BAD_REQUEST)
        listing.delete()
        return Response({"deleted": True})

    payload = request.data if isinstance(request.data, dict) else {}
    allowed = _LISTING_WRITABLE if admin else _LISTING_WORKER_WRITABLE
    unknown = set(payload) - allowed
    if unknown:
        return Response(
            {"error": ("Those details are set by the admin on the task: "
                       if not admin else "Not editable: ") + ", ".join(sorted(unknown))},
            status=status.HTTP_403_FORBIDDEN if not admin else status.HTTP_400_BAD_REQUEST,
        )

    if "sku_id" in payload:
        new_sku = str(payload["sku_id"] or "").strip()[:300]
        if not new_sku:
            return Response({"error": "SKU id can't be empty."}, status=status.HTTP_400_BAD_REQUEST)
        if TaskListing.objects.filter(business=business, sku_id__iexact=new_sku).exclude(pk=listing.pk).exists():
            return Response({"error": f"SKU '{new_sku}' is already listed."},
                            status=status.HTTP_409_CONFLICT)
        listing.sku_id = new_sku

    for key in _LISTING_WRITABLE - {"sku_id"}:
        if key not in payload:
            continue
        if key in _LISTING_MONEY or key == "tax_percent":
            setattr(listing, key, safe_decimal(payload[key]))
        else:
            setattr(listing, key, str(payload[key] or "").strip())

    # An edit is a fresh ask, so a previous rejection shouldn't stand.
    if listing.status == TaskListing.STATUS_REJECTED:
        listing.status = TaskListing.STATUS_PENDING
        listing.review_comment = ""
    listing.save()
    return Response(TaskListingSerializer(listing, context={"request": request}).data)


@api_view(["POST"])
def task_listing_review(request, business_id, pk):
    """
    Approve or reject one SKU. Approving is what pays, at the task's rate,
    frozen onto the listing so a later rate change can't rewrite history.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can review listings."},
                        status=status.HTTP_403_FORBIDDEN)

    try:
        listing = TaskListing.objects.select_related("task", "created_by").get(
            pk=pk, business=business
        )
    except TaskListing.DoesNotExist:
        return Response({"error": "Listing not found."}, status=status.HTTP_404_NOT_FOUND)

    payload = request.data if isinstance(request.data, dict) else {}
    decision = str(payload.get("decision") or "").strip().upper()
    if decision not in ("APPROVE", "REJECT"):
        return Response({"error": "decision must be APPROVE or REJECT."},
                        status=status.HTTP_400_BAD_REQUEST)
    comment = str(payload.get("comment") or "").strip()

    if decision == "REJECT":
        _reject_listing(listing=listing, reviewer=request.user, comment=comment)
        return Response({"listing": TaskListingSerializer(listing, context={"request": request}).data, "credited": None})

    catalog_created, parent_linked, credited = _approve_listing(
        business=business, listing=listing, reviewer=request.user, comment=comment,
    )

    return Response({
        "listing": TaskListingSerializer(listing, context={"request": request}).data,
        "credited": credited,
        "catalog_sku_created": catalog_created,
        "parent_linked": parent_linked,
    })


@api_view(["GET", "PUT"])
def platform_rates(request, business_id):
    """
    The standing rate per platform, and optionally a per-worker override on top
    of it (see PlatformRate.user). Read by everyone (a worker should be able to
    see what work is worth, including their own override); only an admin can
    change it, and only an admin can see someone else's override.
    """
    business = get_authorized_business(request, business_id)
    admin = _is_admin(request.user)

    if request.method == "PUT":
        if not admin:
            return Response({"error": "Only an admin can set rates."},
                            status=status.HTTP_403_FORBIDDEN)
        rows = request.data.get("rates") if isinstance(request.data, dict) else None
        if not isinstance(rows, list):
            return Response({"error": "Send a list of rates."}, status=status.HTTP_400_BAD_REQUEST)

        for row in rows:
            platform = str(row.get("platform") or "").strip().upper()
            task_type = str(row.get("task_type") or WorkerTask.TYPE_LISTING).strip().upper()
            if platform not in {c[0] for c in WorkerTask.PLATFORM_CHOICES}:
                continue
            # A row without a user is the business default; one with a user_id
            # is that specific person's override, checked first when a task is
            # created for them (see _resolve_rate).
            user = None
            raw_user_id = row.get("user_id")
            if raw_user_id:
                user = User.objects.filter(pk=raw_user_id, memberships__business=business).first()
                if user is None:
                    return Response({"error": f"No such worker (id {raw_user_id}) in this business."},
                                    status=status.HTTP_400_BAD_REQUEST)
            reward = safe_decimal(row.get("reward_amount")) or Decimal("0")
            bonus = safe_decimal(row.get("bonus_amount")) or Decimal("0")
            if reward < 0 or bonus < 0:
                return Response({"error": "Rates can't be negative."},
                                status=status.HTTP_400_BAD_REQUEST)
            PlatformRate.objects.update_or_create(
                business=business, platform=platform, task_type=task_type, user=user,
                defaults={"reward_amount": reward, "bonus_amount": bonus,
                          "updated_by": request.user},
            )

    rates = PlatformRate.objects.filter(business=business).select_related("updated_by", "user")
    if not admin:
        # A worker sees the business rate and their own override, never
        # anyone else's — same boundary as the wallet and the task roster.
        rates = rates.filter(DQ(user__isnull=True) | DQ(user=request.user))
    return Response({
        "results": PlatformRateSerializer(rates, many=True).data,
        "platforms": [{"value": v, "label": l} for v, l in WorkerTask.PLATFORM_CHOICES],
        "task_types": [{"value": v, "label": l} for v, l in WorkerTask.TYPE_CHOICES],
    })


@api_view(["GET", "POST"])
def task_documents(request, business_id):
    """The how-to list. Everyone reads it; an admin maintains it."""
    business = get_authorized_business(request, business_id)

    if request.method == "POST":
        if not _is_admin(request.user):
            return Response({"error": "Only an admin can add documents."},
                            status=status.HTTP_403_FORBIDDEN)
        payload = request.data if isinstance(request.data, dict) else {}
        title = str(payload.get("title") or "").strip()[:200]
        if not title:
            return Response({"error": "Give the document a title."},
                            status=status.HTTP_400_BAD_REQUEST)
        doc = TaskDocument.objects.create(
            business=business,
            title=title,
            url=str(payload.get("url") or "").strip(),
            description=str(payload.get("description") or "").strip(),
            platform=str(payload.get("platform") or "").strip().upper()[:20],
            sort_order=int(payload.get("sort_order") or 0),
            created_by=request.user,
        )
        return Response(TaskDocumentSerializer(doc).data, status=status.HTTP_201_CREATED)

    docs = TaskDocument.objects.filter(business=business).select_related("created_by")
    return Response({"results": TaskDocumentSerializer(docs, many=True).data})


@api_view(["PATCH", "DELETE"])
def task_document_detail(request, business_id, pk):
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can change documents."},
                        status=status.HTTP_403_FORBIDDEN)
    try:
        doc = TaskDocument.objects.get(pk=pk, business=business)
    except TaskDocument.DoesNotExist:
        return Response({"error": "Document not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "DELETE":
        doc.delete()
        return Response({"deleted": True})

    payload = request.data if isinstance(request.data, dict) else {}
    for field in ("title", "url", "description", "platform"):
        if field in payload:
            setattr(doc, field, str(payload[field] or "").strip())
    if "sort_order" in payload:
        doc.sort_order = int(payload["sort_order"] or 0)
    doc.save()
    return Response(TaskDocumentSerializer(doc).data)


@api_view(["GET"])
def worker_list(request, business_id):
    """Who tasks can be assigned to — members of this business, admins aside."""
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"results": []})

    users = User.objects.filter(
        memberships__business=business
    ).distinct().order_by("username")
    return Response({"results": [
        {"id": u.pk, "username": u.username, "role": u.role} for u in users
    ]})


# ══════════════════════════════════════════════════════════════════════════════
# Claim tickets — the Meesho supplier-panel ticket export
# ══════════════════════════════════════════════════════════════════════════════

_CLAIM_COL_MAP = {
    "s no":              "s_no",
    "sno":               "s_no",
    "product name":      "product_name",
    "sku":               "sku",
    "variation":         "variation",
    "qty":               "qty",
    "meesho pid":        "meesho_pid",
    "order number":      "order_no",
    "suborder number":   "suborder_no",
    "sub order number":  "suborder_no",
    "ticket id":         "ticket_id",
    "ticket status":     "ticket_status",
    "created date":      "created_date",
    "issue":             "issue",
    "last update":       "last_update",
    "reopen validity":   "reopen_validity",
    "cpp flag":          "cpp_flag",
}

# Money in the prose: "Rs 511.56", "Rs. 356.26", "Rs 1,024.50".
_CLAIM_AMOUNT_RE = re.compile(r"Rs\.?\s*([\d,]+(?:\.\d+)?)", re.IGNORECASE)
_CLAIM_TXN_RE = re.compile(r"transaction\s*id\s*[:\-]?\s*([A-Za-z0-9._/-]+)", re.IGNORECASE)
# "was done on 05 Aug 2026" / "has been scheduled on 2026-07-15"
_CLAIM_PAID_ON_RE = re.compile(r"was\s+done\s+on\s+([0-9]{1,2}\s+\w+\s+[0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})", re.IGNORECASE)
_CLAIM_SCHED_ON_RE = re.compile(r"scheduled\s+on\s+([0-9]{1,2}\s+\w+\s+[0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})", re.IGNORECASE)

_CLAIM_STATUS_MAP = {
    "open": ClaimTicket.STATUS_OPEN,
    "approved": ClaimTicket.STATUS_APPROVED,
    "rejected": ClaimTicket.STATUS_REJECTED,
}

# A ticket outcome maps onto the claim state we track per return, so uploading
# the sheet moves the return's claim forward without anyone retyping it.
_TICKET_TO_CLAIM_STATUS = {
    ClaimTicket.STATUS_OPEN:     ReturnDelivery.CLAIM_RAISED,
    ClaimTicket.STATUS_APPROVED: ReturnDelivery.CLAIM_APPROVED,
    ClaimTicket.STATUS_REJECTED: ReturnDelivery.CLAIM_REJECTED,
}


def _parse_claim_outcome(last_update):
    """
    (claim_amount, transaction_id, settled_on, payment_state) out of the prose.

    Only the *paid* wording yields a transaction id, so the presence of one is
    what distinguishes money that moved from money that is merely promised —
    which is the distinction that matters when reconciling against a bank
    statement.
    """
    text = strip_html(last_update)
    if not text:
        return None, "", None, ClaimTicket.PAY_NONE

    amount = None
    m = _CLAIM_AMOUNT_RE.search(text)
    if m:
        amount = safe_decimal(m.group(1).replace(",", ""))

    txn = ""
    m = _CLAIM_TXN_RE.search(text)
    if m:
        txn = m.group(1).strip().rstrip(".")

    settled_on, state = None, ClaimTicket.PAY_NONE
    m = _CLAIM_PAID_ON_RE.search(text)
    if m:
        settled_on, state = safe_date(m.group(1)), ClaimTicket.PAY_PAID
    else:
        m = _CLAIM_SCHED_ON_RE.search(text)
        if m:
            settled_on, state = safe_date(m.group(1)), ClaimTicket.PAY_SCHEDULED
    # A transaction id with no parseable date still means it was paid.
    if state == ClaimTicket.PAY_NONE and txn:
        state = ClaimTicket.PAY_PAID

    return amount, txn, settled_on, state


def _find_claim_header_row(lines):
    for idx, line in enumerate(lines[:60]):
        low = line.lower()
        if "ticket id" in low and "ticket status" in low:
            return idx
    return None


def _read_claim_sheet(file):
    """Parse the uploaded ticket export into a DataFrame with mapped columns."""
    name = (file.name or "").lower()

    if name.endswith((".xlsx", ".xls")):
        file.seek(0)
        raw = pd.read_excel(file, header=None, dtype=str)
        header_idx = None
        for idx, row in raw.iterrows():
            joined = " ".join(str(c).lower() for c in row.tolist() if c is not None)
            if "ticket id" in joined and "ticket status" in joined:
                header_idx = idx
                break
        if header_idx is None:
            raise ValueError("Could not find the header row (expected 'Ticket ID' and 'Ticket Status').")
        df = raw.iloc[header_idx + 1:].copy()
        df.columns = [str(c) for c in raw.iloc[header_idx].tolist()]
    else:
        blob = file.read()
        text = None
        for encoding in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
            try:
                text = blob.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            text = blob.decode("utf-8", errors="replace")

        lines = text.splitlines()
        header_idx = _find_claim_header_row(lines)
        if header_idx is None:
            raise ValueError("Could not find the header row (expected 'Ticket ID' and 'Ticket Status').")
        # The Last Update column contains embedded newlines inside quotes, so the
        # whole remaining text is handed to the CSV parser rather than split by
        # line — splitting would tear those cells apart.
        df = pd.read_csv(io.StringIO("\n".join(lines[header_idx:])), dtype=str)

    df.columns = [str(c).strip().lower() for c in df.columns]
    df.rename(columns=_CLAIM_COL_MAP, inplace=True)
    return df


def _link_ticket_to_return(business, ticket, apply_status=True):
    """
    Attach a ticket to its return and, optionally, move the return's claim state.

    A sub-order can have more than one ReturnDelivery row (a second return leg
    travels back on a different AWB), so the most recent is chosen — that is the
    leg a freshly-raised ticket refers to.

    Claim notes are never touched: they are hand-written at the desk and the
    sheet has no business overwriting them.
    """
    if not ticket.suborder_no:
        return False

    ret = (
        ReturnDelivery.objects.filter(business=business, suborder_no=ticket.suborder_no)
        .order_by("-delivered_date", "-uploaded_at")
        .first()
    )
    if ret is None:
        return False

    ticket.linked_return = ret

    if not apply_status:
        return True

    new_claim = _TICKET_TO_CLAIM_STATUS.get(ticket.ticket_status)
    fields = []
    if new_claim and ret.claim_status != new_claim:
        ret.claim_status = new_claim
        fields.append("claim_status")
        if not ret.claim_marked_at:
            ret.claim_marked_at = ticket.created_at_meesho or timezone.now()
            fields.append("claim_marked_at")
        # The ticket existing at all means the claim was raised on Meesho.
        if not ret.claim_raised_at:
            ret.claim_raised_at = ticket.created_at_meesho or timezone.now()
            fields.append("claim_raised_at")

    # The sheet is authoritative on money and on the ticket reference.
    if ticket.claim_amount is not None and ret.claim_amount != ticket.claim_amount:
        ret.claim_amount = ticket.claim_amount
        fields.append("claim_amount")
    if ticket.ticket_id and ret.claim_reference != ticket.ticket_id:
        ret.claim_reference = ticket.ticket_id
        fields.append("claim_reference")

    if fields:
        ret.save(update_fields=fields + ["updated_at"])
    return True


def _claim_stats(business):
    """Claim workload and money, counted in the database."""
    base = ClaimTicket.objects.filter(business=business)
    today = timezone.localdate()

    by_status = {
        r["ticket_status"]: r["n"]
        for r in base.values("ticket_status").annotate(n=Count("id"))
    }

    def money(**flt):
        return float(base.filter(**flt).aggregate(t=Sum("claim_amount"))["t"] or 0)

    approved = base.filter(ticket_status=ClaimTicket.STATUS_APPROVED)
    return {
        "total":    base.count(),
        "open":     by_status.get(ClaimTicket.STATUS_OPEN, 0),
        "approved": by_status.get(ClaimTicket.STATUS_APPROVED, 0),
        "rejected": by_status.get(ClaimTicket.STATUS_REJECTED, 0),

        "amount_approved":  money(ticket_status=ClaimTicket.STATUS_APPROVED),
        "amount_paid":      money(payment_state=ClaimTicket.PAY_PAID),
        "amount_scheduled": money(payment_state=ClaimTicket.PAY_SCHEDULED),

        "paid_count":      approved.filter(payment_state=ClaimTicket.PAY_PAID).count(),
        "scheduled_count": approved.filter(payment_state=ClaimTicket.PAY_SCHEDULED).count(),

        # Rejections you can still argue, and the ones whose window has closed.
        "reopenable": base.filter(
            ticket_status=ClaimTicket.STATUS_REJECTED, reopen_validity__gte=today
        ).count(),
        "reopen_expired": base.filter(
            ticket_status=ClaimTicket.STATUS_REJECTED, reopen_validity__lt=today
        ).count(),

        # Tickets we can't tie to a return — almost always a missing returns export.
        "unlinked": base.filter(linked_return__isnull=True).count(),
    }


@api_view(["POST"])
@parser_classes([MultiPartParser])
def claim_tickets_upload(request, business_id):
    """
    Upload the Meesho supplier-panel ticket export (CSV or Excel).

    Keyed on ticket id, so re-uploading an overlapping date range updates rows
    instead of duplicating them. Each ticket is then linked to its return and the
    return's claim status is moved to match — which is the point of the upload.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    try:
        df = _read_claim_sheet(file)
    except Exception as exc:
        return Response({"error": f"Could not read file: {exc}"}, status=status.HTTP_400_BAD_REQUEST)

    if "ticket_id" not in df.columns:
        return Response({"error": "Missing required column: Ticket ID"},
                        status=status.HTTP_400_BAD_REQUEST)

    created = updated = skipped = linked = stale = 0
    seen = set()

    with transaction.atomic():
        for _, row in df.iterrows():
            ticket_id = _return_text(row.get("ticket_id"))
            if not ticket_id:
                skipped += 1
                continue
            if ticket_id in seen:
                skipped += 1          # listed twice in one file — keep the first
                continue
            seen.add(ticket_id)

            raw_status = _return_text(row.get("ticket_status"))
            status_key = _CLAIM_STATUS_MAP.get(raw_status.strip().lower(), ClaimTicket.STATUS_OTHER)
            last_update = _return_text(row.get("last_update"), blank_as_empty=False)
            amount, txn, settled_on, pay_state = _parse_claim_outcome(last_update)

            qty_raw = _return_text(row.get("qty"))
            try:
                qty = int(float(qty_raw)) if qty_raw else None
            except ValueError:
                qty = None

            payload = {
                "suborder_no":       _return_text(row.get("suborder_no")),
                "order_no":          _return_text(row.get("order_no")),
                "product_name":      _return_text(row.get("product_name")),
                "sku":               _return_text(row.get("sku")),
                "variation":         _return_text(row.get("variation")),
                "meesho_pid":        _return_text(row.get("meesho_pid")),
                "qty":               qty,
                "ticket_status":     status_key,
                "ticket_status_raw": raw_status[:60],
                "issue":             _return_text(row.get("issue"))[:255],
                "created_at_meesho": safe_datetime(row.get("created_date")),
                "last_update":       last_update or "",
                "reopen_validity":   safe_date(_return_text(row.get("reopen_validity")) or None),
                "cpp_flag":          _return_text(row.get("cpp_flag"))[:40],
                "claim_amount":      amount,
                "transaction_id":    txn[:80],
                "settled_on":        settled_on,
                "payment_state":     pay_state,
            }

            existing = ClaimTicket.objects.filter(
                business=business, ticket_id=ticket_id
            ).first()

            # Guard against an older export reverting a decided ticket.
            #
            # The panel exports carry no "last modified" column, so two files
            # covering overlapping ranges are indistinguishable by content — yet
            # they disagree: in the real exports, 21 tickets read Open in the
            # older file and Approved/Rejected in the newer one, never the
            # reverse. Uploading the older file second would therefore throw away
            # the outcome *and* its amount, and drag the linked return's claim
            # status back to "raised". A decision is not something a stale sheet
            # gets to undo, so keep it and report the row as stale instead.
            if (
                existing
                and existing.ticket_status in (ClaimTicket.STATUS_APPROVED, ClaimTicket.STATUS_REJECTED)
                and status_key == ClaimTicket.STATUS_OPEN
            ):
                stale += 1
                continue

            ticket, was_created = ClaimTicket.objects.update_or_create(
                business=business, ticket_id=ticket_id, defaults=payload,
            )
            created += 1 if was_created else 0
            updated += 0 if was_created else 1

            if _link_ticket_to_return(business, ticket):
                linked += 1
                ticket.save(update_fields=["linked_return", "updated_at"])

    # An imported ticket reading Approved/Rejected is the only signal we ever
    # get of what Meesho decided, so this is the moment a still-submitted
    # claim task gets auto-approved (paid either way) and any now-Approved
    # task's bonus gets released — see _auto_resolve_return_claims.
    resolution = _auto_resolve_return_claims(business, request.user)

    return Response({
        "success": True,
        "created": created,
        "updated": updated,
        "skipped": skipped,
        # Rows an older export would have reverted — kept as-is on purpose.
        "stale_kept": stale,
        "linked": linked,
        "unlinked": created + updated - linked,
        "claims_auto_resolved": resolution["auto_resolved"],
        "bonuses_released": resolution["bonus_count"],
        "bonus_total": resolution["bonus_total"],
        "stats": _claim_stats(business),
    })


@api_view(["POST"])
def claim_tickets_relink(request, business_id):
    """
    Re-run linking for tickets that never found a return.

    Needed because the two exports arrive independently: tickets uploaded before
    the matching returns sheet have nothing to attach to, and only a later pass
    can join them up.
    """
    business = get_authorized_business(request, business_id)

    qs = ClaimTicket.objects.filter(business=business, linked_return__isnull=True)
    if request.data.get("all"):
        qs = ClaimTicket.objects.filter(business=business)

    linked = 0
    for ticket in qs:
        if _link_ticket_to_return(business, ticket):
            ticket.save(update_fields=["linked_return", "updated_at"])
            linked += 1

    return Response({"checked": qs.count(), "linked": linked, "stats": _claim_stats(business)})


@api_view(["GET"])
def claim_tickets_list(request, business_id):
    """
    Paginated claim tickets.

      q           — ticket id / sub-order / order no / SKU / issue
      ticket_status — OPEN | APPROVED | REJECTED, or REOPENABLE for arguable rejections
      payment     — PAID | SCHEDULED | NONE
      issue       — exact issue text
      linked      — "no" for tickets with no matching return
      date_from / date_to — on the ticket's created date
      page, page_size
    """
    business = get_authorized_business(request, business_id)

    qs = ClaimTicket.objects.filter(business=business).select_related("linked_return")

    date_from = _parse_day(request.GET.get("date_from"))
    date_to   = _parse_day(request.GET.get("date_to"))
    if date_from:
        qs = qs.filter(created_at_meesho__gte=_local_day_start(date_from))
    if date_to:
        qs = qs.filter(created_at_meesho__lt=_local_day_start(date_to + timedelta(days=1)))

    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(
            DQ(ticket_id__icontains=search) |
            DQ(suborder_no__icontains=search) |
            DQ(order_no__icontains=search) |
            DQ(sku__icontains=search) |
            DQ(issue__icontains=search) |
            DQ(transaction_id__icontains=search)
        )

    wanted = request.GET.get("ticket_status", "").strip().upper()
    if wanted == "REOPENABLE":
        qs = qs.filter(ticket_status=ClaimTicket.STATUS_REJECTED,
                       reopen_validity__gte=timezone.localdate())
    elif wanted:
        qs = qs.filter(ticket_status=wanted)

    payment = request.GET.get("payment", "").strip().upper()
    if payment in {c[0] for c in ClaimTicket.PAYMENT_STATE_CHOICES}:
        qs = qs.filter(payment_state=payment)

    issue = request.GET.get("issue", "").strip()
    if issue:
        qs = qs.filter(issue=issue)

    if request.GET.get("linked", "").strip().lower() == "no":
        qs = qs.filter(linked_return__isnull=True)

    total = qs.count()
    try:
        page = max(1, int(request.GET.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        page_size = min(200, max(1, int(request.GET.get("page_size", 50))))
    except (TypeError, ValueError):
        page_size = 50

    start = (page - 1) * page_size
    rows = qs[start:start + page_size]

    # The issue list drives a filter dropdown; taken from the data so a new
    # Meesho issue type appears without a code change.
    issues = list(
        ClaimTicket.objects.filter(business=business)
        .exclude(issue="").values_list("issue", flat=True).distinct().order_by("issue")
    )

    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "results": ClaimTicketSerializer(rows, many=True).data,
        "stats": _claim_stats(business),
        "issues": issues,
    })


# ══════════════════════════════════════════════════════════════════════════════
# Listing templates — synced from the Meesho browser extension
# ══════════════════════════════════════════════════════════════════════════════

# The extension's export file is a plain object keyed by its own local template
# id: {"tpl_123_ab": {name, fields, labels, sourceUrl, ...}}. Server ids differ
# from those local ids, so imports are reconciled on name — see _import_templates.
_TEMPLATE_WRITABLE = {"name", "fields", "labels", "source_url"}


def _template_payload(raw):
    """
    Normalise one incoming template into our field names.

    The extension speaks camelCase (`sourceUrl`) because that is what it stores
    in chrome.storage; accepting both spellings means an export file taken from
    an older build still imports.
    """
    if not isinstance(raw, dict):
        return None
    name = str(raw.get("name") or "").strip()
    fields = raw.get("fields")
    if not name or not isinstance(fields, dict):
        return None
    return {
        "name": name[:200],
        "fields": fields,
        "labels": raw.get("labels") if isinstance(raw.get("labels"), dict) else {},
        "source_url": str(raw.get("source_url") or raw.get("sourceUrl") or ""),
    }


def _import_templates(business, user, incoming):
    """
    Upsert a batch of templates by name, returning (created, updated, skipped).

    Matching on name rather than id is deliberate: the id in an export file came
    from whichever browser produced it, so importing on a second machine would
    otherwise duplicate every template.
    """
    created = updated = skipped = 0
    for raw in incoming:
        payload = _template_payload(raw)
        if payload is None:
            skipped += 1
            continue
        existing = ListingTemplate.objects.filter(
            business=business, name__iexact=payload["name"]
        ).first()
        if existing:
            for key, value in payload.items():
                setattr(existing, key, value)
            existing.updated_by = user
            existing.save()
            updated += 1
        else:
            ListingTemplate.objects.create(
                business=business, created_by=user, updated_by=user, **payload
            )
            created += 1
    return created, updated, skipped


def _incoming_template_list(data):
    """
    Accept every shape the extension might send: a bare list, the export object
    keyed by local id, or {"templates": <either>}.
    """
    if isinstance(data, dict) and "templates" in data:
        data = data["templates"]
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        return list(data.values())
    return []


@api_view(["GET", "POST"])
def listing_templates_list(request, business_id):
    """
    GET  — every template for this business (newest first), optionally ?q= filtered.
           Pass ?full=0 to omit field values when only the list is needed.
    POST — save a template. An existing template with the same name is updated in
           place, so the extension's "Save as template" is idempotent per name.
    """
    business = get_authorized_business(request, business_id)

    if request.method == "POST":
        payload = _template_payload(request.data if isinstance(request.data, dict) else {})
        if payload is None:
            return Response(
                {"error": "Send at least a name and a fields object."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        existing = ListingTemplate.objects.filter(
            business=business, name__iexact=payload["name"]
        ).first()
        if existing:
            for key, value in payload.items():
                setattr(existing, key, value)
            existing.updated_by = request.user
            existing.save()
            row, created = existing, False
        else:
            row = ListingTemplate.objects.create(
                business=business, created_by=request.user, updated_by=request.user, **payload
            )
            created = True

        return Response(
            {"created": created, "template": ListingTemplateSerializer(row).data},
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

    qs = ListingTemplate.objects.filter(business=business).select_related(
        "created_by", "updated_by"
    )
    search = request.GET.get("q", "").strip()
    if search:
        qs = qs.filter(DQ(name__icontains=search) | DQ(source_url__icontains=search))

    rows = list(qs)
    data = ListingTemplateSerializer(rows, many=True).data
    if request.GET.get("full") == "0":
        for item in data:
            item.pop("fields", None)
            item.pop("labels", None)

    return Response({"total": len(data), "results": data})


@api_view(["GET", "PATCH", "DELETE"])
def listing_template_detail(request, business_id, pk):
    """Read, rename/edit, or delete one template."""
    business = get_authorized_business(request, business_id)

    try:
        row = ListingTemplate.objects.select_related("created_by", "updated_by").get(
            pk=pk, business=business
        )
    except ListingTemplate.DoesNotExist:
        return Response({"error": "Template not found."}, status=status.HTTP_404_NOT_FOUND)

    if request.method == "DELETE":
        row.delete()
        return Response({"deleted": True})

    if request.method == "PATCH":
        payload = request.data if isinstance(request.data, dict) else {}
        # Accept camelCase from the extension, then reject anything unknown so a
        # typo fails loudly instead of being silently dropped.
        if "sourceUrl" in payload:
            payload = {**payload, "source_url": payload.pop("sourceUrl")}
        unknown = set(payload) - _TEMPLATE_WRITABLE
        if unknown:
            return Response(
                {"error": f"Not editable: {', '.join(sorted(unknown))}"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = ListingTemplateSerializer(row, data=payload, partial=True)
        serializer.is_valid(raise_exception=True)

        new_name = serializer.validated_data.get("name")
        if new_name and ListingTemplate.objects.filter(
            business=business, name__iexact=new_name
        ).exclude(pk=row.pk).exists():
            return Response(
                {"error": f'Another template is already called "{new_name}".'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer.save(updated_by=request.user)
        row = serializer.instance

    return Response(ListingTemplateSerializer(row).data)


@api_view(["POST"])
def listing_templates_import(request, business_id):
    """
    Bulk-import templates from an extension export file (or another browser).
    Existing names are updated rather than duplicated.
    """
    business = get_authorized_business(request, business_id)

    incoming = _incoming_template_list(request.data)
    if not incoming:
        return Response(
            {"error": "No templates found in that file."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    created, updated, skipped = _import_templates(business, request.user, incoming)
    return Response({
        "created": created,
        "updated": updated,
        "skipped": skipped,
        "total": ListingTemplate.objects.filter(business=business).count(),
    })


@api_view(["GET"])
def listing_templates_export(request, business_id):
    """
    Every template as a JSON file, in the same shape the extension's own export
    produces — so a file from here can be imported straight back into any browser
    running the extension, and vice versa.
    """
    business = get_authorized_business(request, business_id)

    payload = {}
    for row in ListingTemplate.objects.filter(business=business):
        key = f"tpl_{row.id}"
        payload[key] = {
            "id": key,
            "name": row.name,
            "fields": row.fields or {},
            "labels": row.labels or {},
            "sourceUrl": row.source_url or "",
            "createdAt": int(row.created_at.timestamp() * 1000),
            "updatedAt": int(row.updated_at.timestamp() * 1000),
        }

    stamp = timezone.localdate().isoformat()
    response = Response(payload)
    response["Content-Disposition"] = (
        f'attachment; filename="meesho-templates-{business.id}-{stamp}.json"'
    )
    return response


# ══════════════════════════════════════════════════════════════════════════════
# Expense sheet — export to Excel and import back
# ══════════════════════════════════════════════════════════════════════════════

# Sheet 1 is one row per invoice *line item*, with the invoice's own fields
# repeated on each of its rows — that's the shape people actually want to read
# and edit in Excel. Rows are tied back to existing records by the ID column.
_EXPENSE_HEADERS = [
    "Invoice ID", "Date", "Invoice No", "Vendor", "Title",
    "Item Description", "Category", "Quantity", "Unit Rate", "Amount", "Notes",
]
_TRANSPORT_HEADERS = ["Charge ID", "Date", "Amount", "Note"]

# Header text → the key used internally, so a re-import tolerates case and
# spacing differences after a trip through Excel.
_EXPENSE_COL_MAP = {
    "invoice id": "invoice_id",
    "date": "date",
    "invoice no": "invoice_no",
    "invoice number": "invoice_no",
    "vendor": "vendor",
    "title": "title",
    "item description": "description",
    "description": "description",
    "category": "category",
    "quantity": "quantity",
    "qty": "quantity",
    "unit rate": "unit_rate",
    "rate": "unit_rate",
    "amount": "amount",          # computed on import, never trusted from the sheet
    "notes": "notes",
}
_TRANSPORT_COL_MAP = {
    "charge id": "charge_id",
    "id": "charge_id",
    "date": "date",
    "amount": "amount",
    "note": "note",
    "notes": "note",
}

_VALID_EXPENSE_CATEGORIES = {c[0] for c in ExpenseInvoiceItem.CATEGORY_CHOICES}


def _expense_category(raw):
    """Accept either the stored key ("packaging") or the display label."""
    v = (safe_str(raw) or "").strip().lower()
    if v in _VALID_EXPENSE_CATEGORIES:
        return v
    for key, label in ExpenseInvoiceItem.CATEGORY_CHOICES:
        if v == label.lower():
            return key
    if "packag" in v:
        return "packaging"
    return "other" if v else "packaging"


@api_view(["GET"])
def expenses_export(request, business_id):
    """
    Download every expense invoice (with line items) and transport charge as a
    two-sheet Excel workbook. The same file can be edited and fed back to
    /expenses/import/ — the ID columns are what make that round-trip update
    existing rows instead of duplicating them.

    Honours the same date filters as the list endpoints so you can export just
    one period.
    """
    from io import BytesIO
    from django.http import HttpResponse
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment
    from openpyxl.utils import get_column_letter

    business = get_authorized_business(request, business_id)

    inv_qs = ExpenseInvoice.objects.filter(business=business).prefetch_related("items")
    tc_qs  = TransportCharge.objects.filter(business=business)

    month = request.GET.get("month", "")
    start, end = _month_range(month)
    if start:
        inv_qs = inv_qs.filter(date__gte=start, date__lt=end)
        tc_qs  = tc_qs.filter(date__gte=start, date__lt=end)
    if request.GET.get("date_from"):
        inv_qs = inv_qs.filter(date__gte=request.GET["date_from"])
        tc_qs  = tc_qs.filter(date__gte=request.GET["date_from"])
    if request.GET.get("date_to"):
        inv_qs = inv_qs.filter(date__lte=request.GET["date_to"])
        tc_qs  = tc_qs.filter(date__lte=request.GET["date_to"])

    head_font = Font(bold=True, size=10, color="FFFFFF")
    head_fill = PatternFill("solid", fgColor="6D28D9")
    money_fmt = "#,##0.00"

    wb = openpyxl.Workbook()

    # ── Sheet 1: expenses ────────────────────────────────────────────────────
    ws = wb.active
    ws.title = "Expenses"
    ws.append(_EXPENSE_HEADERS)
    for col, _ in enumerate(_EXPENSE_HEADERS, start=1):
        c = ws.cell(row=1, column=col)
        c.font, c.fill = head_font, head_fill
        c.alignment = Alignment(horizontal="center", vertical="center")

    rows = 0
    for inv in inv_qs.order_by("-date", "-created_at"):
        items = list(inv.items.all())
        if not items:
            # Keep empty invoices in the sheet so they survive a round-trip.
            items = [None]
        for it in items:
            qty  = (it.quantity if it else None) or Decimal("0")
            rate = (it.unit_rate if it else None) or Decimal("0")
            ws.append([
                inv.id,
                inv.date,
                inv.invoice_no or "",
                inv.vendor or "",
                inv.title or "",
                (it.description if it else ""),
                (it.get_category_display() if it else ""),
                float(qty),
                float(rate),
                float((qty * rate).quantize(Decimal("0.01"))),
                inv.notes or "",
            ])
            rows += 1

    for r in range(2, ws.max_row + 1):
        ws.cell(row=r, column=2).number_format = "yyyy-mm-dd"
        for col in (8, 9, 10):
            ws.cell(row=r, column=col).number_format = money_fmt

    # ── Sheet 2: transport charges ───────────────────────────────────────────
    ws2 = wb.create_sheet("Transport")
    ws2.append(_TRANSPORT_HEADERS)
    for col, _ in enumerate(_TRANSPORT_HEADERS, start=1):
        c = ws2.cell(row=1, column=col)
        c.font, c.fill = head_font, head_fill
        c.alignment = Alignment(horizontal="center", vertical="center")

    tc_rows = 0
    for tc in tc_qs.order_by("-date", "-created_at"):
        ws2.append([tc.id, tc.date, float(tc.amount or 0), tc.note or ""])
        tc_rows += 1
    for r in range(2, ws2.max_row + 1):
        ws2.cell(row=r, column=2).number_format = "yyyy-mm-dd"
        ws2.cell(row=r, column=3).number_format = money_fmt

    # ── Sheet 3: how the round-trip works ────────────────────────────────────
    ws3 = wb.create_sheet("How to use")
    for line in [
        ["Editing and re-importing this workbook"],
        [""],
        ["1. Edit any cell except the ID and Amount columns."],
        ["2. Amount is recalculated on import as Quantity x Unit Rate — editing it has no effect."],
        ["3. Leave 'Invoice ID' as-is to update that invoice. Clear it (or add a new row"],
        ["   without one) to create a new invoice."],
        ["4. Line items belonging to one invoice are the rows that share its Invoice ID."],
        ["   For a brand new invoice spanning several item rows, leave Invoice ID blank on"],
        ["   all of them and give them the same Date + Invoice No + Vendor so they group."],
        ["5. Deleting a line-item row removes that line from its invoice on import."],
        ["6. Deleting a whole invoice's rows does NOT delete the invoice — remove it in the app."],
        ["7. Category accepts 'Packaging Material' or 'Other Expense'."],
        ["8. The Transport sheet works the same way, keyed on 'Charge ID'."],
    ]:
        ws3.append(line)
    ws3.column_dimensions["A"].width = 90
    ws3.cell(row=1, column=1).font = Font(bold=True, size=12)

    # Readable column widths.
    for sheet, headers in ((ws, _EXPENSE_HEADERS), (ws2, _TRANSPORT_HEADERS)):
        for idx, name in enumerate(headers, start=1):
            longest = len(name)
            for r in range(2, min(sheet.max_row, 400) + 1):
                v = sheet.cell(row=r, column=idx).value
                longest = max(longest, len(str(v)) if v is not None else 0)
            sheet.column_dimensions[get_column_letter(idx)].width = min(max(longest + 2, 10), 46)
        sheet.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    label = (month or "all").replace("/", "-")
    filename = f"expenses_{business.name.replace(' ', '_')}_{label}.xlsx"
    resp = HttpResponse(
        buf.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    resp["Content-Disposition"] = f'attachment; filename="{filename}"'
    resp["X-Expense-Rows"] = str(rows)
    resp["X-Transport-Rows"] = str(tc_rows)
    return resp


def _read_expense_sheet(file, sheet_name, col_map):
    """Read one sheet into a list of dicts keyed by our internal names."""
    file.seek(0)
    try:
        df = pd.read_excel(file, sheet_name=sheet_name, dtype=object)
    except ValueError:
        return None   # sheet absent — caller decides whether that's fatal
    df.columns = [str(c).strip().lower() for c in df.columns]
    df.rename(columns=col_map, inplace=True)
    return df


@api_view(["POST"])
@parser_classes([MultiPartParser])
def expenses_import(request, business_id):
    """
    Import the expense workbook produced by /expenses/export/.

    Rows carrying an ID update that record; rows without one create a new
    record. Nothing is ever deleted at the invoice/charge level — removing a
    row from the sheet only drops that *line item* from its invoice. That
    asymmetry is deliberate: an accidental deletion in Excel shouldn't wipe
    expense history.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)

    name = (file.name or "").lower()
    if not name.endswith((".xlsx", ".xls")):
        return Response(
            {"error": "Please upload the .xlsx workbook produced by Export."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    try:
        exp_df = _read_expense_sheet(file, "Expenses", _EXPENSE_COL_MAP)
        tc_df  = _read_expense_sheet(file, "Transport", _TRANSPORT_COL_MAP)
    except Exception as exc:
        return Response({"error": f"Could not read the workbook: {exc}"},
                        status=status.HTTP_400_BAD_REQUEST)

    if exp_df is None and tc_df is None:
        return Response(
            {"error": "Workbook has neither an 'Expenses' nor a 'Transport' sheet."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    result = {
        "invoices_created": 0, "invoices_updated": 0, "items_written": 0,
        "transport_created": 0, "transport_updated": 0,
        "skipped_rows": 0, "warnings": [],
    }

    def _add_warning(msg):
        if msg not in result["warnings"] and len(result["warnings"]) < 12:
            result["warnings"].append(msg)

    with transaction.atomic():
        # ── Expenses ─────────────────────────────────────────────────────────
        if exp_df is not None and "date" in exp_df.columns:
            # Group rows into invoices: by existing id when present, otherwise
            # by the natural key so several new item rows form one invoice.
            groups = {}
            order = []
            for _, row in exp_df.iterrows():
                inv_id = safe_int(row.get("invoice_id"))
                date   = safe_date(row.get("date"))
                desc   = (safe_str(row.get("description")) or "").strip()

                if date is None and inv_id is None:
                    if desc:
                        result["skipped_rows"] += 1
                        _add_warning("Skipped row(s) with no date.")
                    continue

                key = ("id", inv_id) if inv_id is not None else (
                    "new",
                    str(date),
                    (safe_str(row.get("invoice_no")) or "").strip().lower(),
                    (safe_str(row.get("vendor")) or "").strip().lower(),
                    (safe_str(row.get("title")) or "").strip().lower(),
                )
                if key not in groups:
                    groups[key] = {"header": row, "items": []}
                    order.append(key)
                if desc:
                    groups[key]["items"].append(row)

            for key in order:
                grp    = groups[key]
                header = grp["header"]
                date   = safe_date(header.get("date"))

                fields = {
                    "invoice_no": (safe_str(header.get("invoice_no")) or "")[:100],
                    "vendor":     (safe_str(header.get("vendor")) or "")[:255],
                    "title":      (safe_str(header.get("title")) or "")[:255],
                    "notes":      safe_str(header.get("notes")) or "",
                }

                if key[0] == "id":
                    inv = ExpenseInvoice.objects.filter(pk=key[1], business=business).first()
                    if inv is None:
                        # An id from a different business (or a deleted row) must
                        # not silently reach across the tenant boundary.
                        _add_warning(
                            f"Invoice ID {key[1]} does not belong to this business — "
                            f"imported as a new invoice instead."
                        )
                        inv = None
                    if inv is not None:
                        if date is not None:
                            inv.date = date
                        for f, v in fields.items():
                            setattr(inv, f, v)
                        inv.save()
                        result["invoices_updated"] += 1
                    else:
                        if date is None:
                            result["skipped_rows"] += 1
                            continue
                        inv = ExpenseInvoice.objects.create(business=business, date=date, **fields)
                        result["invoices_created"] += 1
                else:
                    if date is None:
                        result["skipped_rows"] += 1
                        continue
                    inv = ExpenseInvoice.objects.create(business=business, date=date, **fields)
                    result["invoices_created"] += 1

                # The sheet is the source of truth for this invoice's lines.
                inv.items.all().delete()
                for it in grp["items"]:
                    qty  = safe_decimal(it.get("quantity"))
                    rate = safe_decimal(it.get("unit_rate"))
                    ExpenseInvoiceItem.objects.create(
                        business=business,
                        invoice=inv,
                        description=(safe_str(it.get("description")) or "")[:500],
                        category=_expense_category(it.get("category")),
                        quantity=qty if qty is not None else Decimal("0"),
                        unit_rate=rate if rate is not None else Decimal("0"),
                    )
                    result["items_written"] += 1
        elif exp_df is not None:
            _add_warning("'Expenses' sheet has no Date column — it was ignored.")

        # ── Transport charges ────────────────────────────────────────────────
        if tc_df is not None and "date" in tc_df.columns:
            for _, row in tc_df.iterrows():
                date   = safe_date(row.get("date"))
                amount = safe_decimal(row.get("amount"))
                if date is None or amount is None:
                    if date is not None or amount is not None:
                        result["skipped_rows"] += 1
                        _add_warning("Skipped transport row(s) missing a date or amount.")
                    continue
                note = (safe_str(row.get("note")) or "")[:255]
                cid  = safe_int(row.get("charge_id"))

                tc = TransportCharge.objects.filter(pk=cid, business=business).first() if cid else None
                if tc:
                    tc.date, tc.amount, tc.note = date, amount, note
                    tc.save()
                    result["transport_updated"] += 1
                else:
                    if cid:
                        _add_warning(
                            f"Charge ID {cid} does not belong to this business — "
                            f"imported as a new charge instead."
                        )
                    TransportCharge.objects.create(
                        business=business, date=date, amount=amount, note=note
                    )
                    result["transport_created"] += 1
        elif tc_df is not None:
            _add_warning("'Transport' sheet has no Date column — it was ignored.")

    result["success"] = True
    return Response(result, status=status.HTTP_200_OK)


# ══════════════════════════════════════════════════════════════════════════════
# GST — monthly liability from Meesho's TCS exports, plus rate-mismatch checks
# ══════════════════════════════════════════════════════════════════════════════

# The first two digits of a GSTIN are the state code. Only needed to decide
# whether a line is intra-state (CGST+SGST) or inter-state (IGST), which is the
# split GSTR-3B asks for.
_GST_STATE_CODES = {
    "01": "JAMMU AND KASHMIR", "02": "HIMACHAL PRADESH", "03": "PUNJAB",
    "04": "CHANDIGARH", "05": "UTTARAKHAND", "06": "HARYANA", "07": "DELHI",
    "08": "RAJASTHAN", "09": "UTTAR PRADESH", "10": "BIHAR", "11": "SIKKIM",
    "12": "ARUNACHAL PRADESH", "13": "NAGALAND", "14": "MANIPUR", "15": "MIZORAM",
    "16": "TRIPURA", "17": "MEGHALAYA", "18": "ASSAM", "19": "WEST BENGAL",
    "20": "JHARKHAND", "21": "ODISHA", "22": "CHATTISGARH", "23": "MADHYA PRADESH",
    "24": "GUJARAT", "26": "DADRA AND NAGAR HAVELI AND DAMAN AND DIU",
    "27": "MAHARASHTRA", "29": "KARNATAKA", "30": "GOA", "31": "LAKSHADWEEP",
    "32": "KERALA", "33": "TAMIL NADU", "34": "PUDUCHERRY", "35": "ANDAMAN AND NICOBAR ISLANDS",
    "36": "TELANGANA", "37": "ANDHRA PRADESH", "38": "LADAKH",
}

# Columns of the TCS sales / sales-return exports → model fields.
_GST_TCS_COL_MAP = {
    "sub_order_num": "sub_order_num", "suborder_num": "sub_order_num",
    "order_date": "order_date",
    "manifest_date": "manifest_date",
    "cancel_return_date": "cancel_return_date",
    "hsn_code": "hsn_code", "hsn": "hsn_code",
    "quantity": "quantity",
    "gst_rate": "gst_rate",
    "total_taxable_sale_value": "total_taxable_sale_value",
    "tax_amount": "tax_amount",
    "total_invoice_value": "total_invoice_value",
    "taxable_shipping": "taxable_shipping",
    "end_customer_state_new": "end_customer_state", "end_customer_state": "end_customer_state",
    "gstin": "supplier_gstin",
    "eco_tcs_gstin": "eco_tcs_gstin",
    "supplier_id": "supplier_id",
    "sup_name": "sup_name",
    "financial_year": "financial_year",
    "month_number": "month_number",
}

_GST_INVOICE_COL_MAP = {
    "type": "doc_type",
    "order date": "order_date",
    "suborder no.": "suborder_no", "suborder no": "suborder_no",
    "sub order no.": "suborder_no", "sub_order_no": "suborder_no",
    "product description": "product_description",
    "hsn": "hsn",
    "invoice no.": "invoice_no", "invoice no": "invoice_no",
}

_GST_MONTH_NAMES = ["", "January", "February", "March", "April", "May", "June",
                    "July", "August", "September", "October", "November", "December"]


def _gst_read_any_sheet(file, col_map):
    """
    Read the first sheet of the workbook and map its headers.

    The TCS exports name their sheet after the supplier id ("3564327"), so the
    sheet name can't be hardcoded — always take the first one.
    """
    file.seek(0)
    df = pd.read_excel(file, sheet_name=0, dtype=object)
    df.columns = [str(c).strip().lower() for c in df.columns]
    df.rename(columns=col_map, inplace=True)
    return df


def _gst_detect_kind(df):
    """
    Work out which of the three exports this is from its columns, so the user
    doesn't have to pick the file type (and can't pick it wrongly).
    """
    cols = set(df.columns)
    if {"doc_type", "invoice_no", "suborder_no"} & cols and "total_taxable_sale_value" not in cols:
        return "INVOICE_DETAILS"
    if "total_taxable_sale_value" in cols:
        # The return export is the one carrying a cancellation date.
        return "RETURN" if "cancel_return_date" in cols else "SALE"
    return None


@api_view(["POST"])
@parser_classes([MultiPartParser])
def gst_upload(request, business_id):
    """
    Upload any of Meesho's three GST exports — tcs_sales, tcs_sales_return, or
    Tax invoice details. The file type is detected from its columns.

    An upload **replaces** every stored row for the periods present in the file
    rather than merging. That matches how tax filing works: if Meesho reissues a
    corrected export for a month, you want the corrected set, not the union of
    old and new rows.
    """
    business = get_authorized_business(request, business_id)
    file = request.FILES.get("file")
    if not file:
        return Response({"error": "No file provided."}, status=status.HTTP_400_BAD_REQUEST)
    if not (file.name or "").lower().endswith((".xlsx", ".xls", ".csv")):
        return Response({"error": "Upload the .xlsx file exactly as downloaded from Meesho."},
                        status=status.HTTP_400_BAD_REQUEST)

    try:
        if (file.name or "").lower().endswith(".csv"):
            file.seek(0)
            df = pd.read_csv(file, dtype=object)
            df.columns = [str(c).strip().lower() for c in df.columns]
            df.rename(columns={**_GST_TCS_COL_MAP, **_GST_INVOICE_COL_MAP}, inplace=True)
        else:
            df = _gst_read_any_sheet(file, {**_GST_TCS_COL_MAP, **_GST_INVOICE_COL_MAP})
    except Exception as exc:
        return Response({"error": f"Could not read the file: {exc}"},
                        status=status.HTTP_400_BAD_REQUEST)

    kind = _gst_detect_kind(df)
    if kind is None:
        return Response(
            {"error": "Unrecognised file. Expected one of Meesho's tcs_sales, "
                      "tcs_sales_return or Tax invoice details exports."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    # ── Tax invoice details ──────────────────────────────────────────────────
    if kind == "INVOICE_DETAILS":
        rows, periods, skipped = [], set(), 0
        for _, r in df.iterrows():
            suborder = (safe_str(r.get("suborder_no")) or "").strip()
            invoice  = (safe_str(r.get("invoice_no")) or "").strip()
            when     = safe_datetime(r.get("order_date"))
            if not suborder or not invoice or when is None:
                skipped += 1
                continue
            periods.add((when.year, when.month))
            rows.append(GstInvoiceDetail(
                business=business,
                doc_type=(safe_str(r.get("doc_type")) or "").strip()[:30],
                order_date=when,
                suborder_no=suborder[:100],
                product_description=safe_str(r.get("product_description")) or "",
                hsn=(safe_str(r.get("hsn")) or "").strip()[:20],
                invoice_no=invoice[:100],
                period_year=when.year,
                period_month=when.month,
            ))

        with transaction.atomic():
            removed = 0
            for (y, m) in periods:
                removed += GstInvoiceDetail.objects.filter(
                    business=business, period_year=y, period_month=m
                ).delete()[0]
            GstInvoiceDetail.objects.bulk_create(rows, batch_size=1000)

        return Response({
            "success": True, "file_type": "Tax invoice details",
            "rows_imported": len(rows), "rows_replaced": removed, "skipped": skipped,
            "periods": sorted(f"{y}-{m:02d}" for y, m in periods),
        }, status=status.HTTP_201_CREATED)

    # ── TCS sales / sales returns ────────────────────────────────────────────
    rows, periods, skipped = [], set(), 0
    for _, r in df.iterrows():
        suborder = (safe_str(r.get("sub_order_num")) or "").strip()
        fy = safe_int(r.get("financial_year"))
        mn = safe_int(r.get("month_number"))
        if not suborder or fy is None or mn is None:
            skipped += 1
            continue
        periods.add((fy, mn))
        rows.append(GstTransaction(
            business=business,
            kind=kind,
            financial_year=fy,
            month_number=mn,
            sub_order_num=suborder[:100],
            order_date=safe_date(r.get("order_date")),
            manifest_date=safe_date(r.get("manifest_date")),
            cancel_return_date=safe_date(r.get("cancel_return_date")),
            hsn_code=(safe_str(r.get("hsn_code")) or "").strip()[:20],
            quantity=safe_int(r.get("quantity")) or 0,
            gst_rate=safe_decimal(r.get("gst_rate")) or Decimal("0"),
            total_taxable_sale_value=safe_decimal(r.get("total_taxable_sale_value")) or Decimal("0"),
            tax_amount=safe_decimal(r.get("tax_amount")) or Decimal("0"),
            total_invoice_value=safe_decimal(r.get("total_invoice_value")) or Decimal("0"),
            taxable_shipping=safe_decimal(r.get("taxable_shipping")) or Decimal("0"),
            end_customer_state=(safe_str(r.get("end_customer_state")) or "").strip()[:100],
            supplier_gstin=(safe_str(r.get("supplier_gstin")) or "").strip()[:20],
            eco_tcs_gstin=(safe_str(r.get("eco_tcs_gstin")) or "").strip()[:20],
            supplier_id=(safe_str(r.get("supplier_id")) or "").strip()[:50],
            sup_name=(safe_str(r.get("sup_name")) or "").strip()[:255],
        ))

    with transaction.atomic():
        removed = 0
        for (fy, mn) in periods:
            removed += GstTransaction.objects.filter(
                business=business, kind=kind, financial_year=fy, month_number=mn
            ).delete()[0]
        GstTransaction.objects.bulk_create(rows, batch_size=1000)

    return Response({
        "success": True,
        "file_type": "TCS sales" if kind == "SALE" else "TCS sales returns",
        "rows_imported": len(rows), "rows_replaced": removed, "skipped": skipped,
        "periods": sorted(f"FY{fy} M{mn:02d}" for fy, mn in periods),
    }, status=status.HTTP_201_CREATED)


def _gst_period_filter(request, qs):
    """Narrow a GstTransaction queryset to the requested filing period."""
    fy = request.GET.get("financial_year") or request.GET.get("fy")
    mn = request.GET.get("month_number") or request.GET.get("month")
    if fy:
        qs = qs.filter(financial_year=safe_int(fy))
    if mn:
        qs = qs.filter(month_number=safe_int(mn))
    return qs


def _d(v):
    return Decimal(str(v or 0))


@api_view(["GET"])
def gst_periods(request, business_id):
    """Which filing periods have data, so the tab can offer a month picker."""
    business = get_authorized_business(request, business_id)
    rows = (GstTransaction.objects.filter(business=business)
            .values("financial_year", "month_number", "kind")
            .annotate(n=Count("id")))
    periods = {}
    for r in rows:
        key = (r["financial_year"], r["month_number"])
        p = periods.setdefault(key, {
            "financial_year": r["financial_year"],
            "month_number": r["month_number"],
            "label": f"{_GST_MONTH_NAMES[r['month_number']] if 1 <= r['month_number'] <= 12 else r['month_number']} {r['financial_year']}",
            "sale_lines": 0, "return_lines": 0,
        })
        p["sale_lines" if r["kind"] == GstTransaction.KIND_SALE else "return_lines"] = r["n"]
    out = sorted(periods.values(), key=lambda p: (-p["financial_year"], -p["month_number"]))
    return Response({"periods": out})


@api_view(["GET"])
def gst_summary(request, business_id):
    """
    The GST position for a filing period: output tax on sales, less returns,
    broken down by rate and by place of supply.

    `tcs_rate` (default 0.5%) only drives the informational TCS-credit line —
    Meesho's export does not state the TCS it collected, so that figure is an
    estimate, never a filed number.
    """
    business = get_authorized_business(request, business_id)
    qs = _gst_period_filter(request, GstTransaction.objects.filter(business=business))

    tcs_rate = safe_decimal(request.GET.get("tcs_rate")) 
    if tcs_rate is None:
        tcs_rate = Decimal("0.5")

    supplier_state = ""
    first = qs.exclude(supplier_gstin="").values_list("supplier_gstin", flat=True).first()
    if first:
        supplier_state = _GST_STATE_CODES.get(str(first)[:2], "")

    totals = {
        "SALE":   {"lines": 0, "qty": 0, "taxable": Decimal("0"), "tax": Decimal("0"), "invoice": Decimal("0"), "shipping": Decimal("0")},
        "RETURN": {"lines": 0, "qty": 0, "taxable": Decimal("0"), "tax": Decimal("0"), "invoice": Decimal("0"), "shipping": Decimal("0")},
    }
    by_rate  = {}
    by_hsn   = {}
    by_state = {}
    intra = {"taxable": Decimal("0"), "tax": Decimal("0")}
    inter = {"taxable": Decimal("0"), "tax": Decimal("0")}
    recompute_mismatch = []

    for t in qs.iterator():
        bucket = totals[t.kind]
        bucket["lines"] += 1
        bucket["qty"] += t.quantity or 0
        bucket["taxable"]  += _d(t.total_taxable_sale_value)
        bucket["tax"]      += _d(t.tax_amount)
        bucket["invoice"]  += _d(t.total_invoice_value)
        bucket["shipping"] += _d(t.taxable_shipping)

        sign = Decimal("-1") if t.kind == GstTransaction.KIND_RETURN else Decimal("1")
        s_taxable = _d(t.total_taxable_sale_value) * sign
        s_tax     = _d(t.tax_amount) * sign

        rate_key = str(_d(t.gst_rate).quantize(Decimal("0.01")))
        r = by_rate.setdefault(rate_key, {
            "gst_rate": float(_d(t.gst_rate)), "lines": 0,
            "sale_taxable": Decimal("0"), "sale_tax": Decimal("0"),
            "return_taxable": Decimal("0"), "return_tax": Decimal("0"),
        })
        r["lines"] += 1
        if t.kind == GstTransaction.KIND_SALE:
            r["sale_taxable"] += _d(t.total_taxable_sale_value)
            r["sale_tax"]     += _d(t.tax_amount)
        else:
            r["return_taxable"] += _d(t.total_taxable_sale_value)
            r["return_tax"]     += _d(t.tax_amount)

        h = by_hsn.setdefault(t.hsn_code or "—", {
            "hsn": t.hsn_code or "—", "lines": 0, "qty": 0,
            "net_taxable": Decimal("0"), "net_tax": Decimal("0"), "rates": set(),
        })
        h["lines"] += 1
        h["qty"] += (t.quantity or 0) * (1 if t.kind == GstTransaction.KIND_SALE else -1)
        h["net_taxable"] += s_taxable
        h["net_tax"]     += s_tax
        h["rates"].add(float(_d(t.gst_rate)))

        st = by_state.setdefault(t.end_customer_state or "—", {
            "state": t.end_customer_state or "—", "lines": 0,
            "net_taxable": Decimal("0"), "net_tax": Decimal("0"),
        })
        st["lines"] += 1
        st["net_taxable"] += s_taxable
        st["net_tax"]     += s_tax

        target = intra if (supplier_state and (t.end_customer_state or "").upper() == supplier_state) else inter
        target["taxable"] += s_taxable
        target["tax"]     += s_tax

        # Sanity check on the file itself: taxable x rate should equal the tax.
        expected = (_d(t.total_taxable_sale_value) * _d(t.gst_rate) / Decimal("100"))
        if abs(expected - _d(t.tax_amount)) > Decimal("0.05"):
            if len(recompute_mismatch) < 50:
                recompute_mismatch.append({
                    "sub_order_num": t.sub_order_num,
                    "kind": t.kind,
                    "gst_rate": float(_d(t.gst_rate)),
                    "taxable": float(_d(t.total_taxable_sale_value)),
                    "tax_in_file": float(_d(t.tax_amount)),
                    "tax_recomputed": float(expected.quantize(Decimal("0.01"))),
                    "difference": float((expected - _d(t.tax_amount)).quantize(Decimal("0.01"))),
                })

    q2 = Decimal("0.01")
    net_taxable = totals["SALE"]["taxable"] - totals["RETURN"]["taxable"]
    net_tax     = totals["SALE"]["tax"]     - totals["RETURN"]["tax"]
    tcs_credit  = (net_taxable * tcs_rate / Decimal("100")).quantize(q2)

    def money(d):
        return str(Decimal(d).quantize(q2))

    rate_rows = []
    for key in sorted(by_rate, key=lambda k: float(k)):
        r = by_rate[key]
        nt  = r["sale_taxable"] - r["return_taxable"]
        ntx = r["sale_tax"] - r["return_tax"]
        rate_rows.append({
            "gst_rate": r["gst_rate"], "lines": r["lines"],
            "sale_taxable": money(r["sale_taxable"]), "sale_tax": money(r["sale_tax"]),
            "return_taxable": money(r["return_taxable"]), "return_tax": money(r["return_tax"]),
            "net_taxable": money(nt), "net_tax": money(ntx),
        })

    hsn_rows = sorted(
        [{"hsn": h["hsn"], "lines": h["lines"], "qty": h["qty"],
          "net_taxable": money(h["net_taxable"]), "net_tax": money(h["net_tax"]),
          "rates": sorted(h["rates"])} for h in by_hsn.values()],
        key=lambda x: -Decimal(x["net_taxable"]),
    )
    state_rows = sorted(
        [{"state": s["state"], "lines": s["lines"],
          "net_taxable": money(s["net_taxable"]), "net_tax": money(s["net_tax"])}
         for s in by_state.values()],
        key=lambda x: -Decimal(x["net_taxable"]),
    )

    return Response({
        "supplier_state": supplier_state,
        "sales":   {**{k: (money(v) if isinstance(v, Decimal) else v) for k, v in totals["SALE"].items()}},
        "returns": {**{k: (money(v) if isinstance(v, Decimal) else v) for k, v in totals["RETURN"].items()}},
        "net": {
            "taxable": money(net_taxable),
            "tax": money(net_tax),
            "gst_payable": money(net_tax),
        },
        "place_of_supply": {
            "intra_state": {"taxable": money(intra["taxable"]), "tax": money(intra["tax"]),
                            "cgst": money(intra["tax"] / 2), "sgst": money(intra["tax"] / 2)},
            "inter_state": {"taxable": money(inter["taxable"]), "igst": money(inter["tax"])},
        },
        "tcs": {
            "rate": float(tcs_rate),
            "estimated_credit": money(tcs_credit),
            "note": "Estimated: Meesho's export does not state the TCS it collected. "
                    "Confirm against your GSTR-2X / cash ledger before offsetting.",
        },
        "by_rate": rate_rows,
        "by_hsn": hsn_rows,
        "by_state": state_rows,
        "file_arithmetic_issues": recompute_mismatch,
    })


@api_view(["GET"])
def gst_mismatches(request, business_id):
    """
    Where the GST Meesho filed disagrees with what this catalogue expects.

    Two independent checks:

    1. **Rate vs your SKU pricing** — the rate on the filed line against the
       `tax_percent` configured for that SKU, with the resulting tax
       difference. Requires the SKU, which comes from the payment sheet via the
       sub-order, so lines whose sub-order isn't in Order Payments can't be
       checked.
    2. **One HSN, several rates** — the same HSN code filed at more than one
       rate in the period. An HSN has a single statutory rate, so this is a
       filing inconsistency worth explaining before it is queried.
    """
    business = get_authorized_business(request, business_id)
    qs = _gst_period_filter(request, GstTransaction.objects.filter(business=business))

    # sub-order → SKU, from the payment sheet.
    sku_of = {}
    for so, sku in (OrderPayment.objects
                    .filter(business=business)
                    .exclude(supplier_sku__isnull=True).exclude(supplier_sku="")
                    .values_list("sub_order_no", "supplier_sku").iterator()):
        sku_of.setdefault(so, sku)

    # SKU → the rate configured in pricing.
    configured = _SkuMap(
        FinalPrice.objects.filter(business=business)
        .exclude(tax_percent__isnull=True).values_list("sku_id", "tax_percent")
    )

    groups = {}
    unmatched_suborder = 0
    unpriced_sku = 0
    checked = 0
    hsn_rates = {}

    for t in qs.iterator():
        hsn_rates.setdefault(t.hsn_code or "—", {})
        bucket = hsn_rates[t.hsn_code or "—"].setdefault(float(_d(t.gst_rate)), {
            "lines": 0, "net_taxable": Decimal("0"),
        })
        bucket["lines"] += 1
        bucket["net_taxable"] += _d(t.total_taxable_sale_value) * (
            Decimal("-1") if t.kind == GstTransaction.KIND_RETURN else Decimal("1")
        )

        sku = sku_of.get(t.sub_order_num)
        if not sku:
            unmatched_suborder += 1
            continue
        if sku not in configured:
            unpriced_sku += 1
            continue
        checked += 1

        filed = _d(t.gst_rate)
        mine  = _d(configured[sku])
        if abs(filed - mine) <= Decimal("0.001"):
            continue

        key = (sku, str(filed), str(mine))
        g = groups.setdefault(key, {
            "sku": sku, "hsn": t.hsn_code, "filed_rate": float(filed), "configured_rate": float(mine),
            "lines": 0, "net_taxable": Decimal("0"), "tax_filed": Decimal("0"),
            "sub_orders": [],
        })
        sign = Decimal("-1") if t.kind == GstTransaction.KIND_RETURN else Decimal("1")
        g["lines"] += 1
        g["net_taxable"] += _d(t.total_taxable_sale_value) * sign
        g["tax_filed"]   += _d(t.tax_amount) * sign
        if len(g["sub_orders"]) < 5:
            g["sub_orders"].append(t.sub_order_num)

    q2 = Decimal("0.01")
    rate_rows = []
    total_diff = Decimal("0")
    for g in groups.values():
        at_configured = (g["net_taxable"] * Decimal(str(g["configured_rate"])) / Decimal("100"))
        diff = at_configured - g["tax_filed"]
        total_diff += diff
        rate_rows.append({
            "sku": g["sku"], "hsn": g["hsn"],
            "filed_rate": g["filed_rate"], "configured_rate": g["configured_rate"],
            "lines": g["lines"],
            "net_taxable": str(g["net_taxable"].quantize(q2)),
            "tax_filed": str(g["tax_filed"].quantize(q2)),
            "tax_at_configured_rate": str(at_configured.quantize(q2)),
            "difference": str(diff.quantize(q2)),
            "direction": "overcharged" if diff < 0 else "undercharged",
            "sample_sub_orders": g["sub_orders"],
        })
    rate_rows.sort(key=lambda r: -abs(Decimal(r["difference"])))

    hsn_rows = []
    for hsn, rates in hsn_rates.items():
        if len(rates) < 2:
            continue
        hsn_rows.append({
            "hsn": hsn,
            "rates": [
                {"gst_rate": r, "lines": v["lines"], "net_taxable": str(v["net_taxable"].quantize(q2))}
                for r, v in sorted(rates.items())
            ],
            "total_lines": sum(v["lines"] for v in rates.values()),
        })
    hsn_rows.sort(key=lambda h: -h["total_lines"])

    return Response({
        "rate_mismatches": rate_rows,
        "rate_mismatch_total_difference": str(total_diff.quantize(q2)),
        "hsn_rate_conflicts": hsn_rows,
        "coverage": {
            "lines_checked": checked,
            "lines_without_matching_sub_order": unmatched_suborder,
            "lines_on_unpriced_skus": unpriced_sku,
        },
    })


# ══════════════════════════════════════════════════════════════════════════════
# Label customers — identity is name + the whole address, not the pincode alone
# ══════════════════════════════════════════════════════════════════════════════

def _norm_customer_text(v):
    """Collapse whitespace and case so 'A  B' and 'a b' group together."""
    return " ".join((v or "").split()).strip().lower()


def _customer_key(row):
    """
    Group key for one physical customer.

    The older duplicate report keyed on (pincode, city, state), which lumped
    together every unrelated household in a pincode. Identity here is the
    person's name *plus* the full street address, so a genuine repeat buyer is
    distinguished from a neighbour.
    """
    return (
        _norm_customer_text(row.get("customer_name")),
        _norm_customer_text(row.get("customer_address")),
        _norm_customer_text(row.get("customer_city")),
        _norm_customer_text(row.get("customer_state")),
        (row.get("customer_pincode") or "").strip(),
    )


# Statuses grouped the way the rest of the app reads them.
_CUST_RETURN_STATUSES    = {"RETURN", "RETURNED"}
_CUST_RTO_STATUSES       = {"RTO", "RTO_COMPLETE", "RTO_LOCKED", "RTO_OFD"}
_CUST_DELIVERED_STATUSES = {"DELIVERED", "DOOR_STEP_EXCHANGED"}


def _customer_status_maps(business, order_ids):
    """sub_order_no → (status, settlement, payment_date, qty) from the payment sheet."""
    out = {}
    if not order_ids:
        return out
    for p in (OrderPayment.objects
              .filter(business=business, sub_order_no__in=order_ids)
              .values("sub_order_no", "live_order_status", "final_settlement_amount",
                      "payment_date", "quantity")
              .iterator()):
        cur = out.setdefault(p["sub_order_no"], {
            "statuses": set(), "settlement": Decimal("0"),
            "payment_date": None, "quantity": None,
        })
        if p["live_order_status"]:
            cur["statuses"].add(p["live_order_status"].upper())
        cur["settlement"] += Decimal(str(p["final_settlement_amount"] or 0))
        if p["payment_date"] and (cur["payment_date"] is None or p["payment_date"] > cur["payment_date"]):
            cur["payment_date"] = p["payment_date"]
        if cur["quantity"] is None and p["quantity"]:
            cur["quantity"] = p["quantity"]
    return out


def _classify_customer_status(statuses):
    """One headline status per order, using the same precedence as the P&L."""
    if statuses & _CUST_RETURN_STATUSES:
        return "RETURN"
    if statuses & _CUST_RTO_STATUSES:
        return "RTO"
    if statuses & _CUST_DELIVERED_STATUSES:
        return "DELIVERED"
    for s in statuses:
        if "CANCEL" in s:
            return "CANCELLED"
    if statuses:
        return sorted(statuses)[0]
    return "PENDING"


@api_view(["GET"])
def label_customers(request, business_id):
    """
    Every customer seen in shipping labels, keyed on name + full address, with
    their complete ordering record.

    Query params:
      date_from / date_to — restrict which customers appear (by label upload
                            date); their history is always all-time, so a
                            repeat buyer's full record is visible
      q                   — search name / address / city / pincode / SKU
      min_orders          — only customers with at least this many orders (default 1)
      sort                — orders | qty | returns | return_rate | last | name
      page / page_size
    """
    business = get_authorized_business(request, business_id)

    date_from = request.GET.get("date_from", "").strip()
    date_to   = request.GET.get("date_to", "").strip()
    search    = _norm_customer_text(request.GET.get("q", ""))
    sort      = (request.GET.get("sort") or "orders").strip().lower()
    try:
        min_orders = max(1, int(request.GET.get("min_orders", 1)))
    except (TypeError, ValueError):
        min_orders = 1
    try:
        page = max(1, int(request.GET.get("page", 1)))
    except (TypeError, ValueError):
        page = 1
    try:
        page_size = min(200, max(1, int(request.GET.get("page_size", 40))))
    except (TypeError, ValueError):
        page_size = 40

    _FIELDS = ("order_id", "customer_name", "customer_address", "customer_city",
               "customer_state", "customer_pincode", "sku", "size", "qty",
               "courier_name", "awb_number", "payment_type", "order_date",
               "uploaded_date")

    all_rows = list(_scope_labels(request, LabelOrder.objects.filter(business=business)).values(*_FIELDS))

    # Which customers fall inside the requested window — their history stays
    # all-time so you can see everything they've ever ordered.
    in_window = set()
    if date_from or date_to:
        for r in all_rows:
            d = r["uploaded_date"]
            if date_from and (not d or str(d) < date_from):
                continue
            if date_to and (not d or str(d) > date_to):
                continue
            in_window.add(_customer_key(r))
    else:
        in_window = None   # no window filter

    groups = {}
    for r in all_rows:
        key = _customer_key(r)
        if in_window is not None and key not in in_window:
            continue
        groups.setdefault(key, []).append(r)

    if not groups:
        return Response({"total": 0, "page": page, "page_size": page_size, "results": [],
                         "totals": {"customers": 0, "orders": 0, "repeat_customers": 0}})

    status_map = _customer_status_maps(
        business, [r["order_id"] for rows in groups.values() for r in rows]
    )
    blocked_set = set(
        BlockedCustomer.objects.filter(business=business, is_active=True)
        .values_list("customer_name", "customer_pincode")
    )

    # SKU → parent name, so the customer view speaks the same language as the
    # labels table.
    all_skus = {r["sku"] for rows in groups.values() for r in rows if r["sku"]}
    sku_to_parent = _SkuMap(
        FinalPrice.objects.filter(business=business, sku_id__in=all_skus)
        .select_related("parent").values_list("sku_id", "parent__item_id")
    ) if all_skus else _SkuMap()

    customers = []
    for key, rows in groups.items():
        rows.sort(key=lambda r: (str(r["uploaded_date"] or ""), r["order_id"]), reverse=True)
        newest = rows[0]

        counts = {"DELIVERED": 0, "RETURN": 0, "RTO": 0, "CANCELLED": 0, "PENDING": 0, "OTHER": 0}
        total_qty = 0
        settlement = Decimal("0")
        orders = []
        for r in rows:
            info = status_map.get(r["order_id"], {})
            st = _classify_customer_status(info.get("statuses") or set())
            counts[st if st in counts else "OTHER"] += 1
            qty = r["qty"] or info.get("quantity") or 1
            total_qty += qty
            settlement += Decimal(str(info.get("settlement") or 0))
            orders.append({
                "order_id":     r["order_id"],
                "sku":          r["sku"],
                "parent_sku":   sku_to_parent.get(r["sku"]) or None,
                "size":         r["size"],
                "qty":          qty,
                "status":       st,
                "courier_name": r["courier_name"],
                "awb_number":   r["awb_number"],
                "payment_type": r["payment_type"],
                "order_date":   str(r["order_date"]) if r["order_date"] else None,
                "label_date":   str(r["uploaded_date"]) if r["uploaded_date"] else None,
                "payment_date": str(info["payment_date"]) if info.get("payment_date") else None,
                "settlement":   str(Decimal(str(info.get("settlement") or 0)).quantize(Decimal("0.01"))),
            })

        n = len(rows)
        if n < min_orders:
            continue

        bad = counts["RETURN"] + counts["RTO"]
        settled = counts["DELIVERED"] + bad
        customers.append({
            "customer_name":    newest["customer_name"],
            "customer_address": newest["customer_address"],
            "customer_city":    newest["customer_city"],
            "customer_state":   newest["customer_state"],
            "customer_pincode": newest["customer_pincode"],
            "order_count":      n,
            "total_qty":        total_qty,
            "delivered":        counts["DELIVERED"],
            "returned":         counts["RETURN"],
            "rto":              counts["RTO"],
            "cancelled":        counts["CANCELLED"],
            "pending":          counts["PENDING"],
            # Share of *concluded* orders that came back — pending ones would
            # otherwise flatter the rate.
            "return_rate":      round(bad / settled, 4) if settled else 0.0,
            "net_settlement":   str(settlement.quantize(Decimal("0.01"))),
            "first_ordered":    str(min(r["uploaded_date"] for r in rows if r["uploaded_date"])) if any(r["uploaded_date"] for r in rows) else None,
            "last_ordered":     str(max(r["uploaded_date"] for r in rows if r["uploaded_date"])) if any(r["uploaded_date"] for r in rows) else None,
            "distinct_skus":    sorted({r["sku"] for r in rows if r["sku"]}),
            "is_blocked":       (newest["customer_name"], newest["customer_pincode"]) in blocked_set,
            "orders":           orders,
        })

    if search:
        def hit(c):
            hay = " ".join([
                _norm_customer_text(c["customer_name"]),
                _norm_customer_text(c["customer_address"]),
                _norm_customer_text(c["customer_city"]),
                _norm_customer_text(c["customer_state"]),
                (c["customer_pincode"] or "").lower(),
                " ".join(s.lower() for s in c["distinct_skus"]),
            ])
            return search in hay
        customers = [c for c in customers if hit(c)]

    sorters = {
        "orders":      lambda c: (-c["order_count"], c["customer_name"] or ""),
        "qty":         lambda c: (-c["total_qty"], c["customer_name"] or ""),
        "returns":     lambda c: (-(c["returned"] + c["rto"]), -c["order_count"]),
        "return_rate": lambda c: (-c["return_rate"], -c["order_count"]),
        "last":        lambda c: (c["last_ordered"] or "", ),
        "name":        lambda c: (_norm_customer_text(c["customer_name"]), ),
    }
    key_fn = sorters.get(sort, sorters["orders"])
    customers.sort(key=key_fn, reverse=(sort == "last"))

    total = len(customers)
    start = (page - 1) * page_size
    return Response({
        "total": total,
        "page": page,
        "page_size": page_size,
        "sort": sort,
        "results": customers[start:start + page_size],
        "totals": {
            "customers": total,
            "orders": sum(c["order_count"] for c in customers),
            "repeat_customers": sum(1 for c in customers if c["order_count"] > 1),
            "blocked": sum(1 for c in customers if c["is_blocked"]),
        },
    })


# ══════════════════════════════════════════════════════════════════════════════
# Cost settings — the business owner's own accounting choices
# ══════════════════════════════════════════════════════════════════════════════

@api_view(["GET", "PATCH"])
def cost_settings(request, business_id):
    """
    Read or change how this business charges its own costs.

    Only the owner decides whether a returned or RTO'd order still eats its
    packaging — the data can't answer that. Changing it re-prices every figure
    on the Overview immediately, because profit is computed on read rather than
    stored.
    """
    business = get_authorized_business(request, business_id)
    setting = _cost_setting(business)

    def payload():
        return {
            "packaging_statuses":        list(setting.packaging_statuses or []),
            "exchange_uses_two_packets": setting.exchange_uses_two_packets,
            "sale_price_includes_gst":   setting.sale_price_includes_gst,
            "available_statuses": [
                {"value": v, "label": l}
                for v, l in BusinessCostSetting.PACKAGING_STATUS_CHOICES
            ],
            "updated_at": setting.updated_at,
        }

    if request.method == "GET":
        return Response(payload())

    if not _is_admin(request.user):
        return Response({"error": "Only an admin can change cost settings."},
                        status=status.HTTP_403_FORBIDDEN)

    data = request.data if isinstance(request.data, dict) else {}

    if "packaging_statuses" in data:
        raw = data["packaging_statuses"]
        if not isinstance(raw, list):
            return Response({"error": "packaging_statuses must be a list."},
                            status=status.HTTP_400_BAD_REQUEST)
        allowed = set(BusinessCostSetting.ALL_PACKAGING_STATUSES)
        picked = [str(s).upper() for s in raw]
        unknown = [s for s in picked if s not in allowed]
        if unknown:
            return Response({"error": f"Not an order outcome: {', '.join(unknown)}."},
                            status=status.HTTP_400_BAD_REQUEST)
        # Deduplicate but keep the canonical order, so the stored value reads
        # the same however the checkboxes were clicked.
        setting.packaging_statuses = [
            s for s in BusinessCostSetting.ALL_PACKAGING_STATUSES if s in set(picked)
        ]

    for flag in ("exchange_uses_two_packets", "sale_price_includes_gst"):
        if flag in data:
            setattr(setting, flag, bool(data[flag]))

    setting.updated_by = request.user
    setting.save()
    return Response(payload())


# ══════════════════════════════════════════════════════════════════════════════
# SKU pricing — children on demand, and suggestions for what to link next
# ══════════════════════════════════════════════════════════════════════════════

_SKU_TOKEN_RE = re.compile(r"[^a-z0-9]+")


def _sku_tokens(text):
    """
    Words worth matching on, from a SKU id or a parent name.

    Pure digits are dropped because they are almost always the variant counter
    ("...-003"), which is exactly the part that differs between siblings — the
    one token that must never be what makes two SKUs look related. Two-letter
    fragments go too: they collide constantly and drag unrelated SKUs into
    every suggestion list.
    """
    return {
        t for t in _SKU_TOKEN_RE.split((text or "").lower())
        if len(t) > 2 and not t.isdigit()
    }


@api_view(["GET"])
def parent_price_children(request, business_id, item_id):
    """
    The SKUs under one parent, fetched when that parent is opened.

    Split out of the list endpoint so the catalogue can render immediately and
    pay for children only where somebody looks.
    """
    business = get_authorized_business(request, business_id)
    try:
        parent = ParentItemPrice.objects.get(business=business, item_id=item_id)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    rows = list(
        FinalPrice.objects.filter(business=business, parent=parent)
        .values("id", "sku_id", "item_price", "tax_percent", "packaging_cost",
                "final_price", "parent_opt_out")
        .order_by("sku_id")
    )

    # How often each child actually sells — the reason to care about one child
    # over another when a parent has twenty.
    sku_ids = [r["sku_id"] for r in rows]
    counts = dict(
        Order.objects.filter(business=business, sku__in=sku_ids)
        .values_list("sku").annotate(n=Count("sku")).values_list("sku", "n")
    )

    # Units actually delivered per child, on the same basis as
    # /parent-prices/sales/ — deduplicated to one row per sub-order, DELIVERED
    # only. order_count above counts every raw order row in any state; this is
    # the number that represents real sales.
    units_sold = _SkuMap()
    delivered_rows = (
        Order.latest_per_order(base_qs=Order.objects.filter(business=business, sku__in=sku_ids))
        .filter(reason_for_credit_entry__iexact="DELIVERED")
        .values_list("sku", "quantity")
    )
    for sku, qty in delivered_rows:
        units_sold[sku] = units_sold.get(sku, 0) + (qty or 1)

    # The Meesho identifiers a price sheet needs. Carried here so the UI can
    # show, before anything is generated, which SKUs can actually be repriced.
    # One SKU can appear under several variations, and each is its own line in
    # Meesho's template.
    catalog = {k: [vars(x) for x in v] for k, v in _meesho_ids(business).items()}

    for r in rows:
        r["order_count"] = counts.get(r["sku_id"], 0)
        r["units_sold"] = units_sold.get(r["sku_id"], 0)
        r["meesho"] = catalog.get(_sku_key(r["sku_id"]), [])

    return Response({
        "parent": parent.item_id,
        "results": rows,
        "sheet_ready": sum(1 for r in rows if r["meesho"]),
    })


@api_view(["GET"])
def parent_price_sales(request, business_id):
    """
    What each parent group has actually SOLD — delivered units, revenue and
    the last date anything moved.

    Deliberately its own endpoint rather than extra columns on
    /parent-prices/: that list is polled every few seconds and has to paint
    immediately, while this walks the order history and only changes when a
    new order report is uploaded. The Pricing tab fetches the two separately
    and joins them by item_id, so a slow sales roll-up never delays the
    catalogue.

    "Sold" means DELIVERED and nothing else. Orders are deduplicated to one
    row per sub-order first (Order.latest_per_order), so an order that went
    SHIPPED -> DELIVERED is counted once, and one that went
    DELIVERED -> RTO_COMPLETE is not counted at all — its latest state is no
    longer a sale. Cancellations and returns never appear.
    """
    business = get_authorized_business(request, business_id)

    # sku -> parent item_id. Keyed through _SkuMap because the order export's
    # spelling of a SKU and the pricing row's spelling differ in case often
    # enough to matter (see _sku_key).
    parent_by_sku = _SkuMap(
        FinalPrice.objects
        .filter(business=business, parent__isnull=False)
        .values_list("sku_id", "parent__item_id")
    )
    if not parent_by_sku:
        return Response({"results": {}, "total_units": 0, "total_revenue": 0.0})

    agg = {}
    rows = (
        Order.latest_per_order(base_qs=Order.objects.filter(business=business))
        .filter(reason_for_credit_entry__iexact="DELIVERED")
        .values_list("sku", "quantity", "supplier_discounted_price",
                     "supplier_listed_price", "order_date")
    )
    for sku, qty, discounted, listed, order_date in rows.iterator():
        item_id = parent_by_sku.get(sku)
        if item_id is None:
            continue
        a = agg.setdefault(item_id, {
            "units_sold": 0, "orders_delivered": 0,
            "revenue": Decimal("0"), "last_sold": None,
        })
        units = qty or 1
        a["units_sold"] += units
        a["orders_delivered"] += 1
        # Same revenue basis the profit screens use: what Meesho actually
        # listed the item at, falling back to the pre-discount price.
        a["revenue"] += (discounted or listed or Decimal("0")) * units
        if order_date and (a["last_sold"] is None or order_date > a["last_sold"]):
            a["last_sold"] = order_date

    results = {
        item_id: {
            "units_sold": a["units_sold"],
            "orders_delivered": a["orders_delivered"],
            "revenue": float(a["revenue"]),
            "last_sold": a["last_sold"].isoformat() if a["last_sold"] else None,
        }
        for item_id, a in agg.items()
    }
    return Response({
        "results": results,
        "total_units": sum(r["units_sold"] for r in results.values()),
        "total_revenue": sum(r["revenue"] for r in results.values()),
    })


@api_view(["GET"])
def parent_sku_suggestions(request, business_id, item_id):
    """
    Unlinked SKUs that look like they belong to this parent.

    Scored against the parent's name *and* the SKUs already under it, because
    the existing children are the best description of what the family looks
    like: a parent called "Pragi Combo (Set of 2)" with a child
    "combo-pragi-set-00100887" tells you far more than the name alone.

    The score is the share of the candidate's own words the family explains, so
    a short SKU that matches entirely ranks above a long one that matches on a
    single common word. Anything the owner has opted out of never appears.
    """
    business = get_authorized_business(request, business_id)
    try:
        parent = ParentItemPrice.objects.get(business=business, item_id=item_id)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    limit = min(int(request.GET.get("limit", 12) or 12), 50)

    children = list(
        FinalPrice.objects.filter(business=business, parent=parent)
        .values_list("sku_id", flat=True)
    )
    family = _sku_tokens(parent.item_id)
    for child in children:
        family |= _sku_tokens(child)
    if not family:
        return Response({"parent": parent.item_id, "results": []})

    linked_keys = {
        _sku_key(sku) for sku in
        FinalPrice.objects.filter(business=business, parent__isnull=False)
        .values_list("sku_id", flat=True)
    }
    opted_out = {
        _sku_key(sku) for sku in
        FinalPrice.objects.filter(business=business, parent_opt_out=True)
        .values_list("sku_id", flat=True)
    }

    # Candidates come from both places a linkable SKU can live: priced-but-
    # unparented rows, and SKUs that only exist in the orders table so far.
    candidates = {}
    for sku in FinalPrice.objects.filter(
        business=business, parent__isnull=True, parent_opt_out=False
    ).values_list("sku_id", flat=True):
        candidates[_sku_key(sku)] = {"sku_id": sku, "has_price": True, "order_count": 0}

    for row in (Order.objects.filter(business=business)
                .exclude(sku__isnull=True).exclude(sku="")
                .values("sku").annotate(n=Count("sku"))):
        key = _sku_key(row["sku"])
        if key in linked_keys or key in opted_out:
            continue
        if key in candidates:
            candidates[key]["order_count"] += row["n"]
        else:
            candidates[key] = {"sku_id": row["sku"], "has_price": False,
                               "order_count": row["n"]}

    scored = []
    for key, cand in candidates.items():
        if key in linked_keys or key in opted_out:
            continue
        tokens = _sku_tokens(cand["sku_id"])
        if not tokens:
            continue
        shared = tokens & family
        if not shared:
            continue
        score = len(shared) / len(tokens)
        scored.append({**cand, "score": round(score, 3),
                       "matched": sorted(shared)})

    # Best match first; among equals, the SKU that actually sells.
    scored.sort(key=lambda r: (-r["score"], -r["order_count"], r["sku_id"]))
    return Response({"parent": parent.item_id, "results": scored[:limit]})


@api_view(["POST"])
def sku_parent_opt_out(request, business_id):
    """
    Mark a SKU as never wanting a parent, or put it back in the pile.

    Creates the FinalPrice row when the SKU has only ever been seen in orders,
    because the decision has to outlive the order list that surfaced it.

    Body: {"sku_id": "...", "opt_out": true|false}
    """
    business = get_authorized_business(request, business_id)
    sku_id = str(request.data.get("sku_id") or "").strip()
    if not sku_id:
        return Response({"error": "sku_id is required."}, status=status.HTTP_400_BAD_REQUEST)
    opt_out = bool(request.data.get("opt_out", True))

    row = FinalPrice.objects.filter(business=business, sku_id__iexact=sku_id).first()
    if row is None:
        if not opt_out:
            return Response({"sku_id": sku_id, "opt_out": False})
        row = FinalPrice.objects.create(business=business, sku_id=sku_id)

    if opt_out and row.parent_id:
        return Response(
            {"error": f"'{row.sku_id}' is linked to {row.parent.item_id}. Unlink it first."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    row.parent_opt_out = opt_out
    row.save(update_fields=["parent_opt_out"])
    return Response({"sku_id": row.sku_id, "opt_out": row.parent_opt_out})


@api_view(["GET"])
def unpriced_skus(request, business_id):
    """
    SKUs that appear in orders but have no purchase price on file.

    The pricing screen used to get this list out of /profit/, which runs the
    whole P&L engine — nearly four seconds of settlement maths to produce a
    handful of SKU names. Two queries answer the same question.
    """
    business = get_authorized_business(request, business_id)

    # "Priced" means a FinalPrice row exists at all — the same test /profit/
    # applies when it decides an order can't be costed. A row with a blank
    # amount is a different problem (fix the number, not the link) and would
    # only make this list mean two things at once.
    priced = {
        _sku_key(sku) for sku in
        FinalPrice.objects.filter(business=business).values_list("sku_id", flat=True)
    }

    # Both places a SKU can appear. /profit/ resolves each order as
    # `Order.sku or OrderPayment.supplier_sku`, so counting only the orders
    # table would under-report every SKU that arrived on a payment sheet
    # without a matching order row.
    counts = {}
    for qs, field in (
        (Order.objects.filter(business=business), "sku"),
        (OrderPayment.objects.filter(business=business), "supplier_sku"),
    ):
        for row in (qs.exclude(**{f"{field}__isnull": True}).exclude(**{field: ""})
                      .values(field).annotate(n=Count(field))):
            sku = row[field]
            if _sku_key(sku) in priced:
                continue
            counts[sku] = counts.get(sku, 0) + row["n"]

    out = [{"sku_id": sku, "order_count": n} for sku, n in counts.items()]
    out.sort(key=lambda r: (-r["order_count"], r["sku_id"]))
    return Response({"results": out, "count": len(out)})


# ══════════════════════════════════════════════════════════════════════════════
# Meesho MSP sheet — one format, shared by everything that emits one
# ══════════════════════════════════════════════════════════════════════════════

# Meesho rejects the upload if the header row differs, so this lives in exactly
# one place. Anything that writes an MSP sheet goes through the two helpers
# below rather than repeating the column list.
_MSP_HEADERS = [
    "Catalog ID",
    "Product ID",
    "Variation Name",
    "Variation ID",
    "New Meesho Selling Price (MSP)",
    "Wrong/Defective Return Price (WDRP) (if catalog is part of WDRP)",
    "New Maximum Retail Price (MRP) (Optional)",
]
_MSP_WIDTHS = [14, 14, 20, 14, 32, 50, 35]


def _new_msp_workbook():
    """An empty workbook with Meesho's bulk-price header row already written."""
    import openpyxl
    from openpyxl.styles import Font, PatternFill, Alignment

    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "MSP Update"
    ws.append(_MSP_HEADERS)

    fill = PatternFill("solid", fgColor="4F46E5")
    font = Font(bold=True, color="FFFFFF")
    for cell in ws[1]:
        cell.font = font
        cell.fill = fill
        cell.alignment = Alignment(horizontal="center", vertical="center")

    for i, w in enumerate(_MSP_WIDTHS, 1):
        ws.column_dimensions[openpyxl.utils.get_column_letter(i)].width = w
    return wb, ws


def _append_msp_row(ws, inv, msp, wdrp=None, mrp=None):
    """One line of the sheet: the ids come from us, the prices from the seller."""
    ws.append([
        inv.catalog_id,
        inv.product_id,
        inv.variation or "Free Size",
        inv.variation_id,
        float(msp) if msp is not None else "",
        float(wdrp) if wdrp is not None else "",
        float(mrp) if mrp is not None else "",
    ])


def _meesho_ids(business):
    """
    {SKU key: [ids…]} — every Meesho catalog / product / variation a business
    lists each SKU under, as the sync last read its Inventory page (live and
    paused alike; kept up to date by itself), else as Meesho Stock holds it
    (an uploaded inventory sheet). Each item has catalog_id, product_id,
    variation, variation_id — and, from the sync, what Meesho shows now:
    selling_price, inventory, archived (paused), name, image_url, seen_at;
    sku is the SKU as Meesho spells it.
    """
    from types import SimpleNamespace
    from .models import MeeshoListing
    out, seen = {}, set()
    for sku, cid, pid, variation, vid, price, stock, archived, name, image, seen_at in (
            MeeshoListing.objects.filter(account__business=business).exclude(sku_id="")
            .order_by("catalog__catalog_id", "product_id")
            .values_list("sku_id", "catalog__catalog_id", "product_id", "variation", "variation_id",
                         "selling_price", "inventory", "archived", "name", "image_url", "seen_at")):
        seen.add((pid, vid))
        item = SimpleNamespace(catalog_id=cid, product_id=pid, variation=variation or "Free Size", variation_id=vid,
                               sku=meesho_sku(sku, variation), selling_price=price, inventory=stock, archived=archived,
                               name=name or "", image_url=image or "", seen_at=seen_at)
        for key in {_sku_key(item.sku), _sku_key(sku)}:
            out.setdefault(key, []).append(item)
    for inv in MeeshoInventory.objects.filter(business=business).exclude(style_id=""):
        if (inv.product_id, inv.variation_id) in seen:
            continue
        item = SimpleNamespace(catalog_id=inv.catalog_id, product_id=inv.product_id, variation=inv.variation or "Free Size",
                               variation_id=inv.variation_id, sku=meesho_sku(inv.style_id, inv.variation), selling_price=None,
                               inventory=inv.system_stock_count, archived=False, name=inv.product_name or "", image_url="", seen_at=None)
        for key in {_sku_key(item.sku), _sku_key(inv.style_id)}:
            out.setdefault(key, []).append(item)
    return out


def sync_meesho_skus(business):
    """
    Every SKU the business lists on Meesho gets a row in SKU Pricing — unpriced
    and unlinked, ready to link to its parent — when it has none (matched as
    orders are, by _sku_key). Returns how many were added.
    """
    from .models import MeeshoListing
    have = {_sku_key(s) for s in FinalPrice.objects.filter(business=business).values_list("sku_id", flat=True)}
    new = {}
    for raw, variation in (MeeshoListing.objects.filter(account__business=business).exclude(sku_id="")
                           .values_list("sku_id", "variation")):
        sku = meesho_sku(raw, variation)[:200]
        key = _sku_key(sku)
        if sku and key not in have and _sku_key(raw) not in have and key not in new:
            new[key] = sku
    if new:
        from .api_cache import deferred_bumps
        with deferred_bumps(business.pk):
            FinalPrice.objects.bulk_create([FinalPrice(business=business, sku_id=s) for s in new.values()], ignore_conflicts=True)
    # Every SKU under a parent in one business goes under the parent of the same name in the others (the
    # ones just added included) — pricing_sync.align_group; it never raises the inventory read.
    try:
        from . import pricing_sync
        pricing_sync.align_group(business)
    except Exception:                                    # noqa: BLE001
        import logging
        logging.getLogger(__name__).exception("aligning SKUs across businesses failed")
    return len(new)


def _parent_msp_sheet(business, parent, rows, inventory_business):
    """
    The Meesho price sheet for chosen SKUs under one parent: (workbook, rows
    written, skipped with why). The ids come from `inventory_business`'s own
    synced Meesho inventory — the business the change is for.
    """
    # Only SKUs actually under this parent — the sheet is per parent, and a
    # typo'd SKU silently repricing something else would be the worst outcome.
    # Under this parent here, or under the same parent (same id) in the business
    # the change is for — so each business's SKUs go out with its own ids.
    own = {
        _sku_key(sku): sku for sku in
        FinalPrice.objects.filter(DQ(business=business, parent=parent)
                                  | DQ(business=inventory_business, parent__item_id=parent.item_id))
        .values_list("sku_id", flat=True)
    }

    inventory = _meesho_ids(inventory_business)

    wb, ws = _new_msp_workbook()
    written, skipped = 0, []
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = _sku_key(str(row.get("sku_id") or ""))
        if key not in own:
            skipped.append({"sku_id": row.get("sku_id"), "why": "not under this parent"})
            continue
        matches = inventory.get(key) or []
        if not matches:
            skipped.append({"sku_id": own[key], "why": f"not in {inventory_business.name}'s Meesho inventory"})
            continue
        msp = safe_decimal(row.get("msp"))
        if msp is None:
            skipped.append({"sku_id": own[key], "why": "no price given"})
            continue
        for inv in matches:
            _append_msp_row(ws, inv, msp, safe_decimal(row.get("wdrp")), safe_decimal(row.get("mrp")))
            written += 1
    return wb, written, skipped


def _ticket_fields(request):
    """The ticket's description, reason, callback number and email from a request — or an error Response."""
    from . import meesho_price_ticket as pt
    d = request.data if isinstance(request.data, dict) else {}
    out = {
        "description": str(d.get("description") or "").strip() or "I want to change the price of these catalogs.",
        "reason": str(d.get("reason") or "raw_material_cost_increase").strip(),
        "callback_number": "".join(ch for ch in str(d.get("callback_number") or "") if ch.isdigit())[-10:],
        "email": str(d.get("email") or "").strip(),
    }
    if out["reason"] not in pt.REASONS:
        return None, Response({"error": "Pick the reason from the list."}, status=status.HTTP_400_BAD_REQUEST)
    if len(out["callback_number"]) != 10:
        return None, Response({"error": "Give a 10-digit callback number."}, status=status.HTTP_400_BAD_REQUEST)
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", out["email"]):
        return None, Response({"error": "Give the email Meesho should reply to."}, status=status.HTTP_400_BAD_REQUEST)
    return out, None


def _ticket_target(request, business, raw_id):
    """The business the price change is for — one this person may use, with a connected Meesho account."""
    from .models import MeeshoAccount
    try:
        target_id = int(raw_id)
    except (TypeError, ValueError):
        return None, None, Response({"error": "Choose the business this price change is for."}, status=status.HTTP_400_BAD_REQUEST)
    target = next((b for b in accessible_businesses(request, include=business) if b.pk == target_id), None)
    account = MeeshoAccount.objects.filter(business_id=target_id).select_related("business").first() if target else None
    if not target or not account:
        return None, None, Response({"error": "That business has no Meesho account here."}, status=status.HTTP_400_BAD_REQUEST)
    return target, account, None


def _send_price_ticket(request, account, wb, filename, written, skipped, what):
    from io import BytesIO
    from . import meesho_price_ticket as pt
    fields, err = _ticket_fields(request)
    if err:
        return err
    buf = BytesIO()
    wb.save(buf)
    run = pt.submit(account, filename, buf.getvalue(), user=request.user, rows=written, what=what, **fields)
    body = {"run": pt.run_json(run), "rows": written, "skipped": skipped}
    if run.status != "OK":
        return Response({**body, "error": run.message}, status=status.HTTP_502_BAD_GATEWAY)
    return Response(body, status=status.HTTP_201_CREATED)


def _num(v):
    return float(v) if v is not None else None


@api_view(["GET"])
def parent_price_everywhere(request, business_id, item_id):
    """
    One product (parent) in every business this person has: each business's
    SKUs under that parent id — and any SKU of the same name it lists on Meesho
    but hasn't linked — with what Meesho shows now (catalog / product /
    variation ids, selling price, stock, paused) and our cost, so a price
    change is made knowing both. Grouped by business, with when its Meesho
    inventory was last read.
    """
    from .meesho_sync import KIND_INVENTORY, STUCK_AFTER
    from .models import MeeshoAccount, MeeshoListing, MeeshoSyncRun
    business = get_authorized_business(request, business_id)
    try:
        here = ParentItemPrice.objects.get(business=business, item_id=item_id)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)
    businesses = accessible_businesses(request, include=business)
    parents = {p.business_id: p for p in ParentItemPrice.objects.filter(business__in=businesses, item_id=item_id)}
    linked = list(FinalPrice.objects.filter(business__in=businesses, parent__item_id=item_id)
                  .values("business_id", "sku_id", "final_price"))
    keys = {_sku_key(r["sku_id"]) for r in linked}
    accounts = {a.business_id: a for a in MeeshoAccount.objects.filter(business__in=businesses)}
    busy = [MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING]
    out = []
    for b in sorted(businesses, key=lambda x: (x.pk != business.pk, x.name)):
        parent = parents.get(b.pk)
        ids = _meesho_ids(b)
        prices = {_sku_key(fp.sku_id): fp for fp in FinalPrice.objects.filter(business=b).only("sku_id", "final_price", "parent_id")
                  if _sku_key(fp.sku_id) in keys}
        rows = []
        for key in sorted(keys):
            fp, listings = prices.get(key), ids.get(key, [])
            if not fp and not listings:
                continue
            cost = (fp.final_price if fp and fp.final_price else None) or (parent.final_price if parent else None) or here.final_price
            rows.append({
                "sku_id": fp.sku_id if fp else listings[0].sku,
                "linked": bool(fp and parent and fp.parent_id == parent.pk),
                "cost": _num(cost),
                "meesho": [{"catalog_id": m.catalog_id, "product_id": m.product_id, "variation": m.variation,
                            "variation_id": m.variation_id, "selling_price": _num(m.selling_price), "inventory": m.inventory,
                            "archived": m.archived, "name": m.name, "image_url": m.image_url} for m in listings],
            })
        if not rows:
            continue
        account = accounts.get(b.pk)
        read = (MeeshoListing.objects.filter(account=account).order_by("-seen_at").values_list("seen_at", flat=True).first()
                if account else None)
        out.append({
            "business_id": b.pk, "business_name": b.name,
            "connected": bool(account and account.status == MeeshoAccount.STATUS_ACTIVE),
            "parent_cost": _num(parent.final_price if parent else None), "has_parent": bool(parent),
            "meesho_read_at": read,
            "syncing": bool(account) and MeeshoSyncRun.objects.filter(
                account=account, kind=KIND_INVENTORY, status__in=busy, queued_at__gte=timezone.now() - STUCK_AFTER).exists(),
            "rows": rows,
        })
    return Response({"parent": item_id, "cost": _num(here.final_price), "businesses": out})


@api_view(["POST"])
def parent_price_everywhere_sync(request, business_id, item_id):
    """Read the Meesho inventory of every business of this person again (ids, prices, stock)."""
    from . import meesho_sync
    from .models import MeeshoAccount, MeeshoSyncRun
    business = get_authorized_business(request, business_id)
    businesses = accessible_businesses(request, include=business)
    live = list(MeeshoAccount.objects.filter(business__in=businesses, status=MeeshoAccount.STATUS_ACTIVE))
    if not live:
        return Response({"error": "No connected Meesho account — connect one under Meesho → Settings."},
                        status=status.HTTP_400_BAD_REQUEST)
    queued = 0
    try:
        for a in live:
            _, fresh = meesho_sync._queue_run(a, meesho_sync.KIND_INVENTORY, MeeshoSyncRun.TRIGGER_MANUAL)
            queued += int(fresh)
    except meesho_sync.SyncNotConfigured as exc:
        return Response({"error": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    return Response({"queued": queued, "accounts": len(live)}, status=status.HTTP_202_ACCEPTED)


@api_view(["POST"])
def parent_price_ticket(request, business_id, item_id):
    """
    Admin: send a parent's price change straight to Meesho — the same sheet
    as Download price sheet, for the business chosen (its own catalog ids),
    attached to a Support ticket. Body: {target_business, rows, description,
    reason, callback_number, email}.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can send price changes to Meesho."}, status=status.HTTP_403_FORBIDDEN)
    try:
        parent = ParentItemPrice.objects.get(business=business, item_id=item_id)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)
    d = request.data if isinstance(request.data, dict) else {}
    rows = d.get("rows")
    if not isinstance(rows, list) or not rows:
        return Response({"error": "Pick at least one SKU."}, status=status.HTTP_400_BAD_REQUEST)
    target, account, err = _ticket_target(request, business, d.get("target_business"))
    if err:
        return err
    wb, written, skipped = _parent_msp_sheet(business, parent, rows, target)
    if not written:
        return Response({"error": f"Nothing to send — none of these SKUs are in {target.name}'s Meesho inventory.",
                         "skipped": skipped}, status=status.HTTP_400_BAD_REQUEST)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", parent.item_id)[:60] or "parent"
    return _send_price_ticket(request, account, wb, f"msp_{safe_name}.xlsx", written, skipped, f"parent {parent.item_id}")


@api_view(["POST"])
def meesho_price_update_ticket(request, business_id):
    """
    Admin: send this business's Price Update sheet (the rows with a new MSP)
    straight to Meesho as a Support ticket. Body: {target_business (must be
    this business — confirmed on screen), description, reason, callback_number, email}.
    """
    business = get_authorized_business(request, business_id)
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can send price changes to Meesho."}, status=status.HTTP_403_FORBIDDEN)
    d = request.data if isinstance(request.data, dict) else {}
    if str(d.get("target_business")) != str(business.pk):
        return Response({"error": f"Confirm the business: this sheet is {business.name}'s."}, status=status.HTTP_400_BAD_REQUEST)
    target, account, err = _ticket_target(request, business, business.pk)
    if err:
        return err
    wb, ws = _new_msp_workbook()
    written = 0
    for pu in (MeeshoPriceUpdate.objects.filter(business=business, new_msp__isnull=False)
               .select_related("inventory").order_by("inventory__serial_no")):
        _append_msp_row(ws, pu.inventory, pu.new_msp, pu.new_wdrp, pu.new_mrp)
        written += 1
    if not written:
        return Response({"error": "No new prices set — enter a New MSP first."}, status=status.HTTP_400_BAD_REQUEST)
    return _send_price_ticket(request, account, wb, "meesho_price_update.xlsx", written, [], "the Price Update sheet")


@api_view(["GET"])
def meesho_price_tickets(request, business_id):
    """The businesses a price change can be sent for, the known reasons, and the recent tickets."""
    from . import meesho_price_ticket as pt
    from .models import MeeshoAccount, MeeshoSyncRun
    business = get_authorized_business(request, business_id)
    mine = [b.pk for b in accessible_businesses(request, include=business)]
    accounts = list(MeeshoAccount.objects.filter(business_id__in=mine).select_related("business"))
    return Response({
        "is_admin": _is_admin(request.user),
        "businesses": [{"id": a.business_id, "name": a.business.name, "connected": a.status == MeeshoAccount.STATUS_ACTIVE}
                       for a in accounts],
        "reasons": [{"key": k, "label": v} for k, v in pt.REASONS.items()],
        "tickets": [pt.run_json(r) for r in MeeshoSyncRun.objects.filter(account__in=accounts, kind=pt.KIND)
                    .select_related("account__business").order_by("-queued_at")[:20]],
    })


@api_view(["POST"])
def parent_price_sheet(request, business_id, item_id):
    """
    Build a ready-to-upload Meesho price sheet for chosen SKUs under one parent.

    The seller picks the SKUs and types the new prices; every identifier Meesho
    needs — catalog id, product id, variation and variation id — is looked up
    here from the inventory already in the system, because those are the fields
    nobody can be expected to retype without error.

    A SKU that Meesho lists under two variations produces two lines, since the
    template is keyed by variation rather than by SKU.

    Body: {"rows": [{"sku_id": "...", "msp": 499, "wdrp": 150, "mrp": 999}, ...]}
    """
    from io import BytesIO
    from django.http import HttpResponse

    business = get_authorized_business(request, business_id)
    try:
        parent = ParentItemPrice.objects.get(business=business, item_id=item_id)
    except ParentItemPrice.DoesNotExist:
        return Response({"error": "Parent not found."}, status=status.HTTP_404_NOT_FOUND)

    payload = request.data if isinstance(request.data, dict) else {}
    rows = payload.get("rows")
    if not isinstance(rows, list) or not rows:
        return Response({"error": "Pick at least one SKU."}, status=status.HTTP_400_BAD_REQUEST)

    # For the business chosen (its own Meesho ids) — this one unless said otherwise.
    target = business
    if payload.get("target_business") not in (None, "", business.pk, str(business.pk)):
        target = next((b for b in accessible_businesses(request, include=business)
                       if str(b.pk) == str(payload.get("target_business"))), None)
        if not target:
            return Response({"error": "That business isn't one of yours."}, status=status.HTTP_403_FORBIDDEN)
    wb, written, skipped = _parent_msp_sheet(business, parent, rows, target)
    if not written:
        return Response(
            {"error": "Nothing to write.", "skipped": skipped},
            status=status.HTTP_400_BAD_REQUEST,
        )

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", parent.item_id)[:60] or "parent"
    resp = HttpResponse(
        buf.read(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    resp["Content-Disposition"] = f'attachment; filename="msp_{safe_name}.xlsx"'
    # The UI reads these to report what didn't make it into the file.
    resp["X-Rows-Written"] = str(written)
    resp["X-Rows-Skipped"] = str(len(skipped))
    return resp
