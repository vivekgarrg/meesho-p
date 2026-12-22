import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Alert, Badge, Button, C, Card, Field, Icon, Input, MONO, R, SHADOW, Select, Table, Td, Th, confirm, fmt, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import useSWR, { mutate as globalMutate } from "swr";
import { btn, S } from "../../legacy";
import { PriceTicketDialog } from "./MeeshoPriceTicket";
import { useBusiness } from "../../contexts/BusinessContext";
import { useSearchParams } from "react-router-dom";
import { AppBarChart } from "../Charts/AppBarChart";
import { AppPieChart } from "../Charts/AppPieChart";
import { ImageUrlPreview, ImageUrlThumb } from "../shared/ImageUrlPreview";
import { ParentImageInput, emptyImage, imageFields, imageProblem, uploadParentImage } from "../shared/ParentImagePicker";
import { UPLOADABLE_TYPES, rejectReason, uploadListingImages } from "../../lib/listingImageUpload";

// ── helpers ───────────────────────────────────────────────────────────────────
const calcFinal = (ip, tax, pkg) => {
  const i = parseFloat(ip) || 0, t = parseFloat(tax) || 0, p = parseFloat(pkg) || 0;
  return i + i * t / 100 + p;
};

const fmtShortDate = d => {
  if (!d) return "";
  const [y, m] = d.split("-");
  return new Date(+y, +m - 1, 1).toLocaleString("en-IN", { month: "short", year: "2-digit" });
};

/** Compact money for dense metric strips: ₹2.2L / ₹89.0k / ₹940. */
const fmtCompact = n => {
  const v = Number(n) || 0;
  if (v >= 10000000) return `₹${(v / 10000000).toFixed(1)}Cr`;
  if (v >= 100000) return `₹${(v / 100000).toFixed(1)}L`;
  if (v >= 1000) return `₹${(v / 1000).toFixed(1)}k`;
  return `₹${Math.round(v)}`;
};

/** "3d ago" / "2mo ago" — a sold-recency read that needs no mental arithmetic. */
const fmtAgo = iso => {
  if (!iso) return null;
  const days = Math.floor((Date.now() - new Date(`${iso}T00:00:00`).getTime()) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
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

// ── field group — reusable inline form row ────────────────────────────────────
function PriceFields({ form, setForm, cols = "2fr 1fr 1fr 1fr", showNotes = false }) {
  const fields = [
    { label: "Effective From *", key: "effective_from", type: "date", show: "effective_from" in form },
    { label: "Item Price (₹) *", key: "item_price",     type: "number" },
    { label: "Tax %",            key: "tax_percent",    type: "number" },
    { label: "Packaging (₹)",   key: "packaging_cost", type: "number" },
    { label: "Notes",            key: "notes",          type: "text",   show: showNotes },
  ].filter(f => f.show !== false);

  return (
    <div style={{ display: "grid", gridTemplateColumns: cols, gap: 8 }}>
      {fields.map(({ label, key, type }) => (
        <Field label={label} key={key}>
          <Input type={type} step={type === "number" ? "0.01" : undefined}
            value={form[key] ?? ""} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
 size="sm" />
        </Field>
      ))}
    </div>
  );
}

// ── one consistent action-panel shell ─────────────────────────────────────────
// Every panel below (rename/history/link/suggest/sheet/create/edit/bom) used
// to pick its own full-color background — a different color per panel, with
// nothing else in common. One shell now: a white card, a colored left
// accent + icon that still says at a glance which panel this is, consistent
// padding everywhere. Quieter, and one less thing to keep in sync.
function ActionPanel({ accent, icon, title, right, children }) {
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, padding: "12px 14px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, gap: 10, flexWrap: "wrap" }}>
        <p style={{ fontSize: 11, fontWeight: 600, color: accent, display: "flex", alignItems: "center", gap: 6, margin: 0 }}>
          <span style={{ fontSize: 12 }}>{icon}</span>{title}
        </p>
        {right}
      </div>
      {children}
    </div>
  );
}

// ── price timeline visualization ──────────────────────────────────────────────
function PriceTimeline({ histories, onDelete, onAdd }) {
  if (histories.length === 0) return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
      <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic" }}>
        No price history — add an entry to track price changes over time and enable date-accurate profit calculation.
      </p>
      <Button icon="add" onClick={onAdd} size="sm">Add First Entry</Button>
    </div>
  );

  return (
    <div style={{ overflowX: "auto", paddingBottom: 4 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 0, minWidth: "max-content" }}>
        {histories.map((h, i) => {
          const isLast = i === histories.length - 1;
          return (
            <div key={h.id} style={{ display: "flex", alignItems: "flex-start" }}>
              {/* Node */}
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 120 }}>
                {/* Dot */}
                <div style={{
                  width: isLast ? 14 : 10, height: isLast ? 14 : 10,
                  borderRadius: "50%", background: isLast ? C.brand : C.lineStrong,
                  border: `2px solid ${isLast ? C.brand : C.line}`,
                  boxShadow: isLast ? `0 0 0 4px ${C.brandSoft}` : "none",
                  marginBottom: 6, position: "relative", zIndex: 1,
                }} />
                {/* Price */}
                <span style={{ fontWeight: isLast ? 600 : 500, fontSize: isLast ? 14 : 12, color: isLast ? C.brand : C.ink2 }}>
                  {fmt(h.final_price)}
                </span>
                {isLast && <Badge tone="brand" style={{ marginTop: 2 }}>CURRENT</Badge>}
                {/* Date */}
                <span style={{ fontSize: 11, color: C.faint, marginTop: 4 }}>{fmtShortDate(h.effective_from)}</span>
                {h.notes && <span style={{ fontSize: 11, color: C.faint, fontStyle: "italic", maxWidth: 100, textAlign: "center", marginTop: 2 }}>{h.notes}</span>}
                {/* Delete */}
                <button onClick={() => onDelete(h.id)} style={{ marginTop: 4, background: "none", border: "none", cursor: "pointer", color: C.lineStrong, fontSize: 12, padding: "2px 4px", borderRadius: R.sm }}
                  onMouseEnter={e => e.target.style.color = C.bad}
                  onMouseLeave={e => e.target.style.color = C.lineStrong}
                  title="Remove entry"></button>
              </div>

              {/* Connector line + delta */}
              {!isLast && (
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginTop: 6, flex: 1, minWidth: 60 }}>
                  <div style={{ height: 2, width: "100%", background: C.line, borderRadius: 1, marginBottom: 4 }} />
                  {(() => {
                    const next = histories[i + 1];
                    const delta = (next?.final_price || 0) - (h.final_price || 0);
                    if (delta === 0) return null;
                    return <span style={{ fontSize: 11, fontWeight: 600, color: delta > 0 ? C.bad : C.good }}>
                      {delta > 0 ? "" : ""}{fmt(Math.abs(delta))}
                    </span>;
                  })()}
                </div>
              )}
            </div>
          );
        })}

        {/* Add button at end */}
        <div style={{ display: "flex", alignItems: "center", marginLeft: 8, marginTop: 2 }}>
          <button onClick={onAdd} style={{ width: 28, height: 28, borderRadius: "50%", border: `2px dashed ${C.lineStrong}`, background: C.surface, cursor: "pointer", color: C.faint, fontSize: 16, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center" }}
            title="Add price entry">+</button>
        </div>
      </div>
    </div>
  );
}

// ── add price history inline form ─────────────────────────────────────────────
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
    <ActionPanel accent={C.info} icon="calendar" title="New Price Entry" right={
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 12, color: C.muted }}>Final: <strong style={{ color: C.brand }}>{fmt(preview)}</strong></span>
        <Button onClick={onCancel} size="sm">Cancel</Button>
        <Button onClick={save} disabled={saving} variant="primary" size="sm">{saving ? "Saving…" : "Save"}</Button>
      </div>
    }>
      <PriceFields form={form} setForm={setForm} cols="1fr 1fr 1fr 1fr 2fr" showNotes />
      {err && <p style={{ color: C.bad, fontSize: 12, marginTop: 6 }}>{err}</p>}
    </ActionPanel>
  );
}

// ── SKU autocomplete dropdown ─────────────────────────────────────────────────
function SkuDropdown({ parentId, onSelect, unlinked = [] }) {
  const [q, setQ] = useState(""); const [open, setOpen] = useState(false);
  const ref = useRef();

  useEffect(() => {
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", h); return () => document.removeEventListener("mousedown", h);
  }, []);

  const sorted = nameSuggestions(parentId, unlinked.filter(s => !q || s.sku_id.toLowerCase().includes(q.toLowerCase())));
  const words = parentId.toLowerCase().split(/[_\-\s]+/).filter(w => w.length > 2);
  const isSugg = id => words.some(w => id.toLowerCase().includes(w));

  return (
    <div ref={ref} style={{ position: "relative", flex: 1, maxWidth: 300 }}>
      <Input value={q} onChange={e => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        placeholder="Type to search unlinked SKUs…" size="sm" />
      {open && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 300, background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, boxShadow: SHADOW.pop, maxHeight: 220, overflowY: "auto" }}>
          {sorted.length === 0
            ? <div style={{ padding: "12px 14px", fontSize: 12, color: C.faint }}>No unlinked SKUs</div>
            : sorted.map(s => (
              <div key={s.id ?? s.sku_id} onMouseDown={() => { onSelect(s.sku_id); setQ(""); setOpen(false); }}
                style={{ padding: "8px 14px", cursor: "pointer", fontSize: 12, display: "flex", justifyContent: "space-between", borderBottom: `1px solid ${C.sunken}` }}
 >
                <span style={{ fontFamily: MONO, fontWeight: 500, color: isSugg(s.sku_id) ? C.good : C.brand }}>
                  {isSugg(s.sku_id) && "★ "}{s.sku_id}
                </span>
                <span style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 11 }}>
                  {s.order_count > 0 && <span style={{ color: C.faint }}>{s.order_count}</span>}
                  {s.has_price
                    ? <span style={{ color: C.faint }}>{fmt(s.final_price)}</span>
                    : <Badge tone="good">NEW</Badge>}
                </span>
              </div>
            ))
          }
        </div>
      )}
    </div>
  );
}

// ── create child SKU form ─────────────────────────────────────────────────────
function CreateChildForm({ parentId, parentPrice, onSaved, onCancel }) {
  const [form, setForm] = useState({ sku_id: "", item_price: String(parentPrice?.item_price || ""), tax_percent: String(parentPrice?.tax_percent || "0"), packaging_cost: String(parentPrice?.packaging_cost || "0") });
  const [saving, setSaving] = useState(false); const [err, setErr] = useState(null);
  const preview = calcFinal(form.item_price, form.tax_percent, form.packaging_cost);

  const save = async () => {
    if (!form.sku_id.trim()) return setErr("SKU ID required.");
    if (parseFloat(form.item_price) <= 0) return setErr("Price required.");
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
    <ActionPanel accent={C.good} icon="add" title="Create New Child SKU" right={
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 12, color: C.muted }}>Final: <strong style={{ color: C.good }}>{fmt(preview)}</strong></span>
        <Button onClick={onCancel} size="sm">Cancel</Button>
        <Button onClick={save} disabled={saving} variant="primary" size="sm">{saving ? "Saving…" : "Create"}</Button>
      </div>
    }>
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr", gap: 8 }}>
        <Field label="SKU ID" required>
          <Input value={form.sku_id} onChange={e => setForm(f => ({ ...f, sku_id: e.target.value }))} placeholder="e.g. BOTTLE-RED-S" size="sm" />
        </Field>
        {[["Item Price (₹)", "item_price"], ["Tax %", "tax_percent"], ["Packaging (₹)", "packaging_cost"]].map(([label, key]) => (
          <Field label={label} key={key}>
            <Input type="number" step="0.01" value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} size="sm" />
          </Field>
        ))}
      </div>
      {err && <p style={{ color: C.bad, fontSize: 12, marginTop: 6 }}>{err}</p>}
    </ActionPanel>
  );
}

