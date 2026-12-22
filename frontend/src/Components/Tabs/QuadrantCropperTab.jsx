import React, { useRef, useState, useCallback, useEffect } from "react";
import { Alert, Button, Card, Code, Field, FileDrop, Input, Meter, Modal, PageHeader, Stack, StatusDot } from "../../ui";
import "./cropper.css";
import { API } from "../../lib/apiBase";
import JSZip from "jszip";
import { useNavigate } from "react-router-dom";
import { MeeshoCategoryDialog } from "../shared/MeeshoCatalog";
import {
  ParentPicker, emptyParentChoice, parentChoicePayload, parentChoiceReady, suggestParentId,
} from "../shared/ParentPicker";

/**
 * Splits a 2×2 grid product photo — the format Meesho listing sets get
 * exported in — into four individual images.
 *
 * Everything happens in the browser (canvas crop, zip packaging); no upload,
 * no backend call. The one thing sellers kept tripping on with a plain
 * "save each crop" flow was the browser prompting for a save location four
 * times per image, scattering crops across whatever folder happened to be
 * picked each time — so the only download path here is a single zip with
 * every crop flat at its root, whether that's 4 images or 40.
 *
 * One product name covers the whole batch: a listing set is photos OF ONE
 * PRODUCT, so naming each grid image separately was asking for the same name
 * to be typed four times and spelled three ways. The crops are numbered
 * straight through the batch — "<product>-1.jpg" … "-12.jpg" for three grids —
 * and the zip itself takes the product name, so what lands in Downloads says
 * which product it is without being opened.
 */

const MAX_DIM = 6000; // sanity cap so a bad file can't wedge the canvas

/**
 * The item name as typed, made safe to use as a filename: only characters no
 * OS allows in a name are dropped, so spaces and casing survive as entered.
 */
function itemFileBase(name) {
  return (name || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "");
}

function extFor(mime) {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

function canvasToBlob(canvas, mime) {
  return new Promise((resolve) => canvas.toBlob(resolve, mime, 0.95));
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read " + file.name));
    };
    img.src = url;
  });
}

function buildQuads(img, splitX, splitY) {
  const w = Math.min(img.naturalWidth, MAX_DIM);
  const h = Math.min(img.naturalHeight, MAX_DIM);
  const sx = Math.round(w * splitX);
  const sy = Math.round(h * splitY);
  const boxes = [
    { key: "tl", label: "Top left", x: 0, y: 0, w: sx, h: sy },
    { key: "tr", label: "Top right", x: sx, y: 0, w: w - sx, h: sy },
    { key: "bl", label: "Bottom left", x: 0, y: sy, w: sx, h: h - sy },
    { key: "br", label: "Bottom right", x: sx, y: sy, w: w - sx, h: h - sy },
  ];
  return boxes.map((box) => {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, box.w);
    canvas.height = Math.max(1, box.h);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
    return { ...box, canvas, dataUrl: canvas.toDataURL("image/jpeg", 0.85) };
  });
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Flat, collision-safe filenames — everything lands in one folder once unzipped.
 *  Crops are numbered straight through the batch, so the suffix path here is
 *  only a backstop against a name that somehow repeats. */
function uniqueName(used, base, ext) {
  let name = `${base}.${ext}`;
  let n = 2;
  while (used.has(name)) {
    name = `${base}-${n}.${ext}`;
    n += 1;
  }
  used.add(name);
  return name;
}

/** Hex SHA-256 of a blob — lets the server recognise a crop it already has
 *  and hand back the existing image rather than storing a second copy.
 *  crypto.subtle exists only on https or localhost; anything else (the app
 *  opened over a plain-http LAN address) gets a clear error instead. */
async function sha256Hex(blob) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("This browser can't check images here: open the app over https to upload.");
  }
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Run `fn` over `items`, at most `limit` at a time. A whole batch fired at
 *  once can stall a slow connection; one at a time wastes a fast one. */
async function runPool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

