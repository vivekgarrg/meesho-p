import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Alert, Badge, Button, C, Card, Icon, Input, Loading, MONO, R, SHADOW, Select, Spinner, Table, Td, confirm, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";
import { btn } from "../../legacy";

/*
 * Meesho Inventory — the Meesho panel's Inventory page (Active, Paused,
 * Activation pending) as the sync worker last read it, for every business on
 * this desk, grouped by parent SKU (as linked on SKU Pricing). An admin can
 * pause a whole parent, a SKU, or any selection: the worker sends it to
 * Meesho one catalog per request and reads the inventory again afterwards.
 */

const VIEWS = [
  { key: "live", label: "Live", tone: C.good },
  { key: "paused", label: "Paused", tone: C.warn },
  { key: "pending", label: "Activation pending", tone: C.info },
];
const COUNT_TILES = [
  { key: "active", label: "Active", tone: C.good },
  { key: "paused", label: "Paused", tone: C.warn },
  { key: "activation_pending", label: "Activation pending", tone: C.info },
  { key: "blocked", label: "Blocked", tone: C.bad },
];
const GROUPS_PER_PAGE = 60;
const BUSY = ["QUEUED", "RUNNING"];

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const money = (v) => (v === null || v === undefined || v === "" ? "—" : `₹${Number(v).toLocaleString("en-IN")}`);
const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);

