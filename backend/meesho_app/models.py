from datetime import timedelta
from decimal import Decimal

from django.db import models
from django.utils import timezone

class ParentItemPrice(models.Model):
    # item_id is unique per business (not globally) so the same parent id can
    # exist in more than one business — see unique_together below.
    item_id = models.CharField(max_length=200, db_index=True)
    item_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    tax_percent = models.IntegerField(null=True, blank=True)
    packaging_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    final_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    # Loss-recovery buffer, ₹ per unit sold. Not part of the price the product is
    # bought at — it is an extra amount set aside on every unit that sells, to
    # recover what returns and other losses cost. Profit deducts it (as part of
    # the item cost) on delivered / exchanged / claimed orders; see
    # views.compute_order_net.
    buffer_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    # A pasted Meesho catalog image URL — not an upload, so there's nothing to
    # store or serve ourselves. Left blank, the parent just has no photo yet;
    # the frontend shows a "no image" badge instead of a broken thumbnail.
    image_url = models.URLField(max_length=1000, null=True, blank=True)
    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "parent_item_price"
        ordering = ["item_id"]
        unique_together = [("business", "item_id")]
    def __str__(self):
        return self.item_id


class MasterItem(models.Model):
    """
    A unique base product in this business's master price list — "Katori" at
    ₹30, "Plate" at ₹110. A parent SKU is built from one or more of these
    (see MasterItemComponent) instead of being priced by hand, so raising
    "Katori" from ₹30 to ₹35 recomputes every parent that uses it, and every
    FinalPrice child under each of those — see meesho_app/master_pricing.py.

    Deliberately not chainable (a MasterItem can't itself be built from other
    MasterItems, and a ParentItemPrice can never be used as a MasterItem) —
    master -> parent is the one dependency direction that exists, so there's
    no cycle to guard against by construction, not by convention.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="master_items")
    name = models.CharField(max_length=200, db_index=True)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    notes = models.CharField(max_length=500, blank=True)
    # A pasted catalog/product image URL — same convention as
    # ParentItemPrice.image_url: nothing uploaded or stored, just the link.
    image_url = models.URLField(max_length=1000, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "master_item"
        ordering = ["name"]
        unique_together = [("business", "name")]

    def __str__(self):
        return self.name


class MasterItemPriceHistory(models.Model):
    """One unit-price change for a master item — "Katori went from ₹30 to ₹35
    on 1 Oct".

    The same idea as ParentPriceHistory, one level further up the chain: a
    master item's price is the thing that actually moves (the supplier raised
    it), and every parent built from it is supposed to follow. Without a trail
    there is no answer to "when did Katori go up, and by how much" — the old
    number is simply overwritten, and so is the reason for every downstream
    parent price being what it is.

    The latest entry by effective_from IS the master item's current
    unit_price: adding, editing or removing an entry writes that back onto
    MasterItem.unit_price, whose post_save then cascades to every parent built
    from it exactly as a hand edit does (see master_pricing.py).
    """

    master_item = models.ForeignKey(
        MasterItem, on_delete=models.CASCADE, related_name="price_history",
    )
    effective_from = models.DateField()
    unit_price = models.DecimalField(max_digits=12, decimal_places=2)
    notes = models.CharField(max_length=500, blank=True)
    # The price the first recorded change replaced, kept just before it (see
    # master_pricing.record_price) — not a change anyone entered.
    opening = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "master_item_price_history"
        # One price per day per item — a correction on the same day replaces
        # that day's entry instead of stacking a second one beside it.
        unique_together = [("master_item", "effective_from")]
        ordering = ["effective_from"]

    def __str__(self):
        return f"{self.master_item_id} from {self.effective_from}: ₹{self.unit_price}"


class MasterItemComponent(models.Model):
    """One line of a parent SKU's bill of materials: `quantity` units of
    `master_item` go into one unit of `parent`. Whenever a parent has any
    components, its item_price IS the sum of quantity * master_item.unit_price
    across all of them — manual edits to that parent's own item_price are
    recomputed away the next time anything in the sum changes."""

    parent = models.ForeignKey(ParentItemPrice, on_delete=models.CASCADE, related_name="master_components")
    master_item = models.ForeignKey(MasterItem, on_delete=models.PROTECT, related_name="used_in")
    quantity = models.DecimalField(max_digits=10, decimal_places=3, default=1)

    class Meta:
        db_table = "master_item_component"
        unique_together = [("parent", "master_item")]
        ordering = ["id"]

    def __str__(self):
        return f"{self.quantity} x {self.master_item.name} -> {self.parent.item_id}"


class FinalPrice(models.Model):
    """Purchase price per SKU — used to compute profit vs settlement amount."""

    # sku_id is unique per business (not globally) so the same SKU can exist in
    # more than one business — see unique_together below.
    sku_id = models.CharField(max_length=200, db_index=True)
    item_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    tax_percent = models.IntegerField(null=True, blank=True)
    packaging_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.SET_NULL, null=True,
                                    blank=True,
                                    related_name="sku_prices",
                                    db_column="parent_id",
                                )
    final_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    # Loss-recovery buffer (₹ per unit) for a SKU that has no priced parent. A
    # SKU under a priced parent uses the parent's buffer instead.
    buffer_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    # Some SKUs genuinely have no parent and never will — a one-off, a sample, a
    # discontinued line. Without a way to say so they sit in the "unlinked" pile
    # forever, and every suggestion list keeps offering them, so the pile stops
    # meaning "needs attention". Opting one out hides it from the linking flows
    # without deleting the pricing behind it.
    parent_opt_out = models.BooleanField(
        default=False,
        help_text="Deliberately has no parent — hide it from linking and suggestions.",
    )

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "final_price"
        ordering = ["sku_id"]
        unique_together = [("business", "sku_id")]

    def __str__(self):
        return self.sku_id
        

class OrderPayment(models.Model):
    """
    Maps to 'Order Payments' sheet.
    One logical order can have multiple rows (main delivery row + blank-status
    affiliate-fee / claim-adjustment rows).
    Composite unique key: (business, sub_order_no, payment_date, live_order_status).
    """

    # Order Related Details
    sub_order_no = models.CharField(max_length=100, db_index=True)
    order_date = models.DateTimeField(null=True, blank=True)
    dispatch_date = models.DateField(null=True, blank=True)
    product_name = models.TextField(null=True, blank=True)
    supplier_sku = models.CharField(max_length=200, null=True, blank=True)
    catalog_id = models.BigIntegerField(null=True, blank=True)
    order_source = models.CharField(max_length=200, null=True, blank=True)
    live_order_status = models.CharField(max_length=100, null=True, blank=True)
    product_gst_percent = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    listing_price_incl_taxes = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    quantity = models.IntegerField(null=True, blank=True)

    # Payment Details
    transaction_id = models.CharField(max_length=100, null=True, blank=True)
    payment_date = models.DateField(null=True, blank=True)
    final_settlement_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    # Revenue Details
    price_type = models.CharField(max_length=100, null=True, blank=True)
    total_sale_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    total_sale_return_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    fixed_fee_revenue = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    warehousing_fee = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    return_premium = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    return_premium_of_return = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    # Deductions
    meesho_commission_percentage = models.DecimalField(max_digits=6, decimal_places=4, null=True, blank=True)
    meesho_commission_incl_gst = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    meesho_gold_platform_fee = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    meesho_mall_platform_fee = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    fixed_fee_deduction = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    warehousing_fee_deduction = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    return_shipping_charge = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    gst_compensation_prp_shipping = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    # Other Charges
    shipping_charge_incl_gst = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    other_support_service_charges = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    waivers = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    net_other_support_service_charges = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    gst_on_net_other_support_service_charges = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    # TCS & TDS
    tcs = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    tds_rate_percent = models.DecimalField(max_digits=6, decimal_places=4, null=True, blank=True)
    tds = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    # Recovery, Claims and Compensation
    compensation = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    claims = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    recovery = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    compensation_reason = models.TextField(null=True, blank=True)
    claims_reason = models.TextField(null=True, blank=True)
    recovery_reason = models.TextField(null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    # Last written — by an upload or the Meesho payments read (rows from before
    # this was kept have none: their uploaded_at stands in).
    updated_at = models.DateTimeField(auto_now=True, null=True)
    # Expected, not paid yet: from Meesho's outstanding-payments file, replaced
    # by every read, and by the paid row once Meesho pays it. Counted in the
    # overall profit; the "Settled only" switch leaves it out.
    outstanding = models.BooleanField(default=False, db_index=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "order_payments"
        ordering = ["-order_date"]
        unique_together = [("business", "sub_order_no", "payment_date", "live_order_status")]
        # What the profit / SKU Analysis pages filter and sort on, always within one business.
        indexes = [
            models.Index(fields=["business", "order_date"], name="op_biz_order_date"),
            models.Index(fields=["business", "payment_date"], name="op_biz_payment_date"),
            models.Index(fields=["business", "supplier_sku"], name="op_biz_sku"),
            models.Index(fields=["business", "catalog_id"], name="op_biz_catalog"),
            models.Index(fields=["business", "order_source"], name="op_biz_source"),
            models.Index(fields=["business", "transaction_id"], name="op_biz_txn"),
            models.Index(fields=["business", "live_order_status"], name="op_biz_status"),
        ]

    def __str__(self):
        return self.sub_order_no


class AdsCost(models.Model):
    """Maps to 'Ads Cost' sheet"""

    deduction_duration = models.DateField(null=True, blank=True)
    deduction_date = models.DateField(null=True, blank=True)
    campaign_id = models.CharField(max_length=100, null=True, blank=True)
    ad_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    credits_waivers_discounts = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    ad_cost_incl_credits_waivers = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    gst = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    total_ads_cost = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "ads_cost"
        ordering = ["-deduction_date"]
        constraints = [
            models.UniqueConstraint(
                fields=["business", "deduction_duration", "deduction_date", "campaign_id"],
                name="unique_ads_cost_entry",
            )
        ]

    def __str__(self):
        return f"Ad: {self.campaign_id} on {self.deduction_date}"


class ParentPriceHistory(models.Model):
    """One price-change entry for a parent SKU. effective_from tells when this price took effect."""
    parent = models.ForeignKey(
        ParentItemPrice, on_delete=models.CASCADE,
        related_name="price_history", db_column="parent_id",
    )
    effective_from = models.DateField()
    item_price = models.DecimalField(max_digits=12, decimal_places=2)
    tax_percent = models.IntegerField(default=0)
    packaging_cost = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    final_price = models.DecimalField(max_digits=12, decimal_places=2)
    notes = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "parent_price_history"
        unique_together = [("parent", "effective_from")]
        ordering = ["effective_from"]

    def __str__(self):
        return f"{self.parent_id} from {self.effective_from}: ₹{self.final_price}"


class ReferralPayment(models.Model):
    """Maps to 'Referral Payments' sheet"""

    reward_id = models.CharField(max_length=200, primary_key=True)
    payment_date = models.DateField(null=True, blank=True)
    store_name = models.CharField(max_length=200, null=True, blank=True)
    reason = models.TextField(null=True, blank=True)
    net_referral_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    taxes_gst_tds = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "referral_payments"
        ordering = ["-payment_date"]

    def __str__(self):
        return self.reward_id


class CompensationRecovery(models.Model):
    """Maps to 'Compensation and Recovery' sheet"""

    date = models.DateField(null=True, blank=True)
    program_name = models.CharField(max_length=200, null=True, blank=True)
    reason = models.TextField(null=True, blank=True)
    amount_incl_gst = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "compensation_recovery"
        ordering = ["-date"]

    def __str__(self):
        return f"{self.program_name} on {self.date}"


class Order(models.Model):
    REASON_CHOICES = [
        ("DELIVERED", "Delivered"),
        ("RTO_COMPLETE", "RTO Complete"),
        ("CANCELLED", "Cancelled"),
    ]

    reason_for_credit_entry = models.CharField(max_length=50, blank=True, null=True)
    sub_order_no    = models.CharField(max_length=100, db_index=True)
    catalog_id      = models.BigIntegerField(null=True, blank=True)
    order_date      = models.DateField(null=True, blank=True)
    order_source    = models.CharField(max_length=100, blank=True, null=True)
    customer_state  = models.CharField(max_length=100, blank=True, null=True)
    product_name    = models.TextField(blank=True, null=True)
    sku             = models.CharField(max_length=255, blank=True, null=True)
    size            = models.CharField(max_length=50, blank=True, null=True)
    quantity        = models.PositiveIntegerField(default=1)
    supplier_listed_price      = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    supplier_discounted_price  = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    packet_id       = models.CharField(max_length=100, blank=True, null=True)
    # The product photo Meesho shows on the order (from the panel sync).
    meesho_image_url = models.URLField(max_length=500, blank=True, null=True)
    created_at      = models.DateTimeField(auto_now_add=True)
    updated_at      = models.DateTimeField(auto_now=True)

    @classmethod
    def latest_per_order(cls, base_qs=None):
        """
        Return one row per (business, sub_order_no) — its current status: the
        most recent entry by order_date, then created_at, then id. The latest
        row is chosen across all of the order's rows, so pre-filtering base_qs
        (by date, status…) keeps an order only when its *current* row matches —
        an order that has moved on from Ready to Ship never shows as one.
        """
        from django.db.models import OuterRef, Subquery
        qs = base_qs if base_qs is not None else cls.objects.all()
        latest_id = (
            cls.objects.filter(business_id=OuterRef("business_id"), sub_order_no=OuterRef("sub_order_no"))
            .order_by("-order_date", "-created_at", "-id")
            .values("id")[:1]
        )
        return qs.filter(id=Subquery(latest_id))

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "orders"
        ordering = ["-order_date"]
        unique_together = [("business", "sub_order_no", "reason_for_credit_entry", "order_date")]
        indexes = [
            models.Index(fields=["business", "order_date"], name="ord_biz_order_date"),
            models.Index(fields=["business", "sku"], name="ord_biz_sku"),
            models.Index(fields=["business", "catalog_id"], name="ord_biz_catalog"),
            models.Index(fields=["business", "reason_for_credit_entry"], name="ord_biz_reason"),
        ]

    def __str__(self):
        return self.sub_order_no


class BlockedCustomer(models.Model):
    """
    Customers manually blocked by the seller.
    Matched on customer_name + customer_pincode (same way LabelOrder identifies a person).
    Blocked customers are flagged whenever their labels are parsed.
    """
    customer_name    = models.CharField(max_length=255, db_index=True)
    customer_pincode = models.CharField(max_length=10, db_index=True)
    customer_city    = models.CharField(max_length=100, blank=True)
    customer_state   = models.CharField(max_length=100, blank=True)
    reason           = models.TextField(blank=True)
    blocked_at       = models.DateTimeField(auto_now_add=True)
    is_active        = models.BooleanField(default=True, db_index=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "blocked_customers"
        # Per business: the same shopper can legitimately be blocked by one
        # business and not another.
        unique_together = [("business", "customer_name", "customer_pincode")]
        ordering = ["-blocked_at"]

    def __str__(self):
        return f"{self.customer_name} ({self.customer_pincode})"


class PurchaseBill(models.Model):
    """One purchase transaction / vendor bill."""
    date        = models.DateField()
    seller_name = models.CharField(max_length=255)
    bill_number = models.CharField(max_length=100, blank=True)
    notes       = models.TextField(blank=True)
    created_at  = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "purchase_bills"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        return f"Bill {self.bill_number or self.id} — {self.seller_name} ({self.date})"


class PurchaseItem(models.Model):
    """One line item within a PurchaseBill."""
    bill               = models.ForeignKey(PurchaseBill, on_delete=models.CASCADE, related_name="items")
    parent_sku         = models.ForeignKey(
        ParentItemPrice, on_delete=models.SET_NULL,
        null=True, blank=True, db_column="parent_sku_id",
    )
    product_description = models.CharField(max_length=500, blank=True)
    quantity           = models.PositiveIntegerField()
    price_per_unit     = models.DecimalField(max_digits=10, decimal_places=2)
    is_exchange        = models.BooleanField(default=False)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "purchase_items"

    def __str__(self):
        return f"{self.parent_sku_id} x{self.quantity} ({'exchange' if self.is_exchange else 'purchase'})"


class InventoryAdjustment(models.Model):
    """Manual stock correction — damaged, found, miscounted, etc."""
    REASON_CHOICES = [
        ("DAMAGED",    "Damaged / Written Off"),
        ("FOUND",      "Stock Found / Recount"),
        ("CORRECTION", "Inventory Correction"),
        ("LOST",       "Lost / Stolen"),
        ("RETURN",     "Customer Return (non-Meesho)"),
        ("OTHER",      "Other"),
    ]
    parent_sku = models.ForeignKey(
        ParentItemPrice, on_delete=models.CASCADE,
        related_name="inventory_adjustments", db_column="parent_sku_id",
    )
    quantity   = models.IntegerField()  # positive = add stock, negative = remove stock
    reason     = models.CharField(max_length=50, choices=REASON_CHOICES, default="OTHER")
    notes      = models.TextField(blank=True)
    date       = models.DateField()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "inventory_adjustments"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        sign = "+" if self.quantity >= 0 else ""
        return f"{self.parent_sku_id} {sign}{self.quantity} ({self.reason}) on {self.date}"


class ConsumableItem(models.Model):
    """Master list of operational consumables: polythene bags, bubble wrap, stationery, etc."""
    CATEGORY_CHOICES = [
        ("POLYTHENE",   "Polythene / Plastic Bags"),
        ("BUBBLE_WRAP", "Bubble Wrap"),
        ("STATIONARY",  "Stationery"),
        ("LABELS",      "Shipping Labels / Tape"),
        ("BOX",         "Boxes / Packaging"),
        ("OTHER",       "Other"),
    ]
    UNIT_CHOICES = [
        ("pieces", "Pieces"),
        ("rolls",  "Rolls"),
        ("meters", "Meters"),
        ("grams",  "Grams"),
        ("kgs",    "Kilograms"),
        ("packs",  "Packs"),
        ("boxes",  "Boxes"),
    ]
    name       = models.CharField(max_length=255)
    category   = models.CharField(max_length=20, choices=CATEGORY_CHOICES, default="OTHER")
    unit       = models.CharField(max_length=20, choices=UNIT_CHOICES, default="pieces")
    notes      = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "consumable_items"
        ordering = ["category", "name"]

    def __str__(self):
        return f"{self.name} ({self.get_category_display()})"


class ConsumablePurchase(models.Model):
    """Restocking of a consumable item from a supplier."""
    item           = models.ForeignKey(ConsumableItem, on_delete=models.CASCADE, related_name="purchases")
    date           = models.DateField()
    quantity       = models.DecimalField(max_digits=10, decimal_places=2)
    price_per_unit = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    seller_name    = models.CharField(max_length=255, blank=True)
    notes          = models.TextField(blank=True)
    created_at     = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "consumable_purchases"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        return f"{self.item.name} ×{self.quantity} on {self.date}"


class ConsumableUsage(models.Model):
    """Usage event or 'opening a new package' of a consumable item."""
    EVENT_TYPES = [
        ("USE",   "Used / Consumed"),
        ("OPEN",  "Opened New Package"),
        ("WASTE", "Damaged / Wasted"),
    ]
    item       = models.ForeignKey(ConsumableItem, on_delete=models.CASCADE, related_name="usages")
    date       = models.DateField()
    event_type = models.CharField(max_length=10, choices=EVENT_TYPES, default="USE")
    quantity   = models.DecimalField(max_digits=10, decimal_places=2, default=1)
    notes      = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "consumable_usages"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        return f"{self.item.name} — {self.get_event_type_display()} ×{self.quantity} on {self.date}"


class InventoryLog(models.Model):
    """Immutable audit trail: every inventory-related create / update / delete."""
    ACTION_CHOICES = [
        ("CREATE", "Created"),
        ("UPDATE", "Updated"),
        ("DELETE", "Deleted"),
    ]
    ENTITY_CHOICES = [
        ("PURCHASE",            "Purchase Item"),
        ("ADJUSTMENT",          "Stock Adjustment"),
        ("SKU",                 "Parent SKU"),
        ("CONSUMABLE_PURCHASE", "Consumable Purchase"),
        ("CONSUMABLE_USAGE",    "Consumable Usage"),
        ("CONSUMABLE_ITEM",     "Consumable Item"),
        ("PACKED_STOCK",        "Packed Stock Entry"),
    ]
    entity_type     = models.CharField(max_length=25, choices=ENTITY_CHOICES)
    entity_id       = models.CharField(max_length=50, blank=True)
    action          = models.CharField(max_length=10, choices=ACTION_CHOICES)
    parent_sku_id   = models.CharField(max_length=200, blank=True, db_index=True)
    quantity_change = models.IntegerField(null=True, blank=True)
    description     = models.TextField()
    metadata        = models.JSONField(default=dict, blank=True)
    created_at      = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "inventory_logs"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["parent_sku_id", "-created_at"]),
            models.Index(fields=["entity_type", "-created_at"]),
        ]

    def __str__(self):
        return f"{self.entity_type} {self.action}: {self.description[:60]}"


class LabelOrder(models.Model):
    """
    One row per label (= one shipping order) parsed from an uploaded Meesho labels PDF.
    Primary key is the sub_order_no printed in the Product Details table of each label.
    """

    order_id = models.CharField(max_length=150, primary_key=True)

    # Customer
    customer_name    = models.CharField(max_length=255, blank=True, db_index=True)
    customer_address = models.TextField(blank=True)
    customer_city    = models.CharField(max_length=100, blank=True, db_index=True)
    customer_state   = models.CharField(max_length=100, blank=True, db_index=True)
    customer_pincode = models.CharField(max_length=10, blank=True, db_index=True)

    # Logistics
    courier_name  = models.CharField(max_length=100, blank=True, db_index=True)
    awb_number    = models.CharField(max_length=100, blank=True)
    payment_type  = models.CharField(max_length=20, blank=True)   # "Prepaid" | "COD"
    pickup_date   = models.CharField(max_length=20, blank=True)   # "12/06" as printed on label

    # Product
    sku   = models.CharField(max_length=300, blank=True)
    size  = models.CharField(max_length=100, blank=True)
    qty   = models.PositiveIntegerField(default=1)
    color = models.CharField(max_length=100, blank=True)

    # Dates
    order_date    = models.DateField(null=True, blank=True)        # from invoice section
    uploaded_date = models.DateField(db_index=True)                # date PDF was processed
    # The packing day an admin moved this order to on Order Scan, because it
    # didn't go out on its own day. Null = its packing day is uploaded_date.
    # uploaded_date itself never changes, so the Labels history stays true.
    pack_day      = models.DateField(null=True, blank=True, db_index=True)

    # Which marketplace printed the label. The Meesho and Flipkart tabs each show
    # only their own, so couriers, history and customers never mix.
    platform = models.CharField(max_length=10, default="meesho", db_index=True)

    # Packing tracking
    is_packed     = models.BooleanField(default=False, db_index=True)
    packed_at     = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "label_orders"
        ordering = ["-uploaded_date", "courier_name"]
        indexes = [
            # The packing desk looks every parcel up by the AWB printed on it;
            # without this each scan read the whole labels table.
            models.Index(fields=["business", "awb_number"], name="label_biz_awb_idx"),
        ]

    def __str__(self):
        return f"{self.order_id} | {self.courier_name} | {self.sku}"


class LabelDayReset(models.Model):
    """
    Manual checkpoint for the Labels page's "today" KPI: "everything up to now
    has been handed to the courier — start counting from zero again for the
    rest of this business day." Doesn't touch any LabelOrder row; it only
    moves where label_today_summary starts counting from for this
    (business, business_date) pair, so a second pickup later the same day
    doesn't get lumped in with one already collected.
    """
    business      = models.ForeignKey("accounts.Business", on_delete=models.CASCADE)
    business_date = models.DateField(db_index=True)
    reset_at      = models.DateTimeField(auto_now=True)
    # "all" for the combined dashboard count, else "meesho" / "flipkart" — each
    # marketplace's "today" is reset on its own.
    platform      = models.CharField(max_length=10, default="all")

    class Meta:
        db_table = "label_day_resets"
        unique_together = [("business", "business_date", "platform")]
        ordering = ["-business_date"]

    def __str__(self):
        return f"{self.business_id} reset for {self.business_date} at {self.reset_at}"


class MeeshoInventory(models.Model):
    """
    Mirrors the Meesho inventory sheet (catalog/product/variation level).
    system_stock_count is fetched from Meesho; seller_stock_count is the
    editable 'YOUR STOCK COUNT' column used to push updates back.
    """

    STOCK_TYPE_CHOICES = [
        ("IN_STOCK",     "In Stock"),
        ("OUT_OF_STOCK", "Out of Stock"),
        ("ALL",          "All"),
    ]

    # Not globally unique: Meesho numbers every export from 1, so each business
    # has its own SERIAL NO 1..N. Uniqueness is per business (see Meta).
    serial_no          = models.PositiveIntegerField(db_index=True, help_text="Row identifier from the Meesho sheet")
    catalog_name       = models.CharField(max_length=500)
    catalog_id         = models.BigIntegerField(db_index=True)
    product_name       = models.TextField()
    product_id         = models.BigIntegerField(db_index=True)
    style_id           = models.CharField(max_length=255, blank=True)
    variation_id       = models.BigIntegerField(null=True, blank=True)
    variation          = models.CharField(max_length=255, blank=True)
    stock_type         = models.CharField(max_length=15, choices=STOCK_TYPE_CHOICES, default="ALL")
    system_stock_count = models.IntegerField(default=0, help_text="Current stock count as reported by Meesho")
    seller_stock_count = models.IntegerField(null=True, blank=True, help_text="Seller-edited stock count to push to Meesho")

    uploaded_at        = models.DateTimeField(auto_now_add=True)
    updated_at         = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "meesho_inventory"
        ordering = ["serial_no"]
        unique_together = [("business", "serial_no")]
        indexes = [
            models.Index(fields=["catalog_id"]),
            models.Index(fields=["product_id"]),
        ]

    def __str__(self):
        return f"[{self.serial_no}] {self.catalog_name} — {self.style_id}"


class MeeshoPriceUpdate(models.Model):
    """Stores the new prices a seller wants to push to Meesho for a given inventory item."""
    inventory = models.OneToOneField(
        MeeshoInventory, on_delete=models.CASCADE,
        related_name="price_update",
    )
    new_msp  = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True,
                                   help_text="New Meesho Selling Price")
    new_wdrp = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True,
                                   help_text="Wrong/Defective Return Price")
    new_mrp  = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True,
                                   help_text="New Maximum Retail Price (optional)")
    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "meesho_price_updates"
        ordering = ["inventory__serial_no"]

    def __str__(self):
        return f"PriceUpdate {self.inventory.style_id}: MSP={self.new_msp}"

class ExpenseInvoice(models.Model):
    """A business expense invoice — packaging material and other running costs.

    Line-item based (see ExpenseInvoiceItem); the total is computed from items.
    """
    invoice_no = models.CharField(max_length=100, blank=True)
    vendor     = models.CharField(max_length=255, blank=True)
    title      = models.CharField(max_length=255, blank=True)
    date       = models.DateField()
    notes      = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "expense_invoices"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        return f"Expense {self.invoice_no or self.id} — {self.vendor} ({self.date})"


class ExpenseInvoiceItem(models.Model):
    """One line on an ExpenseInvoice. amount = quantity * unit_rate (computed)."""
    CATEGORY_CHOICES = [
        ("packaging", "Packaging Material"),
        ("other", "Other Expense"),
    ]
    invoice     = models.ForeignKey(ExpenseInvoice, on_delete=models.CASCADE, related_name="items")
    description = models.CharField(max_length=500)
    category    = models.CharField(max_length=20, choices=CATEGORY_CHOICES, default="packaging")
    quantity    = models.DecimalField(max_digits=12, decimal_places=2, default=1)
    unit_rate   = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    gst_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True, default=0)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "expense_invoice_items"

    @property
    def amount(self):
        return (self.quantity or 0) * (self.unit_rate or 0)

    @property
    def gst_amount(self):
        return self.amount * (self.gst_percent or 0) / 100

    @property
    def total_with_gst(self):
        return self.amount + self.gst_amount

    def __str__(self):
        return f"{self.description} ({self.category})"


class TransportCharge(models.Model):
    """A daily transportation / logistics charge for the business."""
    date       = models.DateField()
    amount     = models.DecimalField(max_digits=12, decimal_places=2)
    note       = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "transport_charges"
        ordering = ["-date", "-created_at"]

    def __str__(self):
        return f"Transport {self.date}: ₹{self.amount}"


class Employee(models.Model):
    """A person on the business's payroll — salaried staff, not the
    piecework workers tracked by WorkerTask/WalletEntry (those stay on the
    Team Tasks tab; this is a separate, standalone directory + payment log).
    """
    STATUS_CHOICES = [
        ("active", "Active"),
        ("inactive", "Inactive"),
    ]
    SALARY_TYPE_CHOICES = [
        ("fixed_monthly", "Fixed Monthly"),
        ("piecework", "Piecework"),
        ("daily_wage", "Daily Wage"),
        ("other", "Other"),
    ]
    # Python's date.weekday(): Monday is 0. Stored the same way so the payroll
    # maths can compare against weekday() directly with no translation table.
    WEEKDAY_CHOICES = [
        (0, "Monday"), (1, "Tuesday"), (2, "Wednesday"), (3, "Thursday"),
        (4, "Friday"), (5, "Saturday"), (6, "Sunday"),
    ]

    full_name = models.CharField(max_length=255)
    phone     = models.CharField(max_length=20, blank=True)
    email     = models.EmailField(blank=True)

    designation      = models.CharField(max_length=100, blank=True)
    department       = models.CharField(max_length=100, blank=True)
    date_of_joining  = models.DateField(null=True, blank=True)
    date_of_leaving  = models.DateField(null=True, blank=True)
    status           = models.CharField(max_length=10, choices=STATUS_CHOICES, default="active", db_index=True)
    salary_type      = models.CharField(max_length=20, choices=SALARY_TYPE_CHOICES, default="fixed_monthly")

    # ── Payroll terms ────────────────────────────────────────────────────────
    monthly_salary = models.DecimalField(
        max_digits=12, decimal_places=2, default=Decimal("0"),
        help_text="Gross salary for a full month. Day rate is derived from this.",
    )
    # A per-employee weekly off, because in a warehouse not everyone rests on
    # the same day — the packer may be off Sunday while the lister is off
    # Tuesday. Null means the employee has no fixed weekly off.
    weekly_off_day = models.IntegerField(
        choices=WEEKDAY_CHOICES, null=True, blank=True,
        help_text="Recurring weekly holiday for this employee (paid, not deducted).",
    )
    paid_leave_per_month = models.DecimalField(
        max_digits=4, decimal_places=1, default=Decimal("0"),
        help_text="Leave days per month that are still paid. Leave beyond this is deducted.",
    )

    address_line1 = models.CharField(max_length=255, blank=True)
    address_line2 = models.CharField(max_length=255, blank=True)
    city          = models.CharField(max_length=100, blank=True)
    state         = models.CharField(max_length=100, blank=True)
    pincode       = models.CharField(max_length=10, blank=True)

    account_holder_name = models.CharField(max_length=255, blank=True)
    bank_name            = models.CharField(max_length=255, blank=True)
    account_number       = models.CharField(max_length=40, blank=True)
    ifsc_code             = models.CharField(max_length=15, blank=True)
    upi_id                = models.CharField(max_length=100, blank=True)

    emergency_contact_name  = models.CharField(max_length=255, blank=True)
    emergency_contact_phone = models.CharField(max_length=20, blank=True)

    notes = models.TextField(blank=True)

    business   = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="employees")
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="employees_created")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "employees"
        ordering = ["full_name"]
        indexes = [models.Index(fields=["business", "status"])]

    def __str__(self):
        return self.full_name


class EmployeePayment(models.Model):
    """One payment actually made to an employee — an append-only ledger row,
    the same shape/intent as WalletSettlement but for directory employees.
    """
    PAYMENT_TYPE_CHOICES = [
        ("salary", "Salary"),
        ("advance", "Advance"),
        ("bonus", "Bonus"),
        ("reimbursement", "Reimbursement"),
        # Money the owner took out of the business — not a wage. Kept out of
        # payroll and "total paid"; only reduces profit when the business's
        # deduct_owner_spent switch is on.
        ("spent", "Spent (owner draw)"),
        ("other", "Other"),
    ]
    METHOD_CHOICES = [
        ("cash", "Cash"),
        ("upi", "UPI"),
        ("bank_transfer", "Bank Transfer"),
        ("cheque", "Cheque"),
        ("other", "Other"),
    ]

    employee = models.ForeignKey(Employee, on_delete=models.PROTECT, related_name="payments")
    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="employee_payments")

    amount       = models.DecimalField(max_digits=12, decimal_places=2)
    paid_on      = models.DateField(default=timezone.localdate)
    payment_type = models.CharField(max_length=20, choices=PAYMENT_TYPE_CHOICES, default="salary")
    method       = models.CharField(max_length=20, choices=METHOD_CHOICES, default="cash")
    reference    = models.CharField(max_length=150, blank=True, help_text="UTR, cheque no., or transaction id")
    note         = models.TextField(blank=True)

    # Salary is paid in arrears: the money that moves on the 1st of October is
    # September's wage. Without this the ledger can't tell a late September
    # payment from an early October one, so "what is still due" is unanswerable.
    # Stored as the first of the month being settled; null for non-salary rows.
    salary_month = models.DateField(
        null=True, blank=True, db_index=True,
        help_text="First day of the month this payment settles (salary/advance only).",
    )

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="employee_payments_created")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "employee_payments"
        ordering = ["-paid_on", "-created_at"]
        indexes = [models.Index(fields=["business", "employee"])]

    def __str__(self):
        return f"{self.employee_id} paid ₹{self.amount} on {self.paid_on}"


class EmployeeHoliday(models.Model):
    """A non-working day that is still paid — Diwali, Holi, a shop closure.

    `employee` null means the holiday applies to everyone in the business;
    setting it narrows the holiday to one person, which is how two employees
    end up with different holiday calendars.
    """
    date = models.DateField(db_index=True)
    name = models.CharField(max_length=120)

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, null=True, blank=True,
                                 related_name="holidays")
    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="employee_holidays")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "employee_holidays"
        ordering = ["-date"]
        indexes = [models.Index(fields=["business", "date"])]
        # One row per (scope, date): a business-wide holiday and a personal one
        # on the same date would otherwise double-count as two paid days off.
        constraints = [
            models.UniqueConstraint(fields=["business", "employee", "date"], name="uniq_holiday_emp_date"),
        ]

    def __str__(self):
        return f"{self.date} {self.name}"


class EmployeeAttendance(models.Model):
    """One employee-day. Only exceptions need a row.

    A day with no row is treated as worked, which is what actually happens in
    a small warehouse: nobody marks a register every morning, they only note
    the day someone didn't turn up or stayed late. Weekly offs and holidays
    are derived from Employee.weekly_off_day and EmployeeHoliday, so they also
    need no rows.
    """
    STATUS_CHOICES = [
        ("present",      "Present"),
        ("half_day",     "Half Day"),
        ("paid_leave",   "Paid Leave"),
        ("unpaid_leave", "Unpaid Leave"),
        ("absent",       "Absent"),
    ]

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="attendance")
    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="employee_attendance")

    date   = models.DateField(db_index=True)
    status = models.CharField(max_length=15, choices=STATUS_CHOICES, default="present")

    # Extra work done beyond the normal day. Hours are recorded for the log;
    # the rupee figure is what actually reaches the payslip, because overtime
    # here is settled at an agreed rate per stint rather than a formula.
    overtime_hours = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal("0"))
    extra_pay      = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal("0"))

    # What the extra pay was for. Mostly it's a Sunday (or the employee's own
    # weekly off) worked, paid as an agreed extra on top of the month — so the
    # payslip can say "2 Sundays" instead of an unexplained number.
    EXTRA_PAY_REASON_CHOICES = [
        ("sunday",   "Sunday / weekly-off working"),
        ("holiday",  "Holiday working"),
        ("overtime", "Overtime"),
        ("other",    "Other"),
    ]
    extra_pay_reason = models.CharField(max_length=10, choices=EXTRA_PAY_REASON_CHOICES, blank=True, default="")

    note = models.CharField(max_length=255, blank=True)

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="attendance_marked")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "employee_attendance"
        ordering = ["-date"]
        indexes = [models.Index(fields=["business", "date"]), models.Index(fields=["employee", "date"])]
        constraints = [
            models.UniqueConstraint(fields=["employee", "date"], name="uniq_attendance_emp_date"),
        ]

    def __str__(self):
        return f"{self.employee_id} {self.date} {self.status}"


class BusinessOwner(models.Model):
    """A business owner or partner — contact, address and bank details kept
    alongside the Employee directory rather than on BusinessProfile, since an
    owner can be added/removed/listed like an employee, not edited as a single
    settings row.
    """
    name  = models.CharField(max_length=255)
    phone = models.CharField(max_length=20, blank=True)
    email = models.EmailField(blank=True)
    pan   = models.CharField(max_length=10, blank=True)

    address_line1 = models.CharField(max_length=255, blank=True)
    address_line2 = models.CharField(max_length=255, blank=True)
    city          = models.CharField(max_length=100, blank=True)
    state         = models.CharField(max_length=100, blank=True)
    pincode       = models.CharField(max_length=10, blank=True)

    account_holder_name = models.CharField(max_length=255, blank=True)
    bank_name            = models.CharField(max_length=255, blank=True)
    account_number       = models.CharField(max_length=40, blank=True)
    ifsc_code             = models.CharField(max_length=15, blank=True)
    upi_id                = models.CharField(max_length=100, blank=True)

    ownership_percent = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    notes             = models.TextField(blank=True)

    business   = models.ForeignKey("accounts.Business", on_delete=models.PROTECT, related_name="owners")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "business_owners"
        ordering = ["name"]

    def __str__(self):
        return self.name


class PackedStockEvent(models.Model):
    """
    One scan/entry event against a printed inventory label. The barcode on
    the label encodes the Parent SKU id directly — scanning (or typing) it
    here adds (or, with a negative quantity, removes) units from that SKU's
    packed & ready-to-ship stock count, separate from purchased/sold stock.
    """
    parent_sku = models.ForeignKey(
        ParentItemPrice, on_delete=models.CASCADE,
        related_name="packed_stock_events", db_column="parent_sku_id",
    )
    quantity     = models.IntegerField()  # positive = packed, negative = unpacked/correction
    code_scanned = models.CharField(max_length=200, blank=True)
    notes        = models.TextField(blank=True)
    created_at   = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "packed_stock_events"
        ordering = ["-created_at"]

    def __str__(self):
        sign = "+" if self.quantity >= 0 else ""
        return f"{self.parent_sku_id} {sign}{self.quantity} packed"


class EstimatedProfitOrder(models.Model):
    """
    One row from an uploaded Meesho 'Order Summary' CSV (Estimated Profit tab).
    Stores the raw order data only — cost/profit is always computed live against
    current SKU pricing when read, the same way /profit/ works, so adding/fixing
    a SKU's price retroactively updates every stored row that references it.

    Re-uploading the same sheet updates rows in place instead of duplicating:
    (business, sub_order_no, order_status) is the natural key — one row per
    sub-order per lifecycle status (an order can appear once as e.g. "Delivered"
    and, if it later changes, again as "Returned").
    """
    sub_order_no  = models.CharField(max_length=100, db_index=True)
    order_status  = models.CharField(max_length=50)
    catalog_id    = models.CharField(max_length=100, null=True, blank=True)
    sku_id        = models.CharField(max_length=200, db_index=True)
    quantity      = models.PositiveIntegerField(default=1)
    price         = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    order_date    = models.DateField(null=True, blank=True)
    payout_value  = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    payout_status = models.CharField(max_length=50, null=True, blank=True)
    claim_status  = models.CharField(max_length=50, null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "estimated_profit_orders"
        ordering = ["-order_date", "-uploaded_at"]
        unique_together = [("business", "sub_order_no", "order_status")]

    def __str__(self):
        return f"{self.sub_order_no} ({self.order_status})"


class ClaimWindowMixin:
    """The claim window, counted from the day a return was delivered back to us (`delivered_date`): a return
    model sets CLAIM_WINDOW_DAYS, WARN_FROM_DAY, OPEN_CLAIM_STATUSES and has claim_status."""

    @property
    def claim_deadline(self):
        """Last date a claim can be raised — delivered_date + CLAIM_WINDOW_DAYS."""
        if not self.delivered_date:
            return None
        return self.delivered_date + timedelta(days=self.CLAIM_WINDOW_DAYS)

    def days_left(self, today=None):
        """Days remaining to raise a claim. 0 = today is the last day, <0 = missed."""
        deadline = self.claim_deadline
        if deadline is None:
            return None
        return (deadline - (today or timezone.localdate())).days

    def day_of_window(self, today=None):
        """How many days into the claim window we are (0 = delivered today)."""
        if not self.delivered_date:
            return None
        return ((today or timezone.localdate()) - self.delivered_date).days

    def claim_urgency(self, today=None):
        """
        How pressing this row's claim is:
          none     — nothing owed (already raised / decided / marked not needed)
          unknown  — no delivered date on the sheet, so no window to track
          ok       — 3+ days of the window still left
          warning  — day 5 or 6 of 7: only 1–2 days left, claim still not raised
          last_day — the deadline is today
          expired  — the window closed without a claim
        """
        if self.claim_status not in self.OPEN_CLAIM_STATUSES:
            return "none"
        left = self.days_left(today)
        if left is None:
            return "unknown"
        if left < 0:
            return "expired"
        if left == 0:
            return "last_day"
        if left <= self.CLAIM_WINDOW_DAYS - self.WARN_FROM_DAY:
            return "warning"
        return "ok"


class ReturnDelivery(ClaimWindowMixin, models.Model):
    """
    One returned parcel that has physically come back to us, parsed from the
    Meesho supplier-panel "Returns → Completed/Delivered" CSV export.

    This is the only Meesho report that carries `delivered_date` — the day the
    return was handed back to the seller. That date starts the 7-day window in
    which a claim can be raised, so it drives the countdown and the warnings.

    Natural key is (business, suborder_no, awb_number): a return leg is
    identified by the AWB it travelled back on, so re-uploading an overlapping
    2-week export updates existing rows instead of duplicating them, while a
    genuine second return of the same sub-order (a different AWB) still lands
    as its own row. Claim fields are never written by the importer, so an
    upload can't wipe claim work already recorded against a row.
    """

    # Meesho allows a claim to be raised within this many days of the return
    # being delivered back to the seller.
    CLAIM_WINDOW_DAYS = 7
    # Day of the window from which the UI starts warning that the claim is
    # still not raised (i.e. 2 days left of 7).
    WARN_FROM_DAY = 5

    CLAIM_UNREVIEWED   = "UNREVIEWED"
    CLAIM_NOT_REQUIRED = "NOT_REQUIRED"
    CLAIM_REQUIRED     = "REQUIRED"
    CLAIM_RAISED       = "RAISED"
    CLAIM_APPROVED     = "APPROVED"
    CLAIM_REJECTED     = "REJECTED"

    CLAIM_STATUS_CHOICES = [
        (CLAIM_UNREVIEWED,   "Not reviewed yet"),
        (CLAIM_NOT_REQUIRED, "No claim needed"),
        (CLAIM_REQUIRED,     "Claim required"),
        (CLAIM_RAISED,       "Claim raised"),
        (CLAIM_APPROVED,     "Claim approved"),
        (CLAIM_REJECTED,     "Claim rejected"),
    ]

    # Statuses where a claim is still owed — these are the ones the countdown
    # and the expiry warnings apply to.
    OPEN_CLAIM_STATUSES = (CLAIM_UNREVIEWED, CLAIM_REQUIRED)

    VERIFY_MATCH    = "MATCH"
    VERIFY_MISMATCH = "MISMATCH"
    VERIFY_CHOICES  = [
        (VERIFY_MATCH,    "Correct product received"),
        (VERIFY_MISMATCH, "Wrong product received"),
    ]

    # ── Identity (what you scan) ──────────────────────────────────────────
    suborder_no = models.CharField(max_length=100, db_index=True)
    order_no    = models.CharField(max_length=100, blank=True, db_index=True)
    awb_number  = models.CharField(max_length=100, blank=True, db_index=True)

    # ── Product ───────────────────────────────────────────────────────────
    product_name = models.TextField(blank=True)
    sku          = models.CharField(max_length=300, blank=True, db_index=True)
    variation    = models.CharField(max_length=255, blank=True)
    meesho_pid   = models.CharField(max_length=100, blank=True)
    category     = models.CharField(max_length=200, blank=True)
    qty          = models.PositiveIntegerField(default=1)

    # ── The return journey ────────────────────────────────────────────────
    dispatch_date          = models.DateField(null=True, blank=True)
    return_created_date    = models.DateField(null=True, blank=True)
    delivered_date         = models.DateField(null=True, blank=True, db_index=True)
    type_of_return         = models.CharField(max_length=60, blank=True)   # "Customer Return" | "Courier Return (RTO)"
    sub_type               = models.CharField(max_length=60, blank=True)   # FIRST_RET | forward_RTO | EXCHANGE_RTO
    courier_partner        = models.CharField(max_length=100, blank=True)
    tracking_link          = models.TextField(blank=True)
    proof_of_delivery      = models.TextField(blank=True)
    return_price_type      = models.CharField(max_length=100, blank=True)
    return_reason          = models.TextField(blank=True)
    detailed_return_reason = models.TextField(blank=True)
    otp_verified_at        = models.DateTimeField(null=True, blank=True)

    # ── Where the return is: still on its way, or delivered back to us ────
    # The "Returns → In transit" export lists returns before they arrive, so
    # a parcel that reaches the desk ahead of the delivered export can still
    # be looked up and checked. A delivered row never goes back to in transit.
    STAGE_IN_TRANSIT = "IN_TRANSIT"
    STAGE_DELIVERED  = "DELIVERED"
    # Never coming back: Meesho marked it lost (it pays a settlement instead)
    # or disposed of it. Read from the Meesho sync, not from the CSV exports.
    STAGE_LOST       = "LOST"
    STAGE_DISPOSED   = "DISPOSED"
    STAGE_CHOICES = [
        (STAGE_IN_TRANSIT, "In transit"),
        (STAGE_DELIVERED,  "Delivered"),
        (STAGE_LOST,       "Lost"),
        (STAGE_DISPOSED,   "Disposed"),
    ]
    CLOSED_STAGES = (STAGE_LOST, STAGE_DISPOSED)
    stage                  = models.CharField(max_length=20, choices=STAGE_CHOICES,
                                              default=STAGE_DELIVERED, db_index=True)
    transit_status         = models.CharField(max_length=60, blank=True,
                                              help_text="Status on the in-transit sheet, e.g. Picked Up, Returned")
    expected_delivery_date = models.DateField(null=True, blank=True)
    delivery_attempt       = models.CharField(max_length=30, blank=True)
    transit_updated_at     = models.DateTimeField(null=True, blank=True,
                                                  help_text="When an in-transit sheet last reported on it")
    # From the Meesho sync (meesho_returns): Meesho's own words for where it
    # is ("In Transit", "To Be Reattempted"…), how often delivery was tried,
    # and when it was lost / disposed.
    meesho_status          = models.CharField(max_length=60, blank=True)
    delivery_attempts      = models.PositiveSmallIntegerField(null=True, blank=True)
    closed_at              = models.DateTimeField(null=True, blank=True,
                                                  help_text="When Meesho marked it lost or disposed")
    meesho_note            = models.CharField(max_length=200, blank=True,
                                              help_text="e.g. a lost return's settlement status")
    synced_at              = models.DateTimeField(null=True, blank=True,
                                                  help_text="When the Meesho sync last read it")
    meesho_image_url       = models.URLField(max_length=500, blank=True,
                                             help_text="The product photo Meesho shows on the return")

    # ── Claim tracking (entered in the app, never from the sheet) ──────────
    claim_status    = models.CharField(max_length=20, choices=CLAIM_STATUS_CHOICES,
                                       default=CLAIM_UNREVIEWED, db_index=True)
    claim_marked_at = models.DateTimeField(null=True, blank=True,
                                           help_text="When the claim was flagged as required")
    claim_raised_at = models.DateTimeField(null=True, blank=True,
                                           help_text="When the claim was actually raised on Meesho")
    claim_amount    = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    claim_reference = models.CharField(max_length=150, blank=True,
                                       help_text="Meesho ticket / claim reference id")
    claim_notes     = models.TextField(blank=True)

    # ── Physical check at the scanning desk ───────────────────────────────
    verify_result = models.CharField(max_length=20, choices=VERIFY_CHOICES, blank=True)
    verified_at   = models.DateTimeField(null=True, blank=True)

    # ── Packet scanned as claim evidence ──────────────────────────────────
    # Meesho rejects claims when the order/AWB on the reverse waybill isn't
    # legible (see the "Order ID and AWB number are not visible" rejections), so
    # capturing the packet actually scanned — and proving it matches what we
    # shipped — is what makes a claim defensible later.
    PACKET_UNCHECKED = ""
    PACKET_MATCH     = "MATCH"
    PACKET_MISMATCH  = "MISMATCH"
    PACKET_UNKNOWN   = "UNKNOWN"      # scanned, but we hold nothing to compare against

    PACKET_CHECK_CHOICES = [
        (PACKET_MATCH,    "Packet matches what we shipped"),
        (PACKET_MISMATCH, "Packet does not match"),
        (PACKET_UNKNOWN,  "Nothing on file to compare"),
    ]

    packet_id       = models.CharField(max_length=150, blank=True, db_index=True,
                                       help_text="Packet / reverse-AWB scanned off the returned parcel")
    packet_check    = models.CharField(max_length=20, choices=PACKET_CHECK_CHOICES, blank=True)
    packet_matched_against = models.CharField(max_length=150, blank=True,
                                              help_text="The value it was compared with")
    packet_scanned_at = models.DateTimeField(null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "return_deliveries"
        ordering = ["-delivered_date", "-return_created_date", "-uploaded_at"]
        unique_together = [("business", "suborder_no", "awb_number")]
        indexes = [
            models.Index(fields=["business", "claim_status"]),
            models.Index(fields=["business", "delivered_date"]),
        ]

    def __str__(self):
        return f"{self.suborder_no} | {self.sku} | returned {self.delivered_date}"


class GstTransaction(models.Model):
    """
    One line from Meesho's TCS sales / sales-return export — the data a GST
    return is actually filed from.

    Sales and returns share this table (see `kind`) because GST for a period is
    output tax on sales *net of* returns, and every downstream figure needs both
    together.

    Note the grain: one sub-order can have several lines. Meesho appends
    negative-value adjustment lines (quantity 0) for post-sale price
    corrections, so lines must be summed rather than deduped by sub-order.
    """

    KIND_SALE   = "SALE"
    KIND_RETURN = "RETURN"
    KIND_CHOICES = [(KIND_SALE, "Sale"), (KIND_RETURN, "Sale return / cancellation")]

    kind = models.CharField(max_length=10, choices=KIND_CHOICES, db_index=True)

    # Period this line is filed in — taken from the sheet, not derived, so it
    # matches whatever Meesho reported it under.
    financial_year = models.IntegerField(db_index=True)
    month_number   = models.IntegerField(db_index=True)

    sub_order_num = models.CharField(max_length=100, db_index=True)
    order_date    = models.DateField(null=True, blank=True)
    manifest_date = models.DateField(null=True, blank=True)
    # Returns only: when the cancellation/return happened.
    cancel_return_date = models.DateField(null=True, blank=True)

    hsn_code = models.CharField(max_length=20, blank=True, db_index=True)
    quantity = models.IntegerField(default=0)
    gst_rate = models.DecimalField(max_digits=6, decimal_places=2, default=0)

    total_taxable_sale_value = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    tax_amount               = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    total_invoice_value      = models.DecimalField(max_digits=14, decimal_places=4, default=0)
    taxable_shipping         = models.DecimalField(max_digits=14, decimal_places=4, default=0)

    end_customer_state = models.CharField(max_length=100, blank=True, db_index=True)
    supplier_gstin     = models.CharField(max_length=20, blank=True)
    eco_tcs_gstin      = models.CharField(max_length=20, blank=True, help_text="Meesho's GSTIN as the e-commerce operator")
    supplier_id        = models.CharField(max_length=50, blank=True)
    sup_name           = models.CharField(max_length=255, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "gst_transactions"
        ordering = ["-financial_year", "-month_number", "sub_order_num"]
        indexes = [
            models.Index(fields=["business", "financial_year", "month_number", "kind"]),
            models.Index(fields=["business", "gst_rate"]),
        ]

    def __str__(self):
        return f"{self.kind} {self.sub_order_num} @{self.gst_rate}%"

    @property
    def signed_taxable(self):
        """Returns reduce the period's taxable value, so they carry a negative sign."""
        v = self.total_taxable_sale_value or 0
        return -v if self.kind == self.KIND_RETURN else v

    @property
    def signed_tax(self):
        v = self.tax_amount or 0
        return -v if self.kind == self.KIND_RETURN else v


