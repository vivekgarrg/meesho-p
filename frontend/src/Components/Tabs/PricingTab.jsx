import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Badge, BarList, Button, C, Card, Checkbox, Code, Columns, Count, EmptyState, Field, FieldGrid, FileButton, FilterChips, Icon,
  IconButton, Input, Loading, Meter, Modal, PageHeader, SearchInput, SectionTitle, Segmented, Select, SplitBar, Stack, Stat, StatGrid, Tabs,
  Thumb, Toolbar, confirm, dayLabel, fmt, num, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";
import useSWR, { mutate as globalMutate } from "swr";
import { PriceTicketDialog } from "./MeeshoPriceTicket";
import { useBusiness } from "../../contexts/BusinessContext";
import { useSearchParams } from "react-router-dom";
import { ParentImageInput, emptyImage, imageFields, imageProblem, uploadParentImage } from "../shared/ParentImagePicker";
import { GST_SLABS } from "../shared/ParentPicker";
import { UPLOADABLE_TYPES, rejectReason, uploadListingImages } from "../../lib/listingImageUpload";
import "./pricing.css";

// ── helpers ───────────────────────────────────────────────────────────────────
const calcFinal = (ip, tax, pkg) => {
  const i = parseFloat(ip) || 0, t = parseFloat(tax) || 0, p = parseFloat(pkg) || 0;
  return i + i * t / 100 + p;
};

/** Compact money for dense metric strips: ₹2.2L / ₹89.0k / ₹940. */
const fmtCompact = n => {
  const v = Number(n) || 0;
  if (v >= 10000000) return `₹${(v / 10000000).toFixed(1)}Cr`;
  if (v >= 100000) return `₹${(v / 100000).toFixed(1)}L`;
  if (v >= 1000) return `₹${(v / 1000).toFixed(1)}k`;
  return `₹${Math.round(v)}`;
};

/** "3 days ago", "2 months ago" — a sold-recency read that needs no mental arithmetic. */
const fmtAgo = iso => {
  if (!iso) return null;
  const days = Math.floor((Date.now() - new Date(`${iso}T00:00:00`).getTime()) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  if (days < 365) return days < 60 ? "a month ago" : `${Math.floor(days / 30)} months ago`;
  return days < 730 ? "a year ago" : `${Math.floor(days / 365)} years ago`;
};

function nameSuggestions(parentId, skus) {
  const words = parentId.toLowerCase().split(/[_\-\s]+/).filter(w => w.length > 2);
  return [...skus].sort((a, b) => {
    const am = words.some(w => a.sku_id.toLowerCase().includes(w));
    const bm = words.some(w => b.sku_id.toLowerCase().includes(w));
    return bm - am;
  });
}

// ── SWR data layer ──────────────────────────────────────────────────────────
// Every read on this page goes through useSWR instead of manual
// fetch+useState+useEffect — a write still does a plain fetch (SWR is a
// cache for reads, not a mutation API), then calls invalidatePricing()
// below so every hook reading affected data refreshes itself. That cache is
// also why onRefresh-style prop-threading is gone: any component can call
// invalidatePricing() directly and every subscriber updates, here or not.
const parentsKey = (search) => {
  const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
  return `${API}/parent-prices/${q}`;
};
const unlinkedKey = (showHidden) => `${API}/final-prices/unlinked/${showHidden ? "?opted_out=1" : ""}`;
const masterItemsKey = () => `${API}/master-items/`;
const missingKey = () => `${API}/final-prices/unpriced/`;
const salesKey = () => `${API}/parent-prices/sales/`;

// A reasonably "live" feel without a websocket: poll the lists that change
// from outside this tab too (a teammate's edit, the cross-business sync
// after a linked business's price moves, the master-item cascade) — plus
// revalidateOnFocus/Reconnect from the app-wide SWRConfig catches the rest
// the moment you switch back to this tab.
const LIVE = { refreshInterval: 20000 };

/**
 * Broad invalidation after any write — the same "just refresh everything"
 * shape the page always used, now scoped to SWR's cache instead of
 * re-fetching blindly. Broad on purpose: a master-item price change or a
 * cross-business sync can move OTHER parents' prices too, not just the one
 * just edited, and every open card's own children/history/components/
 * suggestions all live under the parent-prices/<id>/ prefix, so one filter
 * catches them all. Revalidating a key nothing is currently subscribed to
 * is a no-op in SWR, so this is cheap even when little is actually mounted.
 */
function invalidatePricing() {
  globalMutate((key) => typeof key === "string" && key.startsWith(`${API}/parent-prices`));
  globalMutate((key) => typeof key === "string" && key.startsWith(`${API}/final-prices`));
  globalMutate((key) => typeof key === "string" && key.startsWith(`${API}/master-items`));
}

const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const notify = (type, text) => toast(text, type === "ok" ? "good" : "bad");

/** Save a file the server built. */
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

// ── the three numbers every price is made of ─────────────────────────────────
const PRICE_FIELDS = [["item_price", "Item price (₹)"], ["tax_percent", "Tax %"], ["packaging_cost", "Packaging (₹)"]];

function PriceFields({ form, onChange, locked, children }) {
  return (
    <FieldGrid min={130}>
      {children}
      {PRICE_FIELDS.map(([key, label]) => (
        <Field key={key} label={label} required={key === "item_price"} hint={locked === key ? "From its bill of materials" : undefined}>
          <Input type="number" inputMode="decimal" step="0.01" value={form[key] ?? ""} disabled={locked === key} onChange={(e) => onChange({ [key]: e.target.value })} />
        </Field>
      ))}
    </FieldGrid>
  );
}

/** Every dialog here: what the price comes to on the left, cancel and the action on the right. */
const Dialog = ({ title, desc, size, onClose, action, onAction, busy, disabled, danger, price, err, children }) => (
  <Modal open onClose={onClose} busy={busy} title={title} desc={desc} size={size} footer={(
    <>
      {price !== undefined && <span className="pr-final">Final price <b>{price}</b></span>}
      <Button onClick={onClose} disabled={busy}>{action ? "Cancel" : "Close"}</Button>
      {action && <Button variant={danger ? "dangerSolid" : "primary"} loading={busy} disabled={disabled} onClick={onAction}>{action}</Button>}
    </>
  )}>
    <Stack gap={14}>{children}{err && <Alert tone="bad">{err}</Alert>}</Stack>
  </Modal>
);

// ── a new dated price ────────────────────────────────────────────────────────
function AddHistoryForm({ parentId, onSaved, onCancel }) {
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ effective_from: today, item_price: "", tax_percent: "0", packaging_cost: "0", notes: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const preview = calcFinal(form.item_price, form.tax_percent, form.packaging_cost);

  const save = async () => {
    if (!form.item_price || parseFloat(form.item_price) <= 0) return setErr("Item price required.");
    if (!form.effective_from) return setErr("Effective date required.");
    setSaving(true); setErr(null);
    const res = await fetch(`${API}/parent-prices/${encodeURIComponent(parentId)}/price-history/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, final_price: preview.toFixed(2) }),
    });
    setSaving(false);
    if (res.ok) onSaved();
    else { const e = await res.json(); setErr(Object.values(e).flat().join(" ")); }
  };

  return (
    <Dialog title="Add a price" desc={`${parentId}. Orders placed from this date are costed at the new price.`} size="lg" onClose={onCancel} action="Save price" onAction={save} busy={saving} price={fmt(preview)} err={err}>
      <PriceFields form={form} onChange={(v) => setForm((f) => ({ ...f, ...v }))}>
        <Field label="From" required><Input type="date" value={form.effective_from} onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))} /></Field>
      </PriceFields>
      <Field label="Notes" optional><Input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} /></Field>
    </Dialog>
  );
}

// ── a new SKU under a parent ─────────────────────────────────────────────────
function CreateChildForm({ parentId, parentPrice, onSaved, onCancel }) {
  const [form, setForm] = useState({ sku_id: "", item_price: String(parentPrice?.item_price || ""), tax_percent: String(parentPrice?.tax_percent || "0"), packaging_cost: String(parentPrice?.packaging_cost || "0") });
  const [saving, setSaving] = useState(false); const [err, setErr] = useState(null);
  const preview = calcFinal(form.item_price, form.tax_percent, form.packaging_cost);

  const save = async () => {
    if (!form.sku_id.trim()) return setErr("Enter the SKU id.");
    if (parseFloat(form.item_price) <= 0) return setErr("Enter the item price.");
    setSaving(true); setErr(null);
    const res = await fetch(`${API}/final-prices/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...form, parent: parentId, final_price: preview.toFixed(2) }),
    });
    setSaving(false);
    if (res.ok) onSaved();
    else { const e = await res.json(); setErr(Object.values(e).flat().join(" ")); }
  };

  return (
    <Dialog title="New SKU" desc={`Created under ${parentId}.`} size="lg" onClose={onCancel} action="Create SKU" onAction={save} busy={saving} price={fmt(preview)} err={err}>
      <Field label="SKU id" required><Input value={form.sku_id} onChange={(e) => setForm((f) => ({ ...f, sku_id: e.target.value }))} placeholder="e.g. BOTTLE-RED-S" mono autoFocus /></Field>
      <PriceFields form={form} onChange={(v) => setForm((f) => ({ ...f, ...v }))} />
    </Dialog>
  );
}

