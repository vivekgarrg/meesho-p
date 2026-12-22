import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Code, Columns, EmptyState, ErrorState, Field, FilterChips, Input, Loading, Modal, SearchInput,
  Select, SelectionBar, Stack, Stat, StatGrid, Thumb, Toolbar, confirm, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";

/*
 * Meesho Inventory — the Meesho panel's Inventory page (Active, Paused,
 * Activation pending) as the sync worker last read it, for every business on
 * this desk, grouped by parent SKU (as linked on SKU Pricing). An admin can
 * pause a whole parent, a SKU, or any selection: the worker sends it to
 * Meesho one catalog per request and reads the inventory again afterwards.
 */

const VIEWS = [{ key: "live", label: "Live" }, { key: "paused", label: "Paused" }, { key: "pending", label: "Waiting to go live" }];
const COUNT_TILES = [{ key: "active", label: "Active catalogs" }, { key: "paused", label: "Paused catalogs" }, { key: "activation_pending", label: "Waiting to go live" }, { key: "blocked", label: "Blocked by Meesho", tone: "bad" }];
const GROUPS_PER_PAGE = 60;
const BUSY = ["QUEUED", "RUNNING"];

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const money = (v) => (v === null || v === undefined || v === "" ? "—" : `₹${Number(v).toLocaleString("en-IN")}`);
const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);


const Stock = ({ n }) => (n === null || n === undefined ? <span className="ui-muted">—</span> : <b className={n === 0 ? "ui-bad" : n < 10 ? "ui-warn" : undefined}>{Number(n).toLocaleString("en-IN")}</b>);

/** A tick box inside a row that opens when clicked. */
const Pick = ({ ids, picked, toggle, label }) => {
  const on = ids.filter((id) => picked.has(id)).length;
  return <span role="presentation" onClick={(e) => e.stopPropagation()}><Checkbox aria-label={label} checked={on === ids.length} indeterminate={on > 0 && on < ids.length} onChange={() => toggle(ids, on !== ids.length)} /></span>;
};

/** How the latest pause, or stock update, went: one run per business, sent together. */
function RunStatus({ runs: all, showBiz, forMinutes, busyText, okText, badText }) {
  const first = all?.[0];
  if (!first || Date.now() - new Date(first.queued_at) > forMinutes * 60 * 1000) return null;
  const t = new Date(first.queued_at);
  const runs = all.filter((p) => Math.abs(t - new Date(p.queued_at)) < 60 * 1000);
  const busy = runs.some((r) => BUSY.includes(r.status));
  const ok = runs.every((r) => r.status === "OK");
  const n = sum(runs, (r) => r.records);
  return (
    <Alert tone={busy ? "info" : ok ? "good" : "bad"} title={busy ? busyText(n) : ok ? (runs.length === 1 ? runs[0].message : okText(n)) : badText}>
      {(showBiz || runs.length > 1 || !ok) && runs.map((r) => <div key={r.id}>{runs.length > 1 || showBiz ? `${r.business_name}: ` : ""}{r.message}</div>)}
    </Alert>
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
    } catch { setError("Couldn't send it. Check your connection."); }
    finally { setBusy(false); }
  };
  return (
    <Modal open size="sm" onClose={onClose} busy={busy} title={ask.unpause ? "Sell again" : "Set stock"} desc={ask.what ? `${ask.what[0].toUpperCase()}${ask.what.slice(1)}` : undefined}
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={send} loading={busy} disabled={!valid}>{ask.unpause ? `Unpause ${plural(rows.length, "SKU")}` : `Set stock on ${plural(rows.length, "SKU")}`}</Button></>}>
      <Stack gap={14}>
        <p className="ui-small">
          {plural(rows.length, "SKU")} on Meesho, one after another.
          {paused > 0 && n > 0 && <> <b>{plural(paused, "paused SKU")}</b> will be unpaused.</>}
          {n === 0 && rows.length - paused > 0 && <> Stock 0 takes them out of stock.</>}
        </p>
        <Field label="Stock for each SKU"><Input autoFocus type="number" min={0} max={99999} value={stock} onChange={(e) => setStock(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && valid && !busy) send(); }} /></Field>
        {error && <Alert tone="bad">{error}</Alert>}
      </Stack>
    </Modal>
  );
}

