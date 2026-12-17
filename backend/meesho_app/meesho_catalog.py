"""
Meesho catalog upload — from cropped photos to listings on every business, through Meesho's own bulk upload.

    1. Quadrant Cropper: the crops are uploaded (R2) and a Meesho category is chosen.
    2. On the catalog account (Rudam — MEESHO_CATALOG_SUPPLIER), the worker uploads every photo to Meesho
       and has Meesho make its prefilled sheet for that category (MeeshoCatalogJob "prefill").
    3. Bulk Listing opens that sheet ("Sheet with photos in it"): Meesho's photo links are in it, one
       listing per photo. The details are filled in and the sheet generated, as always.
    4. The generated sheet is sent to each business ticked — UploadBulkTemplate on that business's own
       Meesho account (MeeshoCatalogJob "upload") — and Meesho's check of it followed ("status").
"""

import os
from datetime import timedelta

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import (
    BulkListingBatch, ListingImage, MeeshoAccount, MeeshoCatalogSubmission, MeeshoCatalogUpload,
    MeeshoSyncRun, MeeshoSyncSnapshot, ParentItemPrice,
)
from .permissions import accessible_businesses, get_authorized_business

JOB = "MeeshoCatalogJob"
KIND = "CATALOG"
QUEUE = "catalog"                                # its own queue and worker threads (sync/config/initializers/sidekiq.rb)
TREE, YOURS = "catalog_category_tree", "catalog_your_categories"
CATEGORIES_FRESH = timedelta(days=1)
CATEGORIES_FAILED_WAIT = timedelta(minutes=10)   # a failed read isn't asked again by itself sooner
STUCK = timedelta(minutes=10)                    # a sheet that hasn't moved this long stopped (worker restarted)
MAX_PHOTOS = 300
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

_ID_KEYS = ("sub_sub_category_id", "sscat_id", "category_id", "id")
_NAME_KEYS = ("name", "category_name", "display_name", "sub_sub_category_name", "sscat_name", "title", "label")


def _ms():
    from . import meesho_sync
    return meesho_sync


def catalog_account():
    """The Meesho account every catalog upload's photos and sheet go through — Rudam's, unless
    MEESHO_CATALOG_SUPPLIER names another (its supplier name, business name, or supplier id)."""
    want = (os.environ.get("MEESHO_CATALOG_SUPPLIER") or "Rudam").strip()
    # A connected account first, should two match.
    accounts = sorted(MeeshoAccount.objects.select_related("business"),
                      key=lambda a: (a.status == MeeshoAccount.STATUS_DISABLED, a.status != MeeshoAccount.STATUS_ACTIVE, a.pk))
    for a in accounts:
        if want.lower() in {a.supplier_name.strip().lower(), str(a.supplier_id), a.business.name.strip().lower()}:
            return a
    return None


def _no_account():
    want = os.environ.get("MEESHO_CATALOG_SUPPLIER") or "Rudam"
    return Response({"error": f"{want}'s Meesho account isn't connected — connect it on Meesho → Sync first."},
                    status=status.HTTP_409_CONFLICT)


def _queue(account, step, record_id=None, message=""):
    run = MeeshoSyncRun.objects.create(account=account, kind=KIND, trigger=MeeshoSyncRun.TRIGGER_MANUAL, message=message,
                                       result={"step": step, "record_id": record_id})
    try:
        _ms().enqueue(JOB, [account.pk, run.pk, step, record_id], queue=QUEUE, retry=0)
    except Exception as exc:
        run.status, run.message, run.finished_at = MeeshoSyncRun.STATUS_FAILED, f"Could not reach the job queue: {exc}", timezone.now()
        run.save(update_fields=["status", "message", "finished_at"])
        raise
    return run


# ── categories ───────────────────────────────────────────────────────────────────────────────────

def _pick(d, keys):
    for k in keys:
        v = d.get(k)
        if v not in (None, "", []) and not isinstance(v, (dict, list)):
            return v
    return None