// ── an opened parent: its SKUs, its prices, and everything done to it ───────
function ParentDetail({ parent, start, onLink, unlinked = [], onOptOut, masterItems = [] }) {
  const [panel, setPanel] = useState(null); // null | "history" | "link" | "create" | "edit" | "sheet" | "stock" | "photos" | "rename" | "bom" | "merge"
  // Seeded from the parent, and re-seeded every time the Edit panel is opened
  // (see `toggle` below). Seeding only at mount meant a card that had been on
  // screen while its price moved — a master-list cascade, a price-history
  // entry, a teammate's edit, the 20s poll — still showed the price from
  // first render, and Save wrote that stale number straight back, silently
  // undoing the newer one. `?? ""` rather than `|| ""` so a genuine 0 shows
  // as 0 instead of blank.
  const formFromParent = useCallback(() => ({
    item_price: parent.item_price != null ? String(parent.item_price) : "",
    tax_percent: parent.tax_percent != null ? String(parent.tax_percent) : "0",
    packaging_cost: parent.packaging_cost != null ? String(parent.packaging_cost) : "0",
    image_url: parent.image_url || "",
  }), [parent.item_price, parent.tax_percent, parent.packaging_cost, parent.image_url]);
  const [editForm, setEditForm] = useState(formFromParent);
  const [renameValue, setRenameValue] = useState(parent.item_id);
  const [savingEdit, setSavingEdit] = useState(false);
  const [renameErr, setRenameErr] = useState("");
  const [renaming, setRenaming] = useState(false);

  const idPath = encodeURIComponent(parent.item_id);

  // Children + history load once the row is open; suggestions and the bill
  // of materials load only once their own panel is opened. Each is its own
  // SWR key (conditional — null disables the hook, same idiom as the old
  // "fetch only if X" gates), so opening/closing panels is instant on a
  // second visit and a write anywhere re-validates automatically via
  // invalidatePricing() rather than a manually threaded refresh callback.
  const { data: childrenData, isLoading: childrenLoading } = useSWR(
    `${API}/parent-prices/${idPath}/children/`
  );
  const { data: historyData, isLoading: historyLoading } = useSWR(
    `${API}/parent-prices/${idPath}/price-history/`
  );
  // The price panel: this product in every business of yours, with Meesho's ids and price beside our cost.
  const everywhereKey = panel === "sheet" ? `${API}/parent-prices/${idPath}/everywhere/` : null;
  const { data: everywhere, mutate: reloadEverywhere } = useSWR(everywhereKey);
  const { data: suggestData, isLoading: suggestLoading } = useSWR(
    panel === "link" ? `${API}/parent-prices/${idPath}/suggestions/` : null
  );
  const { data: componentsData } = useSWR(
    panel === "bom" ? `${API}/parent-prices/${idPath}/components/` : null
  );
  // Photos uploaded from the Quadrant Cropper for this parent.
  const { data: photosData, isLoading: photosLoading } = useSWR(
    panel === "photos" ? `${API}/listing-images/?parent_id=${idPath}` : null
  );
  const photos = photosData?.results ?? null;
  const photoCount = photos ? photos.length : (parent.listing_image_count ?? 0);

  // "Upload photos" straight into this parent: they land in a folder named
  // after the parent SKU (<parent>/<parent>-<number>.jpg) and are linked to
  // it — no cropper detour for photos that are already ready. Only offered
  // when the server says storage is set up; otherwise the panel says why.
  const { data: storageConfig } = useSWR(panel === "photos" ? `${API}/listing-images/config/` : null);
  const [photoUpload, setPhotoUpload] = useState(null); // { active, done, total } | { result }
  // The picture can also be a pasted link (e.g. a Meesho catalog image) instead of an upload.
  const [photoLink, setPhotoLink] = useState(parent.image_url || "");
  const [savingLink, setSavingLink] = useState(false);
  useEffect(() => { setPhotoLink(parent.image_url || ""); }, [parent.image_url]);
  const saveImageLink = async () => {
    const url = photoLink.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) { notify("err", "The image link must start with http:// or https://."); return; }
    setSavingLink(true);
    try {
      const res = await fetch(`${API}/parent-prices/${idPath}/`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image_url: url }),
      });
      if (res.ok) { notify("ok", "Image link saved."); invalidatePricing(); }
      else { const e = await res.json().catch(() => ({})); notify("err", e.image_url?.[0] || e.detail || e.error || `Could not save (${res.status}).`); }
    } catch { notify("err", "Couldn't save. Check your connection."); }
    finally { setSavingLink(false); }
  };

  // Closing the tab mid-upload kills it; the browser's own prompt is the only
  // warning that survives a close.
  useEffect(() => {
    if (!photoUpload?.active) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [photoUpload?.active]);

  const uploadPhotos = async (fileList) => {
    const chosen = Array.from(fileList || []);
    if (!chosen.length) return;
    const rejected = chosen.map(rejectReason).filter(Boolean);
    const usable = chosen.filter((f) => !rejectReason(f));
    if (!usable.length) {
      setPhotoUpload({ result: { ok: false, error: rejected.join("; ") } });
      return;
    }
    setPhotoUpload({ active: true, done: 0, total: usable.length });
    const result = await uploadListingImages({
      files: usable.map((f) => ({ blob: f, mime: f.type })),
      parentId: parent.item_id,
      productName: parent.item_id,     // folder + file names follow the parent SKU
      onProgress: ({ done, total }) => setPhotoUpload((st) => ({ ...st, done, total })),
    });
    setPhotoUpload({ result: { ...result, rejected } });
    globalMutate(`${API}/listing-images/?parent_id=${idPath}`);
    invalidatePricing();   // photo count, and the parent's picture if it had none
  };

  const [photosZipBusy, setPhotosZipBusy] = useState(false);

  /** Every uploaded photo of this parent, zipped — "download the SKU image folder". */
  const downloadPhotosZip = async () => {
    setPhotosZipBusy(true);
    try {
      const res = await fetch(`${API}/listing-images/download/?parent_id=${idPath}`);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        notify("err", d.error || "Couldn't build the zip.");
        return;
      }
      const blob = await res.blob();
      saveBlob(blob, `${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.zip`);
    } catch { notify("err", "Couldn't build the zip."); }
    finally { setPhotosZipBusy(false); }
  };

  const children = childrenData?.results ?? null;
  const histories = historyData ? (Array.isArray(historyData) ? historyData : historyData.results || []) : null;
  const suggestions = suggestData?.results ?? null;
  const components = componentsData?.results ?? null;

  const [sheetPick, setSheetPick] = useState({});   // sku_id -> true
  const [sheetPrice, setSheetPrice] = useState({ msp: "", wdrp: "", mrp: "" });
  const [sheetBusy, setSheetBusy] = useState(false);
  // Stock panel: same shape as the price sheet above it — tick the SKUs, say
  // what the stock should become, download Meesho's own upload format.
  const [stockPick, setStockPick] = useState({});   // sku_id -> true
  const [stockMode, setStockMode] = useState("zero"); // "zero" | "qty"
  const [stockQty, setStockQty] = useState("");
  const [stockBusy, setStockBusy] = useState(false);
  const [addMasterId, setAddMasterId] = useState("");
  const [addQty, setAddQty] = useState("1");
  const [bomBusy, setBomBusy] = useState(false);
  // Inline "create a master item without leaving this page" — the picker
  // only ever offers items that already exist, which sends you to a
  // different tab the moment the one you need isn't on the list yet.
  const [showNewMaster, setShowNewMaster] = useState(false);
  const [newMaster, setNewMaster] = useState({ name: "", unit_price: "", image_url: "" });
  const [newMasterBusy, setNewMasterBusy] = useState(false);

  // Counts come from the list payload, so they are right before anything is
  // fetched; once loaded the fetched rows are the truth.
  const childCount    = children ? children.length : (parent.sku_count ?? 0);
  const hasComponents = (components ? components.length : (parent.component_count ?? 0)) > 0;

  const close = () => setPanel(null);
  const show = (p) => {
    // The Edit panel always starts from the price as it is right now, not as
    // it was when this row was opened.
    if (p === "edit") setEditForm(formFromParent());
    if (p === "rename") { setRenameValue(parent.item_id); setRenameErr(""); }
    if (p === "sheet") setSheetPick({});
    setPanel(p);
  };
  // "Add price" on the row itself opens it straight at that dialog.
  useEffect(() => { if (start?.panel) setPanel(start.panel); }, [start]);
  // The stock sheet starts with every SKU Meesho knows about ticked: taking a
  // product off sale almost always means all of them.
  const kidsLoaded = !!childrenData;
  useEffect(() => {
    if (panel === "stock" && kidsLoaded) setStockPick(Object.fromEntries(children.filter((ch) => ch.meesho?.length).map((ch) => [ch.sku_id, true])));
  }, [panel, kidsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const deleteHistory = async pk => {
    if (!(await confirm({ title: "Remove this price?", action: "Remove", danger: true }))) return;
    const r = await fetch(`${API}/parent-prices/${idPath}/price-history/${pk}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", "Price removed."); invalidatePricing(); }
  };

  /** Link straight from a suggestion, without leaving the card. */
  const acceptSuggestion = async skuId => {
    await onLink(skuId, parent.item_id);
  };

  /**
   * Build the Meesho price sheet for the ticked SKUs and download it.
   *
   * Sent as a POST because the prices are per SKU; the response is the xlsx
   * itself, so it is read as a blob rather than JSON.
   */
  // Send to Meesho / download: per business, each with its own Meesho ids. Picks are "businessId|sku".
  const [ticketFor, setTicketFor] = useState(null);     // {business: {id, name}, rows}
  const [syncing, setSyncing] = useState(false);
  const rowsFor = (b) => b.rows
    .filter((r) => sheetPick[`${b.business_id}|${r.sku_id}`] && r.meesho.length)
    .map((r) => ({ sku_id: r.sku_id, msp: sheetPrice.msp, wdrp: sheetPrice.wdrp || undefined, mrp: sheetPrice.mrp || undefined }));
  const readyFor = (b) => {
    const rows = rowsFor(b);
    if (!rows.length) { notify("err", `Tick at least one of ${b.business_name}'s SKUs that Meesho lists.`); return null; }
    if (!String(sheetPrice.msp).trim()) { notify("err", "Enter the new selling price."); return null; }
    return rows;
  };
  const openTicket = (b) => {
    const rows = readyFor(b);
    if (rows) setTicketFor({ business: { id: b.business_id, name: b.business_name }, rows });
  };
  const sendTicket = async (fields) => {
    const res = await fetch(`${API}/parent-prices/${idPath}/price-ticket/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...fields, target_business: ticketFor.business.id, rows: ticketFor.rows }),
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  };
  const downloadSheet = async (b) => {
    const rows = readyFor(b);
    if (!rows) return;
    setSheetBusy(true);
    try {
      const res = await fetch(`${API}/parent-prices/${idPath}/price-sheet/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows, target_business: b.business_id }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        notify("err", d.error || "Couldn't build the sheet.");
        return;
      }
      const written = res.headers.get("X-Rows-Written");
      const skipped = Number(res.headers.get("X-Rows-Skipped") || 0);
      const blob = await res.blob();
      saveBlob(blob, `msp_${b.business_name.replace(/[^A-Za-z0-9]+/g, "_")}_${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`);
      notify("ok", `${b.business_name}'s sheet is ready: ${plural(Number(written) || 0, "row")}` + (skipped ? `, ${skipped} skipped.` : "."));
    } catch { notify("err", "Couldn't build the sheet."); }
    finally { setSheetBusy(false); }
  };
  // Read every business's Meesho inventory again (ids, prices, stock), then show it.
  const syncMeesho = async () => {
    setSyncing(true);
    try {
      const res = await fetch(`${API}/parent-prices/${idPath}/everywhere/sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { notify("err", d.error || "Couldn't start the sync."); return; }
      notify("ok", "Reading Meesho's inventory. Prices and ids update in a minute or two.");
      for (let i = 0; i < 36; i++) {
        // eslint-disable-next-line no-await-in-loop
        await new Promise((ok) => setTimeout(ok, 5000));
        // eslint-disable-next-line no-await-in-loop
        const fresh = await reloadEverywhere();
        if (fresh && !fresh.businesses.some((b) => b.syncing)) break;
      }
    } finally { setSyncing(false); }
  };

  /**
   * Build Meesho's bulk inventory sheet for the ticked SKUs under this parent.
   *
   * The reason this lives on the parent and not per SKU: taking a product off
   * sale means every SKU under it, across every variation Meesho lists each one
   * under — a dozen lines of catalog/product/variation ids that are slow and
   * error-prone to assemble by hand. Stock 0 is the "stop selling now" case.
   */
  const downloadStockSheet = async () => {
    const skuIds = (children || [])
      .filter((ch) => stockPick[ch.sku_id] && ch.meesho?.length)
      .map((ch) => ch.sku_id);
    if (!skuIds.length) { notify("err", "Tick at least one SKU that has a Meesho catalog row."); return; }
    if (stockMode === "qty" && !String(stockQty).trim()) { notify("err", "Enter the stock quantity."); return; }
    const stockCount = stockMode === "zero" ? 0 : stockQty;

    setStockBusy(true);
    try {
      const res = await fetch(`${API}/meesho-inventory/stock-sheet/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku_ids: skuIds, parent_id: parent.item_id, stock_count: stockCount }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        notify("err", d.error || d.detail || `Couldn't build the sheet (${res.status}).`);
        return;
      }
      const written = res.headers.get("X-Rows-Written");
      const skus = res.headers.get("X-Skus-Written");
      const missing = Number(res.headers.get("X-Skus-Missing") || 0);
      const blob = await res.blob();
      saveBlob(blob, `${Number(stockCount) === 0 ? "stop" : `stock${stockCount}`}_${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`);
      notify("ok", `The sheet is ready: ${plural(Number(written) || 0, "line")} for ${plural(Number(skus) || 0, "SKU")}`
        + (missing ? `, ${missing} left out (not in Meesho inventory).` : "."));
    } catch { notify("err", "Couldn't build the sheet."); }
    finally { setStockBusy(false); }
  };

  /** "Not this one" — take the SKU out of the linking flows for good. */
  const rejectSuggestion = async skuId => { await onOptOut?.(skuId, true); };

  // ── Bill of materials (meesho_app/master_pricing.py) ────────────────────
  const addComponent = async () => {
    if (!addMasterId) return;
    const master = masterItems.find(m => String(m.id) === String(addMasterId));
    if (!master) return;
    setBomBusy(true);
    try {
      const r = await fetch(`${API}/parent-prices/${idPath}/components/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ master_item_name: master.name, quantity: addQty || "1" }),
      });
      if (r.ok) {
        notify("ok", `${master.name} added.`);
        setAddMasterId(""); setAddQty("1");
        invalidatePricing();
      } else {
        const e = await r.json().catch(() => ({}));
        notify("err", e.master_item_name?.[0] || "Couldn't add that item.");
      }
    } finally { setBomBusy(false); }
  };

  /** Create a brand-new master item without leaving the Pricing page, then
   * select it straight away so it's one click from being added as an
   * ingredient — the whole point of this shortcut is skipping the tab
   * switch to Master Pricing and back. */
  const createMasterItem = async () => {
    if (!newMaster.name.trim()) return;
    setNewMasterBusy(true);
    try {
      const r = await fetch(`${API}/master-items/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newMaster.name.trim(), unit_price: newMaster.unit_price || null,
          image_url: newMaster.image_url.trim(),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        notify("ok", `"${d.name}" added to the master list.`);
        setAddMasterId(String(d.id));
        setNewMaster({ name: "", unit_price: "", image_url: "" });
        setShowNewMaster(false);
        invalidatePricing();
      } else {
        notify("err", d.name?.[0] || d.unit_price?.[0] || "Couldn't create that item.");
      }
    } finally { setNewMasterBusy(false); }
  };

  const updateComponentQty = async (compId, qty) => {
    const r = await fetch(`${API}/parent-prices/${idPath}/components/${compId}/`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quantity: qty }),
    });
    if (r.ok) invalidatePricing();
  };

  const removeComponent = async (compId) => {
    const r = await fetch(`${API}/parent-prices/${idPath}/components/${compId}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", "Removed."); invalidatePricing(); }
  };

  const unlinkSku = async skuId => {
    if (!(await confirm({ title: `Unlink ${skuId}?`, body: `It stays in your SKUs, without a parent.`, action: "Unlink", danger: true }))) return;
    const r = await fetch(`${API}/final-prices/${encodeURIComponent(skuId)}/`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parent: null }),
    });
    if (r.ok) { notify("ok", `${skuId} unlinked.`); invalidatePricing(); }
    else notify("err", "Unlink failed.");
  };

  const deleteParent = async () => {
    if (!(await confirm({ title: `Delete ${parent.item_id}?`, body: `Its ${plural(childCount, "SKU")} will have no parent.`, action: "Delete", danger: true }))) return;
    const r = await fetch(`${API}/parent-prices/${idPath}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", `${parent.item_id} deleted.`); invalidatePricing(); }
    else notify("err", "Delete failed.");
  };

  const saveEdit = async () => {
    // A parent built from the master list has its item_price owned by that
    // recipe (see the Bill of Materials panel) — the backend puts it straight
    // back even if this request sends one, so there's nothing to compute here
    // for that case; this field is disabled in that state anyway (below).
    if (savingEdit) return;
    setSavingEdit(true);
    try {
      const preview = calcFinal(editForm.item_price, editForm.tax_percent, editForm.packaging_cost);
      const r = await fetch(`${API}/parent-prices/${idPath}/`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...editForm, image_url: editForm.image_url.trim(), final_price: preview.toFixed(2) }),
      });
      const e = await r.json().catch(() => ({}));
      if (r.ok) {
        notify("ok", childCount
          ? `Price updated, for its ${plural(childCount, "SKU")} too.`
          : "Price updated.");
        setPanel(null);
        invalidatePricing();
      } else {
        // Surface what the server actually said — a silent "Update failed."
        // on a validation error or a permission denial is indistinguishable
        // from the button not working at all.
        notify("err", e.item_id?.[0] || e.item_price?.[0] || e.image_url?.[0]
          || e.detail || e.error || `Update failed (${r.status}).`);
      }
    } catch {
      notify("err", "Update failed. Check your connection.");
    } finally { setSavingEdit(false); }
  };

  const saveRename = async () => {
    const next = renameValue.trim();
    if (!next) { setRenameErr("Enter a name."); return; }
    if (next === parent.item_id) { setPanel(null); return; }
    setRenaming(true); setRenameErr("");
    try {
      const r = await fetch(`${API}/parent-prices/${idPath}/`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ item_id: next }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        notify("ok", `Renamed to "${next}".`);
        setPanel(null);
        invalidatePricing();
      } else {
        // Most likely the unique_together(business, item_id) constraint —
        // surface whatever the server actually said rather than a generic message.
        setRenameErr(d.item_id?.[0] || d.error || d.detail || "Couldn't rename it. That name may already be in use.");
      }
    } catch {
      setRenameErr("Couldn't rename it. Check your connection.");
    } finally {
      setRenaming(false);
    }
  };

  const latest = histories && histories.length ? histories[histories.length - 1] : null;
  const newest = [...(histories || [])].reverse();

  return (
    <Stack gap={16}>
      <div className="ui-actions ui-actions--between">
        <div className="ui-actions">
          <Button size="sm" icon="add" onClick={() => show("history")}>Add price</Button>
          <Button size="sm" icon="edit" onClick={() => show("edit")}>Edit price</Button>
          <Button size="sm" icon="layers" onClick={() => show("bom")}>Bill of materials</Button>
          <Button size="sm" icon="link" onClick={() => show("link")}>Link SKUs</Button>
          <Button size="sm" icon="add" onClick={() => show("create")}>New SKU</Button>
          <Button size="sm" icon="image" onClick={() => show("photos")}>Photos{photoCount ? ` (${photoCount})` : ""}</Button>
          <Button size="sm" icon="rupee" onClick={() => show("sheet")}>Change Meesho price</Button>
          <Button size="sm" icon="inventory" onClick={() => show("stock")}>Stock sheet</Button>
        </div>
        <div className="ui-actions">
          <Button size="sm" variant="quiet" onClick={() => show("rename")}>Rename</Button>
          <Button size="sm" variant="quiet" onClick={() => show("merge")} title="Two parents of the same product? Move all of this one's SKUs into the other.">Merge</Button>
          <IconButton size="sm" icon="trash" label={`Delete ${parent.item_id}`} onClick={deleteParent} />
        </div>
      </div>

      <div className="ui-halves">
        <Card pad={false} title={<>SKUs <Count>{childCount}</Count></>}>
          {childrenLoading && children === null ? <Loading /> : (
            <Columns dense rows={children || []} rowKey={(ch) => ch.id ?? ch.sku_id} maxHeight={420} empty="No SKUs yet. Press Link SKUs or New SKU." cols={[
              { label: "SKU id", render: (ch) => <Code wrap>{ch.sku_id}</Code> },
              { label: "Sold", num: true, strong: true, render: (ch) => num(ch.units_sold || 0) },
              { label: "Orders", num: true, muted: true, render: (ch) => num(ch.order_count || 0) },
              // A SKU can carry its own price; the parent's is what it has until then.
              { label: "Final price", num: true, strong: true, render: (ch) => <span title={`Item ${fmt(ch.item_price ?? parent.item_price)}, tax ${ch.tax_percent ?? parent.tax_percent ?? 0}%`}>{fmt(ch.final_price ?? parent.final_price)}<small className="pr-of">{fmt(ch.item_price ?? parent.item_price)} + {ch.tax_percent ?? parent.tax_percent ?? 0}% tax</small></span> },
              { label: "", num: true, width: 48, render: (ch) => <IconButton size="sm" icon="close" label={`Unlink ${ch.sku_id}`} onClick={() => unlinkSku(ch.sku_id)} /> },
            ]} />
          )}
        </Card>
        <Card pad={false} title="Price history">
          {historyLoading && histories === null ? <Loading /> : newest.length === 0 ? (
            <EmptyState compact icon="history" title="No price history">Add a dated price to have each order costed at the price of its day.</EmptyState>
          ) : (
            <Columns dense rows={newest} rowKey={(h) => h.id} maxHeight={420} cols={[
              { label: "From", nowrap: true, render: (h) => <>{dayLabel(h.effective_from)} {h === latest && <Badge tone="good">Current</Badge>}{h.notes && <div className="ui-small ui-muted">{h.notes}</div>}</> },
              { label: "Final price", num: true, strong: true, render: (h) => fmt(h.final_price) },
              { label: "Change", num: true, render: (h) => { const before = newest[newest.indexOf(h) + 1]; const by = before ? (h.final_price || 0) - (before.final_price || 0) : 0;
                return by ? <span className={`ui-delta ${by > 0 ? "ui-bad" : "ui-good"}`}><Icon name={by > 0 ? "up" : "down"} size={16} />{fmt(Math.abs(by))}</span> : "—"; } },
              { label: "", num: true, width: 48, render: (h) => <IconButton size="sm" icon="trash" label="Remove this price" onClick={() => deleteHistory(h.id)} /> },
            ]} />
          )}
        </Card>
      </div>

      {panel === "merge" && <MergeDialog parent={parent} onClose={close} onDone={() => { close(); invalidatePricing(); }} />}
      {panel === "history" && <AddHistoryForm parentId={parent.item_id} onCancel={close} onSaved={() => { close(); invalidatePricing(); notify("ok", "Price added."); }} />}
      {panel === "create" && <CreateChildForm parentId={parent.item_id} parentPrice={parent} onCancel={close} onSaved={() => { close(); invalidatePricing(); notify("ok", "SKU created."); }} />}
      {panel === "rename" && (
        <Dialog title="Rename parent" desc="Its SKUs stay linked. Past exports and logs keep the old name." onClose={close} action="Save" onAction={saveRename} busy={renaming} err={renameErr}>
          <Field label="Parent id" required><Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} mono autoFocus onKeyDown={(e) => { if (e.key === "Enter") saveRename(); }} /></Field>
        </Dialog>
      )}
      {panel === "link" && (
        <Dialog title={`Link SKUs to ${parent.item_id}`} desc="Search the SKUs without a parent, or take a suggestion. Hide a suggestion that will never have a parent." size="lg" onClose={close}>
          <LinkSearch parentId={parent.item_id} unlinked={unlinked} onSelect={acceptSuggestion} />
          <section>
            <SectionTitle small>Suggestions</SectionTitle>
            {suggestLoading && suggestions === null ? <Loading /> : (
              <div className="ui-frame">
                <Columns dense rows={suggestions || []} rowKey={(sg) => sg.sku_id} empty="Nothing without a parent looks like it belongs here." cols={[
                  { label: "SKU id", render: (sg) => <><Code wrap>{sg.sku_id}</Code>{sg.matched?.length > 0 && <div className="ui-small ui-muted">Shares {sg.matched.join(", ")}</div>}</> },
                  { label: "Match", num: true, render: (sg) => `${Math.round(sg.score * 100)}%` },
                  { label: "Orders", num: true, muted: true, render: (sg) => num(sg.order_count || 0) },
                  { label: "", num: true, nowrap: true, render: (sg) => (
                    <span className="pr-row-actions"><Button size="sm" variant="soft" onClick={() => acceptSuggestion(sg.sku_id)}>Link</Button><Button size="sm" variant="quiet" onClick={() => rejectSuggestion(sg.sku_id)} title="Never offer this SKU for linking">Hide</Button></span>
                  ) },
                ]} />
              </div>
            )}
          </section>
        </Dialog>
      )}
      {panel === "edit" && (
        <Dialog title="Edit price" size="lg" onClose={close} action="Save" onAction={saveEdit} busy={savingEdit} price={fmt(calcFinal(editForm.item_price, editForm.tax_percent, editForm.packaging_cost))}
          desc={`${parent.item_id}. For orders placed from today, ${new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long" })}. Earlier orders keep the price they were sold at.`}>
          <PriceFields form={editForm} onChange={(v) => setEditForm((f) => ({ ...f, ...v }))} locked={hasComponents ? "item_price" : undefined} />
          <p className="ui-small ui-muted">
            To start a price on another date, <Button variant="link" onClick={() => show("history")}>add a price</Button> instead.
            {hasComponents && <> The item price comes from the <Button variant="link" onClick={() => show("bom")}>bill of materials</Button>, so change the items there.</>}
          </p>
          <Field label="Photo" optional hint="The image's address from the product's Meesho listing. Only the link is kept.">
            <div className="pr-photo-link"><Input value={editForm.image_url} onChange={(e) => setEditForm((f) => ({ ...f, image_url: e.target.value }))} placeholder="https://images.meesho.com/images/products/…" aria-label="Photo link" /><Thumb src={(editForm.image_url || "").trim()} size={40} /></div>
          </Field>
        </Dialog>
      )}
      {panel === "bom" && (
        <Dialog title="Bill of materials" size="lg" onClose={close} desc={`Build ${parent.item_id}'s price from items in Master pricing. When an item's price changes there, this one changes too.`}>
          {components === null ? <Loading /> : (
            <>
              <div className="ui-frame">
                <Columns dense rows={components} rowKey={(c) => c.id} empty="No items yet, so the price is the one you set by hand." cols={[
                  { label: "Item", render: (c) => <span className="ui-product"><Thumb src={c.master_item_image_url} size={28} />{c.master_item_name}</span> },
                  { label: "Unit price", num: true, render: (c) => (c.master_item_unit_price != null ? fmt(c.master_item_unit_price) : <span className="ui-muted">Not set</span>) },
                  { label: "Quantity", num: true, width: 110, render: (c) => <Input type="number" step="0.001" min="0" size="sm" defaultValue={c.quantity} aria-label={`Quantity of ${c.master_item_name}`} style={{ width: 80, textAlign: "right" }}
                    onBlur={(e) => { const v = e.target.value; if (v && Number(v) !== Number(c.quantity)) updateComponentQty(c.id, v); }} /> },
                  { label: "Comes to", num: true, strong: true, render: (c) => (c.line_total != null ? fmt(c.line_total) : "—") },
                  { label: "", num: true, width: 48, render: (c) => <IconButton size="sm" icon="trash" label={`Remove ${c.master_item_name}`} onClick={() => removeComponent(c.id)} /> },
                ]} />
              </div>
              {!showNewMaster ? (
                <div className="ui-actions">
                  {masterItems.length > 0 && (
                    <>
                      <Select aria-label="Item to add" value={addMasterId} onChange={(e) => setAddMasterId(e.target.value)} style={{ flex: "1 1 220px" }}>
                        <option value="">Choose an item</option>
                        {masterItems.filter((m) => !components.some((c) => c.master_item === m.id)).map((m) => <option key={m.id} value={m.id}>{m.name}{m.unit_price != null ? ` (${fmt(m.unit_price)})` : " (no price yet)"}</option>)}
                      </Select>
                      <Input type="number" step="0.001" min="0" aria-label="Quantity" placeholder="Qty" value={addQty} onChange={(e) => setAddQty(e.target.value)} style={{ width: 80 }} />
                      <Button variant="primary" icon="add" onClick={addComponent} disabled={!addMasterId} loading={bomBusy}>Add</Button>
                    </>
                  )}
                  <Button onClick={() => setShowNewMaster(true)}>{masterItems.length ? "Item not listed" : "Create your first item"}</Button>
                </div>
              ) : (
                <Card title="New item" desc="It's added to Master pricing too.">
                  <FieldGrid min={150}>
                    <Field label="Name" required><Input value={newMaster.name} onChange={(e) => setNewMaster((f) => ({ ...f, name: e.target.value }))} placeholder="e.g. Katori" onKeyDown={(e) => { if (e.key === "Enter") createMasterItem(); }} /></Field>
                    <Field label="Unit price (₹)"><Input type="number" step="0.01" value={newMaster.unit_price} onChange={(e) => setNewMaster((f) => ({ ...f, unit_price: e.target.value }))} /></Field>
                    <Field label="Photo link" optional><Input value={newMaster.image_url} onChange={(e) => setNewMaster((f) => ({ ...f, image_url: e.target.value }))} placeholder="https://" /></Field>
                  </FieldGrid>
                  <div className="ui-actions" style={{ marginTop: 14 }}><Button variant="primary" onClick={createMasterItem} disabled={!newMaster.name.trim()} loading={newMasterBusy}>Create item</Button><Button onClick={() => setShowNewMaster(false)}>Cancel</Button></div>
                </Card>
              )}
            </>
          )}
        </Dialog>
      )}
      {panel === "photos" && (
        <Dialog title={<>Photos {photos?.length > 0 && <Count>{photos.length}</Count>}</>} desc={parent.item_id} size="lg" onClose={close}>
          <Field label="Main picture" hint="Paste a link here, or upload photos below: the first one is used if there's no picture yet.">
            <div className="pr-photo-link">
              <Input value={photoLink} onChange={(e) => setPhotoLink(e.target.value)} placeholder="https://images.meesho.com/images/products/…" aria-label="Main picture link" onKeyDown={(e) => { if (e.key === "Enter") saveImageLink(); }} />
              <Thumb src={photoLink.trim()} size={40} />
              <Button onClick={saveImageLink} loading={savingLink} disabled={photoLink.trim() === (parent.image_url || "")}>Save link</Button>
            </div>
          </Field>
          <div className="ui-actions">
            {storageConfig?.enabled && <FileButton icon="upload" variant="primary" multiple accept={UPLOADABLE_TYPES.join(",")} onFiles={uploadPhotos} disabled={!!photoUpload?.active}>Upload photos</FileButton>}
            {photos?.length > 0 && (
              <>
                <Button icon="download" onClick={downloadPhotosZip} loading={photosZipBusy}>Download all</Button>
                <Button icon="copy" onClick={() => {
                  navigator.clipboard?.writeText(photos.map((ph) => ph.public_url).join("\n"))
                    .then(() => notify("ok", `${plural(photos.length, "link")} copied. Paste them into Bulk listing.`))
                    .catch(() => notify("err", "Couldn't copy: your browser blocked it."));
                }}>Copy all links</Button>
              </>
            )}
          </div>
          {storageConfig && !storageConfig.enabled && <Alert tone={storageConfig.problem ? "bad" : "info"}>{storageConfig.problem ? `Photo upload is set up but can't work: ${storageConfig.problem}` : "Photo upload isn't set up on this server yet, so photos can't be added here."}</Alert>}
          {photoUpload?.active && (
            <Alert tone="info" icon="upload" title={`Uploading ${photoUpload.done} of ${photoUpload.total}`}><Meter label="Upload progress" value={Math.max(6, photoUpload.total ? (photoUpload.done / photoUpload.total) * 100 : 0)} style={{ marginTop: 8 }} /></Alert>
          )}
          {photoUpload?.result && (() => {
            const r = photoUpload.result;
            const good = r.ok && !r.failed;
            return (
              <Alert tone={good ? "good" : "bad"} onClose={() => setPhotoUpload(null)}
                title={!r.ok ? "Nothing was uploaded" : <>{plural(r.linked, "photo")} saved in <Code>{r.folder}</Code>{r.failed > 0 && `, ${r.failed} failed`}</>}>
                {!r.ok ? r.error : <>{r.alreadyStored > 0 && `${r.alreadyStored} already stored, so reused. `}{r.failed > 0 && r.reason}</>}
                {r.rejected?.length > 0 && <p>Skipped: {r.rejected.join("; ")}</p>}
              </Alert>
            );
          })()}
          {photosLoading && photos === null ? <Loading /> : !photos?.length ? (
            <EmptyState compact icon="image" title="No photos yet">{storageConfig?.enabled ? "Upload them above, or crop" : "Crop"} this product's photos in the Quadrant cropper and choose this parent when you download.</EmptyState>
          ) : (
            <div className="pr-photos">
              {photos.map((ph) => (
                <a key={ph.id} href={ph.public_url} target="_blank" rel="noreferrer" title={ph.product_name || undefined}><Thumb src={ph.public_url} size="100%" alt={`Photo ${ph.image_no}`} /><span>{ph.image_no}</span></a>
              ))}
            </div>
          )}
        </Dialog>
      )}
      {panel === "sheet" && (
        <Dialog title="Change the price on Meesho" size="full" onClose={close}
          desc="This product in every business of yours: what Meesho sells each SKU for beside what it costs you. Tick SKUs, set the new price, then download each business's sheet or send it to its Meesho account.">
          <FieldGrid min={180}>
            {[["New selling price (₹)", "msp", true], ["Wrong or defective price (₹)", "wdrp"], ["MRP (₹)", "mrp"]].map(([label, key, req]) => (
              <Field label={label} key={key} required={req} optional={!req}><Input type="number" step="0.01" value={sheetPrice[key]} onChange={(e) => setSheetPrice((f) => ({ ...f, [key]: e.target.value }))} /></Field>
            ))}
          </FieldGrid>
          <Toolbar right={<Button size="sm" icon="refresh" onClick={syncMeesho} loading={syncing}>Read Meesho again</Button>}>
            <span className="ui-small ui-muted">{Object.values(sheetPick).filter(Boolean).length} ticked</span>
            {Object.values(sheetPick).some(Boolean) && <Button size="sm" variant="quiet" onClick={() => setSheetPick({})}>Clear</Button>}
          </Toolbar>
          {!everywhere ? <Loading /> : everywhere.businesses.length === 0 ? <EmptyState compact icon="business" title="No SKUs under this parent in any business yet" /> : everywhere.businesses.map((b) => {
            const listed = b.rows.filter((r) => r.meesho.length);
            const picked = listed.filter((r) => sheetPick[`${b.business_id}|${r.sku_id}`]).length;
            const msp = Number(sheetPrice.msp) || null;
            const gap = (price, cost) => (price != null && cost != null ? <span className={price - cost >= 0 ? "ui-good" : "ui-bad"}>{price - cost >= 0 ? "+" : "−"}₹{Math.abs(price - cost).toFixed(0)}</span> : "—");
            // One line for each variation Meesho has; the SKU itself is named on its first.
            const lines = b.rows.flatMap((r) => (r.meesho.length ? r.meesho.map((m, i) => ({ r, m, first: i === 0 })) : [{ r, m: null, first: true }]));
            return (
              <Card key={b.business_id} pad={false} title={b.business_name}
                desc={b.syncing ? "Reading Meesho now" : b.meesho_read_at ? `Meesho read ${new Date(b.meesho_read_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}` : "Meesho inventory not read yet"}
                actions={(
                  <>
                    {!b.has_parent && <Badge tone="warn">This parent isn't here</Badge>}
                    <Badge tone={b.connected ? "good" : "neutral"}>{b.connected ? "Meesho connected" : "Meesho not connected"}</Badge>
                    <Button size="sm" icon="download" onClick={() => downloadSheet(b)} disabled={sheetBusy || !picked}>Sheet ({picked})</Button>
                    <Button size="sm" variant="soft" icon="send" onClick={() => openTicket(b)} disabled={!picked || !b.connected} title={b.connected ? undefined : "Connect this business's Meesho account first"}>Send to Meesho</Button>
                  </>
                )}>
                <Toolbar inCard>
                  <Checkbox label="All listed SKUs" checked={listed.length > 0 && picked === listed.length} indeterminate={picked > 0 && picked < listed.length} disabled={!listed.length}
                    onChange={(on) => setSheetPick((p) => { const n = { ...p }; listed.forEach((r) => { n[`${b.business_id}|${r.sku_id}`] = on; }); return n; })} />
                </Toolbar>
                <Columns dense rows={lines} rowKey={(x) => `${x.r.sku_id}-${x.m?.product_id}-${x.m?.variation_id}`} minWidth={960} cols={[
                  { label: "", width: 44, render: ({ r, first }) => { const key = `${b.business_id}|${r.sku_id}`; return first && <Checkbox aria-label={`Change ${r.sku_id}`} disabled={!r.meesho.length} checked={!!sheetPick[key]} onChange={() => setSheetPick((p) => ({ ...p, [key]: !p[key] }))} />; } },
                  { label: "SKU id", render: ({ r, first }) => first && <><Code wrap>{r.sku_id}</Code>{!r.linked && <> <Badge tone="warn">Not under this parent here</Badge></>}</> },
                  { label: "Variation", render: ({ m }) => (m ? <>{m.variation}{m.archived && <> <Badge>Paused</Badge></>}<div className="ui-small ui-muted">Catalog {m.catalog_id}, product {m.product_id}, variation {m.variation_id ?? "—"}</div></> : <span className="ui-warn">Not in Meesho's inventory. Read Meesho again, or it isn't listed there.</span>) },
                  { label: "Stock", num: true, render: ({ m }) => (m ? m.inventory ?? "—" : "") },
                  { label: "Your cost", num: true, render: ({ r, first }) => first && (r.cost != null ? `₹${r.cost.toLocaleString("en-IN")}` : "—") },
                  { label: "On Meesho", num: true, strong: true, render: ({ m }) => m && (m.selling_price != null ? `₹${m.selling_price.toLocaleString("en-IN")}` : "—") },
                  { label: "Over cost", num: true, render: ({ r, m }) => m && gap(m.selling_price, r.cost) },
                  { label: "At the new price", num: true, render: ({ r, m }) => m && gap(msp, r.cost) },
                ]} />
              </Card>
            );
          })}
          <p className="ui-small ui-muted">"Over cost" is the selling price less your cost, before Meesho's commission and shipping, so the real margin is lower.</p>
          {ticketFor && <PriceTicketDialog base={API} what={`${parent.item_id} in ${ticketFor.business.name}`} rows={ticketFor.rows.length} lockBusiness={ticketFor.business} send={sendTicket} onClose={() => setTicketFor(null)} />}
        </Dialog>
      )}
      {panel === "stock" && (() => {
        const picked = (children || []).filter((ch) => stockPick[ch.sku_id] && ch.meesho?.length);
        const lines = picked.reduce((n, ch) => n + ch.meesho.length, 0);
        const zero = stockMode === "zero";
        return (
          <Dialog title="Meesho stock sheet" size="lg" onClose={close} action={zero ? "Download stop-sale sheet" : "Download stock sheet"} onAction={downloadStockSheet} busy={stockBusy} disabled={!picked.length} danger={zero}
            desc="Set the stock of every SKU under this parent at once. Nothing is sent to Meesho from here: upload the downloaded file on Meesho's bulk inventory page.">
            <div className="ui-actions">
              <Segmented label="Stock" value={stockMode} onChange={setStockMode} options={[{ value: "zero", label: "Stop selling (0)" }, { value: "qty", label: "Set a quantity" }]} />
              {!zero && <Input type="number" min="0" step="1" value={stockQty} autoFocus aria-label="Stock quantity" placeholder="e.g. 50" style={{ width: 110 }} onChange={(e) => setStockQty(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") downloadStockSheet(); }} />}
            </div>
            <div className="ui-frame">
              <Toolbar inCard right={<span className="ui-small ui-muted">{plural(picked.length, "SKU")}, {plural(lines, "line")} in the sheet</span>}>
                <Checkbox label="All" checked={picked.length > 0 && picked.length === (children || []).filter((ch) => ch.meesho?.length).length}
                  onChange={(on) => setStockPick(on ? Object.fromEntries((children || []).filter((ch) => ch.meesho?.length).map((ch) => [ch.sku_id, true])) : {})} />
              </Toolbar>
              {children === null ? <Loading /> : (
                <Columns dense rows={children} rowKey={(ch) => ch.sku_id} maxHeight={320} empty="No SKUs under this parent." cols={[
                  { label: "", width: 44, render: (ch) => <Checkbox aria-label={`Include ${ch.sku_id}`} disabled={!ch.meesho?.length} checked={!!stockPick[ch.sku_id]} onChange={() => setStockPick((p) => ({ ...p, [ch.sku_id]: !p[ch.sku_id] }))} /> },
                  { label: "SKU id", render: (ch) => <Code wrap>{ch.sku_id}</Code> },
                  { label: "On Meesho", render: (ch) => (ch.meesho?.length ? <span className="ui-muted">Catalog {ch.meesho[0].catalog_id}{ch.meesho.length > 1 ? `, ${ch.meesho.length} variations` : ""}</span> : <span className="ui-warn">Not in Meesho's inventory</span>) },
                ]} />
              )}
            </div>
          </Dialog>
        );
      })()}
    </Stack>
  );
}

/** Find a SKU without a parent. The ones sharing a word with this parent's name come first. */
function LinkSearch({ parentId, onSelect, unlinked = [] }) {
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const found = term ? nameSuggestions(parentId, unlinked.filter((s) => s.sku_id.toLowerCase().includes(term))) : [];
  return (
    <div>
      <SearchInput value={q} onChange={setQ} placeholder="Search SKUs without a parent" autoFocus />
      {term && (
        <div className="ui-frame" style={{ marginTop: 10 }}>
          <Columns dense rows={found.slice(0, 50)} rowKey={(s) => s.id ?? s.sku_id} maxHeight={240} empty="No SKU without a parent matches." cols={[
            { label: "SKU id", render: (s) => <Code wrap>{s.sku_id}</Code> },
            { label: "Orders", num: true, muted: true, render: (s) => num(s.order_count || 0) },
            { label: "Price", num: true, render: (s) => (s.has_price && s.final_price != null ? fmt(s.final_price) : <span className="ui-muted">Not set</span>) },
            { label: "", num: true, render: (s) => <Button size="sm" variant="soft" onClick={() => onSelect(s.sku_id)}>Link</Button> },
          ]} />
        </div>
      )}
    </div>
  );
}

/**
 * Merge this parent into another of the same product: every SKU of this one —
 * and its stock, tasks, listings, pauses and product page — moves under the
 * one picked, at that parent's price, and this one is removed. Shows what will
 * happen first (server: parent_merge.preview), then asks once more.
 */
function MergeDialog({ parent, onClose, onDone }) {
  const [q, setQ] = useState("");
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const term = q.trim();
  const { data: found } = useSWR(term.length >= 1 ? parentsKey(term) : null);
  const options = (found?.results || []).filter((p) => p.item_id !== parent.item_id).slice(0, 12);
  const previewKey = target ? `${API}/parent-merge/?source=${encodeURIComponent(parent.item_id)}&target=${encodeURIComponent(target)}` : null;
  const { data: pv, error: pvErr, isLoading } = useSWR(previewKey);
  const money = (v) => (v == null ? "—" : `₹${Number(v).toLocaleString("en-IN")}`);

  const go = async () => {
    if (!pv || pv.blocked) return;
    if (!(await confirm({ title: `Merge ${parent.item_id} into ${target}?`, body: `All ${pv.source.skus.length} SKUs move to ${target} at its price, and ${parent.item_id} is removed. This can't be undone.`, action: "Merge", danger: true }))) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch(`${API}/parent-merge/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: parent.item_id, target }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Merge failed (${r.status}).`);
      notify("ok", `${parent.item_id} merged into ${target}. ${plural(pv.source.skus.length, "SKU")} moved.`);
      onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const side = (label, p, note) => (
    <div className="pr-side">
      <span className="ui-small ui-muted">{label}</span>
      <b>{p.item_id}</b>
      <span className="ui-small">{money(p.price.final_price)} (item {money(p.price.item_price)})</span>
      <span className="ui-small ui-muted">{[plural(Array.isArray(p.skus) ? p.skus.length : p.skus, "SKU"), plural(p.history, "price change"), p.paused && "paused", p.product && "has a product page"].filter(Boolean).join(", ")}</span>
      {note}
    </div>
  );

  return (
    <Dialog title="Merge into another parent" size="lg" onClose={onClose} busy={busy} err={err || pv?.blocked} danger disabled={!pv || !!pv.blocked} onAction={go}
      action={pv && target ? `Merge ${plural(pv.source.skus.length, "SKU")} into ${target}` : "Merge"}
      desc={`Two parents for the same product? Choose the one to keep. Every SKU of ${parent.item_id} moves under it at its price, with the stock, tasks, listings and pauses, and ${parent.item_id} is removed.`}>
      <SearchInput value={q} onChange={(v) => { setQ(v); setTarget(""); }} placeholder="Search the parent to keep" autoFocus />
      {!target && term && (options.length === 0 ? <p className="ui-small ui-muted">{found ? "No other parent matches." : "Searching"}</p>
        : <div className="ui-actions">{options.map((p) => <Button key={p.item_id} size="sm" onClick={() => { setTarget(p.item_id); setQ(p.item_id); }}>{p.item_id}</Button>)}</div>)}
      {target && isLoading && <Loading />}
      {target && pvErr && <Alert tone="bad">Couldn't check this merge.</Alert>}
      {target && pv && (
        <>
          <div className="pr-merge">{side("Removed", pv.source)}<Icon name="next" size={22} />{side("Kept", pv.target)}</div>
          <ul className="pr-points">
            <li>Moves to {target}: {pv.source.skus.join(", ") || "no SKUs"}.</li>
            {pv.price_changes.length > 0 && <li><b className="ui-warn">{plural(pv.price_changes.length, "SKU changes", "SKUs change")} price</b> to {money(pv.target.price.final_price)}.</li>}
            {(pv.source.purchases + pv.source.adjustments + pv.source.packed) > 0 && <li>Stock entries move too: {plural(pv.source.purchases, "purchase")}, {plural(pv.source.adjustments, "adjustment")}, {pv.source.packed} packing.</li>}
            {pv.target.history > 0 && pv.source.history > 0 && <li>{target}'s price history is kept. {parent.item_id}'s {plural(pv.source.history, "change is", "changes are")} dropped.</li>}
            {pv.also_in.length > 0 && <li>Also merged in {pv.also_in.map((b) => b.business).join(", ")}, which share this pricing.</li>}
          </ul>
        </>
      )}
    </Dialog>
  );
}

// ── new parent ──────────────────────────────────────────────────────────────
function AddParentDialog({ onSaved, onCancel }) {
  // Tax and packaging start EMPTY, not "0": pre-filled zeros counted as
  // "filled in" without anyone having decided them. A parent's price is what
  // every SKU under it is costed at, so all three must be chosen.
  const [form, setForm] = useState({ item_id: "", item_price: "", tax_percent: "", packaging_cost: "" });
  // Every parent needs a picture: a pasted link, or a file uploaded right after it is created.
  const [img, setImg] = useState(emptyImage);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const [fieldErrs, setFieldErrs] = useState({});
  const preview = calcFinal(form.item_price, form.tax_percent, form.packaging_cost);

  const problems = () => {
    const p = {};
    if (!form.item_id.trim()) p.item_id = "Required";
    // Not `parseFloat(x) <= 0`: parseFloat("") is NaN, and NaN <= 0 is false,
    // so an empty price used to sail through.
    const ip = Number(form.item_price);
    if (form.item_price.trim() === "" || !Number.isFinite(ip) || ip <= 0) p.item_price = "Enter a price above 0";
    if (form.tax_percent === "") p.tax_percent = "Choose the tax rate";
    const pk = Number(form.packaging_cost);
    if (form.packaging_cost.trim() === "" || !Number.isFinite(pk) || pk < 0) p.packaging_cost = "Enter packaging (0 if none)";
    const ie = imageProblem(img);
    if (ie) p.image_url = ie;
    return p;
  };

  const save = async () => {
    const p = problems();
    setFieldErrs(p);
    if (Object.keys(p).length) return setErr("Fill in the fields marked in red.");
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`${API}/parent-prices/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        // final_price is not sent: the server computes it from these three.
        body: JSON.stringify({
          item_id: form.item_id.trim(), item_price: form.item_price, tax_percent: form.tax_percent,
          packaging_cost: form.packaging_cost,
          ...imageFields(img),
        }),
      });
      if (res.ok) {
        const name = form.item_id.trim();
        if (img.file) {
          const up = await uploadParentImage(name, img.file);
          if (!up.ok) {
            notify("err", `"${name}" was created, but its image didn't upload (${up.error}). Paste a link under Photos to finish.`);
            onSaved();
            return;
          }
        }
        notify("ok", `"${name}" created.`);
        onSaved();
        return;
      }
      const e = await res.json().catch(() => ({}));
      setFieldErrs(Object.fromEntries(Object.entries(e).map(([k, v]) => [k, [].concat(v).join(" ")])));
      setErr(Object.values(e).flat().join(" ") || `Couldn't create it (${res.status}).`);
    } catch {
      setErr("Couldn't create it. Check your connection.");
    } finally {
      setSaving(false);
    }
  };

  const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setFieldErrs((fe) => ({ ...fe, [key]: undefined })); };

  return (
    <Dialog title="New parent group" desc="Every SKU under a parent is costed at its price." size="lg" onClose={onCancel} action="Create parent" onAction={save} busy={saving} price={form.item_price !== "" && form.tax_percent !== "" && form.packaging_cost !== "" ? fmt(preview) : "—"} err={err}>
      <Field label="Parent id" required error={fieldErrs.item_id}><Input value={form.item_id} onChange={set("item_id")} placeholder="e.g. copper_bottle" invalid={!!fieldErrs.item_id} mono autoFocus /></Field>
      <FieldGrid min={150}>
        <Field label="Item price (₹)" required error={fieldErrs.item_price}><Input inputMode="decimal" value={form.item_price} onChange={set("item_price")} invalid={!!fieldErrs.item_price} /></Field>
        <Field label="Tax" required error={fieldErrs.tax_percent}>
          {/* India's GST slabs as a choice, so a typo can't mis-tax a parent. */}
          <Select value={form.tax_percent} onChange={set("tax_percent")} invalid={!!fieldErrs.tax_percent}><option value="">Choose</option>{GST_SLABS.map((t) => <option key={t} value={t}>{t}%</option>)}</Select>
        </Field>
        <Field label="Packaging (₹)" required error={fieldErrs.packaging_cost}><Input inputMode="decimal" value={form.packaging_cost} onChange={set("packaging_cost")} placeholder="0 if none" invalid={!!fieldErrs.packaging_cost} /></Field>
      </FieldGrid>
      <ParentImageInput value={img} error={fieldErrs.image_url} onChange={(v) => { setImg(v); setFieldErrs((fe) => ({ ...fe, image_url: undefined })); }} />
    </Dialog>
  );
}

// ── a new parent made from a SKU that has none ──────────────────────────────
// The name starts as the SKU id and the price as the SKU's own. The server
// creates the parent and links this SKU to it in one step.
function CreateParentFromSkuModal({ sku, onSaved, onCancel }) {
  const [form, setForm] = useState({
    parent_id: sku.sku_id,
    item_price: sku.item_price != null && sku.item_price !== "" ? String(sku.item_price) : "",
    tax_percent: "0",
    packaging_cost: "0",
  });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);
  const [img, setImg] = useState(emptyImage);
  const preview = calcFinal(form.item_price, form.tax_percent, form.packaging_cost);

  const set = (key, v) => setForm((f) => ({ ...f, [key]: v }));

  const save = async () => {
    if (!form.parent_id.trim()) return setErr("Parent name is required.");
    if (!form.item_price || parseFloat(form.item_price) <= 0) return setErr("Item price is required.");
    const ie = imageProblem(img);
    if (ie) return setErr(ie);
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`${API}/parent-from-sku/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sku_id: sku.sku_id,
          parent_id: form.parent_id.trim(),
          item_price: form.item_price,
          tax_percent: form.tax_percent,
          packaging_cost: form.packaging_cost,
          final_price: preview.toFixed(2),
          ...imageFields(img),
        }),
      });
      if (res.ok) {
        const name = form.parent_id.trim();
        if (img.file) {
          const up = await uploadParentImage(name, img.file);
          // Created all the same: say so, and leave the dialog open on the message.
          if (!up.ok) { setErr(`"${name}" was created, but its image didn't upload (${up.error}). Paste a link under Photos to finish.`); setSaving(false); return; }
        }
        onSaved(name);
        return;
      }
      const e = await res.json().catch(() => ({}));
      setErr(e.error || Object.values(e).flat().join(" ") || "Couldn't create the parent.");
    } catch {
      setErr("Couldn't create it. Check your connection.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog title="New parent from a SKU" desc={`${sku.sku_id} is linked to the new parent by itself.`} size="lg" onClose={onCancel} action="Create and link" onAction={save} busy={saving} price={fmt(preview)} err={err}>
      <Field label="Parent id" required hint="Starts as the SKU's id. Rename it if more SKUs will go under it."><Input value={form.parent_id} onChange={(e) => set("parent_id", e.target.value)} mono /></Field>
      <PriceFields form={form} onChange={(v) => setForm((f) => ({ ...f, ...v }))} />
      <ParentImageInput value={img} onChange={(v) => { setImg(v); setErr(null); }} />
    </Dialog>
  );
}

