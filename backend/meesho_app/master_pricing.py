"""
Bill-of-materials pricing: a parent SKU can be built from one or more
MasterItem rows via MasterItemComponent ("2x Katori + 1x Plate"). Whenever a
parent has any components, its item_price IS the sum of
quantity * master_item.unit_price across them — raising "Katori" from ₹30 to
₹35 recomputes every parent built from it, and every FinalPrice child under
each of those, automatically. If the business is itself linked to others via
pricing_sync, each recomputed parent price mirrors across to them too.

Deliberately not chainable: a MasterItem can't be built from other
MasterItems, and a ParentItemPrice can never be used as a MasterItem — the
dependency only ever flows MasterItem -> ParentItemPrice -> FinalPrice, so
there is no cycle to guard against here, unlike a self-referential design
would need.

Wired from three signals (see signals.py): MasterItem.post_save (a price
changed -- recompute every parent using it), and
MasterItemComponent.post_save / post_delete (a parent's recipe changed --
recompute just that parent). A parent with no components is a complete
no-op here, same as pricing_sync's "no pricing_group = no-op" gate.
"""

from datetime import datetime, timedelta
from decimal import Decimal

from django.utils import timezone

OPENING_NOTE = "Price before the first recorded change (recorded automatically)"


def order_day(value):
    """The calendar day of an order's date, in the shop's own time. Order times
    come back from the database in UTC, where anything placed before 5:30 am
    is still the day before."""
    if isinstance(value, datetime):
        return (timezone.localtime(value) if timezone.is_aware(value) else value).date()
    return value


def compute_final_price(item_price, tax_percent, packaging_cost):
    item_price = item_price or Decimal("0")
    tax_percent = tax_percent or 0
    packaging_cost = packaging_cost or Decimal("0")
    tax = Decimal(str(tax_percent)) / Decimal("100")
    return (item_price + item_price * tax + packaging_cost).quantize(Decimal("0.01"))


def compute_parent_item_price(parent):
    """Sum of quantity * master_item.unit_price across every component of
    `parent`, or None if it has no components at all (nothing to compute —
    leave whatever item_price is already there alone). An unpriced
    component (unit_price not set yet) contributes 0, not an error — the
    parent's price is just incomplete until every component has one."""
    total = Decimal("0")
    has_any = False
    for comp in parent.master_components.select_related("master_item").all():
        has_any = True
        total += comp.quantity * (comp.master_item.unit_price or Decimal("0"))
    return total if has_any else None


def reprice_parent(parent, on=None):
    """Recompute `parent`'s item_price/final_price from its components (if
    it has any) and save if that changed anything — covers both "a
    component's master item got a new price" and "the recipe itself
    changed" (added/removed/requantified a line). `on`: the day the new
    price took effect, for the parent's own price history (today if None)."""
    new_item_price = compute_parent_item_price(parent)
    if new_item_price is None:
        return False
    new_final_price = compute_final_price(new_item_price, parent.tax_percent, parent.packaging_cost)
    if parent.item_price == new_item_price and parent.final_price == new_final_price:
        return False
    parent.item_price = new_item_price
    parent.final_price = new_final_price
    parent._price_effective_on = on
    parent.save(update_fields=["item_price", "final_price"])
    push_children_and_mirror(parent)
    return True


def reprice_parents_using(master_item):
    """A MasterItem's price just changed — recompute every parent built
    from it, in this same business."""
    from .models import ParentItemPrice

    on = getattr(master_item, "_price_effective_on", None)
    parents = ParentItemPrice.objects.filter(master_components__master_item=master_item).distinct()
    for parent in parents:
        reprice_parent(parent, on)


def _shared_items(item):
    """`item` and its namesake in every linked business. They share one price
    list, so a dated change to one is a dated change to all."""
    from . import pricing_sync
    from .models import MasterItem

    linked = pricing_sync.linked_businesses(item.business)
    return [item, *MasterItem.objects.filter(business__in=linked, name=item.name)]


def _keep_opening_price(item, on, new_price):
    """An item's first recorded change also records the price it replaces, just
    before it: the old number is about to be overwritten, and removing the
    change has to bring it back. It stays the earliest entry — a change
    recorded later with an earlier date moves it back."""
    from .models import MasterItemPriceHistory

    first = item.price_history.order_by("effective_from").first()
    if first is None:
        if item.unit_price is not None and item.unit_price != new_price:
            MasterItemPriceHistory.objects.create(
                master_item=item, unit_price=item.unit_price, opening=True, notes=OPENING_NOTE,
                # A change dated ahead: the old price still applies from now until then.
                effective_from=min(on - timedelta(days=1), timezone.localdate()),
            )
    elif first.opening and on <= first.effective_from:
        first.effective_from = on - timedelta(days=1)
        first.save(update_fields=["effective_from"])