/**
 * "Which parent SKU are these for?" — asked at download time, because that is
 * when the answer is known: the whole batch is one product's photos. The
 * picker itself is shared with Bulk Listing (shared/ParentPicker), so both
 * ask it the same way and both require pricing for a new parent.
 */
function ParentPickerDialog({ productName, onCancel, onConfirm, onDownloadOnly, busy, error }) {
  const [choice, setChoice] = useState(() => emptyParentChoice(suggestParentId(productName)));
  const ready = parentChoiceReady(choice);

  return (
    <Modal open onClose={onCancel} busy={busy} title="Which parent SKU are these for?"
      desc="The photos upload in the background and are linked to this parent, so they show on its card in SKU pricing. Your zip downloads straight away either way."
      footer={(
        <>
          <Button onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button onClick={onDownloadOnly} disabled={busy} title="Just the zip: nothing uploaded or linked">Download only</Button>
          <Button variant="primary" onClick={() => onConfirm(parentChoicePayload(choice))} loading={busy} disabled={!ready}>Upload and download</Button>
        </>
      )}>
      <Stack gap={12}>
        <ParentPicker value={choice} onChange={setChoice} />
        {error && <Alert tone="bad">{error}</Alert>}
      </Stack>
    </Modal>
  );
}

/** The background upload's status. Stays put after the upload ends — a
 *  toast that fades is no use for something you have stopped watching. */
function UploadTray({ tray, onRetry, onDismiss }) {
  const pct = tray.total ? Math.round(((tray.done + tray.failed) / tray.total) * 100) : 0;
  const parent = <Code wrap>{tray.parent}</Code>;
  const title = tray.active ? <>Uploading {tray.total} {tray.total === 1 ? "image" : "images"} to {parent}</>
    : tray.failed ? <>{tray.done} of {tray.total} linked to {parent}; {tray.failed} didn't upload</>
      : <>{tray.done} {tray.done === 1 ? "image" : "images"} linked to {parent}{tray.folder && <>, folder <Code wrap>{tray.folder}</Code></>}</>;
  return (
    <Alert tone={tray.active ? "info" : tray.failed ? "bad" : "good"} icon={tray.active ? "upload" : undefined} title={title} onClose={tray.active ? undefined : onDismiss}
      actions={!tray.active && tray.failed > 0 && <Button size="sm" onClick={onRetry}>Retry {tray.failed}</Button>}>
      {tray.active && <Meter value={Math.max(pct, 6)} label="Upload progress" style={{ marginTop: 8 }} />}
      {tray.created && !tray.active && <p>This is a new parent. Set its price in SKU pricing.</p>}
      {!tray.active && tray.failed > 0 && (
        <>
          {tray.reason && <p><b>Why:</b> {tray.reason}</p>}
          <p>Those photos are still below, marked "not uploaded". Nothing was linked for them, so no listing can point at a missing image.</p>
        </>
      )}
    </Alert>
  );
}

/**
 * Whether uploads are working, always visible at the top — so "is storage
 * set up?" never has to be answered by cropping something and watching it
 * fail. "Test connection" runs a real round trip on the server (write, read
 * back over the public domain, delete) and shows each step.
 */