def flatten_categories(payload):
    """Meesho's category tree as [{id, name, path}] — one per category that has none under it (the ones a
    catalog is listed in). Read by shape: a node is any object with an id and a name; what's under it is
    any list of objects it carries."""
    out, seen = [], set()

    def walk(node, path):
        if isinstance(node, list):
            for x in node:
                walk(x, path)
            return
        if not isinstance(node, dict):
            return
        cid, name = _pick(node, _ID_KEYS), _pick(node, _NAME_KEYS)
        kids = [v for v in node.values() if isinstance(v, list) and any(isinstance(x, dict) for x in v)]
        kids += [v for v in node.values() if isinstance(v, dict)]
        here = path + [str(name)] if name is not None and cid is not None else path
        if cid is not None and name is not None and not any(
                isinstance(x, dict) and _pick(x, _ID_KEYS) is not None and _pick(x, _NAME_KEYS) is not None
                for k in kids for x in (k if isinstance(k, list) else [k])):
            try:
                key = int(cid)
            except (TypeError, ValueError):
                key = None
            if key is not None and key not in seen:
                seen.add(key)
                out.append({"id": key, "name": str(name), "path": " / ".join(here)})
        for k in kids:
            walk(k, here)

    walk(payload, [])
    return out


_flat_cache = {}


def _categories(snapshot):
    """flatten_categories of a snapshot, kept until the snapshot is read again — the tree is big and the
    picker asks for it often."""
    key = (snapshot.pk, snapshot.fetched_at)
    if key not in _flat_cache:
        _flat_cache.clear()
        _flat_cache[key] = flatten_categories(snapshot.payload)
    return _flat_cache[key]


def _your_ids(payload):
    ids = []

    def walk(x):
        if isinstance(x, list):
            for y in x:
                walk(y)
        elif isinstance(x, dict):
            v = _pick(x, _ID_KEYS)
            try:
                if v is not None and int(v) not in ids:
                    ids.append(int(v))
            except (TypeError, ValueError):
                pass
            for y in x.values():
                if isinstance(y, (list, dict)):
                    walk(y)

    walk(payload)
    return ids


@api_view(["GET", "POST"])
def catalog_categories(request, business_id):
    """GET: the categories to choose from (read again in the background once a day). POST: read them now."""
    get_authorized_business(request, business_id)
    account = catalog_account()
    if not account:
        return _no_account()
    snaps = {s.endpoint: s for s in MeeshoSyncSnapshot.objects.filter(account=account, endpoint__in=[TREE, YOURS])}
    tree = snaps.get(TREE)
    # The worker's recent category reads (the step is kept on the run; its message is overwritten).
    recent = [r for r in account.runs.filter(kind=KIND, queued_at__gte=timezone.now() - CATEGORIES_FAILED_WAIT)
              .order_by("-pk")[:50] if (r.result or {}).get("step") == "categories"]
    busy = any(r.status in (MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING)
               and r.queued_at >= timezone.now() - timedelta(minutes=5) for r in recent)
    refreshing = busy
    # The last read failing (Meesho logged out, say) isn't asked again by itself for a while — the picker
    # polls, and each ask would be another call to Meesho. "Read again" (POST) always asks.
    failed = None if busy or not recent or recent[0].status != MeeshoSyncRun.STATUS_FAILED else (recent[0].message or "failed")
    stale = tree is None or tree.fetched_at < timezone.now() - CATEGORIES_FRESH
    if not busy and (request.method == "POST" or (stale and not failed)):
        try:
            _queue(account, "categories", message="categories")
            refreshing = True
        except Exception:
            if tree is None:
                return Response({"error": "The job queue (Redis) isn't reachable — is the worker running?"},
                                status=status.HTTP_503_SERVICE_UNAVAILABLE)
    cats = _categories(tree) if tree else []
    by_id = {c["id"]: c for c in cats}
    yours = [by_id[i] for i in _your_ids(snaps[YOURS].payload) if i in by_id] if YOURS in snaps else []
    return Response({"account": account.supplier_name or account.business.name, "categories": cats, "yours": yours,
                     "fetched_at": tree.fetched_at if tree else None, "refreshing": refreshing,
                     "error": None if refreshing else failed})