def record_price(item, on, unit_price, notes=""):
    """Date a new price for a master item, in every linked business too. Call
    it before unit_price is overwritten. A second price for a day already
    recorded replaces that day's."""
    from . import api_cache
    from .models import MasterItemPriceHistory

    entries = []
    for each in _shared_items(item):
        _keep_opening_price(each, on, unit_price)
        entry, _created = MasterItemPriceHistory.objects.update_or_create(
            master_item=each, effective_from=on,
            defaults={"unit_price": unit_price, "notes": notes, "opening": False},
        )
        entries.append(entry)
        api_cache.note_change(each.business_id)
    return entries[0]


def remove_price(item, on):
    """Take a day's price off the trail, in every linked business too."""
    from . import api_cache
    from .models import MasterItemPriceHistory

    for each in _shared_items(item):
        MasterItemPriceHistory.objects.filter(master_item=each, effective_from=on).delete()
        api_cache.note_change(each.business_id)


def push_children_and_mirror(parent):
    """A parent's current price just changed — push it to that parent's own
    FinalPrice children (the same rule linking a SKU, or adding a
    price-history entry, already follows) via a bulk update, then tell
    pricing_sync explicitly since a bulk update never fires the signal that
    would otherwise mirror it cross-business.

    Called both from reprice_parent (a recipe-driven change) and from
    parent_price_detail in views.py (a hand edit) — a child FinalPrice
    mirroring its parent's pricing is the invariant every other write path
    maintains, so the one-off Edit panel has to maintain it too.
    """
    from . import pricing_sync
    from .models import FinalPrice

    FinalPrice.objects.filter(business=parent.business, parent=parent).update(
        item_price=parent.item_price,
        tax_percent=parent.tax_percent,
        packaging_cost=parent.packaging_cost,
        final_price=parent.final_price,
        buffer_amount=parent.buffer_amount,
    )
    pricing_sync.sync_parent_and_children(parent.business, parent.item_id)


def resolve_master_item(name, business):
    """Resolve a master item name to the business-scoped MasterItem (or
    None, with an error message, if it doesn't exist)."""
    if not name:
        return None, "Master item name is required."
    from .models import MasterItem

    item = MasterItem.objects.filter(business=business, name__iexact=name).first()
    if not item:
        return None, f"No master item named \"{name}\" in this business."
    return item, None


class MasterPriceBook:
    """Master-list price of each parent SKU as of a given date — the FIRST
    tier of the profit engine's price preference:

      1. master price   (parent built from MasterItems: sum of quantity x the
                         master item's unit price in effect on that date)
      2. parent price   (its dated history, else current)
      3. the SKU's own price

    Loaded once per business. The date picks each master item's dated entry
    (an undated order gets the current price), so a supplier raise dated today
    reprices today's orders without recosting last month's.

    `price_at` is None when the master list can't say — the caller then falls
    through to tier 2/3: a parent with no components or no prices, one none of
    whose items has ever changed price, and an order older than the first
    change on record. The parent's own dated history knows those; taking the
    first change's price for them would recost old orders at the new price.
    """

    def __init__(self, business):
        from collections import defaultdict

        from .models import MasterItem, MasterItemComponent, MasterItemPriceHistory

        self.components = defaultdict(list)  # parent_id -> [(master_item_id, qty)]
        for c in MasterItemComponent.objects.filter(parent__business=business).values_list(
            "parent_id", "master_item_id", "quantity"
        ):
            self.components[c[0]].append((c[1], c[2]))
        self.current = dict(MasterItem.objects.filter(business=business).values_list("id", "unit_price"))
        self.history = defaultdict(list)  # master_item_id -> [(effective_from, unit_price, opening)]
        for mid, day, price, opening in MasterItemPriceHistory.objects.filter(
            master_item__business=business
        ).order_by("effective_from").values_list("master_item_id", "effective_from", "unit_price", "opening"):
            self.history[mid].append((day, price, opening))

    def price_at(self, parent_id, on_date=None):
        comps = self.components.get(parent_id)
        if not comps:
            return None
        day = order_day(on_date)
        total = Decimal("0")
        dated = day is None                       # some item had changed price by this day
        for master_id, quantity in comps:
            trail = self.history.get(master_id)
            if day is None or not trail:          # no change on record: it has always been this
                price = self.current.get(master_id)
            else:
                since, price, opening = next((e for e in reversed(trail) if e[0] <= day), trail[0])
                if not opening:                   # (opening: the price its first change replaced)
                    if since > day:
                        return None
                    dated = True
            total += quantity * (price or Decimal("0"))
        return total if dated and total > 0 else None
