import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, C, Card as UiCard, Icon, Input, Loading, R, SHADOW, Spinner, Table, Td, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { useNavigate, useSearchParams } from "react-router-dom";

/**
 * Listing Hub — one place for listing managers to list a product anywhere.
 *
 * Search a product (parent) or any SKU id → see its photos (download one or
 * all), the price to list at (recommended from cost + fees + returns, or the
 * price someone has set), every detail typed into its earlier Meesho /
 * Flipkart listing sheets (each with a copy button), its SKU ids, and its past
 * listings — with buttons that open Bulk Listing ready for this product.
 * Backend: meesho_app/listing_hub.py.
 */

const GUIDE_KEY = "listingHub.guideHidden";
const TARGET_KEY = "listingHub.target";
const PLATFORMS = [
  { key: "meesho", label: "Meesho", color: C.meesho },
  { key: "flipkart", label: "Flipkart", color: C.flipkart },
];

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const rupees = (v) => (v == null ? "—" : `₹${Math.round(v).toLocaleString("en-IN")}`);
const safeGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const safeSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

// ── small building blocks ────────────────────────────────────────────────────

function useToast() {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = useCallback((text, ok = true) => {
    setToast({ text, ok });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2200);
  }, []);
  const node = toast && (
    <div role="status" style={{ position: "fixed", left: "50%", bottom: "calc(24px + env(safe-area-inset-bottom, 0px))", transform: "translateX(-50%)",
      zIndex: 2000, background: toast.ok ? C.ink : C.bad, color: C.surface, padding: "10px 18px", borderRadius: R.full,
      fontSize: 13, fontWeight: 600, boxShadow: SHADOW.pop, maxWidth: "90vw" }}>
      {toast.text}
    </div>
  );
  return [show, node];
}