// ── parent card ───────────────────────────────────────────────────────────────
function ParentCard({ parent, notify, onLink, dragging, unlinked = [], onOptOut, masterItems = [], sales }) {
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState(null); // null | "history" | "link" | "create" | "edit" | "suggest" | "sheet" | "stock" | "photos" | "rename" | "bom" | "merge"
  const [dragOver, setDragOver] = useState(false);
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
  const [imageBroken, setImageBroken] = useState(false);
  const [renameValue, setRenameValue] = useState(parent.item_id);
  const [savingEdit, setSavingEdit] = useState(false);
  const [renameErr, setRenameErr] = useState("");
  const [renaming, setRenaming] = useState(false);

  const idPath = encodeURIComponent(parent.item_id);

  // Children + history load once the card is open; suggestions and the bill
  // of materials load only once their own panel is opened. Each is its own
  // SWR key (conditional — null disables the hook, same idiom as the old
  // "fetch only if X" gates), so opening/closing panels is instant on a
  // second visit and a write anywhere re-validates automatically via
  // invalidatePricing() rather than a manually threaded refresh callback.
  const { data: childrenData, isLoading: childrenLoading } = useSWR(
    open ? `${API}/parent-prices/${idPath}/children/` : null
  );
  const { data: historyData, isLoading: historyLoading } = useSWR(
    open ? `${API}/parent-prices/${idPath}/price-history/` : null
  );
  // The price panel: this product in every business of yours, with Meesho's ids and price beside our cost.
  const everywhereKey = open && panel === "sheet" ? `${API}/parent-prices/${idPath}/everywhere/` : null;
  const { data: everywhere, mutate: reloadEverywhere } = useSWR(everywhereKey);
  const { data: suggestData, isLoading: suggestLoading } = useSWR(
    panel === "suggest" ? `${API}/parent-prices/${idPath}/suggestions/` : null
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
  const photoInputRef = useRef(null);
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
    } catch { notify("err", "Could not save — network error."); }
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
    if (photoInputRef.current) photoInputRef.current.value = "";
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
        notify("err", d.error || "Could not build the zip.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } catch { notify("err", "Could not build the zip."); }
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

  // Counts come from the list payload, so the header is right before anything
  // is fetched; once loaded the fetched rows are the truth.
  const childCount     = children ? children.length : (parent.sku_count ?? 0);
  const historyCount   = histories ? histories.length : (parent.history_count ?? 0);
  const hasHistory     = historyCount > 0;
  const latestEntry    = histories && histories.length ? histories[histories.length - 1] : null;
  const componentCount = components ? components.length : (parent.component_count ?? 0);
  const hasComponents  = componentCount > 0;

  // Delivered-only sales for this group, from /parent-prices/sales/. Absent
  // entry = nothing delivered yet, which is a real answer, not missing data.
  const unitsSold   = sales?.units_sold || 0;
  const revenue     = sales?.revenue || 0;
  const lastSoldAgo = fmtAgo(sales?.last_sold);

  // A refresh may bring a new (or newly-working) image_url — give it another
  // chance instead of staying stuck on the "didn't load" badge forever.
  useEffect(() => { setImageBroken(false); }, [parent.image_url]);

  // Price trajectory summary text: "₹40 → ₹45 → ₹50"
  const trajectory = histories && histories.length > 1
    ? histories.map(h => fmt(h.final_price)).join(" → ")
    : null;

  const toggle = (p) => setPanel(prev => {
    const next = prev === p ? null : p;
    // Opening the Edit panel always starts from the price as it is right now,
    // not as it was when this card mounted.
    if (next === "edit") setEditForm(formFromParent());
    if (next === "rename") setRenameValue(parent.item_id);
    return next;
  });

  const deleteHistory = async pk => {
    if (!(await confirm("Remove this price entry?"))) return;
    const r = await fetch(`${API}/parent-prices/${idPath}/price-history/${pk}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", "Price entry removed."); invalidatePricing(); }
  };

  const linkSku = async skuId => {
    await onLink(skuId, parent.item_id);
    setPanel(null);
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
        notify("err", d.error || "Could not build the sheet.");
        return;
      }
      const written = res.headers.get("X-Rows-Written");
      const skipped = Number(res.headers.get("X-Rows-Skipped") || 0);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `msp_${b.business_name.replace(/[^A-Za-z0-9]+/g, "_")}_${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      notify("ok", `${b.business_name}'s sheet ready — ${written} row(s)` + (skipped ? `, ${skipped} skipped.` : "."));
    } catch { notify("err", "Could not build the sheet."); }
    finally { setSheetBusy(false); }
  };
  // Read every business's Meesho inventory again (ids, prices, stock), then show it.
  const syncMeesho = async () => {
    setSyncing(true);
    try {
      const res = await fetch(`${API}/parent-prices/${idPath}/everywhere/sync/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { notify("err", d.error || "Couldn't start the sync."); return; }
      notify("ok", "Reading Meesho's inventory — prices and ids update in a minute or two.");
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
        notify("err", d.error || d.detail || `Could not build the sheet (${res.status}).`);
        return;
      }
      const written = res.headers.get("X-Rows-Written");
      const skus = res.headers.get("X-Skus-Written");
      const missing = Number(res.headers.get("X-Skus-Missing") || 0);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${Number(stockCount) === 0 ? "stop" : `stock${stockCount}`}_${parent.item_id.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      notify("ok", `Sheet ready — ${written} line(s) across ${skus} SKU(s)`
        + (missing ? `, ${missing} left out (not in Meesho inventory).` : "."));
    } catch { notify("err", "Could not build the sheet."); }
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
        notify("ok", `${master.name} added to the recipe.`);
        setAddMasterId(""); setAddQty("1");
        invalidatePricing();
      } else {
        const e = await r.json().catch(() => ({}));
        notify("err", e.master_item_name?.[0] || "Could not add that item.");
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
        notify("err", d.name?.[0] || d.unit_price?.[0] || "Could not create that master item.");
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
    if (r.ok) { notify("ok", "Removed from the recipe."); invalidatePricing(); }
  };

  // ── drop-target handlers (drag a SKU chip from the tray onto this card) ──
  const canDrop = !!dragging;
  const handleDragOver = e => {
    if (!dragging) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!dragOver) setDragOver(true);
  };
  const handleDragLeave = e => {
    // only clear when leaving the card, not when moving over a child element
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setDragOver(false);
  };
  const handleDrop = e => {
    e.preventDefault();
    setDragOver(false);
    const skuId = e.dataTransfer.getData("text/plain");
    if (skuId) onLink(skuId, parent.item_id);
  };

  const unlinkSku = async skuId => {
    if (!(await confirm(`Unlink ${skuId}?`))) return;
    const r = await fetch(`${API}/final-prices/${encodeURIComponent(skuId)}/`, {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parent: null }),
    });
    if (r.ok) { notify("ok", `${skuId} unlinked.`); invalidatePricing(); }
    else notify("err", "Unlink failed.");
  };

  const deleteParent = async () => {
    if (!(await confirm(`Delete parent "${parent.item_id}" and unlink all ${childCount} SKUs?`))) return;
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
          ? `Parent updated — ${childCount} child SKU${childCount === 1 ? "" : "s"} repriced too.`
          : "Parent updated.");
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
      notify("err", "Update failed — network error.");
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
        setRenameErr(d.item_id?.[0] || d.error || d.detail || "Could not rename — that name may already be in use.");
      }
    } catch {
      setRenameErr("Network error.");
    } finally {
      setRenaming(false);
    }
  };

  return (
    <div
      onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}
      style={{
        background: dragOver ? C.goodSoft : C.surface,
        border: `${dragOver ? 2 : 1}px ${canDrop ? "dashed" : "solid"} ${dragOver ? C.good : canDrop ? C.brandLine : open ? C.infoLine : C.line}`,
        borderRadius: R.lg, overflow: "hidden",
        boxShadow: dragOver ? `0 0 0 4px ${C.goodSoft}` : "0 1px 4px rgba(0,0,0,0.05)",
      }}>

      {/* Drop hint overlay while a SKU is being dragged */}
      {dragOver && (
        <div style={{ padding: "8px 16px", background: C.good, color: C.surface, fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", gap: 8 }}>
          Drop to link into <span >{parent.item_id}</span>
        </div>
      )}

      {/* ── Card header — identity/price on row one, status badges and
          quick actions on row two, instead of one long wrapping line where
          a price could end up sandwiched between badges. ─────────────────── */}
      <div style={{ padding: "12px 16px", cursor: "pointer" }}
        onClick={() => { setOpen(o => !o); if (!open) setPanel(null); }}>

        {/* Row 1 — chevron, photo, identity, price */}
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: C.faint, minWidth: 14 }}>{<Icon name={open ? "down" : "right"} size={16} />}</span>

          {/* Photo — pasted Meesho catalog image, or a badge saying there isn't one */}
          {parent.image_url && !imageBroken ? (
            <img
              src={parent.image_url}
              alt=""
              onError={() => setImageBroken(true)}
              style={{ width: 34, height: 34, borderRadius: R.md, objectFit: "cover", border: `1px solid ${C.line}`, flexShrink: 0 }}
 />
          ) : (
            <Icon name="camera" size={18} style={{ color: C.lineStrong }} />
          )}

          <Badge title={parent.item_id} tone="brand" style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0, maxWidth: "100%" }}>
            {parent.item_id}
          </Badge>

          <span style={{ fontWeight: 600, fontSize: 16, color: C.ink, whiteSpace: "nowrap" }}>
            {fmt(parent.final_price)}
          </span>

          {trajectory && (
            <span style={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
              ({trajectory})
            </span>
          )}

          {latestEntry && (
            <span style={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
              since {fmtShortDate(latestEntry.effective_from)}
            </span>
          )}

          <div style={{ flex: 1, minWidth: 8 }} />

          {/* Quick-action buttons — visible in header, stop propagation */}
          {!open && (
            <div style={{ display: "flex", gap: 4 }} onClick={e => e.stopPropagation()}>
              <Button icon="add" onClick={() => { setOpen(true); setTimeout(() => setPanel("history"), 50); }}
 size="sm">Price</Button>
              <Button icon="add" onClick={() => { setOpen(true); setTimeout(() => setPanel("create"), 50); }}
 variant="primary" size="sm">SKU</Button>
            </div>
          )}
        </div>

        {/* Row 2 — what this group has actually SOLD, then its catalogue
            status. Units delivered sits first and loudest: on a pricing
            screen, "how many of these have I actually sold" is the number
            every price decision hangs off, and it was missing entirely. */}
        <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap", marginTop: 9, paddingLeft: 26 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: unitsSold > 0 ? C.good : C.lineStrong, lineHeight: 1 }}>
              {unitsSold.toLocaleString("en-IN")}
            </span>
            <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>
              units sold
            </span>
            {unitsSold === 0 && (
              <Badge tone="warn">
                never sold
              </Badge>
            )}
          </div>

          {revenue > 0 && (
            <div style={{ display: "flex", alignItems: "baseline", gap: 5 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: C.brand, lineHeight: 1 }}>
                {fmtCompact(revenue)}
              </span>
              <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>revenue</span>
            </div>
          )}

          {lastSoldAgo && (
            <span style={{ fontSize: 11, color: C.faint }}>
              last sold <strong style={{ color: C.ink2, fontWeight: 600 }}>{lastSoldAgo}</strong>
            </span>
          )}

          <div style={{ width: 1, height: 16, background: C.line }} />

          <Badge tone="info">
            {childCount} SKU{childCount !== 1 ? "s" : ""}
          </Badge>
          {hasHistory
            ? <Badge tone="brand">
                {historyCount} price {historyCount === 1 ? "entry" : "entries"}
              </Badge>
            : <Badge>
                no history
              </Badge>
          }
          {hasComponents && (
            <Badge title="This parent's price is computed from its bill of materials, not set by hand"
 tone="brand">
              {componentCount} ingredient{componentCount !== 1 ? "s" : ""}
            </Badge>
          )}
        </div>
      </div>

      {/* ── Expanded body ─────────────────────────────────────────────────────── */}
      {open && (
        <div style={{ borderTop: `1px solid ${C.sunken}` }}>

          {/* Action bar — the common actions on the left, record-management
              (rename/edit/delete) set apart on the right by the flexible
              spacer, same grouping as before, just visually tidier. */}
          <div style={{ display: "flex", gap: 6, padding: "10px 16px", background: C.subtle, flexWrap: "wrap", alignItems: "center" }}>
            <Button icon="close" onClick={() => toggle("history")} variant={panel === "history" ? "secondary" : "secondary"} size="sm">
              {panel === "history" ? "Cancel" : "Add Price Entry"}
            </Button>
            <Button icon="close" onClick={() => toggle("link")} variant={panel === "link" ? "secondary" : "secondary"} size="sm">
              {panel === "link" ? "Cancel" : "Link Existing SKU"}
            </Button>
            <Button icon="close" onClick={() => toggle("suggest")} variant={panel === "suggest" ? "soft" : "secondary"} size="sm">
              {panel === "suggest" ? "Cancel" : "Suggestions"}
            </Button>
            <Button icon="close"
              onClick={() => {
                toggle("sheet");
                // Default to everything that can actually go in the sheet.
                if (panel !== "sheet" && children) {
                  setSheetPick(Object.fromEntries(
                    children.filter((ch) => ch.meesho?.length).map((ch) => [ch.sku_id, true])));
                }
              }}
 variant={panel === "sheet" ? "secondary" : "secondary"} size="sm">
              {panel === "sheet" ? "Cancel" : "Price Sheet"}
            </Button>
            <Button icon="close"
              onClick={() => {
                toggle("stock");
                // Default to every SKU Meesho actually knows about — taking a
                // product off sale almost always means all of them.
                if (panel !== "stock" && children) {
                  setStockPick(Object.fromEntries(
                    children.filter((ch) => ch.meesho?.length).map((ch) => [ch.sku_id, true])));
                }
              }}
 variant={panel === "stock" ? "secondary" : "secondary"} size="sm">
              {panel === "stock" ? "Cancel" : "Stock Update"}
            </Button>
            <Button icon="close" onClick={() => toggle("photos")}
 variant={panel === "photos" ? "secondary" : "secondary"} size="sm">
              {panel === "photos" ? "Close" : `📷 Photos${photoCount ? ` (${photoCount})` : ""}`}
            </Button>
            <Button icon="close" onClick={() => toggle("create")} variant={panel === "create" ? "primary" : "secondary"} size="sm">
              {panel === "create" ? "Cancel" : "Create New SKU"}
            </Button>
            <Button icon="close" onClick={() => toggle("bom")} variant={panel === "bom" ? "soft" : "secondary"} size="sm">
              {panel === "bom" ? "Cancel" : "Bill of Materials"}
            </Button>
            <div style={{ flex: 1, minWidth: 8 }} />
            <div style={{ width: 1, alignSelf: "stretch", background: C.line, margin: "0 2px" }} />
            <Button icon="close" onClick={() => { setRenameValue(parent.item_id); setRenameErr(""); toggle("rename"); }}
 variant={panel === "rename" ? "soft" : "secondary"} size="sm">
              {panel === "rename" ? "Cancel" : "Rename"}
            </Button>
            <Button icon="close" onClick={() => toggle("edit")} variant={panel === "edit" ? "soft" : "secondary"} size="sm">
              {panel === "edit" ? "Cancel" : "Edit Price"}
            </Button>
            <Button icon="close" onClick={() => toggle("merge")} title="Two parents of the same product? Move all of this one's SKUs into the other."
 variant={panel === "merge" ? "soft" : "secondary"} size="sm">
              {panel === "merge" ? "Cancel" : "Merge"}
            </Button>
            <Button icon="trash" onClick={deleteParent} variant="danger" size="sm">Delete</Button>
          </div>

          {/* Panel area */}
          {panel && (
            <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.sunken}` }}>
              {panel === "merge" && (
                <MergePanel parent={parent} notify={notify} onDone={() => { setPanel(null); invalidatePricing(); }} />
              )}
              {panel === "rename" && (
                <ActionPanel accent={C.brand} icon="edit" title="Rename Parent SKU">
                  <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                    <div style={{ flex: 1 }}>
                      <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)}
 mono
                        onKeyDown={(e) => { if (e.key === "Enter") saveRename(); }} />
                      {renameErr && <p style={{ color: C.bad, fontSize: 12, marginTop: 6 }}>{renameErr}</p>}
                      <p style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>
                        All linked child SKUs stay linked — only the parent's name changes. Anything that
                        already recorded the old name in a past export or log keeps showing it as it was.
                      </p>
                    </div>
                    <Button onClick={saveRename} disabled={renaming} variant="primary" size="sm">
                      {renaming ? "Saving…" : "Save"}
                    </Button>
                  </div>
                </ActionPanel>
              )}
              {panel === "history" && (
                <AddHistoryForm parentId={parent.item_id}
                  onSaved={() => { setPanel(null); invalidatePricing(); notify("ok", "Price entry added."); }}
                  onCancel={() => setPanel(null)} />
              )}
              {panel === "link" && (
                <ActionPanel accent={C.info} icon="link" title="Link Existing SKU">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <p style={{ fontSize: 12, color: C.ink2, whiteSpace: "nowrap" }}>= name-match suggestions · or drag a SKU from the tray above</p>
                    <SkuDropdown parentId={parent.item_id} onSelect={linkSku} unlinked={unlinked} />
                  </div>
                </ActionPanel>
              )}
              {panel === "suggest" && (
                <ActionPanel accent={C.brand} icon="sparkle" title="Suggestions">
                  <p style={{ fontSize: 12, color: C.ink2, marginBottom: 9, lineHeight: 1.6 }}>
                    Unlinked SKUs whose words match this group — scored against the parent
                    name <em>and</em> the SKUs already in it. <strong>Not this one</strong> takes
                    a SKU out of every linking list for good.
                  </p>
                  {suggestLoading && suggestions === null ? (
                    <p style={{ fontSize: 12, color: C.faint }}>Looking for matches…</p>
                  ) : (suggestions || []).length === 0 ? (
                    <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic" }}>
                      Nothing unlinked looks like it belongs here.
                    </p>
                  ) : (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {suggestions.map(sg => (
                        <div key={sg.sku_id} style={{
                          display: "flex", alignItems: "center", gap: 9, padding: "7px 10px",
                          border: `1px solid ${C.line}`, borderRadius: R.md, background: C.surface }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 600,
                              color: sg.has_price ? C.brand : C.good, wordBreak: "break-all" }}>
                              {sg.sku_id}
                            </div>
                            <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginTop: 2,
                              fontSize: 11, color: C.faint }}>
                              <span>match {Math.round(sg.score * 100)}%</span>
                              {sg.matched?.length > 0 && <span>· {sg.matched.join(", ")}</span>}
                              {sg.order_count > 0 && <span>· 📦 {sg.order_count}</span>}
                              {!sg.has_price && <span style={{ color: C.good, fontWeight: 600 }}>· new</span>}
                            </div>
                          </div>
                          <Button onClick={() => acceptSuggestion(sg.sku_id)}
 size="sm">
                            Link
                          </Button>
                          <Button onClick={() => rejectSuggestion(sg.sku_id)}
                            title="Never link this SKU to any parent"
 size="sm">
                            Not this one
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </ActionPanel>
              )}
              {panel === "sheet" && (
                <ActionPanel accent={C.info} icon="doc" title="Price change — every business">
                  <p style={{ fontSize: 12, color: C.ink2, marginBottom: 10, lineHeight: 1.6 }}>
                    This product in every business of yours: what Meesho sells each SKU for now beside what it costs us.
                    Tick SKUs, set the new price, then download each business's sheet or send it to that business's Meesho —
                    catalog, product and variation ids are filled in from its own Meesho inventory.
                  </p>

                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 8, marginBottom: 10 }}>
                    {[["New selling price (MSP) *", "msp"], ["Wrong/defective (WDRP)", "wdrp"], ["MRP (optional)", "mrp"]].map(([label, key]) => (
                      <Field label={label} key={key}>
                        <Input type="number" step="0.01" value={sheetPrice[key]}
                          onChange={(e) => setSheetPrice((f) => ({ ...f, [key]: e.target.value }))}
 size="sm" />
                      </Field>
                    ))}
                  </div>

                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
                    <Button icon="refresh" onClick={syncMeesho} disabled={syncing} size="sm">
                      {syncing ? "Syncing with Meesho…" : "Sync with Meesho"}
                    </Button>
                    <Button onClick={() => setSheetPick({})} size="sm">Clear</Button>
                    <span style={{ fontSize: 11, color: C.faint }}>{Object.values(sheetPick).filter(Boolean).length} selected</span>
                  </div>

                  {!everywhere ? (
                    <p style={{ fontSize: 12, color: C.faint }}>Loading every business's SKUs…</p>
                  ) : everywhere.businesses.length === 0 ? (
                    <p style={{ fontSize: 12, color: C.muted }}>No SKUs under this parent in any business yet.</p>
                  ) : everywhere.businesses.map((b) => {
                    const listed = b.rows.filter((r) => r.meesho.length);
                    const picked = listed.filter((r) => sheetPick[`${b.business_id}|${r.sku_id}`]).length;
                    const msp = Number(sheetPrice.msp) || null;
                    return (
                      <div key={b.business_id} style={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden", marginBottom: 12 }}>
                        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "8px 10px", background: C.subtle,
                          borderBottom: `1px solid ${C.line}` }}>
                          <input type="checkbox" aria-label={`All of ${b.business_name}'s listed SKUs`}
                            checked={listed.length > 0 && picked === listed.length} disabled={!listed.length}
                            onChange={(e) => setSheetPick((p) => {
                              const n = { ...p };
                              listed.forEach((r) => { n[`${b.business_id}|${r.sku_id}`] = e.target.checked; });
                              return n;
                            })} />
                          <b style={{ fontSize: 13, color: C.ink }}>{b.business_name}</b>
                          {b.connected ? <Badge tone="good">Meesho connected</Badge> : <Badge>Meesho not connected</Badge>}
                          {!b.has_parent && <Badge tone="warn">no parent "{parent.item_id}" here</Badge>}
                          <span style={{ fontSize: 11, color: C.muted }}>
                            {b.syncing ? "syncing…" : b.meesho_read_at ? `Meesho read ${new Date(b.meesho_read_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })}` : "Meesho inventory not read yet"}
                          </span>
                          <span style={{ flex: 1 }} />
                          <Button icon="download" onClick={() => downloadSheet(b)} disabled={sheetBusy || !picked} size="sm">
                            Sheet ({picked})
                          </Button>
                          <Button icon="mail" onClick={() => openTicket(b)} disabled={!picked || !b.connected}
                            title={b.connected ? "" : "Connect this business's Meesho account first"}
 variant="soft" size="sm">Send to {b.business_name}…</Button>
                        </div>
                        {b.rows.map((r, i) => {
                          const key = `${b.business_id}|${r.sku_id}`;
                          const ready = r.meesho.length > 0;
                          return (
                            <label key={key} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "7px 10px",
                              background: i % 2 ? C.subtle : C.surface, borderBottom: `1px solid ${C.sunken}`,
                              cursor: ready ? "pointer" : "not-allowed", opacity: ready ? 1 : 0.6 }}>
                              <input type="checkbox" disabled={!ready} checked={!!sheetPick[key]} style={{ marginTop: 3 }}
                                onChange={() => setSheetPick((p) => ({ ...p, [key]: !p[key] }))} />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
                                  <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 600, color: C.ink, wordBreak: "break-all" }}>{r.sku_id}</span>
                                  {!r.linked && <Badge tone="warn">not linked to this parent in {b.business_name}</Badge>}
                                  <span style={{ fontSize: 11, color: C.ink2 }}>cost <b>{r.cost != null ? `₹${r.cost.toLocaleString("en-IN")}` : "—"}</b></span>
                                </div>
                                {!ready ? (
                                  <div style={{ fontSize: 11, color: C.warn, fontWeight: 600 }}>not in {b.business_name}'s Meesho inventory — sync, or it isn't listed there</div>
                                ) : r.meesho.map((m) => {
                                  const gap = m.selling_price != null && r.cost != null ? m.selling_price - r.cost : null;
                                  const newGap = msp != null && r.cost != null ? msp - r.cost : null;
                                  return (
                                    <div key={`${m.product_id}-${m.variation_id}`} style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11, color: C.muted, marginTop: 2 }}>
                                      <span>catalog <b style={{ color: C.ink2 }}>{m.catalog_id}</b> · product {m.product_id} · {m.variation} · variation {m.variation_id ?? "—"}</span>
                                      <span>Meesho <b style={{ color: C.ink }}>{m.selling_price != null ? `₹${m.selling_price.toLocaleString("en-IN")}` : "—"}</b></span>
                                      {gap != null && <span style={{ fontWeight: 600, color: gap >= 0 ? C.good : C.bad }}>{gap >= 0 ? "+" : "−"}₹{Math.abs(gap).toFixed(0)} over cost</span>}
                                      {newGap != null && <span style={{ fontWeight: 600, color: newGap >= 0 ? C.info : C.bad }}>new: {newGap >= 0 ? "+" : "−"}₹{Math.abs(newGap).toFixed(0)}</span>}
                                      <span>stock {m.inventory ?? "—"}</span>
                                      {m.archived && <Badge>paused</Badge>}
                                    </div>
                                  );
                                })}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    );
                  })}
                  <p style={{ fontSize: 11, color: C.faint, margin: 0 }}>
                    "Over cost" is Meesho's selling price minus our cost — before Meesho's commission and shipping, so the real margin is lower.
                  </p>
                  {ticketFor && (
                    <PriceTicketDialog base={API} what={`Parent ${parent.item_id} · ${ticketFor.business.name}`} rows={ticketFor.rows.length}
                      lockBusiness={ticketFor.business} send={sendTicket} onClose={() => setTicketFor(null)} />
                  )}
                </ActionPanel>
              )}
              {panel === "stock" && (() => {
                const picked = (children || []).filter((ch) => stockPick[ch.sku_id] && ch.meesho?.length);
                const lines = picked.reduce((n, ch) => n + ch.meesho.length, 0);
                const zero = stockMode === "zero";
                return (
                  <ActionPanel accent={zero ? C.bad : C.good} icon="inventory" title="Meesho Stock Update">
                    <p style={{ fontSize: 12, color: C.ink2, marginBottom: 10, lineHeight: 1.6 }}>
                      Set the stock for every SKU under this parent in one go and download
                      Meesho's own inventory sheet. <strong>0 takes the product off sale</strong> —
                      the quick way to stop a whole product. Catalog id, product id and variation
                      are filled in from your inventory upload.
                    </p>

                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
                      <Button onClick={() => setStockMode("zero")}
 variant={zero ? "danger" : "secondary"} size="sm">
                        0 — stop selling
                      </Button>
                      <Button onClick={() => setStockMode("qty")}
 variant={!zero ? "primary" : "secondary"} size="sm">
                        Set a quantity
                      </Button>
                      {!zero && (
                        <Input type="number" min="0" step="1" value={stockQty} autoFocus
                          onChange={(e) => setStockQty(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") downloadStockSheet(); }}
                          placeholder="e.g. 50"
 size="sm" style={{ width: 110 }} />
                      )}
                    </div>

                    {children === null ? (
                      <p style={{ fontSize: 12, color: C.faint }}>Loading SKUs…</p>
                    ) : (
                      <div style={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden", marginBottom: 10 }}>
                        {children.map((ch, i) => {
                          const ready = !!ch.meesho?.length;
                          return (
                            <label key={ch.sku_id} style={{
                              display: "flex", alignItems: "center", gap: 8, padding: "7px 10px",
                              background: i % 2 ? C.subtle : C.surface, borderBottom: `1px solid ${C.sunken}`,
                              cursor: ready ? "pointer" : "not-allowed", opacity: ready ? 1 : 0.55 }}>
                              <input type="checkbox" disabled={!ready}
                                checked={!!stockPick[ch.sku_id]}
                                onChange={() => setStockPick((p) => ({ ...p, [ch.sku_id]: !p[ch.sku_id] }))} />
                              <span style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 12,
                                fontWeight: 600, color: C.ink, wordBreak: "break-all" }}>
                                {ch.sku_id}
                              </span>
                              {ready ? (
                                <span style={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
                                  catalog {ch.meesho[0].catalog_id}
                                  {ch.meesho.length > 1 ? ` · ${ch.meesho.length} variations` : ""}
                                </span>
                              ) : (
                                <span style={{ fontSize: 11, color: C.warn, fontWeight: 600, whiteSpace: "nowrap" }}>
                                  not in Meesho inventory
                                </span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    )}

                    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <Button icon="download" onClick={downloadStockSheet} disabled={stockBusy}
 variant={zero ? "danger" : "primary"} size="sm">
                        {stockBusy ? "Building…" : zero ? "Download stop-sale sheet" : "Download stock sheet"}
                      </Button>
                      <Button onClick={() => setStockPick({})} size="sm">Clear</Button>
                      <span style={{ fontSize: 11, color: C.faint }}>
                        {picked.length} SKU{picked.length === 1 ? "" : "s"} · {lines} sheet line{lines === 1 ? "" : "s"}
                        {lines > picked.length ? " (some have several variations)" : ""}
                      </span>
                    </div>
                    <p style={{ fontSize: 11, color: C.muted, marginTop: 8 }}>
                      Nothing is sent to Meesho from here — upload the downloaded file on Meesho's
                      bulk inventory page.
                    </p>
                  </ActionPanel>
                );
              })()}
              {panel === "photos" && (
                <ActionPanel accent={C.info} icon="camera" title="Photos" right={
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {photos?.length ? (
                      <>
                        <Button
                          onClick={() => {
                            navigator.clipboard?.writeText(photos.map((ph) => ph.public_url).join("\n"))
                              .then(() => notify("ok", `Copied ${photos.length} link(s) — paste them into Bulk Listing.`))
                              .catch(() => notify("err", "Could not copy — your browser blocked clipboard access."));
                          }}
 size="sm">
                          Copy all links
                        </Button>
                        <Button icon="download" onClick={downloadPhotosZip} disabled={photosZipBusy}
                          title={`Download all ${photos.length} photo(s) as one zip`}
 size="sm">
                          {photosZipBusy ? "Zipping…" : "Download all"}
                        </Button>
                      </>
                    ) : null}
                    {storageConfig?.enabled && (
                      <Button icon="upload" onClick={() => photoInputRef.current?.click()} disabled={!!photoUpload?.active}
                        title={`Uploads into a folder named ${parent.item_id}`}
 variant="primary" size="sm">
                        {photoUpload?.active ? "Uploading…" : "Upload photos"}
                      </Button>
                    )}
                    <input ref={photoInputRef} type="file" multiple accept={UPLOADABLE_TYPES.join(",")}
                      style={{ display: "none" }} onChange={(e) => uploadPhotos(e.target.files)} />
                  </div>
                }>
                  {/* Picture by link — alongside the upload button, so a parent can have either. */}
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
                    <label className="ui-field__label" style={{ margin: 0 }}>Image link</label>
                    <Input value={photoLink} onChange={(e) => setPhotoLink(e.target.value)}
                      placeholder="https://images.meesho.com/images/products/…"
                      onKeyDown={(e) => { if (e.key === "Enter") saveImageLink(); }}
 size="sm" mono style={{ flex: "1 1 280px" }} />
                    <ImageUrlPreview url={photoLink} size={36} />
                    <Button onClick={saveImageLink} disabled={savingLink || photoLink.trim() === (parent.image_url || "")}
 variant="primary" size="sm">
                      {savingLink ? "Saving…" : "Save link"}
                    </Button>
                  </div>
                  {storageConfig && !storageConfig.enabled && (
                    <p style={{ fontSize: 12, color: storageConfig.problem ? C.bad : C.muted, marginBottom: 10 }}>
                      {storageConfig.problem
                        ? `Photo upload is set up but can't work: ${storageConfig.problem}`
                        : "Photo upload isn't set up on this server yet, so photos can't be added here."}
                    </p>
                  )}
                  {photoUpload?.active && (
                    <div style={{ marginBottom: 12 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>
                        Uploading {photoUpload.done} of {photoUpload.total} into <code>{parent.item_id}</code>…
                      </div>
                      <div style={{ height: 5, background: C.sunken, borderRadius: R.full, marginTop: 6, overflow: "hidden" }}>
                        <div style={{ height: "100%", background: C.info, borderRadius: R.full,
                          width: `${Math.max(6, photoUpload.total ? (photoUpload.done / photoUpload.total) * 100 : 0)}%` }} />
                      </div>
                    </div>
                  )}
                  {photoUpload?.result && (() => {
                    const r = photoUpload.result;
                    const good = r.ok && !r.failed;
                    return (
                      <div style={{ marginBottom: 12, padding: "8px 11px", borderRadius: R.md, fontSize: 12, lineHeight: 1.6,
                        background: good ? C.goodSoft : C.badSoft, color: good ? C.good : C.bad,
                        border: `1px solid ${good ? C.goodLine : C.badLine}`,
                        display: "flex", gap: 10, alignItems: "flex-start" }}>
                        <div style={{ flex: 1 }}>
                          {!r.ok ? (
                            <>Nothing uploaded — {r.error}</>
                          ) : (
                            <>
                              <b>{r.linked} photo{r.linked === 1 ? "" : "s"}</b> in folder <code>{r.folder}</code>
                              {r.alreadyStored > 0 && <> ({r.alreadyStored} already stored, reused)</>}
                              {r.failed > 0 && <> · <b>{r.failed} failed</b>{r.reason && <> — {r.reason}</>}</>}
                            </>
                          )}
                          {r.rejected?.length > 0 && (
                            <div style={{ color: C.warn }}>Skipped: {r.rejected.join("; ")}</div>
                          )}
                        </div>
                        <button onClick={() => setPhotoUpload(null)} title="Dismiss"
                          style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 14 }}></button>
                      </div>
                    );
                  })()}
                  {photosLoading && photos === null ? (
                    <p style={{ fontSize: 12, color: C.faint }}>Loading photos…</p>
                  ) : !photos?.length ? (
                    <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic" }}>
                      No photos yet. {storageConfig?.enabled ? "Use ⬆ Upload photos above, or crop" : "Crop"} this
                      product's photos in the Quadrant Cropper and choose this parent when you download.
                    </p>
                  ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(96px, 1fr))", gap: 10 }}>
                      {photos.map((ph) => (
                        <a key={ph.id} href={ph.public_url} target="_blank" rel="noreferrer"
                          title={`#${ph.image_no}${ph.product_name ? ` · ${ph.product_name}` : ""} — open full size`}
                          style={{ textDecoration: "none", color: "inherit" }}>
                          <img src={ph.public_url} alt={`#${ph.image_no}`} loading="lazy"
                            onError={(e) => { e.currentTarget.style.opacity = 0.2; }}
                            style={{ width: "100%", aspectRatio: "1 / 1", objectFit: "cover", borderRadius: R.md,
                              border: `1px solid ${C.line}`, background: C.subtle, display: "block" }} />
                          <div style={{ fontSize: 11, fontWeight: 600,
                            color: C.ink2, marginTop: 3, textAlign: "center" }}>
                            #{ph.image_no}
                          </div>
                        </a>
                      ))}
                    </div>
                  )}
                </ActionPanel>
              )}
              {panel === "create" && (
                <CreateChildForm parentId={parent.item_id} parentPrice={parent}
                  onSaved={() => { setPanel(null); invalidatePricing(); notify("ok", "Child SKU created."); }}
                  onCancel={() => setPanel(null)} />
              )}
              {panel === "edit" && (
                <ActionPanel accent={C.warn} icon="edit" title="Direct Price Override" right={
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <span style={{ fontSize: 12, color: C.muted }}>Preview: <strong style={{ color: C.brand }}>{fmt(calcFinal(editForm.item_price, editForm.tax_percent, editForm.packaging_cost))}</strong>
                    </span>
                    <Button onClick={saveEdit} disabled={savingEdit} variant="primary" size="sm">
                      {savingEdit ? "Saving…" : "Save"}
                    </Button>
                  </div>
                }>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
                    {[["Item Price (₹)", "item_price"], ["Tax %", "tax_percent"], ["Packaging (₹)", "packaging_cost"]].map(([label, key]) => {
                      const autoPriced = key === "item_price" && hasComponents;
                      return (
                        <Field label={<>{label}{autoPriced ? " (auto)" : ""}</>} key={key}>
                          <Input type="number" step="0.01" value={editForm[key]} disabled={autoPriced}
                            onChange={e => setEditForm(f => ({ ...f, [key]: e.target.value }))}
 size="sm" style={autoPriced ? { background: C.sunken, color: C.muted, cursor: "not-allowed" } : {}} />
                        </Field>
                      );
                    })}
                  </div>
                  {/* The rule the profit report follows, said where the price is
                      changed — so raising a price never looks like it rewrote
                      last month's profit. */}
                  <p style={{ fontSize: 11, color: C.muted, marginTop: 8, lineHeight: 1.6 }}>
                    Applies to orders placed from <b>today ({new Date().toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })})</b>.
                    Orders placed before today keep the price they were sold at — both are kept in this
                    parent's price history. To date a change differently, use <b>Add Price Entry</b>.
                  </p>
                  {hasComponents && (
                    <p style={{ fontSize: 11, color: C.muted, marginTop: 6 }}>
                      Item price is computed from this parent's <button onClick={() => setPanel("bom")}
                        style={{ background: "none", border: "none", padding: 0, color: C.brand, fontWeight: 600, cursor: "pointer", fontSize: 11, textDecoration: "underline" }}>
                        bill of materials
                      </button> — change the ingredients there, not here.
                    </p>
                  )}
                  <div style={{ display: "flex", gap: 10, alignItems: "flex-end", marginTop: 10 }}>
                    <div style={{ flex: 1 }}>
                      <label className="ui-field__label">Photo — Meesho catalog image URL</label>
                      <Input value={editForm.image_url} onChange={e => setEditForm(f => ({ ...f, image_url: e.target.value }))}
                        placeholder="https://images.meesho.com/images/products/..."
 size="sm" mono />
                      <p style={{ fontSize: 11, color: C.muted, marginTop: 4 }}>
                        Paste the image URL from the product's Meesho listing — nothing is uploaded or stored
                        beyond the link. Leave blank to show the "no image" badge instead.
                      </p>
                    </div>
                    <ImageUrlPreview url={editForm.image_url} />
                  </div>
                </ActionPanel>
              )}
              {panel === "bom" && (
                <ActionPanel accent={C.brand} icon="layers" title="Bill of Materials">
                  <p style={{ fontSize: 12, color: C.ink2, marginBottom: 10, lineHeight: 1.6 }}>
                    Build this parent's price from items in your <strong>Master Pricing</strong> list — e.g. 2x
                    Katori + 1x Plate. Item price becomes the sum automatically, and stays that way: raise
                    Katori's price anywhere and this updates on its own.
                  </p>
                  {panel === "bom" && components === null ? (
                    <p style={{ fontSize: 12, color: C.faint }}>Loading…</p>
                  ) : (
                    <>
                      {components && components.length > 0 && (
                        <div style={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden", marginBottom: 10, background: C.surface }}>
                          {components.map((c, i) => (
                            <div key={c.id} style={{
                              display: "flex", alignItems: "center", gap: 8, padding: "7px 10px",
                              background: i % 2 ? C.subtle : C.surface, borderBottom: `1px solid ${C.sunken}`,
                            }}>
                              <ImageUrlThumb url={c.master_item_image_url} size={26} />
                              <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 500, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                {c.master_item_name}
                              </span>
                              <span style={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
                                {c.master_item_unit_price != null ? fmt(c.master_item_unit_price) : "no price yet"} ×
                              </span>
                              <Input type="number" step="0.001" min="0" defaultValue={c.quantity}
                                onBlur={e => { const v = e.target.value; if (v && Number(v) !== Number(c.quantity)) updateComponentQty(c.id, v); }}
 size="sm" style={{ width: 56, textAlign: "center" }} />
                              <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2, width: 72, textAlign: "right" }}>
                                {c.line_total != null ? fmt(c.line_total) : "—"}
                              </span>
                              <button onClick={() => removeComponent(c.id)} title="Remove"
                                style={{ background: "none", border: "none", color: C.bad, cursor: "pointer", fontSize: 14, padding: "0 2px" }}>×</button>
                            </div>
                          ))}
                        </div>
                      )}

                      {!showNewMaster ? (
                        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                          {masterItems.length > 0 && (
                            <Select value={addMasterId} onChange={e => setAddMasterId(e.target.value)}
 size="sm" style={{ flex: "1 1 200px" }}>
                              <option value="">— pick a master item —</option>
                              {masterItems
                                .filter(m => !components?.some(c => c.master_item === m.id))
                                .map(m => (
                                  <option key={m.id} value={m.id}>
                                    {m.name}{m.unit_price != null ? ` (${fmt(m.unit_price)})` : " (no price yet)"}
                                  </option>
                                ))}
                            </Select>
                          )}
                          {masterItems.length > 0 && (
                            <div style={{ flex: "0 0 90px" }}>
                              <Input type="number" step="0.001" min="0" placeholder="Qty" value={addQty}
                                onChange={e => setAddQty(e.target.value)} size="sm" />
                            </div>
                          )}
                          {masterItems.length > 0 && (
                            <Button icon="add" onClick={addComponent} disabled={!addMasterId || bomBusy} variant="primary" size="sm">
                              {bomBusy ? "Adding…" : "Add"}
                            </Button>
                          )}
                          <Button icon="inventory" onClick={() => setShowNewMaster(true)} size="sm">
                            New master item…
                          </Button>
                        </div>
                      ) : (
                        <div style={{ padding: "10px 12px", borderRadius: R.md, background: C.subtle, border: `1px dashed ${C.lineStrong}` }}>
                          <p style={{ fontSize: 11, fontWeight: 600, color: C.ink2, marginBottom: 8 }}>
                            New master item — skips the Master Pricing tab
                          </p>
                          <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                            <Field label="Name" required style={{ flex: "1 1 140px" }}>
                              <Input value={newMaster.name} onChange={e => setNewMaster(f => ({ ...f, name: e.target.value }))}
                                placeholder="e.g. Katori" size="sm"
                                onKeyDown={e => { if (e.key === "Enter") createMasterItem(); }} />
                            </Field>
                            <Field label="Price (₹)" style={{ flex: "0 0 100px" }}>
                              <Input type="number" step="0.01" value={newMaster.unit_price}
                                onChange={e => setNewMaster(f => ({ ...f, unit_price: e.target.value }))} size="sm" />
                            </Field>
                            <Field label="Image URL" style={{ flex: "1 1 160px" }}>
                              <Input value={newMaster.image_url} onChange={e => setNewMaster(f => ({ ...f, image_url: e.target.value }))}
                                placeholder="optional" size="sm" mono />
                            </Field>
                            <ImageUrlPreview url={newMaster.image_url} size={36} />
                            <Button onClick={createMasterItem} disabled={!newMaster.name.trim() || newMasterBusy} variant="primary" size="sm">
                              {newMasterBusy ? "Creating…" : "Create"}
                            </Button>
                            <Button onClick={() => setShowNewMaster(false)} size="sm">Cancel</Button>
                          </div>
                        </div>
                      )}
                      {masterItems.length === 0 && !showNewMaster && (
                        <p style={{ fontSize: 11, color: C.faint, marginTop: 6, fontStyle: "italic" }}>
                          No master items yet — create your first one right here.
                        </p>
                      )}
                    </>
                  )}
                </ActionPanel>
              )}
            </div>
          )}

          {/* Price timeline */}
          <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}` }}>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 12 }}>Price History</p>
            {historyLoading && histories === null
              ? <p style={{ fontSize: 12, color: C.faint }}>Loading price history…</p>
              : <PriceTimeline histories={histories || []} onDelete={deleteHistory} onAdd={() => setPanel("history")} />}
          </div>

          {/* Child SKUs — compact table */}
          <div style={{ padding: "14px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <p style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>
                Child SKUs
                <Badge tone="info" style={{ marginLeft: 8, textTransform: "none" }}>
                  {childCount}
                </Badge>
              </p>
            </div>

            {childrenLoading && children === null ? (
              <p style={{ fontSize: 12, color: C.faint }}>Loading child SKUs…</p>
            ) : childCount > 0 ? (

                <Table>
                  <thead>
                    <tr>
                      <th>SKU ID</th>
                      <Th num title="Units delivered — the SKUs that actually sold">Sold</Th>
                      <Th num>Orders</Th>
                      <Th num>Item Price</Th>
                      <Th num>Tax %</Th>
                      <Th num>Final Price</Th>
                      <th style={{ width: 60 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {(children || []).map((ch, i) => (
                      <tr key={ch.id ?? ch.sku_id}>
                        <td>
                          <Badge tone="info">
                            ↳ {ch.sku_id}
                          </Badge>
                        </td>
                        <Td num strong tone={ch.units_sold ? "good" : undefined}>
                          {(ch.units_sold || 0).toLocaleString("en-IN")}
                        </Td>
                        <Td num tone={undefined}>
                          {ch.order_count || 0}
                        </Td>
                        {/* A child can carry its own price; falling back to the
                            parent's is what happens when it has never been set. */}
                        <Td num>{fmt(ch.item_price ?? parent.item_price)}</Td>
                        <Td num muted>{ch.tax_percent ?? parent.tax_percent ?? 0}%</Td>
                        <Td num>
                          <span style={{ fontWeight: 600, color: C.brand }}>{fmt(ch.final_price ?? parent.final_price)}</span>
                        </Td>
                        <td style={{ textAlign: "center" }}>
                          <button onClick={() => unlinkSku(ch.sku_id)} style={{ background: "none", border: "none", cursor: "pointer", color: C.lineStrong, fontSize: 14, padding: "2px 6px", borderRadius: R.sm }}
                            onMouseEnter={e => e.target.style.color = C.bad}
                            onMouseLeave={e => e.target.style.color = C.lineStrong}
                            title="Unlink"></button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>

            ) : (
              <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic" }}>
                No child SKUs linked — use "Link Existing SKU" or "Create New SKU" above.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── add parent form ───────────────────────────────────────────────────────────
// India's GST slabs, offered as a choice so a typo can't mis-tax a parent.
// The server accepts any whole number 0–28 (clean_new_parent_pricing).
const GST_SLABS = ["0", "3", "5", "12", "18", "28"];

/**
 * Merge this parent into another of the same product: every SKU of this one —
 * and its stock, tasks, listings, pauses and product page — moves under the
 * one picked, at that parent's price, and this one is removed. Shows what will
 * happen first (server: parent_merge.preview), then asks once more.
 */
function MergePanel({ parent, notify, onDone }) {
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
    if (!(await confirm(`Merge ${parent.item_id} into ${target}?\n\nAll ${pv.source.skus.length} SKUs move to ${target} at its price, and ${parent.item_id} is removed. This can't be undone.`))) return;
    setBusy(true); setErr("");
    try {
      const r = await fetch(`${API}/parent-merge/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: parent.item_id, target }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Merge failed (${r.status}).`);
      notify("ok", `${parent.item_id} merged into ${target} — ${pv.source.skus.length} SKU(s) moved.`);
      onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const side = (title, p, tone) => (
    <div style={{ flex: "1 1 220px", minWidth: 0, border: `1px solid ${tone}`, borderRadius: R.md, padding: 10, background: C.surface }}>
      <div style={{ fontSize: 11, fontWeight: 600, color: tone }}>{title}</div>
      <div style={{ fontWeight: 700, fontSize: 14, color: C.ink, wordBreak: "break-all" }}>{p.item_id}</div>
      <div style={{ fontSize: 12, color: C.ink2, marginTop: 4, lineHeight: 1.6 }}>
        Price {money(p.price.final_price)} <span style={{ color: C.faint }}>(item {money(p.price.item_price)})</span><br />
        {Array.isArray(p.skus) ? p.skus.length : p.skus} SKUs · {p.history} price change{p.history === 1 ? "" : "s"}
        {p.paused ? " · paused" : ""}{p.product ? " · product page" : ""}
      </div>
    </div>
  );

  return (
    <ActionPanel accent={C.brand} icon="refresh" title="Merge into another parent">
      <div style={{ fontSize: 13, color: C.ink2, marginBottom: 8, lineHeight: 1.5 }}>
        Two parents for the same product? Pick the one to <b>keep</b>. Every SKU of <b >{parent.item_id}</b> moves
        under it at its price — with the stock, tasks, listings and pauses — and <b >{parent.item_id}</b> is removed.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Input value={q} onChange={(e) => { setQ(e.target.value); setTarget(""); }} placeholder="Search the parent to keep…" autoFocus
 style={{ flex: "1 1 220px", minWidth: 0 }} />
      </div>
      {!target && term && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
          {options.length === 0 ? <span style={{ fontSize: 12, color: C.faint }}>{found ? "No other parent matches." : "Searching…"}</span>
            : options.map((p) => (
              <Button key={p.item_id} onClick={() => { setTarget(p.item_id); setQ(p.item_id); }}
 size="sm">{p.item_id}</Button>
            ))}
        </div>
      )}
      {target && (
        <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
          {isLoading && <span style={{ fontSize: 12, color: C.faint }}>Checking…</span>}
          {pvErr && <span style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>Couldn't check this merge.</span>}
          {pv && (
            <>
              <div style={{ display: "flex", gap: 8, alignItems: "stretch", flexWrap: "wrap" }}>
                {side("Merge (removed)", pv.source, C.bad)}
                <div style={{ alignSelf: "center", fontSize: 20, color: C.faint }}>→</div>
                {side("Keep", pv.target, C.good)}
              </div>
              <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.6 }}>
                Moves to <b >{target}</b>: {pv.source.skus.join(", ") || "no SKUs"}.
                {pv.price_changes.length > 0 && <> <b style={{ color: C.warn }}>{pv.price_changes.length} SKU{pv.price_changes.length === 1 ? "" : "s"} change price</b> to {money(pv.target.price.final_price)}.</>}
                {(pv.source.purchases + pv.source.adjustments + pv.source.packed) > 0 && <> Stock entries move too ({pv.source.purchases} purchases, {pv.source.adjustments} adjustments, {pv.source.packed} packing).</>}
                {pv.target.history > 0 && pv.source.history > 0 && <> {target}'s price history is kept; {parent.item_id}'s {pv.source.history} change{pv.source.history === 1 ? " is" : "s are"} dropped.</>}
                {pv.also_in.length > 0 && <> Also merged in {pv.also_in.map((b) => b.business).join(", ")} (shared pricing).</>}
              </div>
              {pv.blocked && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{pv.blocked}</div>}
              {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}
              <div>
                <Button onClick={go} disabled={busy || !!pv.blocked} variant="danger" size="sm">
                  {busy ? "Merging…" : `⇄ Merge ${pv.source.skus.length} SKU${pv.source.skus.length === 1 ? "" : "s"} into ${target}`}</Button>
              </div>
            </>
          )}
        </div>
      )}
    </ActionPanel>
  );
}