class GstInvoiceDetail(models.Model):
    """
    One row of Meesho's "Tax invoice details" export: the invoice/credit-note
    number issued for a sub-order, with its HSN and product description.

    Kept separate from GstTransaction because the grain differs — a sub-order
    can have both an INVOICE and a later CREDIT NOTE, each with its own
    document number. Used to put an invoice number and product name against
    the tax lines, and to cross-check the HSN actually invoiced.
    """
    doc_type      = models.CharField(max_length=30, db_index=True,
                                     help_text="INVOICE / CREDIT NOTE / CREDIT_DISCOUNT / …")
    order_date    = models.DateTimeField(null=True, blank=True)
    suborder_no   = models.CharField(max_length=100, db_index=True)
    product_description = models.TextField(blank=True)
    hsn           = models.CharField(max_length=20, blank=True, db_index=True)
    invoice_no    = models.CharField(max_length=100, db_index=True)

    # Derived from order_date so an upload can replace exactly one period.
    period_year  = models.IntegerField(db_index=True)
    period_month = models.IntegerField(db_index=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "gst_invoice_details"
        ordering = ["-order_date"]
        # (sub-order, document no) is unique in Meesho's export — a sub-order
        # may appear twice, but never twice under the same document.
        unique_together = [("business", "suborder_no", "invoice_no")]

    def __str__(self):
        return f"{self.doc_type} {self.invoice_no} ({self.suborder_no})"


class ScannedOrder(models.Model):
    """
    One outgoing order recorded at the scanning desk, so its progress can be
    looked up later.

    Why this exists separately from LabelOrder: a label only tells us what
    *should* go out — it is created by a PDF upload and says nothing about what
    was physically handled. This table is the log of what someone actually
    scanned, when, and what state they put it in. It also survives the order
    being absent from every other table: a code that matches nothing at all is
    still recorded (matched_from = NONE), because "I scanned this and the system
    didn't know it" is exactly the kind of thing worth being able to look up.

    The product/customer columns are a *snapshot* copied from whatever source
    resolved the code. They are deliberately denormalised rather than a FK: the
    point of the log is what was true at the desk on the day, and a later label
    re-upload must not silently rewrite history.

    Natural key is (business, sub_order_no) — one row per order, and re-scanning
    the same parcel bumps scan_count instead of adding a duplicate, so the desk
    gets told "already scanned" rather than quietly logging it twice.
    """

    # ── Where the parcel is in our own process ────────────────────────────
    STATUS_SCANNED    = "SCANNED"
    STATUS_PACKED     = "PACKED"
    STATUS_DISPATCHED = "DISPATCHED"
    STATUS_ON_HOLD    = "ON_HOLD"
    STATUS_ISSUE      = "ISSUE"
    STATUS_CANCELLED  = "CANCELLED"

    STATUS_CHOICES = [
        (STATUS_SCANNED,    "Scanned"),
        (STATUS_PACKED,     "Packed"),
        (STATUS_DISPATCHED, "Dispatched"),
        (STATUS_ON_HOLD,    "On hold"),
        (STATUS_ISSUE,      "Problem"),
        (STATUS_CANCELLED,  "Cancelled"),
    ]

    # Still somewhere in our hands — the ones a "what's left to do" view wants.
    OPEN_STATUSES = (STATUS_SCANNED, STATUS_PACKED, STATUS_ON_HOLD, STATUS_ISSUE)
    # Needs a person to look at it.
    ATTENTION_STATUSES = (STATUS_ON_HOLD, STATUS_ISSUE)

    # ── Did it actually leave the building? ───────────────────────────────
    # Derived from the uploaded Orders / Payments sheets, which are the only
    # status Meesho gives us — there is no live Meesho API in this app. So this
    # answers "as far as our data knows", and UNKNOWN is a real, common answer
    # for a parcel scanned today whose sheet lands next week.
    SHIP_SHIPPED     = "SHIPPED"      # dispatched, delivered, or already back (RTO)
    SHIP_NOT_SHIPPED = "NOT_SHIPPED"  # Meesho still has it as pending / ready-to-ship
    SHIP_CANCELLED   = "CANCELLED"    # cancelled before dispatch
    SHIP_UNKNOWN     = "UNKNOWN"      # no sheet covers this order yet
    SHIP_RETURNED    = "RETURNED"     # went out and came back (RTO*, or a return)

    SHIP_STATUS_CHOICES = [
        (SHIP_SHIPPED,     "Shipped"),
        (SHIP_NOT_SHIPPED, "Not shipped yet"),
        (SHIP_CANCELLED,   "Cancelled"),
        (SHIP_UNKNOWN,     "No status yet"),
        (SHIP_RETURNED,    "Returned"),
    ]

    # What each raw sheet value (upper-cased) means. Shipped is the marketplace's
    # SHIPPED status — DELIVERED is that parcel one step on, so it is shipped too.
    # READY_TO_SHIP and PENDING are the opposite: not shipped (and not yet
    # downloaded / handed over). Anything starting RTO (RTO, RTO_LOCKED,
    # RTO_COMPLETE…) or RETURN means it went out and came back.
    SHIPPED_MARKERS = (
        "SHIPPED", "DELIVERED", "EXCHANGE", "DOOR_STEP_EXCHANGED",
        # Flipkart's own wording
        "PICKUP_COMPLETE", "IN_TRANSIT",
    )
    NOT_SHIPPED_MARKERS = (
        "READY_TO_SHIP", "PENDING",
        # Flipkart: accepted / packed / waiting for pickup — still with us
        "READY_TO_DISPATCH", "APPROVED", "PACKED", "UPCOMING",
    )
    RETURNED_PREFIXES = ("RTO", "RETURN")
    CANCELLED_MARKERS = ("CANCELLED",)

    # ── Which table the scanned code was recognised from ──────────────────
    MATCH_LABEL   = "LABEL"      # shipping label PDF — the richest source
    MATCH_PAYMENT = "PAYMENT"    # payments sheet
    MATCH_ORDER   = "ORDER"      # orders sheet
    MATCH_FLIPKART = "FLIPKART"  # Flipkart orders sheet
    MATCH_NONE    = "NONE"       # nothing in the system knows this code (yet)

    MATCH_CHOICES = [
        (MATCH_LABEL,   "Shipping label"),
        (MATCH_PAYMENT, "Payments sheet"),
        (MATCH_ORDER,   "Orders sheet"),
        (MATCH_FLIPKART, "Flipkart orders sheet"),
        (MATCH_NONE,    "Not recognised"),
    ]

    PLATFORM_CHOICES = [("meesho", "Meesho"), ("flipkart", "Flipkart")]

    # ── Identity ──────────────────────────────────────────────────────────
    scanned_code = models.CharField(max_length=200, db_index=True,
                                    help_text="Exactly what the scanner read, before resolution")
    sub_order_no = models.CharField(max_length=100, db_index=True,
                                    help_text="Resolved sub-order, or the raw code when unrecognised")
    awb_number   = models.CharField(max_length=100, blank=True, db_index=True)
    matched_from = models.CharField(max_length=20, choices=MATCH_CHOICES, default=MATCH_NONE)
    # Which marketplace the parcel is for — from whatever recognised the code,
    # or, for a code nothing recognised, the marketplace the desk was scanning.
    platform     = models.CharField(max_length=10, choices=PLATFORM_CHOICES, default="meesho", db_index=True)
    # The packing day this scan counts toward. A packing day runs noon to noon
    # (the same cut-off as the label upload day), so counts start fresh at
    # 12 pm. Set from the day the desk is working on, so an order of the
    # previous day can still be scanned against that day's list on purpose.
    scan_day     = models.DateField(null=True, blank=True, db_index=True)

    # ── Snapshot of the order as it was at scan time ──────────────────────
    sku          = models.CharField(max_length=300, blank=True, db_index=True)
    product_name = models.TextField(blank=True)
    size         = models.CharField(max_length=100, blank=True)
    qty          = models.PositiveIntegerField(default=1)
    courier_name = models.CharField(max_length=100, blank=True, db_index=True)
    payment_type = models.CharField(max_length=20, blank=True)   # "Prepaid" | "COD"

    customer_name    = models.CharField(max_length=255, blank=True)
    customer_city    = models.CharField(max_length=100, blank=True)
    customer_state   = models.CharField(max_length=100, blank=True)
    customer_pincode = models.CharField(max_length=10, blank=True)

    order_date = models.DateField(null=True, blank=True)

    # ── Progress recorded at the desk ──────────────────────────────────────
    status            = models.CharField(max_length=20, choices=STATUS_CHOICES,
                                         default=STATUS_SCANNED, db_index=True)
    status_updated_at = models.DateTimeField(null=True, blank=True)
    notes             = models.TextField(blank=True)

    # ── Shipping status, as resolved at scan time ─────────────────────────
    # Stored rather than always computed so the log records what the desk was
    # told when it acted. It is re-resolved on every scan and on demand, because
    # a later sheet upload can turn UNKNOWN into a real answer.
    ship_status    = models.CharField(max_length=20, choices=SHIP_STATUS_CHOICES,
                                      default=SHIP_UNKNOWN, db_index=True)
    ship_status_raw = models.CharField(max_length=100, blank=True,
                                       help_text="The sheet value this was derived from")
    # Where the answer came from — "orders", "payments · Rudam 2", "via AWB",
    # "return on file". Recorded because "why does this say shipped?" is the
    # first question asked when a status looks wrong.
    ship_source     = models.CharField(max_length=100, blank=True)
    ship_checked_at = models.DateTimeField(null=True, blank=True)

    # ── Scan bookkeeping ──────────────────────────────────────────────────
    scan_count      = models.PositiveIntegerField(default=1)
    first_scanned_at = models.DateTimeField(auto_now_add=True, db_index=True)
    last_scanned_at  = models.DateTimeField(db_index=True)
    scanned_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="order_scans",
    )

    updated_at = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "scanned_orders"
        ordering = ["-last_scanned_at"]
        unique_together = [("business", "sub_order_no")]
        indexes = [
            models.Index(fields=["business", "status"]),
            models.Index(fields=["business", "last_scanned_at"]),
        ]

    def __str__(self):
        return f"{self.sub_order_no} | {self.sku} | {self.status}"

    @property
    def scan_date(self):
        """Local date the parcel was last scanned — what the desk groups by."""
        return timezone.localtime(self.last_scanned_at).date() if self.last_scanned_at else None

    @classmethod
    def classify_ship_status(cls, raw):
        """
        Turn a sheet's status string into one of our buckets.

        Order matters: cancelled first; then returned (starts with RTO or
        RETURN); then the "not shipped" values, so READY_TO_SHIP can never be
        read as shipped; then shipped, which includes DELIVERED. Anything else
        is UNKNOWN rather than a guess.
        """
        text = (raw or "").strip().upper().replace(" ", "_")
        if not text:
            return cls.SHIP_UNKNOWN
        if any(m in text for m in cls.CANCELLED_MARKERS):
            return cls.SHIP_CANCELLED
        if text.startswith(cls.RETURNED_PREFIXES):
            return cls.SHIP_RETURNED
        if any(m in text for m in cls.NOT_SHIPPED_MARKERS):
            return cls.SHIP_NOT_SHIPPED
        if any(m in text for m in cls.SHIPPED_MARKERS):
            return cls.SHIP_SHIPPED
        return cls.SHIP_UNKNOWN

    @property
    def needs_shipping_attention(self):
        """Scanned and packed by us, but Meesho says it never went out."""
        return self.ship_status in (self.SHIP_NOT_SHIPPED, self.SHIP_CANCELLED)


