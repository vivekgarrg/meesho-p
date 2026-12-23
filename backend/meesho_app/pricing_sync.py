"""
Keeps ParentItemPrice / FinalPrice rows in sync across businesses that share
a PricingGroup (accounts.models.Business.pricing_group) — see that model's
docstring for what "shared pricing" means and doesn't mean.

Wired in two ways:
  1. Django signals (post_save / post_delete on ParentItemPrice and
     FinalPrice — see signals.py) cover every ordinary .save() / .create() /
     .delete() / update_or_create() call anywhere in the app, present or
     future, without each call site needing to know sync exists. That's
     nearly everything: the Pricing tab, the CSV/workbook bulk importers, and
     the Team Tasks "create parent from SKU" flow all go through .save().
  2. A couple of call sites update current-price fields with a bulk
     QuerySet.update() — which Django deliberately never sends signals for,
     since it can affect many rows without loading them. Those call
     sync_parent_and_children() directly after the bulk update; see
     _sync_parent_current_price and parent_linking_to_sku in views.py.

A business with no pricing_group is a complete no-op through this whole
module — sync only ever activates for businesses someone has deliberately
linked (see the link_business_pricing management command).
"""

import threading

_local = threading.local()


def _is_syncing():
    return getattr(_local, "active", False)


class _SyncGuard:
    """Marks a mirrored write as already-syncing so it can't re-trigger
    another round of propagation — thread-local, so it's safe with a
    multi-threaded app server handling other requests concurrently."""

    def __enter__(self):
        self._was_active = _is_syncing()
        _local.active = True
        return self

    def __exit__(self, *exc):
        _local.active = self._was_active


def linked_businesses(business):
    """Other active businesses sharing this one's pricing group, or [] if it
    isn't in one. The gate every function below checks first."""
    if not business.pricing_group_id:
        return []
    from accounts.models import Business

    return list(
        Business.objects.filter(pricing_group_id=business.pricing_group_id, is_active=True).exclude(
            pk=business.pk
        )
    )


_PARENT_SYNCED_FIELDS = ("item_price", "tax_percent", "packaging_cost", "final_price", "buffer_amount", "image_url")
_FINAL_SYNCED_FIELDS = ("item_price", "tax_percent", "packaging_cost", "final_price", "buffer_amount", "parent_opt_out")


def sync_parent_saved(parent):
    """A ParentItemPrice was created or updated — mirror its price fields to
    every linked business, matched (and created if missing) by item_id."""
    if _is_syncing():
        return
    siblings = linked_businesses(parent.business)
    if not siblings:
        return
    from .models import ParentItemPrice

    with _SyncGuard():
        for biz in siblings:
            sibling, _created = ParentItemPrice.objects.get_or_create(business=biz, item_id=parent.item_id)
            changed = False
            for field in _PARENT_SYNCED_FIELDS:
                val = getattr(parent, field)
                if getattr(sibling, field) != val:
                    setattr(sibling, field, val)
                    changed = True
            sibling._price_effective_on = getattr(parent, "_price_effective_on", None)
            if changed:
                sibling.save()


def sync_parent_renamed(business, old_item_id, new_item_id):
    """The parent kept its identity, only item_id changed — rename the
    sibling's matching row instead of leaving a stale duplicate behind."""
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from .models import ParentItemPrice

    with _SyncGuard():
        for biz in siblings:
            ParentItemPrice.objects.filter(business=biz, item_id=old_item_id).update(item_id=new_item_id)


def sync_parent_deleted(business, item_id):
    """A ParentItemPrice was deleted — remove the matching row in every
    linked business too, so the two catalogues don't drift apart.

    Never raises: if a sibling's row is PROTECTed by its own Product listing,
    it's left in place (a pricing-sync feature has no business silently
    deleting someone's real catalogue/inventory data) — the same thing that
    would happen if that business's own user tried to delete it by hand.
    """
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from django.db.models.deletion import ProtectedError

    from .models import ParentItemPrice

    with _SyncGuard():
        for biz in siblings:
            try:
                ParentItemPrice.objects.filter(business=biz, item_id=item_id).delete()
            except ProtectedError:
                pass


