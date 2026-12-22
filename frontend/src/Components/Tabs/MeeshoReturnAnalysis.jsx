import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Button, C, Card, Icon, Input, Loading, R, SHADOW, Stat, StatGrid, confirm, toast, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { ParentLinkButton } from "./ParentLink";

/*
 * Meesho → Return Analysis, kept simple:
 *
 *   1. how many orders reached customers, how many customers sent back, how many were RTO
 *   2. every product (open one for its SKUs): returned of delivered, its return %, a status
 *      flag — and beside the flag, Pause / Resume (or Link to parent for a SKU without one).
 *      A product with several SKUs gets "Pause…": pause just the SKUs that are bad (the
 *      product and its other SKUs stay on the Listing Hub), or the whole product.
 *   3. why customers send things back
 *   4. the Auto-pause switch — off unless an admin turns it on
 *
 * Counted per order (server: return_guard.simple_view): of the orders placed in the window,
 * each counts once by how it ended. Return % = returned by customers ÷ delivered to customers.
 * RTOs (never reached a customer) and parcels still on the way are not in it. The window
 * ends 10 days ago so its customers have had time to return.
 */

const STATUS = {
  over: { label: "Over limit", fg: C.bad, bg: C.badSoft },
  high: { label: "High", fg: C.warn, bg: C.warnLine },
  ok: { label: "OK", fg: C.good, bg: C.goodSoft },
  few: { label: "Too few orders", fg: C.muted, bg: C.sunken },
  paused: { label: "Paused", fg: C.onBrand, bg: C.ink2 },
};
const FILTERS = [["all", "All"], ["over", "Over limit"], ["high", "High"], ["paused", "Paused"]];
const fmtDay = (iso) => new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const n = (v) => Number(v || 0).toLocaleString("en-IN");

async function post(path, body) {
  const r = await fetch(`${API}/meesho-orders/return-analysis/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Failed (${r.status})`);
  return j;
}

function Flag({ status }) {
  const s = STATUS[status] || STATUS.ok;
  return <span style={{ display: "inline-block", fontSize: 12, fontWeight: 600, color: s.fg, background: s.bg, padding: "3px 10px", borderRadius: R.full, whiteSpace: "nowrap" }}>{s.label}</span>;
}

/** Returned of delivered, as one bar: kept (green) and returned (red). */
function Bar({ e }) {
  if (!e.orders) return <div style={{ height: 8, borderRadius: R.sm, background: C.sunken }} />;
  return (
    <div style={{ display: "flex", height: 8, borderRadius: R.sm, overflow: "hidden", background: C.sunken }} role="img" aria-label={`${e.returns} returned of ${e.orders} delivered`}>
      <span style={{ width: `${(100 * e.delivered) / e.orders}%`, background: C.goodLine }} />
      <span style={{ width: `${(100 * e.returns) / e.orders}%`, background: C.bad }} />
    </div>
  );
}

/** What can be done beside a row's flag: Pause / Resume, or Link to parent. */
function Action({ e, d, onDone, parentPaused, onChoose }) {
  const [busy, setBusy] = useState(false);
  if (e.level === "unlinked") {
    return d.can_link.includes(e.business)
      ? <ParentLinkButton compact businessId={e.business} businessName={e.business_name} sku={e.key} onLinked={onDone} />
      : <span style={{ fontSize: 12, color: C.faint }}>No parent</span>;
  }
  if (!d.can_pause) return null;
  if (e.level === "sku" && parentPaused) return <span style={{ fontSize: 12, color: C.faint }}>Paused with product</span>;
  // Several SKUs: choose which — one SKU, some, or the whole product.
  if (e.level === "parent" && !e.paused && onChoose && (e.skus?.length > 1 || e.paused_skus > 0)) {
    return (
      <Button icon="pause" onClick={(ev) => { ev.stopPropagation(); onChoose(e); }}
 variant={e.status === "over" ? "danger" : "secondary"} size="sm">Pause…</Button>
    );
  }
  const what = e.level === "sku" ? `SKU ${e.key}` : `${e.key}${e.skus?.length > 1 ? ` and its ${e.skus.length} SKUs` : ""}`;
  const act = async (ev) => {
    ev.stopPropagation();
    if (!(await confirm(e.paused ? `Make ${what} active again?` : `Pause ${what}? It disappears from the Listing Hub (not from Meesho).`))) return;
    setBusy(true);
    try {
      await post("pause/", { business: e.business, ...(e.level === "sku" ? { sku: e.key } : { parent: e.key }), paused: !e.paused,
        note: e.rate != null ? `${e.rate}% returned (${e.returns} of ${e.orders} delivered)` : "" });
      onDone();
    } catch (err) { toast(err.message, "bad"); } finally { setBusy(false); }
  };
  return (
    <Button icon="play" onClick={act} disabled={busy}
 variant={e.paused ? "secondary" : e.status === "over" ? "danger" : "secondary"} size="sm">
      {busy ? "…" : e.paused ? "Resume" : "Pause"}
    </Button>
  );
}

