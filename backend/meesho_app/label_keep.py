"""
Keeping Meesho's labels — the last step of every labels run (meesho_save_labels):
every label Meesho made reaches the labels table (Order Scan's list) and a PDF
that is sent and kept, and none is lost between runs.

Each labels request is one MeeshoSyncRun (kind LABELS) whose result carries
Meesho's PDF link. Keeping a batch:

  1. Its own runs' PDFs — and, merged in with them, the labels of EARLIER runs
     (the last CARRY_HOURS) that never reached the labels table: a PDF that
     couldn't be downloaded then, a keep that stopped half way, a request
     Meesho finished after the worker stopped waiting for it. Of those, only
     the pages whose orders aren't in the labels table yet are taken, so no
     label is printed twice. One PDF that fails to download no longer loses
     the rest: it is noted and taken again at the next keep.
  2. The lot is merged, sorted by parent SKU and saved to the labels table, as
     an upload on the Labels tab is.
  3. Then checked: every order on each run's pages must now be in the labels
     table. One whose page couldn't be read is filled in from Meesho's own
     Ready to ship list (AWB, SKU, courier), so the desk still has it.
  4. Each run records what happened (the log): `orders` on its pages, `kept_at`,
     `filed` (the batch whose PDF carried its pages), `missing`, `keep_error`.

Also reported: orders Meesho shows with their label made (Ready to ship,
"Downloaded") that aren't in the labels table — made outside these runs, or
lost before this was in place.
"""

import io
import re
from contextlib import contextmanager
from datetime import timedelta
from types import SimpleNamespace

from django.db import connection
from django.utils import timezone
from rest_framework.decorators import api_view
from rest_framework.response import Response

from .models import LabelOrder, MeeshoAccount, MeeshoLabelFile, MeeshoSyncRun, MeeshoSyncSnapshot

CARRY_HOURS = 36          # earlier runs whose labels are still taken into the next PDF
KEEP_TRIES = 6            # a PDF that won't download is given up after this many keeps
ORDER_ID = re.compile(r"\b(\d{12,22}_\d{1,3})\b")
LOCK = "meesho_labels_keep"


def _sync():
    from . import meesho_sync
    return meesho_sync


def _views():
    from . import views
    return views


@contextmanager
def keep_lock(timeout=600):
    """One keep at a time (an automatic run and a Generate can finish together): MySQL's named lock."""
    if connection.vendor != "mysql":
        yield
        return
    with connection.cursor() as c:
        c.execute("SELECT GET_LOCK(%s, %s)", [LOCK, timeout])
    try:
        yield
    finally:
        with connection.cursor() as c:
            c.execute("SELECT RELEASE_LOCK(%s)", [LOCK])


def page_orders(pdf):
    """Each page's sub-order number (None where it can't be read), in page order."""
    from pypdf import PdfReader
    out = []
    for page in PdfReader(io.BytesIO(pdf)).pages:
        try:
            found = ORDER_ID.findall(page.extract_text() or "")
        except Exception:                                         # noqa: BLE001 — an unreadable page
            found = []
        out.append(found[0] if found else None)
    return out


def _pages_pdf(parts):
    """One PDF of the chosen pages: parts = [(pdf bytes, [page index, …]), …]."""
    from pypdf import PdfReader, PdfWriter
    w = PdfWriter()
    for blob, idx in parts:
        r = PdfReader(io.BytesIO(blob))
        for i in idx:
            w.add_page(r.pages[i])
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def _note(run, **fields):
    run.result = {**(run.result or {}), **fields}
    run.save(update_fields=["result"])


def carried_runs(exclude_batch, hours=CARRY_HOURS, now=None):
    """Earlier label runs whose labels may not have reached the labels table yet."""
    since = (now or timezone.now()) - timedelta(hours=hours)
    out = []
    runs = list(MeeshoSyncRun.objects.filter(kind=_sync().KIND_LABELS, queued_at__gte=since)
                .select_related("account__business").order_by("queued_at"))
    # A batch still being made is kept by its own run when it finishes — not taken from under it.
    busy = {(r.result or {}).get("batch") for r in runs if r.status in (MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING)}
    for r in runs:
        x = r.result or {}
        if (not x.get("label_url") or x.get("batch") == exclude_batch or x.get("batch") in busy or x.get("kept_at")
                or x.get("superseded") or int(x.get("keep_tries") or 0) >= KEEP_TRIES):
            continue
        out.append(r)
    return out