class ListingTemplate(models.Model):
    """
    A saved set of Meesho listing-form values, synced from the browser extension.

    The extension scans whatever form is on screen and derives a *logical key*
    per field (name → id → label → placeholder) rather than a CSS selector, so a
    template keeps matching after Meesho ships a redesign. `fields` maps those
    keys to the values to prefill; `labels` keeps the human label that was on
    screen at save time, purely so the popup and the web UI can show something
    readable next to each key.

    Both are JSON because the shape is dictated by whatever form Meesho renders
    — there is no fixed column set to model, and inventing one would break the
    moment Meesho adds a field.

    Scoped to a business rather than to a user: the rest of this schema is
    business-scoped, and a team listing for the same catalogue needs to share
    templates. `created_by` records who saved it, and survives that user being
    deleted so the template isn't lost with them.

    Natural key is (business, name) — saving under an existing name updates it in
    place, which is what the extension's popup already does locally.
    """

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT, related_name="listing_templates",
    )

    name = models.CharField(max_length=200, db_index=True)
    fields = models.JSONField(default=dict, help_text="logical field key → value to prefill")
    labels = models.JSONField(default=dict, blank=True,
                              help_text="logical field key → the label shown on the page")

    # The Meesho URL the template was captured from, so it's obvious which form
    # a template belongs to when several look alike.
    source_url = models.TextField(blank=True)

    created_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="listing_templates",
    )
    # Who last pushed a change from an extension, which is not necessarily the
    # person who first created it once a template is shared across a team.
    updated_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="listing_templates_updated",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        db_table = "listing_templates"
        ordering = ["-updated_at"]
        unique_together = [("business", "name")]
        indexes = [models.Index(fields=["business", "updated_at"])]

    def __str__(self):
        return f"{self.name} ({len(self.fields or {})} fields)"

    @property
    def field_count(self):
        return len(self.fields or {})