def sync_final_saved(final):
    """A FinalPrice (child SKU) was created or updated — mirror its price
    fields and its parent link (matched by the parent's item_id, since raw
    FK ids differ per business)."""
    if _is_syncing():
        return
    siblings = linked_businesses(final.business)
    if not siblings:
        return
    from .models import FinalPrice, ParentItemPrice

    parent_item_id = final.parent.item_id if final.parent_id else None

    with _SyncGuard():
        for biz in siblings:
            sibling, _created = FinalPrice.objects.get_or_create(business=biz, sku_id=final.sku_id)
            changed = False
            for field in _FINAL_SYNCED_FIELDS:
                val = getattr(final, field)
                if getattr(sibling, field) != val:
                    setattr(sibling, field, val)
                    changed = True
            target_parent = (
                ParentItemPrice.objects.filter(business=biz, item_id=parent_item_id).first()
                if parent_item_id
                else None
            )
            target_parent_id = target_parent.id if target_parent else None
            if sibling.parent_id != target_parent_id:
                sibling.parent = target_parent
                changed = True
            if changed:
                sibling.save()


def sync_final_deleted(business, sku_id):
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from .models import FinalPrice

    with _SyncGuard():
        for biz in siblings:
            FinalPrice.objects.filter(business=biz, sku_id=sku_id).delete()


def sync_parent_and_children(business, item_id):
    """Re-reads `business`'s own parent + children for `item_id` and
    propagates their current values. For the two call sites that write
    current-price fields via a bulk QuerySet.update() — Django deliberately
    never sends post_save for those, so they call this explicitly right
    after, instead of relying on the signal.
    """
    if _is_syncing():
        return
    from .models import FinalPrice, ParentItemPrice

    parent = ParentItemPrice.objects.filter(business=business, item_id=item_id).first()
    if not parent:
        return
    sync_parent_saved(parent)
    for fp in FinalPrice.objects.filter(business=business, parent__item_id=item_id):
        sync_final_saved(fp)


# ── Master price list (meesho_app/master_pricing.py) ───────────────────────
_MASTER_ITEM_SYNCED_FIELDS = ("unit_price", "notes", "image_url")


def sync_master_item_saved(item):
    """A MasterItem was created or updated — mirror it to every linked
    business, matched (and created if missing) by name."""
    if _is_syncing():
        return
    siblings = linked_businesses(item.business)
    if not siblings:
        return
    from .models import MasterItem

    with _SyncGuard():
        for biz in siblings:
            sibling, _created = MasterItem.objects.get_or_create(business=biz, name=item.name)
            changed = False
            for field in _MASTER_ITEM_SYNCED_FIELDS:
                val = getattr(item, field)
                if getattr(sibling, field) != val:
                    setattr(sibling, field, val)
                    changed = True
            sibling._price_effective_on = getattr(item, "_price_effective_on", None)
            if changed:
                sibling.save()


def sync_master_item_renamed(business, old_name, new_name):
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from .models import MasterItem

    with _SyncGuard():
        for biz in siblings:
            MasterItem.objects.filter(business=biz, name=old_name).update(name=new_name)


def sync_master_item_deleted(business, name):
    """Never raises: a sibling MasterItem still used by one of its own
    parents (MasterItemComponent.master_item is PROTECT) is left in place,
    same as sync_parent_deleted does for a PROTECTed parent."""
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from django.db.models.deletion import ProtectedError

    from .models import MasterItem

    with _SyncGuard():
        for biz in siblings:
            try:
                MasterItem.objects.filter(business=biz, name=name).delete()
            except ProtectedError:
                pass


def sync_component_saved(component):
    """A parent's bill-of-materials line was added or its quantity changed —
    mirror it to every linked business, matched by the parent's item_id and
    the master item's name (raw FK ids differ per business). A silent no-op
    on a sibling that doesn't (yet) have a matching parent or master item —
    nothing sensible to attach the line to there."""
    if _is_syncing():
        return
    siblings = linked_businesses(component.parent.business)
    if not siblings:
        return
    from .models import MasterItem, MasterItemComponent, ParentItemPrice

    parent_item_id = component.parent.item_id
    master_name = component.master_item.name

    with _SyncGuard():
        for biz in siblings:
            sibling_parent = ParentItemPrice.objects.filter(business=biz, item_id=parent_item_id).first()
            sibling_master = MasterItem.objects.filter(business=biz, name=master_name).first()
            if not sibling_parent or not sibling_master:
                continue
            sibling_comp, created = MasterItemComponent.objects.get_or_create(
                parent=sibling_parent, master_item=sibling_master,
                defaults={"quantity": component.quantity},
            )
            if not created and sibling_comp.quantity != component.quantity:
                sibling_comp.quantity = component.quantity
                sibling_comp.save()