def _rts_rows(business_ids):
    """Meesho's Ready to ship rows (as last read) by sub-order: {sub: (business_id, row)}."""
    out = {}
    for s in (MeeshoSyncSnapshot.objects.filter(account__business_id__in=business_ids, endpoint="orders_ready_to_ship")
              .select_related("account")):
        for r in s.payload if isinstance(s.payload, list) else []:
            if isinstance(r, dict) and r.get("sub_order_num"):
                out[str(r["sub_order_num"])] = (s.account.business_id, r)
    return out


def _fill_from_meesho(missing, business_ids):
    """Orders on a label PDF whose page couldn't be read: put in the labels table from Meesho's Ready to ship
    list (its AWB, SKU and courier), so Order Scan still lists them. Returns the ones filled in."""
    from .meesho_linking import _courier_names
    rows = _rts_rows(business_ids)
    couriers = _courier_names()
    today = _views()._current_business_date()
    filled = []
    for oid in missing:
        hit = rows.get(oid)
        if not hit or LabelOrder.objects.filter(order_id=oid).exists():
            continue
        biz, r = hit
        try:
            qty = int(r.get("quantity") or 1)
        except (TypeError, ValueError):
            qty = 1
        LabelOrder.objects.create(order_id=oid, business_id=biz, uploaded_date=today, platform="meesho",
                                  awb_number=str(r.get("awb") or ""), sku=str(r.get("sku") or "")[:300],
                                  size=str(r.get("variation") or "")[:100], qty=qty,
                                  courier_name=couriers.get(r.get("carrier_id"), "") if r.get("carrier_id") else "")
        filled.append(oid)
    return filled


def made_not_in_labels(business_ids):
    """Orders Meesho shows with their label made (Ready to ship, "Downloaded") that aren't in the labels table."""
    rows = {sub: biz for sub, (biz, r) in _rts_rows(business_ids).items() if r.get("label") == "Downloaded"}
    if not rows:
        return []
    have = set()
    subs = list(rows)
    for i in range(0, len(subs), 500):
        have |= set(LabelOrder.objects.filter(order_id__in=subs[i:i + 500]).values_list("order_id", flat=True))
    return sorted(s for s in subs if s not in have)


def keep(batch, trigger=MeeshoLabelFile.TRIGGER_AUTO, summary="", send=False, quiet_empty=False, carry_hours=CARRY_HOURS):
    """Keep one batch's labels (see the top of the file). Returns what meesho_save_labels prints."""
    with keep_lock():
        return _keep(batch, trigger, summary, send, quiet_empty, carry_hours)