class BulkListingFieldPreset(models.Model):
    """
    A named set of Bulk Listing form values, saved so a future product in the
    same (or a similar) category doesn't need everything retyped.

    Kept separate from ListingTemplate even though the shape is similar: that
    table holds DOM-derived keys the browser extension fills a live Meesho
    page with, and mixing Bulk Listing presets into it would surface
    unrelated entries in the extension's own Templates tab. `fields` here is
    keyed by the *parsed template's* field key (see bulk_listing.py), which
    only ever means something against a template's own field list — applying
    a preset just prefills whichever keys happen to match the template in use
    and leaves the rest alone, so it degrades gracefully across categories.
    """

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT, related_name="bulk_listing_presets",
    )
    name = models.CharField(max_length=200, db_index=True)
    # The template's own category label at save time — display only, so the
    # preset picker can hint "this was saved from Puja Articles".
    source_label = models.CharField(max_length=255, blank=True)
    fields = models.JSONField(default=dict, help_text="field key -> value to prefill")
    labels = models.JSONField(default=dict, blank=True,
                              help_text="field key -> the human label shown at save time")

    created_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="bulk_listing_presets_created",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "bulk_listing_field_presets"
        ordering = ["name"]
        unique_together = [("business", "name")]

    def __str__(self):
        return f"{self.name} ({len(self.fields or {})} fields)"

    @property
    def field_count(self):
        return len(self.fields or {})


class FlipkartBulkTemplate(models.Model):
    """
    A Flipkart category template (.xls) uploaded once and kept for reuse.

    Unlike Meesho — one bundled "quick start" covers a common category, and
    a fresh template is a quick re-download away otherwise — Flipkart has no
    bundled template at all and its field set is wildly different per
    category, so re-uploading the same category's file on every batch is
    real, avoidable friction. The raw bytes are kept here (BinaryField ->
    `longblob` on MySQL, comfortably north of any real template's size)
    rather than on disk, because this app has no configured file storage
    backend (see settings.py — no MEDIA_ROOT/STORAGES) and a filesystem
    path wouldn't reliably survive a redeploy anyway.

    Deliberately not shared with Meesho's flow: Meesho already has its own
    upload-or-built-in mechanism, and mixing the two would mean filtering
    every list by platform for no real benefit — Flipkart is the only
    platform that asked for this.
    """

    STATUS_PENDING  = "PENDING"
    STATUS_APPROVED = "APPROVED"
    STATUS_REJECTED = "REJECTED"
    STATUS_CHOICES = [
        (STATUS_PENDING,  "Awaiting review"),
        (STATUS_APPROVED, "Approved"),
        (STATUS_REJECTED, "Rejected"),
    ]

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT, related_name="flipkart_bulk_templates",
    )
    name = models.CharField(max_length=200, db_index=True)
    category_label = models.CharField(max_length=255, blank=True)
    original_filename = models.CharField(max_length=255, blank=True)
    file_data = models.BinaryField()

    # A template only becomes selectable for generation once an admin
    # approves it (see bulk_listing_views._resolve_source) — an uploader who
    # isn't an admin can save one, but it stays hidden from real use until
    # reviewed. Re-uploading new bytes under an existing name resets this
    # back to PENDING unless the editor is themself an admin, so an approved
    # template's content can't be silently swapped by a non-admin.
    status = models.CharField(max_length=20, choices=STATUS_CHOICES,
                              default=STATUS_PENDING, db_index=True)
    reviewed_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="flipkart_bulk_templates_reviewed",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    review_comment = models.TextField(blank=True)

    created_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="flipkart_bulk_templates_created",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_bulk_templates"
        ordering = ["name"]
        unique_together = [("business", "name")]

    def __str__(self):
        return self.name

    @property
    def file_size(self):
        return len(self.file_data or b"")


class FlipkartFieldPreset(models.Model):
    """
    A named set of Flipkart bulk-listing attribute values, saved so a future
    product in the same (or a similar) category doesn't need everything
    retyped. Deliberately its own table rather than reusing
    BulkListingFieldPreset (Meesho-only by convention today) — a Flipkart
    field key only ever means something against a Flipkart template's own
    field list, same reasoning FlipkartBulkTemplate's docstring gives for
    keeping template storage separate from Meesho's.
    """

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT, related_name="flipkart_field_presets",
    )
    name = models.CharField(max_length=200, db_index=True)
    source_label = models.CharField(max_length=255, blank=True)
    fields = models.JSONField(default=dict, help_text="field key -> value to prefill")
    labels = models.JSONField(default=dict, blank=True,
                              help_text="field key -> the human label shown at save time")

    created_by = models.ForeignKey(
        "accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="flipkart_field_presets_created",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_field_presets"
        ordering = ["name"]
        unique_together = [("business", "name")]

    def __str__(self):
        return f"{self.name} ({len(self.fields or {})} fields)"

    @property
    def field_count(self):
        return len(self.fields or {})


class BulkListingBatch(models.Model):
    """
    One generated bulk-listing sheet, kept so it can be re-downloaded byte-
    for-byte and reloaded into the form for editing without redoing the data
    entry. `file_data` holds the literal generated bytes (not regenerated on
    demand) because the source template can change or be deleted later, and
    two separate openpyxl writes aren't guaranteed byte-identical anyway —
    only the original response body truly is "the same file as it is".

    Also seeds one WorkerTask + one TaskListing per SKU (see
    bulk_listing_views.bulk_listing_generate) so every generated SKU is
    reviewed and paid through the existing Team Tasks pipeline. This row is
    the paper trail connecting "a sheet got generated" to "N SKUs are now
    pending admin approval".
    """

    PLATFORM_MEESHO = "meesho"
    PLATFORM_FLIPKART = "flipkart"
    PLATFORM_CHOICES = [(PLATFORM_MEESHO, "Meesho"), (PLATFORM_FLIPKART, "Flipkart")]

    SOURCE_FILE = "FILE"
    SOURCE_BUILT_IN = "BUILT_IN"
    SOURCE_TEMPLATE = "TEMPLATE"
    SOURCE_CHOICES = [
        (SOURCE_FILE, "Uploaded file"),
        (SOURCE_BUILT_IN, "Built-in"),
        (SOURCE_TEMPLATE, "Saved template"),
    ]

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="bulk_listing_batches")
    platform = models.CharField(max_length=20, choices=PLATFORM_CHOICES)
    category_label = models.CharField(max_length=255, blank=True)

    # ── what to hand back on re-download ──────────────────────────────────
    filename  = models.CharField(max_length=255)
    file_data = models.BinaryField()

    # ── what to hand back on "load to edit" ───────────────────────────────
    source_kind = models.CharField(max_length=20, choices=SOURCE_CHOICES)
    source_built_in_key = models.CharField(max_length=100, blank=True)
    source_template = models.ForeignKey(
        "FlipkartBulkTemplate", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="bulk_listing_batches",
    )
    source_file_data = models.BinaryField(null=True, blank=True)
    source_original_filename = models.CharField(max_length=255, blank=True)
    # {mode, shared, rows, image_urls} — exactly the payload the generate
    # endpoint already receives, so no new shape to invent for "load to edit".
    payload_snapshot = models.JSONField(default=dict, blank=True)

    # ── denormalised for the list table, so rendering a row never needs to
    # unpack file_data ──────────────────────────────────────────────────────
    first_sku_id = models.CharField(max_length=300, db_index=True)
    sku_ids = models.JSONField(default=list, blank=True)
    row_count = models.PositiveIntegerField(default=0)

    # Denormalised link to the auto-created WorkerTask, so the panel can show
    # review status ("3/12 approved") without joining through task_listings.
    worker_task = models.ForeignKey(
        "WorkerTask", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="bulk_listing_batches",
    )
    # Set after the fact from the Product page ("link a batch"), not at
    # generation time — see Product.parent_sku for what linking actually does
    # (sets worker_task.parent_sku so approvals auto-join FinalPrice rows).
    product = models.ForeignKey(
        "Product", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="batches",
    )

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="bulk_listing_batches_created")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "bulk_listing_batches"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.filename} ({self.row_count} SKUs)"


class Product(models.Model):
    """
    A physical product being listed — the thing Team Tasks is organised
    around now instead of an admin-assigned WorkerTask. Photos/size/weight
    live here because they describe the product, not any one listing of it.

    Exactly one ParentItemPrice per product (OneToOneField): every SKU that
    ends up under that parent (via a linked BulkListingBatch's approvals,
    same as any other parent-linking in this app — see
    _bulk_link_skus_to_parent) IS this product's catalogue of variants.
    Stats (SKU count, paid, pending) are deliberately computed from
    FinalPrice/TaskListing at read time rather than stored here, so they
    can never drift out of sync with the ledger they're summarising.
    """
    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="products")
    name = models.CharField(max_length=255)
    parent_sku = models.OneToOneField(
        ParentItemPrice, on_delete=models.PROTECT, related_name="product",
    )
    size = models.CharField(max_length=100, blank=True)
    weight = models.CharField(max_length=100, blank=True, help_text="Free text, e.g. \"250g\"")
    hsn_code = models.CharField(max_length=20, blank=True)
    # A single Drive folder with every reference photo/video for this
    # product — replaces the old one-link-per-photo ProductPhoto table.
    drive_link = models.URLField(max_length=2000, blank=True)
    description = models.TextField(blank=True)

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="products_created")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "products"
        ordering = ["-created_at"]

    def __str__(self):
        return self.name


class ClaimTicket(models.Model):
    """
    One claim ticket from the Meesho supplier panel's ticket export
    (Supplier-<id>_Status-all_Created-from-<date>-to-<date>.csv).

    This is the other half of the returns story: ReturnDelivery records what we
    decided at the scanning desk, while this records what Meesho actually did
    about it — approved, rejected, or still open — with the money and the reason.
    Uploading it is what closes the loop, because nothing else tells us a claim
    was paid or why one was refused.

    The sheet keeps the outcome in prose rather than columns, e.g.
      "Your claim payment of Rs 511.56 for this order was done on 05 Aug 2026
       with a transaction id: AXISCN1427572435"
      "Your claim of Rs. 356.26 for this order has been scheduled on 2026-07-15"
    so `claim_amount`, `transaction_id`, `settled_on` and `payment_state` are
    parsed out of `last_update` at import time. They are stored rather than
    re-parsed on read because the wording changes between Meesho releases, and a
    figure already extracted shouldn't silently disappear when it does.

    Natural key is (business, ticket_id): a ticket id is unique in the panel, so
    re-uploading an overlapping date range updates in place.
    """

    STATUS_OPEN     = "OPEN"
    STATUS_APPROVED = "APPROVED"
    STATUS_REJECTED = "REJECTED"
    STATUS_OTHER    = "OTHER"

    STATUS_CHOICES = [
        (STATUS_OPEN,     "Open"),
        (STATUS_APPROVED, "Approved"),
        (STATUS_REJECTED, "Rejected"),
        (STATUS_OTHER,    "Other"),
    ]

    # Whether the approved money has actually moved.
    PAY_PAID      = "PAID"        # "...was done on <date> with a transaction id"
    PAY_SCHEDULED = "SCHEDULED"   # "...has been scheduled on <date>"
    PAY_NONE      = "NONE"

    PAYMENT_STATE_CHOICES = [
        (PAY_PAID,      "Paid"),
        (PAY_SCHEDULED, "Scheduled"),
        (PAY_NONE,      "Not applicable"),
    ]

    # ── Identity ──────────────────────────────────────────────────────────
    ticket_id   = models.CharField(max_length=60, db_index=True)
    suborder_no = models.CharField(max_length=100, blank=True, db_index=True)
    order_no    = models.CharField(max_length=100, blank=True, db_index=True)

    # ── Product, as the sheet reports it (often blank in the panel export) ──
    product_name = models.TextField(blank=True)
    sku          = models.CharField(max_length=300, blank=True, db_index=True)
    variation    = models.CharField(max_length=255, blank=True)
    meesho_pid   = models.CharField(max_length=100, blank=True)
    qty          = models.PositiveIntegerField(null=True, blank=True)

    # ── The ticket ────────────────────────────────────────────────────────
    ticket_status     = models.CharField(max_length=20, choices=STATUS_CHOICES,
                                         default=STATUS_OPEN, db_index=True)
    ticket_status_raw = models.CharField(max_length=60, blank=True)
    issue             = models.CharField(max_length=255, blank=True, db_index=True)
    created_at_meesho = models.DateTimeField(null=True, blank=True, db_index=True)
    last_update       = models.TextField(blank=True)
    reopen_validity   = models.DateField(null=True, blank=True)
    cpp_flag          = models.CharField(max_length=40, blank=True)

    # ── Parsed out of last_update ──────────────────────────────────────────
    claim_amount   = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    transaction_id = models.CharField(max_length=80, blank=True, db_index=True)
    settled_on     = models.DateField(null=True, blank=True)
    payment_state  = models.CharField(max_length=20, choices=PAYMENT_STATE_CHOICES,
                                      default=PAY_NONE, db_index=True)

    # Whether this ticket found a ReturnDelivery to attach to. Recorded so the
    # UI can say "42 tickets have no matching return" instead of silently
    # dropping them — usually it means the returns export hasn't been uploaded.
    linked_return = models.ForeignKey(
        "ReturnDelivery", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="claim_tickets",
    )

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT)

    class Meta:
        db_table = "claim_tickets"
        ordering = ["-created_at_meesho", "-uploaded_at"]
        unique_together = [("business", "ticket_id")]
        indexes = [
            models.Index(fields=["business", "ticket_status"]),
            models.Index(fields=["business", "suborder_no"]),
        ]

    def __str__(self):
        return f"{self.ticket_id} · {self.ticket_status} · {self.suborder_no}"

    @property
    def is_reopenable(self):
        """A rejected ticket can be argued again until its reopen date passes."""
        if self.ticket_status != self.STATUS_REJECTED or not self.reopen_validity:
            return False
        return self.reopen_validity >= timezone.localdate()

    @property
    def days_to_reopen(self):
        if self.ticket_status != self.STATUS_REJECTED or not self.reopen_validity:
            return None
        return (self.reopen_validity - timezone.localdate()).days


class ReturnVideoBatch(models.Model):
    """
    One Drive folder an admin uploads, covering the unboxing videos for many
    sub-orders at once — the return-claim equivalent of BulkListingBatch.
    Nothing is parsed out of it (unlike BulkListingBatch, which reads an
    actual spreadsheet): it's just a shared link plus which sub-orders have
    already been claimed off it.

    Self-serve by design: a worker who is personally raising a claim finds
    their sub-order's video in this folder and claims it themselves (see
    WorkerTask.video_batch / the `claim` endpoint) rather than an admin
    pre-assigning one video per person.
    """
    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="return_video_batches")
    platform = models.CharField(max_length=20, choices=[
        ("MEESHO", "Meesho"), ("AMAZON", "Amazon"), ("FLIPKART", "Flipkart"),
    ], default="MEESHO")
    drive_link = models.URLField(max_length=2000)
    note = models.CharField(max_length=255, blank=True, help_text="e.g. \"Week 34 returns\"")
    is_open = models.BooleanField(default=True, help_text="Closed once fully worked through")

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="return_video_batches_created")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "return_video_batches"
        ordering = ["-created_at"]

    def __str__(self):
        return self.note or f"Return batch #{self.pk}"


class WorkerTask(models.Model):
    """
    A piece of paid piecework handed to a team member.

    Two kinds today, and they pay differently because the work differs:

      LISTING       Download the photo from a Drive link, edit it, create the
                    listing on Meesho, report the SKU id. Paid a per-task rate
                    you set when creating it, once you approve the SKU.

      RETURN_CLAIM  Download the unboxing video, compress it under Meesho's
                    size limit, raise the claim. Paid a flat fee once you
                    confirm the claim went up, plus a bonus if Meesho actually
                    approves it — which is not the worker's doing, but is worth
                    incentivising.

    Money is never written on this row. Every rupee lands as a WalletEntry, so
    the wallet is a ledger you can audit rather than a number that changed for
    reasons nobody recorded. `*_credited_at` here only marks that the entry has
    already been written, so a re-review or a re-imported sheet can't pay twice.
    """

    TYPE_LISTING = "LISTING"
    TYPE_RETURN_CLAIM = "RETURN_CLAIM"
    TYPE_CHOICES = [
        (TYPE_LISTING, "Listing"),
        (TYPE_RETURN_CLAIM, "Return claim"),
    ]

    # Which marketplace the listing goes on. Rates are held per platform, since
    # the work and what it's worth differ between them.
    PLATFORM_MEESHO = "MEESHO"
    PLATFORM_AMAZON = "AMAZON"
    PLATFORM_FLIPKART = "FLIPKART"
    PLATFORM_CHOICES = [
        (PLATFORM_MEESHO, "Meesho"),
        (PLATFORM_AMAZON, "Amazon"),
        (PLATFORM_FLIPKART, "Flipkart"),
    ]

    # Meesho rejects claim videos above this, which is the whole reason the
    # compression step exists in the worker's instructions.
    CLAIM_VIDEO_MAX_MB = 22

    STATUS_ASSIGNED  = "ASSIGNED"    # waiting on the worker
    STATUS_SUBMITTED = "SUBMITTED"   # worker says it's done, waiting on you
    STATUS_APPROVED  = "APPROVED"    # you accepted it — this is what pays
    STATUS_REJECTED  = "REJECTED"    # not acceptable, nothing paid

    STATUS_CHOICES = [
        (STATUS_ASSIGNED,  "To do"),
        (STATUS_SUBMITTED, "Awaiting review"),
        (STATUS_APPROVED,  "Approved"),
        (STATUS_REJECTED,  "Rejected"),
    ]

    OPEN_STATUSES = (STATUS_ASSIGNED, STATUS_SUBMITTED)

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="worker_tasks")
    task_type = models.CharField(max_length=20, choices=TYPE_CHOICES, db_index=True)

    title        = models.CharField(max_length=200, blank=True)
    source_link  = models.TextField(blank=True,
                                    help_text="Drive folder with the photo, or the claim video")
    instructions = models.TextField(blank=True)

    # RETURN_CLAIM only: which return this claim is for. This is what lets the
    # uploaded ticket sheet find the task later and release the bonus.
    suborder_no = models.CharField(max_length=100, blank=True, db_index=True)

    # RETURN_CLAIM only, and only when self-claimed from a shared folder
    # rather than admin-created one-off: which ReturnVideoBatch this claim's
    # video came from.
    video_batch = models.ForeignKey(ReturnVideoBatch, on_delete=models.SET_NULL, null=True,
                                    blank=True, related_name="claims")

    # RETURN_CLAIM only: the physical packet id / reverse-AWB off the returned
    # parcel. Either the admin (at creation) or the worker (at submission) may
    # set it — a distinct field from ReturnDelivery.packet_id, which belongs to
    # the separate Order Scan reverse-logistics feature.
    return_packet_id = models.CharField(max_length=150, blank=True, db_index=True,
        help_text="The packet id / reverse-AWB off the returned parcel, if known")

    platform = models.CharField(max_length=20, choices=PLATFORM_CHOICES,
                                default=PLATFORM_MEESHO, db_index=True)

    # The same brief can go to several people, each doing their own listings and
    # paid for their own. A single FK would have forced you to duplicate the task
    # per person, and then the brief, the link and the rate could drift apart.
    assignees = models.ManyToManyField("accounts.User", related_name="worker_tasks")

    # Values you decide up front, copied into every SKU form on this task.
    #
    # Held as JSON rather than a column per field because they mirror whatever
    # TaskListing carries, and duplicating eight columns just to hold their
    # defaults would mean changing two places every time a field is added.
    # Purely a starting point: the worker can still correct any of them per SKU,
    # since variants genuinely differ.
    listing_defaults = models.JSONField(default=dict, blank=True)

    # Paused work stays visible but takes no new listings — the way to stop a
    # job mid-flight without hiding what has already been done or deleting a
    # task whose listings have already been paid for.
    is_paused = models.BooleanField(default=False, db_index=True)
    paused_at = models.DateTimeField(null=True, blank=True)
    created_by  = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                    blank=True, related_name="worker_tasks_created")

    # LISTING only. When set, every SKU approved on this task is linked to this
    # parent (see task_listing_review) instead of joining the catalogue as a
    # bare, unpriced row — so a whole product's variants inherit its price/tax
    # automatically instead of an admin linking each one by hand afterwards.
    parent_sku = models.ForeignKey(
        "ParentItemPrice", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="worker_tasks", db_column="parent_sku_id",
    )
    # LISTING only. Which saved browser-extension template a worker should use
    # to fill the listing form — purely informational here (the extension
    # applies templates by name/id on its own), so teammates picking up the same
    # brief use the same fields instead of guessing.
    listing_template = models.ForeignKey(
        "ListingTemplate", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="worker_tasks",
    )

    # ── What it pays ───────────────────────────────────────────────────────
    # Rates are copied onto the task at creation rather than read from a
    # setting at payout time: changing your standard rate must not silently
    # re-price work somebody already finished.
    reward_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0,
                                        help_text="LISTING: paid on approval. "
                                                  "RETURN_CLAIM: paid once the claim is up.")
    bonus_amount  = models.DecimalField(max_digits=10, decimal_places=2, default=0,
                                        help_text="RETURN_CLAIM: extra, paid if Meesho approves the claim")

    # ── Progress ───────────────────────────────────────────────────────────
    status = models.CharField(max_length=20, choices=STATUS_CHOICES,
                              default=STATUS_ASSIGNED, db_index=True)

    submitted_sku       = models.CharField(max_length=300, blank=True,
                                           help_text="LISTING: the SKU id the worker created")
    submitted_reference = models.CharField(max_length=200, blank=True,
                                           help_text="RETURN_CLAIM: ticket id / reference")
    submitted_note      = models.TextField(blank=True)
    submitted_at        = models.DateTimeField(null=True, blank=True)
    # Claim work is submitted by one person even when the brief went to several,
    # so the payout has to know who actually did it.
    submitted_by        = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                            blank=True, related_name="worker_tasks_submitted")

    review_comment = models.TextField(blank=True)
    reviewed_by    = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                       blank=True, related_name="worker_tasks_reviewed")
    reviewed_at    = models.DateTimeField(null=True, blank=True)

    # Paid-once guards.
    reward_credited_at = models.DateTimeField(null=True, blank=True)
    bonus_credited_at  = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        db_table = "worker_tasks"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["business", "status"]),
            models.Index(fields=["business", "suborder_no"]),
        ]

    def __str__(self):
        return f"{self.task_type} · {self.platform} · {self.status}"

    @property
    def total_possible(self):
        """What this task pays if everything goes right."""
        return (self.reward_amount or 0) + (self.bonus_amount or 0)

    @property
    def awaiting_bonus(self):
        """Approved claim work whose Meesho outcome hasn't paid out yet."""
        return (
            self.task_type == self.TYPE_RETURN_CLAIM
            and self.status == self.STATUS_APPROVED
            and self.bonus_credited_at is None
            and (self.bonus_amount or 0) > 0
        )