function AddParentForm({ onSaved, onCancel, notify }) {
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
  const ready = Object.keys(problems()).length === 0;

  const save = async () => {
    const p = problems();
    setFieldErrs(p);
    if (Object.keys(p).length) return setErr("Fill in every field marked *.");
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
            notify("err", `"${name}" was created, but its image didn't upload (${up.error}). Paste a link in Direct Price Override to finish.`);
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
      setErr(Object.values(e).flat().join(" ") || `Could not create (${res.status}).`);
    } catch {
      setErr("Could not create — network error.");
    } finally {
      setSaving(false);
    }
  };

  const fieldStyle = (key) => (fieldErrs[key] ? { ...S.inp, borderColor: C.bad } : S.inp);
  const fieldErr = (key) => fieldErrs[key] && (
    <div style={{ fontSize: 11, color: C.bad, marginTop: 3, fontWeight: 500 }}>{fieldErrs[key]}</div>
  );
  const set = (key) => (e) => { setForm((f) => ({ ...f, [key]: e.target.value })); setFieldErrs((fe) => ({ ...fe, [key]: undefined })); };

  return (
    <div style={{ background: C.surface, border: `2px solid ${C.brand}`, borderRadius: R.lg, padding: "18px 20px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, flexWrap: "wrap", gap: 10 }}>
        <p style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>New Parent SKU</p>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 13, color: C.muted }}>Final price: <strong style={{ color: C.brand, fontSize: 16 }}>{ready ? fmt(preview) : "—"}</strong>
          </span>
          <Button onClick={onCancel} >Cancel</Button>
          <Button onClick={save} disabled={saving} variant="primary" style={!ready ? { opacity: 0.55 } : {}}>
            {saving ? "Creating…" : "Create Parent"}
          </Button>
        </div>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr 1fr", gap: 12 }}>
        <div>
          <label className="ui-field__label">Parent ID *</label>
          <input value={form.item_id} onChange={set("item_id")} placeholder="e.g. copper_bottle" style={fieldStyle("item_id")} />
          {fieldErr("item_id")}
        </div>
        <div>
          <label className="ui-field__label">Item Price (₹) *</label>
          <input type="text" inputMode="decimal" value={form.item_price} onChange={set("item_price")} style={fieldStyle("item_price")} />
          {fieldErr("item_price")}
        </div>
        <div>
          <label className="ui-field__label">Tax % *</label>
          <select value={form.tax_percent} onChange={set("tax_percent")} style={fieldStyle("tax_percent")}>
            <option value="">Choose…</option>
            {GST_SLABS.map((t) => <option key={t} value={t}>{t}%</option>)}
          </select>
          {fieldErr("tax_percent")}
        </div>
        <div>
          <label className="ui-field__label">Packaging (₹) *</label>
          <input type="text" inputMode="decimal" value={form.packaging_cost} onChange={set("packaging_cost")}
            placeholder="0 if none" style={fieldStyle("packaging_cost")} />
          {fieldErr("packaging_cost")}
        </div>
      </div>
      <div style={{ marginTop: 12 }}>
        <ParentImageInput value={img} error={fieldErrs.image_url}
          onChange={(v) => { setImg(v); setFieldErrs((fe) => ({ ...fe, image_url: undefined })); }} />
      </div>
      {err && <p style={{ color: C.bad, fontSize: 12, marginTop: 8 }}>{err}</p>}
    </div>
  );
}