async function copyText(text, toast, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} ✓`);
  } catch {
    toast("Couldn't copy — select the text and copy it by hand.", false);
  }
}

async function download(url, fallbackName, toast) {
  try {
    const res = await fetch(url);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      toast(d.error || `Download failed (${res.status}).`, false);
      return null;
    }
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const name = (cd.match(/filename="([^"]+)"/) || [])[1] || fallbackName;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return res;
  } catch {
    toast("Network error during download.", false);
    return null;
  }
}

function Btn({ children, onClick, kind = "secondary", disabled, title, small }) {
  const styles = {
    primary: { background: C.brand, color: C.surface, border: `1px solid ${C.brand}` },
    secondary: { background: C.surface, color: C.ink2, border: `1px solid ${C.line}` },
    ghost: { background: "transparent", color: C.brand, border: "1px solid transparent" },
  }[kind];
  return (
    <button onClick={onClick} disabled={disabled} title={title}
      style={{ ...styles, borderRadius: R.md, padding: small ? "5px 10px" : "9px 14px", fontSize: small ? 12 : 13, fontWeight: 600,
        cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1, whiteSpace: "nowrap",
        display: "inline-flex", alignItems: "center", gap: 6 }}>
      {children}
    </button>
  );
}

function CopyBtn({ text, toast, label = "Copy", what }) {
  return <Btn small kind="secondary" onClick={() => copyText(text, toast, what)} title="Copy to clipboard">⧉ {label}</Btn>;
}

function Chip({ children, color = C.ink2, bg = C.sunken }) {
  return <span style={{ fontSize: 11, fontWeight: 600, color, background: bg, borderRadius: R.full, padding: "2px 8px", whiteSpace: "nowrap" }}>{children}</span>;
}

function Card({ children, style }) {
  return <UiCard style={style}>{children}</UiCard>;
}

// ── the how-to guide ─────────────────────────────────────────────────────────

const STEPS = [
  { icon: "search", title: "Find the product",
    text: "Type the product (parent) name or any SKU id in the search box. Brand-new product not there? Ask an admin to add it on SKU Pricing first — with its cost price and a photo — so it can be found and priced." },
  { icon: "image", title: "Get the photos",
    text: "Open Photos. Download all as one ZIP, or one by one. No photos yet? Upload them on SKU Pricing → Upload photos (or the Quadrant Cropper) and they show up here." },
  { icon: "rupee", title: "Decide the price",
    text: "Open Price. Use the price marked “List at” — the price an admin set, or else the recommended one, worked out from cost, Meesho/Flipkart fees and how often this product comes back. Don't list below the break-even price." },
  { icon: "copy", title: "Copy the details",
    text: "Open Saved listings. Every Meesho / Flipkart sheet and extension template saved for this product is there, grouped by category — HSN, weight, material, MRP, description — each with a copy button. Fix anything marked in red before reusing it." },
  { icon: "rocket", title: "Create the listing",
    text: "Press “Create Meesho listing” or “Create Flipkart listing” — Bulk Listing opens with this product already chosen. “Start from this listing” copies the previous sheet so only the new SKU ids need checking. Generate the sheet and upload it on the marketplace panel." },
  { icon: "checkCircle", title: "After it goes live",
    text: "New SKU ids join this product automatically once the listing is approved. Search the product again to check its SKU ids, and give the admin the new SKU ids if anything looks missing." },
];

function Guide({ onHide, compact }) {
  return (
    <Card style={{ border: `1px solid ${C.brandLine}`, background: `linear-gradient(180deg, ${C.brandSoft} 0%, ${C.surface} 70%)` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <div>
          <p style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>How to list a product — 6 steps</p>
          <p style={{ fontSize: 12, color: C.muted }}>Follow these in order for every new listing. You can open this guide again any time.</p>
        </div>
        <Btn small onClick={onHide}>Hide guide</Btn>
      </div>
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10,
        gridTemplateColumns: compact ? "1fr" : "repeat(auto-fit, minmax(260px, 1fr))" }}>
        {STEPS.map((s, i) => (
          <li key={s.title} style={{ display: "flex", gap: 10, background: C.surface, border: `1px solid ${C.sunken}`, borderRadius: R.lg, padding: 12 }}>
            <span style={{ flex: "0 0 30px", height: 30, borderRadius: R.full, background: C.brand, color: C.surface, fontWeight: 600,
              display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13 }}>{i + 1}</span>
            <div style={{ minWidth: 0 }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{s.icon} {s.title}</p>
              <p style={{ fontSize: 12, color: C.ink2, lineHeight: 1.5, marginTop: 2 }}>{s.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}

// ── search & results ─────────────────────────────────────────────────────────

const NO_SHEET = "No listing sheet yet";

function ProductCard({ p, onOpen }) {
  return (
    <UiCard onClick={() => onOpen(p.item_id)}
 pad={false} style={{ textAlign: "left", cursor: "pointer", border: `1px solid ${p.paused ? C.warnLine : C.sunken}`, display: "flex", flexDirection: "column", opacity: p.paused ? 0.8 : 1 }}>
      <div style={{ aspectRatio: "1 / 1", background: C.subtle, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden", position: "relative" }}>
        {p.image_url
          ? <img src={p.image_url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
          : <Icon name="inventory" size={28} style={{ color: C.lineStrong }} />}
        {p.paused && (
          <span style={{ position: "absolute", top: 8, left: 8, background: C.warn, color: C.surface, fontSize: 11, fontWeight: 600, borderRadius: R.full, padding: "2px 9px" }}>Paused</span>
        )}
      </div>
      <div style={{ padding: "10px 12px", display: "flex", flexDirection: "column", gap: 5 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink, wordBreak: "break-word" }}>{p.item_id}</span>
        {p.matched_sku && <span style={{ fontSize: 11, color: C.brand, wordBreak: "break-all" }}>matches SKU {p.matched_sku}</span>}
        <span style={{ fontSize: 12, color: C.muted }}>
          {p.sku_count} SKU{p.sku_count === 1 ? "" : "s"}{p.photo_count ? ` · 📷 ${p.photo_count} uploaded` : ""}
          {p.saved_prices?.meesho ? ` · ${rupees(p.saved_prices.meesho)}` : ""}
        </span>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {!p.priced && <Chip color={C.bad} bg={C.badSoft}>No cost price</Chip>}
          {PLATFORMS.map((pl) => p.listed_on.includes(pl.key) && <Chip key={pl.key} color={pl.color} bg={`${pl.color}14`}>{pl.label} </Chip>)}
          {(p.categories || []).map((c) => <Chip key={c} color={C.ink2} bg={C.sunken}>{c}</Chip>)}
        </div>
      </div>
    </UiCard>
  );
}

/**
 * Admins: saved listings no product claims yet, each with its best-guess
 * products. `forItem` ranks them for one product and links straight to it.
 */
function LinkPanel({ forItem, onClose, onLinked, toast }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(null);
  const [picking, setPicking] = useState({});   // object key -> typed product name
  const [options, setOptions] = useState({});   // object key -> search results

  const load = useCallback(() => {
    const q = forItem ? `?${new URLSearchParams({ for: forItem })}` : "";
    fetch(`${API}/listing-hub/unlinked/${q}`).then((r) => r.json()).then((d) => setRows(d.results || [])).catch(() => setRows([]));
  }, [forItem]);
  useEffect(() => { load(); }, [load]);

  const link = async (row, item) => {
    setBusy(`${row.kind}-${row.object_id}`);
    try {
      const res = await fetch(`${API}/listing-hub/link/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: row.kind, object_id: row.object_id, id: item }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't link it.", false); return; }
      toast(`Linked to ${d.linked} ✓`);
      setRows((rs) => rs.filter((r) => !(r.kind === row.kind && r.object_id === row.object_id)));
      onLinked?.();
    } finally {
      setBusy(null);
    }
  };
  const search = async (key, text) => {
    setPicking((p) => ({ ...p, [key]: text }));
    if (text.trim().length < 2) { setOptions((o) => ({ ...o, [key]: [] })); return; }
    const d = await fetch(`${API}/listing-hub/search/?${new URLSearchParams({ q: text })}`).then((r) => r.json()).catch(() => ({}));
    setOptions((o) => ({ ...o, [key]: (d.results || []).slice(0, 6).map((x) => x.item_id) }));
  };

  return (
    <Card style={{ border: `1px solid ${C.brandLine}`, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div>
          <p style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>{forItem ? `Link a saved listing to “${forItem}”` : "Listings not linked to any product"}</p>
          <p style={{ fontSize: 12, color: C.muted, maxWidth: 640, lineHeight: 1.5 }}>
            These listing sheets and extension templates don't say which product they're for, so they don't show on any product.
            Link each to its product — the best guesses are shown first.
          </p>
        </div>
        <Btn small onClick={onClose}>Close</Btn>
      </div>
      {rows == null ? <Spinner size={22} /> : rows.length === 0 ? (
        <p style={{ fontSize: 13, color: C.good, fontWeight: 600 }}>Every saved listing is linked to a product.</p>
      ) : rows.map((r) => {
        const key = `${r.kind}-${r.object_id}`;
        const pl = PLATFORMS.find((x) => x.key === r.platform) || PLATFORMS[0];
        return (
          <div key={key} style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, padding: 12, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <Chip color={pl.color} bg={`${pl.color}14`}>{r.kind === "template" ? "Extension template" : `${pl.label} sheet`}</Chip>
              <span style={{ fontSize: 13, fontWeight: 600, color: C.ink, wordBreak: "break-all" }}>{r.name}</span>
              <span style={{ fontSize: 12, color: C.muted }}>{r.category} · {fmtDate(r.created_at)}</span>
            </div>
            {r.sku_ids?.length > 0 && <p style={{ fontSize: 12, color: C.muted, wordBreak: "break-all" }}>SKU ids: {r.sku_ids.join(", ")}</p>}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              {forItem && <Btn small kind="primary" disabled={busy === key} onClick={() => link(r, forItem)}>Link to {forItem}</Btn>}
              {!forItem && r.suggestions.map((s) => (
                <Btn key={s.item_id} small kind="primary" disabled={busy === key} onClick={() => link(r, s.item_id)}>Link to {s.item_id}</Btn>
              ))}
              {!forItem && (
                <span style={{ position: "relative" }}>
                  <Input value={picking[key] || ""} onChange={(e) => search(key, e.target.value)} placeholder="…or type another product"
 size="sm" style={{ width: 210 }} />
                  {(options[key] || []).length > 0 && (
                    <span style={{ position: "absolute", top: "100%", left: 0, zIndex: 5, background: C.surface, border: `1px solid ${C.line}`,
                      borderRadius: R.md, boxShadow: SHADOW.pop, display: "flex", flexDirection: "column", minWidth: 210 }}>
                      {options[key].map((o) => (
                        <button key={o} onClick={() => link(r, o)} style={{ textAlign: "left", padding: "8px 10px", border: "none", background: "none", cursor: "pointer", fontSize: 13 }}>{o}</button>
                      ))}
                    </span>
                  )}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

function SearchView({ onOpen, toast }) {
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [paused, setPaused] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [linking, setLinking] = useState(false);
  const [tick, setTick] = useState(0);

  const params = useCallback((extra = {}) => {
    const p = new URLSearchParams({ q });
    if (category) p.set("category", category);
    if (paused) p.set("status", "paused");
    Object.entries(extra).forEach(([k, v]) => p.set(k, v));
    return p;
  }, [q, category, paused]);

  useEffect(() => {
    let off = false;
    setLoading(true);
    const t = setTimeout(() => {
      fetch(`${API}/listing-hub/search/?${params()}`)
        .then((r) => r.json())
        .then((d) => { if (!off) setData(d); })
        .catch(() => { if (!off) setData({ results: [], total: 0, error: true }); })
        .finally(() => { if (!off) setLoading(false); });
    }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [params, tick]);

  const loadMore = async () => {
    setMore(true);
    try {
      const d = await fetch(`${API}/listing-hub/search/?${params({ offset: data.results.length })}`).then((r) => r.json());
      setData((cur) => ({ ...cur, results: [...cur.results, ...(d.results || [])] }));
    } finally {
      setMore(false);
    }
  };

  // With no search and no category picked, show the products grouped by the
  // category their listing sheets were saved under.
  const grouped = !q && !category && !paused;
  const groups = useMemo(() => {
    if (!grouped || !data) return [];
    const by = new Map();
    for (const c of data.categories || []) by.set(c.label, []);
    for (const p of data.results || []) {
      for (const c of (p.categories?.length ? p.categories : [NO_SHEET])) {
        if (!by.has(c)) by.set(c, []);
        by.get(c).push(p);
      }
    }
    return [...by.entries()].filter(([, items]) => items.length);
  }, [grouped, data]);

  const chip = (on) => ({
    padding: "8px 14px", borderRadius: R.full, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap", minHeight: 38,
    border: `1px solid ${on ? C.brand : C.line}`, background: on ? C.brand : C.surface, color: on ? C.surface : C.ink2,
  });
  const grid = { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 170px), 1fr))", gap: 12 };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ position: "relative" }}>
        <Icon name="search" size={24} style={{ color: C.faint }} />
        <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products"
          placeholder="Search by product (parent) name or SKU id…" />
      </div>

      {data?.is_admin && data.unlinked_sheets > 0 && !linking && (
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap",
          background: C.warnSoft, border: `1px solid ${C.warnLine}`, borderRadius: R.lg, padding: "10px 14px" }}>
          <span style={{ fontSize: 13, color: C.warn, fontWeight: 500 }}>
            {data.unlinked_sheets === 1 ? "1 saved listing sheet isn't" : `${data.unlinked_sheets} saved listing sheets aren't`} linked to any product, so {data.unlinked_sheets === 1 ? "its" : "their"} details don't show anywhere.
          </span>
          <Btn small kind="primary" onClick={() => setLinking(true)}>Link them</Btn>
        </div>
      )}
      {linking && <LinkPanel onClose={() => setLinking(false)} onLinked={() => setTick((t) => t + 1)} toast={toast} />}

      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2, alignItems: "center" }}>
        <button style={chip(!category && !paused)} onClick={() => { setCategory(""); setPaused(false); }}>All categories</button>
        {(data?.categories || []).map((c) => (
          <button key={c.label} style={chip(category === c.label)} onClick={() => { setCategory(category === c.label ? "" : c.label); setPaused(false); }}>
            {c.label === NO_SHEET ? "" : ""}{c.label} · {c.count}
          </button>
        ))}
        {data?.is_admin && data.paused_count > 0 && (
          <button style={{ ...chip(paused), ...(paused ? {} : { borderColor: C.warnLine, color: C.warn }) }}
            onClick={() => { setPaused(!paused); setCategory(""); }}>Paused · {data.paused_count}</button>
        )}
      </div>

      {data?.skus_without_parent?.length > 0 && (
        <p style={{ fontSize: 13, color: C.warn, background: C.warnSoft, borderRadius: R.md, padding: "8px 12px" }}>
          These SKU ids match but aren't under any product yet: <b>{data.skus_without_parent.join(", ")}</b>. Ask an admin to link them on SKU Pricing → SKU Link.
        </p>
      )}
      <p style={{ fontSize: 12, color: C.muted }}>
        {loading ? "Searching…" : paused ? `${data?.total ?? 0} paused product(s) — hidden from listing managers`
          : q ? `${data?.total ?? 0} product(s) match “${q}”${category ? ` in ${category}` : ""}`
            : category ? `${data?.total ?? 0} product(s) in ${category}` : `${data?.total ?? 0} products, grouped by listing category`}
      </p>
      {!loading && data?.results?.length === 0 && (
        <Card style={{ textAlign: "center", color: C.muted, fontSize: 13 }}>
          Nothing found. Check the spelling, try part of the name or SKU id, or ask an admin to add the product on SKU Pricing.
        </Card>
      )}

      {grouped ? groups.map(([label, items]) => (
        <section key={label} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, justifyContent: "space-between", flexWrap: "wrap" }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, color: C.ink }}>{label === NO_SHEET ? "" : ""} {label}
              <span style={{ fontSize: 12, fontWeight: 600, color: C.faint }}> · {(data.categories.find((c) => c.label === label) || {}).count ?? items.length}</span></h3>
            <Btn small kind="ghost" onClick={() => setCategory(label)}>See all in {label} →</Btn>
          </div>
          <div style={grid}>{items.slice(0, 12).map((p) => <ProductCard key={`${label}-${p.id}`} p={p} onOpen={onOpen} />)}</div>
        </section>
      )) : (
        <div style={grid}>{(data?.results || []).map((p) => <ProductCard key={p.id} p={p} onOpen={onOpen} />)}</div>
      )}
      {data && data.results.length < data.total && (
        <div style={{ textAlign: "center" }}><Btn onClick={loadMore} disabled={more}>{more ? "Loading…" : `Show more (${data.total - data.results.length} left)`}</Btn></div>
      )}
    </div>
  );
}

// ── product page sections ────────────────────────────────────────────────────

function PhotosSection({ data, toast }) {
  const [zipBusy, setZipBusy] = useState(false);
  const [check, setCheck] = useState(null);      // { byN: {n: result}, broken } | "running"
  const id = data.parent.item_id;
  const photos = data.photos;

  // Check every link once when the photos open, so a broken one is obvious.
  const runCheck = useCallback(async () => {
    setCheck("running");
    try {
      const d = await fetch(`${API}/listing-hub/photos/check/?${new URLSearchParams({ id })}`).then((r) => r.json());
      setCheck({ byN: Object.fromEntries((d.results || []).map((r) => [r.n, r])), broken: d.broken || 0 });
    } catch {
      setCheck(null);
    }
  }, [id]);
  useEffect(() => { if (photos.length) runCheck(); }, [photos.length, runCheck]);

  if (!photos.length) {
    return (
      <Card style={{ textAlign: "center", color: C.muted, fontSize: 13, lineHeight: 1.6 }}>
        No photos found — none uploaded, none in its storage folder, and none in its saved listings.
        Upload them on <b>SKU Pricing → this product → Upload photos</b> (or with the Quadrant Cropper) and they'll appear here.
        {data.photo_note && <div style={{ color: C.warn, marginTop: 6 }}>{data.photo_note}</div>}
      </Card>
    );
  }
  const zip = async () => {
    setZipBusy(true);
    const res = await download(`${API}/listing-hub/photos.zip?${new URLSearchParams({ id })}`, `${id}-photos.zip`, toast);
    setZipBusy(false);
    if (res) {
      const missing = Number(res.headers.get("X-Photos-Missing") || 0);
      toast(missing ? `Downloaded — ${missing} photo(s) couldn't be fetched` : "All photos downloaded ✓", !missing);
    }
  };
  const sources = photos.reduce((m, p) => m.set(p.source, (m.get(p.source) || 0) + 1), new Map());
  const broken = check && check !== "running" ? photos.filter((p) => check.byN[p.n]?.ok === false) : [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Btn kind="primary" onClick={zip} disabled={zipBusy}>{zipBusy ? "Preparing ZIP…" : `⬇ Download all ${photos.length} photos (ZIP)`}</Btn>
        <CopyBtn text={photos.filter((p) => check?.byN?.[p.n]?.ok !== false).map((p) => p.url).join("\n")} toast={toast}
          label="Copy working photo links" what="Photo links copied" />
        <Btn small onClick={runCheck} disabled={check === "running"}>{check === "running" ? "Checking links…" : "Check photo links"}</Btn>
      </div>
      <p style={{ fontSize: 12, color: C.muted }}>
        From: {[...sources.entries()].map(([s, n]) => `${s} (${n})`).join(" · ")}
      </p>
      {data.photo_note && <p style={{ fontSize: 12, color: C.warn }}>{data.photo_note}</p>}
      {check && check !== "running" && (
        broken.length ? (
          <Alert tone="bad">
            {broken.length} photo link{broken.length === 1 ? " doesn't" : "s don't"} open — marked in red below. Don't use them in a new listing;
            re-upload those photos on SKU Pricing if they're needed.
          </Alert>
        ) : (
          <p style={{ fontSize: 13, color: C.good, fontWeight: 600 }}>All {photos.length} photo links open.</p>
        )
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 160px), 1fr))", gap: 10 }}>
        {photos.map((p) => {
          const res = check && check !== "running" ? check.byN[p.n] : null;
          const bad = res?.ok === false;
          return (
            <div key={p.n} style={{ border: `${bad ? 2 : 1}px solid ${bad ? C.bad : C.sunken}`, borderRadius: R.lg, overflow: "hidden", background: C.surface }}>
              <a href={p.url} target="_blank" rel="noreferrer" style={{ display: "block", aspectRatio: "1 / 1", background: C.subtle, position: "relative" }}>
                <img src={p.url} alt={`Photo ${p.n}`} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: bad ? 0.35 : 1 }} />
                <span style={{ position: "absolute", top: 6, left: 6, background: "rgba(0,0,0,.6)", color: C.onBrand, fontSize: 11, fontWeight: 600, borderRadius: R.sm, padding: "1px 6px" }}>{p.n}</span>
                {res && (
                  <span style={{ position: "absolute", top: 6, right: 6, borderRadius: R.full, fontSize: 11, fontWeight: 600, padding: "1px 7px",
                    background: res.ok ? C.good : res.ok === false ? C.bad : C.faint, color: C.surface }}>
                    {res.ok ? "✓" : res.ok === false ? "Broken" : "?"}
                  </span>
                )}
              </a>
              <div style={{ padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>{p.source}</span>
                {res && !res.ok && res.reason && <span style={{ fontSize: 11, color: bad ? C.bad : C.muted, lineHeight: 1.35 }}>{res.reason}</span>}
                <div style={{ display: "flex", gap: 6 }}>
                  <Btn small disabled={bad} onClick={() => download(`${API}/listing-hub/photo/?${new URLSearchParams({ id, n: p.n })}`, `${id}-${p.n}.jpg`, toast)}>Save</Btn>
                  <CopyBtn text={p.url} toast={toast} label="Link" what="Photo link copied" />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function PricePlatform({ platform, entry, item, toast, onSaved, unitCost }) {
  const [price, setPrice] = useState("");
  const [mrp, setMrp] = useState("");
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const meta = PLATFORMS.find((p) => p.key === platform);
  const listAt = entry.saved?.price ?? entry.recommended;
  const profit = entry.saved ? entry.saved.expected_profit : entry.profit_at_recommended;
  const w = entry.working;

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/listing-hub/price/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item, platform, price, mrp }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't save the price.", false); return; }
      toast(`${meta.label} price saved ✓`);
      setPrice(""); setMrp("");
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  const clear = async () => {
    await fetch(`${API}/listing-hub/price/`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item, platform }) });
    toast("Back to the recommended price");
    onSaved();
  };

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: meta.color }}>{meta.label}</span>
        {entry.saved ? <Chip color={C.good} bg={C.goodSoft}>Price set{entry.saved.updated_by ? ` by ${entry.saved.updated_by}` : ""}</Chip>
          : <Chip color={C.info} bg={C.infoSoft}>Recommended</Chip>}
      </div>
      <div>
        <p style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>List at</p>
        <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: 34, fontWeight: 700, color: C.ink }}>{rupees(listAt)}</span>
          <CopyBtn text={String(Math.round(listAt))} toast={toast} what="Price copied" />
        </div>
        {entry.saved?.mrp && <p style={{ fontSize: 13, color: C.ink2 }}>MRP {rupees(entry.saved.mrp)}</p>}
        <p style={{ fontSize: 13, color: profit >= 0 ? C.good : C.bad, fontWeight: 600, marginTop: 2 }}>
          ≈ {rupees(profit)} profit per order {profit < 0 ? "(a loss)" : ""}
        </p>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(110px, 1fr))", gap: 8 }}>
        <div style={{ background: C.subtle, borderRadius: R.md, padding: "8px 10px" }}>
          <p style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>RECOMMENDED</p>
          <p style={{ fontSize: 16, fontWeight: 600 }}>{rupees(entry.recommended)}</p>
        </div>
        <div style={{ background: C.badSoft, borderRadius: R.md, padding: "8px 10px" }}>
          <p style={{ fontSize: 11, color: C.bad, fontWeight: 600 }}>NEVER BELOW</p>
          <p style={{ fontSize: 16, fontWeight: 600, color: C.bad }}>{rupees(entry.breakeven)}</p>
        </div>
        {entry.current_selling_price != null && (
          <div style={{ background: C.subtle, borderRadius: R.md, padding: "8px 10px" }}>
            <p style={{ fontSize: 11, color: C.faint, fontWeight: 600 }}>SELLING TODAY</p>
            <p style={{ fontSize: 16, fontWeight: 600 }}>{rupees(entry.current_selling_price)}</p>
            <p style={{ fontSize: 11, color: C.muted }}>≈ {rupees(entry.profit_at_current)} / order</p>
          </div>
        )}
      </div>
      {entry.note && <p style={{ fontSize: 12, color: C.warn, lineHeight: 1.5 }}>{entry.note}</p>}

      <button onClick={() => setWhy((v) => !v)} style={{ alignSelf: "flex-start", fontSize: 12, fontWeight: 600, color: C.brand, background: "none", border: "none", cursor: "pointer", padding: 0 }}>
        {why ? "Hide" : "How is this worked out?"}
      </button>
      {why && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: C.ink2, lineHeight: 1.7 }}>
          <li>Cost per unit (item + GST + packaging): <b>{rupees(unitCost)}</b></li>
          <li>{meta.label} pays you about <b>₹{w.payout_per_rupee} for every ₹1</b> of price{w.payout_offset ? <>, then <b>₹{Math.abs(w.payout_offset)}</b> {w.payout_offset < 0 ? "less" : "more"}</> : null} (from {w.fee_rows.toLocaleString()} delivered orders)</li>
          <li>Out of {w.orders_seen.toLocaleString()} orders of {w.rates_from}: <b>{w.delivered_pct}%</b> delivered, <b>{w.return_pct}%</b> returned, <b>{w.rto_pct}%</b> RTO</li>
          <li>Each return costs about <b>{rupees(Math.abs(w.loss_per_return))}</b>{w.loss_per_rto ? <>, each RTO <b>{rupees(Math.abs(w.loss_per_rto))}</b></> : null}</li>
          <li>Recommended = the price that leaves <b>{rupees(entry.target_profit)}</b> per order after all that, rounded up to end in 9</li>
        </ul>
      )}

      <div style={{ borderTop: `1px solid ${C.sunken}`, paddingTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
        <p style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>Set your own price</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Price ₹" aria-label={`${meta.label} price`}
 style={{ width: 100 }} />
          <Input inputMode="decimal" value={mrp} onChange={(e) => setMrp(e.target.value)} placeholder="MRP ₹ (optional)" aria-label={`${meta.label} MRP`}
 style={{ width: 130 }} />
          <Btn kind="primary" onClick={save} disabled={busy || !price}>{busy ? "Saving…" : "Save"}</Btn>
          {entry.saved && <Btn kind="ghost" onClick={clear}>Use recommended</Btn>}
        </div>
        {price && Number(price) > 0 && entry.breakeven && Number(price) < entry.breakeven && (
          <p style={{ fontSize: 12, color: C.bad, fontWeight: 500 }}>That's below break-even — every order would lose money on average.</p>
        )}
      </div>
    </Card>
  );
}