class WalletEntry(models.Model):
    """
    One line of a worker's ledger. Balance is the sum of these, never a stored
    number — a stored balance and a ledger that disagree is a support ticket you
    can't answer.

    Earnings are positive. A settlement does NOT write a negative line; it
    stamps the entries it covers (see `settlement`), so "what have I paid" and
    "what is still owed" are both answerable, and paying someone can never be
    confused with them earning less.
    """

    KIND_LISTING       = "LISTING"        # approved listing task
    KIND_CLAIM_RAISED  = "CLAIM_RAISED"   # claim task accepted
    KIND_CLAIM_BONUS   = "CLAIM_BONUS"    # Meesho approved that claim
    KIND_ADJUSTMENT    = "ADJUSTMENT"     # manual correction, can be negative

    KIND_CHOICES = [
        (KIND_LISTING,      "Listing approved"),
        (KIND_CLAIM_RAISED, "Claim raised"),
        (KIND_CLAIM_BONUS,  "Claim approved bonus"),
        (KIND_ADJUSTMENT,   "Manual adjustment"),
    ]

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="wallet_entries")
    user = models.ForeignKey("accounts.User", on_delete=models.PROTECT,
                             related_name="wallet_entries")
    task = models.ForeignKey(WorkerTask, on_delete=models.SET_NULL, null=True, blank=True,
                             related_name="wallet_entries")
    # Listing pay is per SKU, so the ledger points at the exact listing it paid
    # for — "which of my listings earned this" has to be answerable.
    listing = models.ForeignKey("TaskListing", on_delete=models.SET_NULL, null=True, blank=True,
                                related_name="wallet_entries")

    kind   = models.CharField(max_length=20, choices=KIND_CHOICES, db_index=True)
    amount = models.DecimalField(max_digits=10, decimal_places=2,
                                 help_text="INR. Positive is earned; adjustments may be negative.")
    note   = models.TextField(blank=True)

    settlement = models.ForeignKey("WalletSettlement", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="entries")

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="wallet_entries_created")
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        db_table = "wallet_entries"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["user", "settlement"]),
            models.Index(fields=["business", "user"]),
        ]

    def __str__(self):
        return f"{self.user_id} {self.kind} ₹{self.amount}"

    @property
    def is_settled(self):
        return self.settlement_id is not None


class WalletSettlement(models.Model):
    """
    A payout: money actually handed over, and the ledger lines it covers.

    Recorded as its own row rather than a flag on each entry so there is one
    place that says how much was paid, when, and by what means — which is what
    you need when a worker asks about a payment from three weeks ago.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="wallet_settlements")
    user = models.ForeignKey("accounts.User", on_delete=models.PROTECT,
                             related_name="wallet_settlements")

    amount    = models.DecimalField(max_digits=12, decimal_places=2)
    paid_on   = models.DateField(default=timezone.localdate)
    method    = models.CharField(max_length=60, blank=True, help_text="UPI / cash / bank transfer")
    reference = models.CharField(max_length=150, blank=True, help_text="UTR or transaction note")
    note      = models.TextField(blank=True)

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="wallet_settlements_created")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "wallet_settlements"
        ordering = ["-paid_on", "-created_at"]

    def __str__(self):
        return f"{self.user_id} paid ₹{self.amount} on {self.paid_on}"


class TaskListing(models.Model):
    """
    One SKU created for a listing task.

    A task is a *product*; a listing is one SKU of it. Workers routinely create
    several variants from the same photo set, so the SKU had to stop being a
    single field on the task — otherwise a second variant meant either a second
    task (duplicating the brief and the rate) or overwriting the first.

    Each row is priced and approved on its own, so pay is genuinely per listing
    and rejecting one variant doesn't cost the worker the others.

    `sku_id` is unique per business: the same SKU listed twice is either a
    mistake or two people claiming the same work, and the database is the only
    place that can catch it reliably.
    """

    STATUS_PENDING  = "PENDING"
    STATUS_APPROVED = "APPROVED"
    STATUS_REJECTED = "REJECTED"
    STATUS_CHOICES = [
        (STATUS_PENDING,  "Awaiting review"),
        (STATUS_APPROVED, "Approved"),
        (STATUS_REJECTED, "Rejected"),
    ]

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="task_listings")
    task = models.ForeignKey(WorkerTask, on_delete=models.CASCADE, related_name="listings")
    created_by = models.ForeignKey("accounts.User", on_delete=models.PROTECT,
                                   related_name="task_listings")

    sku_id = models.CharField(max_length=300, db_index=True)

    # ── What was listed, as entered by the worker ─────────────────────────
    # Held here rather than on the task because they vary per variant, and
    # because this is the record of what was actually put on the marketplace.
    listing_price          = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True,
                                                 help_text="Selling price on the platform")
    wrong_defective_price  = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True,
                                                 help_text="Price claimed back for a wrong/defective return")
    mrp                    = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    min_settlement_amount  = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True,
                                                 help_text="Lowest settlement worth accepting")
    sku_prefix             = models.CharField(max_length=100, blank=True,
                                              help_text="The agreed prefix this SKU should start with")
    hsn_code               = models.CharField(max_length=20, blank=True, db_index=True)
    tax_percent            = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    notes                  = models.TextField(blank=True)

    # Set when this SKU came from a Bulk Listing generation rather than the
    # manual "add one SKU to a task" form. SET_NULL rather than CASCADE/
    # PROTECT — a paid, approved listing must never be destabilised if the
    # batch record it came from is ever removed.
    batch = models.ForeignKey(
        "BulkListingBatch", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="task_listings",
    )

    # ── Review ────────────────────────────────────────────────────────────
    status         = models.CharField(max_length=20, choices=STATUS_CHOICES,
                                      default=STATUS_PENDING, db_index=True)
    review_comment = models.TextField(blank=True)
    reviewed_by    = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                       blank=True, related_name="task_listings_reviewed")
    reviewed_at    = models.DateTimeField(null=True, blank=True)

    # Stamped when approval registered this SKU in the pricing catalogue, so a
    # re-approval can't create it twice and you can see which SKUs are live.
    added_to_catalog_at = models.DateTimeField(null=True, blank=True)

    # What this listing paid, frozen at approval. Copied from the task so that
    # changing a rate later cannot retroactively alter what somebody was paid.
    reward_amount      = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    reward_credited_at = models.DateTimeField(null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "task_listings"
        ordering = ["-created_at"]
        unique_together = [("business", "sku_id")]
        indexes = [
            models.Index(fields=["task", "status"]),
            models.Index(fields=["created_by", "status"]),
        ]

    def __str__(self):
        return f"{self.sku_id} ({self.status})"

    @property
    def prefix_ok(self):
        """Whether the SKU honours the prefix it was supposed to start with."""
        if not self.sku_prefix:
            return None
        return self.sku_id.lower().startswith(self.sku_prefix.lower())


class PlatformRate(models.Model):
    """
    What a piece of work pays, per platform.

    Kept as its own table so a rate is decided once and stays put until somebody
    changes it — task creation reads the current rate and copies it onto the
    task, and approval copies it again onto the listing. Editing a rate here
    therefore affects only future work, never anything already done.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="platform_rates")
    platform  = models.CharField(max_length=20, choices=WorkerTask.PLATFORM_CHOICES)
    task_type = models.CharField(max_length=20, choices=WorkerTask.TYPE_CHOICES,
                                 default=WorkerTask.TYPE_LISTING)

    # Null = the business-wide standing rate (today's only kind of row). A row
    # with a user set is that person's override, checked first — an admin who
    # wants to pay one worker more (or less) than the rest sets this instead of
    # retyping a rate on every task handed to them.
    user = models.ForeignKey("accounts.User", on_delete=models.CASCADE, null=True,
                             blank=True, related_name="platform_rates")

    reward_amount = models.DecimalField(max_digits=10, decimal_places=2, default=0)
    bonus_amount  = models.DecimalField(max_digits=10, decimal_places=2, default=0,
                                        help_text="Claim tasks only")

    updated_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="platform_rates_updated")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "platform_rates"
        ordering = ["platform", "task_type"]
        unique_together = [("business", "platform", "task_type", "user")]

    def __str__(self):
        who = f" for {self.user.username}" if self.user_id else ""
        return f"{self.platform} {self.task_type} ₹{self.reward_amount}{who}"


class TaskDocument(models.Model):
    """
    A how-to the team can refer to — the listing manual, a video walkthrough,
    the claim process. Just titled links, kept in a deliberate order, so the
    answer to "how do I do this" lives next to the work instead of in a chat.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="task_documents")
    title       = models.CharField(max_length=200)
    url         = models.TextField(blank=True)
    description = models.TextField(blank=True)
    # Which platform it explains, or blank for anything.
    platform    = models.CharField(max_length=20, blank=True)
    sort_order  = models.IntegerField(default=0)

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="task_documents_created")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "task_documents"
        ordering = ["sort_order", "title"]

    def __str__(self):
        return self.title


def _default_packaging_statuses():
    """Callable default — a JSONField must not share one mutable list."""
    return list(BusinessCostSetting.DEFAULT_PACKAGING_STATUSES)


class BusinessCostSetting(models.Model):
    """
    How a business wants its own costs charged against profit.

    Packaging is the case that needs a switch. A box is consumed the moment an
    order is packed, so whether a *returned* or *RTO* order should still carry
    that cost is a judgement about the business, not a fact in the data — one
    owner writes the wasted box off against the return, another only counts
    packaging on orders that actually sold. Rather than hard-code one opinion,
    every outcome is selectable and the owner decides.

    One row per business, created on first read so there is nothing to migrate
    and no null to guard against at the call site.
    """

    DELIVERED = "DELIVERED"
    RETURN    = "RETURN"
    RTO       = "RTO"
    EXCHANGE  = "EXCHANGE"
    CLAIM     = "CLAIM"

    PACKAGING_STATUS_CHOICES = [
        (DELIVERED, "Delivered"),
        (RETURN,    "Returned"),
        (RTO,       "RTO"),
        (EXCHANGE,  "Exchange"),
        (CLAIM,     "Claim"),
    ]
    ALL_PACKAGING_STATUSES = [s for s, _ in PACKAGING_STATUS_CHOICES]

    # Exactly what the app charged before this setting existed, so an existing
    # business sees its numbers unchanged until it deliberately opts in.
    DEFAULT_PACKAGING_STATUSES = [DELIVERED, EXCHANGE, CLAIM]

    business = models.OneToOneField(
        "accounts.Business", on_delete=models.CASCADE, related_name="cost_setting",
    )

    packaging_statuses = models.JSONField(
        default=_default_packaging_statuses,
        help_text="Order outcomes whose packaging cost is deducted from profit.",
    )

    # An exchange goes out twice, so it consumes two boxes. True keeps the
    # behaviour the profit engine has always had; a business that reuses the
    # customer's original packaging can turn it off.
    exchange_uses_two_packets = models.BooleanField(default=True)

    # Meesho's sale figures are GST-inclusive — the listing field is literally
    # `listing_price_incl_taxes`. So the tax owed on a ₹253 sale at 5% is the
    # slice already inside it (253 × 5/105 = ₹12.05), not ₹12.65 added on top.
    # Getting this backwards overstates the GST bill by the rate itself, so it
    # is a switch rather than an assumption.
    sale_price_includes_gst = models.BooleanField(default=True)

    # A set-aside of ₹ per order on every order that sells (delivered, exchange,
    # claim), so the losses that keep turning up — damages, missed claims, odd
    # deductions — are already paid for out of profit. Used for any SKU whose
    # own loss-recovery buffer (SKU Pricing) is not set; a SKU with its own
    # buffer is charged that instead, per unit.
    DEFAULT_BUFFER_PER_ORDER = Decimal("6")
    default_buffer_per_order = models.DecimalField(max_digits=8, decimal_places=2,
                                                   default=DEFAULT_BUFFER_PER_ORDER)

    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="cost_settings_updated")

    class Meta:
        db_table = "business_cost_settings"

    def __str__(self):
        return f"Cost settings for {self.business_id}"

    def charges_packaging_for(self, status_key):
        """Whether an order that ended in `status_key` carries its packaging cost."""
        return (status_key or "").upper() in set(self.packaging_statuses or [])


class FlipkartOrderPayment(models.Model):
    """
    One line item from the "Orders" sheet of a Flipkart Settlement Report
    (xlsx). Each row is one order-item's settlement — `settlement_value` is the
    actual net amount paid for that item (Sale Amount + Total Offer Amount +
    My Share + Marketplace Fee + Taxes + Offer Adjustments + Protection Fund +
    Refund, i.e. column "Bank Settlement Value" in the sheet), used as the
    revenue side of the profit formula the same way Meesho's
    final_settlement_amount / payout_value are used elsewhere.

    The same order item can reappear in a later settlement file (e.g. an
    adjustment or return recovery paid out under a different NEFT batch), so
    the natural key is (business, order_item_id, neft_id) rather than just
    order_item_id — re-uploading the same report updates those rows in place.
    """

    neft_id       = models.CharField(max_length=100, null=True, blank=True)
    payment_date  = models.DateField(null=True, blank=True)

    order_id      = models.CharField(max_length=100, db_index=True)
    order_item_id = models.CharField(max_length=100, db_index=True)
    order_date    = models.DateField(null=True, blank=True)
    dispatch_date = models.DateField(null=True, blank=True)

    seller_sku    = models.CharField(max_length=200, null=True, blank=True, db_index=True)
    quantity      = models.PositiveIntegerField(default=1)
    fulfilment_type = models.CharField(max_length=100, null=True, blank=True)
    product_sub_category = models.CharField(max_length=200, null=True, blank=True)

    sale_amount         = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    total_offer_amount  = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    my_share            = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    marketplace_fee     = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    taxes               = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    offer_adjustments   = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    protection_fund     = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    refund              = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    settlement_value    = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    tcs               = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    tds               = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    gst_on_mp_fees    = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)

    return_type        = models.CharField(max_length=100, null=True, blank=True)
    item_return_status = models.CharField(max_length=100, null=True, blank=True)

    invoice_id   = models.CharField(max_length=100, null=True, blank=True)
    invoice_date = models.DateField(null=True, blank=True)

    # When Seller Hub's payments last confirmed this row (flipkart_sync.py) — empty
    # for a row only a Settlement Report upload has written.
    synced_at = models.DateTimeField(null=True, blank=True)
    # Who wrote its figures: a Settlement Report upload, or Seller Hub's payments (the sync).
    SOURCE_REPORT, SOURCE_SELLER_HUB = "report", "seller_hub"
    source = models.CharField(max_length=12, default=SOURCE_REPORT)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey(
        "accounts.Business", on_delete=models.PROTECT,
    )

    class Meta:
        db_table = "flipkart_order_payments"
        ordering = ["-order_date"]
        unique_together = [("business", "order_item_id", "neft_id")]

    def __str__(self):
        return self.order_item_id

    @property
    def is_returned(self):
        rt = (self.return_type or "").strip().upper()
        return bool(rt) and rt != "NA"


class FlipkartOrder(models.Model):
    """
    One order item from Flipkart's Orders report (the seller-hub export of
    every item ordered, whatever its status) — the order-side counterpart of
    FlipkartOrderPayment, which is the money-side. Meesho keeps the same split
    (Order vs OrderPayment) and so does this: an order here may have no payment
    yet (not settled), one, or several (sale + return reversal).

    `order_item_id` is stored without the report's "OI:" prefix so it joins
    straight to FlipkartOrderPayment.order_item_id, and `sku` without the
    quotes and "SKU:" prefix the export wraps around it so it joins to the SKU
    pricing table.
    """

    order_item_id = models.CharField(max_length=100, db_index=True)
    order_id      = models.CharField(max_length=100, db_index=True)

    order_date          = models.DateField(null=True, blank=True)
    order_approval_date = models.DateField(null=True, blank=True)
    order_item_status   = models.CharField(max_length=50, blank=True, default="", db_index=True)

    sku           = models.CharField(max_length=200, blank=True, default="", db_index=True)
    fsn           = models.CharField(max_length=50, blank=True, default="")
    product_title = models.CharField(max_length=500, blank=True, default="")
    quantity      = models.PositiveIntegerField(default=1)

    fulfilment_type    = models.CharField(max_length=50, blank=True, default="")
    logistics_partner  = models.CharField(max_length=100, blank=True, default="")
    delivery_tracking_id = models.CharField(max_length=100, blank=True, default="")

    cancellation_date   = models.DateField(null=True, blank=True)
    cancellation_reason = models.CharField(max_length=255, blank=True, default="")
    return_approval_date = models.DateField(null=True, blank=True)
    return_id           = models.CharField(max_length=100, blank=True, default="")
    return_reason       = models.CharField(max_length=255, blank=True, default="")
    return_sub_reason   = models.CharField(max_length=255, blank=True, default="")

    dispatch_by_date     = models.DateField(null=True, blank=True)
    dispatched_date      = models.DateField(null=True, blank=True)
    dispatch_sla_breached = models.BooleanField(default=False)
    deliver_by_date      = models.DateField(null=True, blank=True)
    delivery_date        = models.DateField(null=True, blank=True)
    delivery_sla_breached = models.BooleanField(default=False)

    # When Seller Hub's orders or payments last confirmed this row (flipkart_sync.py) —
    # empty for a row only an Orders report upload has written.
    synced_at = models.DateTimeField(null=True, blank=True)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT)

    class Meta:
        db_table = "flipkart_orders"
        ordering = ["-order_date", "-id"]
        unique_together = [("business", "order_item_id")]
        indexes = [
            # Order scanning resolves a Flipkart parcel by its tracking id (the
            # AWB on the parcel) or its order id.
            models.Index(fields=["business", "delivery_tracking_id"], name="fk_order_biz_tracking_idx"),
            models.Index(fields=["business", "order_id"], name="fk_order_biz_order_idx"),
        ]

    def __str__(self):
        return self.order_item_id


class FlipkartOtherCharge(models.Model):
    """
    A non-order line of a Flipkart Settlement Report — ad-wallet top-ups,
    fines, protection-fund (SPF) payouts, MP-fee rebates, service fees and the
    like. These move real money in the same NEFT batches as the order rows, so
    they belong in the P&L next to them (Meesho's equivalents are AdsCost /
    CompensationRecovery).

    `amount` is the sheet's own "Settlement Value": negative is money out,
    positive money in. Rows whose settlement value is zero (an ads "redeem" row
    only moves wallet balance, not cash) are not stored.
    """

    CATEGORY_ADS            = "ads"
    CATEGORY_FINES          = "fines"
    CATEGORY_SPF            = "spf"
    CATEGORY_MP_FEE_REBATE  = "mp_fee_rebate"
    CATEGORY_STORAGE_RECALL = "storage_recall"
    CATEGORY_SERVICES       = "services"
    CATEGORY_TAX            = "tax"
    CATEGORY_CHOICES = [
        (CATEGORY_ADS, "Ads"),
        (CATEGORY_FINES, "Fines"),
        (CATEGORY_SPF, "Protection fund (SPF)"),
        (CATEGORY_MP_FEE_REBATE, "MP fee rebate"),
        (CATEGORY_STORAGE_RECALL, "Storage & recall"),
        (CATEGORY_SERVICES, "Services"),
        (CATEGORY_TAX, "TCS recovery / TDS claims"),
    ]

    category     = models.CharField(max_length=20, choices=CATEGORY_CHOICES, db_index=True)
    # The report sheet the row came from ("Ads", "Fines", "Google Ads Services"...)
    source_sheet = models.CharField(max_length=60, blank=True, default="")
    neft_id      = models.CharField(max_length=100, blank=True, default="")
    payment_date = models.DateField(null=True, blank=True)
    reference_id = models.CharField(max_length=200, blank=True, default="")
    description  = models.CharField(max_length=255, blank=True, default="")
    amount       = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    # A Settlement Report upload, or Seller Hub's payments (the sync). A report uploaded
    # later for the same NEFT id replaces the sync's rows: it says the same, in more detail.
    SOURCE_REPORT, SOURCE_SELLER_HUB = "report", "seller_hub"
    source = models.CharField(max_length=12, default=SOURCE_REPORT)

    uploaded_at = models.DateTimeField(auto_now_add=True)
    updated_at  = models.DateTimeField(auto_now=True)

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT)

    class Meta:
        db_table = "flipkart_other_charges"
        ordering = ["-payment_date", "-id"]
        unique_together = [("business", "source_sheet", "neft_id", "reference_id", "description")]

    def __str__(self):
        return f"{self.source_sheet} {self.reference_id}"


class FlipkartPayout(models.Model):
    """
    One payment Flipkart made (or is making) to the seller's bank — a row of
    Seller Hub's Payments > Previous payments, as the sync last read it
    (flipkart_sync.py). Prepaid and postpaid orders are paid in separate
    transfers, each with its own advice id and, once the bank has it, its UTR.

    The UTR is the "NEFT ID" of a Settlement Report, so a payout joins to its
    order rows (FlipkartOrderPayment.neft_id) and its non-order charges
    (FlipkartOtherCharge.neft_id): transfer = order items + other charges, which
    is what the reconciliation checks. `items_*` is what Seller Hub itself listed
    under the payout when it was read.
    """
    STATUS_IN_PROGRESS = "in_progress"     # approved, money not at the bank yet (no UTR)
    STATUS_PAID = "paid"

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="flipkart_payouts")
    advice_id = models.CharField(max_length=40)
    utr = models.CharField(max_length=100, blank=True, default="", db_index=True)
    payment_date = models.DateField(db_index=True)
    settlement_type = models.CharField(max_length=10)               # PREPAID | POSTPAID
    status = models.CharField(max_length=20, default=STATUS_IN_PROGRESS)
    flipkart_status = models.CharField(max_length=40, blank=True, default="")   # approved / completed, as Flipkart says
    transfer_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    items_count = models.IntegerField(null=True, blank=True)
    items_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    items_read_at = models.DateTimeField(null=True, blank=True)
    # Seller Hub's own split of the transfer: [{"group": "orderItem", "label": "Orders", "amount": …}, …]
    # (orders, MP fee rebate, services & fines, protection fund, taxation) — they add up to it.
    breakdown = models.JSONField(default=list, blank=True)
    read_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_payouts"
        ordering = ["-payment_date", "settlement_type"]
        unique_together = [("business", "advice_id")]

    def __str__(self):
        return f"{self.payment_date} {self.settlement_type} {self.transfer_amount}"


class FlipkartOutstandingPayment(models.Model):
    """
    An order item Flipkart will pay (or recover) on a coming date — Seller Hub's
    Payments > Upcoming, as the sync last read it. Replaced on every read, and
    kept apart from FlipkartOrderPayment on purpose (as Meesho's outstanding
    payments are): a FlipkartOrderPayment row is money that has landed.
    """
    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="flipkart_outstanding")
    order_item_id = models.CharField(max_length=100, db_index=True)
    order_id = models.CharField(max_length=100, blank=True, default="")
    sku = models.CharField(max_length=200, blank=True, default="")
    settlement_type = models.CharField(max_length=10)
    description = models.CharField(max_length=100, blank=True, default="")   # Sale / Return / Promotions…
    order_status = models.CharField(max_length=50, blank=True, default="")
    order_date = models.DateField(null=True, blank=True)
    dispatch_date = models.DateField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True, db_index=True)
    sale_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    settlement_value = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    details = models.JSONField(default=dict, blank=True)               # every field Seller Hub gave
    read_at = models.DateTimeField()

    class Meta:
        db_table = "flipkart_outstanding_payments"
        ordering = ["due_date", "order_item_id"]

    def __str__(self):
        return f"{self.order_item_id} {self.due_date}"


class ListingImage(models.Model):
    """One listing photo stored in object storage (Cloudflare R2), linked to
    the parent SKU it was cropped for.

    `image_no` is the unique number the seller sees — in the downloaded
    filename (`<product>-<image_no>.jpg`) and the object key — and it never
    changes or gets reused within a business, so "image 1042" always means
    one photo. The pixels are never touched: marketplaces reject watermarked
    catalog images.

    Only `uploaded` rows count as linked. A row is created `pending` when the
    browser is given its signed upload url and becomes `uploaded` only after
    the server has seen the object in the bucket (listing_images_confirm). The
    gap matters: an upload that dies half-way must never leave a parent
    pointing at a url that 404s inside a Meesho listing.

    `sha256` makes a re-upload of the same crop return the existing image
    instead of storing a second copy under a new number.
    """

    STATUS_PENDING = "pending"
    STATUS_UPLOADED = "uploaded"
    STATUS_CHOICES = [(STATUS_PENDING, "Pending upload"), (STATUS_UPLOADED, "Uploaded")]

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT,
                                 related_name="listing_images")
    image_no = models.PositiveIntegerField()
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="listing_images")
    product_name = models.CharField(max_length=255, blank=True)
    # The folder this image lives in inside the bucket — the same name as the
    # zip it was downloaded in, so a seller can find a batch in the R2
    # dashboard by the name they gave it. One folder per product: a later
    # batch for the same parent goes into the same folder, a different parent
    # that happens to reuse the name gets "<name>-001", "-002", …
    # (see listing_images_views._resolve_folder).
    folder = models.CharField(max_length=120, blank=True, db_index=True)
    sha256 = models.CharField(max_length=64)
    # 255, not more: this column is uniquely indexed, and MySQL (production)
    # can refuse a unique index on a wider utf8mb4 column. Keys are ~45
    # characters (listing-images/<biz>/<yyyy>/<mm>/<rand8>-<no>.jpg).
    key = models.CharField(max_length=255, unique=True)
    content_type = models.CharField(max_length=100)
    bytes = models.PositiveIntegerField(default=0)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_PENDING,
                              db_index=True)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True,
                                   blank=True, related_name="listing_images_created")
    created_at = models.DateTimeField(auto_now_add=True)
    uploaded_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "listing_images"
        ordering = ["-image_no"]
        unique_together = [("business", "image_no")]
        indexes = [models.Index(fields=["business", "sha256"])]

    def __str__(self):
        return f"#{self.image_no} {self.key}"


class ListingImageCounter(models.Model):
    """The last image number handed out per business.

    A row of its own so allocation can lock it (select_for_update): working
    out the next number from MAX(image_no) races when two batches upload at
    once and both read the same maximum.
    """

    business = models.OneToOneField("accounts.Business", on_delete=models.CASCADE,
                                    primary_key=True, related_name="listing_image_counter")
    last_no = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "listing_image_counters"


class InsightAIReport(models.Model):
    """
    One AI write-up of the Business Insights page, kept so that opening the
    page again doesn't pay for the same analysis twice. `data_hash` is a hash
    of exactly what was sent to the model: while the numbers haven't changed
    the stored report is reused; a new upload changes the hash, and the next
    request writes a fresh one.
    """
    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="insight_ai_reports")
    date_from = models.DateField()
    date_to = models.DateField()
    data_hash = models.CharField(max_length=64, db_index=True)
    model_name = models.CharField(max_length=80)
    report = models.JSONField()
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "insight_ai_reports"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["business", "date_from", "date_to"])]


class ListingPrice(models.Model):
    """
    The selling price a seller has decided on for a parent product on one
    marketplace, set from the Listing Hub. The hub always shows a recommended
    price worked out from cost, fees and return history; this row is the
    manual override listing managers should use instead, when someone has set
    one. One per parent per platform.
    """
    PLATFORM_MEESHO = "meesho"
    PLATFORM_FLIPKART = "flipkart"
    PLATFORM_CHOICES = [(PLATFORM_MEESHO, "Meesho"), (PLATFORM_FLIPKART, "Flipkart")]

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="listing_prices")
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.CASCADE, related_name="listing_prices")
    platform = models.CharField(max_length=20, choices=PLATFORM_CHOICES)
    price = models.DecimalField(max_digits=10, decimal_places=2)
    mrp = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    note = models.CharField(max_length=255, blank=True)
    updated_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="listing_prices_set")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "listing_prices"
        unique_together = [("parent", "platform")]

    def __str__(self):
        return f"{self.parent.item_id} · {self.platform} · {self.price}"


class ListingHubLink(models.Model):
    """
    An admin's statement that a saved listing — a Bulk Listing sheet or a
    browser-extension template — belongs to a product (parent SKU).

    Most listings find their product on their own: a sheet made after parents
    became required carries its parent, and a sheet's SKU ids usually sit under
    one on SKU Pricing. Older sheets, and every extension template, have
    neither, so without this they never appear on any product in the Listing
    Hub. A link here always wins over the automatic match.
    """
    KIND_SHEET = "sheet"
    KIND_TEMPLATE = "template"
    KIND_CHOICES = [(KIND_SHEET, "Bulk Listing sheet"), (KIND_TEMPLATE, "Extension template")]

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="listing_hub_links")
    kind = models.CharField(max_length=20, choices=KIND_CHOICES)
    object_id = models.PositiveIntegerField()
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.CASCADE, related_name="listing_hub_links")
    linked_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name="listing_hub_links_made")
    linked_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "listing_hub_links"
        unique_together = [("business", "kind", "object_id")]

    def __str__(self):
        return f"{self.kind} {self.object_id} → {self.parent.item_id}"


class ListingHubPause(models.Model):
    """A product an admin has paused: it no longer shows in the Listing Hub
    for listing managers (admins still see it, marked paused, and can resume
    it). Deleting the row resumes the product."""
    parent = models.OneToOneField(ParentItemPrice, on_delete=models.CASCADE, related_name="listing_pause")
    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="listing_pauses")
    note = models.CharField(max_length=255, blank=True)
    paused_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name="listing_pauses_made")
    paused_at = models.DateTimeField(auto_now_add=True)
    # True when the Return Guard paused it (returns or losses over the limit),
    # not a person — paused_by is empty then, and the alert says why.
    auto = models.BooleanField(default=False)

    class Meta:
        db_table = "listing_hub_pauses"

    def __str__(self):
        return f"paused: {self.parent.item_id}"


class SkuPause(models.Model):
    """One SKU paused on its own (by the Return Guard or a person). Pausing a
    parent product pauses each of its SKUs this way too, so a SKU can also be
    paused and resumed one at a time. Paused SKUs are left out of the Listing
    Hub's listings. Deleting the row resumes the SKU."""
    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="sku_pauses")
    sku = models.OneToOneField(FinalPrice, on_delete=models.CASCADE, related_name="sku_pause")
    note = models.CharField(max_length=255, blank=True)
    paused_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                  related_name="sku_pauses_made")
    auto = models.BooleanField(default=False)
    paused_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "sku_pauses"

    def __str__(self):
        return f"paused: {self.sku.sku_id}"