# ── photos → Meesho's prefilled sheet ───────────────────────────────────────────────────────────

def _upload_json(u):
    return {"id": u.pk, "status": u.status, "message": u.message, "sscat_id": u.sscat_id,
            "category_label": u.category_label, "photos": len(u.image_urls or []),
            "uploaded": len([x for x in (u.meesho_images or []) if x]),
            "parent": u.parent.item_id if u.parent_id else None, "batch_id": u.batch_id,
            "account": u.account.supplier_name or u.account.business.name, "created_at": u.created_at}


@api_view(["POST"])
def catalog_start(request, business_id):
    """{image_ids: [ListingImage ids] | image_urls: [...], sscat_id, category_label, parent_id?} — the photos
    put through Meesho's bulk upload on the catalog account, for Meesho's prefilled sheet."""
    business = get_authorized_business(request, business_id)
    data = request.data if isinstance(request.data, dict) else {}
    account = catalog_account()
    if not account:
        return _no_account()
    try:
        sscat = int(data.get("sscat_id"))
    except (TypeError, ValueError):
        return Response({"error": "Choose the Meesho category."}, status=status.HTTP_400_BAD_REQUEST)

    urls = []
    ids = data.get("image_ids")
    if isinstance(ids, list) and ids:
        from . import object_storage
        clean = []
        for v in ids:
            try:
                clean.append(int(v))
            except (TypeError, ValueError):
                pass
        images = {i.pk: i for i in ListingImage.objects.filter(business=business, pk__in=clean,
                                                               status=ListingImage.STATUS_UPLOADED)}
        urls = [object_storage.public_url(images[i].key) for i in clean if i in images]
    elif isinstance(data.get("image_urls"), list):
        urls = [str(u).strip() for u in data["image_urls"] if str(u or "").strip()]
    urls = list(dict.fromkeys(urls))
    if not urls:
        return Response({"error": "No uploaded photos to send — upload the crops first."}, status=status.HTTP_400_BAD_REQUEST)
    if len(urls) > MAX_PHOTOS:
        return Response({"error": f"{len(urls)} photos — {MAX_PHOTOS} is the most one sheet can hold."},
                        status=status.HTTP_400_BAD_REQUEST)
    if any(not u.lower().startswith(("http://", "https://")) for u in urls):
        return Response({"error": "Every photo must be a link."}, status=status.HTTP_400_BAD_REQUEST)

    parent = None
    if data.get("parent_id"):
        parent = ParentItemPrice.objects.filter(business=business, item_id=str(data["parent_id"]).strip()).first()

    up = MeeshoCatalogUpload.objects.create(
        business=business, account=account, parent=parent, sscat_id=sscat,
        category_label=str(data.get("category_label") or "")[:500], image_urls=urls,
        message=f"Uploading {len(urls)} photo{'s' if len(urls) != 1 else ''} to Meesho…",
        created_by=request.user if request.user.is_authenticated else None)
    try:
        _queue(account, "prefill", up.pk, message=f"Catalog upload: {len(urls)} photos to Meesho")
    except Exception:
        up.status, up.message = MeeshoCatalogUpload.STATUS_FAILED, "The job queue (Redis) isn't reachable — nothing was sent."
        up.save(update_fields=["status", "message"])
        return Response({"error": up.message}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    return Response(_upload_json(up), status=status.HTTP_201_CREATED)


@api_view(["GET"])
def catalog_list(request, business_id):
    business = get_authorized_business(request, business_id)
    ups = MeeshoCatalogUpload.objects.filter(business=business).select_related("account__business", "parent")[:20]
    return Response({"results": [_upload_json(u) for u in ups]})


def _waiting(up):
    """Whether a step of this upload is waiting for the worker (queued, or booked for a moment from now)
    rather than lost: then it isn't stopped, only behind other work. False when the queue can't be read
    (said to have stopped, as before — Try again then says what's wrong)."""
    import json
    try:
        r = _ms()._redis()
        jobs = [*r.lrange(f"queue:{QUEUE}", 0, 500), *r.lrange("queue:critical", 0, 500),
                *r.zrangebyscore("schedule", "-inf", "+inf", start=0, num=2000)]
    except Exception:
        return False
    for raw in jobs:
        try:
            job = json.loads(raw)
        except (TypeError, ValueError):
            continue
        args = job.get("args") or []
        if job.get("class") == JOB and len(args) >= 4 and args[2] in ("prefill", "poll") and str(args[3]) == str(up.pk):
            return True
    return False


def _own_upload(request, business_id, pk):
    business = get_authorized_business(request, business_id)
    up = MeeshoCatalogUpload.objects.select_related("account__business", "parent").filter(
        business=business, pk=pk).first()
    # Every step of the worker moves the upload along within seconds; one that hasn't moved in STUCK was
    # stopped (the worker restarted mid-way) — said so, and Try again carries on from where it was.
    if up and up.status == MeeshoCatalogUpload.STATUS_PREFILLING and up.updated_at < timezone.now() - STUCK:
        if _waiting(up):
            if "waiting for the worker" not in up.message:
                MeeshoCatalogUpload.objects.filter(pk=up.pk).update(
                    message=f"{up.message.rstrip('…. ')} — waiting for the worker, it's busy…")
                up.refresh_from_db()
            return up
        up.status = MeeshoCatalogUpload.STATUS_FAILED
        up.message = f"Stopped part-way ({up.message.rstrip('…. ') or 'no answer from the worker'}) — Try again carries on."
        up.save(update_fields=["status", "message", "updated_at"])
    return up


@api_view(["GET"])
def catalog_detail(request, business_id, pk):
    up = _own_upload(request, business_id, pk)
    if not up:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)
    return Response(_upload_json(up))