def _keep(batch, trigger, summary, send, quiet_empty, carry_hours):
    from . import notify
    from accounts.models import User
    ms, v = _sync(), _views()
    when = timezone.localtime().strftime("%-I:%M %p, %-d %b")
    own = [r for r in MeeshoSyncRun.objects.filter(kind=ms.KIND_LABELS, result__batch=batch)
           .select_related("account__business").order_by("queued_at") if (r.result or {}).get("label_url")]
    carried = carried_runs(batch, carry_hours)
    out = {"batch": batch, "labels": 0, "carried": 0, "waiting": 0}
    notes = []

    # 1. Every PDF, one at a time: one that won't download is noted and left for the next keep.
    blobs = {}
    for r in own + carried:
        try:
            blobs[r.pk] = ms._fetch_label_pdf(r.result["label_url"])
        except Exception as exc:                                   # noqa: BLE001 — reported; tried again next time
            tries = int((r.result or {}).get("keep_tries") or 0) + 1
            _note(r, keep_error=str(exc)[:300], keep_tries=tries)
            out["waiting"] += 1 if tries < KEEP_TRIES else 0
            notes.append(f"⚠ {r.account.business.name}: labels of {timezone.localtime(r.queued_at):%-I:%M %p} couldn't be "
                         f"downloaded from Meesho ({str(exc)[:120]})"
                         + (" — tried again with the next labels." if tries < KEEP_TRIES else " — given up; download them on the Meesho panel."))
    orders_of = {pk: page_orders(b) for pk, b in blobs.items()}

    # 2. The pages to send: all of this batch's, then each earlier run's labels not in the labels table yet.
    parts, seen = [], set()
    for r in own:
        if r.pk in blobs:
            parts.append((r, blobs[r.pk], list(range(len(orders_of[r.pk])))))
            seen |= {o for o in orders_of[r.pk] if o}
    carried_ids = {o for r in carried if r.pk in blobs for o in orders_of[r.pk] if o}
    in_labels = set()
    ids = list(carried_ids)
    for i in range(0, len(ids), 500):
        in_labels |= set(LabelOrder.objects.filter(order_id__in=ids[i:i + 500]).values_list("order_id", flat=True))
    for r in carried:
        if r.pk not in blobs:
            continue
        if (r.result or {}).get("filed"):
            continue                    # its PDF already went out: only its orders are checked below
        idx = [i for i, o in enumerate(orders_of[r.pk]) if o and o not in in_labels and o not in seen]
        seen |= {orders_of[r.pk][i] for i in idx}
        if idx:
            parts.append((r, blobs[r.pk], idx))
            out["carried"] += len(idx)

    used = [r for r, _b, _i in parts]
    pages_total = sum(len(i) for _r, _b, i in parts)
    if not parts:
        for r in carried:                                          # nothing to send: just check their orders
            if r.pk in blobs:
                _finish(r, orders_of[r.pk], None)
        missing = made_not_in_labels([a.business_id for a in MeeshoAccount.objects.all()])
        out["missing_on_meesho"] = len(missing)
        if send and not quiet_empty:
            text = "\n".join(x for x in ["No new labels this time.", *notes, summary] if x)
            out["sent"] = notify.send(f"Meesho labels — {when}", text)
        return out

    merged = _pages_pdf([(b, i) for _r, b, i in parts])

    # 3. Sorted by parent SKU and saved to the labels table, as the Labels tab does — run as an admin,
    #    since the sort decides which business owns each SKU across every business.
    pdf, pages, note, order_ids = None, 0, "", []
    admin = User.objects.filter(role=User.ROLE_SUPER_ADMIN, is_active=True).order_by("pk").first()
    if admin:
        try:
            res = v._process_labels_upload(SimpleNamespace(user=admin), used[0].account.business, merged,
                                           v._current_business_date().isoformat(), crop_labels=False, platform="meesho")
            if res.status_code == 200 and res.data.get("cropped_pdf_b64"):
                import base64
                pdf = base64.b64decode(res.data["cropped_pdf_b64"])
                pages = res.data.get("total_pages") or 0
                out["saved"] = res.data.get("db_saved")
                order_ids = ms.label_order_ids(res.data)
            elif res.status_code != 200:
                note = f"Not sorted — {res.data.get('error', res.status_code)}."
        except Exception as exc:                                   # noqa: BLE001
            note = f"Not sorted — {exc}."
    if pdf is None:
        pdf, note = merged, note or "Not sorted by parent SKU this time."

    # 4. Checked: every order on the pages is in the labels table now; a page that couldn't be read is filled
    #    in from Meesho's list. Each run records how it went.
    biz_ids = sorted({r.account.business_id for r in own + carried})
    on_pages = [o for r in own + carried if r.pk in blobs for o in orders_of[r.pk] if o]
    have = set(LabelOrder.objects.filter(order_id__in=on_pages).values_list("order_id", flat=True)) if on_pages else set()
    filled = _fill_from_meesho([o for o in on_pages if o not in have], biz_ids)
    if filled:
        notes.append(f"{len(filled)} label{'s' if len(filled) != 1 else ''} whose page couldn't be read "
                     f"added to Labels from Meesho's list: {', '.join(filled[:10])}")
    for r in own + carried:
        if r.pk in blobs:
            _finish(r, orders_of[r.pk], batch if r in used else None)
    still = sorted({m for r in own + carried if r.pk in blobs for m in (r.result or {}).get("missing") or []})
    if still:
        notes.append(f"⚠ {len(still)} label{'s' if len(still) != 1 else ''} on these pages aren't in Labels: {', '.join(still[:10])}")
    if out["carried"]:
        notes.insert(0, f"Includes {out['carried']} label{'s' if out['carried'] != 1 else ''} from earlier runs that hadn't "
                        f"reached Labels.")
    missing = made_not_in_labels(biz_ids)
    out["missing_on_meesho"] = len(missing)
    if missing:
        notes.append(f"⚠ {len(missing)} order{'s' if len(missing) != 1 else ''} Meesho shows with the label made aren't in "
                     f"Labels: {', '.join(missing[:10])}{' …' if len(missing) > 10 else ''}")

    out["labels"] = pages_total
    f = ms._save_label_file(batch, trigger, used, pdf, sorted_ok=not note, pages=pages or pages_total, labels=pages_total,
                            summary="\n".join(x for x in (note, *notes, summary) if x), order_ids=order_ids or on_pages)
    out.update(file_id=f.pk, pages=pages or pages_total, sorted=not note)
    if send:
        caption = (f"{pages_total} label{'' if pages_total == 1 else 's'} from {', '.join(f.business_names)}"
                   f"{', sorted by parent SKU' if not note else ''}. {note}\n" + "\n".join(notes) + f"\n\n{summary}").strip()
        out["sent"] = notify.send(f"Meesho labels — {when}", caption,
                                  filename=f"meesho-labels-{timezone.localtime():%Y-%m-%d-%H%M}.pdf", data=pdf)
        try:
            picks = ms.pick_list_text(f)
            if picks:
                out["pick_list_sent"] = notify.send(f"Meesho labels — {when} — items", picks)
        except Exception as exc:                                   # noqa: BLE001 — the PDF itself went out
            out["pick_list_error"] = str(exc)[:200]
    return out