class ReturnGuardAlert(models.Model):
    """
    A product the Return Guard paused on its own — because too many of its
    orders come back (RETURNS) or it sold in quantity below cost (LOSS) — or
    that a person paused from the Return Analysis. Shown on the page until seen.
    """
    KIND_RETURNS = "returns"
    KIND_LOSS = "loss"
    KIND_MANUAL = "manual"
    KIND_CHOICES = [(KIND_RETURNS, "Returns over the limit"), (KIND_LOSS, "Selling at a loss"),
                    (KIND_MANUAL, "Paused by hand")]

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="return_guard_alerts")
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="return_guard_alerts")
    parent_item_id = models.CharField(max_length=255)
    sku = models.CharField(max_length=200, blank=True)          # set when one SKU was paused, not the whole parent
    kind = models.CharField(max_length=10, choices=KIND_CHOICES)
    message = models.CharField(max_length=500)
    days = models.PositiveIntegerField(default=30)
    orders = models.PositiveIntegerField(default=0)            # units delivered to customers (kept + customer-returned)
    returns = models.PositiveIntegerField(default=0)           # of those, units customers returned (RTO not counted)
    rate = models.FloatField(null=True, blank=True)            # returns ÷ orders, in %
    units_sold = models.PositiveIntegerField(default=0)        # delivered units (LOSS)
    loss = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    seen = models.BooleanField(default=False)
    # Set when someone resumes the product: the guard leaves it alone for a while after.
    resumed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "return_guard_alerts"
        ordering = ["-created_at", "-id"]
        indexes = [models.Index(fields=["business", "seen"])]

    def __str__(self):
        return f"{self.kind}: {self.parent_item_id}"


class ReturnScan(models.Model):
    """
    One returned parcel received at the returns desk (Return Scan).

    The Delivered returns sheet says which returns Meesho delivered back on a
    day; scanning each parcel as it is unpacked is how the desk proves they
    all came. A scan links to its ReturnDelivery when the code matches one —
    one row per return, a re-scan just bumps the count — and is still kept
    when nothing matches (return_delivery empty), so a parcel with no sheet
    row yet is on record and links up later.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.PROTECT)
    return_delivery = models.ForeignKey("ReturnDelivery", on_delete=models.SET_NULL, null=True, blank=True,
                                        related_name="desk_scans")
    # A Flipkart return instead: the order item it matched (by its tracking id — an RTO comes back under the
    # AWB it went out on — order id, order item id or return id). One scan per item, as Meesho's.
    flipkart_order = models.ForeignKey("FlipkartOrder", on_delete=models.SET_NULL, null=True, blank=True,
                                       related_name="return_scans")
    # …and the return itself, from Seller Hub's Returns (FlipkartReturn) — its reverse AWB, courier and status.
    flipkart_return = models.ForeignKey("FlipkartReturn", on_delete=models.SET_NULL, null=True, blank=True,
                                        related_name="return_scans")
    # The desk tab it was scanned on ("" Meesho, "flipkart") — where a scan that matched nothing waits.
    platform = models.CharField(max_length=10, blank=True, default="")
    scanned_code = models.CharField(max_length=150)
    # Snapshot of what the scan matched, so the record reads on its own.
    suborder_no  = models.CharField(max_length=100, blank=True, db_index=True)
    awb_number   = models.CharField(max_length=100, blank=True, db_index=True)
    courier_name = models.CharField(max_length=100, blank=True)
    sku          = models.CharField(max_length=300, blank=True)
    qty          = models.PositiveIntegerField(default=1)
    # The day the parcel was received at the desk — a calendar day, the same
    # kind of day as the sheet's Delivered Date it is matched against.
    scan_day         = models.DateField(db_index=True)
    scan_count       = models.PositiveIntegerField(default=1)
    first_scanned_at = models.DateTimeField(auto_now_add=True)
    last_scanned_at  = models.DateTimeField()
    scanned_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="return_scans")
    # A packet that came back damaged / tampered: listed in the evening, per
    # courier, to raise with the delivery boy — then marked reported.
    damaged     = models.BooleanField(default=False, db_index=True)
    damage_note = models.CharField(max_length=200, blank=True)
    damaged_at  = models.DateTimeField(null=True, blank=True)
    damaged_by  = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    reported_at = models.DateTimeField(null=True, blank=True, help_text="When it was marked with the delivery boy")
    reported_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")

    class Meta:
        db_table = "return_scans"
        ordering = ["-last_scanned_at"]
        indexes = [models.Index(fields=["business", "scan_day"], name="return_scan_day_idx")]

    def __str__(self):
        return f"{self.scanned_code} | {self.scan_day}"


class FlipkartReturn(ClaimWindowMixin, models.Model):
    """
    One Flipkart return, as Seller Hub's Returns page lists it (returns_getReturnsV2, synced by
    flipkart_returns.py): the parcel coming back — its tracking id (the reverse AWB; an RTO's is the one it
    went out on) and courier — what's in it, why, and where it is: requested, approved, picked up, out for
    delivery, completed (delivered back to us) — or closed without coming (lost, do not expect, rejected).
    Return Scan matches the parcels received against these.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="flipkart_returns")
    return_id = models.CharField(max_length=100)
    order_id = models.CharField(max_length=100, blank=True, db_index=True)
    order_item_id = models.CharField(max_length=100, blank=True, db_index=True)   # the first item's
    order_item_ids = models.CharField(max_length=500, blank=True)                 # every item's, comma-separated
    tracking_id = models.CharField(max_length=100, blank=True, db_index=True)
    courier = models.CharField(max_length=100, blank=True)
    return_type = models.CharField(max_length=60, blank=True)          # as Flipkart says it (customer / courier…)
    rto = models.BooleanField(default=False)                           # the courier brought it back, never delivered
    status = models.CharField(max_length=60, blank=True)
    shipment_status = models.CharField(max_length=60, blank=True)
    closed_status = models.CharField(max_length=60, blank=True)
    status_text = models.CharField(max_length=200, blank=True)
    # Where the parcel is, read from the above: on_the_way | out_for_delivery | delivered | lost | not_expected | cancelled
    state = models.CharField(max_length=20, default="on_the_way", db_index=True)
    sku = models.CharField(max_length=300, blank=True)
    title = models.CharField(max_length=500, blank=True)
    quantity = models.PositiveIntegerField(default=1)
    reason = models.CharField(max_length=255, blank=True)
    sub_reason = models.CharField(max_length=255, blank=True)
    image_url = models.URLField(max_length=500, blank=True)
    items = models.JSONField(default=list, blank=True)
    requested_date = models.DateField(null=True, blank=True)
    approved_date = models.DateField(null=True, blank=True, db_index=True)
    picked_up_date = models.DateField(null=True, blank=True)
    out_for_delivery_date = models.DateField(null=True, blank=True)
    completed_date = models.DateField(null=True, blank=True, db_index=True)    # delivered back to us
    promise_date = models.DateField(null=True, blank=True)                     # when Flipkart says it'll come
    raw = models.JSONField(default=dict, blank=True)
    synced_at = models.DateTimeField()

    # ── Claim work on Returns & Claims (the app's, never the sync's — as ReturnDelivery's) ──
    # Flipkart's SPF claim for a return delivered back damaged / wrong is raised within this many days of it
    # coming back (completed_date); the UI warns from WARN_FROM_DAY.
    CLAIM_WINDOW_DAYS = 2
    WARN_FROM_DAY = 1
    OPEN_CLAIM_STATUSES = ReturnDelivery.OPEN_CLAIM_STATUSES
    claim_status = models.CharField(max_length=20, choices=ReturnDelivery.CLAIM_STATUS_CHOICES,
                                    default=ReturnDelivery.CLAIM_UNREVIEWED, db_index=True)
    claim_marked_at = models.DateTimeField(null=True, blank=True)
    claim_raised_at = models.DateTimeField(null=True, blank=True)
    claim_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    claim_reference = models.CharField(max_length=150, blank=True, help_text="Flipkart SPF ticket / claim id")
    claim_notes = models.TextField(blank=True)
    verify_result = models.CharField(max_length=20, choices=ReturnDelivery.VERIFY_CHOICES, blank=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    packet_id = models.CharField(max_length=150, blank=True, db_index=True)
    packet_check = models.CharField(max_length=20, choices=ReturnDelivery.PACKET_CHECK_CHOICES, blank=True)
    packet_matched_against = models.CharField(max_length=150, blank=True)
    packet_scanned_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_returns"
        ordering = ["-approved_date", "-id"]
        unique_together = [("business", "return_id")]
        indexes = [models.Index(fields=["business", "completed_date"]),
                   models.Index(fields=["business", "claim_status"])]

    def __str__(self):
        return f"{self.return_id} | {self.state}"

    @property
    def delivered_date(self):
        """Delivered back to us — the day the claim window counts from."""
        return self.completed_date


class OrderScanSetting(models.Model):
    """
    Which businesses one person's Order Scan desk combines — saved to their
    account, so it is the same on every device and survives logging out.

    Everyone's desk combines all the businesses they are assigned to by
    default; an admin can narrow it to the ones they want counted together.
    An empty list means "all of them".
    """
    user = models.OneToOneField("accounts.User", on_delete=models.CASCADE, related_name="order_scan_setting")
    business_ids = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "order_scan_settings"

    def __str__(self):
        return f"Order scan for {self.user_id}: {self.business_ids or 'all'}"


# ── Meesho API sync ───────────────────────────────────────────────────────────
# The tables below are written by BOTH apps: Django (the login page, the
# Refresh button) and the Rails/Sidekiq worker in sync/ (which logs in to the
# Meesho supplier panel, keeps the session and pulls data on a schedule).
# Django owns the schema — Rails maps onto these tables and never migrates.
# Secrets are AES-256-GCM encrypted with MEESHO_SYNC_KEY (see meesho_sync.py and
# sync/app/lib/secret_box.rb, which must agree on the format).

class MeeshoAccount(models.Model):
    """One business's Meesho supplier-panel login and its session."""

    STATUS_NEW        = "NEW"          # saved, first login queued
    STATUS_LOGGING_IN = "LOGGING_IN"
    STATUS_ACTIVE     = "ACTIVE"       # session cookies held, sync running
    STATUS_FAILED     = "FAILED"       # last login was refused — see status_message
    STATUS_DISABLED   = "DISABLED"     # disconnected by an admin
    STATUS_CHOICES = [(s, s.replace("_", " ").title()) for s in
                      (STATUS_NEW, STATUS_LOGGING_IN, STATUS_ACTIVE, STATUS_FAILED, STATUS_DISABLED)]

    business = models.OneToOneField("accounts.Business", on_delete=models.CASCADE, related_name="meesho_account")
    phone_number = models.CharField(max_length=20)
    password_enc = models.TextField(help_text="AES-GCM encrypted — never shown, never logged")
    # What the panel's login form sends alongside the password. device_id is
    # the phone number unless set; the other two identify the browser session.
    device_id  = models.CharField(max_length=64, blank=True)
    instance   = models.CharField(max_length=128, blank=True)
    browser_id = models.CharField(max_length=128, blank=True)

    cookies_enc = models.TextField(blank=True, help_text="Encrypted JSON of the session cookies")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_NEW)
    status_message = models.TextField(blank=True)
    supplier_id = models.CharField(max_length=64, blank=True)
    supplier_name = models.CharField(max_length=255, blank=True)
    # The supplier's short code in panel URLs (/fulfillment/<code>/orders) — the
    # data APIs send it as the "identifier" header. Read from the login when it
    # comes back there; an admin can set it by hand otherwise.
    supplier_identifier = models.CharField(max_length=64, blank=True)
    last_login_at = models.DateTimeField(null=True, blank=True)

    sync_enabled = models.BooleanField(default=True)
    sync_interval_minutes = models.PositiveIntegerField(default=5)
    last_sync_at = models.DateTimeField(null=True, blank=True)
    # When the sync worker last changed the orders table. The worker writes
    # behind Django's back (no model signals), so the API response cache keys
    # on this to drop answers computed before the change (api_cache).
    orders_changed_at = models.DateTimeField(null=True, blank=True)
    last_sync_status = models.CharField(max_length=20, blank=True)
    last_sync_message = models.TextField(blank=True)

    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_sync_accounts"

    def __str__(self):
        return f"Meesho {self.phone_number[-4:].rjust(10, '•')} for {self.business_id}"