function StorageStatus({ storage, onRecheck }) {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null);

  const runCheck = async () => {
    setChecking(true);
    setResult(null);
    try {
      const r = await fetch(`${API}/listing-images/check/`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || d.error || `HTTP ${r.status}`);
      setResult(d);
    } catch (err) {
      setResult({ ok: false, steps: [{ step: "request", ok: false, detail: err.message }] });
    } finally {
      setChecking(false);
      onRecheck();
    }
  };

  if (!storage.loaded) return <p className="ui-small ui-muted">Checking image storage</p>;
  const [tone, label] = storage.enabled ? ["good", <>Uploads are on. Images go to <Code wrap>{storage.publicBase}</Code></>]
    : storage.problem ? ["bad", "Uploads are off: storage is set up but can't work"] : ["neutral", "Uploads are off: storage isn't set up, so Download just saves a zip"];

  return (
    <Card>
      <div className="ui-actions ui-actions--between">
        <StatusDot tone={tone}>{label}</StatusDot>
        <Button onClick={runCheck} loading={checking} size="sm">Test connection</Button>
      </div>
      {storage.problem && <p className="ui-small ui-bad" style={{ marginTop: 8 }}>{storage.problem}</p>}
      {result && (
        <Alert tone={result.ok ? "good" : "bad"} title={result.ok ? "Storage is working end to end" : "Storage isn't working yet. Fix the step in red."} style={{ marginTop: 12 }}>
          <Stack gap={4}>{result.steps.map((st) => <div key={st.step}><StatusDot tone={st.ok ? "good" : "bad"}><b>{st.step}</b></StatusDot> <span style={{ overflowWrap: "anywhere" }}>{st.detail}</span></div>)}</Stack>
        </Alert>
      )}
    </Card>
  );
}

let jobSeq = 0;