/** One parent's SKUs, and each SKU's catalogs. */
function ParentSkus({ g, view, admin, picked, toggle, onPause, onStock, busy }) {
  const paused = view === "paused";
  const ids = (s) => s.listings.map((l) => l.id);
  const doing = (list, what, isPaused) => (
    <span className="ui-actions ui-actions--end" role="presentation" onClick={(e) => e.stopPropagation()} style={{ flexWrap: "nowrap" }}>
      <Button size="sm" disabled={busy} onClick={() => onStock(list, what, isPaused)}>{isPaused ? "Unpause" : "Set stock"}</Button>
      {!isPaused && <Button size="sm" variant="quiet" disabled={busy} onClick={() => onPause(list, what)}>Pause</Button>}
    </span>
  );
  return (
    <div className="ui-frame">
      <Columns dense rows={g.skus} rowKey={(s) => s.sku_id} minWidth={620} detail={(s) => (
        <div className="ui-frame">
          <Columns dense rows={s.listings} rowKey={(l) => l.id} minWidth={640} rowActive={(l) => picked.has(l.id)} cols={[
            ...(admin ? [{ label: "", width: 40, render: (l) => <Pick ids={[l.id]} picked={picked} toggle={toggle} label={`Select ${l.catalog_name}`} /> }] : []),
            { label: "Listing", render: (l) => <span className="ui-product"><Thumb src={l.image} size={32} /><span className="ui-product__text"><span>{l.name || l.catalog_name}</span><span className="ui-product__meta">{["Catalog ", l.catalog_id, l.variation && l.variation !== "Free Size" ? `, ${l.variation}` : "", l.category ? `, ${l.category}` : ""].join("")}</span></span></span> },
            { label: "Price", num: true, render: (l) => money(l.price) },
            { label: "Stock", num: true, render: (l) => <Stock n={l.inventory} /> },
            { label: "Status", nowrap: true, render: (l) => (l.archived ? <Badge tone="warn">Paused{l.archived_at ? ` ${l.archived_at}` : ""}</Badge> : l.inventory === 0 ? <Badge tone="bad">Out of stock</Badge> : <Badge tone="good">Live</Badge>) },
            ...(admin ? [{ label: "", num: true, render: (l) => <Button size="sm" disabled={busy} onClick={() => onStock([l.id], s.sku_id || l.catalog_name, l.archived)}>{l.archived ? "Unpause" : "Set stock"}</Button> }] : []),
          ]} />
        </div>
      )} cols={[
        ...(admin ? [{ label: "", width: 40, render: (s) => <Pick ids={ids(s)} picked={picked} toggle={toggle} label={`Select ${s.sku_id}`} /> }] : []),
        { label: "SKU id", render: (s) => <Code wrap>{s.sku_id}</Code> },
        { label: "Catalogs", num: true, render: (s) => s.listings.length },
        { label: "Stock", num: true, render: (s) => <Stock n={sum(s.listings, (l) => l.inventory)} /> },
        ...(admin ? [{ label: "", num: true, render: (s) => doing(ids(s), `SKU ${s.sku_id}`, paused) }] : []),
      ]} />
    </div>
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
  ZEROED: ["warn", "At 0, to restore"], RESTORE_FAILED: ["bad", "Restore refused, try again"], RESTORED: ["good", "Stock given back"], SAVED: ["neutral", "Saved, not set to 0"],
  ZERO_FAILED: ["bad", "Meesho refused the 0, so it kept its stock"], SKIPPED_PAUSED: ["neutral", "Paused, not touched"], SKIPPED_ZERO: ["neutral", "Already 0, not touched"],
  SKIPPED_UNKNOWN: ["neutral", "Stock unknown, not touched"], READ_FAILED: ["neutral", "Catalog unreadable, not touched"], SKIPPED_CHANGED: ["neutral", "Restocked since, left as it is"], PLANNED: ["neutral", "Waiting to be read"],
};
const HOLD_STATUS = {
  QUEUED: ["info", "Waiting to start"], HOLDING: ["info", "Saving each SKU's stock, then setting it to 0"], HELD: ["warn", "Held at 0"],
  RESTORING: ["info", "Giving the stock back"], RESTORED: ["good", "Restored"], FAILED: ["bad", "Nothing was set to 0"],
};

/** Pause the live SKUs nobody has ordered for a while. */
function IdleDialog({ onClose, onSent }) {
  const [days, setDays] = useState(30);
  const [perCatalog, setPerCatalog] = useState(false);
  const [res, setRes] = useState(null);
  const [off, setOff] = useState(() => new Set());       // unticked
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const find = async () => {
    setBusy(true); setErr(null); setOff(new Set());
    const r = await api(`idle/?days=${days}&per_catalog=${perCatalog ? 1 : 0}`);
    setBusy(false);
    if (r.ok) setRes(r.data); else { setRes(null); setErr(r.data.error || "Couldn't make the list."); }
  };
  const usable = (res?.businesses || []).filter((b) => !b.stale && !b.problem);
  const chosen = usable.flatMap((b) => b.rows.filter((x) => !off.has(x.id)).map((x) => x.id));
  const pause = async () => {
    if (!(await confirm({ title: `Pause ${plural(chosen.length, "SKU")} on Meesho?`, body: `None had an order in the last ${res.days} days. Set stock brings them back.`, action: "Pause", danger: true }))) return;
    setBusy(true); setErr(null);
    const r = await api("idle/pause/", "POST", { days: res.days, per_catalog: res.per_catalog, listings: chosen });
    setBusy(false);
    if (r.ok) { toast(`Pausing ${plural(r.data.skus, "SKU")}, catalog by catalog. The list updates when it's done.`, "good"); onSent(); onClose(); }
    else setErr(r.data.error || "Couldn't pause them.");
  };
  const flip = (id) => setOff((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <Modal open size="lg" onClose={onClose} busy={busy && !!res} title="Pause SKUs with no orders"
      desc="Live SKUs without a single order in the days you choose. SKUs listed within those days are left alone, and nothing is paused for a business whose order data isn't current."
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={pause} loading={busy && !!res} disabled={!chosen.length}>{chosen.length ? `Pause ${plural(chosen.length, "SKU")}` : "Pause"}</Button></>}>
      <Stack gap={14}>
        <div className="ui-actions" style={{ alignItems: "flex-end" }}>
          <Field label="No orders in the last"><Select value={days} onChange={(e) => { setDays(Number(e.target.value)); setRes(null); }}>{[7, 15, 30, 45, 60, 90, 120, 180].map((x) => <option key={x} value={x}>{x} days</option>)}</Select></Field>
          <Button onClick={find} loading={busy && !res} icon="search">Find SKUs</Button>
        </div>
        <Checkbox label="Look at each catalog on its own" hint="A SKU's copy in a catalog that gets no orders counts as idle." checked={perCatalog} onChange={(on) => { setPerCatalog(on); setRes(null); }} />
        {err && <Alert tone="bad">{err}</Alert>}
        {res && res.businesses.map((b) => (
          <Card key={b.business_id} pad={false} title={b.business_name} desc={`${b.count} without an order since ${day(b.since)}. Kept: ${b.kept_ordered} with orders, ${b.kept_new} listed too recently. Newest order ${day(b.newest_order)}.`}>
            {(b.problem || b.stale) && <div className="ui-card__body"><Alert tone="bad">{b.problem || `The newest order is from ${day(b.newest_order)}, more than ${res.fresh_days} days ago, so nothing is paused here. Let the orders sync catch up first.`}</Alert></div>}
            {!b.stale && !b.problem && b.rows.length > 0 && (
              <Columns dense rows={b.rows} rowKey={(x) => x.id} maxHeight={320} minWidth={560} cols={[
                { label: "", width: 40, render: (x) => <Checkbox aria-label={`Pause ${x.sku}`} checked={!off.has(x.id)} onChange={() => flip(x.id)} /> },
                { label: "SKU id", render: (x) => <span className="ui-product"><Thumb src={x.image} size={30} /><span className="ui-product__text"><Code wrap>{x.sku}</Code><span className="ui-product__meta">Catalog {x.catalog_id}{x.variation ? `, ${x.variation}` : ""}</span></span></span> },
                { label: "Last order", nowrap: true, render: (x) => day(x.last_order) },
                { label: "Stock", num: true, render: (x) => <Stock n={x.inventory} /> },
              ]} />
            )}
          </Card>
        ))}
      </Stack>
    </Modal>
  );
}

/** Take a whole business out of stock, and give every SKU its own stock back later. */
function HoldDialog({ onClose, onSent }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [asking, setAsking] = useState(null);   // the business whose stock is about to go to 0
  const [typed, setTyped] = useState("");
  const load = useCallback(async () => {
    const r = await api("stock-hold/");
    if (r.ok) setD(r.data); else setErr(r.data.error || "Couldn't read the stock holds.");
  }, []);
  useEffect(() => { load(); }, [load]);
  const working = (d?.businesses || []).some((b) => b.hold?.working);
  useEffect(() => { if (!working) return undefined; const t = setInterval(load, 5000); return () => clearInterval(t); }, [working, load]);
  const start = async (b) => {
    setBusy(true); setErr(null);
    const r = await api("stock-hold/start/", "POST", { businesses: [b.business_id] });
    setBusy(false); setAsking(null); setTyped("");
    if (r.ok) toast(`${b.business_name}: saving each SKU's stock, then setting it to 0.`, "good");
    else setErr(r.data.error || "Couldn't start.");
    load(); onSent();
  };
  const restore = async (b) => {
    const n = (b.hold.counts.ZEROED || 0) + (b.hold.counts.RESTORE_FAILED || 0);
    if (!(await confirm({ title: `Give ${plural(n, "SKU")} of ${b.business_name} their saved stock back?`, action: "Restore stock", body: "Only SKUs still live and still at 0 are changed. Paused or restocked ones are left as they are." }))) return;
    setBusy(true); setErr(null);
    const r = await api(`stock-hold/${b.hold.id}/restore/`, "POST", {});
    setBusy(false);
    if (r.ok) toast(`${b.business_name}: giving the stock back.`, "good");
    else setErr(r.data.error || "Couldn't restore it.");
    load(); onSent();
  };
  return (
    <Modal open size="lg" onClose={onClose} title="Set all stock to 0, and back"
      desc="Every live SKU's stock is read from Meesho and saved here first, then set to 0. Restoring gives each its saved stock back. Paused SKUs are never touched."
      footer={<Button onClick={onClose}>Close</Button>}>
      <Stack gap={14}>
        {err && <Alert tone="bad">{err}</Alert>}
        {!d ? !err && <Loading /> : d.businesses.map((b) => {
          const h = b.hold;
          const [tone, label] = h ? HOLD_STATUS[h.status] || ["neutral", h.status] : [];
          return (
            <Card key={b.business_id} pad={false} title={<>{b.business_name} {h && <Badge tone={tone}>{label}</Badge>}</>} desc={`${plural(b.live, "live SKU")}, ${b.with_stock} with stock`}
              actions={(
                <>
                  {!b.open && !b.problem && <Button size="sm" variant="danger" disabled={busy} onClick={() => { setAsking(b); setTyped(""); }}>Set all stock to 0</Button>}
                  {h?.can_restore && <Button size="sm" variant="primary" disabled={busy} onClick={() => restore(b)}>Restore saved stock</Button>}
                </>
              )}>
              {(b.problem || h) && (
                <div className="ui-card__body">
                  <Stack gap={10}>
                    {b.problem && <Alert tone="bad">{b.problem}</Alert>}
                    {h && (
                      <>
                        <p className="ui-small ui-muted">Started {when(h.created_at)}{h.created_by ? ` by ${h.created_by}` : ""}{h.restored_at ? `, restored ${when(h.restored_at)}` : ""}.{h.message ? ` ${h.message}` : ""}</p>
                        <div className="ui-tags">{Object.entries(h.counts).map(([k, n]) => <Badge key={k} tone={(HOLD_STATE[k] || ["neutral"])[0]}>{(HOLD_STATE[k] || [null, k])[1]}: {n}</Badge>)}</div>
                      </>
                    )}
                  </Stack>
                </div>
              )}
              {h?.items?.length > 0 && (
                <Columns dense rows={h.items} rowKey={(x) => `${x.catalog_id}-${x.sku}-${x.variation}`} maxHeight={260} minWidth={460} cols={[
                  { label: "SKU id", render: (x) => <><Code wrap>{x.sku}</Code>{x.variation && <div className="ui-small ui-muted">{x.variation}</div>}</> },
                  { label: "Saved stock", num: true, render: (x) => x.previous ?? "—" },
                  { label: "Now", render: (x) => { const [st, text] = HOLD_STATE[x.state] || ["neutral", x.state]; return <Badge tone={st} title={x.message}>{text}</Badge>; } },
                ]} />
              )}
            </Card>
          );
        })}
      </Stack>
      <Modal open={!!asking} size="sm" onClose={() => setAsking(null)} busy={busy} title={`Set all of ${asking?.business_name}'s stock to 0?`}
        desc="Each SKU's stock is read from Meesho and saved first. The nightly stock top-up skips this business until you restore."
        footer={<><Button onClick={() => setAsking(null)} disabled={busy}>Cancel</Button><Button variant="dangerSolid" loading={busy} disabled={typed.trim().toUpperCase() !== "ZERO"} onClick={() => start(asking)}>Set stock to 0</Button></>}>
        <Field label="Type ZERO to go ahead"><Input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus onKeyDown={(e) => { if (e.key === "Enter" && typed.trim().toUpperCase() === "ZERO" && !busy) start(asking); }} /></Field>
      </Modal>
    </Modal>
  );
}

export function MeeshoLiveInventoryTab() {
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
  const [account, setAccount] = useState(null);   // "idle" | "hold": a whole-account action's dialog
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
    if (!(await confirm({ title: `Pause ${plural(live.length, "SKU")} in ${plural(catalogs, "catalog")} on Meesho?`, action: "Pause", danger: true,
      body: `${what ? `${what[0].toUpperCase()}${what.slice(1)}. ` : ""}They stop selling straight away. Set their stock to sell them again.` }))) return;
    setSending(true); setError(null);
    try {
      const res = await fetch(`${API}/meesho-live-inventory/pause/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ listings: live }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || "Couldn't send the pause.");
      else { setPicked((prev) => { const n = new Set(prev); live.forEach((id) => n.delete(id)); return n; }); load(); }
    } catch { setError("Couldn't reach the server. Check your connection."); }
    finally { setSending(false); }
  };

  const refresh = async () => {
    setError(null);
    const res = await fetch(`${API}/meesho-live-inventory/refresh/`, { method: "POST" }).catch(() => null);
    if (!res) { setError("Couldn't reach the server. Check your connection."); return; }
    if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error || "Couldn't start a refresh."); }
    load();
  };

  if (!data) return error ? <ErrorState title="Couldn't load the inventory" message={error} onRetry={load} /> : <Loading />;
  const admin = data.is_admin;
  const accounts = data.accounts.filter((a) => biz === "all" || String(a.business_id) === biz);
  const counts = Object.fromEntries(COUNT_TILES.map((t) => [t.key, sum(accounts, (a) => a.counts?.[t.key])]));
  const haveCounts = accounts.some((a) => Object.keys(a.counts || {}).length);
  const waiting = sum(accounts, (a) => a.catalogs_waiting);
  const busy = sending || data.pausing || data.stocking;
  const viewCount = (k) => (k === "pending" ? (data.pending || []).filter((c) => biz === "all" || String(c.business_id) === biz).length
    : sum(data.groups.filter((g) => biz === "all" || String(g.business_id) === biz).flatMap((g) => g.skus.flatMap((s) => s.listings)),
      (l) => (k === "paused" ? l.archived : !l.archived) ? 1 : 0));

  const paused = view === "paused";
  const allPaused = pickedAll.every((id) => listingById.get(id).archived);
  const idsOf = (g) => g.skus.flatMap((s) => s.listings.map((l) => l.id));
  const nameOf = (g) => (g.parent ? `parent ${g.parent}` : plural(g.skus.length, "unlinked SKU"));

  return (
    <Stack>
      <Toolbar right={(
        <>
          {admin && data.connected && <Button size="sm" icon="pause" onClick={() => setAccount("idle")}>Pause SKUs with no orders</Button>}
          {admin && data.connected && <Button size="sm" icon="block" onClick={() => setAccount("hold")}>Set all stock to 0</Button>}
          <Button size="sm" icon="refresh" onClick={refresh} disabled={!data.connected} loading={data.syncing}>Read Meesho again</Button>
        </>
      )}>
        <div className="ui-small ui-muted" style={{ flex: "1 1 280px" }}>
          {accounts.map((a) => (
            <div key={a.business_id}>
              {multi && <b>{a.business_name}: </b>}
              {!a.last_run ? "not read yet. Press Read Meesho again." : BUSY.includes(a.last_run.status) ? "reading now" : `read ${when(a.last_run.finished_at || a.last_run.queued_at)}`}
              {a.last_run?.status === "FAILED" && <span className="ui-bad">, but it failed: {a.last_run.message}</span>}
            </div>
          ))}
        </div>
      </Toolbar>

      {!data.connected && <Alert tone="info" title="No Meesho account is connected here yet"><Link to="/meesho/settings">Connect one under Settings</Link>.</Alert>}
      {error && <Alert tone="bad" onClose={() => setError(null)}>{error}</Alert>}
      <RunStatus runs={data.pauses} showBiz={multi} forMinutes={60} busyText={(n) => `Pausing ${plural(n, "SKU")} on Meesho`} okText={(n) => `Paused ${plural(n, "SKU")}`} badText="Some SKUs weren't paused" />
      <RunStatus runs={data.stock_runs} showBiz={multi} forMinutes={30} busyText={() => "Setting stock on Meesho, SKU by SKU"} okText={() => "Stock updated"} badText="Some SKUs weren't updated" />
      {waiting > 0 && <Alert tone="info">The SKUs of {plural(waiting, "catalog")} are still loading. Meesho hands them over one catalog at a time, so a first load takes a few runs.</Alert>}

      {haveCounts && <StatGrid>{COUNT_TILES.map((t) => <Stat key={t.key} label={t.label} value={Number(counts[t.key] || 0).toLocaleString("en-IN")} tone={counts[t.key] ? t.tone : undefined} />)}</StatGrid>}

      <Card pad={false}>
        <Toolbar inCard right={multi && (
          <Select aria-label="Business" value={biz} onChange={(e) => setBiz(e.target.value)}>
            <option value="all">All businesses</option>
            {data.accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
          </Select>
        )}>
          <SearchInput value={q} onChange={setQ} placeholder="Search parent, SKU, product or catalog" />
          <FilterChips value={view} onChange={setView} options={VIEWS.map((v) => ({ value: v.key, label: v.label, count: viewCount(v.key) }))} />
        </Toolbar>
        {view === "pending" ? (
          <Columns rows={pending} rowKey={(c) => `${c.business_id}-${c.catalog_id}`} minWidth={560} empty="Nothing is waiting to go live." cols={[
            { label: "Catalog", render: (c) => <>{c.name || "—"}<div><Code muted>{c.catalog_id}</Code></div></> },
            ...(multi ? [{ label: "Business", nowrap: true, render: (c) => c.business_name }] : []),
            { label: "Category", render: (c) => c.category },
            { label: "Expected live", nowrap: true, render: (c) => <>{when(c.expected_live_at)}{c.delayed && <> <Badge tone="bad">Delayed</Badge></>}</> },
          ]} />
        ) : groups.length === 0 ? (
          <EmptyState icon={q ? "search" : "inventory"} title={q ? "Nothing matches" : paused ? "Nothing is paused" : waiting ? "SKUs are still loading" : "Nothing here yet"} />
        ) : (
          <Columns rows={groups.slice(0, shown)} rowKey={(g) => g.key} minWidth={760} rowActive={(g) => idsOf(g).some((id) => picked.has(id))}
            detail={(g) => <ParentSkus g={g} view={view} admin={admin} picked={picked} toggle={toggle} onPause={pause} onStock={openStock} busy={busy} />} cols={[
              ...(admin ? [{ label: "", width: 40, render: (g) => <Pick ids={idsOf(g)} picked={picked} toggle={toggle} label={`Select ${g.parent || "the SKUs without a parent"}`} /> }] : []),
              { label: "Parent", render: (g) => (
                <span className="ui-product"><Thumb src={g.image} size={40} /><span className="ui-product__text">
                  {g.parent ? <b>{g.parent}</b> : <span>No parent. <Link to="/pricing?view=link" onClick={(e) => e.stopPropagation()}>Link these SKUs</Link></span>}
                  {multi && biz === "all" && <span className="ui-product__meta">{g.business_name}</span>}
                </span></span>
              ) },
              { label: "SKUs", num: true, render: (g) => g.skus.length },
              { label: "Listings", num: true, render: (g) => idsOf(g).length },
              { label: "Stock", num: true, render: (g) => <Stock n={sum(g.skus.flatMap((s) => s.listings), (l) => l.inventory)} /> },
              ...(admin ? [{ label: "", num: true, nowrap: true, render: (g) => (
                <span className="ui-actions ui-actions--end" role="presentation" onClick={(e) => e.stopPropagation()} style={{ flexWrap: "nowrap" }}>
                  <Button size="sm" disabled={busy} onClick={() => openStock(idsOf(g), nameOf(g), paused)}>{paused ? "Unpause" : "Set stock"}</Button>
                  {!paused && <Button size="sm" variant="quiet" disabled={busy} onClick={() => pause(idsOf(g), nameOf(g))}>Pause</Button>}
                </span>
              ) }] : []),
            ]} />
        )}
        {view !== "pending" && groups.length > shown && <div className="ui-foot"><Button size="sm" onClick={() => setShown((n) => n + GROUPS_PER_PAGE)}>Show more ({groups.length - shown} left)</Button></div>}
      </Card>

      {admin && (
        <SelectionBar count={pickedAll.length} label={`${plural(pickedAll.length, "SKU")} selected`} note={`in ${plural(new Set(pickedAll.map((id) => listingById.get(id).catalog_id)).size, "catalog")}`} onClear={() => setPicked(new Set())}>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => openStock(pickedAll, null, allPaused)}>{allPaused ? "Unpause" : "Set stock"}</Button>
          {pickedLive.length > 0 && <Button size="sm" disabled={busy} loading={sending} onClick={() => pause(pickedLive)}>Pause {plural(pickedLive.length, "SKU")}</Button>}
        </SelectionBar>
      )}
      {stockAsk && <StockDialog ask={stockAsk} listingById={listingById} onClose={() => setStockAsk(null)} onSent={() => { setStockAsk(null); setPicked(new Set()); load(); }} />}
      {account === "idle" && <IdleDialog onClose={() => setAccount(null)} onSent={load} />}
      {account === "hold" && <HoldDialog onClose={() => setAccount(null)} onSent={load} />}
    </Stack>
  );
}