@api_view(["POST"])
def catalog_retry(request, business_id, pk):
    """A failed upload asked again: the photos Meesho already has aren't sent again."""
    up = _own_upload(request, business_id, pk)
    if not up:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)
    if up.status != MeeshoCatalogUpload.STATUS_FAILED:
        return Response({"error": f"It's {up.status.lower()} — nothing to try again."}, status=status.HTTP_409_CONFLICT)
    account = catalog_account() or up.account
    done = len([x for x in (up.meesho_images or []) if x])
    up.account, up.status = account, MeeshoCatalogUpload.STATUS_PREFILLING
    up.message = f"Trying again — {done} of {len(up.image_urls or [])} photos already on Meesho…"
    up.save(update_fields=["account", "status", "message", "updated_at"])
    try:
        _queue(account, "prefill", up.pk, message=f"Catalog upload {up.pk}: asked again")
    except Exception:
        up.status, up.message = MeeshoCatalogUpload.STATUS_FAILED, "The job queue (Redis) isn't reachable — try again in a minute."
        up.save(update_fields=["status", "message", "updated_at"])
        return Response({"error": up.message}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
    return Response(_upload_json(up))


@api_view(["GET"])
def catalog_sheet(request, business_id, pk):
    """Meesho's prefilled sheet, for Bulk Listing to open."""
    up = _own_upload(request, business_id, pk)
    if not up or not up.template_file:
        return Response({"error": "Meesho's sheet isn't ready."}, status=status.HTTP_404_NOT_FOUND)
    name = f"Prefilled-Template_{up.account.supplier_id}_{up.sscat_id}-MeeshoTemplate.xlsx"
    resp = HttpResponse(bytes(up.template_file), content_type=XLSX)
    resp["Content-Disposition"] = f'attachment; filename="{name}"'
    return resp


# ── the finished sheet → every business ticked ───────────────────────────────────────────────────

def _targets(request, business):
    scope = accessible_businesses(request, include=business)
    return list(MeeshoAccount.objects.filter(business__in=scope).select_related("business").order_by("business__name"))


def _sub_json(s):
    return {"id": s.pk, "batch_id": s.batch_id, "business_id": s.account.business_id,
            "business": s.account.business.name, "status": s.status, "message": s.message,
            "file_ref_id": s.file_ref_id, "meesho_status": s.meesho_status, "updated_at": s.updated_at}


@api_view(["GET"])
def catalog_targets(request, business_id):
    """The businesses a sheet can be sent to: every one this person can open with Meesho connected."""
    business = get_authorized_business(request, business_id)
    return Response({"results": [
        {"account_id": a.pk, "business_id": a.business_id, "business": a.business.name,
         "supplier": a.supplier_name, "connected": a.status == MeeshoAccount.STATUS_ACTIVE}
        for a in _targets(request, business) if a.status != MeeshoAccount.STATUS_DISABLED]})


@api_view(["GET", "POST"])
def catalog_submit(request, business_id):
    """GET ?batch_id=: where that sheet has been sent. POST {batch_id, account_ids, sscat_id?}: send it —
    admin only, it lists products on Meesho."""
    business = get_authorized_business(request, business_id)
    if request.method == "GET":
        subs = MeeshoCatalogSubmission.objects.filter(batch__business=business).select_related("account__business")
        if request.GET.get("batch_id"):
            subs = subs.filter(batch_id=request.GET["batch_id"])
        return Response({"results": [_sub_json(s) for s in subs[:100]]})

    from .views import _is_admin
    if not _is_admin(request.user):
        return Response({"error": "Only an admin can list on Meesho."}, status=status.HTTP_403_FORBIDDEN)
    data = request.data if isinstance(request.data, dict) else {}
    batch = BulkListingBatch.objects.filter(business=business, pk=data.get("batch_id") or 0,
                                            platform=BulkListingBatch.PLATFORM_MEESHO).first()
    if not batch:
        return Response({"error": "That sheet no longer exists."}, status=status.HTTP_404_NOT_FOUND)
    upload = batch.meesho_catalog_uploads.order_by("-pk").first()
    try:
        sscat = int(data.get("sscat_id") or (upload.sscat_id if upload else 0))
    except (TypeError, ValueError):
        sscat = 0
    if not sscat:
        return Response({"error": "Which Meesho category is this sheet? Choose it."}, status=status.HTTP_400_BAD_REQUEST)
    allowed = {a.pk: a for a in _targets(request, business)}
    wanted = []
    for v in data.get("account_ids") or []:
        try:
            a = allowed.get(int(v))
        except (TypeError, ValueError):
            a = None
        if a and a not in wanted:
            wanted.append(a)
    if not wanted:
        return Response({"error": "Tick at least one business."}, status=status.HTTP_400_BAD_REQUEST)

    busy = set(MeeshoCatalogSubmission.objects.filter(
        batch=batch, account__in=wanted,
        status__in=[MeeshoCatalogSubmission.STATUS_QUEUED, MeeshoCatalogSubmission.STATUS_UPLOADING,
                    MeeshoCatalogSubmission.STATUS_UPLOADED]).values_list("account_id", flat=True))
    made, skipped = [], [a.business.name for a in wanted if a.pk in busy]
    for a in wanted:
        if a.pk in busy:
            continue
        sub = MeeshoCatalogSubmission.objects.create(
            batch=batch, account=a, sscat_id=sscat, message="Waiting to be sent…",
            created_by=request.user if request.user.is_authenticated else None)
        try:
            _queue(a, "upload", sub.pk, message=f"Catalog sheet {batch.filename} to Meesho")
        except Exception:
            sub.status, sub.message = MeeshoCatalogSubmission.STATUS_FAILED, "The job queue (Redis) isn't reachable — not sent."
            sub.save(update_fields=["status", "message"])
        made.append(sub)
    return Response({"results": [_sub_json(s) for s in made], "already_sent": skipped},
                    status=status.HTTP_201_CREATED)


@api_view(["POST"])
def catalog_link_batch(request, business_id, pk):
    """{batch_id}: the sheet Bulk Listing generated from this upload — so sending it knows the category."""
    up = _own_upload(request, business_id, pk)
    data = request.data if isinstance(request.data, dict) else {}
    batch = BulkListingBatch.objects.filter(business=up.business, pk=data.get("batch_id") or 0).first() if up else None
    if not up or not batch:
        return Response({"error": "Not found."}, status=status.HTTP_404_NOT_FOUND)
    up.batch = batch
    up.save(update_fields=["batch", "updated_at"])
    return Response(_upload_json(up))