export function QuadrantCropperTab() {
  const navigate = useNavigate();
  // Once a batch's crops are uploaded: { ids, parent } — the Meesho category is asked, then the photos go
  // to Meesho's bulk catalog upload and Bulk Listing opens Meesho's sheet with them in it.
  const [catalogFor, setCatalogFor] = useState(null);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [jobs, setJobs] = useState([]);
  // One name for every photo in the batch — see the note at the top of the file.
  const [productName, setProductName] = useState("");
  const [zipping, setZipping] = useState(false);
  const [status, setStatus] = useState(null);
  // Upload to R2 + link to a parent. `storageEnabled` is false until the
  // server says object storage is configured — then Download simply zips,
  // exactly as before.
  const [storageEnabled, setStorageEnabled] = useState(false);
  // { loaded, enabled, problem, publicBase } — shown at the top of the page,
  // so whether uploads are working is visible before anything is cropped.
  const [storage, setStorage] = useState({ loaded: false });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [preparing, setPreparing] = useState(false);
  // { parent, total, done, failed, active } for the background upload tray.
  const [tray, setTray] = useState(null);
  // `${jobId}:${quadIndex}` -> "uploading" | "failed", for each card's badge.
  const [cropState, setCropState] = useState({});
  // The parent the last batch went to, so Retry doesn't ask again.
  const lastParentRef = useRef(null);

  const loadStorage = useCallback(() => {
    fetch(`${API}/listing-images/config/`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.detail || d.error || `HTTP ${r.status}`);
        return d;
      })
      .then((d) => {
        setStorageEnabled(!!d.enabled);
        setStorage({ loaded: true, enabled: !!d.enabled, problem: d.problem || "", publicBase: d.public_base_url || "" });
      })
      .catch((err) => {
        setStorageEnabled(false);
        setStorage({ loaded: true, enabled: false, problem: `Couldn't ask the server about storage: ${err.message}` });
      });
  }, []);

  useEffect(() => { loadStorage(); }, [loadStorage]);

  // Closing the tab kills an upload in flight. The browser's own "leave
  // site?" prompt is the only warning that survives a close.
  useEffect(() => {
    if (!tray?.active) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [tray?.active]);
  const dragStateRef = useRef(null);

  const addFiles = useCallback(async (fileList) => {
    const files = Array.from(fileList || []).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    const loaded = [];
    for (const file of files) {
      try {
        const { img, url } = await loadImage(file);
        const job = {
          id: ++jobSeq,
          filename: file.name || `image-${jobSeq}.jpg`,
          mime: file.type === "image/png" ? "image/png" : "image/jpeg",
          objectUrl: url,
          img,
          splitX: 0.5,
          splitY: 0.5,
        };
        job.quads = buildQuads(img, job.splitX, job.splitY);
        loaded.push(job);
      } catch {
        // skip unreadable file
      }
    }
    setJobs((prev) => [...prev, ...loaded]);
    setStatus(null);
  }, []);

  const updateSplit = (jobId, splitX, splitY) => {
    setJobs((prev) =>
      prev.map((j) => {
        if (j.id !== jobId) return j;
        const next = { ...j, splitX, splitY };
        next.quads = buildQuads(j.img, splitX, splitY);
        return next;
      })
    );
  };

  const nameBase = itemFileBase(productName);
  const nameMissing = !nameBase;

  const removeJob = (jobId) => {
    setJobs((prev) => {
      const job = prev.find((j) => j.id === jobId);
      if (job) URL.revokeObjectURL(job.objectUrl);
      return prev.filter((j) => j.id !== jobId);
    });
  };

  const clearAll = () => {
    jobs.forEach((j) => URL.revokeObjectURL(j.objectUrl));
    setJobs([]);
    setStatus(null);
    // The name belongs to the batch, so it goes with the batch.
    setProductName("");
  };

  /** Every crop in batch order, as encoded blobs — the one list both the zip
   *  and the upload are built from, so they can never disagree. */
  const collectCrops = async (onlyJobs) => {
    const crops = [];
    for (const job of onlyJobs || jobs) {
      const blobs = await Promise.all(job.quads.map((quad) => canvasToBlob(quad.canvas, job.mime)));
      for (const [quadIndex, blob] of blobs.entries()) {
        if (blob) crops.push({ jobId: job.id, quadIndex, blob, mime: job.mime, ext: extFor(job.mime) });
      }
    }
    return crops;
  };

  /** Zip and download. `nameFor(crop, i)` gives each file its base name. */
  const downloadZip = async (crops, nameFor, zipName = `${nameBase}.zip`) => {
    const zip = new JSZip();
    const used = new Set();
    crops.forEach((crop, i) => zip.file(uniqueName(used, nameFor(crop, i), crop.ext), crop.blob));
    const zipBlob = await zip.generateAsync({ type: "blob" });
    downloadBlob(zipBlob, zipName);
    return used.size;
  };

  const requireName = () => {
    if (!jobs.length) return false;
    if (nameMissing) {
      setStatus({ kind: "err", text: "Enter the product name first. The files and the zip are named after it." });
      return false;
    }
    return true;
  };

  // Download without uploading: numbered straight through the batch rather
  // than restarting per image, so three grids give "<product>-1" … "-12".
  const downloadOnly = async () => {
    if (!requireName()) return;
    setPickerOpen(false);
    setZipping(true);
    setStatus(null);
    try {
      const crops = await collectCrops();
      const n = await downloadZip(crops, (_c, i) => `${nameBase}-${i + 1}`);
      setStatus({ kind: "ok", text: `Saved ${n} images in one zip: ${nameBase}.zip` });
    } catch (err) {
      setStatus({ kind: "err", text: "Could not build the zip: " + (err?.message || "unknown error") });
    } finally {
      setZipping(false);
    }
  };

  const onDownloadClick = () => {
    if (!requireName()) return;
    if (storageEnabled) setPickerOpen(true);
    else downloadOnly();
  };

  /**
   * Upload this batch to R2 and link it to a parent.
   *
   * Numbers first: presign allocates every image its permanent number, so
   * the zip is named with the same numbers the images carry everywhere else
   * (`<product>-1042.jpg`). Then the zip downloads at once and the uploads
   * run in the background.
   *
   * A grid photo disappears from the cropper only when all four of its crops
   * are confirmed in the bucket — never before. A crop that fails keeps its
   * card on screen with Retry, so nothing can end up linked to a parent
   * through a url that 404s inside a Meesho listing.
   */
  const uploadBatch = async ({ parentId, create, pricing, jobsToSend, withZip }) => {
    setStatus(null);
    const sending = jobsToSend || jobs;
    let crops, presign;
    try {
      crops = await collectCrops(sending);
      const hashes = await Promise.all(crops.map((c) => sha256Hex(c.blob)));
      const res = await fetch(`${API}/listing-images/presign/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parent_id: parentId, create_parent: create, product_name: productName.trim(),
          ...(create && pricing ? pricing : {}),
          files: crops.map((c, i) => ({ sha256: hashes[i], content_type: c.mime, bytes: c.blob.size })),
        }),
      });
      presign = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(presign.error || `upload could not start (${res.status})`);
    } catch (err) {
      // Returned, not just shown on the page: the dialog is still open on top
      // of the page, so a message set behind it would never be seen.
      return { ok: false, error: `${err.message}. Nothing was uploaded or created.` };
    }

    const results = presign.results || [];
    const parentName = presign.parent?.item_id || parentId;
    lastParentRef.current = parentName;

    // The zip carries the bucket folder's name, and its files the same names
    // as the objects in it — so what's in Downloads and what's in R2 match.
    const folder = presign.folder || nameBase;
    const fileBase = presign.file_base || nameBase;
    if (withZip) {
      try {
        await downloadZip(crops, (_c, i) => `${fileBase}-${results[i].image_no}`, `${folder}.zip`);
      } catch (err) {
        setStatus({ kind: "err", text: "Could not build the zip: " + (err?.message || "unknown error") });
      }
    }

    // ── background part ─────────────────────────────────────────────────
    const keyOf = (c) => `${c.jobId}:${c.quadIndex}`;
    setCropState((st) => {
      const next = { ...st };
      crops.forEach((c) => { next[keyOf(c)] = "uploading"; });
      return next;
    });
    setTray({ parent: parentName, created: !!presign.parent?.created, total: crops.length,
      folder, done: 0, failed: 0, active: true });

    // One PUT per distinct image: a crop repeated in the batch shares an id.
    const toPut = [];
    const seenIds = new Set();
    results.forEach((r, i) => {
      if (r.needs_upload && !seenIds.has(r.id)) { seenIds.add(r.id); toPut.push({ r, crop: crops[i] }); }
    });
    const putOk = new Set();
    const reasons = [];
    await runPool(toPut, 6, async ({ r, crop }) => {
      try {
        const put = await fetch(r.put_url, {
          method: "PUT", headers: { "Content-Type": crop.mime }, body: crop.blob,
        });
        if (put.ok) putOk.add(r.id);
        else reasons.push(`storage refused the upload (HTTP ${put.status}). Use "Test connection" above`);
      } catch {
        // fetch() throws — rather than returning a status — when the browser
        // blocks the request, which for a direct-to-bucket PUT is nearly
        // always the bucket's CORS policy not listing this page's origin.
        reasons.push(`the browser blocked the upload. The bucket's CORS policy must allow ${window.location.origin}`);
      }
    });

    // Anything already uploaded before this batch counts as done; everything
    // else only counts once the server has seen it in the bucket.
    const confirmed = new Set(
      results.filter((r) => r.duplicate && !r.needs_upload && r.status === "uploaded").map((r) => r.id)
    );
    if (putOk.size) {
      try {
        const c = await fetch(`${API}/listing-images/confirm/`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [...putOk] }),
        });
        const d = await c.json().catch(() => ({}));
        (d.confirmed || []).forEach((id) => confirmed.add(id));
        (d.failed || []).forEach((f) => f.reason && reasons.push(f.reason));
      } catch {
        reasons.push("couldn't reach the server to confirm the uploads");
      }
    }

    const doneCrops = crops.filter((c, i) => confirmed.has(results[i].id));
    const failedCrops = crops.filter((c, i) => !confirmed.has(results[i].id));

    // A grid photo leaves the cropper only when every one of its crops made it.
    const failedJobs = new Set(failedCrops.map((c) => c.jobId));
    const finishedJobs = new Set(sending.map((j) => j.id).filter((id) => !failedJobs.has(id)));
    setJobs((prev) => {
      prev.filter((j) => finishedJobs.has(j.id)).forEach((j) => URL.revokeObjectURL(j.objectUrl));
      const left = prev.filter((j) => !finishedJobs.has(j.id));
      if (left.length === 0) setProductName("");
      return left;
    });
    setCropState((st) => {
      const next = { ...st };
      doneCrops.forEach((c) => { delete next[keyOf(c)]; });
      failedCrops.forEach((c) => { next[keyOf(c)] = "failed"; });
      return next;
    });
    // The most common reason first: one cause (bad key, CORS) usually fails
    // the whole batch, and saying it once beats a list of twelve.
    const counts = reasons.reduce((m, x) => m.set(x, (m.get(x) || 0) + 1), new Map());
    const topReason = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    setTray((t) => ({ ...t, done: doneCrops.length, failed: failedCrops.length, active: false,
      reason: failedCrops.length ? topReason : "" }));
    // The uploaded photos, in crop order, each once — what goes to Meesho for its catalog sheet.
    const uploadedIds = [...new Set(crops.map((_c, i) => results[i].id).filter((id) => confirmed.has(id)))];
    if (uploadedIds.length) {
      setCatalogError("");
      setCatalogFor((prev) => ({ ids: [...new Set([...(prev?.ids || []), ...uploadedIds])], parent: parentName }));
    }
    return { ok: true };
  };

  const [pickerError, setPickerError] = useState("");

  const startCatalog = async (category) => {
    setCatalogBusy(true);
    setCatalogError("");
    try {
      const r = await fetch(`${API}/meesho-catalog/start/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_ids: catalogFor.ids, parent_id: catalogFor.parent,
          sscat_id: category.id, category_label: category.path }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setCatalogFor(null);
      navigate(`/bulk-listing?meesho_catalog=${d.id}`);
    } catch (e) {
      setCatalogError(e.message);
    } finally {
      setCatalogBusy(false);
    }
  };

  const confirmParent = async (choice) => {
    setPreparing(true);
    setPickerError("");
    const { parent_id: parentId, create, ...pricing } = choice;
    const result = await uploadBatch({ parentId, create, pricing: create ? pricing : null, withZip: true });
    setPreparing(false);
    if (result.ok) setPickerOpen(false);
    else setPickerError(result.error);
  };

  // Retry only the photos still on screen — they are exactly the ones that
  // didn't fully make it. Already-uploaded crops among them come back as
  // duplicates, so nothing is stored twice and no numbers are burned.
  const retryFailed = () => {
    const pendingJobs = jobs.filter((j) => j.quads.some((_q, i) => cropState[`${j.id}:${i}`] === "failed"));
    if (!pendingJobs.length || !lastParentRef.current) return;
    uploadBatch({ parentId: lastParentRef.current, create: false, jobsToSend: pendingJobs, withZip: false })
      .then((result) => {
        // No dialog is open on a retry, so the page is the place to say it.
        if (!result.ok) setStatus({ kind: "err", text: result.error });
      });
  };

  // ── Crosshair drag handling ──────────────────────────────────────────────
  const onHandlePointerDown = (job) => (e) => {
    e.preventDefault();
    const frame = e.currentTarget.parentElement;
    dragStateRef.current = { jobId: job.id, frame };
    const move = (ev) => {
      const state = dragStateRef.current;
      if (!state) return;
      const rect = state.frame.getBoundingClientRect();
      const point = ev.touches ? ev.touches[0] : ev;
      let x = (point.clientX - rect.left) / rect.width;
      let y = (point.clientY - rect.top) / rect.height;
      x = Math.min(0.92, Math.max(0.08, x));
      y = Math.min(0.92, Math.max(0.08, y));
      updateSplit(state.jobId, x, y);
    };
    const up = () => {
      dragStateRef.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const crops = jobs.length * 4;
  const file = (n, job) => <Code wrap muted>{`${nameBase}-${n}.${extFor(job.mime)}`}</Code>;

  return (
    <Stack>
      <PageHeader title="Quadrant cropper" desc="Drop 2×2 grid photos and get four images from each, in one zip named after the product." />
      <StorageStatus storage={storage} onRecheck={loadStorage} />
      <FileDrop accept="image/*" multiple icon="image" compact={jobs.length > 0} title="Drop grid photos here, or choose them" hint="PNG or JPG. Each one is split into four." onFiles={addFiles} />

      {/* Outside the jobs block on purpose: a fully successful upload removes
          every photo, and the "linked to X" confirmation has to outlive them. */}
      {tray && <UploadTray tray={tray} onRetry={retryFailed} onDismiss={() => setTray(null)} />}

      {jobs.length > 0 && (
        <>
          {/* One product name for the whole batch — the files and the zip both
              take it, so it sits here with the download rather than on each image. */}
          <Card>
            <form className="crop-name" onSubmit={(e) => { e.preventDefault(); if (!nameMissing && !zipping && !tray?.active) onDownloadClick(); }}>
              <Field label="Product name" required
                hint={nameMissing ? "Every image and the zip are named after this." : <>{file(1, jobs[0])} to {file(crops, jobs[jobs.length - 1])}, inside <Code wrap muted>{nameBase}.zip</Code></>}>
                <Input value={productName} onChange={(e) => setProductName(e.target.value)} placeholder="e.g. Brass pooja plate 6 inch" autoFocus />
              </Field>
              <div className="ui-actions">
                <Button onClick={clearAll}>Clear all</Button>
                <Button type="submit" variant="primary" icon="download" loading={zipping} disabled={nameMissing || !!tray?.active}
                  title={nameMissing ? "Enter the product name first" : tray?.active ? "Wait for the current upload to finish" : undefined}>Download all {crops}</Button>
              </div>
            </form>
          </Card>

          {status && <Alert tone={status.kind === "ok" ? "good" : "bad"}>{status.text}</Alert>}

          {jobs.map((job, at) => {
            const states = [0, 1, 2, 3].map((i) => cropState[`${job.id}:${i}`]);
            const failed = states.filter((x) => x === "failed").length;
            const start = at * 4 + 1;
            return (
              <Card key={job.id} title={<span className="ui-clip">{job.filename}</span>}
                desc={<>{job.img.naturalWidth} × {job.img.naturalHeight} px{!nameMissing && <>, becomes {file(start, job)} to {file(start + 3, job)}</>}</>}
                actions={(
                  <>
                    {failed ? <StatusDot tone="bad">{failed} of 4 not uploaded</StatusDot> : states.includes("uploading") && <StatusDot tone="info">Uploading</StatusDot>}
                    <Button size="sm" icon="trash" onClick={() => removeJob(job.id)}>Remove</Button>
                  </>
                )}>
                <div className="crop-pair">
                  <div>
                    <div className="crop-source">
                      <img src={job.objectUrl} alt={job.filename} draggable={false} />
                      <i style={{ left: `${job.splitX * 100}%` }} className="is-v" />
                      <i style={{ top: `${job.splitY * 100}%` }} className="is-h" />
                      <span onPointerDown={onHandlePointerDown(job)} style={{ left: `${job.splitX * 100}%`, top: `${job.splitY * 100}%` }} title="Drag to adjust the split" />
                    </div>
                    <p className="ui-small ui-muted" style={{ marginTop: 6 }}>Drag the dot if the grid isn't split in the middle.</p>
                  </div>
                  <div className="crop-quads">
                    {job.quads.map((q, i) => <figure key={q.key}><img src={q.dataUrl} alt={`${job.filename}, ${q.label}`} /><figcaption>{start + i}</figcaption></figure>)}
                  </div>
                </div>
              </Card>
            );
          })}
        </>
      )}

      {pickerOpen && (
        <ParentPickerDialog
          productName={productName}
          busy={preparing}
          error={pickerError}
          onCancel={() => { setPickerOpen(false); setPickerError(""); }}
          onDownloadOnly={downloadOnly}
          onConfirm={confirmParent}
 />
      )}
      {catalogFor && !tray?.active && !pickerOpen && (
        <MeeshoCategoryDialog
          photos={catalogFor.ids.length}
          busy={catalogBusy}
          error={catalogError}
          onCancel={() => { setCatalogFor(null); setCatalogError(""); }}
          onConfirm={startCatalog}
 />
      )}
    </Stack>
  );
}