function PriceSection({ data, toast, target, setTarget, reload }) {
  const pr = data.pricing;
  const [draft, setDraft] = useState(String(target ?? pr.default_target));
  if (!pr.priced) {
    return (
      <Card style={{ background: C.badSoft, border: `1px solid ${C.badLine}`, color: C.bad, fontSize: 13, lineHeight: 1.6 }}>
        <b>This product has no cost price yet.</b> A selling price can't be worked out without it. Ask an admin to add the cost on
        SKU Pricing, then come back — don't list it until then.
      </Card>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Card style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, color: C.ink2 }}>Profit you want per order:</span>
        <span style={{ fontWeight: 600 }}>₹</span>
        <Input inputMode="decimal" value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Target profit per order"
 size="sm" style={{ width: 80 }} />
        <Btn small kind="primary" onClick={() => { const v = Number(draft); if (Number.isFinite(v) && v >= 0) setTarget(v); else toast("Enter a number", false); }}>Recalculate</Btn>
        <span style={{ fontSize: 12, color: C.faint }}>Default is 20% of cost ({rupees(pr.default_target)}). Cost per unit: <b>{rupees(pr.unit_cost)}</b></span>
      </Card>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: 12 }}>
        {PLATFORMS.map((pl) => (
          <PricePlatform key={pl.key} platform={pl.key} entry={pr.platforms[pl.key]} item={data.parent.item_id}
            toast={toast} onSaved={reload} unitCost={pr.unit_cost} />
        ))}
      </div>
    </div>
  );
}