class MeeshoSyncRun(models.Model):
    """One login or data pull — the history shown on the sync page."""

    KIND_LOGIN = "LOGIN"
    KIND_SYNC  = "SYNC"
    TRIGGER_SCHEDULE = "SCHEDULE"
    TRIGGER_MANUAL   = "MANUAL"
    STATUS_QUEUED  = "QUEUED"
    STATUS_RUNNING = "RUNNING"
    STATUS_OK      = "OK"
    STATUS_FAILED  = "FAILED"

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="runs")
    kind = models.CharField(max_length=10)
    trigger = models.CharField(max_length=10, default=TRIGGER_SCHEDULE)
    status = models.CharField(max_length=10, default=STATUS_QUEUED)
    message = models.TextField(blank=True)
    records = models.PositiveIntegerField(default=0)
    # What a run produced, when it is more than a message — e.g. a label run's
    # {"label_url", "success", "total"} from Meesho.
    result = models.JSONField(null=True, blank=True)
    queued_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_sync_runs"
        ordering = ["-queued_at"]
        indexes = [models.Index(fields=["account", "queued_at"], name="meesho_run_acct_idx")]


class MeeshoSyncSnapshot(models.Model):
    """The latest response from one Meesho endpoint, kept as returned."""

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="snapshots")
    endpoint = models.CharField(max_length=64)
    http_status = models.PositiveIntegerField(default=0)
    payload = models.JSONField(null=True, blank=True)
    fetched_at = models.DateTimeField()

    class Meta:
        db_table = "meesho_sync_snapshots"
        unique_together = [("account", "endpoint")]


class MeeshoAutoSetting(models.Model):
    """
    The Meesho automation, set on Meesho → Settings (one row):
    accept every pending order every `accept_every_minutes`, and make the
    labels of every ready-to-ship order not downloaded yet at each of
    `label_times` (IST, "HH:MM"). The sync worker's every-minute scheduler
    reads it (MeeshoScheduleJob) and keeps last_*_at.
    """

    ACCEPT_CHOICES = [0, 15, 30, 60, 120, 240]

    enabled = models.BooleanField(default=False)
    accept_every_minutes = models.PositiveIntegerField(default=30)     # 0 = never accept by itself
    label_times = models.JSONField(default=list, blank=True)           # ["17:00", …], IST
    # Send each automatic labels PDF on the channels set up in .env (WhatsApp,
    # Telegram, email — notify.py) as soon as it is made.
    send_labels = models.BooleanField(default=False)
    # Nightly stock: every live (not paused) SKU set to `stock_refill_qty` on
    # Meesho at `stock_refill_time` (IST) — MeeshoStockRefillJob. Off by default.
    stock_refill_enabled = models.BooleanField(default=False)
    stock_refill_time = models.CharField(max_length=5, default="21:00")
    stock_refill_qty = models.PositiveIntegerField(default=5000)
    last_stock_refill_at = models.DateTimeField(null=True, blank=True)
    # Return Guard: pause products over the returns limit by itself every morning. Off unless an admin turns it on.
    return_guard_auto = models.BooleanField(default=False)
    # Ads auto-pause (MeeshoAdsJob, every ads read): a catalog in a live campaign that has spent more than
    # `ads_pause_spend` today (IST) with no more than `ads_pause_orders` orders today is paused in that campaign.
    # Off unless an admin turns it on.
    ads_auto_pause = models.BooleanField(default=False)
    ads_pause_spend = models.DecimalField(max_digits=8, decimal_places=2, default=35)
    ads_pause_orders = models.PositiveIntegerField(default=0)
    # Sale-loss guard (sale_loss.py): a SKU whose labels are made while it sells below cost is paused on
    # Meesho by itself. Off unless an admin turns it on — the alert is made either way.
    loss_auto_pause = models.BooleanField(default=False)
    last_accept_at = models.DateTimeField(null=True, blank=True)
    last_labels_at = models.DateTimeField(null=True, blank=True)
    updated_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_auto_settings"

    @classmethod
    def get(cls):
        return cls.objects.order_by("pk").first() or cls.objects.create(label_times=["17:00"])


class MeeshoSyncSetting(models.Model):
    """
    How often each kind of Meesho data is read, and how much of it — set on
    Meesho → Settings → Sync schedule (one row). The sync worker reads it every
    minute (MeeshoScheduleJob and each job); an interval of 0 pauses that read.
    Orders' own interval is each account's sync_interval_minutes, which saving
    here sets for every account.
    """

    RETURN_WINDOWS = ["last_2_week", "last_1_month"]

    orders_every = models.PositiveIntegerField(default=5)
    shipped_every = models.PositiveIntegerField(default=15)
    inventory_every = models.PositiveIntegerField(default=30)
    inventory_sku_reads = models.PositiveIntegerField(default=300)    # catalogs whose SKUs are read per run
    payments_every = models.PositiveIntegerField(default=120)
    payments_paid_days = models.PositiveIntegerField(default=15)
    payments_upcoming_days = models.PositiveIntegerField(default=7)
    returns_every = models.PositiveIntegerField(default=10)
    returns_window = models.CharField(max_length=20, default="last_2_week")   # delivered / lost returns read for
    ads_every = models.PositiveIntegerField(default=5)                    # Meesho Ads: campaigns, spend, auto-pause check
    updated_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_sync_settings"

    @classmethod
    def get(cls):
        return cls.objects.order_by("pk").first() or cls.objects.create()


class MeeshoLabelFile(models.Model):
    """
    A labels PDF ready to print: every business's labels from one Generate
    (or one automatic labels run), merged and sorted by parent SKU. Kept here
    because Meesho's own links expire within the hour.
    """

    TRIGGER_AUTO = "AUTO"
    TRIGGER_MANUAL = "MANUAL"

    batch = models.CharField(max_length=64, unique=True)
    trigger = models.CharField(max_length=10, default=TRIGGER_MANUAL)
    # "meesho" or "flipkart": Flipkart's labels (printed by flipkart_auto) are kept here too, to print again.
    platform = models.CharField(max_length=10, default="meesho", db_index=True)
    business_ids = models.JSONField(default=list)
    business_names = models.JSONField(default=list)
    labels = models.PositiveIntegerField(default=0)
    pages = models.PositiveIntegerField(default=0)
    sorted = models.BooleanField(default=True)
    summary = models.TextField(blank=True)
    # The orders (sub-order numbers) on the labels, in the PDF's order — for its items table.
    order_ids = models.JSONField(default=list, blank=True)
    pdf = models.BinaryField()
    created_at = models.DateTimeField(auto_now_add=True)
    # Made ahead of a label time (Flipkart's automation): sent at send_at, by the every-minute run, all together.
    send_at = models.DateTimeField(null=True, blank=True)
    sent_at = models.DateTimeField(null=True, blank=True)

    KEEP = 30                     # the newest Meesho files kept; older ones are dropped
    KEEP_FLIPKART = 90            # Flipkart's: about three months of runs, for the labels history

    class Meta:
        db_table = "meesho_label_files"
        ordering = ["-created_at"]


class FlipkartLabelRun(models.Model):
    """
    One Flipkart labels run for one business — automatic (a label time), by hand
    (Run now / the one-order test) or a reprint — and how it went, kept as the
    labels history (Overview → Flipkart → Labels). Its PDF, when one was made, is
    the MeeshoLabelFile (platform "flipkart") it points to.
    """

    KIND_LABELS, KIND_REPRINT = "labels", "reprint"
    STATUS_OK, STATUS_PARTIAL, STATUS_EMPTY, STATUS_FAILED = "OK", "PARTIAL", "EMPTY", "FAILED"

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="flipkart_label_runs")
    kind = models.CharField(max_length=10, default=KIND_LABELS)
    trigger = models.CharField(max_length=10, default="AUTO")       # AUTO | MANUAL
    status = models.CharField(max_length=10, default=STATUS_OK)
    started_at = models.DateTimeField(db_index=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    accepted = models.PositiveIntegerField(default=0)
    printed = models.PositiveIntegerField(default=0)
    rtd = models.PositiveIntegerField(default=0)
    not_printed = models.PositiveIntegerField(default=0)
    error = models.TextField(blank=True, default="")
    steps = models.JSONField(default=list, blank=True)
    file = models.ForeignKey("MeeshoLabelFile", on_delete=models.SET_NULL, null=True, blank=True, related_name="flipkart_runs")

    class Meta:
        db_table = "flipkart_label_runs"
        ordering = ["-started_at"]


class FlipkartAutoSetting(models.Model):
    """
    Flipkart's automation, as Meesho's (one row): accept what's waiting every
    `accept_every` minutes, and at each label time accept, print every label
    waiting, keep the PDF (MeeshoLabelFile, platform "flipkart"), send it to
    Telegram, and mark those orders Ready to Dispatch. Run by the sync's
    schedule (FlipkartAutoJob → manage.py flipkart_auto --run due).
    """

    enabled = models.BooleanField(default=False)
    accept_every = models.PositiveIntegerField(default=30)           # minutes; 0 = no accepting between label times
    label_times = models.JSONField(default=list, blank=True)         # ["11:00", "17:00"], India time
    send_labels = models.BooleanField(default=True)                  # the PDF to Telegram (notify)
    mark_rtd = models.BooleanField(default=True)                     # Ready to Dispatch once the labels are kept
    last_accept_at = models.DateTimeField(null=True, blank=True)
    last_labels_at = models.DateTimeField(null=True, blank=True)
    last_result = models.JSONField(default=dict, blank=True)         # what the last run did, for the page
    # Labels that failed: {"at": when the next try is due, "attempt": n, "businesses": [ids]} — tried again
    # every 5 minutes (flipkart_auto.RETRY_EVERY), RETRY_MAX times. Empty when nothing is waiting.
    label_retry = models.JSONField(default=dict, blank=True)
    # Set while a run is going (claimed in the database, so the schedule's and an admin's runs never overlap).
    busy_until = models.DateTimeField(null=True, blank=True)
    # The label time whose labels (made from LEAD before it) are still to be sent — at it, whatever is ready.
    send_due_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_auto_settings"

    @classmethod
    def get(cls):
        return cls.objects.order_by("pk").first() or cls.objects.create()


class MeeshoCourier(models.Model):
    """
    A Meesho courier partner, by Meesho's carrier id — the id the panel's orders
    carry (carrier_id). Its name is learned by matching shipments' AWBs to the
    courier printed on their labels (LabelOrder.courier_name); Meesho's own
    courier details go in `details` once they're read from the panel.
    """

    carrier_id = models.IntegerField(unique=True)
    name = models.CharField(max_length=100, blank=True)
    source = models.CharField(max_length=20, blank=True)       # "labels" | "meesho" | "manual"
    shipments_seen = models.PositiveIntegerField(default=0)
    details = models.JSONField(default=dict, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_couriers"
        ordering = ["carrier_id"]


class MeeshoPacketLink(models.Model):
    """
    A shipment's AWB linked to its packet (the packet QR, "KP…") at the desk on
    Meesho Orders → Order linking. Linking records the parcel as PACKED in
    Order Scan. Checked against what Meesho says the AWB's packet is.
    """

    CHECK_MATCH = "MATCH"            # Meesho has this packet for this AWB
    CHECK_UNKNOWN = "UNKNOWN"        # Meesho's data doesn't know the AWB's packet (yet)
    CHECK_OVERRIDDEN = "OVERRIDDEN"  # Meesho says another packet; linked anyway on purpose

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="packet_links")
    awb_number = models.CharField(max_length=100)
    packet_id = models.CharField(max_length=100, db_index=True)
    sub_order_no = models.CharField(max_length=100, blank=True, db_index=True)
    sku = models.CharField(max_length=255, blank=True)
    carrier_id = models.IntegerField(null=True, blank=True)
    courier_name = models.CharField(max_length=100, blank=True)
    meesho_check = models.CharField(max_length=12, default=CHECK_UNKNOWN)
    # Meesho's answer to the link (scan-now/submit): "LINKED", or its status
    # code — e.g. ERR_ALREADY_LINKED_AWB_AND_PACKET_ID when it was already done.
    meesho_status = models.CharField(max_length=60, blank=True)
    meesho_request_id = models.CharField(max_length=64, blank=True)
    scanned_order = models.ForeignKey("ScannedOrder", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    pack_day = models.DateField(null=True, blank=True, db_index=True)
    linked_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    linked_at = models.DateTimeField()
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_packet_links"
        ordering = ["-linked_at"]
        unique_together = [("business", "awb_number")]


class MeeshoLinkLog(models.Model):
    """
    Every Order linking attempt, worked or not — who, what was scanned, what
    happened, and why it failed — so a mistake can be found and put right
    (retried from the log with the values corrected).
    """

    ACTION_LINK = "LINK"
    ACTION_RELINK = "RELINK"
    ACTION_UNLINK = "UNLINK"
    ACTION_RETRY = "RETRY"
    ACTION_COURIERS = "COURIERS"

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    user = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    business = models.ForeignKey("accounts.Business", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    action = models.CharField(max_length=10)
    awb_number = models.CharField(max_length=100, blank=True, db_index=True)
    packet_id = models.CharField(max_length=100, blank=True)
    ok = models.BooleanField(default=False, db_index=True)
    error = models.TextField(blank=True)
    details = models.JSONField(default=dict, blank=True)
    link = models.ForeignKey(MeeshoPacketLink, on_delete=models.SET_NULL, null=True, blank=True, related_name="logs")
    resolved = models.BooleanField(default=False)      # a failed attempt put right later

    class Meta:
        db_table = "meesho_link_logs"
        ordering = ["-created_at"]


class MeeshoOutstandingPayment(models.Model):
    """
    An order payment Meesho has scheduled but not paid yet — the panel's
    outstanding payments for the next few days, as the sync last read them
    (MeeshoPaymentsJob → import_meesho_payments). Replaced on every read, and
    kept apart from OrderPayment on purpose: an OrderPayment row means the
    money has landed (Unsettled, profit), and this hasn't.
    """

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="meesho_outstanding")
    sub_order_no = models.CharField(max_length=100, db_index=True)
    order_date = models.DateTimeField(null=True, blank=True)
    dispatch_date = models.DateField(null=True, blank=True)
    product_name = models.TextField(blank=True)
    supplier_sku = models.CharField(max_length=255, blank=True)
    catalog_id = models.BigIntegerField(null=True, blank=True)
    live_order_status = models.CharField(max_length=100, blank=True)
    quantity = models.IntegerField(null=True, blank=True)
    expected_payment_date = models.DateField(null=True, blank=True, db_index=True)
    final_settlement_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    total_sale_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    details = models.JSONField(default=dict, blank=True)     # every column of the sheet's row
    imported_at = models.DateTimeField()

    class Meta:
        db_table = "meesho_outstanding_payments"
        ordering = ["expected_payment_date", "sub_order_no"]


class MeeshoCatalog(models.Model):
    """
    One catalog on the Meesho panel's Inventory page, as the sync worker last
    read it. A catalog with some SKUs live and some paused is listed under
    both Active and Paused, so each list it appears in is a flag.
    """

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="catalogs")
    catalog_id = models.BigIntegerField()
    name = models.CharField(max_length=500, blank=True)
    category = models.CharField(max_length=255, blank=True)
    image_url = models.TextField(blank=True)
    in_active = models.BooleanField(default=False)
    in_paused = models.BooleanField(default=False)
    in_pending = models.BooleanField(default=False)
    sku_count = models.IntegerField(default=0)
    active_count = models.IntegerField(default=0)
    archived_count = models.IntegerField(default=0)
    blocked_count = models.IntegerField(default=0)
    out_of_stock_count = models.IntegerField(default=0)
    low_stock_count = models.IntegerField(default=0)
    # Activation pending only: when Meesho expects it to go live.
    expected_live_at = models.DateTimeField(null=True, blank=True)
    live_delayed = models.BooleanField(default=False)
    seen_at = models.DateTimeField()
    # Meesho lists a catalog's SKUs one catalog per request, so they are read
    # again only when the catalog changed or this is old (see MeeshoInventoryJob).
    products_fetched_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_inventory_catalogs"
        unique_together = [("account", "catalog_id")]


class MeeshoListing(models.Model):
    """One SKU (product + variation) in one Meesho catalog — what Pause acts on."""

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="listings")
    catalog = models.ForeignKey(MeeshoCatalog, on_delete=models.CASCADE, related_name="listings")
    product_id = models.BigIntegerField()
    variation_id = models.BigIntegerField()
    sku_id = models.CharField(max_length=255, db_index=True)
    name = models.TextField(blank=True)
    variation = models.CharField(max_length=255, blank=True)
    image_url = models.TextField(blank=True)
    inventory = models.IntegerField(null=True, blank=True)
    selling_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    archived = models.BooleanField(default=False)       # paused on the panel
    archived_at = models.CharField(max_length=40, blank=True)          # as Meesho words it: "Oct 31, 2026"
    out_of_stock_since = models.CharField(max_length=40, blank=True)
    seen_at = models.DateTimeField()
    # When the inventory read first saw it (MeeshoInventoryJob) — empty for SKUs it saw before this was kept.
    # A SKU this new can't have had orders yet: "pause SKUs with no orders" leaves it be.
    first_seen_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_inventory_listings"
        unique_together = [("account", "product_id", "variation_id")]


class MeeshoLeave(models.Model):
    """
    A leave for one business's Meesho account: from `starts_at`, every catalog live on Meesho is paused —
    each live SKU recorded first with its stock (MeeshoLeaveItem), then paused, catalog by catalog — and
    kept paused: every hour (MeeshoScheduleJob) anything live again is paused again (and a newly listed SKU
    is recorded and paused too). At `ends_at` — or when someone ends it — each SKU the leave paused is
    brought back (its stock given back, which is how Meesho unpauses) if it's still paused.
    The work is the sync worker's (MeeshoLeaveJob); a business has one open leave at a time.
    """

    SCHEDULED, PAUSING, ON_LEAVE, RESUMING, ENDED, CANCELLED, FAILED = (
        "SCHEDULED", "PAUSING", "ON_LEAVE", "RESUMING", "ENDED", "CANCELLED", "FAILED")
    OPEN = (SCHEDULED, PAUSING, ON_LEAVE, RESUMING)

    account = models.ForeignKey("MeeshoAccount", on_delete=models.CASCADE, related_name="leaves")
    status = models.CharField(max_length=12, default=SCHEDULED, db_index=True)
    starts_at = models.DateTimeField(db_index=True)
    ends_at = models.DateTimeField(null=True, blank=True, db_index=True)      # empty: until someone ends it
    note = models.CharField(max_length=200, blank=True, default="")
    message = models.TextField(blank=True, default="")
    ended_how = models.CharField(max_length=10, blank=True, default="")          # "auto" (ends_at) | "manual"
    paused_at = models.DateTimeField(null=True, blank=True)
    resumed_at = models.DateTimeField(null=True, blank=True)
    last_guard_at = models.DateTimeField(null=True, blank=True)
    repaused = models.PositiveIntegerField(default=0)                            # found live again and paused, all checks
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    ended_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_leaves"
        ordering = ["-starts_at"]


class MeeshoLeaveItem(models.Model):
    """One SKU a leave paused: what it was (its stock, to bring it back with), and where it stands."""

    PAUSED, PAUSE_FAILED, RESUMED, RESUME_FAILED, KEPT_PAUSED = "PAUSED", "PAUSE_FAILED", "RESUMED", "RESUME_FAILED", "KEPT_PAUSED"

    leave = models.ForeignKey(MeeshoLeave, on_delete=models.CASCADE, related_name="items")
    catalog_id = models.BigIntegerField(db_index=True)
    product_id = models.BigIntegerField()
    variation_id = models.BigIntegerField()
    sku_id = models.CharField(max_length=255, blank=True, default="")
    variation = models.CharField(max_length=255, blank=True, default="")
    previous_inventory = models.IntegerField(null=True, blank=True)              # its stock when the leave paused it
    state = models.CharField(max_length=16, default=PAUSED, db_index=True)
    message = models.CharField(max_length=255, blank=True, default="")
    times_repaused = models.PositiveIntegerField(default=0)                      # found live again during the leave
    paused_at = models.DateTimeField(null=True, blank=True)
    resumed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_leave_items"
        unique_together = [("leave", "product_id", "variation_id")]