// ── draggable unlinked-SKU chip ───────────────────────────────────────────────
function SkuChip({ sku, dragging, onDragStart, onDragEnd }) {
  const isDragging = dragging === sku.sku_id;
  const isNew = !sku.has_price;
  return (
    <div
      draggable
      onDragStart={e => { e.dataTransfer.setData("text/plain", sku.sku_id); e.dataTransfer.effectAllowed = "move"; onDragStart(sku.sku_id); }}
      onDragEnd={onDragEnd}
      title={`Drag "${sku.sku_id}" onto a parent card to link it${sku.order_count ? ` · ${sku.order_count} order(s)` : ""}`}
      style={{
        display: "inline-flex", alignItems: "center", gap: 6,
        padding: "5px 10px", borderRadius: R.md, cursor: "grab",
        background: isDragging ? C.brand : C.surface,
        border: `1px solid ${isNew ? C.goodLine : C.brandLine}`,
        opacity: isDragging ? 0.6 : 1,
        userSelect: "none",
      }}>
      <span style={{ fontSize: 11, color: C.lineStrong }}>⠿</span>
      <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 500, color: isDragging ? C.surface : isNew ? C.good : C.brand }}>
        {sku.sku_id}
      </span>
      {isNew
        ? <Badge>NEW</Badge>
        : <span style={{ fontSize: 11, color: C.faint }}>{fmt(sku.final_price)}</span>}
      {sku.order_count > 0 && (
        <span style={{ fontSize: 11, color: isDragging ? C.surface : C.faint, whiteSpace: "nowrap" }}>{sku.order_count}</span>
      )}
    </div>
  );
}