function Thumb({ src, size = 40 }) {
  const [bad, setBad] = useState(false);
  return (
    <div style={{ width: size, height: size, borderRadius: R.md, overflow: "hidden", flexShrink: 0, background: C.subtle, border: `1px solid ${C.line}`,
      display: "flex", alignItems: "center", justifyContent: "center" }}>
      {src && !bad ? <img src={src} alt="" loading="lazy" onError={() => setBad(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        : <span style={{ fontSize: 11, color: C.faint }}>no image</span>}
    </div>
  );
}

function Check({ checked, partial, onChange, label }) {
  return (
    <input type="checkbox" aria-label={label} checked={checked} ref={(el) => { if (el) el.indeterminate = !checked && partial; }}
      onChange={onChange} onClick={(e) => e.stopPropagation()}
      style={{ width: 18, height: 18, accentColor: C.brand, flexShrink: 0, cursor: "pointer" }} />
  );
}

function StockTag({ n }) {
  if (n === null || n === undefined) return <span style={{ color: C.faint }}>—</span>;
  return <span style={{ fontWeight: 600, color: n === 0 ? C.bad : n < 10 ? C.warn : C.ink }}>{n}</span>;
}

/** How the latest pause went (one run per business, sent together). */
function PauseStatus({ pauses, showBiz }) {
  const first = pauses?.[0];
  if (!first || Date.now() - new Date(first.queued_at) > 60 * 60 * 1000) return null;
  const t = new Date(first.queued_at);
  const runs = pauses.filter((p) => Math.abs(t - new Date(p.queued_at)) < 60 * 1000);
  const busy = runs.some((r) => BUSY.includes(r.status));
  const ok = runs.every((r) => r.status === "OK");
  const tone = busy ? { bg: C.infoSoft, border: C.infoLine, fg: C.info } : ok ? { bg: C.goodSoft, border: C.goodLine, fg: C.good }
    : { bg: C.badSoft, border: C.badLine, fg: C.bad };
  const n = sum(runs, (r) => r.records);
  return (
    <div role="status" style={{ background: tone.bg, border: `1px solid ${tone.border}`, borderRadius: R.lg, padding: "10px 14px", color: tone.fg,
      fontSize: 13, fontWeight: 600, display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
        {busy && <Spinner size={14} />}
        {busy ? `Pausing ${plural(n, "SKU")} on Meesho…` : ok && runs.length === 1 ? `✓ ${runs[0].message}` : ok ? `✓ Paused ${plural(n, "SKU")}` : "Some SKUs weren't paused"}
      </span>
      {(showBiz || runs.length > 1 || !ok) && runs.map((r) => (
        <span key={r.id} style={{ fontSize: 13, fontWeight: 500 }}>{runs.length > 1 || showBiz ? `${r.business_name}: ` : ""}{r.message}</span>
      ))}
    </div>
  );
}

/** How the latest stock update went (one run per business, sent together). */
function StockStatus({ runs: all, showBiz }) {
  const first = all?.[0];
  if (!first || Date.now() - new Date(first.queued_at) > 30 * 60 * 1000) return null;
  const t = new Date(first.queued_at);
  const runs = all.filter((p) => Math.abs(t - new Date(p.queued_at)) < 60 * 1000);
  const busy = runs.some((r) => ["QUEUED", "RUNNING"].includes(r.status));
  const ok = runs.every((r) => r.status === "OK");
  return (
    <div role="status" style={{ background: busy ? C.infoSoft : ok ? C.goodSoft : C.badSoft, border: `1px solid ${busy ? C.infoLine : ok ? C.goodLine : C.badLine}`,
      borderRadius: R.lg, padding: "10px 14px", color: busy ? C.info : ok ? C.good : C.bad, fontSize: 13, fontWeight: 600, display: "flex", flexDirection: "column", gap: 3 }}>
      <span>{busy ? "Setting stock on Meesho, SKU by SKU…" : ok ? `✓ ${runs.length === 1 ? runs[0].message : "Stock updated"}` : "Some SKUs weren't updated"}</span>
      {(showBiz || runs.length > 1 || !ok) && runs.map((r) => <span key={r.id} style={{ fontSize: 13, fontWeight: 500 }}>{r.business_name}: {r.message}</span>)}
    </div>
  );
}

/**
 * Set stock on the chosen SKUs — on Meesho, one SKU after another (a parent's
 * in order). Stock on a paused SKU unpauses it; 0 takes a live one out of stock.
 */
function StockDialog({ ask, listingById, onClose, onSent }) {
  const rows = ask.ids.map((id) => listingById.get(id)).filter(Boolean);
  const paused = rows.filter((l) => l.archived).length;
  const [stock, setStock] = useState(ask.unpause ? "1000" : String(rows.length === 1 ? rows[0].inventory ?? 1000 : 1000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const n = Number(stock);
  const valid = stock !== "" && Number.isInteger(n) && n >= 0 && n <= 99999;
  const send = async () => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`${API}/meesho-live-inventory/stock/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listings: rows.map((l) => l.id), inventory: n }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || "Couldn't send it."); return; }
      onSent();
    } catch { setError("Network error."); }
    finally { setBusy(false); }
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Set stock" onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 3400, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card onClick={(e) => e.stopPropagation()} as="div" style={{ maxWidth: 440, width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 20, fontWeight: 700, color: C.ink }}>{ask.unpause ? "Unpause" : "Set stock"}{ask.what ? ` — ${ask.what}` : ""}</div>
        <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.5 }}>
          {plural(rows.length, "SKU")} on Meesho, one after another.
          {paused > 0 && n > 0 && <> <b>{plural(paused, "paused SKU")}</b> will be unpaused.</>}
          {n === 0 && rows.length - paused > 0 && <> Stock 0 takes them out of stock.</>}
        </div>
        <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, fontWeight: 600, color: C.ink2 }}>
          Stock for each SKU
          <Input autoFocus type="number" min={0} max={99999} value={stock} onChange={(e) => setStock(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && valid && !busy) send(); }}
 mono />
        </label>
        {error && <div style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{error}</div>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <Button onClick={onClose} disabled={busy} >Cancel</Button>
          <Button onClick={send} disabled={busy || !valid} variant="primary">
            {busy ? "Sending…" : ask.unpause ? `Unpause ${plural(rows.length, "SKU")}` : `Set stock on ${plural(rows.length, "SKU")}`}
          </Button>
        </div>
      </Card>
    </div>
  );
}

const stockBtn = (busy) => ({ ...btn("ghost", "sm"), color: C.good, opacity: busy ? 0.5 : 1, whiteSpace: "nowrap" });

function ListingRow({ l, view, admin, picked, onPick, isMobile, onStock, busy }) {
  const selectable = admin;
  return (
    <div onClick={selectable ? onPick : undefined}
      style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 10px 8px 34px", borderTop: `1px solid ${C.sunken}`,
        background: picked ? C.brandSoft : "transparent", cursor: selectable ? "pointer" : "default", fontSize: 13 }}>
      {selectable && <Check checked={picked} onChange={onPick} label={`Select ${l.catalog_name}`} />}
      <Thumb src={l.image} size={32} />
      <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 1 }}>
        <span style={{ fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.name || l.catalog_name}</span>
        <span style={{ color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          Catalog <span style={{ fontFamily: MONO }}>{l.catalog_id}</span>{l.variation && l.variation !== "Free Size" ? ` · ${l.variation}` : ""}{!isMobile && l.category ? ` · ${l.category}` : ""}
        </span>
      </div>
      <span style={{ minWidth: 54, textAlign: "right" }} title="Stock on Meesho"><StockTag n={l.inventory} /></span>
      {!isMobile && <span style={{ minWidth: 64, textAlign: "right", color: C.ink2 }}>{money(l.price)}</span>}
      <span style={{ minWidth: isMobile ? 0 : 92, textAlign: "right" }}>
        {l.archived ? <Badge tone="warn">Paused{l.archived_at ? ` ${l.archived_at}` : ""}</Badge>
          : l.inventory === 0 ? <Badge tone="bad">Out of stock</Badge> : <Badge tone="good">Live</Badge>}
      </span>
      {admin && onStock && (
        <button onClick={(e) => { e.stopPropagation(); onStock([l.id], l.sku_id || l.catalog_name, l.archived); }} disabled={busy} style={stockBtn(busy)}>
          {l.archived ? "Unpause" : "Stock"}
        </button>
      )}
    </div>
  );
}

function SkuBlock({ sku, view, admin, picked, toggle, onPause, onStock, isMobile, busy }) {
  const [open, setOpen] = useState(false);
  const ids = sku.listings.map((l) => l.id);
  const on = ids.filter((id) => picked.has(id)).length;
  const selectable = admin;
  const paused = view === "paused";
  return (
    <div style={{ borderTop: `1px solid ${C.sunken}` }}>
      <div onClick={() => setOpen((v) => !v)} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 10px", cursor: "pointer" }}>
        {selectable && <Check checked={on === ids.length} partial={on > 0} onChange={() => toggle(ids, on !== ids.length)} label={`Select ${sku.sku_id}`} />}
        <span style={{ color: C.faint, width: 12, fontSize: 11 }}>{<Icon name={open ? "down" : "right"} size={16} />}</span>
        <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sku.sku_id}</span>
        <span style={{ fontSize: 12, color: C.muted, whiteSpace: "nowrap" }}>{plural(sku.listings.length, "catalog")}</span>
        <span style={{ minWidth: 54, textAlign: "right", fontSize: 13 }}><StockTag n={sum(sku.listings, (l) => l.inventory)} /></span>
        {admin && (
          <button onClick={(e) => { e.stopPropagation(); onStock(ids, `SKU ${sku.sku_id}`, paused); }} disabled={busy} style={stockBtn(busy)}>
            {paused ? "Unpause SKU" : "Set stock"}
          </button>
        )}
        {admin && !paused && (
          <Button onClick={(e) => { e.stopPropagation(); onPause(ids, `SKU ${sku.sku_id}`); }} disabled={busy}
 size="sm">Pause SKU</Button>
        )}
      </div>
      {open && sku.listings.map((l) => (
        <ListingRow key={l.id} l={{ ...l, sku_id: sku.sku_id }} view={view} admin={admin} picked={picked.has(l.id)} onPick={() => toggle([l.id], !picked.has(l.id))}
          isMobile={isMobile} onStock={onStock} busy={busy} />
      ))}
    </div>
  );
}

function ParentCard({ g, view, admin, picked, toggle, onPause, onStock, showBiz, isMobile, busy }) {
  const [open, setOpen] = useState(false);
  const ids = g.skus.flatMap((s) => s.listings.map((l) => l.id));
  const on = ids.filter((id) => picked.has(id)).length;
  const selectable = admin;
  const paused = view === "paused";
  const title = g.parent || "No parent SKU";
  return (
    <Card pad={false} style={{ border: on ? `1px solid ${C.brandLine}` : undefined }}>
      <div onClick={() => setOpen((v) => !v)} style={{ display: "flex", gap: 12, alignItems: "center", padding: "12px 14px", cursor: "pointer", flexWrap: isMobile ? "wrap" : "nowrap" }}>
        {selectable && <Check checked={on === ids.length} partial={on > 0} onChange={() => toggle(ids, on !== ids.length)} label={`Select ${title}`} />}
        <Thumb src={g.image} size={44} />
        <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontWeight: 600, fontSize: 14, color: g.parent ? C.ink : C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {title}{!g.parent && <span style={{ fontWeight: 500, fontSize: 12 }}> — link these on <Link to="/pricing" onClick={(e) => e.stopPropagation()} style={{ color: C.brand }}>SKU Pricing</Link></span>}
          </span>
          <span style={{ fontSize: 12, color: C.muted, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {showBiz && <Badge>{g.business_name}</Badge>}
            {plural(g.skus.length, "SKU")} · {plural(ids.length, "listing")} · stock <StockTag n={sum(g.skus.flatMap((s) => s.listings), (l) => l.inventory)} />
          </span>
        </div>
        {admin && (
          <button onClick={(e) => { e.stopPropagation(); onStock(ids, g.parent ? `parent ${g.parent}` : plural(g.skus.length, "unlinked SKU"), paused); }}
            disabled={busy} style={{ ...stockBtn(busy), fontWeight: 600 }}>{paused ? "Unpause parent" : "Set stock"}</button>
        )}
        {admin && !paused && (
          <Button onClick={(e) => { e.stopPropagation(); onPause(ids, g.parent ? `parent ${g.parent}` : `${plural(g.skus.length, "unlinked SKU")}`); }} disabled={busy}
 size="sm">Pause parent</Button>
        )}
        <span style={{ color: C.faint, fontSize: 12 }}>{<Icon name={open ? "down" : "right"} size={16} />}</span>
      </div>
      {open && g.skus.map((s) => (
        <SkuBlock key={s.sku_id} sku={s} view={view} admin={admin} picked={picked} toggle={toggle} onPause={onPause} onStock={onStock} isMobile={isMobile} busy={busy} />
      ))}
    </Card>
  );
}

// ── Whole-account actions (admin): pause the SKUs with no orders; stock to 0 and back ─────
// Server: meesho_bulk.py. The worker does the Meesho side (MeeshoArchiveJob, MeeshoStockHoldJob).
async function api(path, method = "GET", body) {
  const res = await fetch(`${API}/meesho-live-inventory/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : { error: "Couldn't reach the server." };
  return { ok: !!res && res.ok, data };
}
const day = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "never");
const HOLD_STATE = {
  ZEROED: ["At 0 — to restore", "#B45309"], RESTORE_FAILED: ["Restore refused — try again", C.bad], RESTORED: ["Stock given back", "#059669"],
  SAVED: ["Saved, not set to 0", C.ink2], ZERO_FAILED: ["Meesho refused the 0 (kept its stock)", C.bad],
  SKIPPED_PAUSED: ["Paused — not touched", C.muted], SKIPPED_ZERO: ["Already 0 — not touched", C.muted],
  SKIPPED_UNKNOWN: ["Stock unknown — not touched", C.muted], READ_FAILED: ["Catalog unreadable — not touched", C.muted],
  SKIPPED_CHANGED: ["Restocked since — left as is", C.muted], PLANNED: ["Waiting to be read", C.muted],
};
const HOLD_STATUS = {
  QUEUED: "Waiting for the worker…", HOLDING: "Reading and saving each SKU's stock, then setting it to 0…", HELD: "Held at 0",
  RESTORING: "Giving the stock back…", RESTORED: "Restored", FAILED: "Nothing was set to 0",
};

function IdlePause({ isMobile, onSent }) {
  const [days, setDays] = useState(30);
  const [perCatalog, setPerCatalog] = useState(false);
  const [res, setRes] = useState(null);
  const [off, setOff] = useState(() => new Set());       // unticked
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const find = async () => {
    setBusy(true); setMsg(null); setOff(new Set());
    const r = await api(`idle/?days=${days}&per_catalog=${perCatalog ? 1 : 0}`);
    setBusy(false);
    if (r.ok) setRes(r.data); else { setRes(null); setMsg({ bad: true, text: r.data.error || "Couldn't make the list." }); }
  };
  const usable = (res?.businesses || []).filter((b) => !b.stale && !b.problem);
  const chosen = usable.flatMap((b) => b.rows.filter((x) => !off.has(x.id)).map((x) => x.id));
  const pause = async () => {
    if (!(await confirm(`Pause ${chosen.length} SKU${chosen.length === 1 ? "" : "s"} on Meesho that had no order in the last ${res.days} days?\n\nThey can be brought back with Set stock.`))) return;
    setBusy(true); setMsg(null);
    const r = await api("idle/pause/", "POST", { days: res.days, per_catalog: res.per_catalog, listings: chosen });
    setBusy(false);
    if (r.ok) { setMsg({ text: `Pausing ${r.data.skus} SKUs — the worker sends them catalog by catalog; the list updates when it's done.` }); setRes(null); onSent(); }
    else setMsg({ bad: true, text: r.data.error || "Couldn't pause." });
  };
  const flip = (id) => setOff((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div style={{ fontWeight: 700, color: C.ink }}>Pause SKUs with no orders</div>
      <div style={{ fontSize: 13, color: C.muted }}>
        Live SKUs without a single order in the chosen days (from the orders table). SKUs listed within those days are left alone, and nothing is
        paused for a business whose order data isn't current.
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>No orders in the last{" "}
          <Select value={days} onChange={(e) => { setDays(Number(e.target.value)); setRes(null); }} size="sm">
            {[7, 15, 30, 45, 60, 90, 120, 180].map((d) => <option key={d} value={d}>{d} days</option>)}
          </Select></label>
        <label style={{ fontSize: 13, color: C.ink2, display: "flex", gap: 5, alignItems: "center" }}>
          <input type="checkbox" checked={perCatalog} onChange={(e) => { setPerCatalog(e.target.checked); setRes(null); }} />
          per catalog (a SKU's copy in a catalog that gets no orders counts as idle)</label>
        <Button onClick={find} disabled={busy} size="sm">{busy && !res ? "Finding…" : "Find SKUs"}</Button>
      </div>
      {msg && <div role="status" style={{ fontSize: 13, fontWeight: 600, color: msg.bad ? C.bad : C.good }}>{msg.bad ? "" : ""} {msg.text}</div>}
      {res && res.businesses.map((b) => (
        <div key={b.business_id} style={{ border: `1px solid ${C.line}`, borderRadius: R.md, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 13, color: C.ink2 }}>
            <b>{b.business_name}</b> · {b.count} idle since {day(b.since)} · kept: {b.kept_ordered} with orders, {b.kept_new} listed too recently · newest order {day(b.newest_order)}
          </div>
          {b.problem && <div style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{b.problem}</div>}
          {b.stale && <div style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>The newest order is from {day(b.newest_order)} — the order data isn't current (more than {res.fresh_days} days old), so nothing is paused here. Let the orders sync catch up first.</div>}
          {!b.stale && !b.problem && b.rows.length > 0 && (
            <div style={{ maxHeight: 280, overflowY: "auto", border: `1px solid ${C.sunken}`, borderRadius: R.md }}>
              {b.rows.map((x) => (
                <label key={x.id} style={{ display: "flex", gap: 8, alignItems: "center", padding: "6px 8px", borderBottom: `1px solid ${C.sunken}`, cursor: "pointer", minWidth: 0 }}>
                  <input type="checkbox" checked={!off.has(x.id)} onChange={() => flip(x.id)} />
                  <Thumb src={x.image} size={30} />
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                    <b style={{ fontFamily: MONO, wordBreak: "break-word" }}>{x.sku}</b>{x.variation ? ` · ${x.variation}` : ""}
                    <span style={{ color: C.muted }}> · catalog {x.catalog_id}</span></span>
                  <span style={{ fontSize: 12, color: C.muted, whiteSpace: "nowrap" }}>last order {day(x.last_order)} · stock {x.inventory ?? "—"}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
      {res && chosen.length > 0 && (
        <Button onClick={pause} disabled={busy} variant="primary" style={{ alignSelf: isMobile ? "stretch" : "flex-start" }}>
          {busy ? "Sending…" : `Pause ${chosen.length} SKU${chosen.length === 1 ? "" : "s"}`}</Button>
      )}
    </Card>
  );
}

function StockHold({ isMobile, onSent }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [open, setOpen] = useState(null);
  const load = useCallback(async () => {
    const r = await api("stock-hold/");
    if (r.ok) setD(r.data); else setMsg({ bad: true, text: r.data.error || "Couldn't read the stock holds." });
  }, []);
  useEffect(() => { load(); }, [load]);
  const working = (d?.businesses || []).some((b) => b.hold?.working);
  useEffect(() => { if (!working) return undefined; const t = setInterval(load, 5000); return () => clearInterval(t); }, [working, load]);
  const start = async (b) => {
    const typed = window.prompt(`Set the stock of every live SKU of ${b.business_name} on Meesho to 0?\n\n`
      + `First each SKU's stock is read from Meesho and saved; then it is set to 0. Paused SKUs are not touched. `
      + `The nightly stock top-up skips ${b.business_name} until you restore.\n\nType ZERO to go ahead.`);
    if ((typed || "").trim().toUpperCase() !== "ZERO") return;
    setBusy(true); setMsg(null);
    const r = await api("stock-hold/start/", "POST", { businesses: [b.business_id] });
    setBusy(false);
    if (r.ok) setMsg({ text: `${b.business_name}: saving each SKU's stock, then setting it to 0 — this page follows it.` });
    else setMsg({ bad: true, text: r.data.error || "Couldn't start." });
    load(); onSent();
  };
  const restore = async (b) => {
    const n = (b.hold.counts.ZEROED || 0) + (b.hold.counts.RESTORE_FAILED || 0);
    if (!(await confirm(`Give ${n} SKU${n === 1 ? "" : "s"} of ${b.business_name} their saved stock back on Meesho?\n\nOnly SKUs still live and still at 0 are changed — paused or restocked ones are left as they are.`))) return;
    setBusy(true); setMsg(null);
    const r = await api(`stock-hold/${b.hold.id}/restore/`, "POST", {});
    setBusy(false);
    if (r.ok) setMsg({ text: `${b.business_name}: giving the stock back — this page follows it.` });
    else setMsg({ bad: true, text: r.data.error || "Couldn't restore." });
    load(); onSent();
  };
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div style={{ fontWeight: 700, color: C.ink }}>Stock to 0 — and back</div>
      <div style={{ fontSize: 13, color: C.muted }}>
        Every live SKU's stock is read from Meesho and saved here first, then set to 0. Restore gives each exactly its saved stock — only SKUs still
        live and still at 0; paused SKUs and other catalogs are never touched.
      </div>
      {msg && <div role="status" style={{ fontSize: 13, fontWeight: 600, color: msg.bad ? C.bad : C.good }}>{msg.bad ? "" : ""} {msg.text}</div>}
      {!d ? <Spinner size={20} /> : d.businesses.map((b) => {
        const h = b.hold;
        return (
          <div key={b.business_id} style={{ border: `1px solid ${C.line}`, borderRadius: R.md, padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <b style={{ flex: 1, minWidth: 0, color: C.ink }}>{b.business_name}</b>
              <span style={{ fontSize: 13, color: C.muted }}>{b.live} live SKUs · {b.with_stock} with stock</span>
            </div>
            {b.problem && <div style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{b.problem}</div>}
            {h && (
              <div style={{ fontSize: 13, color: C.ink2, display: "flex", flexDirection: "column", gap: 4 }}>
                <span><b>{HOLD_STATUS[h.status] || h.status}</b>{h.working && <Spinner size={11} />} · started {when(h.created_at)}{h.created_by ? ` by ${h.created_by}` : ""}{h.restored_at ? ` · restored ${when(h.restored_at)}` : ""}</span>
                {h.message && <span style={{ color: C.muted }}>{h.message}</span>}
                <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {Object.entries(h.counts).map(([k, n]) => (
                    <span key={k} style={{ fontSize: 12, fontWeight: 600, color: (HOLD_STATE[k] || [k, C.ink2])[1], border: `1px solid ${C.line}`, borderRadius: R.full, padding: "1px 8px" }}>
                      {n} · {(HOLD_STATE[k] || [k])[0]}</span>
                  ))}
                </span>
                <Button icon="down" onClick={() => setOpen(open === h.id ? null : h.id)} size="sm" style={{ alignSelf: "flex-start" }}>{open === h.id ? "Hide SKUs" : "Each SKU"}</Button>
                {open === h.id && (
                  <div style={{ maxHeight: 260, overflowY: "auto", border: `1px solid ${C.sunken}`, borderRadius: R.md }}>
                    {h.items.map((x) => (
                      <div key={`${x.catalog_id}-${x.sku}-${x.variation}`} style={{ display: "flex", gap: 8, padding: "5px 8px", borderBottom: `1px solid ${C.sunken}`, fontSize: 12, flexWrap: isMobile ? "wrap" : "nowrap" }}>
                        <span style={{ flex: 1, minWidth: 0, fontFamily: MONO, wordBreak: "break-word" }}>{x.sku}{x.variation ? ` · ${x.variation}` : ""}</span>
                        <span style={{ whiteSpace: "nowrap" }}>saved {x.previous ?? "—"}</span>
                        <span style={{ color: (HOLD_STATE[x.state] || [x.state, C.ink2])[1], fontWeight: 600 }} title={x.message}>{(HOLD_STATE[x.state] || [x.state])[0]}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!b.open && !b.problem && <Button onClick={() => start(b)} disabled={busy} variant="danger" size="sm">Set all live stock to 0…</Button>}
              {h?.can_restore && <Button onClick={() => restore(b)} disabled={busy} variant="primary" size="sm">Restore saved stock</Button>}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

function BulkActions({ isMobile, onSent }) {
  const [open, setOpen] = useState(false);
  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Button icon="down" onClick={() => setOpen(!open)} aria-expanded={open} size="sm" style={{ alignSelf: "flex-start" }}>
        {open ? "" : ""} Whole-account actions — pause SKUs with no orders · stock to 0 and back</Button>
      {open && (
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: isMobile ? "1fr" : "repeat(2, minmax(0, 1fr))", alignItems: "start" }}>
          <IdlePause isMobile={isMobile} onSent={onSent} />
          <StockHold isMobile={isMobile} onSent={onSent} />
        </div>
      )}
    </section>
  );
}

export function MeeshoLiveInventoryTab({ embedded = false }) {
  const isMobile = useIsMobile();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [view, setView] = useState("live");
  const [q, setQ] = useState("");
  const [biz, setBiz] = useState("all");
  const [picked, setPicked] = useState(() => new Set());
  const [shown, setShown] = useState(GROUPS_PER_PAGE);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-live-inventory/`);
      if (res.ok) setData(await res.json());
      else setError("Couldn't load the inventory.");
    } catch { /* keep the last state */ }
  }, []);
  const active = data && (data.syncing || data.pausing);
  useEffect(() => {
    load();
    const t = setInterval(load, active ? 4000 : 60000);
    return () => clearInterval(t);
  }, [load, active]);
  useEffect(() => { setShown(GROUPS_PER_PAGE); }, [view, q, biz]);

  const multi = (data?.accounts.length || 0) > 1;

  // The groups and SKUs with something in this view, narrowed by business and search.
  const groups = useMemo(() => {
    if (!data || view === "pending") return [];
    const needle = q.trim().toLowerCase();
    const out = [];
    for (const g of data.groups) {
      if (biz !== "all" && String(g.business_id) !== biz) continue;
      const parentHit = needle && (g.parent || "").toLowerCase().includes(needle);
      const skus = [];
      for (const s of g.skus) {
        const listings = s.listings.filter((l) => (view === "paused" ? l.archived : !l.archived)
          && (!needle || parentHit || s.sku_id.toLowerCase().includes(needle) || (l.name || "").toLowerCase().includes(needle) || String(l.catalog_id).includes(needle)));
        if (listings.length) skus.push({ ...s, listings });
      }
      if (skus.length) out.push({ ...g, skus });
    }
    return out;
  }, [data, view, q, biz]);

  const pending = useMemo(() => (data?.pending || []).filter((c) => (biz === "all" || String(c.business_id) === biz)
    && (!q.trim() || `${c.name} ${c.catalog_id} ${c.category}`.toLowerCase().includes(q.trim().toLowerCase()))), [data, q, biz]);

  const listingById = useMemo(() => {
    const m = new Map();
    (data?.groups || []).forEach((g) => g.skus.forEach((s) => s.listings.forEach((l) => m.set(l.id, l))));
    return m;
  }, [data]);
  // Drop picks that are no longer live (paused meanwhile, or gone).
  const pickedLive = useMemo(() => [...picked].filter((id) => listingById.get(id) && !listingById.get(id).archived), [picked, listingById]);
  const pickedAll = useMemo(() => [...picked].filter((id) => listingById.get(id)), [picked, listingById]);
  // Set stock / unpause: {ids, what, unpause} while the dialog is open.
  const [stockAsk, setStockAsk] = useState(null);
  const openStock = useCallback((ids, what, unpause) => setStockAsk({ ids, what, unpause: !!unpause }), []);

  const toggle = useCallback((ids, on) => setPicked((prev) => {
    const next = new Set(prev);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    return next;
  }), []);

  const pause = async (ids, what) => {
    const live = ids.filter((id) => listingById.get(id) && !listingById.get(id).archived);
    if (!live.length) return;
    const catalogs = new Set(live.map((id) => listingById.get(id).catalog_id)).size;
    if (!(await confirm(`Pause ${what ? `${what} — ` : ""}${plural(live.length, "SKU")} in ${plural(catalogs, "catalog")} on Meesho?\n\n`
      + "They stop selling straight away. To sell them again, resume them on the Meesho panel (Inventory → Paused)."))) return;
    setSending(true); setError(null);
    try {
      const res = await fetch(`${API}/meesho-live-inventory/pause/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listings: live }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || "Couldn't send the pause.");
      else { setPicked((prev) => { const n = new Set(prev); live.forEach((id) => n.delete(id)); return n; }); load(); }
    } catch { setError("Network error."); }
    finally { setSending(false); }
  };

  const refresh = async () => {
    setError(null);
    const res = await fetch(`${API}/meesho-live-inventory/refresh/`, { method: "POST" }).catch(() => null);
    if (!res) { setError("Network error."); return; }
    if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error || "Couldn't start a refresh."); }
    load();
  };

  if (!data) return <Loading />;
  const admin = data.is_admin;
  const accounts = data.accounts.filter((a) => biz === "all" || String(a.business_id) === biz);
  const counts = Object.fromEntries(COUNT_TILES.map((t) => [t.key, sum(accounts, (a) => a.counts?.[t.key])]));
  const haveCounts = accounts.some((a) => Object.keys(a.counts || {}).length);
  const waiting = sum(accounts, (a) => a.catalogs_waiting);
  const busy = sending || data.pausing || data.stocking;
  const viewCount = (k) => (k === "pending" ? (data.pending || []).filter((c) => biz === "all" || String(c.business_id) === biz).length
    : sum(data.groups.filter((g) => biz === "all" || String(g.business_id) === biz).flatMap((g) => g.skus.flatMap((s) => s.listings)),
      (l) => (k === "paused" ? l.archived : !l.archived) ? 1 : 0));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 1200, paddingBottom: pickedLive.length ? 80 : 0 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <div>
          {!embedded && <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>Meesho Inventory</h1>}
          <p style={{ fontSize: 13, color: C.muted, marginTop: embedded ? 0 : 3, maxWidth: 680 }}>
            Every SKU listed on the Meesho panel, grouped by its parent SKU. Read by the sync every half hour{admin ? " — pause a parent, a SKU, or a selection straight from here" : ""}.
          </p>
        </div>
        <Button icon="refresh" onClick={refresh} disabled={!data.connected || data.syncing} variant="primary" style={{ minWidth: 150 }}>
          {data.syncing ? <><Spinner size={14} />Reading…</> : "Refresh now"}
        </Button>
      </div>

      {!data.connected && (
        <Card style={{ fontSize: 13, color: C.ink2 }}>
          No Meesho account is connected here yet. <Link to="/meesho/settings" style={{ color: C.brand, fontWeight: 600 }}>Connect one under Settings</Link>.
        </Card>
      )}
      {error && <Alert tone="bad">{error}</Alert>}
      <PauseStatus pauses={data.pauses} showBiz={multi} />
      <StockStatus runs={data.stock_runs} showBiz={multi} />
      {admin && data.connected && <BulkActions isMobile={isMobile} onSent={load} />}
      {stockAsk && <StockDialog ask={stockAsk} listingById={listingById} onClose={() => setStockAsk(null)}
        onSent={() => { setStockAsk(null); setPicked(new Set()); load(); }} />}

      {haveCounts && (
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: isMobile ? "repeat(2, minmax(0, 1fr))" : "repeat(4, minmax(0, 1fr))" }}>
          {COUNT_TILES.map((t) => (
            <Card key={t.key} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 13, fontWeight: 600, color: t.tone }}>{t.label}</span>
              <span style={{ fontSize: 24, fontWeight: 700, lineHeight: 1 }}>{counts[t.key]}</span>
              <span style={{ fontSize: 12, color: C.faint }}>catalogs on Meesho</span>
            </Card>
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, color: C.muted }}>
        {accounts.map((a) => (
          <span key={a.business_id}>
            {multi && <b style={{ color: C.ink2 }}>{a.business_name}: </b>}
            {a.last_run ? <>last read {when(a.last_run.finished_at || a.last_run.queued_at)}
              {a.last_run.status === "FAILED" ? <span style={{ color: C.bad }}> — failed: {a.last_run.message}</span>
                : BUSY.includes(a.last_run.status) ? " — reading now…" : null}</> : "not read yet — press Refresh now"}
          </span>
        ))}
        {waiting > 0 && <span style={{ color: C.warn, fontWeight: 600 }}>SKUs of {plural(waiting, "catalog")} are still loading — Meesho hands them over one catalog at a time, so a first load takes a few runs.</span>}
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {VIEWS.map((v) => (
          <Button key={v.key} onClick={() => setView(v.key)} aria-pressed={view === v.key}
 variant={view === v.key ? "primary" : "secondary"} size="sm" style={view === v.key ? { background: v.tone, borderColor: v.tone } : {}}>
            {v.label} <span style={{ marginLeft: 4 }}>{viewCount(v.key)}</span>
          </Button>
        ))}
        {multi && (
          <Select value={biz} onChange={(e) => setBiz(e.target.value)} size="sm">
            <option value="all">All businesses</option>
            {data.accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
          </Select>
        )}
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search parent, SKU, product, catalog ID…"
 style={{ flex: 1, minWidth: 200 }} />
      </div>

      {view === "pending" ? (
        <Card pad={false} style={{ overflowX: "auto" }}>
          <Table>
            <thead><tr>{["Catalog", ...(multi ? ["Business"] : []), "Category", "Expected live"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {pending.length === 0 && <tr><Td colSpan={4} muted style={{ textAlign: "center" }}>Nothing waiting for activation.</Td></tr>}
              {pending.map((c) => (
                <tr key={`${c.business_id}-${c.catalog_id}`}>
                  <td><b>{c.name || "—"}</b><div style={{ fontFamily: MONO, fontSize: 12, color: C.muted }}>{c.catalog_id}</div></td>
                  {multi && <td>{c.business_name}</td>}
                  <td>{c.category}</td>
                  <Td nowrap>{when(c.expected_live_at)}{c.delayed && <> <Badge tone="bad">Delayed</Badge></>}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {groups.length === 0 && (
            <Card style={{ textAlign: "center", color: C.faint, fontSize: 13 }}>
              {q ? "Nothing matches that search." : view === "paused" ? "Nothing paused." : waiting ? "SKUs are still loading…" : "Nothing here yet."}
            </Card>
          )}
          {groups.slice(0, shown).map((g) => (
            <ParentCard key={g.key} g={g} view={view} admin={admin} picked={picked} toggle={toggle} onPause={pause} onStock={openStock}
              showBiz={multi && biz === "all"} isMobile={isMobile} busy={busy} />
          ))}
          {groups.length > shown && (
            <Button onClick={() => setShown((n) => n + GROUPS_PER_PAGE)} style={{ alignSelf: "center" }}>
              Show more ({groups.length - shown} more parents)
            </Button>
          )}
        </div>
      )}

      {admin && pickedAll.length > 0 && (
        <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 50, display: "flex", justifyContent: "center", padding: "10px 16px",
          background: C.surface, borderTop: `1px solid ${C.line}`, boxShadow: SHADOW.pop }}>
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", maxWidth: 1200, width: "100%" }}>
            <span style={{ fontWeight: 600, fontSize: 13, flex: 1 }}>
              {plural(pickedAll.length, "SKU")} selected in {plural(new Set(pickedAll.map((id) => listingById.get(id).catalog_id)).size, "catalog")}
            </span>
            <Button onClick={() => setPicked(new Set())} >Clear</Button>
            <Button onClick={() => openStock(pickedAll, null, pickedAll.every((id) => listingById.get(id).archived))} disabled={busy}
 variant="primary">
              {pickedAll.every((id) => listingById.get(id).archived) ? `Unpause ${plural(pickedAll.length, "SKU")}` : `Set stock on ${plural(pickedAll.length, "SKU")}`}
            </Button>
            {pickedLive.length > 0 && <Button onClick={() => pause(pickedLive)} disabled={busy}
 variant="primary">
              {busy ? "Pausing…" : `Pause ${plural(pickedLive.length, "SKU")}`}
            </Button>}
          </div>
        </div>
      )}
    </div>
  );
}