function FieldList({ fields, toast }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 280px), 1fr))", gap: 8 }}>
      {fields.map((f) => (
        <div key={f.key} style={{ display: "flex", alignItems: "flex-start", gap: 8, border: `1px solid ${C.sunken}`, borderRadius: R.md, padding: "8px 10px", background: C.surface }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>{f.label}</p>
            <p style={{ fontSize: 13, color: C.ink, wordBreak: "break-word", whiteSpace: "pre-wrap", maxHeight: 140, overflow: "auto" }}>{f.value}</p>
          </div>
          <CopyBtn text={f.value} toast={toast} label="" what={`${f.label} copied`} />
        </div>
      ))}
    </div>
  );
}

const MATCHED = {
  linked: ["Linked by an admin", C.info, C.infoSoft],
  "made for it": ["Made for this product", C.good, C.goodSoft],
  "SKU ids": ["Found by its SKU ids", C.ink2, C.sunken],
  "name / SKU id": ["Matched by name / SKU id", C.ink2, C.sunken],
};
const LEVEL = { error: [C.bad, C.badSoft, "✗"], warning: [C.warn, C.warnSoft, "⚠"], info: [C.info, C.infoSoft, "ℹ"] };

function ListingCard({ l, toast, goCreate, isAdmin, onUnlink, open, setOpen }) {
  const pl = PLATFORMS.find((p) => p.key === l.platform) || PLATFORMS[0];
  const [mt, mc, mb] = MATCHED[l.matched_by] || [l.matched_by, C.ink2, C.sunken];
  const asText = (fields) => fields.map((f) => `${f.label}: ${f.value}`).join("\n");
  const errors = l.issues.filter((i) => i.level === "error").length;
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
        <button onClick={() => setOpen(!open)} style={{ textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer", minWidth: 0, flex: "1 1 260px" }}>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Chip color={pl.color} bg={`${pl.color}14`}>{l.kind === "template" ? "Extension template" : `${pl.label} sheet`}</Chip>
            <Chip>{l.category_short}</Chip>
            <Chip color={mc} bg={mb}>{mt}</Chip>
            {errors > 0 && <Chip color={C.bad} bg={C.badSoft}>{errors} problem{errors === 1 ? "" : "s"}</Chip>}
          </div>
          <p style={{ fontSize: 14, fontWeight: 600, color: C.ink, marginTop: 6, wordBreak: "break-all" }}>{l.filename}</p>
          <p style={{ fontSize: 12, color: C.muted }}>
            {fmtDate(l.created_at)}{l.skus.length ? ` · ${l.skus.length} SKU${l.skus.length === 1 ? "" : "s"}` : ""} · {l.fields.length} details
            <span style={{ color: C.brand, fontWeight: 600 }}> · {open ? "Hide ▲" : "Show details ▼"}</span>
          </p>
        </button>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <CopyBtn text={asText(l.fields)} toast={toast} label="Copy all" what="All details copied" />
          {l.kind === "sheet" && <Btn small onClick={() => download(`${API}/bulk-listing/batches/${l.id}/download/`, l.filename, toast)}>Sheet</Btn>}
          {l.kind === "sheet" && l.platform === "meesho" && <Btn small kind="primary" onClick={() => goCreate("meesho", l.id, l.filename)}>Start from this</Btn>}
          {l.kind === "template" && l.source_url && <a href={l.source_url} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 600, color: C.info, alignSelf: "center" }}>Open form ↗</a>}
          {isAdmin && l.matched_by === "linked" && <Btn small kind="ghost" onClick={() => onUnlink(l)}>Unlink</Btn>}
        </div>
      </div>

      {l.issues.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {l.issues.map((i, k) => {
            const [c, bg, icon] = LEVEL[i.level] || LEVEL.info;
            return <div key={k} style={{ background: bg, color: c, borderRadius: R.md, padding: "7px 11px", fontSize: 13, fontWeight: 500, lineHeight: 1.45 }}>{icon} {i.text}</div>;
          })}
        </div>
      )}
      {l.issues.length === 0 && <p style={{ fontSize: 13, color: C.good, fontWeight: 600 }}>No problems found in this listing.</p>}

      {open && (
        <>
          <FieldList fields={l.fields} toast={toast} />
          {l.skus.length > 0 && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>Per SKU</p>
              {l.skus.map((s) => (
                <div key={s.sku_id} style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2, wordBreak: "break-all" }}>{s.sku_id}</span>
                    <span style={{ fontSize: 12, color: s.image_count ? C.muted : C.bad, fontWeight: 600 }}>{s.image_count} photo{s.image_count === 1 ? "" : "s"}</span>
                  </div>
                  {s.images.length > 0 && (
                    <div style={{ display: "flex", gap: 6, overflowX: "auto" }}>
                      {s.images.map((u, k) => (
                        <a key={k} href={u} target="_blank" rel="noreferrer" style={{ flex: "0 0 56px", height: 56, borderRadius: R.md, overflow: "hidden", background: C.subtle, border: `1px solid ${C.sunken}` }}>
                          <img src={u} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        </a>
                      ))}
                    </div>
                  )}
                  {s.fields.length > 0 && <FieldList fields={s.fields} toast={toast} />}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function ListingsSection({ data, toast, goCreate, reload }) {
  const [openId, setOpenId] = useState(() => (data.listings[0] ? `${data.listings[0].kind}-${data.listings[0].id}` : null));
  const [cat, setCat] = useState("");
  const [linking, setLinking] = useState(false);
  const product = data.product;
  const productFields = product ? [
    ["name", "Product name", product.name], ["size", "Size", product.size], ["weight", "Weight", product.weight],
    ["hsn", "HSN code", product.hsn_code], ["description", "Description", product.description],
  ].filter(([, , v]) => v).map(([key, label, value]) => ({ key, label, value })) : [];
  const cats = [...new Set(data.listings.map((l) => l.category_short))];
  const shown = data.listings.filter((l) => !cat || l.category_short === cat);

  const unlink = async (l) => {
    const res = await fetch(`${API}/listing-hub/link/`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: l.kind, object_id: l.id, id: null }) });
    if (res.ok) { toast("Unlinked"); reload(); } else toast("Couldn't unlink it.", false);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {productFields.length > 0 && (
        <Card>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <p style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>Product info</p>
            <div style={{ display: "flex", gap: 6 }}>
              {product.drive_link && <a href={product.drive_link} target="_blank" rel="noreferrer" style={{ fontSize: 13, fontWeight: 600, color: C.info }}>Open Drive folder ↗</a>}
              <CopyBtn text={productFields.map((f) => `${f.label}: ${f.value}`).join("\n")} toast={toast} label="Copy all" what="Product info copied" />
            </div>
          </div>
          <FieldList fields={productFields} toast={toast} />
        </Card>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {cats.length > 1 && ["", ...cats].map((c) => (
            <button key={c || "all"} onClick={() => setCat(c)}
              style={{ padding: "6px 12px", borderRadius: R.full, fontSize: 13, fontWeight: 600, cursor: "pointer",
                border: `1px solid ${cat === c ? C.brand : C.line}`, background: cat === c ? C.brandSoft : C.surface, color: cat === c ? C.brand : C.ink2 }}>
              {c ? `🏷 ${c}` : `All · ${data.listings.length}`}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {data.is_admin && <Btn small onClick={() => setLinking((v) => !v)}>Link a saved listing</Btn>}
          <Btn small kind="primary" onClick={() => goCreate("meesho")} disabled={!data.pricing.priced}>New Meesho listing</Btn>
          <Btn small kind="primary" onClick={() => goCreate("flipkart")} disabled={!data.pricing.priced}>New Flipkart listing</Btn>
        </div>
      </div>
      {linking && <LinkPanel forItem={data.parent.item_id} toast={toast} onClose={() => setLinking(false)} onLinked={reload} />}

      {data.listings.length === 0 ? (
        <Card style={{ fontSize: 13, color: C.muted, lineHeight: 1.6 }}>
          No saved listings for this product yet — no Bulk Listing sheet or extension template is linked to it.
          {data.is_admin ? " If an older sheet belongs to it, use “Link a saved listing”." : " If one should be here, ask an admin to link it."}
        </Card>
      ) : shown.map((l) => {
        const key = `${l.kind}-${l.id}`;
        return <ListingCard key={key} l={l} toast={toast} goCreate={goCreate} isAdmin={data.is_admin} onUnlink={unlink}
          open={openId === key} setOpen={(v) => setOpenId(v ? key : null)} />;
      })}
    </div>
  );
}

function SkuSection({ data, toast }) {
  const skus = data.skus;
  if (!skus.length) {
    return <Card style={{ color: C.muted, fontSize: 13 }}>No SKU ids under this product yet. They're added when a listing of it is approved, or by an admin on SKU Pricing → SKU Link.</Card>;
  }
  const hasTask = skus.some((s) => s.task);
  const heads = ["SKU id", "Orders", "Last order", ...(hasTask ? ["Listed at", "MRP", "HSN", "Task"] : []), ""];
  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px", display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <p style={{ fontSize: 13, color: C.ink2 }}>{skus.length} SKU id{skus.length === 1 ? "" : "s"} — most-sold first{hasTask ? " · prices from Team Tasks listings" : ""}</p>
        <CopyBtn text={skus.map((s) => s.sku_id).join("\n")} toast={toast} label="Copy all SKU ids" what="SKU ids copied" />
      </div>

        <Table>
          <thead><tr>{heads.map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
          <tbody>
            {skus.map((s, i) => (
              <tr key={s.sku_id}>
                <Td strong style={{ wordBreak: "break-all" }}>{s.sku_id}</Td>
                <Td num>{s.orders.toLocaleString()}</Td>
                <Td num>{fmtDate(s.last_order)}</Td>
                {hasTask && <>
                  <Td num>{s.task?.listing_price != null ? rupees(s.task.listing_price) : "—"}</Td>
                  <Td num>{s.task?.mrp != null ? rupees(s.task.mrp) : "—"}</Td>
                  <Td num>{s.task?.hsn_code || "—"}</Td>
                  <Td num>{s.task ? <Chip color={s.task.status === "APPROVED" ? C.good : s.task.status === "REJECTED" ? C.bad : C.warn}
                    bg={s.task.status === "APPROVED" ? C.goodSoft : s.task.status === "REJECTED" ? C.badSoft : C.warnSoft}>{(s.task.status || "").toLowerCase()}</Chip> : "—"}</Td>
                </>}
                <Td num><CopyBtn text={s.sku_id} toast={toast} label="" what="SKU id copied" /></Td>
              </tr>
            ))}
          </tbody>
        </Table>

    </Card>
  );
}

function PauseControl({ data, toast, reload, onCancel }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (paused) => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/listing-hub/pause/`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: data.parent.item_id, paused, note }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { toast(d.error || "Couldn't change it.", false); return; }
      toast(paused ? "Paused — listing managers won't see it now" : "Resumed — visible to listing managers again");
      setNote(""); reload();
    } finally {
      setBusy(false);
    }
  };
  if (!data.is_admin) return null;
  if (data.paused) {
    return (
      <div style={{ background: C.warnSoft, border: `1px solid ${C.warnLine}`, borderRadius: R.lg, padding: "12px 16px",
        display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ fontSize: 13, color: C.warn, lineHeight: 1.5 }}>
          <b>Paused for listing</b> — listing managers can't see this product in the hub.
          <div style={{ fontSize: 12 }}>{data.paused.by ? `By ${data.paused.by} · ` : ""}{fmtDate(data.paused.at)}{data.paused.note ? ` · “${data.paused.note}”` : ""}</div>
        </div>
        <Btn kind="primary" disabled={busy} onClick={() => send(false)}>Resume listing</Btn>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", background: C.subtle, borderRadius: R.lg, padding: 10 }}>
      <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why? e.g. out of stock, price under review (optional)"
 style={{ flex: "1 1 240px" }} />
      <Btn kind="primary" disabled={busy} onClick={() => send(true)}>Pause listing</Btn>
      <Btn small kind="ghost" onClick={onCancel}>Cancel</Btn>
    </div>
  );
}

const TABS = [
  { key: "photos", label: "Photos" },
  { key: "price", label: "Price" },
  { key: "listings", label: "Saved listings" },
  { key: "skus", label: "SKU ids" },
];

function ProductView({ item, onBack, toast }) {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [tab, setTab] = useState("photos");
  const [target, setTarget] = useState(() => {
    const v = Number(safeGet(TARGET_KEY));
    return Number.isFinite(v) && safeGet(TARGET_KEY) ? v : null;
  });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const [pauseOpen, setPauseOpen] = useState(false);

  useEffect(() => {
    let off = false;
    setError(null);
    const params = new URLSearchParams({ id: item });
    if (target != null) params.set("target", target);
    fetch(`${API}/listing-hub/product/?${params}`)
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || `Couldn't load (${r.status})`); return d; })
      .then((d) => { if (!off) setData(d); })
      .catch((e) => { if (!off) setError(e.message); });
    return () => { off = true; };
  }, [item, target, tick]);

  const reload = () => setTick((x) => x + 1);
  const saveTarget = (v) => { setTarget(v); safeSet(TARGET_KEY, String(v)); };
  const goCreate = (platform, batchId, filename) => {
    const q = new URLSearchParams({ parent: item, platform });
    if (batchId) { q.set("duplicate", batchId); if (filename) q.set("filename", filename); }
    navigate(`/bulk-listing?${q}`);
  };

  if (error) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div><Btn onClick={onBack}>← All products</Btn></div>
        <Card style={{ color: C.bad }}>{error}</Card>
      </div>
    );
  }
  if (!data) {
    return <Loading />;
  }
  const p = data.parent;
  const listAt = data.pricing.priced ? (data.pricing.platforms.meesho.saved?.price ?? data.pricing.platforms.meesho.recommended) : null;
  const platformsListed = [...new Set(data.listings.map((l) => l.platform))];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <Btn onClick={onBack}>← All products</Btn>
        {data.is_admin && !data.paused && !pauseOpen && <Btn onClick={() => setPauseOpen(true)}>Pause listing</Btn>}
      </div>
      {(data.paused || pauseOpen) && <PauseControl data={data} toast={toast} onCancel={() => setPauseOpen(false)}
        reload={() => { setPauseOpen(false); reload(); }} />}

      <Card style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ width: isMobile ? 88 : 120, height: isMobile ? 88 : 120, borderRadius: R.lg, overflow: "hidden", background: C.subtle, flex: "0 0 auto",
          display: "flex", alignItems: "center", justifyContent: "center" }}>
          {p.image_url ? <img src={p.image_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <Icon name="inventory" size={28} />}
        </div>
        <div style={{ flex: "1 1 220px", minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: C.ink, wordBreak: "break-word" }}>{p.item_id}</h2>
            <CopyBtn text={p.item_id} toast={toast} label="" what="Product name copied" />
          </div>
          {data.product?.name && data.product.name !== p.item_id && <p style={{ fontSize: 13, color: C.muted }}>{data.product.name}</p>}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <Chip>{data.skus.length} SKU ids</Chip>
            <Chip>{data.photos.length} photos</Chip>
            <Chip>{data.listings.length} saved listing{data.listings.length === 1 ? "" : "s"}</Chip>
            {data.issue_count > 0 && <Chip color={C.bad} bg={C.badSoft}>{data.issue_count} listing problem{data.issue_count === 1 ? "" : "s"}</Chip>}
            {listAt != null && <Chip color={C.good} bg={C.goodSoft}>Meesho: list at {rupees(listAt)}</Chip>}
            {!data.pricing.priced && <Chip color={C.bad} bg={C.badSoft}>No cost price — don't list yet</Chip>}
            {PLATFORMS.map((pl) => platformsListed.includes(pl.key) && <Chip key={pl.key} color={pl.color} bg={`${pl.color}14`}>On {pl.label} </Chip>)}
            {(data.categories || []).map((c) => <Chip key={c}>{c}</Chip>)}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn kind="primary" onClick={() => goCreate("meesho")} disabled={!data.pricing.priced}>Create Meesho listing</Btn>
          <Btn kind="primary" onClick={() => goCreate("flipkart")} disabled={!data.pricing.priced}>Create Flipkart listing</Btn>
        </div>
      </Card>

      <div role="tablist" style={{ display: "flex", gap: 6, overflowX: "auto", paddingBottom: 2 }}>
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
            style={{ padding: "9px 14px", borderRadius: R.lg, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
              border: `1px solid ${tab === t.key ? C.brand : C.line}`, background: tab === t.key ? C.brand : C.surface,
              color: tab === t.key ? C.surface : C.ink2 }}>
            {t.label}{t.key === "listings" ? ` · ${data.listings.length}` : ""}
            {t.key === "listings" && data.issue_count > 0 && <Icon name="alert" size={18} style={{ color: tab === t.key ? C.surface : C.bad }} />}
          </button>
        ))}
      </div>

      {tab === "photos" && <PhotosSection data={data} toast={toast} />}
      {tab === "price" && <PriceSection data={data} toast={toast} target={target} setTarget={saveTarget} reload={reload} />}
      {tab === "listings" && <ListingsSection data={data} toast={toast} goCreate={goCreate} reload={reload} />}
      {tab === "skus" && <SkuSection data={data} toast={toast} />}
    </div>
  );
}