def sync_component_deleted(business, parent_item_id, master_item_name):
    if _is_syncing():
        return
    siblings = linked_businesses(business)
    if not siblings:
        return
    from .models import MasterItemComponent

    with _SyncGuard():
        for biz in siblings:
            MasterItemComponent.objects.filter(
                parent__business=biz, parent__item_id=parent_item_id,
                master_item__business=biz, master_item__name=master_item_name,
            ).delete()


# ── Aligning SKUs under the same parent across businesses ─────────────────
_LINK_PRICE_FIELDS = ("item_price", "tax_percent", "packaging_cost", "final_price", "buffer_amount")


def align_group(business, sku_ids=None):
    """
    Every SKU linked to a parent in one business of the pricing group is put
    under the parent of the same name in every other business of the group:
    linked there when it's there unlinked, added (priced as that parent, the
    way linking a SKU does) when it isn't there at all, and the parent itself
    added first when a business doesn't have it yet.

    The mirror (sync_final_saved) already does this as each SKU is saved; this
    catches what bulk writes skip — SKUs added from Meesho's inventory, bulk
    linking, merges — and everything from before. Run after those writes and
    by the inventory read (every half hour).

    Never changes a link that's there: a SKU under different parents in two
    businesses is left as it is and reported (conflicts), and a SKU marked as
    having no parent (parent_opt_out) is left alone. `sku_ids` limits it to
    those SKUs. Returns {"linked", "created", "parents_created", "conflicts"}.
    """
    out = {"linked": 0, "created": 0, "parents_created": 0, "conflicts": []}
    siblings = linked_businesses(business)
    if not siblings:
        return out
    from django.db import transaction

    from .models import FinalPrice, ParentItemPrice
    from .views import _sku_key

    members = [business, *siblings]
    names_of = {b.pk: b.name for b in members}
    wanted = {_sku_key(s) for s in sku_ids} if sku_ids is not None else None
    if wanted is not None and not wanted:
        return out

    rows = {}                                            # sku key -> {business id: FinalPrice}
    for fp in FinalPrice.objects.filter(business__in=members).select_related("parent"):
        k = _sku_key(fp.sku_id)
        if wanted is None or k in wanted:
            rows.setdefault(k, {})[fp.business_id] = fp
    parents = {b.pk: {p.item_id.casefold(): p for p in ParentItemPrice.objects.filter(business=b)} for b in members}

    def parent_in(biz_id, source):
        p = parents[biz_id].get(source.item_id.casefold())
        if p is None:
            p = ParentItemPrice(business_id=biz_id, item_id=source.item_id,
                                **{f: getattr(source, f) for f in _PARENT_SYNCED_FIELDS})
            p.save()
            parents[biz_id][p.item_id.casefold()] = p
            out["parents_created"] += 1
        return p

    to_link, to_create = [], []
    with _SyncGuard(), transaction.atomic():
        for k, by_biz in rows.items():
            linked = [fp for fp in by_biz.values() if fp.parent_id]
            names = {fp.parent.item_id.casefold() for fp in linked}
            if len(names) != 1:
                if len(names) > 1:
                    out["conflicts"].append({"sku": linked[0].sku_id,
                                             "parents": {names_of[fp.business_id]: fp.parent.item_id for fp in linked}})
                continue
            source = linked[0]
            for b in members:
                fp = by_biz.get(b.pk)
                if fp is not None and (fp.parent_id or fp.parent_opt_out):
                    continue
                p = parent_in(b.pk, source.parent)
                prices = {f: getattr(p, f) for f in _LINK_PRICE_FIELDS}
                if fp is None:
                    to_create.append(FinalPrice(business_id=b.pk, sku_id=source.sku_id, parent=p, **prices))
                else:
                    fp.parent = p
                    for f, v in prices.items():
                        setattr(fp, f, v)
                    to_link.append(fp)
        if to_link:
            FinalPrice.objects.bulk_update(to_link, ["parent", *_LINK_PRICE_FIELDS], batch_size=500)
        if to_create:
            FinalPrice.objects.bulk_create(to_create, batch_size=500, ignore_conflicts=True)
    out["linked"], out["created"] = len(to_link), len(to_create)
    if to_link or to_create or out["parents_created"]:
        from . import api_cache
        for b in members:
            api_cache.bump(b.pk)
    return out