def _finish(run, orders, filed_in):
    """A run's labels are kept: what was on its pages, and which of them still aren't in the labels table."""
    ids = [o for o in orders if o]
    have = set(LabelOrder.objects.filter(order_id__in=ids).values_list("order_id", flat=True)) if ids else set()
    fields = {"orders": ids, "unread_pages": sum(1 for o in orders if not o), "missing": [o for o in ids if o not in have],
              "kept_at": timezone.now().isoformat(), "keep_error": None}
    if filed_in and not (run.result or {}).get("filed"):
        fields["filed"] = filed_in
    _note(run, **fields)


def mark_kept(runs, batch, pdfs=None):
    """Runs kept another way (Download merged on Meesho Orders): not carried into the next PDF."""
    for r in runs:
        orders = page_orders(pdfs[r.pk]) if pdfs and r.pk in pdfs else []
        _finish(r, orders, batch)


# ── The log ──────────────────────────────────────────────────────────────────

def run_state(r, now=None):
    """Where one labels request stands, for the log."""
    x = r.result or {}
    now = now or timezone.now()
    if x.get("superseded"):
        return "superseded"
    if not x.get("label_url"):
        return "running" if r.status in (MeeshoSyncRun.STATUS_QUEUED, MeeshoSyncRun.STATUS_RUNNING) else "not_made"
    if x.get("kept_at"):
        return "missing" if x.get("missing") else "in_labels"
    if int(x.get("keep_tries") or 0) >= KEEP_TRIES or r.queued_at < now - timedelta(hours=CARRY_HOURS):
        return "lost"
    return "waiting"


LOG_DAYS = 2
LOG_ROWS = 200


def _label_count(r):
    x = r.result or {}
    return len(x["orders"]) if x.get("orders") else int(x.get("success") or r.records or 0)


@api_view(["GET"])
def label_log(request, business_id):
    """
    The labels log: every labels request of the last LOG_DAYS days for the businesses on this desk — when, how
    many Meesho made, and where they are: in Labels, waiting to come with the next labels, not made, or lost —
    and the orders Meesho shows with their label made that aren't in Labels.
    """
    ms = _sync()
    business = _views().get_authorized_business(request, business_id)
    desk, accounts = ms._desk_accounts(request, business, ms.LABEL_FILES_PATH)
    now = timezone.now()
    runs = list(MeeshoSyncRun.objects.filter(account__in=accounts, kind=ms.KIND_LABELS,
                                             queued_at__gte=now - timedelta(days=LOG_DAYS))
                .select_related("account__business").order_by("-queued_at")[:LOG_ROWS])
    rows, totals = [], {}
    for r in runs:
        x = r.result or {}
        st = run_state(r, now)
        n = _label_count(r)
        totals[st] = totals.get(st, 0) + n
        rows.append({"id": r.pk, "at": r.queued_at, "business": r.account.business.name, "trigger": r.trigger,
                     "batch": x.get("batch"), "request_id": x.get("request_id"), "state": st,
                     "made": x.get("success"), "asked": x.get("total") or r.records, "labels": n,
                     "message": r.message, "keep_error": x.get("keep_error"), "kept_at": x.get("kept_at"),
                     "filed": x.get("filed"), "missing": x.get("missing") or [], "unread_pages": x.get("unread_pages") or 0,
                     "recovered": bool(x.get("recovered"))})
    names = {a.business_id: a.business.name for a in accounts}
    rts = _rts_rows(list(names))
    missing = [{"sub_order_no": s, "business": names.get(rts[s][0], "")} for s in made_not_in_labels(list(names))]
    return Response({"runs": rows, "totals": totals, "made_not_in_labels": missing, "carry_hours": CARRY_HOURS})