// ── create a NEW parent group FROM an existing child SKU ──────────────────────
// Opens as a focused modal. Parent name defaults to the SKU id, pricing is
// pre-filled from the SKU's own price when it has one. On save the backend
// creates the parent and links this SKU to it in one atomic step.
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

  const set = (key, v) => setForm(f => ({ ...f, [key]: v }));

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
          if (!up.ok) { setErr(`"${name}" was created, but its image didn't upload (${up.error}). Paste a link in Direct Price Override to finish.`); setSaving(false); return; }
        }
        onSaved(name);
        return;
      }
      const e = await res.json().catch(() => ({}));
      setErr(e.error || Object.values(e).flat().join(" ") || "Could not create parent.");
    } catch {
      setErr("Network error.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div onClick={onCancel} style={{
      position: "fixed", inset: 0, background: "rgba(15,12,24,0.45)", zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center", padding: 20,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        background: C.surface, borderRadius: R.lg, width: "min(560px, 100%)",
        overflow: "hidden",
        border: `1px solid ${C.line}`,
      }}>
        {/* Header */}
        <div style={{ padding: "16px 20px", background: C.goodSoft, borderBottom: `1px solid ${C.goodLine}` }}>
          <p style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>New Parent from SKU</p>
          <p style={{ fontSize: 12, color: C.ink2, marginTop: 2 }}>
            Promote <span style={{ fontFamily: MONO, fontWeight: 600, color: C.good }}>{sku.sku_id}</span> into a new parent group — it'll be linked automatically.
          </p>
        </div>

        {/* Body */}
        <div style={{ padding: "18px 20px" }}>
          <div style={{ marginBottom: 12 }}>
            <label className="ui-field__label">Parent Group Name *</label>
            <Input value={form.parent_id} onChange={e => set("parent_id", e.target.value)}
              placeholder="e.g. copper_bottle" />
            <p style={{ fontSize: 11, color: C.faint, marginTop: 4 }}>Defaults to the SKU id — rename it to group more SKUs under this parent.</p>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            {[["Item Price (₹) *", "item_price"], ["Tax %", "tax_percent"], ["Packaging (₹)", "packaging_cost"]].map(([label, key]) => (
              <Field label={label} key={key}>
                <Input type="number" step="0.01" value={form[key]} onChange={e => set(key, e.target.value)} size="sm" />
              </Field>
            ))}
          </div>
          <div style={{ marginTop: 12 }}>
            <ParentImageInput value={img} onChange={(v) => { setImg(v); setErr(null); }} />
          </div>
          {err && <p style={{ color: C.bad, fontSize: 12, marginTop: 10 }}>{err}</p>}
        </div>

        {/* Footer */}
        <div style={{ padding: "14px 20px", borderTop: `1px solid ${C.sunken}`, display: "flex", alignItems: "center", justifyContent: "space-between", background: C.subtle, flexWrap: "wrap", gap: 10 }}>
          <span style={{ fontSize: 13, color: C.muted }}>
            Final price: <strong style={{ color: C.good, fontSize: 16 }}>{fmt(preview)}</strong>
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <Button onClick={onCancel} >Cancel</Button>
            <Button onClick={save} disabled={saving} variant="primary">{saving ? "Creating…" : "Create & Link"}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── main tab ──────────────────────────────────────────────────────────────────