class MeeshoStockHold(models.Model):
    """
    "Stock to 0 — and back": every live SKU of one Meesho account set to 0 stock
    after its stock was saved here, and later each given back exactly what it had.

    The sync worker does both (MeeshoStockHoldJob): it reads each active
    catalog's SKUs fresh from Meesho and saves every live SKU's stock (items)
    before it sets any to 0. Restoring gives a SKU its saved stock only when the
    worker set it to 0, it is still live (a paused SKU is never touched — stock
    would unpause it) and it is still at 0 (one restocked since is left as it is).

    While a hold is open the nightly stock refill leaves the account alone, and
    no second hold can start on top of it (it would save the zeros).
    """
    STATUS_QUEUED = "QUEUED"          # waiting for the worker
    STATUS_HOLDING = "HOLDING"        # reading and saving, then setting to 0
    STATUS_HELD = "HELD"              # set to 0 — restore when ready
    STATUS_RESTORING = "RESTORING"
    STATUS_RESTORED = "RESTORED"      # every SKU set to 0 has its stock back (or was left, with why)
    STATUS_FAILED = "FAILED"          # nothing was set to 0
    OPEN = (STATUS_QUEUED, STATUS_HOLDING, STATUS_HELD, STATUS_RESTORING)

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="stock_holds")
    status = models.CharField(max_length=12, default=STATUS_QUEUED, db_index=True)
    message = models.TextField(blank=True)
    hold_run = models.ForeignKey(MeeshoSyncRun, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    restore_run = models.ForeignKey(MeeshoSyncRun, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    held_at = models.DateTimeField(null=True, blank=True)
    restored_at = models.DateTimeField(null=True, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_stock_holds"
        ordering = ["-created_at"]


class MeeshoStockHoldItem(models.Model):
    """One SKU of a stock hold: the stock it had when the worker read it, and what became of it."""
    PLANNED = "PLANNED"                  # live in the app's last read; the worker reads it fresh first
    SAVED = "SAVED"                      # read fresh, stock saved — not set to 0 yet
    ZEROED = "ZEROED"                    # set to 0 by the hold — the ones restored
    ZERO_FAILED = "ZERO_FAILED"          # Meesho refused the 0: it kept its stock
    SKIPPED_PAUSED = "SKIPPED_PAUSED"    # paused (or no longer live): never touched
    SKIPPED_ZERO = "SKIPPED_ZERO"        # already at 0: nothing to save or give back
    SKIPPED_UNKNOWN = "SKIPPED_UNKNOWN"  # Meesho didn't say its stock: not touched
    READ_FAILED = "READ_FAILED"          # its catalog couldn't be read: not touched
    RESTORED = "RESTORED"
    RESTORE_FAILED = "RESTORE_FAILED"    # Meesho refused it — restore again
    SKIPPED_CHANGED = "SKIPPED_CHANGED"  # its stock was changed since: left as it is
    TO_RESTORE = (ZEROED, RESTORE_FAILED)

    hold = models.ForeignKey(MeeshoStockHold, on_delete=models.CASCADE, related_name="items")
    catalog_id = models.BigIntegerField()            # Meesho's
    product_id = models.BigIntegerField()
    variation_id = models.BigIntegerField()
    sku_id = models.CharField(max_length=255, blank=True)
    variation = models.CharField(max_length=255, blank=True)
    previous_inventory = models.IntegerField(null=True, blank=True)
    state = models.CharField(max_length=16, default=PLANNED, db_index=True)
    message = models.CharField(max_length=255, blank=True)
    saved_at = models.DateTimeField(null=True, blank=True)
    zeroed_at = models.DateTimeField(null=True, blank=True)
    restored_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_stock_hold_items"
        unique_together = [("hold", "product_id", "variation_id")]
        ordering = ["catalog_id", "sku_id", "variation_id"]


class MeeshoReturnClaim(models.Model):
    """
    A return claim raised on Meesho from the portal (Support → Returns → e.g.
    "Items missing"): the sheet of fields Meesho asks for, the photos and the
    unpacking video uploaded to it, and the ticket Meesho answered with — or
    why it refused. Raised on the return's own business's Meesho account.
    """
    STATUS_QUEUED   = "QUEUED"       # waiting for its files / for the worker
    STATUS_WORKING  = "WORKING"      # the worker is compressing, uploading, raising
    STATUS_RETRYING = "RETRYING"     # a try failed on something passing; tried again shortly
    STATUS_SENDING  = "SENDING"      # (raised straight from the page — before the worker did it)
    STATUS_OK       = "OK"
    STATUS_FAILED   = "FAILED"
    STATUS_CHOICES = [(STATUS_QUEUED, "Queued"), (STATUS_WORKING, "Working"), (STATUS_RETRYING, "Retrying"),
                      (STATUS_SENDING, "Sending"), (STATUS_OK, "Raised"), (STATUS_FAILED, "Failed")]
    ACTIVE_STATUSES = (STATUS_QUEUED, STATUS_WORKING, STATUS_RETRYING, STATUS_SENDING, STATUS_OK)

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="meesho_return_claims")
    return_delivery = models.ForeignKey(ReturnDelivery, on_delete=models.SET_NULL, null=True, blank=True,
                                        related_name="meesho_claims")
    sub_order_no = models.CharField(max_length=100, db_index=True)
    awb_number = models.CharField(max_length=100, blank=True, db_index=True)
    packet_id = models.CharField(max_length=150, blank=True)
    sub_category_id = models.CharField(max_length=20)
    sub_category = models.CharField(max_length=200, blank=True)
    description = models.TextField(blank=True)
    details = models.JSONField(default=list, blank=True, help_text="The ticket_details sent to Meesho")
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default=STATUS_QUEUED, db_index=True)
    ticket = models.CharField(max_length=100, blank=True)
    message = models.TextField(blank=True)
    answer = models.JSONField(null=True, blank=True)
    # Everything about the claim, kept for analytics: what was filled in, every file
    # (name, sizes before / after compressing, Meesho's link), the return as it was,
    # the POD attached, and each step the worker took.
    values = models.JSONField(default=dict, blank=True, help_text="The form's values, as filled in")
    labels = models.JSONField(default=dict, blank=True, help_text="Drop-down choices' labels")
    files = models.JSONField(default=dict, blank=True,
                             help_text="{field key: [{upload_id, name, content_type, size, sent_size, url}]}")
    return_snapshot = models.JSONField(default=dict, blank=True, help_text="The return's details when the claim was made")
    email = models.CharField(max_length=200, blank=True)
    callback_number = models.CharField(max_length=20, blank=True)
    packet_state = models.CharField(max_length=40, blank=True)
    pod_url = models.TextField(blank=True, help_text="The return's proof of delivery, as the courier gave it")
    pod_meesho_url = models.TextField(blank=True, help_text="The POD as attached to the claim on Meesho")
    attempts = models.PositiveIntegerField(default=0)
    # Raised although a claim for the return already existed — by whom it's in events.
    forced = models.BooleanField(default=False, db_index=True)
    force_reason = models.CharField(max_length=300, blank=True)
    events = models.JSONField(default=list, blank=True, help_text="[{at, step, note}] — what the worker did")
    error_code = models.CharField(max_length=40, blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="meesho_return_claims")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.sub_order_no} · {self.sub_category} · {self.status}"


class FlipkartSellerAccount(models.Model):
    """
    A business's Flipkart Seller Hub login, held so the app can read (and later
    act on) its panel the way the Meesho automation does. See flipkart_seller.py.

    Flipkart asks for an OTP at every login, so connecting is two steps a person
    does (password, then the OTP from their phone); the session that comes back
    is kept encrypted here and kept alive by a refresh every few minutes. When
    Flipkart ends it, the account says EXPIRED and needs a new OTP.
    """
    STATUS_NEW      = "NEW"
    STATUS_OTP_SENT = "OTP_SENT"     # password taken, waiting for the OTP
    STATUS_ACTIVE   = "ACTIVE"       # session held
    STATUS_EXPIRED  = "EXPIRED"      # Flipkart ended the session — log in again (new OTP)
    STATUS_FAILED   = "FAILED"       # login refused — see status_message
    STATUS_CHOICES = [(s, s.replace("_", " ").title()) for s in
                      (STATUS_NEW, STATUS_OTP_SENT, STATUS_ACTIVE, STATUS_EXPIRED, STATUS_FAILED)]

    business = models.OneToOneField("accounts.Business", on_delete=models.CASCADE, related_name="flipkart_seller_account")
    username = models.CharField(max_length=100, help_text="The mobile number (or email) Seller Hub logs in with")
    password_enc = models.TextField(help_text="AES-GCM encrypted — never shown, never logged")
    cookies_enc = models.TextField(blank=True, help_text="Encrypted JSON of the session cookies")
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_NEW)
    status_message = models.TextField(blank=True)
    seller_id = models.CharField(max_length=64, blank=True)
    # Seller Hub's pickup location (LOC…), sent with its graphql reads.
    location_id = models.CharField(max_length=64, blank=True)
    # When this business's Flipkart orders are marked Ready to Dispatch (flipkart_auto):
    #   scan   once every order of a product group is packed at the scan desk (the default — it's packed when it's RTD);
    #   print  as soon as their labels are printed;
    #   off    never by itself (by hand in Seller Hub, or Run now).
    RTD_SCAN, RTD_PRINT, RTD_OFF = "scan", "print", "off"
    RTD_MODES = (RTD_SCAN, RTD_PRINT, RTD_OFF)
    rtd_mode = models.CharField(max_length=10, default=RTD_SCAN)
    rtd_checked_at = models.DateTimeField(null=True, blank=True)    # the scan desk was last checked for groups to mark RTD
    returns_synced_at = models.DateTimeField(null=True, blank=True)  # Seller Hub's Returns last read (flipkart_returns)
    returns_message = models.CharField(max_length=300, blank=True)
    otp_sent_at = models.DateTimeField(null=True, blank=True)
    # Logged out: when Flipkart ended the session, and how many times the app has logged in again by itself since
    # (each sends an OTP unless Flipkart lets it straight in) — flipkart_seller.relogin. Cleared on a login.
    logged_out_at = models.DateTimeField(null=True, blank=True)
    relogin_tries = models.PositiveIntegerField(default=0)
    # One login at a time: a second one started while Flipkart is sending the first OTP cancels that OTP (or
    # Flipkart drops it) — start_login claims this first. And the last logins, with what Flipkart answered:
    # [{"at", "by", "http", "outcome", "message"}], newest first (no passwords, cookies or OTPs).
    login_started_at = models.DateTimeField(null=True, blank=True)
    login_log = models.JSONField(default=list, blank=True)
    last_login_at = models.DateTimeField(null=True, blank=True)
    last_check_at = models.DateTimeField(null=True, blank=True)
    # The last read of the Seller Hub dashboard: units / sales value today and yesterday, impressions, out of stock.
    summary = models.JSONField(default=dict, blank=True)
    summary_at = models.DateTimeField(null=True, blank=True)
    # The Forward Orders page as last read: {"counts": {tab: n}, "tabs": {tab: [shipment]}, "cut": [tabs not read in full]}.
    orders = models.JSONField(default=dict, blank=True)
    orders_at = models.DateTimeField(null=True, blank=True)
    # What the last sync wrote into the Flipkart tables (orders, payments, payouts,
    # upcoming), or why it wrote nothing — see flipkart_sync.py.
    sync = models.JSONField(default=dict, blank=True)
    sync_at = models.DateTimeField(null=True, blank=True)
    # The pickup OTC(s) as last read: {"details": [{type, otc, flow}], "error", "at"}.
    otc = models.JSONField(default=dict, blank=True)
    keepalive_at = models.DateTimeField(null=True, blank=True)       # the session was last renewed (daily)
    expired_alert_at = models.DateTimeField(null=True, blank=True)   # the "logged out" alert was last sent
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "flipkart_seller_accounts"

    def __str__(self):
        return f"Flipkart {self.username} ({self.business_id}) {self.status}"


# ── Meesho Ads (supplier panel → Advertisement) ─────────────────────────────
# Written by the sync worker (MeeshoAdsJob) from the panel's own ads requests;
# read by meesho_ads.py for the Ads dashboard. Money is Meesho's ad spend
# before GST (the payment file's Ads Cost sheet adds 18%).

class MeeshoAdCampaign(models.Model):
    """One ad campaign, with its lifetime figures from the campaign list."""
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="ad_campaigns")
    campaign_id = models.BigIntegerField()
    name = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, blank=True, db_index=True)     # LIVE / PAUSED / UPCOMING
    reason = models.CharField(max_length=40, blank=True)                     # SUPPLIER_ABORTED, TIME_LAPSED…
    campaign_type = models.CharField(max_length=40, blank=True)
    budget_type = models.CharField(max_length=40, blank=True)
    bid_type = models.CharField(max_length=20, blank=True)
    bid = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    total_budget = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    start_at = models.DateTimeField(null=True, blank=True)
    end_at = models.DateTimeField(null=True, blank=True)
    catalog_count = models.PositiveIntegerField(default=0)
    lead_catalog_id = models.BigIntegerField(null=True, blank=True)
    image = models.URLField(max_length=500, blank=True)
    feedback_state = models.CharField(max_length=30, blank=True)             # LEARNING…
    spend = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    revenue = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    orders = models.PositiveIntegerField(default=0)
    views = models.PositiveBigIntegerField(default=0)
    clicks = models.PositiveIntegerField(default=0)
    read_at = models.DateTimeField(null=True, blank=True)
    details_read_at = models.DateTimeField(null=True, blank=True)            # its catalogs' lifetime figures
    days_read_through = models.DateField(null=True, blank=True)             # every day up to this one read after it ended

    class Meta:
        db_table = "meesho_ad_campaigns"
        unique_together = [("account", "campaign_id")]
        ordering = ["-start_at"]


class MeeshoAdCatalog(models.Model):
    """One catalog in one campaign: its state there and its lifetime figures in it."""
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="ad_catalogs")
    campaign_id = models.BigIntegerField()
    catalog_id = models.BigIntegerField(db_index=True)
    name = models.CharField(max_length=255, blank=True)
    category = models.CharField(max_length=255, blank=True)
    image = models.URLField(max_length=500, blank=True)
    status = models.CharField(max_length=20, blank=True)                     # ACTIVE / PAUSED in the campaign
    status_reason = models.CharField(max_length=40, blank=True)
    bid = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    spend = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    revenue = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    orders = models.PositiveIntegerField(default=0)
    views = models.PositiveBigIntegerField(default=0)
    clicks = models.PositiveIntegerField(default=0)
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_ad_catalogs"
        unique_together = [("account", "campaign_id", "catalog_id")]


class MeeshoAdCatalogDay(models.Model):
    """One catalog's figures in one campaign on one day (IST) — what the auto-pause goes by."""
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="ad_catalog_days")
    campaign_id = models.BigIntegerField()
    catalog_id = models.BigIntegerField()
    date = models.DateField(db_index=True)
    spend = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    revenue = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    orders = models.PositiveIntegerField(default=0)
    views = models.PositiveBigIntegerField(default=0)
    clicks = models.PositiveIntegerField(default=0)
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_ad_catalog_days"
        unique_together = [("account", "campaign_id", "catalog_id", "date")]


class MeeshoAdDay(models.Model):
    """The whole account's ad figures on one day (IST), from the panel's overall performance."""
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="ad_days")
    date = models.DateField()
    spend = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    revenue = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    orders = models.PositiveIntegerField(default=0)
    views = models.PositiveBigIntegerField(default=0)
    clicks = models.PositiveIntegerField(default=0)
    read_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_ad_days"
        unique_together = [("account", "date")]
        ordering = ["date"]


class MeeshoAdPause(models.Model):
    """Every pause or resume of a catalog in a campaign — by the auto-pause rule or by hand — and how it went."""
    PAUSED = "PAUSED"            # Meesho took it (and a fresh read shows it paused)
    FAILED = "FAILED"            # Meesho refused it, or it still shows active
    QUEUED = "QUEUED"            # by hand: waiting for the worker
    RESUMED = "RESUMED"          # set active again by hand
    ACTION_PAUSE, ACTION_RESUME = "PAUSE", "RESUME"
    TRIGGER_AUTO, TRIGGER_MANUAL = "AUTO", "MANUAL"

    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="ad_pauses")
    campaign_id = models.BigIntegerField()
    catalog_id = models.BigIntegerField()
    catalog_name = models.CharField(max_length=255, blank=True)
    action = models.CharField(max_length=10, default=ACTION_PAUSE)
    trigger = models.CharField(max_length=10, default=TRIGGER_AUTO)
    status = models.CharField(max_length=10, default=QUEUED)
    date = models.DateField()                                                  # the IST day the figures are for
    spend = models.DecimalField(max_digits=12, decimal_places=2, default=0)    # that day's spend when it was decided
    orders = models.PositiveIntegerField(default=0)
    limit = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    message = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    done_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "meesho_ad_pauses"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["account", "campaign_id", "catalog_id", "date"], name="meesho_adpause_idx")]


class SaleLossAlert(models.Model):
    """
    A SKU whose labels were just made while it sells below what it costs: its
    price on Meesho, less what Meesho keeps (settlement ÷ price on recent
    delivered orders), is under its cost on SKU Pricing. Made by sale_loss.check
    when labels are saved; one open alert per SKU, its orders added as more
    labels come. Pausing takes the losing listings off sale on Meesho
    (MeeshoArchiveJob).
    """
    OPEN = "OPEN"                # selling at a loss — waiting for someone (or auto-pause)
    PAUSING = "PAUSING"          # the pause is queued on Meesho
    PAUSED = "PAUSED"            # every losing listing is paused on Meesho
    FIXED = "FIXED"              # its price (or cost) changed — no listing sells at a loss now
    DISMISSED = "DISMISSED"      # someone chose to keep selling it
    ACTIVE = (OPEN, PAUSING)

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="sale_loss_alerts")
    sku = models.CharField(max_length=200)                    # as on SKU Pricing
    parent_item_id = models.CharField(max_length=255, blank=True)
    image = models.TextField(blank=True)
    price = models.DecimalField(max_digits=12, decimal_places=2)          # lowest live price on Meesho, per unit
    payout = models.DecimalField(max_digits=12, decimal_places=2)         # what Meesho pays for it, per unit (estimate)
    payout_share = models.FloatField(default=0.97)                         # payout ÷ price used
    cost = models.DecimalField(max_digits=12, decimal_places=2)           # SKU Pricing's final price, per unit
    loss_per_unit = models.DecimalField(max_digits=12, decimal_places=2)
    orders = models.PositiveIntegerField(default=0)            # labelled orders while it sold at a loss
    units = models.PositiveIntegerField(default=0)
    loss = models.DecimalField(max_digits=12, decimal_places=2, default=0)   # units × loss_per_unit, as they came
    order_ids = models.JSONField(default=list, blank=True)     # the newest 200 sub-orders counted
    # The losing listings: [{"id", "catalog_id", "product_id", "variation_id", "price"}]
    listings = models.JSONField(default=list, blank=True)
    state = models.CharField(max_length=10, default=OPEN, db_index=True)
    note = models.CharField(max_length=300, blank=True)
    auto = models.BooleanField(default=False)                  # paused by auto-pause, not a person
    pause_run = models.ForeignKey(MeeshoSyncRun, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    acted_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    acted_at = models.DateTimeField(null=True, blank=True)
    seen = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "sale_loss_alerts"
        ordering = ["-updated_at", "-id"]
        indexes = [models.Index(fields=["business", "sku", "state"], name="sale_loss_biz_sku_idx")]

    def __str__(self):
        return f"{self.sku}: {self.state} (−₹{self.loss_per_unit}/unit)"


class MeeshoCatalogUpload(models.Model):
    """
    Photos cropped in the Quadrant Cropper, put through Meesho's own bulk catalog upload on the catalog
    account (Rudam): each photo uploaded to Meesho, then Meesho's prefilled sheet for the chosen category
    (initiatePrefillRequest → generatePrefillTemplate) downloaded — Meesho's photo links and what it read
    from them already in it. Bulk Listing opens that sheet to fill in; MeeshoCatalogJob (worker) does the
    Meesho part and writes the result here.
    """
    STATUS_PREFILLING = "PREFILLING"
    STATUS_READY = "READY"
    STATUS_FAILED = "FAILED"

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="meesho_catalog_uploads")
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="catalog_uploads")
    parent = models.ForeignKey(ParentItemPrice, on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="meesho_catalog_uploads")
    sscat_id = models.PositiveIntegerField()
    category_label = models.CharField(max_length=500, blank=True)
    image_urls = models.JSONField(default=list, blank=True)          # ours (R2), in order
    meesho_images = models.JSONField(default=list, blank=True)       # Meesho's link for each, same order
    status = models.CharField(max_length=12, default=STATUS_PREFILLING)
    message = models.TextField(blank=True)
    template_url = models.TextField(blank=True)
    template_file = models.BinaryField(null=True, blank=True)
    batch = models.ForeignKey("BulkListingBatch", on_delete=models.SET_NULL, null=True, blank=True,
                              related_name="meesho_catalog_uploads")
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="meesho_catalog_uploads")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_catalog_uploads"
        ordering = ["-created_at"]


class MeeshoCatalogSubmission(models.Model):
    """One finished Bulk Listing sheet sent to one business's Meesho (UploadBulkTemplate), and what Meesho
    says of it after (fetchBulkCatalogsListV2) — MeeshoCatalogJob writes the status."""
    STATUS_QUEUED = "QUEUED"
    STATUS_UPLOADING = "UPLOADING"
    STATUS_UPLOADED = "UPLOADED"      # Meesho took the file; meesho_status says how its QC is going
    STATUS_FAILED = "FAILED"

    batch = models.ForeignKey("BulkListingBatch", on_delete=models.CASCADE, related_name="meesho_submissions")
    account = models.ForeignKey(MeeshoAccount, on_delete=models.CASCADE, related_name="catalog_submissions")
    sscat_id = models.PositiveIntegerField()
    status = models.CharField(max_length=12, default=STATUS_QUEUED)
    message = models.TextField(blank=True)
    file_ref_id = models.CharField(max_length=100, blank=True)
    meesho_status = models.CharField(max_length=100, blank=True)
    meesho_result = models.JSONField(null=True, blank=True)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True,
                                   related_name="meesho_catalog_submissions")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "meesho_catalog_submissions"
        ordering = ["-created_at"]


class StockLimit(models.Model):
    """
    "I have 5 mufflers": a parent's stock, counted down by every order of any of
    its SKUs — in every business sharing its pricing (the same parent name) —
    placed after the limit was set. When the orders reach the quantity, every
    listing of those SKUs live on Meesho is paused at once (MeeshoArchiveJob),
    and kept paused while the limit stands: one found live again is paused again.
    Adding stock brings them back. See stock_limits.py.

    Orders are counted from the orders table as the panel sync writes it (every
    5 minutes); a cancelled order gives its pieces back.
    """
    ACTIVE = "ACTIVE"          # counting
    STOPPING = "STOPPING"      # reached: pausing on Meesho
    STOPPED = "STOPPED"        # reached: paused, kept paused
    RESUMING = "RESUMING"      # stock added: bringing the listings back
    ENDED = "ENDED"            # no longer counted
    OPEN = (ACTIVE, STOPPING, STOPPED, RESUMING)

    business = models.ForeignKey("accounts.Business", on_delete=models.CASCADE, related_name="stock_limits")
    parent_item_id = models.CharField(max_length=200)            # the parent's name, matched in every business
    quantity = models.PositiveIntegerField()
    started_at = models.DateTimeField()                          # orders from here on count
    sold = models.PositiveIntegerField(default=0)                # as of checked_at
    status = models.CharField(max_length=10, default=ACTIVE, db_index=True)
    message = models.TextField(blank=True)
    runs = models.JSONField(default=list, blank=True)            # the pause / resume runs, latest last
    paused_skus = models.JSONField(default=list, blank=True)     # listing ids this limit paused
    checked_at = models.DateTimeField(null=True, blank=True)
    stopped_at = models.DateTimeField(null=True, blank=True)
    paused_at = models.DateTimeField(null=True, blank=True)      # last pause sent (a re-pause waits a while)
    ended_at = models.DateTimeField(null=True, blank=True)
    created_by = models.ForeignKey("accounts.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "stock_limits"
        indexes = [models.Index(fields=["business", "status"])]

    @property
    def left(self):
        return max(self.quantity - self.sold, 0)

    def __str__(self):
        return f"{self.parent_item_id}: {self.sold}/{self.quantity} ({self.status})"