// ── the page ─────────────────────────────────────────────────────────────────

export function ListingHubTab() {
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const item = params.get("product");
  // Shown on the search screen until dismissed; on a product page only when asked for.
  const [guide, setGuide] = useState(() => safeGet(GUIDE_KEY) !== "1" && !params.get("product"));
  const [toast, toastNode] = useToast();

  const hideGuide = () => { setGuide(false); safeSet(GUIDE_KEY, "1"); };
  const open = (id) => { setParams({ product: id }); setGuide(false); window.scrollTo?.(0, 0); };
  const back = () => setParams({});

  const header = useMemo(() => (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
      <div>
        <h1>Listing Hub</h1>
        <p style={{ fontSize: 13, color: C.muted, maxWidth: 680, lineHeight: 1.5 }}>
          Everything you need to list a product on Meesho or Flipkart — photos, the price to list at, every detail from earlier
          listings and its SKU ids — in one place.
        </p>
      </div>
      {!guide && <Btn onClick={() => setGuide(true)}>How to use</Btn>}
    </div>
  ), [guide]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {header}
      {guide && <Guide onHide={hideGuide} compact={isMobile} />}
      {item ? <ProductView key={item} item={item} onBack={back} toast={toast} /> : <SearchView onOpen={open} toast={toast} />}
      {toastNode}
    </div>
  );
}