// ── the page ────────────────────────────────────────────────────────────────
export function PricingTab() {
  const { activeBusiness } = useBusiness();
  const pricingPartners = activeBusiness?.pricing_partners || [];
  const [showAdd, setShowAdd] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [showMissing, setShowMissing] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [start, setStart] = useState(null);   // { id, panel }: a row opened straight at one of its dialogs
  const [showHidden, setShowHidden] = useState(false);
  const [dragging, setDragging] = useState(null);
  // The catalogue arrives alphabetically, which answers no question anyone
  // actually has. Sorting by what sells and filtering to what needs work are
  // what make a 144-group list navigable.
  const [sortBy, setSortBy] = useState("units");
  const [attention, setAttention] = useState(null); // null | "no_history" | "never_sold" | "no_price"

  const [linkParentId, setLinkParentId] = useState("");
  const [linkQuery, setLinkQuery] = useState("");
  const [selectedUnlinked, setSelectedUnlinked] = useState(new Set());
  const [bulkLinking, setBulkLinking] = useState(false);
  const [newParentFor, setNewParentFor] = useState(null); // unlinked-SKU object → open "new parent from SKU" modal
  const [uploading, setUploading] = useState(false);

  // Which sub-tab — kept in the URL (?view=link) so a reload or a bookmark
  // lands where you were. Every tab's state lives up here in PricingTab and
  // stays mounted, so switching tabs never loses a search, a selection or a
  // half-filled form.
  const [searchParams, setSearchParams] = useSearchParams();
  const VIEW_IDS = ["pricing", "link", "analytics"];
  const view = VIEW_IDS.includes(searchParams.get("view")) ? searchParams.get("view") : "pricing";
  const setView = useCallback((id) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id === "pricing") next.delete("view"); else next.set("view", id);
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  // Debounced so typing a SKU doesn't fire a request per character.
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), search ? 300 : 0);
    return () => clearTimeout(t);
  }, [search]);

  // Searching is the server's job: it matches parent ids *and* child SKUs, and
  // the browser never holds every child to filter on. refreshInterval (see
  // LIVE above) means a price changed elsewhere — another tab, a linked
  // business's sync, a master-item cascade — shows up here on its own.
  const { data: parentsData, isLoading: loading } = useSWR(parentsKey(debouncedSearch), LIVE);
  const parents = parentsData?.results || [];
  // The whole catalogue, unaffected by the SKU Pricing search box. Analytics
  // and SKU Link read this: once they're separate tabs, a search typed on
  // another tab silently shrinking their totals or their parent list would
  // be invisible and baffling. With no search it's the same SWR key as
  // above, so it's a cache hit, not a second request.
  const { data: allParentsData } = useSWR(parentsKey(""), LIVE);
  const allParents = allParentsData?.results || parents;

  // "Hidden" is the same list, filtered the other way — so a SKU you removed
  // is always one click from coming back rather than being lost.
  const { data: unlinkedData } = useSWR(unlinkedKey(showHidden), LIVE);
  const unlinked = useMemo(() => unlinkedData?.results || [], [unlinkedData]);
  const hiddenCount = unlinkedData?.hidden_count || 0;
  // The Analytics donut always shows the true unlinked/hidden split regardless
  // of which view SKU Link is toggled to — same SWR key as above when
  // showHidden is already false, so this is a cache hit, not an extra request.
  const { data: unlinkedStableData } = useSWR(unlinkedKey(false), LIVE);
  const trueUnlinkedCount = showHidden ? (unlinkedStableData?.results?.length ?? 0) : unlinked.length;

  // The master price list (see Master Pricing tab) — every card's "add
  // ingredient" picker reads this without its own request.
  const { data: masterItemsData } = useSWR(masterItemsKey(), LIVE);
  const masterItems = masterItemsData?.results || [];

  // This used to come off /profit/ — nearly four seconds of settlement maths
  // to produce a list of SKU names. Its own endpoint answers in ~70ms.
  const { data: missingData } = useSWR(missingKey());
  const missingSkus = missingData?.results || [];

  // What each parent has actually SOLD (delivered units, revenue, last sold).
  // Its own endpoint, and deliberately NOT on the LIVE poll: the sales
  // roll-up only moves when a new order report is uploaded, so paying for it
  // every 20 seconds would be waste. Focus revalidation catches an upload
  // done in another tab.
  const { data: salesData } = useSWR(salesKey());
  const sales = salesData?.results || {};
  const waiting = !salesData;   // sales come after the prices: say so, never "none"

  /** Take a SKU out of the linking lists, or put it back. */
  const setOptOut = useCallback(async (skuId, optOut) => {
    const r = await fetch(`${API}/sku-opt-out/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku_id: skuId, opt_out: optOut }),
    }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok) { notify("err", d?.error || `Couldn't update ${skuId}.`); return false; }
    notify("ok", optOut ? `${skuId} is hidden. It won't be offered for linking.`
                        : `${skuId} is back in the list.`);
    invalidatePricing();
    return true;
  }, []);

  // Export parents AND child SKUs together as a two-sheet Excel workbook.
  // Uses fetch + blob (not a plain navigation) so the patched fetch
  // attaches the auth token.
  const handleDownload = useCallback(async () => {
    try {
      const res = await fetch(`${API}/pricing/download/`);
      if (!res.ok) { notify("err", "Couldn't download the pricing workbook."); return; }
      const blob = await res.blob();
      saveBlob(blob, "pricing_parents_and_skus.xlsx");
    } catch {
      notify("err", "Couldn't download the pricing workbook.");
    }
  }, []);

  // Upload the combined workbook to upsert parents and child SKUs in one go.
  // The exported file's sheets/columns match what the backend expects, so it
  // round-trips (parents are upserted first, then SKUs link to them).
  const handleUpload = useCallback(async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    try {
      const res = await fetch(`${API}/pricing/upload/`, { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        const parentsCount = (data.parents_created || 0) + (data.parents_updated || 0);
        const skus = (data.skus_created || 0) + (data.skus_updated || 0);
        let text = `Uploaded: ${plural(parentsCount, "parent")}, ${plural(skus, "SKU")}.`;
        if (data.skipped) text += ` ${data.skipped} skipped.`;
        if (data.unlinked_parent_refs) text += ` ${plural(data.unlinked_parent_refs, "SKU names", "SKUs name")} a parent that doesn't exist.`;
        notify("ok", text);
        invalidatePricing();
      } else {
        notify("err", data.error || "Upload failed.");
      }
    } catch {
      notify("err", "The upload failed. Check your connection.");
    } finally {
      setUploading(false);
    }
  }, []);

  useEffect(() => {
    setSelectedUnlinked(prev => {
      const available = new Set(unlinked.map(u => u.sku_id));
      const next = new Set([...prev].filter(sku => available.has(sku)));
      return next.size === prev.size ? prev : next;   // unchanged: keep the same set, or this effect would run for ever
    });
  }, [unlinked]);

  // Shared linking handler — used by both drag-and-drop and the autocomplete dropdown.
  // Uses /link-sku/ so a SKU that only exists in the orders table (no FinalPrice
  // row yet) is created and linked in one step.
  const linkSku = useCallback(async (skuId, parentId) => {
    setDragging(null);
    const r = await fetch(`${API}/link-sku/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku_id: skuId, parent_id: parentId }),
    });
    if (r.ok) { notify("ok", `${skuId} linked to ${parentId}.`); invalidatePricing(); }
    else notify("err", `Couldn't link ${skuId}.`);
  }, []);

  const quickUnlinked = unlinked.filter(s =>
    !linkQuery || s.sku_id.toLowerCase().includes(linkQuery.toLowerCase())
  );

  // "Easier to link": a best-guess target parent per unlinked SKU, by shared
  // words with each parent's id — the same matching idea nameSuggestions()
  // already uses the other direction (a parent's own suggestions panel).
  // Lets a row link in one click without first picking a target above.
  const suggestedParentFor = useMemo(() => {
    const parentWordSets = allParents.map(p => ({
      item_id: p.item_id,
      words: p.item_id.toLowerCase().split(/[_\-\s]+/).filter(w => w.length > 2),
    }));
    const map = {};
    for (const sku of unlinked) {
      const skuWords = sku.sku_id.toLowerCase().split(/[_\-\s]+/).filter(w => w.length > 2);
      let best = null, bestScore = 0;
      for (const p of parentWordSets) {
        const score = p.words.reduce((n, w) => n + (skuWords.includes(w) ? 1 : 0), 0);
        if (score > bestScore) { bestScore = score; best = p.item_id; }
      }
      if (best) map[sku.sku_id] = best;
    }
    return map;
  }, [allParents, unlinked]);

  const toggleUnlinked = skuId => {
    setSelectedUnlinked(prev => {
      const next = new Set(prev);
      if (next.has(skuId)) next.delete(skuId);
      else next.add(skuId);
      return next;
    });
  };

  const selectVisibleUnlinked = () => {
    setSelectedUnlinked(prev => {
      const next = new Set(prev);
      quickUnlinked.slice(0, 120).forEach(s => next.add(s.sku_id));
      return next;
    });
  };

  const clearSelectedUnlinked = () => setSelectedUnlinked(new Set());

  const bulkLinkSelected = async () => {
    if (!linkParentId || selectedUnlinked.size === 0) return;
    setBulkLinking(true);
    try {
      const r = await fetch(`${API}/link-sku/bulk/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_id: linkParentId, sku_ids: [...selectedUnlinked] }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        const failed = d.failed || 0;
        notify(
          failed ? "err" : "ok",
          failed
            ? `${plural(d.linked || 0, "SKU")} linked, ${failed} failed.`
            : `${plural(d.linked || 0, "SKU")} linked to ${linkParentId}.`
        );
        setSelectedUnlinked(new Set());
        invalidatePricing();
      } else {
        notify("err", d.error || "Bulk link failed.");
      }
    } catch {
      notify("err", "Bulk link failed.");
    } finally {
      setBulkLinking(false);
    }
  };

  const totalSkus = allParents.reduce((a, p) => a + (p.sku_count || 0), 0);
  const withHistory = allParents.filter(p => (p.history_count || 0) > 0).length;
  const noHistory = allParents.length - withHistory;
  const selectedCount = selectedUnlinked.size;

  // ── Sales-joined, sorted, filtered catalogue ──────────────────────────
  // The list the user actually reads. Sales come from their own endpoint, so
  // a parent with no entry simply hasn't sold anything yet (0, not unknown).
  const unitsOf   = p => sales[p.item_id]?.units_sold || 0;
  const revenueOf = p => sales[p.item_id]?.revenue || 0;

  const totalUnitsSold = allParents.reduce((a, p) => a + unitsOf(p), 0);
  const totalRevenue   = allParents.reduce((a, p) => a + revenueOf(p), 0);
  const neverSold      = allParents.filter(p => unitsOf(p) === 0).length;

  const visibleParents = useMemo(() => {
    let rows = parents;
    if (attention === "no_history") rows = rows.filter(p => (p.history_count || 0) === 0);
    else if (attention === "never_sold") rows = rows.filter(p => !(sales[p.item_id]?.units_sold));
    else if (attention === "no_price") rows = rows.filter(p => !p.final_price || Number(p.final_price) <= 0);
    else if (attention === "no_image") rows = rows.filter(p => !(p.image_url || "").trim());

    const sorted = [...rows];
    if (sortBy === "units") sorted.sort((a, b) => (sales[b.item_id]?.units_sold || 0) - (sales[a.item_id]?.units_sold || 0));
    else if (sortBy === "revenue") sorted.sort((a, b) => (sales[b.item_id]?.revenue || 0) - (sales[a.item_id]?.revenue || 0));
    else if (sortBy === "price") sorted.sort((a, b) => (Number(b.final_price) || 0) - (Number(a.final_price) || 0));
    else if (sortBy === "skus") sorted.sort((a, b) => (b.sku_count || 0) - (a.sku_count || 0));
    else sorted.sort((a, b) => a.item_id.localeCompare(b.item_id));
    return sorted;
  }, [parents, sales, sortBy, attention]);

  // SKU Link's parent list: filtered in the browser — it's the whole
  // catalogue, already loaded.
  const [targetQuery, setTargetQuery] = useState("");
  const [dropOver, setDropOver] = useState(null);
  const targetParents = useMemo(() => {
    const q = targetQuery.trim().toLowerCase();
    const rows = q ? allParents.filter(p => p.item_id.toLowerCase().includes(q)) : allParents;
    return [...rows].sort((a, b) => a.item_id.localeCompare(b.item_id));
  }, [allParents, targetQuery]);

  const missingImage = allParents.filter((p) => !(p.image_url || "").trim()).length;
  const noPrice = allParents.filter((p) => !p.final_price || Number(p.final_price) <= 0).length;
  // An Analytics tile that describes a problem takes you to where it's fixed.
  const goFix = (filter) => { setAttention(filter); setView("pricing"); };
  const openAt = (id, panel) => { setOpenId(id); setStart({ id, panel }); };

  const pricingView = (
    <Card pad={false} title={<>Parent groups <Count>{allParents.length}</Count></>} desc="Open a group for its SKUs, prices, photos and Meesho sheets."
      actions={(
        <>
          {missingSkus.length > 0 && <Button size="sm" icon="alert" onClick={() => setShowMissing(true)}>{plural(missingSkus.length, "SKU")} without a price</Button>}
          <Button size="sm" icon="download" onClick={handleDownload} title="Parents and SKUs together, as an Excel workbook with two sheets">Export</Button>
          <FileButton size="sm" icon="upload" accept=".xlsx,.xls,.csv" loading={uploading} onFiles={(f) => handleUpload(f[0])} title="Add or update parents and SKUs from that workbook">Import</FileButton>
          <Button size="sm" variant="primary" icon="add" onClick={() => setShowAdd(true)}>New parent</Button>
        </>
      )}>
      <Toolbar inCard right={(
        <Select aria-label="Sort by" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
          <option value="units">Best selling</option><option value="revenue">Highest revenue</option><option value="price">Highest price</option><option value="skus">Most SKUs</option><option value="name">Name, A to Z</option>
        </Select>
      )}>
        <SearchInput value={search} onChange={setSearch} placeholder="Search parent or SKU id" />
        <FilterChips value={attention || ""} onChange={(v) => setAttention(v || null)} options={[
          { value: "", label: "All" }, { value: "no_price", label: "No price", count: noPrice }, { value: "never_sold", label: "Never sold", count: waiting ? 0 : neverSold },
          { value: "no_history", label: "No price history", count: noHistory }, { value: "no_image", label: "No picture", count: missingImage },
        ].filter((o) => !o.value || o.count > 0 || attention === o.value)} />
      </Toolbar>
      {loading && !parentsData ? <Loading /> : visibleParents.length === 0 ? (
        attention ? <EmptyState icon="checkCircle" title="Nothing here needs attention" /> : search ? <EmptyState compact icon="search" title="No parent or SKU matches" />
          : <EmptyState icon="tag" title="No parent groups yet" action={<Button icon="add" onClick={() => setShowAdd(true)}>New parent</Button>}>A parent groups the SKUs of one product under one cost.</EmptyState>
      ) : (
        <Columns rows={visibleParents} rowKey={(p) => p.item_id} minWidth={900} open={openId} onOpen={(id) => { setOpenId(id); setStart(null); }}
          detail={(p) => <ParentDetail parent={p} start={start?.id === p.item_id ? start : null} onOptOut={setOptOut} onLink={linkSku} unlinked={unlinked} masterItems={masterItems} />} cols={[
            { label: "Parent", render: (p) => (
              <span className="ui-product"><Thumb src={p.image_url} size={36} /><span className="ui-product__text"><b className="pr-name">{p.item_id}</b>
                <span className="ui-product__meta">{[plural(p.sku_count || 0, "SKU"), p.component_count > 0 && `built from ${plural(p.component_count, "item")}`].filter(Boolean).join(", ")}</span></span></span>
            ) },
            { label: "Price", num: true, strong: true, render: (p) => (Number(p.final_price) > 0 ? fmt(p.final_price) : <Badge tone="bad">Not set</Badge>) },
            { label: "Units sold", num: true, strong: true, render: (p) => (waiting ? <span className="ui-muted" title="Loading">…</span> : unitsOf(p) ? num(unitsOf(p)) : <span className="ui-muted">None</span>) },
            { label: "Revenue", num: true, render: (p) => (revenueOf(p) > 0 ? fmtCompact(revenueOf(p)) : "—") },
            { label: "Last sold", nowrap: true, muted: true, render: (p) => fmtAgo(sales[p.item_id]?.last_sold) || "—" },
            { label: "Prices", num: true, nowrap: true, muted: true, render: (p) => (p.history_count > 0 ? plural(p.history_count, "entry", "entries") : "No history") },
            { label: "", num: true, nowrap: true, render: (p) => openId !== p.item_id && (
              <span className="pr-row-actions" role="presentation" onClick={(e) => e.stopPropagation()}><Button size="sm" onClick={() => openAt(p.item_id, "history")}>Add price</Button><Button size="sm" onClick={() => openAt(p.item_id, "create")}>New SKU</Button></span>
            ) },
          ]} />
      )}
      {!loading && visibleParents.length > 0 && (
        <div className="ui-foot ui-actions ui-actions--between"><span>{visibleParents.length === parents.length ? plural(parents.length, "group") : `${visibleParents.length} of ${parents.length} groups`}</span>
          {trueUnlinkedCount > 0 && <Button variant="link" onClick={() => setView("link")}>{plural(trueUnlinkedCount, "SKU has", "SKUs have")} no parent yet</Button>}</div>
      )}
    </Card>
  );

  // Left: the SKUs waiting for a parent. Right: the parent they go into. Tick
  // and link many, take the one-click suggestion, drag a SKU onto a parent,
  // make a parent from it, or hide one that never belongs anywhere.
  const linkView = (
    <div className={showHidden ? undefined : "pr-link"}>
      <Card pad={false} title={<>{showHidden ? "Hidden SKUs" : "SKUs without a parent"} <Count>{unlinked.length}</Count></>}
        desc={showHidden ? "SKUs you've said will never have a parent. Restore any of them here." : "Tick SKUs and choose a parent, take a suggestion, or drag a SKU onto a parent."}
        actions={(hiddenCount > 0 || showHidden) && <Button size="sm" onClick={() => { setShowHidden((h) => !h); clearSelectedUnlinked(); }}>{showHidden ? "Back to SKUs without a parent" : `Show ${hiddenCount} hidden`}</Button>}>
        <Toolbar inCard right={selectedCount > 0 && <Button size="sm" variant="quiet" onClick={clearSelectedUnlinked}>Clear {selectedCount}</Button>}>
          <SearchInput value={linkQuery} onChange={setLinkQuery} placeholder="Search SKUs" />
          {!showHidden && quickUnlinked.length > 0 && <Button size="sm" onClick={selectVisibleUnlinked}>Tick all shown</Button>}
        </Toolbar>
        {quickUnlinked.length === 0 ? (
          <EmptyState icon={unlinked.length ? "search" : "checkCircle"} title={unlinked.length ? "No SKUs match" : showHidden ? "Nothing hidden" : "Every SKU has a parent"} />
        ) : (
          <div className="pr-scroll">
            {quickUnlinked.slice(0, 200).map((s) => {
              const suggested = !showHidden && suggestedParentFor[s.sku_id];
              return (
                <div key={s.id ?? s.sku_id} className={`ui-list__row${selectedUnlinked.has(s.sku_id) ? " is-active" : ""}`} draggable={!showHidden}
                  onDragStart={(e) => { e.dataTransfer.setData("text/plain", s.sku_id); setDragging(s.sku_id); }} onDragEnd={() => { setDragging(null); setDropOver(null); }}>
                  {!showHidden && <Checkbox aria-label={`Tick ${s.sku_id}`} checked={selectedUnlinked.has(s.sku_id)} onChange={() => toggleUnlinked(s.sku_id)} />}
                  <div className="ui-list__main">
                    <Code wrap>{s.sku_id}</Code>
                    <div className="ui-list__sub">
                      {[s.has_price && s.final_price != null ? fmt(s.final_price) : "No price", s.order_count > 0 && plural(s.order_count, "order")].filter(Boolean).join(", ")}
                      {suggested && <> <Button variant="link" onClick={() => linkSku(s.sku_id, suggested)} title="The parent whose name shares the most words">Link to {suggested}</Button></>}
                    </div>
                  </div>
                  <div className="ui-actions">
                    {!showHidden && <Button size="sm" disabled={!linkParentId} title={linkParentId ? `Link to ${linkParentId}` : "Choose a parent first"} onClick={() => linkSku(s.sku_id, linkParentId)}>Link</Button>}
                    {!showHidden && <Button size="sm" onClick={() => setNewParentFor(s)} title="Make a new parent from this SKU">New parent</Button>}
                    {showHidden ? <Button size="sm" onClick={() => setOptOut(s.sku_id, false)}>Restore</Button> : <IconButton size="sm" icon="viewOff" label={`Hide ${s.sku_id}: it will never have a parent`} onClick={() => setOptOut(s.sku_id, true)} />}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {quickUnlinked.length > 200 && <div className="ui-foot"><span>The first 200 of {num(quickUnlinked.length)}. Search to narrow them down.</span></div>}
      </Card>

      {!showHidden && (
        <Card pad={false} title="Link to" desc="Choose a parent, or drop a SKU on it." className="pr-target">
          <Toolbar inCard><SearchInput value={targetQuery} onChange={setTargetQuery} placeholder="Search parents" /></Toolbar>
          {targetParents.length === 0 ? <EmptyState compact icon="tag" title={allParents.length ? "No parent matches" : "No parents yet"} /> : (
            <div className="pr-scroll pr-scroll--short" role="radiogroup" aria-label="Parent to link to">
              {targetParents.map((p) => {
                const on = linkParentId === p.item_id;
                return (
                  <button type="button" key={p.item_id} role="radio" aria-checked={on} className={`ui-list__row is-click${on ? " is-active" : ""}${dropOver === p.item_id ? " is-drop" : ""}`} onClick={() => setLinkParentId(on ? "" : p.item_id)}
                    onDragOver={(e) => { if (!dragging) return; e.preventDefault(); if (dropOver !== p.item_id) setDropOver(p.item_id); }}
                    onDragLeave={() => setDropOver((d) => (d === p.item_id ? null : d))}
                    onDrop={(e) => { e.preventDefault(); setDropOver(null); const skuId = e.dataTransfer.getData("text/plain"); if (skuId) linkSku(skuId, p.item_id); }}>
                    <span className="ui-list__main"><b className="pr-name">{p.item_id}</b></span><span className="ui-small ui-muted">{plural(p.sku_count || 0, "SKU")}</span>{on && <Icon name="check" size={18} />}
                  </button>
                );
              })}
            </div>
          )}
          <div className="pr-target__do">
            <Button variant="primary" block onClick={bulkLinkSelected} loading={bulkLinking} disabled={!linkParentId || selectedCount === 0}>
              {selectedCount === 0 ? "Tick SKUs to link" : !linkParentId ? `Choose a parent for ${plural(selectedCount, "SKU")}` : `Link ${plural(selectedCount, "SKU")} to ${linkParentId}`}
            </Button>
            <Button block icon="add" onClick={() => setShowAdd(true)}>New parent</Button>
          </div>
        </Card>
      )}
    </div>
  );

  const top = (value) => [...allParents].filter((p) => value(p) > 0).sort((a, b) => value(b) - value(a)).slice(0, 8).map((p) => ({ key: p.item_id, label: p.item_id, value: Math.round(value(p)) }));
  const best = top(unitsOf), earners = top(revenueOf);
  const used = [...masterItems].filter((m) => (m.used_in_count || 0) > 0).sort((a, b) => b.used_in_count - a.used_in_count).slice(0, 8).map((m) => ({ key: m.id, label: m.name, value: m.used_in_count }));
  const analyticsView = (
    <>
      <StatGrid>
        <Stat label="Units sold" value={waiting ? "…" : num(totalUnitsSold)} sub="Delivered" />
        <Stat label="Revenue" value={waiting ? "…" : fmtCompact(totalRevenue)} sub="Delivered" />
        <Stat label="Parent groups" value={num(allParents.length)} />
        <Stat label="SKUs with a parent" value={num(totalSkus)} />
      </StatGrid>
      <Card title="Needs attention" pad={false}>
        <StatGrid className="ui-stats--in">
          <Stat label="Never sold" value={waiting ? "…" : num(neverSold)} onClick={() => goFix("never_sold")} />
          <Stat label="No price history" value={num(noHistory)} onClick={() => goFix("no_history")} />
          <Stat label="No picture" value={num(missingImage)} onClick={() => goFix("no_image")} />
          <Stat label="SKUs without a parent" value={num(trueUnlinkedCount)} tone={trueUnlinkedCount ? "bad" : undefined} onClick={() => setView("link")} />
          {missingSkus.length > 0 && <Stat label="SKUs without a price" value={num(missingSkus.length)} tone="bad" onClick={() => { setShowMissing(true); setView("pricing"); }} />}
        </StatGrid>
      </Card>
      <Card title="SKUs and their parents">
        <SplitBar legend height={12} parts={[{ label: "With a parent", value: totalSkus, color: C.brand }, { label: "Without a parent", value: trueUnlinkedCount, color: C.bad }, { label: "Hidden", value: hiddenCount, color: C.lineStrong }]} />
      </Card>
      <div className="ui-halves">
        <Card title="Best sellers" desc="Units delivered">{waiting ? <Loading /> : best.length ? <BarList rows={best} color={C.brand} /> : <p className="ui-small ui-muted">No delivered orders under a parent yet. Link SKUs to parents and their sales add up here.</p>}</Card>
        <Card title="Highest revenue" desc="Delivered orders">{waiting ? <Loading /> : earners.length ? <BarList rows={earners} color={C.brand} format={fmtCompact} /> : <p className="ui-small ui-muted">No delivered revenue yet.</p>}</Card>
        <Card title="Most used master items" desc="Parents built from each">{used.length ? <BarList rows={used} color={C.brand} /> : <p className="ui-small ui-muted">No parent is built from master items yet. Open a parent and press Bill of materials.</p>}</Card>
      </div>
    </>
  );

  return (
    <Stack>
      <PageHeader title="SKU pricing" desc={pricingPartners.length > 0 ? `What each product costs you. Shared with ${pricingPartners.join(", ")}: a price changed here changes there too.` : "What each product costs you, and the SKUs sold under it."} />
      <Tabs value={view} onChange={setView} tabs={[
        { key: "pricing", label: "Pricing", icon: "tag" }, { key: "link", label: "Link SKUs", icon: "link", count: trueUnlinkedCount || undefined }, { key: "analytics", label: "Analytics", icon: "chart" },
      ]} />
      {view === "pricing" && pricingView}
      {view === "link" && linkView}
      {view === "analytics" && analyticsView}

      {showAdd && <AddParentDialog onSaved={() => { setShowAdd(false); invalidatePricing(); }} onCancel={() => setShowAdd(false)} />}
      {showMissing && missingSkus.length > 0 && (
        <Dialog title="SKUs without a price" desc="They have orders, but no cost to work out their profit from." onClose={() => setShowMissing(false)}>
          <div className="ui-frame"><Columns dense maxHeight={420} rows={missingSkus} rowKey={(s) => s.sku_id ?? s} cols={[{ label: "SKU id", render: (s) => <Code wrap copy>{s.sku_id ?? s}</Code> }, { label: "Orders", num: true, render: (s) => num(s.order_count || 0) }]} /></div>
        </Dialog>
      )}
      {newParentFor && (
        <CreateParentFromSkuModal sku={newParentFor} onCancel={() => setNewParentFor(null)}
          onSaved={(parentId) => { setNewParentFor(null); notify("ok", `${parentId} created from ${newParentFor.sku_id}.`); invalidatePricing(); }} />
      )}
    </Stack>
  );
}