/** One product (or SKU) row: picture, name, returned of delivered, return %, flag, and the action beside the flag. */
function Row({ e, d, onDone, mobile, open, onToggle, sub = false, parentPaused = false, onChoose }) {
  const canOpen = !sub && e.skus?.length > 0;
  const rateColor = e.status === "over" ? C.bad : e.status === "high" ? C.warn : C.ink;
  return (
    <div onClick={canOpen ? onToggle : undefined} role={canOpen ? "button" : undefined} aria-expanded={canOpen ? open : undefined}
      style={{ display: "grid", alignItems: "center", gap: mobile ? 8 : 14, cursor: canOpen ? "pointer" : "default",
        gridTemplateColumns: mobile ? "minmax(0, 1fr) auto" : "minmax(0, 2.2fr) minmax(0, 1.6fr) 70px auto",
        padding: sub ? (mobile ? "8px 10px 8px 22px" : "8px 14px 8px 48px") : "10px 14px",
        background: sub ? C.subtle : open ? C.brandSoft : C.surface, borderTop: `1px solid ${C.sunken}` }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
        {!sub && e.image && <img src={e.image} alt="" loading="lazy" style={{ width: 42, height: 42, borderRadius: R.md, objectFit: "cover", flexShrink: 0 }} />}
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: sub ? 600 : 700, fontSize: sub ? 13 : 14, color: C.ink, wordBreak: "break-word" }}>
            {canOpen && <span aria-hidden style={{ color: C.faint, marginRight: 6 }}>{<Icon name={open ? "down" : "right"} size={16} />}</span>}{e.key}
          </div>
          <div style={{ fontSize: 12, color: C.muted }}>
            {sub ? "SKU" : e.level === "unlinked" ? "SKU without a parent" : `${e.skus.length} SKU${e.skus.length === 1 ? "" : "s"}`}
            {!sub && e.paused_skus > 0 && <b style={{ color: C.ink2 }}> · {e.paused_skus} of {e.skus.length} paused</b>}
            {d.businesses.length > 1 && !sub ? ` · ${e.business_name}` : ""}
          </div>
        </div>
      </div>
      {mobile ? (
        <div style={{ textAlign: "right" }}>
          <div style={{ fontSize: 20, fontWeight: 700, color: rateColor, fontVariantNumeric: "tabular-nums" }}>{e.rate == null ? "—" : `${e.rate}%`}</div>
        </div>
      ) : (
        <div style={{ minWidth: 0 }}>
          <Bar e={e} />
          <div style={{ fontSize: 12, color: C.ink2, marginTop: 4, fontVariantNumeric: "tabular-nums" }}>
            <b>{n(e.returns)}</b> returned of <b>{n(e.orders)}</b> delivered{e.rto ? <span style={{ color: C.faint }}> · {n(e.rto)} RTO</span> : null}
          </div>
        </div>
      )}
      {mobile ? (
        <div style={{ gridColumn: "1 / -1", display: "flex", flexDirection: "column", gap: 6 }}>
          <Bar e={e} />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12, color: C.ink2 }}><b>{n(e.returns)}</b> returned of <b>{n(e.orders)}</b> delivered{e.rto ? ` · ${n(e.rto)} RTO` : ""}</span>
            <span style={{ display: "flex", gap: 8, alignItems: "center" }}><Flag status={e.status} /><Action e={e} d={d} onDone={onDone} parentPaused={parentPaused} onChoose={onChoose} /></span>
          </div>
        </div>
      ) : (
        <>
          <div style={{ fontSize: 20, fontWeight: 700, color: rateColor, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{e.rate == null ? "—" : `${e.rate}%`}</div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", justifyContent: "flex-end", minWidth: 210 }}>
            <Flag status={e.status} /><Action e={e} d={d} onDone={onDone} parentPaused={parentPaused} onChoose={onChoose} />
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Pause a product's SKUs one by one — or the whole product. Each SKU's button
 * acts at once; a paused SKU leaves the Listing Hub while the product and its
 * other SKUs stay on it.
 */
function PauseChooser({ e, d, onDone, onClose }) {
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    const onKey = (ev) => { if (ev.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const why = (x) => (x.rate != null ? `${x.rate}% returned (${x.returns} of ${x.orders} delivered)` : "");
  const send = async (id, body) => {
    setBusy(id); setErr(null);
    try { await post("pause/", { business: e.business, ...body }); await onDone(); }
    catch (ex) { setErr(ex.message); } finally { setBusy(null); }
  };
  const whole = async () => {
    if (!(await confirm(`Pause the whole product ${e.key} — all ${e.skus.length} SKUs? It disappears from the Listing Hub (not from Meesho).`))) return;
    await send("whole", { parent: e.key, paused: true, note: why(e) });
    onClose();
  };
  return (
    <div role="dialog" aria-modal="true" aria-label={`Pause SKUs of ${e.key}`} onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 4000, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card onClick={(ev) => ev.stopPropagation()} as="div" pad={false} style={{ width: "100%", maxWidth: 560, maxHeight: "88vh", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "16px 18px 10px" }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: C.ink, wordBreak: "break-word" }}>Pause {e.key}</div>
          <div style={{ fontSize: 13, color: C.muted, marginTop: 3, lineHeight: 1.5 }}>
            Pause only the SKUs that come back too often — the product and its other SKUs stay on the Listing Hub. Nothing changes on Meesho.
          </div>
        </div>
        <div style={{ overflowY: "auto", borderTop: `1px solid ${C.sunken}` }}>
          {e.skus.map((x) => (
            <div key={x.key} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 10, alignItems: "center", padding: "10px 18px",
              borderBottom: `1px solid ${C.sunken}`, background: x.paused ? C.subtle : C.surface }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-all" }}>{x.key}</div>
                <div style={{ fontSize: 12, color: C.ink2, marginTop: 2, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <Flag status={x.status} />
                  {x.orders ? <span><b>{x.rate}%</b> · {n(x.returns)} returned of {n(x.orders)} delivered</span> : <span style={{ color: C.faint }}>no orders in this period</span>}
                </div>
              </div>
              <Button icon="play" disabled={!!busy} onClick={() => send(x.key, { sku: x.key, paused: !x.paused, note: why(x) })}
 variant={x.paused ? "secondary" : x.status === "over" ? "danger" : "secondary"} size="sm" style={{ minWidth: 116 }}>
                {busy === x.key ? "…" : x.paused ? "Resume SKU" : "Pause SKU"}
              </Button>
            </div>
          ))}
        </div>
        {err && <div role="alert" style={{ padding: "8px 18px", color: C.bad, fontWeight: 600, fontSize: 13 }}>{err}</div>}
        <div style={{ padding: "12px 18px", display: "flex", gap: 8, justifyContent: "space-between", flexWrap: "wrap", borderTop: `1px solid ${C.sunken}` }}>
          <Button onClick={whole} disabled={!!busy} variant="danger" size="sm">
            {busy === "whole" ? "…" : `⏸ Pause whole product (${e.skus.length} SKUs)`}</Button>
          <Button onClick={onClose} variant="primary" size="sm">Done</Button>
        </div>
      </Card>
    </div>
  );
}

function AutoPause({ d, onChange }) {
  const [busy, setBusy] = useState(false);
  const on = d.auto_pause;
  const r = d.rules;
  const flip = async () => {
    if (!on && !(await confirm(`Turn on auto-pause?\n\nEvery morning at 7 am, any product (or SKU) whose customers return more than ${r.return_pct}% of what was delivered — with at least ${r.min_orders} delivered — is paused by itself.`))) return;
    setBusy(true);
    try { await post("auto/", { on: !on }); onChange(); } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };
  return (
    <Card style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
      <div style={{ minWidth: 0, flex: "1 1 260px" }}>
        <div style={{ fontWeight: 700, fontSize: 14, color: C.ink }}>Auto-pause is {on ? "ON" : "OFF"}</div>
        <div style={{ fontSize: 13, color: C.muted, marginTop: 2 }}>
          {on ? `Every morning at 7 am, products over ${r.return_pct}% (with ${r.min_orders}+ delivered) are paused by themselves.`
            : "Nothing is paused by itself. Pause a product yourself with the button beside its flag."}
        </div>
      </div>
      {d.can_pause && (
        <button role="switch" aria-checked={on} onClick={flip} disabled={busy}
          style={{ display: "inline-flex", alignItems: "center", gap: 10, border: "none", background: "none", cursor: "pointer", fontWeight: 600, fontSize: 13, color: C.ink2 }}>
          <span aria-hidden style={{ width: 44, height: 24, borderRadius: R.full, background: on ? C.bad : C.lineStrong, position: "relative" }}>
            <span style={{ position: "absolute", top: 3, left: on ? 23 : 3, width: 18, height: 18, borderRadius: R.full, background: C.surface, boxShadow: SHADOW.pop }} />
          </span>
          {busy ? "Saving…" : on ? "Turn off" : "Turn on"}
        </button>
      )}
    </Card>
  );
}

export function MeeshoReturnAnalysis() {
  const mobile = useIsMobile();
  const [days, setDays] = useState(30);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState({});
  const [choosing, setChoosing] = useState(null);      // the product whose SKUs are being paused

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${API}/meesho-orders/return-analysis/simple/?days=${days}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || j.detail || "Couldn't read the returns.");
      setD(j); setErr(null);
    } catch (e) { setErr(e.message === "Failed to fetch" ? "Couldn't reach the server." : e.message); }
    finally { setLoading(false); }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { all: 0, over: 0, high: 0, paused: 0 };
    for (const e of d?.products || []) {
      c.all += 1;
      if (e.status === "paused" || e.paused_skus > 0) c.paused += 1;
      if (e.status !== "paused" && c[e.status] !== undefined) c[e.status] += 1;
    }
    return c;
  }, [d]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const shows = (e) => filter === "all" || e.status === filter || (filter === "paused" && e.paused_skus > 0);
    return (d?.products || []).filter((e) => shows(e)
      && (!needle || e.key.toLowerCase().includes(needle) || e.skus.some((s) => s.key.toLowerCase().includes(needle))));
  }, [d, filter, q]);

  if (!d) {
    return err
      ? <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{err} <Button onClick={load} size="sm" style={{ marginLeft: 8 }}>Try again</Button></Card>
      : <Loading />;
  }
  const t = d.totals;
  const r = d.rules;
  const maxReason = Math.max(1, ...d.reasons.map((x) => x.count));
  const seg = (on) => ({ border: "none", cursor: "pointer", padding: "8px 14px", borderRadius: R.md, minHeight: 38, fontSize: 13,
    fontWeight: on ? 700 : 600, background: on ? C.surface : "transparent", color: on ? C.ink : C.ink2 });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, opacity: loading ? 0.6 : 1, maxWidth: 1200, minWidth: 0 }}>
      {/* Period + what it covers */}
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ fontSize: 13, color: C.ink2, minWidth: 0, flex: "1 1 280px", lineHeight: 1.5 }}>
          Orders placed <b>{fmtDay(d.from)} – {fmtDay(d.to)}</b>{d.businesses.length > 1 ? ` · ${d.businesses.length} businesses` : ""}.
          <span style={{ color: C.faint }}> The last {d.settle_days} days are left out — customers can still return those.</span>
        </div>
        <div role="tablist" aria-label="Period" style={{ display: "flex", gap: 4, padding: 4, background: C.sunken, borderRadius: R.lg }}>
          {[30, 60, 90].map((x) => <button key={x} role="tab" aria-selected={days === x} onClick={() => setDays(x)} style={seg(days === x)}>{x} days</button>)}
        </div>
      </div>

      {err && <div role="alert" style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{err}</div>}

      {/* The four numbers */}
      <StatGrid>
        <Stat label="Delivered to customers" value={n(t.orders)} sub={`of ${n(t.shipped)} shipped`} tone="good" />
        <Stat label="Returned by customers" value={t.rate == null ? "—" : `${t.rate}%`} sub={`${n(t.returns)} of ${n(t.orders)} delivered`} tone="bad" />
        <Stat label="RTO — never reached" value={n(t.rto)} sub={t.rto_rate == null ? "" : `${t.rto_rate}% of shipped · not in return %`} tone="warn" />
        <Stat label="Still on the way" value={n(t.open)} sub="no result yet · not counted" />
      </StatGrid>

      <AutoPause d={d} onChange={load} />
      {choosing && (() => {
        const p = d.products.find((x) => x.level === "parent" && x.business === choosing.business && x.key === choosing.key);
        return p ? <PauseChooser e={p} d={d} onDone={load} onClose={() => setChoosing(null)} /> : null;
      })()}

      {/* Products */}
      <Card pad={false} style={{ minWidth: 0 }}>
        <div style={{ padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink, flex: "1 1 160px" }}>Products</div>
          <div role="tablist" aria-label="Show" style={{ display: "flex", gap: 4, padding: 4, background: C.sunken, borderRadius: R.lg, overflowX: "auto", maxWidth: "100%" }}>
            {FILTERS.map(([k, l]) => <button key={k} role="tab" aria-selected={filter === k} onClick={() => setFilter(k)} style={{ ...seg(filter === k), whiteSpace: "nowrap" }}>{l} · {counts[k]}</button>)}
          </div>
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product or SKU…" aria-label="Search"
 style={{ width: mobile ? "100%" : 220 }} />
        </div>
        <div style={{ padding: "8px 14px", fontSize: 13, color: C.muted, background: C.subtle }}>
          Return % = returned by customers ÷ delivered to customers (RTO not counted).
          <b style={{ color: STATUS.over.fg }}> Over limit</b> = above {r.return_pct}% with {r.min_orders}+ delivered ·
          <b style={{ color: STATUS.high.fg }}> High</b> = {r.watch_pct}%+ · tap a product for its SKUs · “Pause…” lets you pause just one SKU.
        </div>
        {!mobile && (
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 2.2fr) minmax(0, 1.6fr) 70px auto", gap: 14, padding: "8px 14px", fontSize: 12, fontWeight: 600,
            color: C.muted }}>
            <span>Product</span><span>Returned of delivered</span><span style={{ textAlign: "right" }}>Return %</span><span style={{ textAlign: "right", minWidth: 210 }}>Status</span>
          </div>
        )}
        {list.length === 0
          ? <div style={{ padding: 28, textAlign: "center", color: C.muted, fontSize: 13 }}>Nothing here.</div>
          : list.map((e) => {
            const k = `${e.level}|${e.business}|${e.key}`;
            return (
              <React.Fragment key={k}>
                <Row e={e} d={d} onDone={load} mobile={mobile} open={!!open[k]} onToggle={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}
                  onChoose={(p) => setChoosing({ business: p.business, key: p.key })} />
                {open[k] && e.skus.map((s) => <Row key={s.key} e={s} d={d} onDone={load} mobile={mobile} sub parentPaused={e.paused} />)}
              </React.Fragment>
            );
          })}
      </Card>

      {/* Why */}
      {d.reasons.length > 0 && (
        <Card>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink, marginBottom: 10 }}>Why customers send things back</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {d.reasons.map((x) => (
              <div key={x.reason} style={{ display: "grid", gridTemplateColumns: mobile ? "minmax(0, 1fr) 40px" : "minmax(0, 320px) minmax(0, 1fr) 48px", gap: 10, alignItems: "center" }}>
                <span style={{ fontSize: 13, color: C.ink2, fontWeight: 500 }}>{x.reason}</span>
                {!mobile && <span style={{ height: 10, borderRadius: R.sm, background: C.sunken }}><span style={{ display: "block", height: "100%", width: `${(100 * x.count) / maxReason}%`, background: C.bad, borderRadius: R.sm }} /></span>}
                <span style={{ fontSize: 13, fontWeight: 700, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{n(x.count)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