export function PricingTab() {
  const isMobile = useIsMobile();
  const { activeBusiness } = useBusiness();
  const pricingPartners = activeBusiness?.pricing_partners || [];
  const [showAdd, setShowAdd] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [msg, setMsg] = useState(null);
  const [showMissing, setShowMissing] = useState(false);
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
  const fileRef = useRef(null);

  const notify = useCallback((type, text) => {
    setMsg({ type, text }); setTimeout(() => setMsg(null), 4000);
  }, []);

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
  const unlinked = unlinkedData?.results || [];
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

  /** Take a SKU out of the linking lists, or put it back. */
  const setOptOut = useCallback(async (skuId, optOut) => {
    const r = await fetch(`${API}/sku-opt-out/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sku_id: skuId, opt_out: optOut }),
    }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    if (!r?.ok) { notify("err", d?.error || `Could not update ${skuId}.`); return false; }
    notify("ok", optOut ? `${skuId} hidden — it won't be offered for linking.`
                        : `${skuId} is back in the list.`);
    invalidatePricing();
    return true;
  }, [notify]);

  // Export parents AND child SKUs together as a two-sheet Excel workbook.
  // Uses fetch + blob (not a plain navigation) so the patched fetch
  // attaches the auth token.
  const handleDownload = useCallback(async () => {
    try {
      const res = await fetch(`${API}/pricing/download/`);
      if (!res.ok) { notify("err", "Could not download the pricing workbook."); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pricing_parents_and_skus.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      notify("err", "Could not download the pricing workbook.");
    }
  }, [notify]);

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
        let text = `Uploaded — ${parentsCount} parent(s), ${skus} SKU(s).`;
        if (data.skipped) text += ` ${data.skipped} skipped.`;
        if (data.unlinked_parent_refs) text += ` ${data.unlinked_parent_refs} SKU(s) referenced a missing parent.`;
        notify("ok", text);
        invalidatePricing();
      } else {
        notify("err", data.error || "Upload failed.");
      }
    } catch {
      notify("err", "Network error during upload.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }, [notify]);

  useEffect(() => {
    setSelectedUnlinked(prev => {
      const available = new Set(unlinked.map(u => u.sku_id));
      const next = new Set([...prev].filter(sku => available.has(sku)));
      return next;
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
    if (r.ok) { notify("ok", `${skuId} → ${parentId} linked.`); invalidatePricing(); }
    else notify("err", `Could not link ${skuId}.`);
  }, [notify]);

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
            ? `Linked ${d.linked || 0} SKU(s); ${failed} failed.`
            : `Linked ${d.linked || 0} SKU(s) to ${linkParentId}.`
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

  // ── Analytics ─────────────────────────────────────────────────────────
  const linkingChartData = [
    { id: "Linked", label: "Linked", value: totalSkus, color: C.good },
    { id: "Unlinked", label: "Unlinked", value: trueUnlinkedCount, color: C.bad },
    { id: "Hidden", label: "Hidden", value: hiddenCount, color: C.faint },
  ].filter(d => d.value > 0);
  const linkingTotal = linkingChartData.reduce((s, d) => s + d.value, 0);

  // What sells, not what's expensive. "Most expensive parent" answers no
  // pricing question; "what moves the most units / earns the most" does.
  const shortLabel = s => (s.length > 20 ? `${s.slice(0, 19)}…` : s);
  // ~34px of plot per bar + room for the value axis. A fixed floor stretched
  // a single-bar chart into one enormous block.
  const barHeight = n => n * 34 + 50;

  const bestSellersChart = [...allParents]
    .filter(p => unitsOf(p) > 0)
    .sort((a, b) => unitsOf(b) - unitsOf(a))
    .slice(0, 8)
    .reverse() // horizontal bar reads highest-at-top when the dataset is bottom-to-top
    .map(p => ({ label: shortLabel(p.item_id), units_sold: unitsOf(p) }));

  const revenueChart = [...allParents]
    .filter(p => revenueOf(p) > 0)
    .sort((a, b) => revenueOf(b) - revenueOf(a))
    .slice(0, 8)
    .reverse()
    .map(p => ({ label: shortLabel(p.item_id), revenue: Math.round(revenueOf(p)) }));

  const topMasterUsageChart = [...masterItems]
    .filter(m => (m.used_in_count || 0) > 0)
    .sort((a, b) => b.used_in_count - a.used_in_count)
    .slice(0, 8)
    .reverse()
    .map(m => ({ label: shortLabel(m.name), used_in_count: m.used_in_count }));

  // ── Sub-tabs ──────────────────────────────────────────────────────────
  // Three jobs that used to share one long page: pricing the catalogue (the
  // everyday one), linking SKUs to parents (an occasional clean-up), and
  // reading how it's all doing. Each gets its own tab; the tab bar's counts
  // say when the other two need you.
  const VIEWS = [
    { id: "pricing", icon: "tag", label: "SKU Pricing", count: allParents.length,
      hint: "Parent groups, their SKUs and prices" },
    { id: "link", icon: "link", label: "SKU Link", count: trueUnlinkedCount, alert: trueUnlinkedCount > 0,
      hint: "Put unlinked SKUs under their parents" },
    { id: "analytics", icon: "chart", label: "Analytics",
      hint: "What sells, what's linked, what needs attention" },
  ];

  // SKU Link's parent list: filtered in the browser — it's the whole
  // catalogue, already loaded.
  const [targetQuery, setTargetQuery] = useState("");
  const [dropOver, setDropOver] = useState(null);
  const targetParents = useMemo(() => {
    const q = targetQuery.trim().toLowerCase();
    const rows = q ? allParents.filter(p => p.item_id.toLowerCase().includes(q)) : allParents;
    return [...rows].sort((a, b) => a.item_id.localeCompare(b.item_id));
  }, [allParents, targetQuery]);

  // An Analytics tile that describes a problem takes you to where it's fixed.
  const goFix = (filter) => { setAttention(filter); setView("pricing"); };

  const actionBtn = (primary = false) => ({
    ...btn(primary ? "primary" : "ghost", "sm"),
    fontSize: 12, whiteSpace: "nowrap",
  });

  const msgBanner = msg && (
    <Alert tone={msg.type === "ok" ? "good" : "bad"}>
      {msg.text}
    </Alert>
  );

  const addParentForm = showAdd && (
    <AddParentForm notify={notify} onSaved={() => { setShowAdd(false); invalidatePricing(); }} onCancel={() => setShowAdd(false)} />
  );

  // ── 🏷️ SKU Pricing ─────────────────────────────────────────────────────
  const pricingView = (
    <>
      {/* Everything that changes the catalogue as a whole lives on this
          tab's own action row, not in the page header. */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ marginRight: "auto" }}>
          <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Parent groups</div>
          <div style={{ fontSize: 12, color: C.faint }}>
            Open a group to price it, see its SKUs and photos, or build a price sheet.
          </div>
        </div>
        {missingSkus.length > 0 && (
          <button onClick={() => setShowMissing(o => !o)}
            style={{ ...actionBtn(), color: C.bad, borderColor: C.badLine, background: showMissing ? C.badSoft : C.surface }}>
            {showMissing ? "Hide" : ""} Unpriced ({missingSkus.length})
          </button>
        )}
        <button onClick={handleDownload} style={actionBtn()} title="Export parents and SKUs together as a two-sheet Excel workbook">
          Excel
        </button>
        <button onClick={() => fileRef.current && fileRef.current.click()} disabled={uploading}
          style={{ ...actionBtn(), opacity: uploading ? 0.6 : 1 }}
          title="Upload the Excel workbook to add/update parents and SKUs in one go">
          {uploading ? "Uploading…" : "Excel"}
        </button>
        <button onClick={() => setShowAdd(o => !o)} style={actionBtn(true)}>
          {showAdd ? "Close" : "+ New Parent Group"}
        </button>
      </div>

      {showMissing && missingSkus.length > 0 && (
        <Alert tone="bad">
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
            <p style={{ fontSize: 12, fontWeight: 600, color: C.bad }}>These SKUs are in orders but have no pricing set</p>
            <button onClick={() => setShowMissing(false)} style={{ background: "none", border: "none", cursor: "pointer", color: C.bad, fontSize: 14 }}></button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {missingSkus.map(s => (
              <Badge key={s.sku_id ?? s} tone="bad">
                {s.sku_id ?? s}
                {s.order_count > 0 && <span style={{ color: C.faint, fontWeight: 400 }}> · {s.order_count}</span>}
              </Badge>
            ))}
          </div>
        </Alert>
      )}

      {addParentForm}

      {/* Search + sort + active filter. "Best selling" is the order someone
          making pricing decisions actually wants. */}
      <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search parent ID or child SKU"
 size="sm" style={{ maxWidth: 300 }}
 />
          {search && <Button onClick={() => setSearch("")} size="sm">Clear</Button>}
          <div style={{ flex: 1, minWidth: 4 }} />
          <span style={{ fontSize: 11, fontWeight: 600, color: C.muted }}>Sort</span>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {[
              { key: "units", label: "Best selling" },
              { key: "revenue", label: "Revenue" },
              { key: "price", label: "Price" },
              { key: "skus", label: "Most SKUs" },
              { key: "name", label: "A–Z" },
            ].map(o => {
              const on = sortBy === o.key;
              return (
                <button key={o.key} onClick={() => setSortBy(o.key)}
                  style={{
                    padding: "4px 10px", borderRadius: R.full, fontSize: 11, fontWeight: 600,
                    cursor: "pointer", whiteSpace: "nowrap",
                    border: `1px solid ${on ? C.brand : C.line}`,
                    background: on ? C.brandSoft : C.surface,
                    color: on ? C.brand : C.muted,
                  }}>
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: C.muted }}>
            Showing <strong style={{ color: C.ink }}>{visibleParents.length}</strong> of {parents.length} group{parents.length === 1 ? "" : "s"}{search ? " matching" : ""}
          </span>
          {attention && (
            <button onClick={() => setAttention(null)}
              style={{
                display: "inline-flex", alignItems: "center", gap: 5, cursor: "pointer",
                border: `1px solid ${C.warnLine}`, background: C.warnSoft, color: C.warn,
                fontSize: 11, fontWeight: 600, padding: "3px 10px", borderRadius: R.full,
              }}>
              {{ no_history: "⏳ No price history", never_sold: "😴 Never sold", no_price: "⚠ No price set", no_image: "📷 No image" }[attention]} </button>
          )}
          {trueUnlinkedCount > 0 && (
            <button onClick={() => setView("link")}
              style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer",
                fontSize: 12, fontWeight: 600, color: C.bad }}>
              {trueUnlinkedCount} SKU{trueUnlinkedCount === 1 ? "" : "s"} not linked yet → SKU Link
            </button>
          )}
        </div>
      </Card>

      {loading ? (
        <div style={{ textAlign: "center", padding: 48, color: C.faint }}>Loading pricing data...</div>
      ) : visibleParents.length === 0 ? (
        <div style={{ textAlign: "center", padding: 48, color: C.faint, fontSize: 13 }}>
          {attention
            ? "No groups match that filter — everything here is in good shape."
            : search ? "No results matching your search." : "No parent SKUs yet - create your first parent group."}
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {visibleParents.map(p => (
            <ParentCard key={p.item_id} parent={p} notify={notify} onOptOut={setOptOut}
              onLink={linkSku} dragging={dragging} unlinked={unlinked} masterItems={masterItems}
              sales={sales[p.item_id]} />
          ))}
        </div>
      )}
    </>
  );

  // ── 🔗 SKU Link ────────────────────────────────────────────────────────
  // Left: the SKUs waiting for a parent. Right: the parent they go into.
  // Same actions as the old side panel — select and bulk link, one-click
  // suggestion, drag a SKU onto a parent, promote a SKU to its own parent,
  // hide one that never belongs anywhere — laid out with room to work.
  const linkView = (
    <>
      {addParentForm}
      <div style={{
        display: "grid", gap: 14, alignItems: "start",
        gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "minmax(0, 1fr) minmax(280px, 340px)",
      }}>
        {/* Unlinked SKUs */}
        <Card pad={false} style={{ minWidth: 0 }}>
          <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}`,
            display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ marginRight: "auto" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>
                  {showHidden ? "Hidden SKUs" : "Unlinked SKUs"}
                </span>
                <Badge tone={showHidden ? "neutral" : unlinked.length ? "bad" : "good"}>
                  {unlinked.length}
                </Badge>
              </div>
              <div style={{ fontSize: 12, color: C.faint, marginTop: 2 }}>
                {showHidden
                  ? "SKUs you've said will never have a parent. Restore any of them here."
                  : `Tick SKUs, pick a parent ${isMobile ? "below" : "on the right"}, link. Or use a ✨ suggestion, or drag a SKU onto a parent.`}
              </div>
            </div>
            {(hiddenCount > 0 || showHidden) && (
              <Button onClick={() => { setShowHidden(h => !h); clearSelectedUnlinked(); }}
 size="sm">
                {showHidden ? "← Back to unlinked" : `Show ${hiddenCount} hidden`}
              </Button>
            )}
          </div>

          <div style={{ padding: "10px 16px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap",
            borderBottom: `1px solid ${C.sunken}`, background: C.subtle }}>
            <Input
              value={linkQuery}
              onChange={e => setLinkQuery(e.target.value)}
              placeholder="Filter SKUs…"
 size="sm" style={{ maxWidth: 260 }}
 />
            <Button onClick={selectVisibleUnlinked} size="sm">Select visible</Button>
            {selectedCount > 0 && (
              <Button onClick={clearSelectedUnlinked} size="sm">Clear ({selectedCount})</Button>
            )}
          </div>

          <div style={{ maxHeight: "62vh", overflowY: "auto" }}>
            {quickUnlinked.length === 0 ? (
              <div style={{ fontSize: 13, color: C.faint, padding: 28, textAlign: "center" }}>
                {unlinked.length === 0
                  ? (showHidden ? "Nothing hidden." : "🎉 Every SKU is linked to a parent.")
                  : "No SKUs match your filter."}
              </div>
            ) : (
              quickUnlinked.slice(0, 200).map((s, i) => {
                const selected = selectedUnlinked.has(s.sku_id);
                return (
                  <div
                    key={s.id ?? s.sku_id}
                    draggable
                    onDragStart={e => { e.dataTransfer.setData("text/plain", s.sku_id); setDragging(s.sku_id); }}
                    onDragEnd={() => { setDragging(null); setDropOver(null); }}
                    style={{
                      display: "flex", alignItems: "center", gap: 10, padding: "9px 16px",
                      background: selected ? C.infoSoft : i % 2 ? C.subtle : C.surface,
                      borderBottom: `1px solid ${C.sunken}`, cursor: "grab",
                    }}
                    title={`Drag onto a parent on the right to link · ${s.order_count || 0} order(s)`}
 >
                    <input type="checkbox" checked={selected} onChange={() => toggleUnlinked(s.sku_id)} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: s.has_price ? C.brand : C.good, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {s.sku_id}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", marginTop: 2, flexWrap: "wrap" }}>
                        {s.has_price
                          ? <span style={{ fontSize: 11, color: C.faint }}>{fmt(s.final_price)}</span>
                          : <Badge>NEW</Badge>}
                        {s.order_count > 0 && <span style={{ fontSize: 11, color: C.faint }}>{s.order_count} order{s.order_count === 1 ? "" : "s"}</span>}
                        {!showHidden && suggestedParentFor[s.sku_id] && (
                          <button
                            onClick={(e) => { e.stopPropagation(); linkSku(s.sku_id, suggestedParentFor[s.sku_id]); }}
                            title={`One-click link to the best-matching parent, ${suggestedParentFor[s.sku_id]}`}
                            style={{
                              display: "inline-flex", alignItems: "center", gap: 3, border: "none", cursor: "pointer",
                              background: C.brandSoft, color: C.brand, fontSize: 11, fontWeight: 600,
                              padding: "2px 8px", borderRadius: R.md, maxWidth: 220,
                            }}
 >
                            <span>link to</span>
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{suggestedParentFor[s.sku_id]}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {!showHidden && (
                      <Button icon="link"
                        onClick={() => linkParentId && linkSku(s.sku_id, linkParentId)}
                        disabled={!linkParentId}
                        title={linkParentId ? `Link to ${linkParentId}` : `Pick a parent ${isMobile ? "below" : "on the right"} first`}
 size="sm"
 >Link</Button>
                    )}
                    {!showHidden && (
                      <Button icon="add"
                        onClick={() => setNewParentFor(s)}
                        title="Create a new parent from this SKU"
 variant="primary" size="sm"
 >Parent</Button>
                    )}
                    {/* Some SKUs will never belong to a group. Hiding one keeps
                        the list meaning "still needs attention". */}
                    <Button icon="returns"
                      onClick={() => setOptOut(s.sku_id, !showHidden)}
                      title={showHidden
                        ? "Put this SKU back in the unlinked list"
                        : "This SKU will never have a parent — hide it"}
 size="sm"
 >{showHidden ? "Restore" : ""}</Button>
                  </div>
                );
              })
            )}
          </div>
          {quickUnlinked.length > 200 && (
            <div style={{ padding: "8px 16px", fontSize: 11, color: C.faint, borderTop: `1px solid ${C.sunken}` }}>
              Showing the first 200 of {quickUnlinked.length} — filter to narrow down.
            </div>
          )}
        </Card>

        {/* Target parent */}
        {!showHidden && (
          <Card pad={false} style={{ ...(isMobile ? {} : { position: "sticky", top: 8 }), minWidth: 0 }}>
            <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}` }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Link into parent</div>
              <div style={{ fontSize: 12, color: C.faint, marginTop: 2 }}>
                Pick one — or drop a SKU straight onto it.
              </div>
            </div>
            <div style={{ padding: "10px 16px" }}>
              <Input value={targetQuery} onChange={e => setTargetQuery(e.target.value)}
                placeholder="Search parents…" size="sm" />
            </div>
            <div style={{ maxHeight: "44vh", overflowY: "auto", borderTop: `1px solid ${C.sunken}` }}>
              {targetParents.length === 0 ? (
                <div style={{ padding: 16, fontSize: 12, color: C.faint }}>
                  {allParents.length ? "No parent matches." : "No parents yet — create one below."}
                </div>
              ) : targetParents.map(p => {
                const on = linkParentId === p.item_id;
                const over = dropOver === p.item_id;
                return (
                  <div key={p.item_id}
                    onClick={() => setLinkParentId(on ? "" : p.item_id)}
                    onDragOver={e => { if (!dragging) return; e.preventDefault(); if (dropOver !== p.item_id) setDropOver(p.item_id); }}
                    onDragLeave={() => setDropOver(d => (d === p.item_id ? null : d))}
                    onDrop={e => {
                      e.preventDefault();
                      setDropOver(null);
                      const skuId = e.dataTransfer.getData("text/plain");
                      if (skuId) linkSku(skuId, p.item_id);
                    }}
                    style={{
                      display: "flex", alignItems: "center", gap: 8, padding: "9px 16px", cursor: "pointer",
                      borderBottom: `1px solid ${C.sunken}`,
                      background: over ? C.goodSoft : on ? C.brandSoft : C.surface,
                      outline: over ? `2px dashed ${C.good}` : "none", outlineOffset: -3,
                    }}>
                    <span style={{ width: 16, color: C.brand, fontWeight: 700 }}>{on ? "" : ""}</span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 13, fontWeight: 600,
                      color: on ? C.brand : C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {p.item_id}
                    </span>
                    <span style={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
                      {p.sku_count || 0} SKU{(p.sku_count || 0) === 1 ? "" : "s"}
                    </span>
                  </div>
                );
              })}
            </div>
            <div style={{ padding: 16, borderTop: `1px solid ${C.sunken}`, display: "flex", flexDirection: "column", gap: 8 }}>
              <Button
                onClick={bulkLinkSelected}
                disabled={!linkParentId || selectedCount === 0 || bulkLinking}
 variant="primary" block
 >
                {bulkLinking
                  ? "Linking…"
                  : selectedCount === 0
                    ? "Tick SKUs to link them"
                    : !linkParentId
                      ? `Pick a parent for ${selectedCount} SKU${selectedCount === 1 ? "" : "s"}`
                      : `Link ${selectedCount} SKU${selectedCount === 1 ? "" : "s"} → ${linkParentId}`}
              </Button>
              <Button icon="close" onClick={() => setShowAdd(o => !o)} size="sm" block>
                {showAdd ? "Close new parent form" : "New parent group"}
              </Button>
            </div>
          </Card>
        )}
      </div>
    </>
  );

  // ── 📊 Analytics ───────────────────────────────────────────────────────
  const analyticsView = (
    <>
      {/* KPI tiles. The ones that describe a problem are buttons that take
          you to where it's fixed: "38 never sold" opens SKU Pricing filtered
          to exactly those groups; "Unlinked" opens SKU Link. */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        {[
          { label: "Units Sold", sub: "delivered", value: totalUnitsSold.toLocaleString("en-IN"), color: C.good, icon: "checkCircle" },
          { label: "Revenue", sub: "delivered", value: fmtCompact(totalRevenue), color: C.brand, icon: "rupee" },
          { label: "Parent Groups", value: allParents.length, color: C.brand, icon: "inventory" },
          { label: "Linked SKUs", value: totalSkus, color: C.info, icon: "link" },
          { label: "Never Sold", value: neverSold, color: C.warn, icon: "pause", go: () => goFix("never_sold"), cta: "show in SKU Pricing" },
          { label: "No History", value: noHistory, color: C.muted, icon: "hourglass", go: () => goFix("no_history"), cta: "show in SKU Pricing" },
          { label: "No Image", value: allParents.filter(p => !(p.image_url || "").trim()).length, color: C.bad, icon: "camera", go: () => goFix("no_image"), cta: "show in SKU Pricing" },
          { label: "Unlinked SKUs", value: trueUnlinkedCount, color: C.bad, icon: "alert", go: () => setView("link"), cta: "open SKU Link" },
          ...(missingSkus.length ? [{ label: "Unpriced SKUs", value: missingSkus.length, color: C.bad, icon: "tag",
            go: () => { setShowMissing(true); setView("pricing"); }, cta: "show in SKU Pricing" }] : []),
        ].map(t => (
          <Card
            key={t.label}
            onClick={t.go}
            title={t.go ? t.cta : undefined}
 as="div" style={{ display: "flex", alignItems: "center", gap: 10, cursor: t.go ? "pointer" : "default" }}
 >
            <div style={{ width: 34, height: 34, borderRadius: R.md, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, background: `${t.color}1A`, border: `1px solid ${t.color}33` }}>
              {t.icon}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 11, color: C.muted, fontWeight: 600, whiteSpace: "nowrap" }}>
                {t.label}
                {t.sub && <span style={{ color: C.lineStrong, fontWeight: 500 }}> · {t.sub}</span>}
              </div>
              <div style={{ fontSize: 20, fontWeight: 700, color: t.color, lineHeight: 1.1 }}>{t.value}</div>
              {t.go && <div style={{ fontSize: 11, fontWeight: 600, color: C.lineStrong }}>{t.cta} →</div>}
            </div>
          </Card>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(240px, 0.85fr) minmax(360px, 1.4fr)", gap: 12 }}>
        <Card title="Linking Status">
          {linkingTotal === 0 ? (
            <p style={{ fontSize: 12, color: C.faint }}>No SKUs yet.</p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 14, paddingTop: 4 }}>
              <div style={{ position: "relative", width: 136, height: 136 }}>
                <AppPieChart data={linkingChartData} height={136} valueFormatter={(v) => v.toLocaleString("en-IN")} />
                <div style={{
                  position: "absolute", inset: 0, display: "flex", flexDirection: "column",
                  alignItems: "center", justifyContent: "center", pointerEvents: "none",
                }}>
                  <span style={{ fontSize: 24, fontWeight: 700, color: C.ink, lineHeight: 1 }}>{linkingTotal}</span>
                  <span style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>total SKUs</span>
                </div>
              </div>
              <div style={{ width: "100%", display: "flex", flexDirection: "column", gap: 9 }}>
                {linkingChartData.map(d => {
                  const pct = Math.round((d.value / linkingTotal) * 100);
                  return (
                    <div key={d.id}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, marginBottom: 3 }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 5, color: C.ink2, fontWeight: 500 }}>
                          <span style={{ width: 8, height: 8, borderRadius: "50%", background: d.color, flexShrink: 0 }} />
                          {d.label}
                        </span>
                        <span style={{ fontWeight: 600, color: C.ink, whiteSpace: "nowrap" }}>
                          {d.value.toLocaleString("en-IN")} <span style={{ color: C.faint, fontWeight: 500 }}>· {pct}%</span>
                        </span>
                      </div>
                      <div style={{ height: 6, borderRadius: 3, background: C.sunken, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${pct}%`, background: d.color, borderRadius: 3 }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Card>

        <Card title="Best Sellers — units delivered">
          {bestSellersChart.length === 0 ? (
            <p style={{ fontSize: 12, color: C.faint }}>
              No delivered orders matched to a parent yet — link SKUs to parents and sales roll up here.
            </p>
          ) : (
            <AppBarChart dataset={bestSellersChart} indexKey="label" layout="horizontal" colorful
              series={[{ dataKey: "units_sold", label: "Units" }]}
              height={barHeight(bestSellersChart.length)}
              valueFormatter={(v) => `${v.toLocaleString("en-IN")} units`}
              axisValueFormatter={(v) => v.toLocaleString("en-IN")} valueTicks={5} />
          )}
        </Card>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.4fr 1fr", gap: 12 }}>
        <Card title="Revenue by Parent — delivered">
          {revenueChart.length === 0 ? (
            <p style={{ fontSize: 12, color: C.faint }}>No delivered revenue to show yet.</p>
          ) : (
            <AppBarChart dataset={revenueChart} indexKey="label" layout="horizontal" colorful
              series={[{ dataKey: "revenue", label: "Revenue" }]}
              height={barHeight(revenueChart.length)}
              valueFormatter={fmt} axisValueFormatter={fmtCompact} valueTicks={5} />
          )}
        </Card>

        <Card title="Most-Used Master Items">
          {topMasterUsageChart.length === 0 ? (
            <p style={{ fontSize: 12, color: C.faint }}>
              No master item is used by a parent yet — build a recipe in any card's "Bill of Materials" panel.
            </p>
          ) : (
            <AppBarChart dataset={topMasterUsageChart} indexKey="label" layout="horizontal" colorful
              series={[{ dataKey: "used_in_count", label: "Parents" }]}
              height={barHeight(topMasterUsageChart.length)}
              valueFormatter={(v) => `${v} parent${v === 1 ? "" : "s"}`}
              axisValueFormatter={(v) => (Number.isInteger(v) ? String(v) : "")} valueTicks={4} />
          )}
        </Card>
      </div>
    </>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>

      {/* ── Studio header, with the sub-tabs as its bottom edge ── */}
      <div style={{
        borderRadius: R.full,
        padding: isMobile ? "18px 16px 0" : "20px 24px 0",
        background: "linear-gradient(135deg, #140F22 0%, #2A1854 55%, #4C1D95 100%)",
        position: "relative", overflow: "hidden",
      }}>
        <div style={{ position: "absolute", top: -60, right: -40, width: 220, height: 220, borderRadius: "50%", background: "radial-gradient(circle, rgba(167,139,250,0.35) 0%, transparent 70%)", pointerEvents: "none" }} />
        <div style={{ position: "relative" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 5 }}>
            <span style={{ fontSize: 11, fontWeight: 600, color: C.brand }}>
              Catalog · Pricing Workspace
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 600, color: C.good }}>
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: C.good, animation: "pulse 2s infinite" }} />
              LIVE
            </span>
          </div>
          <h2 style={{ fontSize: 24, fontWeight: 700, color: C.onBrand }}>SKU Pricing Studio</h2>
          {pricingPartners.length > 0 && (
            <div style={{
              display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8,
              background: "rgba(255,255,255,0.1)", border: "1px solid rgba(255,255,255,0.18)", color: C.onBrand,
              fontSize: 12, fontWeight: 600, padding: "4px 10px", borderRadius: R.full,
            }}>
              Shared pricing with {pricingPartners.join(", ")} — editing a price here updates it there too.
            </div>
          )}

          <div role="tablist" style={{ display: "flex", gap: 4, marginTop: 16, overflowX: "auto" }}>
            {VIEWS.map(v => {
              const active = view === v.id;
              return (
                <button key={v.id} role="tab" aria-selected={active} onClick={() => setView(v.id)} title={v.hint}
                  style={{
                    // On a phone all three must fit without scrolling — a tab
                    // hidden off the edge of the bar is a tab nobody finds.
                    display: "inline-flex", alignItems: "center", gap: isMobile ? 4 : 7,
                    flexShrink: isMobile ? 1 : 0, minWidth: 0,
                    padding: isMobile ? "9px 8px" : "10px 16px", border: "none", cursor: "pointer",
                    borderRadius: "10px 10px 0 0", whiteSpace: "nowrap",
                    background: active ? C.canvas : "rgba(255,255,255,0.08)",
                    color: active ? C.ink : "rgba(255,255,255,0.78)",
                    fontSize: isMobile ? 12 : 13, fontWeight: active ? 600 : 600,
                  }}>
                  <span>{v.icon}</span>
                  {isMobile ? v.label.replace("SKU ", "") : v.label}
                  {v.count != null && (
                    <span style={{
                      fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: R.full,
                      background: v.alert ? (active ? C.badSoft : "rgba(248,113,113,0.25)") : (active ? C.sunken : "rgba(255,255,255,0.14)"),
                      color: v.alert ? (active ? C.bad : C.bad) : (active ? C.muted : "rgba(255,255,255,0.8)"),
                    }}>{v.count}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Both Excel buttons share one hidden input, wherever they're shown. */}
      <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: "none" }}
        onChange={(e) => handleUpload(e.target.files?.[0])} />

      {msgBanner}

      {view === "pricing" && pricingView}
      {view === "link" && linkView}
      {view === "analytics" && analyticsView}

      {newParentFor && (
        <CreateParentFromSkuModal
          sku={newParentFor}
          onCancel={() => setNewParentFor(null)}
          onSaved={(parentId) => {
            setNewParentFor(null);
            notify("ok", `Parent "${parentId}" created from ${newParentFor.sku_id}.`);
            invalidatePricing();
          }}
 />
      )}
    </div>
  );
}
