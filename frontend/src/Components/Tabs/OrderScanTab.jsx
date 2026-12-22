import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Badge, Button, C, Card, Icon, Input, Loading, MONO, R, SHADOW, Select, Spinner, Stat, StatGrid, Table, Td, confirm, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
// Order Scan → Flipkart scan → Ready to dispatch (loaded when opened).
const FlipkartRtdBoard = React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m.FlipkartRtdBoard })));
// Lazy: it imports from this file too, and only Meesho scan with linking on needs it.
const MeeshoLinkingTab = React.lazy(() => import("./MeeshoLinkingTab").then((m) => ({ default: m.MeeshoLinkingTab })));
import { S } from "../../legacy";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import { CourierSummary } from "./CourierSummary";

/*
 * Order scan — the packing desk.
 *
 * Every label uploaded for the day is an order assigned to be packed. This screen
 * lists them all and works the list down: scan a parcel and it leaves "To pack".
 * It also keeps the running record — how many were assigned, how many are packed,
 * and what Meesho's own sheets say about each (shipped, not shipped, cancelled).
 *
 *   Phone   — a fixed, full-screen layout (like a delivery app): progress up top,
 *             the result of the last scan in one fixed panel, the queue below and a
 *             big Scan button — nothing moves while you work.
 *   Desktop — a scan box that keeps the cursor, the assigned list, and the log.
 */

const STATE_META = {
  PENDING:    { label: "To pack",    tone: "neutral" },
  SCANNED:    { label: "Scanned",    tone: "info" },
  PACKED:     { label: "Packed",     tone: "good" },
  DISPATCHED: { label: "Dispatched", tone: "good" },
  ON_HOLD:    { label: "On hold",    tone: "brand" },
  ISSUE:      { label: "Problem",    tone: "bad" },
  CANCELLED:  { label: "Cancelled",  tone: "neutral" },
};
const SHIP_META = {
  SHIPPED:     { label: "Shipped",         tone: "good", color: C.good },
  NOT_SHIPPED: { label: "Not shipped yet", tone: "warn", color: C.warn },
  CANCELLED:   { label: "Cancelled",       tone: "bad",   color: C.bad },
  UNKNOWN:     { label: "No status yet",   tone: "neutral",  color: C.muted },
  RETURNED:    { label: "Returned (RTO)",  tone: "brand", color: C.brand },
};
const MODES = [
  { key: "PACKED",     label: "Packed",     help: "marking parcels as packed" },
  { key: "DISPATCHED", label: "Dispatched", help: "marking parcels handed to the courier" },
];

/** Today's packing day: it runs 1 pm to 1 pm, so before 1 pm it's still yesterday's. */
function packingDayISO() {
  const now = new Date();
  if (now.getHours() < 13) now.setDate(now.getDate() - 1);
  const p = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
export const fmtDay = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "");
function dayLabel(iso, current) {
  if (!iso) return "";
  if (iso === current) return `Today · ${fmtDay(iso)} (from 1 pm)`;
  const prev = new Date(`${current}T00:00:00`); prev.setDate(prev.getDate() - 1);
  const p = (n) => String(n).padStart(2, "0");
  const prevIso = `${prev.getFullYear()}-${p(prev.getMonth() + 1)}-${p(prev.getDate())}`;
  return iso === prevIso ? `Previous day · ${fmtDay(iso)}` : fmtDay(iso);
}

export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

// Meesho's photo first; if it doesn't load, the parent SKU's (`fallback`); then a placeholder.
export function Photo({ url, fallback, size = 48, radius = 8 }) {
  const [tries, setTries] = useState(0);
  useEffect(() => setTries(0), [url, fallback]);
  const candidates = [url, fallback].filter((u, i, all) => u && all.indexOf(u) === i);
  const src = candidates[tries];
  const broken = !src;
  const box = {
    width: size, height: size, borderRadius: radius, flexShrink: 0, overflow: "hidden", background: C.subtle,
    border: `1px solid ${C.line}`, display: "flex", alignItems: "center", justifyContent: "center", color: C.lineStrong,
  };
  if (broken) return <Icon name="inventory" size={18} style={{ marginInline: "auto" }} />;
  return <div style={box}><img src={src} alt="" onError={() => setTries((t) => t + 1)} style={{ width: "100%", height: "100%", objectFit: "cover" }} /></div>;
}

// ── The desk: queue, scanning, record ─────────────────────────────────────────

function useScanDesk(platform) {
  // The day picked by hand; "" while the screen follows today. Following, the
  // server decides what to show: today's list — or, after 1 pm until today's
  // first scan or labels, the previous day's, so the screen never goes blank.
  const [picked, setPicked] = useState("");
  const following = !picked;
  const [queue, setQueue] = useState(null);       // { date, summary, items, dates }
  const date = picked || queue?.date || "";
  const setDate = (d) => { if (!(following && d === queue?.date)) setPicked(d); };
  const [loading, setLoading] = useState(true);
  const [mode, setModeState] = useState(() => {
    try { return localStorage.getItem("scan_mode") === "DISPATCHED" ? "DISPATCHED" : "PACKED"; } catch { return "PACKED"; }
  });
  const [latest, setLatest] = useState(null);     // what the last scan did
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const queueRef = useRef(null);
  queueRef.current = queue;
  // Parcels scanned that belong to an earlier day's list. Nothing is added to
  // today's list until someone says yes (addEarlier) — or an admin moves them.
  const [asks, setAsks] = useState([]);
  const seq = useRef(0);
  const reloadTimer = useRef(null);

  const setMode = (m) => { setModeState(m); try { localStorage.setItem("scan_mode", m); } catch { /* ignore */ } };

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (picked) p.set("date", picked);
    if (platform) p.set("platform", platform);
    try {
      const res = await fetch(`${API}/order-scan/queue/?${p}`);
      if (res.ok) setQueue(await res.json());
    } finally { setLoading(false); }
  }, [picked, platform]);

  useEffect(() => { setLoading(true); setLatest(null); load(); }, [load]);

  // After a scan the list is already ticked off locally; the full list is
  // fetched again only once scanning pauses, not after every parcel.
  const reloadSoon = useCallback(() => {
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(() => load(), 1500);
  }, [load]);
  useEffect(() => () => clearTimeout(reloadTimer.current), []);

  // At 1 pm a new packing day starts: ask the server again, which keeps the
  // previous day's list up until the new day has its first scan or labels.
  const seenDay = useRef(packingDayISO());
  useEffect(() => {
    const t = setInterval(() => {
      const today = packingDayISO();
      if (today !== seenDay.current) { seenDay.current = today; if (following) load(); }
    }, 30000);
    return () => clearInterval(t);
  }, [following, load]);

  /** Record one scan and describe, in one line each, what it means for the desk. */
  const record = async (codeRaw) => {
    const code = (codeRaw ?? "").trim();
    if (!code) return null;
    setBusy(true); setError(null);
    const my = ++seq.current;
    try {
      const res = await fetch(`${API}/order-scan/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        // Following today: let the server's own 1 pm cut-off decide the day, so a
        // device clock a minute off around 1 pm can't misfile a scan. A day
        // picked by hand is sent as-is.
        body: JSON.stringify({ code, status: mode, day: picked || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const out = { kind: "err", title: "Not recorded", lines: [data.error || "Could not record that scan."], code };
        if (my === seq.current) setLatest(out);
        return out;
      }
      const row = data.row;
      const items = queueRef.current?.items || [];
      const sameBiz = (i) => !i.business_id || !row.business || i.business_id === row.business;
      const item = items.find((i) => sameBiz(i) && (i.order_id === row.sub_order_no || (row.awb_number && i.awb === row.awb_number)));
      const ship = row.ship_status;
      const lines = [];
      const what = row.sku ? `${row.sku} × ${row.qty}` : item ? `${item.sku} × ${item.qty}` : null;
      if (what) lines.push(what);
      const where = [item?.courier || row.courier_name, item?.customer_city || row.customer_city].filter(Boolean).join(" · ");
      if (where) lines.push(where);

      let kind = "ok";
      let title = mode === "DISPATCHED" ? "Dispatched" : "Packed";
      if (ship === "CANCELLED") {
        kind = "err"; title = "CANCELLED — do not ship";
        lines.push("Meesho shows this order as cancelled.");
        navigator.vibrate?.([120, 80, 120]);
      } else if (row.matched_from === "NONE") {
        kind = "err"; title = "NOT RECOGNISED — check with admin";
        if (!what) lines.unshift(code);
        lines.push("No label or order matches this code. Set this parcel aside — an admin checks it and files it under the right courier.");
        navigator.vibrate?.([120, 80, 120]);
      } else if (!item) {
        kind = "warn"; title = `${title} · not in this day's list`;
      } else if (data.already_scanned) {
        kind = "warn"; title = `Already scanned ${row.scan_count}×`;
      } else if (mode === "DISPATCHED" && ship === "NOT_SHIPPED") {
        kind = "warn"; title = "Dispatched · Meesho not showing shipped";
        lines.push("The panel still lists it as ready to ship.");
      }
      if (data.earlier_day) {
        lines.push(`From ${fmtDay(data.earlier_day.day)}'s list — not on today's.`);
        if (kind === "ok") { kind = "warn"; title = `${title} · earlier day's order`; }
        setAsks((a) => (a.some((x) => x.order_id === data.earlier_day.order_id && x.business_id === data.earlier_day.business_id)
          ? a : [...a, { ...data.earlier_day, sku: row.sku, qty: row.qty, courier: row.courier_name }]));
      }
      if (data.cross_business) lines.push(`Filed under ${data.business_name}`);
      if (row.platform === "flipkart") lines.push("Flipkart parcel");

      const out = { kind, title, lines, code: row.sub_order_no, image_url: item?.image_url, image_fallback_url: item?.image_fallback_url };
      if (my === seq.current) setLatest(out);

      // Mark it off the list straight away; the refetch below confirms.
      setQueue((q) => q && {
        ...q,
        items: q.items.map((i) => (i === item ? { ...i, state: row.status, scan_id: row.id, scan_count: row.scan_count, ship_status: ship } : i)),
      });
      reloadSoon();
      return out;
    } catch {
      const out = { kind: "err", title: "Network error", lines: ["The scan was not recorded."], code };
      if (my === seq.current) setLatest(out);
      return out;
    } finally {
      setBusy(false);
    }
  };

  /** Yes to "add to today's list?": move the asked-about orders onto the open day. */
  const addEarlier = async (items) => {
    const res = await fetch(`${API}/order-scan/shift/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_day: queueRef.current?.date, items: items.map((i) => ({ business_id: i.business_id, order_id: i.order_id })) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Could not add those orders." };
    setAsks((a) => a.filter((x) => !items.some((i) => i.order_id === x.order_id && i.business_id === x.business_id)));
    await load();
    return data;
  };
  const dismissAsks = () => setAsks([]);
  /** No to "add to today's batch?": the scan counts on the order's own day instead. */
  const keepEarlier = async (items) => {
    const res = await fetch(`${API}/order-scan/shift/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keep: true, items: items.map((i) => ({ business_id: i.business_id, order_id: i.order_id })) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Could not keep those orders on their day." };
    setAsks((a) => a.filter((x) => !items.some((i) => i.order_id === x.order_id && i.business_id === x.business_id)));
    await load();
    return data;
  };

  /** Admin: file a scan nothing recognised under a courier, so it counts there. */
  const assignCourier = async (scanId, courier) => {
    const res = await fetch(`${API}/order-scan/${scanId}/`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ courier_name: courier }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Could not assign that courier." };
    await load();
    return data;
  };

  /** Admin: set the status of orders on the list by hand (PENDING puts them back to pack). */
  const setStatusByHand = async (items, status) => {
    const res = await fetch(`${API}/order-scan/queue/status/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, day: queueRef.current?.date, items: items.map((i) => ({ business_id: i.business_id, order_id: i.order_id })) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Could not change the status." };
    await load();
    return data;
  };

  /** Admin: move earlier days' unsent orders onto `toDay` — or, with undo, back to their own day. */
  const shiftOrders = async (items, { toDay, undo } = {}) => {
    const res = await fetch(`${API}/order-scan/shift/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_day: toDay, undo: !!undo, items: items.map((i) => ({ business_id: i.business_id, order_id: i.order_id })) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Could not move those orders." };
    await load();
    return data;
  };

  const currentDay = queue?.current_day || packingDayISO();
  const backToToday = () => setPicked("");
  const startToday = () => setPicked(currentDay);
  return { date, setDate, following, currentDay, backToToday, startToday, queue, loading, mode, setMode, latest, busy, error, setError, record, reload: load, setStatusByHand, shiftOrders, assignCourier, asks, addEarlier, dismissAsks, keepEarlier };
}

// ── Pieces ────────────────────────────────────────────────────────────────────

export const KIND_STYLE = {
  ok:   { bg: C.goodSoft, border: C.goodLine, fg: C.good, mark: "✓" },
  warn: { bg: C.warnSoft, border: C.warnLine, fg: C.warn, mark: "!" },
  err:  { bg: C.badSoft,   border: C.badLine,   fg: C.bad,   mark: "✕" },
};

/** One fixed-size panel for the last scan — it changes in place, so nothing jumps. */
export function LatestPanel({ latest, busy, minHeight = 130, idle }) {
  const k = latest ? KIND_STYLE[latest.kind] : null;
  return (
    <div role="status" aria-live="polite" style={{
      minHeight, borderRadius: R.lg, padding: "14px 16px", display: "flex", gap: 14, alignItems: "center",
      background: k ? k.bg : C.subtle, border: `2px solid ${k ? k.border : C.line}`,
    }}>
      {busy ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 600, color: C.ink2 }}>
          <Spinner size={20} /> Checking…
        </div>
      ) : latest ? (
        <>
          <Photo url={latest.image_url} fallback={latest.image_fallback_url} size={86} radius={12} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 20, fontWeight: 600, color: k.fg, lineHeight: 1.2 }}>{k.mark} {latest.title}</div>
            {latest.lines.map((l, i) => (
              <div key={i} style={{ fontSize: 14, color: C.ink, marginTop: 4, fontWeight: i === 0 ? 600 : 500, fontFamily: i === 0 ? MONO : "inherit", wordBreak: "break-all" }}>{l}</div>
            ))}
          </div>
        </>
      ) : (
        <div style={{ fontSize: 14, color: C.muted, fontWeight: 500 }}>{idle || "Scan a parcel — what it is and whether it's good to go shows here."}</div>
      )}
    </div>
  );
}

/** Admin: move one order to any packing day — forwards or back. */
function MoveDay({ maxDay, onMove }) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <button onClick={(e) => { e.stopPropagation(); setOpen(true); }} className="os-btn"
        style={{ border: "none", background: "none", padding: "2px 0", fontSize: 12, fontWeight: 600, color: C.muted, cursor: "pointer", textDecoration: "underline" }}>
        Move
      </button>
    );
  }
  return (
    <span onClick={(e) => e.stopPropagation()} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
      <input type="date" value={day} max={maxDay} onChange={(e) => setDay(e.target.value)} aria-label="Move to day" className="os-in"
        style={{ ...S.inp, padding: "3px 6px", fontSize: 12, width: 132 }} />
      <Button disabled={!day || busy} className="os-btn" onClick={async () => { setBusy(true); await onMove(day); setBusy(false); setOpen(false); }}
 variant="primary" size="sm">{busy ? "…" : "Move"}</Button>
      <Button onClick={() => setOpen(false)} className="os-btn" size="sm">✕</Button>
    </span>
  );
}

function ItemRow({ item, compact, showBusiness, admin, selecting, selected, onToggle, onSetStatus, onMoveBack, onMoveTo, maxDay }) {
  const bucket = bucketOf(item);
  // The badge says where the order is now, not just the last thing scanned.
  const st = bucket === "shipped" ? { label: "Shipped", tone: "good" }
    : bucket === "cancelled" ? { label: "Cancelled", tone: "bad" }
    : bucket === "returned" ? { label: "Returned", tone: "brand" }
    : item.state === "DISPATCHED" ? { label: "Dispatched · not shipped yet", tone: "warn" }
    : (STATE_META[item.state] || STATE_META.PENDING);
  const ship = SHIP_META[item.ship_status] || SHIP_META.UNKNOWN;
  const cancelled = bucket === "cancelled";
  return (
    <div onClick={selecting ? onToggle : undefined} style={{
      display: "flex", gap: 12, alignItems: "center", padding: compact ? "12px 12px" : "12px 16px",
      borderBottom: `1px solid ${C.sunken}`, background: selected ? C.brandSoft : cancelled ? C.badSoft : C.surface,
      cursor: selecting ? "pointer" : "default",
    }}>
      {selecting && <input type="checkbox" checked={!!selected} onChange={onToggle} onClick={(e) => e.stopPropagation()}
        style={{ width: 20, height: 20, accentColor: C.brand, flexShrink: 0 }} />}
      <Photo url={item.image_url} fallback={item.image_fallback_url} size={compact ? 46 : 52} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.sku || "—"}</span>
          <Badge tone="brand" style={{ flexShrink: 0 }}>×{item.qty}</Badge>
          {item.platform === "flipkart" && (
            <span style={{ fontSize: 11, fontWeight: 700, color: C.info, background: C.infoSoft, border: `1px solid ${C.infoLine}`, borderRadius: R.sm, padding: "0 5px", flexShrink: 0 }}>Flipkart</span>
          )}
        </div>
        <div style={{ fontSize: 13, color: C.ink2, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {item.courier && <span style={{ fontWeight: 600, color: courierTone(item.courier).fg, background: courierTone(item.courier).bg,
            border: `1px solid ${courierTone(item.courier).border}`, borderRadius: R.sm, padding: "0 6px", marginRight: 6 }}>{cleanCourier(item.courier)}</span>}
          {[showBusiness && item.business_name, item.customer_city, item.awb].filter(Boolean).join(" · ")}
        </div>
        {item.shifted_from && (
          <div style={{ marginTop: 3, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <Badge tone="warn">Moved from {fmtDay(item.shifted_from)}</Badge>
            {admin && !selecting && onMoveBack && (
              <button onClick={(e) => { e.stopPropagation(); onMoveBack(); }}
                style={{ border: "none", background: "none", padding: 0, fontSize: 11, fontWeight: 600, color: C.muted, cursor: "pointer", textDecoration: "underline" }}>
                Move back
              </button>
            )}
          </div>
        )}
      </div>
      <div style={{ textAlign: "right", flexShrink: 0, display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end" }}>
        {admin && !selecting && !compact ? (
          <Select value={item.state} onChange={(e) => onSetStatus(e.target.value)} title="Change status (admin)"
 size="sm">
            {Object.entries(STATE_META).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
          </Select>
        ) : <Badge tone={st.tone}>{st.label}</Badge>}
        {admin && !selecting && onMoveTo && <MoveDay maxDay={maxDay} onMove={onMoveTo} />}
        {(item.state !== "PENDING" || cancelled) && item.ship_status !== "UNKNOWN" && bucket !== "shipped" && bucket !== "returned" && !cancelled && item.state !== "DISPATCHED" && (
          <span style={{ fontSize: 11, fontWeight: 600, color: ship.color }}>{ship.label}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Admin: pick orders on the list and set their status by hand — mark them
 * dispatched without scanning, put them on hold, or back to "to pack".
 */
function useAdminSelect(desk, shown) {
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [note, setNote] = useState(null);
  const keyOf = (i) => `${i.business_id}-${i.order_id}`;
  const toggle = (i) => setPicked((s) => { const n = new Set(s); n.has(keyOf(i)) ? n.delete(keyOf(i)) : n.add(keyOf(i)); return n; });
  const stop = () => { setSelecting(false); setPicked(new Set()); };
  const apply = async (items, status) => {
    if (!items.length) return;
    const d = await desk.setStatusByHand(items, status);
    if (d.error) { setNote(`⚠ ${d.error}`); return; }
    {
      const n = d.updated + d.created + d.reset;
      setNote(`${n} order${n === 1 ? "" : "s"} set to ${STATE_META[status]?.label || status}${d.not_found ? ` · ${d.not_found} not found` : ""}`);
      stop();
      setTimeout(() => setNote(null), 5000);
    }
  };
  return {
    admin: !!desk.queue?.is_admin, selecting, start: () => setSelecting(true), stop, note,
    isPicked: (i) => picked.has(keyOf(i)), toggle,
    count: picked.size,
    allShown: () => setPicked(new Set(shown.map(keyOf))),
    applyPicked: (status) => apply((desk.queue?.items || []).filter((i) => picked.has(keyOf(i))), status),
    applyOne: (i, status) => apply([i], status),
  };
}

function AdminBar({ sel, shownCount, compact }) {
  const [status, setStatus] = useState("DISPATCHED");
  if (!sel.admin) return null;
  if (!sel.selecting) {
    return (
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Button icon="edit" onClick={sel.start} variant="soft" size="sm">Change status{compact ? "" : " (admin)"}</Button>
        {sel.note && <span style={{ fontSize: 12, fontWeight: 600, color: sel.note.startsWith("⚠") ? C.bad : C.good }}>{sel.note.startsWith("⚠") ? "" : ""}{sel.note}</span>}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "8px 10px", borderRadius: R.md,
      background: C.brandSoft, border: `1px solid ${C.brand}` }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{sel.count} selected</span>
      <Button onClick={sel.allShown} size="sm">Select all {shownCount}</Button>
      <Select value={status} onChange={(e) => setStatus(e.target.value)} size="sm">
        {Object.entries(STATE_META).map(([k, m]) => <option key={k} value={k}>{k === "PENDING" ? "To pack (undo scan)" : m.label}</option>)}
      </Select>
      <Button onClick={() => sel.applyPicked(status)} disabled={!sel.count} variant="primary" size="sm">Apply</Button>
      <Button onClick={sel.stop} size="sm">Cancel</Button>
    </div>
  );
}

/**
 * Where an order sits on the desk — exactly one place, so the tab counts add up
 * and an order never shows in two lists:
 *   cancelled → shipped → on hold / problem → to pack (never scanned) → packed.
 * "Shipped" means the MARKETPLACE shows it shipped (SHIPPED, or DELIVERED —
 * shipped and then delivered). READY_TO_SHIP and PENDING are NOT shipped.
 * "Returned" is anything the sheet starts with RTO (or RETURN): it went out and
 * came back. "Shipped" means the MARKETPLACE shows it shipped. Marking a parcel Dispatched
 * here is only our hand-over to the courier: it stays under Packed (with a
 * Dispatched badge) until Meesho / Flipkart's sheet confirms it shipped, and
 * until then an unshipped order carries over to the next day.
 */
function bucketOf(i) {
  // Scanned at the desk or linked: packed — and it stays packed if the order
  // is cancelled afterwards, or marked cancelled here. Only a label cancelled
  // before anyone scanned it is "cancelled".
  const scanned = !!i.scan_id && i.state !== "PENDING";
  if (i.ship_status === "RETURNED") return "returned";
  if (i.ship_status === "SHIPPED") return "shipped";
  if (i.state === "ON_HOLD" || i.state === "ISSUE") return "issues";
  if (scanned) return "packed";
  if (i.ship_status === "CANCELLED" || i.state === "CANCELLED") return "cancelled";
  return "pending";
}

const FILTERS = [
  { key: "pending",   label: "To pack",   test: (i) => bucketOf(i) === "pending" },
  { key: "packed",    label: "Packed",    test: (i) => bucketOf(i) === "packed" },
  { key: "shipped",   label: "Shipped",   test: (i) => bucketOf(i) === "shipped" },
  { key: "returned",  label: "Returned",  test: (i) => bucketOf(i) === "returned" },
  { key: "cancelled", label: "Cancelled", test: (i) => bucketOf(i) === "cancelled" },
  { key: "issues",    label: "On hold",   test: (i) => bucketOf(i) === "issues" },
  { key: "all",       label: "All",       test: () => true },
];
// On a phone only these show their orders; the rest show per-courier counts.
const PHONE_LIST_TABS = ["pending", "issues"];

export const cleanCourier = (c) => (c || "").split(/\s+/).filter(Boolean).join(" ") || "No courier on label";

/**
 * Brand colour per courier, so a card is recognised before it is read:
 * Valmo blue, Ekart sky blue, Delhivery red, XpressBees orange (#F58220) and
 * Shadowfax green (#008771) — the last two from their published brand palettes.
 * Anything else stays neutral.
 */
export function courierTone(name) {
  const n = (name || "").toLowerCase();
  if (n.includes("valmo")) return { fg: C.info, bg: C.infoSoft, border: C.infoLine, solid: C.info };
  if (n.includes("ekart")) return { fg: C.info, bg: C.infoSoft, border: C.infoLine, solid: C.info };
  if (/delhivery|delivery/.test(n)) return { fg: C.bad, bg: C.badSoft, border: C.badLine, solid: C.bad };
  if (n.includes("xpress")) return { fg: C.warn, bg: C.warnSoft, border: C.warnLine, solid: C.warn };
  if (n.includes("shadowfax")) return { fg: C.good, bg: C.goodSoft, border: C.good, solid: C.good };
  return { fg: C.ink2, bg: C.subtle, border: C.line, solid: C.muted };
}

/**
 * Courier tiles from the list itself, so a tile moves the moment a parcel is
 * scanned (the list is updated straight away; the server copy only after a pause).
 * `total` is everything packed for that courier on the day — still waiting for
 * pickup (`packed`) plus already shipped (`shipped`) — so the number holds
 * steady after a sheet marks parcels shipped, and a previous day's figure stays
 * on screen until the new day starts. `left` is what is still to pack.
 * Cancelled orders are not in it.
 */
/**
 * Whether an order counts as packed for the day: scanned at the desk (and not
 * put on hold), or the marketplace shows it went out. A parcel cancelled after
 * it was packed STILL counts — 100 packed stays 100 when 3 are cancelled later;
 * those 3 are flagged to take out of the bag instead of vanishing from the count.
 */
const wentOut = (i) => (i.scan_id && !["ON_HOLD", "ISSUE"].includes(i.state))
  || i.ship_status === "SHIPPED" || i.ship_status === "RETURNED";

function courierStats(items, offList = []) {
  const by = new Map();
  for (const i of items) {
    const b = bucketOf(i);
    const out = wentOut(i);
    const name = cleanCourier(i.courier);
    const key = name.toLowerCase();
    // Every courier on the day's labels gets a tile — even one whose orders
    // were all cancelled before packing.
    if (!by.has(key)) by.set(key, { courier: name, packed: 0, shipped: 0, left: 0, total: 0, cancelled: 0, cancelledUnpacked: 0 });
    const c = by.get(key);
    if (out) {
      c.total += 1;
      if (b === "shipped" || b === "returned") c.shipped += 1;
      else c.packed += 1;                                  // packed stays packed…
      if (i.ship_status === "CANCELLED") c.cancelled += 1; // …only flagged to take out of the bag
    } else if (b === "pending") c.left += 1;
    else if (b === "cancelled") c.cancelledUnpacked += 1;   // cancelled before packing: not counted
  }
  // Parcels scanned that day that aren't on its labels (labels not uploaded
  // yet, or a code the system didn't know) are still packed — count them under
  // their courier so the day's number is never short.
  for (const o of offList) {
    const name = cleanCourier(o.courier);
    const key = name.toLowerCase();
    if (!by.has(key)) by.set(key, { courier: name, packed: 0, shipped: 0, left: 0, total: 0, cancelled: 0, cancelledUnpacked: 0 });
    const c = by.get(key);
    c.packed += o.scanned;
    c.total += o.scanned;
  }
  return [...by.values()]
    .sort((a, b) => b.total - a.total || b.left - a.left || a.courier.localeCompare(b.courier));
}

/** Orders per courier for one set of items — the phone's stand-in for a list. */
function countsByCourier(items) {
  const by = new Map();
  for (const i of items) {
    const name = cleanCourier(i.courier);
    const key = name.toLowerCase();
    if (!by.has(key)) by.set(key, { courier: name, orders: 0, pieces: 0 });
    const c = by.get(key);
    c.orders += 1; c.pieces += Number(i.qty) || 0;
  }
  return [...by.values()].sort((a, b) => b.orders - a.orders || a.courier.localeCompare(b.courier));
}

const courierKey = (c) => (c || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase() || "no courier on label";

function summaryCounts(items) {
  const out = {};
  FILTERS.forEach((f) => { out[f.key] = items.filter(f.test).length; });
  return out;
}

/** Which packing day is open: today's (counting since 1 pm) or an earlier one picked on purpose. */
function DayNotice({ desk, compact }) {
  const { date, currentDay, backToToday, startToday, following, queue } = desk;
  if (!date) return null;
  if (following && queue?.carried_over) {
    return (
      <div style={{ background: C.infoSoft, border: `1px solid ${C.infoLine}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px",
        display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <span style={{ fontSize: compact ? 13 : 13, fontWeight: 600, color: C.info }}>
          Showing {fmtDay(date)}'s counts{compact ? " until today's first scan" : ` — they stay up until today has work (a scan, a link on Order linking, or its labels downloaded — from 1 pm), then today's list takes over.`}
        </span>
        <Button onClick={startToday} size="sm">Start today's list</Button>
      </div>
    );
  }
  if (date === currentDay) {
    if (compact) return null;
    return (
      <div style={{ fontSize: 12, color: C.muted }}>
        Counting since <b>{fmtDay(currentDay)}, 1:00 pm</b> — the count starts fresh at 1 pm every day.
      </div>
    );
  }
  return (
    <div style={{ background: C.warnSoft, border: `1px solid ${C.warnLine}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px",
      display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
      <span style={{ fontSize: compact ? 13 : 13, fontWeight: 600, color: C.warn }}>
        Scanning for {dayLabel(date, currentDay).toLowerCase().startsWith("previous") ? "the previous day" : "an earlier day"}, {fmtDay(date)}
        {compact ? "" : " — scans count toward that day's list."}
      </span>
      <Button onClick={backToToday} variant="primary" size="sm">Back to today</Button>
    </div>
  );
}

// ── Which businesses the desk combines ────────────────────────────────────────

/**
 * Order Scan merges every business the person is assigned to. An admin can
 * choose which ones are counted together; that choice is saved to their
 * account on the server, so it holds on every device.
 */
export function useDeskBusinesses() {
  const [info, setInfo] = useState(null);
  const load = useCallback(() => {
    fetch(`${API}/order-scan/settings/`).then((r) => (r.ok ? r.json() : null)).then(setInfo).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (ids) => {
    const res = await fetch(`${API}/order-scan/settings/`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business_ids: ids }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "Couldn't save.");
    setInfo(d);
    return d;
  };
  return { info, save, reload: load };
}

export function DeskBusinesses({ desk, onChanged, compact }) {
  const { info, save } = desk;
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  useEffect(() => { if (info) setPicked(new Set(info.selected)); }, [info]);
  if (!info || info.available.length < 2) return null;

  const names = info.available.filter((b) => info.selected.includes(b.id)).map((b) => b.name);
  const label = names.length === info.available.length && info.all
    ? `All ${names.length} businesses` : names.join(" + ");
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await save([...picked]); setOpen(false); onChanged?.(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ position: "relative" }}>
      <button onClick={() => info.is_admin && setOpen((v) => !v)} title={info.is_admin ? "Choose which businesses are combined" : "Combined from the businesses you're assigned to"}
        style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: compact ? "6px 10px" : "8px 12px", borderRadius: R.md,
          border: `1px solid ${C.brandLine}`, background: C.brandSoft, color: C.brand, fontWeight: 600,
          fontSize: compact ? 12 : 13, cursor: info.is_admin ? "pointer" : "default",
          maxWidth: compact ? 170 : 360, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {compact ? `${names.length} businesses` : `Combining: ${label}`}{info.is_admin ? "" : ""}
      </button>
      {open && (
        <div style={{ position: compact ? "fixed" : "absolute", top: compact ? 60 : "calc(100% + 6px)", right: compact ? 12 : 0,
          left: compact ? 12 : "auto", zIndex: 3200, minWidth: 260, background: C.surface, border: `1px solid ${C.line}`,
          borderRadius: R.lg, boxShadow: SHADOW.pop, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Combine these businesses</div>
          <div style={{ fontSize: 12, color: C.muted }}>Saved to your account — the same on every device.</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 260, overflowY: "auto" }}>
            {info.available.map((b) => (
              <label key={b.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: C.ink2, cursor: "pointer" }}>
                <input type="checkbox" checked={picked.has(b.id)}
                  onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(b.id)) n.delete(b.id); else n.add(b.id); return n; })} />
                {b.name}
              </label>
            ))}
          </div>
          {err && <div style={{ fontSize: 12, color: C.bad, fontWeight: 500 }}>{err}</div>}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <Button onClick={() => setPicked(new Set(info.available.map((b) => b.id)))} size="sm">All</Button>
            <Button onClick={() => setOpen(false)} size="sm">Cancel</Button>
            <Button onClick={submit} disabled={busy || picked.size === 0} variant="primary" size="sm">
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Courier tiles ─────────────────────────────────────────────────────────────

/**
 * One card per courier, in the courier's colour: the PACKED total, big — the
 * number the pickup is checked against — with how many are still waiting, how
 * many have shipped, and how many are left to pack. Tapping a card narrows the
 * list below to that courier. Two to a row on a phone.
 */
function CourierTiles({ couriers, active, onPick, compact }) {
  if (!couriers?.length) return null;
  return (
    <div style={{ display: "grid", gap: compact ? 8 : 10,
      gridTemplateColumns: compact ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fill, minmax(190px, 1fr))" }}>
      {couriers.map((c) => {
        const on = active === c.courier;
        const t = courierTone(c.courier);
        const done = c.left === 0;
        const detail = [c.packed ? `${c.packed} waiting` : null, c.shipped ? `${c.shipped} shipped` : null].filter(Boolean).join(" · ");
        return (
          <button key={c.courier} onClick={() => onPick(on ? null : c.courier)} aria-pressed={on} className="os-btn"
            aria-label={`${c.courier}: ${c.total} packed${detail ? ` (${detail})` : ""}, ${c.left} left to pack`}
            style={{ textAlign: "left", cursor: "pointer", minWidth: 0, overflow: "hidden",
              background: on ? t.bg : C.surface, border: `2px solid ${on ? t.solid : t.border}`,
              borderRadius: R.lg, padding: compact ? "8px 12px 10px" : "10px 14px 12px", display: "flex", flexDirection: "column", gap: 4 }}>
            <span style={{ fontSize: compact ? 13 : 14, fontWeight: 700, color: t.fg, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {c.courier}
            </span>
            <span style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
              <span style={{ fontWeight: 700, fontSize: compact ? 34 : 38, lineHeight: 1, color: C.ink }}>{c.total}</span>
              <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>packed</span>
            </span>
            {detail && <span style={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}>{detail}</span>}
            {c.cancelled > 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, color: C.bad }}>{c.cancelled} cancelled after packing — counted packed, keep out of the pickup</span>
            )}
            {c.cancelledUnpacked > 0 && (
              <span style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>{c.cancelledUnpacked} cancelled before packing — not counted</span>
            )}
            <span style={{ fontSize: 13, fontWeight: 600, color: done ? C.good : C.bad }}>
              {done ? "✓ none left to pack" : `${c.left} left to pack`}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Packages on the list that Meesho still flags "Not Downloaded" — shown, only pointed out. */
function HiddenNotDownloaded({ sum }) {
  const n = sum?.meesho_not_downloaded || 0;
  if (!n) return null;
  const list = sum.meesho_not_downloaded_orders || [];
  return (
    <Card as="details" tone="warn" style={{ fontSize: 13, color: C.warn }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        {n} package{n === 1 ? "" : "s"} Meesho still shows as label “Not Downloaded”
      </summary>
      <div style={{ marginTop: 6, lineHeight: 1.5 }}>
        Their labels are here, so they're on the list. If Meesho refuses the next label request, download these once on the Meesho panel.
        <div style={{ marginTop: 4, fontFamily: MONO, fontSize: 12 }}>
          {list.map((o) => <div key={o.order_id}>{o.order_id}{o.sku ? ` · ${o.sku}` : ""}{o.business ? ` · ${o.business}` : ""}</div>)}
        </div>
      </div>
    </Card>
  );
}

/**
 * The courier KPIs, always shown: each courier's packed count (waiting for
 * pickup) and how many are left to pack. Scans that aren't on the day's labels
 * are counted per courier too. With nothing for the day, it says why and offers
 * the latest day that has labels.
 */
function CourierSection({ desk, items, sum, active, onPick, compact }) {
  const off = (sum?.off_list_by_courier || []).filter((c) => c.scanned);
  const tiles = courierStats(items, off);
  const latest = desk.queue?.latest_label_day;
  const packedTotal = tiles.reduce((n, c) => n + c.total, 0);
  if (!items.length && !off.length) {
    if (desk.loading && !desk.queue) return null;
    const msg = `No labels uploaded for ${fmtDay(desk.date)} yet — courier-wise counts appear once that day's labels are uploaded on Labels.`;
    return (
      <div style={{ border: `1px dashed ${C.line}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "12px 16px",
        background: C.subtle, display: "flex", gap: 10, alignItems: "center", justifyContent: "space-between", flexWrap: "wrap" }}>
        <span style={{ fontSize: compact ? 12 : 13, color: C.ink2, fontWeight: 500 }}>{msg}</span>
        {latest && latest !== desk.date && (
          <Button onClick={() => desk.setDate(latest)} variant="soft" size="sm">Open {fmtDay(latest)} (latest labels)</Button>
        )}
      </div>
    );
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Packed by courier · {fmtDay(desk.date)}</span>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>
          <b style={{ color: C.ink, fontSize: 16 }}>{packedTotal}</b> in total
        </span>
      </div>
      {tiles.length > 0
        ? <CourierTiles couriers={tiles} active={active} onPick={onPick} compact={compact} />
        : <div style={{ fontSize: 13, fontWeight: 600, color: C.good }}>Nothing packed or left to pack for this day.</div>}
    </div>
  );
}

/**
 * Phone stand-in for a list: orders per courier for the open tab. The full
 * order-by-order list is for the bigger screen — on a phone the number per
 * delivery partner is what matters and it can be read at a glance.
 */
function BucketCounts({ items, label, hint, color }) {
  const rows = countsByCourier(items);
  const total = items.length;
  return (
    <div style={{ padding: "14px" }}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{label} by courier</span>
        <span style={{ fontWeight: 700, fontSize: 24, color }}>{total}</span>
      </div>
      {rows.length === 0 ? (
        <div style={{ textAlign: "center", padding: 28, color: C.faint, fontSize: 13 }}>Nothing here.</div>
      ) : (
        <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, overflow: "hidden" }}>
          {rows.map((r, idx) => (
            <div key={r.courier} style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px",
              borderTop: idx ? `1px solid ${C.sunken}` : "none", background: C.surface }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 600, color: courierTone(r.courier).fg, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {r.courier}
              </span>
              <span style={{ fontSize: 13, color: C.muted }}>{r.pieces} pcs</span>
              <span style={{ fontWeight: 700, fontSize: 24, color, minWidth: 34, textAlign: "right" }}>{r.orders}</span>
            </div>
          ))}
        </div>
      )}
      <div style={{ fontSize: 13, color: C.muted, marginTop: 10, lineHeight: 1.5 }}>{hint} The full order list opens on a larger screen.</div>
    </div>
  );
}

// ── "Not sent" alerts ─────────────────────────────────────────────────────────

const ALERT_GROUPS = [
  { key: "not_packed", title: "Labels never scanned", help: "Labels from earlier days nobody has scanned at the desk — and not cancelled or shipped." },
  { key: "not_dispatched", title: "Packed, not marked dispatched", help: "Scanned over a day ago but never marked as handed to the courier." },
  { key: "not_shipped", title: "Sent, but marketplace says not shipped", help: "Packed or dispatched over a day ago, yet the latest sheet still shows it as not shipped — its status wasn't updated." },
  { key: "unrecognised", title: "Scanned but no order found", help: "Codes scanned this week that match no order yet — upload their labels / orders sheet." },
];

export function useScanAlerts(platform, tick = 0) {
  const [alerts, setAlerts] = useState(null);
  const load = useCallback(() => {
    const q = new URLSearchParams({ scope: "desk" });
    if (platform) q.set("platform", platform);
    const p = `?${q}`;
    fetch(`${API}/order-scan/alerts/${p}`).then((r) => (r.ok ? r.json() : null)).then(setAlerts).catch(() => {});
  }, [platform, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  return [alerts, load];
}

function AlertsPanel({ alerts, onClose }) {
  return (
    <Card style={{ border: `1px solid ${C.badLine}`, display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Orders not sent (last 7 days)</div>
          <div style={{ fontSize: 12, color: C.muted }}>Check each one — pack it, mark it dispatched, or update its status on the marketplace panel.</div>
        </div>
        <Button onClick={onClose} size="sm">Close</Button>
      </div>
      {ALERT_GROUPS.filter((g) => alerts[g.key]?.count).map((g) => (
        <div key={g.key} style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, overflow: "hidden" }}>
          <div style={{ padding: "10px 14px", background: C.subtle }}>
            <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{g.title} · {alerts[g.key].count}</span>
            <div style={{ fontSize: 12, color: C.muted }}>{g.help}</div>
          </div>
          {alerts[g.key].items.map((i) => (
            <div key={`${g.key}-${i.order_id}`} style={{ display: "flex", gap: 10, padding: "8px 14px", borderTop: `1px solid ${C.sunken}`, fontSize: 13, flexWrap: "wrap" }}>
              <span style={{ fontFamily: MONO, fontWeight: 600, color: C.ink }}>{i.order_id}</span>
              <span style={{ color: C.muted }}>{[i.sku && `${i.sku} × ${i.qty}`, i.courier, i.awb, i.platform === "flipkart" ? "Flipkart" : null].filter(Boolean).join(" · ")}</span>
              <span style={{ marginLeft: "auto", color: C.faint }}>{i.date || fmtTime(i.scanned_at)}{i.ship_status_raw ? ` · sheet: ${i.ship_status_raw}` : ""}</span>
            </div>
          ))}
          {alerts[g.key].count > alerts[g.key].items.length && (
            <div style={{ padding: "6px 14px", fontSize: 12, color: C.faint }}>…and {alerts[g.key].count - alerts[g.key].items.length} more</div>
          )}
        </div>
      ))}
    </Card>
  );
}

/**
 * Admin only: orders from earlier days that never went out. Nothing moves by
 * itself — the admin picks which ones go onto the day on screen.
 */
function UnsentBanner({ desk, onOpen, compact }) {
  const u = desk.queue?.earlier_unsent;
  if (!u?.count) return null;
  return (
    <button onClick={onOpen} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", cursor: "pointer",
      background: C.warnSoft, border: `1px solid ${C.warnLine}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px" }}>
      <Icon name="refresh" size={18} />
      <span style={{ flex: 1, minWidth: 0, fontSize: compact ? 13 : 13, fontWeight: 600, color: C.warn }}>
        {u.count} order{u.count === 1 ? "" : "s"} from earlier days not sent
        {!compact && <span style={{ fontWeight: 500 }}> · {u.by_day.map((d) => `${fmtDay(d.day)}: ${d.count}`).join(" · ")}</span>}
      </span>
      <span style={{ fontSize: 13, fontWeight: 600, color: C.brand, whiteSpace: "nowrap" }}>Move to today →</span>
    </button>
  );
}

/**
 * Admin: orders sitting on this day's list that came from an earlier day. One
 * button sends them all back to their own day — for when a move was not wanted.
 */
function MovedInBar({ desk, compact, onDone }) {
  const [busy, setBusy] = useState(false);
  const moved = (desk.queue?.items || []).filter((i) => i.shifted_from);
  if (!desk.queue?.is_admin || !moved.length) return null;
  const back = async () => {
    if (!(await confirm(`Send ${moved.length} order${moved.length === 1 ? "" : "s"} back to the day they came from?`))) return;
    setBusy(true);
    await desk.shiftOrders(moved, { undo: true });
    setBusy(false);
    onDone?.();
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: C.warnSoft, border: `1px solid ${C.warnLine}`,
      borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px" }}>
      <span style={{ flex: "1 1 200px", fontSize: compact ? 13 : 13, fontWeight: 600, color: C.warn }}>
        {moved.length} order{moved.length === 1 ? "" : "s"} here came from earlier days
      </span>
      <Button onClick={back} disabled={busy} className="os-btn" variant="soft" size="sm">
        {busy ? "Moving…" : `Move all ${moved.length} back`}
      </Button>
    </div>
  );
}

function ShiftPanel({ desk, onClose }) {
  const u = desk.queue?.earlier_unsent || { items: [], count: 0, by_day: [] };
  const key = (i) => `${i.business_id}-${i.order_id}`;
  const [picked, setPicked] = useState(() => new Set(u.items.map(key)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toggle = (i) => setPicked((s) => { const n = new Set(s); n.has(key(i)) ? n.delete(key(i)) : n.add(key(i)); return n; });
  const days = u.by_day.map((d) => d.day);
  const move = async () => {
    setBusy(true); setError(null);
    const d = await desk.shiftOrders(u.items.filter((i) => picked.has(key(i))), { toDay: desk.date });
    setBusy(false);
    if (d.error) setError(d.error); else onClose(d.moved);
  };
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 3300, background: "rgba(0,0,0,.35)", padding: 12, overflowY: "auto" }}
      onClick={() => onClose()}>
      <Card onClick={(e) => e.stopPropagation()}
 as="div" pad={false} style={{ maxWidth: 720, margin: "24px auto", display: "flex", flexDirection: "column", maxHeight: "calc(100dvh - 48px)" }}>
        <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}` }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: C.ink }}>Move unsent orders to {fmtDay(desk.date)}</div>
          <div style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>
            Nothing moves by itself — you pick which ones. They haven't shipped on the marketplace; packed ones and
            cancelled ones you scanned (still in the bag) are included. The ones you move join {fmtDay(desk.date)}'s
            list and courier counts; the rest stay where they are.
          </div>
          <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap", alignItems: "center" }}>
            <Button onClick={() => setPicked(new Set(u.items.map(key)))} size="sm">Select all</Button>
            <Button onClick={() => setPicked(new Set())} size="sm">Clear</Button>
            <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{picked.size} of {u.items.length} selected</span>
          </div>
        </div>
        <div style={{ overflowY: "auto", flex: 1 }}>
          {days.map((day) => (
            <div key={day}>
              <div style={{ padding: "8px 16px", background: C.subtle, fontSize: 12, fontWeight: 600, color: C.ink2, display: "flex", justifyContent: "space-between" }}>
                <span>{fmtDay(day)}</span>
                <button onClick={() => setPicked((s) => { const n = new Set(s); u.items.filter((i) => i.day === day).forEach((i) => n.add(key(i))); return n; })}
                  style={{ border: "none", background: "none", color: C.brand, fontWeight: 600, cursor: "pointer", fontSize: 12 }}>Select day</button>
              </div>
              {u.items.filter((i) => i.day === day).map((i) => (
                <label key={key(i)} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 16px", borderBottom: `1px solid ${C.sunken}`, cursor: "pointer",
                  background: picked.has(key(i)) ? C.brandSoft : C.surface }}>
                  <input type="checkbox" checked={picked.has(key(i))} onChange={() => toggle(i)} style={{ width: 18, height: 18, accentColor: C.brand }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13 }}>{i.sku || "—"} <span style={{ color: C.brand }}>×{i.qty}</span></div>
                    <div style={{ fontSize: 12, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {[i.business_name, i.courier, i.awb, i.order_id].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {i.ship_status === "CANCELLED"
                    ? <Badge tone="bad">Cancelled · in bag</Badge>
                    : <Badge tone={(STATE_META[i.state] || STATE_META.PENDING).tone}>{(STATE_META[i.state] || STATE_META.PENDING).label}</Badge>}
                </label>
              ))}
            </div>
          ))}
        </div>
        <div style={{ padding: "12px 16px", borderTop: `1px solid ${C.sunken}`, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {error && <span style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{error}</span>}
          <Button onClick={() => onClose()} style={{ marginLeft: "auto" }}>Cancel</Button>
          <Button onClick={move} disabled={!picked.size || busy} variant="primary">
            {busy ? "Moving…" : `Move ${picked.size} to ${fmtDay(desk.date)}`}
          </Button>
        </div>
      </Card>
    </div>
  );
}

/**
 * Scanned parcels that belong to an earlier day's list. They are only added to
 * today's list when someone says so — scanning one never moves it by itself.
 */
function EarlierAskDialog({ desk }) {
  const { asks, addEarlier, keepEarlier, date } = desk;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (!asks.length) return null;
  const today = date === desk.currentDay ? "today's" : `${fmtDay(date)}'s`;
  const run = async (fn) => {
    setBusy(true); setError(null);
    const d = await fn(asks);
    setBusy(false);
    if (d.error) setError(d.error);
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Order from an earlier day"
      style={{ position: "fixed", inset: 0, zIndex: 3400, background: "rgba(15,23,42,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card style={{ width: "100%", maxWidth: 440, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 20, fontWeight: 700, color: C.info, lineHeight: 1.3 }}>
          {asks.length === 1 ? "This order is" : `${asks.length} orders are`} from an earlier day
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 220, overflowY: "auto" }}>
          {asks.map((a) => (
            <div key={`${a.business_id}-${a.order_id}`} style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "8px 10px", borderRadius: R.md, background: C.infoSoft }}>
              <span style={{ minWidth: 0 }}>
                <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13 }}>{a.sku || a.order_id}{a.qty ? ` ×${a.qty}` : ""}</span>
                <span style={{ display: "block", fontSize: 12, color: C.ink2 }}>{[a.courier, a.order_id].filter(Boolean).join(" · ")}</span>
              </span>
              <span style={{ fontSize: 13, fontWeight: 600, color: C.info, whiteSpace: "nowrap" }}>{fmtDay(a.day)}</span>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.5 }}>
          Add {asks.length === 1 ? "it" : "them"} to {today} scanning batch? Then {asks.length === 1 ? "it counts" : "they count"} in {today} courier totals.
          Otherwise {asks.length === 1 ? "it stays" : "they stay"} on {asks.length === 1 ? "its" : "their"} own day.
        </div>
        {error && <div style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{error}</div>}
        <Button onClick={() => run(addEarlier)} disabled={busy} className="os-btn" variant="primary" size="lg">
          {busy ? "Saving…" : `Yes — add to ${today} batch`}
        </Button>
        <Button onClick={() => run(keepEarlier)} disabled={busy} className="os-btn" >
          No — keep on {[...new Set(asks.map((a) => fmtDay(a.day)))].join(", ")}
        </Button>
      </Card>
    </div>
  );
}

/** A small pill — the list of parcels nothing recognised opens only when it is clicked. */
function UnrecognisedChip({ desk, onOpen }) {
  const n = desk.queue?.unrecognised?.length || 0;
  if (!n) return null;
  return (
    <button onClick={onOpen} className="os-btn" aria-label={`${n} parcels not recognised — view`}
      style={{ alignSelf: "flex-start", display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer",
        minHeight: 36, padding: "6px 12px", borderRadius: R.full, background: C.surface, border: `1px solid ${C.bad}`, color: C.bad, fontSize: 13, fontWeight: 600 }}>
      Not recognised · {n}
    </button>
  );
}

const COURIER_CHOICES = ["Valmo", "Delhivery", "XpressBees", "Shadowfax", "Ekart"];

function UnrecognisedPanel({ desk, onClose }) {
  const list = desk.queue?.unrecognised || [];
  const admin = !!desk.queue?.is_admin;
  const couriers = useMemo(() => {
    const seen = new Map(COURIER_CHOICES.map((c) => [c.toLowerCase(), c]));
    (desk.queue?.items || []).forEach((i) => { const n = cleanCourier(i.courier); if (i.courier && !seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n); });
    return [...seen.values()];
  }, [desk.queue]);
  const [pick, setPick] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const assign = async (u) => {
    const courier = pick[u.id];
    if (!courier) return;
    setBusyId(u.id); setError(null);
    const d = await desk.assignCourier(u.id, courier);
    setBusyId(null);
    if (d.error) setError(d.error);
  };
  return (
    <div role="dialog" aria-modal="true" aria-label="Parcels not recognised" onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 3300, background: "rgba(0,0,0,.4)", padding: 12, overflowY: "auto" }}>
      <Card onClick={(e) => e.stopPropagation()} as="div" pad={false} style={{ maxWidth: 640, margin: "24px auto" }}>
        <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.sunken}`, display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start" }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700, color: C.bad }}>Parcels not recognised · {list.length}</div>
            <div style={{ fontSize: 13, color: C.ink2, marginTop: 3, lineHeight: 1.5 }}>
              No label or order matches these codes. {admin
                ? "Check the parcel, then pick its courier — it is then counted under that courier."
                : "Keep them aside — an admin checks each one and files it under the right courier."}
            </div>
          </div>
          <Button onClick={onClose} className="os-btn" size="sm">Close</Button>
        </div>
        {error && <div style={{ padding: "8px 16px", color: C.bad, fontWeight: 600, fontSize: 13 }}>{error}</div>}
        {list.length === 0 ? (
          <div style={{ padding: 32, textAlign: "center", color: C.good, fontWeight: 600 }}>All filed.</div>
        ) : list.map((u) => (
          <div key={u.id} style={{ padding: "12px 16px", borderTop: `1px solid ${C.sunken}`, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, wordBreak: "break-all" }}>{u.code}</div>
              <div style={{ fontSize: 12, color: C.muted }}>{fmtTime(u.scanned_at)}{u.scan_count > 1 ? ` · scanned ${u.scan_count}×` : ""}</div>
            </div>
            {admin && (
              <>
                <Select value={pick[u.id] || ""} onChange={(e) => setPick((p) => ({ ...p, [u.id]: e.target.value }))} aria-label={`Courier for ${u.code}`} className="os-in"
 style={{ minHeight: 44 }}>
                  <option value="">Choose courier…</option>
                  {couriers.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
                <Button onClick={() => assign(u)} disabled={!pick[u.id] || busyId === u.id} className="os-btn"
 variant="primary">
                  {busyId === u.id ? "Saving…" : "Assign"}
                </Button>
              </>
            )}
          </div>
        ))}
      </Card>
    </div>
  );
}

function AlertBanner({ alerts, onOpen, compact }) {
  if (!alerts?.total) return null;
  if (compact) {
    return (
      <button onClick={onOpen} style={{ cursor: "pointer", background: C.badSoft, border: `1px solid ${C.badLine}`,
        borderRadius: R.md, padding: "7px 12px", color: C.bad, fontSize: 13, fontWeight: 600, display: "flex", justifyContent: "space-between" }}>
        <span>{alerts.total} order{alerts.total === 1 ? "" : "s"} not sent</span><span>Review →</span>
      </button>
    );
  }
  const parts = ALERT_GROUPS.filter((g) => alerts[g.key]?.count).map((g) => `${alerts[g.key].count} ${g.title.toLowerCase()}`);
  return (
    <button onClick={onOpen} style={{ textAlign: "left", cursor: "pointer", background: C.badSoft,
      border: `1px solid ${C.badLine}`, borderRadius: R.lg, padding: "10px 14px", color: C.bad, display: "flex", gap: 10, alignItems: "center" }}>
      <Icon name="alert" size={24} />
      <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{alerts.total} order{alerts.total === 1 ? "" : "s"} not sent: {parts.join(" · ")}</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>Review →</span>
    </button>
  );
}

// ── Shared layout pieces ──────────────────────────────────────────────────────

const TAB_TONE = { pending: C.brand, packed: C.good, shipped: "#15803D", returned: "#7C3AED", cancelled: C.bad, issues: "#B45309", all: C.ink2 };

/** Focus rings and reduced motion for the whole desk — keyboard and switch users can see where they are. */
export const DESK_CSS = `
  .os-btn:focus-visible, .os-in:focus-visible { outline: 3px solid #2563EB; outline-offset: 2px; }
  @media (prefers-reduced-motion: reduce) { .os-desk * { transition: none !important; } }
`;

/**
 * The status tabs. The big number IS the tab: one control that both reports the
 * count and switches the list, instead of a row of tiles repeating a row of tabs.
 */
export function StatTabs({ tabs, tab, onPick, counts, compact, tones = TAB_TONE, columns }) {
  return (
    <div role="tablist" aria-label="Orders by status"
      style={{ display: "grid", gridTemplateColumns: `repeat(${columns || tabs.length}, minmax(0, 1fr))`, gap: compact ? 6 : 8 }}>
      {tabs.map((f) => {
        const on = tab === f.key;
        const tone = tones[f.key] || C.ink2;
        return (
          <button key={f.key} role="tab" aria-selected={on} className="os-btn" onClick={() => onPick(f.key)}
            style={{ cursor: "pointer", minHeight: compact ? 64 : 74, padding: "8px 4px", borderRadius: R.lg,
              border: `2px solid ${on ? tone : C.line}`, background: on ? tone : C.surface, color: on ? C.onBrand : C.ink,
              display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3 }}>
            <span style={{ fontWeight: 700, fontSize: compact ? 24 : 24, lineHeight: 1 }}>{counts[f.key] ?? 0}</span>
            <span style={{ fontSize: compact ? 12 : 13, fontWeight: 600, color: on ? "rgba(255,255,255,.95)" : C.ink2 }}>{f.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** One line of progress: how much of the day has gone out, and what is left to pack. */
function DayProgress({ items, counts, pieces }) {
  const done = items.filter(wentOut).length;
  const total = done + counts.pending + counts.issues;
  const pct = total ? Math.min(100, (done / total) * 100) : 0;
  const left = counts.pending;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>
          <span style={{ fontSize: 24, color: C.ink }}>{done}</span>
          <span style={{ color: C.muted }}> of {total} packed</span>
          {pieces ? <span style={{ color: C.muted, fontWeight: 500, fontSize: 13 }}> · {pieces.packed}/{pieces.total} pcs</span> : null}
        </span>
        <span style={{ fontSize: 14, fontWeight: 600, color: left ? C.brand : C.good }}>
          {total === 0 ? "" : left ? `${left} left to pack` : "✓ All packed"}
        </span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Orders packed"
        style={{ height: 10, borderRadius: R.full, background: C.sunken, overflow: "hidden", marginTop: 8 }}>
        <div style={{ height: "100%", width: `${pct}%`, background: C.good, borderRadius: R.full }} />
      </div>
    </div>
  );
}

/** Pack / Dispatch — what a scan will do. Large enough to hit, and says what it means. */
function ModeSwitch({ mode, setMode, onChanged, showHelp }) {
  return (
    <div>
      <div role="radiogroup" aria-label="What a scan does" style={{ display: "flex", background: C.sunken, borderRadius: R.lg, padding: 4, gap: 4 }}>
        {MODES.map((m) => {
          const on = mode === m.key;
          return (
            <button key={m.key} role="radio" aria-checked={on} className="os-btn" onClick={() => { setMode(m.key); onChanged?.(); }}
              style={{ flex: 1, minHeight: 44, border: "none", borderRadius: R.md, padding: "8px 6px", fontSize: 14, fontWeight: 600, whiteSpace: "nowrap",
                cursor: "pointer", background: on ? C.surface : "transparent", color: on ? C.brand : C.ink2 }}>
              {m.key === "PACKED" ? "Pack" : "Dispatch"}
            </button>
          );
        })}
      </div>
      {showHelp && <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>Scans are {MODES.find((m) => m.key === mode).help}.</div>}
    </div>
  );
}

function Notice({ children }) { return <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>{children}</div>; }

// ── Phone: full screen, stable ────────────────────────────────────────────────

/**
 * The phone's notices as one row of small chips — each opens what it is about —
 * instead of a stack of banners pushing the work down the screen.
 */
function NoticeChips({ desk, alerts, onAlerts, onUnsent, onUnrec, onMovedBack }) {
  const unsent = desk.queue?.is_admin ? desk.queue?.earlier_unsent?.count || 0 : 0;
  const unrec = desk.queue?.unrecognised?.length || 0;
  const moved = desk.queue?.is_admin ? (desk.queue?.items || []).filter((i) => i.shifted_from).length : 0;
  const chips = [
    alerts?.total ? { key: "a", text: `⚠ ${alerts.total} not sent`, tone: C.bad, bg: C.badSoft, onClick: onAlerts } : null,
    unsent ? { key: "u", text: `↻ ${unsent} earlier unsent`, tone: C.warn, bg: C.warnSoft, onClick: onUnsent } : null,
    unrec ? { key: "r", text: `✕ ${unrec} not recognised`, tone: C.bad, bg: C.surface, onClick: onUnrec } : null,
    moved ? { key: "m", text: `↻ ${moved} moved in · undo`, tone: C.warn, bg: C.warnSoft, onClick: onMovedBack } : null,
  ].filter(Boolean);
  if (!chips.length) return null;
  return (
    <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }}>
      {chips.map((c) => (
        <button key={c.key} onClick={c.onClick} className="os-btn"
          style={{ flexShrink: 0, minHeight: 36, padding: "6px 12px", borderRadius: R.full, border: `1px solid ${c.tone}`, background: c.bg,
            color: c.tone, fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
          {c.text}
        </button>
      ))}
    </div>
  );
}

function MobilePack({ desk, platform, businesses, onScopeChanged, scopeTick, multi, setShow, switcher }) {
  const { queue, loading, mode, setMode, latest, busy, date, setDate, record } = desk;
  const [camera, setCamera] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [tab, setTab] = useState("pending");
  const [typed, setTyped] = useState("");
  const [courier, setCourier] = useState(null);
  const [alerts, reloadAlerts] = useScanAlerts(platform, scopeTick);
  const [showAlerts, setShowAlerts] = useState(false);
  const [showShift, setShowShift] = useState(false);
  const [showUnrec, setShowUnrec] = useState(false);

  const items = queue?.items || [];
  const sum = queue?.summary;
  const inCourier = courier ? items.filter((i) => courierKey(i.courier) === courierKey(courier)) : items;
  const counts = useMemo(() => summaryCounts(inCourier), [inCourier]);
  const allCounts = useMemo(() => summaryCounts(items), [items]);
  const shown = inCourier.filter(FILTERS.find((f) => f.key === tab).test);
  const sel = useAdminSelect(desk, shown);
  const progress = { done: items.filter(wentOut).length, total: items.filter((i) => wentOut(i) || bucketOf(i) === "pending").length,
    label: MODES.find((m) => m.key === mode).label };
  const listTab = PHONE_LIST_TABS.includes(tab);
  const tabs = FILTERS.filter((f) => f.key !== "all"
    && (f.key !== "issues" || allCounts.issues > 0 || tab === "issues")
    && (f.key !== "returned" || allCounts.returned > 0 || tab === "returned"));
  const TAB_INFO = {
    packed:    { label: "Packed", color: C.good, hint: "Packed (or handed to the courier) but the marketplace doesn't show it shipped yet." },
    shipped:   { label: "Shipped", color: C.good, hint: "The marketplace shows these as shipped." },
    returned:  { label: "Returned", color: C.brand, hint: "Went out and came back — the marketplace status starts with RTO." },
    cancelled: { label: "Cancelled", color: C.bad, hint: "Don't hand these over — keep them aside." },
  };
  const submitTyped = () => { if (typed.trim()) { record(typed); setTyped(""); } };
  const movedIn = items.filter((i) => i.shifted_from);
  const moveBackAll = async () => {
    if (!(await confirm(`Send ${movedIn.length} order${movedIn.length === 1 ? "" : "s"} back to the day they came from?`))) return;
    await desk.shiftOrders(movedIn, { undo: true });
    reloadAlerts();
  };

  // Lock the page behind the fixed screen so it can't scroll under it.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  return (
    <div className="os-desk" style={{
      position: "fixed", inset: 0, zIndex: 3000, background: C.subtle, display: "flex", flexDirection: "column",
      height: "100dvh", paddingTop: "env(safe-area-inset-top)",
    }}>
      <style>{DESK_CSS}</style>
      {camera && (
        <BarcodeScanner
          continuous
          title="Pack orders"
          hint={`${MODES.find((m) => m.key === mode).help} — keep scanning`}
          progress={progress}
          latest={latest}
          busy={busy}
          onDetected={(code) => record(code)}
          onClose={() => setCamera(false)}
 />
      )}
      <EarlierAskDialog desk={desk} />

      {/* Header — one row: menu, the day, the hand-over summary */}
      <div style={{ padding: "6px 10px", display: "flex", alignItems: "center", gap: 6, background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        {/* This desk covers the app's top bar, so it carries the menu itself. */}
        <button onClick={() => window.dispatchEvent(new Event("app:open-menu"))} aria-label="Menu — other tabs" className="os-btn"
          style={{ background: "none", border: "none", width: 44, height: 44, cursor: "pointer", lineHeight: 0, color: C.ink2, flexShrink: 0 }}>
          <Icon name="menu" />
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: C.ink, whiteSpace: "nowrap" }}>Pack orders</div>
          <Select value={date} onChange={(e) => setDate(e.target.value)} aria-label="Packing day" className="os-in"
 style={{ maxWidth: "100%" }}>
            {[...new Set([date, ...(queue?.dates || [])])].filter(Boolean).sort().reverse().map((d) => <option key={d} value={d}>{dayLabel(d, desk.currentDay)}</option>)}
          </Select>
        </div>
        <DeskBusinesses desk={businesses} onChanged={onScopeChanged} compact />
        <Button icon="printer" onClick={() => setShowSummary(true)} aria-label="Courier summary and print" className="os-btn"
 size="sm" style={{ minWidth: 44, flexShrink: 0 }}></Button>
      </div>
      {switcher && <div style={{ padding: "6px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>{switcher}</div>}
      {setShow && <div style={{ padding: "6px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}><ModeToggle mode="scanned" setMode={setShow} /></div>}
      {showSummary && (
        <div style={{ position: "fixed", inset: 0, zIndex: 3200, background: C.surface, overflowY: "auto",
          padding: "calc(12px + env(safe-area-inset-top)) 14px calc(16px + env(safe-area-inset-bottom))" }}>
          <Button icon="back" onClick={() => setShowSummary(false)} className="os-btn" style={{ marginBottom: 12 }}>Back to scanning</Button>
          <CourierSummary platform={platform} day={date} compact />
        </div>
      )}

      {/* The last scan — fixed under the header, so it never jumps while scanning */}
      <div style={{ padding: "8px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        <LatestPanel latest={latest} busy={busy} minHeight={76} idle="Scan a parcel — the result shows here." />
      </div>

      {/* Everything else scrolls as one */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ padding: "10px", display: "flex", flexDirection: "column", gap: 10 }}>
          {loading && !queue ? (
            <Loading />
          ) : (
            <>
              <DayNotice desk={desk} compact />
              <NoticeChips desk={desk} alerts={alerts} onAlerts={() => setShowAlerts(true)} onUnsent={() => setShowShift(true)}
                onUnrec={() => setShowUnrec(true)} onMovedBack={moveBackAll} />
              <HiddenNotDownloaded sum={sum} />
              <CourierSection desk={desk} items={items} sum={sum} active={courier} onPick={setCourier} compact />
              <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.lg, padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
                <DayProgress items={items} counts={allCounts} pieces={sum ? { packed: sum.pieces_packed ?? 0, total: sum.pieces ?? 0 } : null} />
                <StatTabs tabs={tabs} tab={tab} onPick={setTab} counts={counts} compact />
                {courier && (
                  <Button icon="truck" onClick={() => setCourier(null)} className="os-btn" variant="soft" size="sm" style={{ alignSelf: "flex-start" }}>
                    {courier} · show all couriers ✕
                  </Button>
                )}
              </div>
              {showUnrec && <UnrecognisedPanel desk={desk} onClose={() => setShowUnrec(false)} />}
              {showShift && <ShiftPanel desk={desk} onClose={(moved) => { setShowShift(false); if (moved) reloadAlerts(); }} />}
            </>
          )}
        </div>

        {showAlerts && alerts && (
          <div style={{ position: "fixed", inset: 0, zIndex: 3100, background: "rgba(0,0,0,.35)", padding: 12, overflowY: "auto" }}>
            <AlertsPanel alerts={alerts} onClose={() => setShowAlerts(false)} />
          </div>
        )}

        {sel.admin && listTab && <div style={{ padding: "0 10px 8px" }}><AdminBar sel={sel} shownCount={shown.length} compact /></div>}
        <div style={{ background: C.surface, borderTop: `1px solid ${C.line}` }}>
          {!listTab ? (
            <BucketCounts items={shown} {...(TAB_INFO[tab] || TAB_INFO.packed)} />
          ) : shown.length === 0 ? (
            <div style={{ textAlign: "center", padding: 36, color: C.muted, fontSize: 14 }}>
              {!items.length ? "No orders assigned for this day — upload the labels first." : tab === "pending" ? "Everything is packed. 🎉" : "Nothing here."}
            </div>
          ) : shown.map((i) => <ItemRow key={`${i.business_id}-${i.order_id}`} item={i} compact showBusiness={multi}
                admin={sel.admin} selecting={sel.selecting} selected={sel.isPicked(i)} onToggle={() => sel.toggle(i)} onSetStatus={(st) => sel.applyOne(i, st)}
                onMoveBack={async () => { await desk.shiftOrders([i], { undo: true }); reloadAlerts(); }}
                maxDay={desk.currentDay} onMoveTo={async (d) => { await desk.shiftOrders([i], { toDay: d }); reloadAlerts(); }} />)}
        </div>
      </div>

      {/* Bottom bar — in thumb reach: the big action, then the mode and a typed fallback */}
      <div style={{ flexShrink: 0, padding: "8px 10px calc(8px + env(safe-area-inset-bottom))", borderTop: `1px solid ${C.line}`, background: C.surface, display: "flex", flexDirection: "column", gap: 8 }}>
        <Button onClick={() => setCamera(true)} className="os-btn"
 variant="primary" size="lg" block>
          <Icon name="scan" size={24} style={{ verticalAlign: "-7px" }} />&nbsp;Scan parcel
        </Button>
        <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
          <div style={{ width: 196, flexShrink: 0 }}><ModeSwitch mode={mode} setMode={setMode} /></div>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Type AWB / order no" aria-label="Type an AWB or order number"
            onKeyDown={(e) => { if (e.key === "Enter") submitTyped(); }} enterKeyHint="go"
            autoComplete="off" className="os-in" style={{ ...S.inp, flex: 1, fontFamily: MONO, minWidth: 0, minHeight: 48, fontSize: 16 }} />
        </div>
      </div>
    </div>
  );
}

// ── Desktop ───────────────────────────────────────────────────────────────────

/** The scan record: every scan ever made, with Meesho's status beside our own. */
function ScanRecord({ platform, multi }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [ship, setShip] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const PAGE = 40;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ page, page_size: PAGE });
      if (q.trim()) p.set("q", q.trim());
      if (ship === "UNMATCHED") p.set("matched", "no");
      else if (ship) p.set("ship", ship);
      if (platform) p.set("platform", platform);
      const res = await fetch(`${API}/order-scan/?${p}`);
      const data = await res.json();
      setRows(data.results || []); setTotal(data.total ?? 0); setStats(data.stats || null);
    } finally { setLoading(false); }
  }, [page, q, ship, platform]);
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { setPage(1); }, [q, ship]);

  const recheck = async () => {
    setBusy(true);
    try {
      const d = await fetch(`${API}/order-scan/refresh-ship/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.json());
      setNote(`Checked ${d.checked} · ${d.changed} status change(s)${d.relinked ? ` · ${d.relinked} unrecognised scan(s) now matched an order` : ""}`);
      await load();
    } finally { setBusy(false); }
  };
  const setStatus = async (id, status) => {
    await fetch(`${API}/order-scan/${id}/`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    load();
  };
  const remove = async (id) => {
    if (!(await confirm("Remove this scan from the record? The order itself is not touched."))) return;
    await fetch(`${API}/order-scan/${id}/`, { method: "DELETE" });
    load();
  };

  const SHIPS = [["", "All"], ["PROBLEM", "Cancelled / not shipped"], ["SHIPPED", "Shipped"], ["NOT_SHIPPED", "Not shipped yet"], ["RETURNED", "Returned (RTO)"], ["CANCELLED", "Cancelled"], ["UNKNOWN", "No status"], ["UNMATCHED", "Not recognised"]];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {stats && (
        <StatGrid>
          <Stat label="Scanned in total" value={stats.total} />
          <Stat label="Packed" value={stats.packed + stats.dispatched} tone="good" />
          <Stat label="Shipped (marketplace)" value={stats.ship_shipped} tone="good" />
          <Stat label="Not recognised" value={stats.unrecognised} onClick={() => setShip("UNMATCHED")} active={ship === "UNMATCHED"} tone="warn" />
          <Stat label="Not shipped yet" value={stats.ship_not_shipped} tone="warn" />
          <Stat label="Returned (RTO)" value={stats.ship_returned} />
          <Stat label="Cancelled" value={stats.ship_cancelled} tone="bad" />
          <Stat label="On hold / problem" value={stats.needs_attention} tone="bad" />
        </StatGrid>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order / AWB / SKU…" style={{ maxWidth: 280 }} />
        {SHIPS.map(([k, l]) => (
          <button key={k} onClick={() => setShip(k)}
            style={{ padding: "6px 12px", borderRadius: R.full, fontSize: 12, fontWeight: 600, cursor: "pointer",
              border: `1px solid ${ship === k ? C.brand : C.line}`, background: ship === k ? C.brand : C.surface, color: ship === k ? C.onBrand : C.ink2 }}>{l}</button>
        ))}
        <Button onClick={recheck} disabled={busy} size="sm" style={{ marginLeft: "auto" }}>
          <Icon name="refresh" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Re-check with uploaded sheets
        </Button>
      </div>
      {note && <div style={{ fontSize: 13, color: C.good, fontWeight: 600 }}>{note}</div>}
      <Card pad={false}>
        {loading && !rows.length ? (
          <Loading />
        ) : (
          <Table>
            <thead><tr>{["Scanned", "Order", "Item", "Our status", "Marketplace says", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {rows.length === 0 && <tr><Td colSpan={6} muted style={{ textAlign: "center" }}>Nothing scanned yet.</Td></tr>}
              {rows.map((r, idx) => {
                const ship = SHIP_META[r.ship_status] || SHIP_META.UNKNOWN;
                return (
                  <tr key={r.id}>
                    <Td nowrap muted>{fmtTime(r.last_scanned_at)}{r.scan_count > 1 ? ` · ${r.scan_count}×` : ""}</Td>
                    <td style={{ fontFamily: MONO }}>{r.sub_order_no}
                      <div style={{ color: C.faint, fontSize: 11 }}>{[multi && r.business_name, r.awb_number, r.courier_name].filter(Boolean).join(" · ")}</div>
                      {r.matched_from === "NONE" && <Badge tone="warn">Not recognised</Badge>}</td>
                    <td><span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13 }}>{r.sku || "—"}</span> <span style={{ color: C.brand, fontWeight: 600 }}>×{r.qty}</span></td>
                    <td>
                      <Select value={r.status} onChange={(e) => setStatus(r.id, e.target.value)} size="sm">
                        {Object.entries(STATE_META).filter(([k]) => k !== "PENDING").map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
                      </Select>
                    </td>
                    <td><Badge tone={ship.tone}>{ship.label}</Badge>{r.ship_status_raw && <div style={{ fontSize: 11, color: C.faint, marginTop: 2 }}>{r.ship_status_raw}</div>}</td>
                    <td><button onClick={() => remove(r.id)} title="Remove scan" style={{ background: "none", border: "none", cursor: "pointer", color: C.faint }}><Icon name="trash" size={20} /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {total > PAGE && (
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 16px", borderTop: `1px solid ${C.sunken}` }}>
            <span style={{ fontSize: 12, color: C.faint }}>{(page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}</span>
            <div style={{ display: "flex", gap: 6 }}>
              <Button icon="back" onClick={() => setPage((p) => p - 1)} disabled={page === 1} size="sm">Prev</Button>
              <Button iconRight="next" onClick={() => setPage((p) => p + 1)} disabled={page * PAGE >= total} size="sm">Next</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function DesktopPack({ desk, platform, setPlatform, businesses, onScopeChanged, scopeTick, multi, setShow, switcher }) {
  const { queue, loading, mode, setMode, latest, busy, date, setDate, record, reload } = desk;
  const [view, setView] = useState("queue");          // queue | record | summary
  const [tab, setTab] = useState("pending");
  const [scan, setScan] = useState("");
  const [courier, setCourier] = useState(null);
  const [alerts, reloadAlerts] = useScanAlerts(platform, scopeTick);
  const [showAlerts, setShowAlerts] = useState(false);
  const [showShift, setShowShift] = useState(false);
  const [showUnrec, setShowUnrec] = useState(false);
  const input = useRef(null);
  const refocus = useCallback(() => setTimeout(() => input.current?.focus(), 0), []);
  useEffect(() => { if (view === "queue") refocus(); }, [view, refocus]);

  const items = queue?.items || [];
  const sum = queue?.summary;
  const inCourier = courier ? items.filter((i) => courierKey(i.courier) === courierKey(courier)) : items;
  const counts = useMemo(() => summaryCounts(inCourier), [inCourier]);
  const allCounts = useMemo(() => summaryCounts(items), [items]);
  const shown = inCourier.filter(FILTERS.find((f) => f.key === tab).test);
  const sel = useAdminSelect(desk, shown);
  const tabs = FILTERS.filter((f) => (f.key !== "issues" || allCounts.issues > 0 || tab === "issues")
    && (f.key !== "returned" || allCounts.returned > 0 || tab === "returned"));

  const submit = async () => {
    const code = scan.trim();
    if (!code) return;
    setScan("");                       // cleared as soon as it is read — ready for the next parcel
    await record(code);
    refocus();
  };

  return (
    <div className="os-desk" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <style>{DESK_CSS}</style>
      {switcher}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>{platform === "flipkart" ? "Flipkart scan" : "Meesho scan"}</h1>
          <p style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>
            {platform === "flipkart" ? "Scan each Flipkart parcel to mark it packed and tick it off the day's list — with RTD on scan, a product's orders are marked Ready to Dispatch once all of them are packed (see Ready to dispatch)."
              : "Linking to Meesho is off: each scan only marks the parcel packed here and ticks it off the day's list."}
          </p>
          {setShow && <div style={{ marginTop: 8 }}><ModeToggle mode="scanned" setMode={setShow} /></div>}
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <DeskBusinesses desk={businesses} onChanged={onScopeChanged} />
          <Select value={date} onChange={(e) => setDate(e.target.value)} aria-label="Packing day" className="os-in">
            {[...new Set([date, ...(queue?.dates || [])])].filter(Boolean).sort().reverse().map((d) => <option key={d} value={d}>{dayLabel(d, desk.currentDay)}</option>)}
          </Select>
          <div role="tablist" aria-label="Screen" style={{ display: "flex", background: C.sunken, borderRadius: R.md, padding: 3 }}>
            {["queue", "record", "summary"].map((v) => (
              <button key={v} role="tab" aria-selected={view === v} className="os-btn" onClick={() => setView(v)}
                style={{ border: "none", borderRadius: R.md, padding: "8px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                  background: view === v ? C.surface : "transparent", color: view === v ? C.brand : C.ink2 }}>
                {v === "queue" ? "Today's list" : v === "record" ? "Scan record" : "🖨 Courier summary"}
              </button>
            ))}
          </div>
        </div>
      </div>

      {view === "summary" ? <CourierSummary key={scopeTick} platform={platform} day={date} /> :
       view === "record" ? <ScanRecord key={scopeTick} platform={platform} multi={multi} /> : (
        <>
          <Notice>
            <DayNotice desk={desk} />
            <EarlierAskDialog desk={desk} />
            <MovedInBar desk={desk} onDone={reloadAlerts} />
            <AlertBanner alerts={alerts} onOpen={() => { setShowAlerts((v) => !v); reloadAlerts(); }} />
            <UnsentBanner desk={desk} onOpen={() => setShowShift(true)} />
          </Notice>
          {showShift && <ShiftPanel desk={desk} onClose={(moved) => { setShowShift(false); if (moved) reloadAlerts(); }} />}
          {showUnrec && <UnrecognisedPanel desk={desk} onClose={() => setShowUnrec(false)} />}
          {showAlerts && alerts && <AlertsPanel alerts={alerts} onClose={() => setShowAlerts(false)} />}

          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(360px, 420px)", gap: 20, alignItems: "start" }}>
            {/* Left: where every courier stands, then the list */}
            <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
              <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <HiddenNotDownloaded sum={sum} />
                <CourierSection desk={desk} items={items} sum={sum} active={courier} onPick={(c) => { setCourier(c); setTab(c ? "packed" : tab); refocus(); }} />
                <DayProgress items={items} counts={allCounts} pieces={sum ? { packed: sum.pieces_packed ?? 0, total: sum.pieces ?? 0 } : null} />
              </Card>

              <Card pad={false}>
                <div style={{ padding: 14, borderBottom: `1px solid ${C.sunken}`, display: "flex", flexDirection: "column", gap: 10 }}>
                  <StatTabs tabs={tabs} tab={tab} onPick={(k) => { setTab(k); refocus(); }} counts={counts} />
                  <div style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 32 }}>
                    {courier
                      ? <Button icon="truck" onClick={() => setCourier(null)} className="os-btn" variant="soft" size="sm">{courier} · show all couriers ✕</Button>
                      : <span style={{ fontSize: 13, color: C.muted }}>Showing {shown.length} order{shown.length === 1 ? "" : "s"} · all couriers</span>}
                    <UnrecognisedChip desk={desk} onOpen={() => setShowUnrec(true)} />
                    <Button onClick={() => { reload(); refocus(); }} className="os-btn" size="sm" style={{ marginLeft: "auto" }}>
                      <Icon name="refresh" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Refresh
                    </Button>
                  </div>
                </div>
                {sel.admin && <div style={{ padding: "10px 16px", borderBottom: `1px solid ${C.sunken}` }}><AdminBar sel={sel} shownCount={shown.length} /></div>}
                {loading && !queue ? (
                  <Loading />
                ) : shown.length === 0 ? (
                  <div style={{ textAlign: "center", padding: 44, color: C.muted, fontSize: 14 }}>
                    {!items.length ? "No orders assigned for this day — upload the labels first." : tab === "pending" ? "Everything is packed. 🎉" : "Nothing here."}
                  </div>
                ) : shown.map((i) => <ItemRow key={`${i.business_id}-${i.order_id}`} item={i} showBusiness={multi}
                      admin={sel.admin} selecting={sel.selecting} selected={sel.isPicked(i)} onToggle={() => sel.toggle(i)} onSetStatus={(st) => sel.applyOne(i, st)}
                  onMoveBack={async () => { await desk.shiftOrders([i], { undo: true }); reloadAlerts(); }}
                  maxDay={desk.currentDay} onMoveTo={async (d) => { await desk.shiftOrders([i], { toDay: d }); reloadAlerts(); }} />)}
              </Card>
            </div>

            {/* Right: the scan desk — always in view */}
            <div style={{ position: "sticky", top: 12 }}>
              <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Scan a parcel</div>
                <ModeSwitch mode={mode} setMode={setMode} onChanged={refocus} showHelp />
                <div style={{ position: "relative" }}>
                  <Icon name="scan" size={24} style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: C.brand }} />
                  <input
                    ref={input}
                    value={scan}
                    onChange={(e) => setScan(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
                    onBlur={(e) => { if (view === "queue" && !e.relatedTarget) refocus(); }}
                    placeholder="Scan or type AWB / order no…"
                    aria-label="Scan or type an AWB or order number"
                    autoComplete="off" spellCheck={false} className="os-in"
                    style={{ ...S.inp, width: "100%", boxSizing: "border-box", fontSize: 20, fontFamily: MONO, fontWeight: 600,
                      padding: "16px 16px 16px 52px", background: C.brandSoft, borderColor: C.brandLine }}
 />
                </div>
                <LatestPanel latest={latest} busy={busy} minHeight={150} />
              </Card>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// ── Tab ───────────────────────────────────────────────────────────────────────
function useStored(key, initial) {
  const [v, setV] = useState(() => {
    try { const s = localStorage.getItem(key); return s == null ? initial : JSON.parse(s); } catch { return initial; }
  });
  const set = (next) => { setV(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* not kept */ } };
  return [v, set];
}

/**
 * Meesho scan | Flipkart scan, and — on Meesho — "Link on Meesho" (on unless
 * turned off): each scan links the parcel's packet on Meesho and marks it packed
 * here; off, a scan only marks it packed here, as Order Scan always did.
 */
function ScanSwitch({ platform, setPlatform, link, setLink, fkView, setFkView }) {
  const opt = (key, label, color) => {
    const on = platform === key;
    return (
      <button key={key} role="tab" aria-selected={on} onClick={() => setPlatform(key)} className="os-btn"
        style={{ border: "none", borderRadius: R.md, padding: "8px 16px", minHeight: 40, fontSize: 14, fontWeight: 600,
          cursor: "pointer", whiteSpace: "nowrap", background: on ? color : "transparent", color: on ? C.onBrand : C.ink2 }}>{label}</button>
    );
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
      <div role="tablist" aria-label="Marketplace" style={{ display: "flex", gap: 3, background: C.sunken, borderRadius: R.md, padding: 3 }}>
        {opt("meesho", "Meesho scan", "#9F2089")}
        {opt("flipkart", "Flipkart scan", "#2874F0")}
      </div>
      {platform === "flipkart" && setFkView && (
        <div role="tablist" aria-label="Flipkart" style={{ display: "flex", gap: 3, background: C.sunken, borderRadius: R.md, padding: 3 }}>
          {[["scan", "📦 Scan"], ["rtd", "🚚 Ready to dispatch"]].map(([k, l]) => (
            <button key={k} role="tab" aria-selected={fkView === k} onClick={() => setFkView(k)} className="os-btn"
              style={{ border: "none", borderRadius: R.md, padding: "8px 14px", minHeight: 40, fontSize: 13, fontWeight: 600, cursor: "pointer",
                whiteSpace: "nowrap", background: fkView === k ? C.surface : "transparent", color: fkView === k ? C.flipkart : C.ink2 }}>{l}</button>
          ))}
        </div>
      )}
      {platform === "meesho" && (
        <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", userSelect: "none", padding: "6px 12px",
          borderRadius: R.md, border: `1px solid ${link ? C.meesho : C.line}`, background: link ? C.brandSoft : C.surface }}>
          <span role="switch" aria-checked={link} tabIndex={0}
            onKeyDown={(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); setLink(!link); } }}
            onClick={(e) => { e.preventDefault(); setLink(!link); }}
            style={{ width: 38, height: 22, borderRadius: R.md, background: link ? C.meesho : C.lineStrong, position: "relative", flexShrink: 0 }}>
            <span style={{ position: "absolute", top: 3, left: link ? 19 : 3, width: 16, height: 16, borderRadius: R.md, background: C.surface,
              boxShadow: SHADOW.pop }} />
          </span>
          <span onClick={(e) => { e.preventDefault(); setLink(!link); }} style={{ fontSize: 13, fontWeight: 600, color: link ? C.brand : C.ink2 }}>
            Link on Meesho
            <span style={{ display: "block", fontSize: 11, fontWeight: 500, color: C.muted }}>
              {link ? "Scan AWB + packet: linked on Meesho and packed here" : "Off — a scan only marks it packed here"}
            </span>
          </span>
        </label>
      )}
    </div>
  );
}

export function OrderScanTab() {
  const [platform, setPlatformState] = useStored("scan-platform", "meesho");
  const [link, setLink] = useStored("scan-link-meesho", true);
  const [fkView, setFkView] = useStored("scan-flipkart-view", "scan");
  const setPlatform = (p) => setPlatformState(p === "flipkart" ? "flipkart" : "meesho");
  const switcher = <ScanSwitch platform={platform} setPlatform={setPlatform} link={link} setLink={setLink} fkView={fkView} setFkView={setFkView} />;
  if (platform === "flipkart" && fkView === "rtd") {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 1200 }}>
        {switcher}
        <React.Suspense fallback={<Loading />}>
          <FlipkartRtdBoard />
        </React.Suspense>
      </div>
    );
  }
  if (platform === "meesho" && link) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 1440 }}>
        {switcher}
        <React.Suspense fallback={<Loading />}>
          <MeeshoLinkingTab />
        </React.Suspense>
      </div>
    );
  }
  return <ScanDesk key={platform} platform={platform} setPlatform={setPlatform} switcher={switcher} />;
}

// The packing desk for one marketplace: scan marks packed (or dispatched) here.
function ScanDesk({ platform, setPlatform, switcher }) {
  const isMobile = useIsMobile();
  const desk = useScanDesk(platform);
  const businesses = useDeskBusinesses();
  // Bumped when the combined businesses change, so everything re-reads.
  const [scopeTick, setScopeTick] = useState(0);
  const onScopeChanged = () => { setScopeTick((t) => t + 1); desk.reload(); };
  // Scanned (the day's desk) or Linked (parcels linked to a packet, by where they are on Meesho now).
  const [show, setShowState] = useState(() => { try { const v = localStorage.getItem("order-scan-show"); return v === "linked" ? "unshipped" : v || "scanned"; } catch { return "scanned"; } });
  const setShow = (m) => { setShowState(m); try { localStorage.setItem("order-scan-show", m); } catch { /* fine */ } };
  // Unshipped (scanned, not picked up yet) is Meesho's: Flipkart's desk is the day's list.
  const props = { desk, platform, setPlatform, businesses, onScopeChanged, scopeTick, switcher,
    setShow: platform === "meesho" ? setShow : null,
    multi: (businesses.info?.selected?.length || 0) > 1 };
  if (platform === "meesho" && (show === "unshipped" || show === "linked")) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {switcher}
        <UnshippedOrders isMobile={isMobile} setMode={setShow} businesses={businesses} onScopeChanged={onScopeChanged} />
      </div>
    );
  }
  return isMobile ? <MobilePack {...props} /> : <DesktopPack {...props} />;
}

/** Scanned (the day's packing desk) or Unshipped (every Meesho parcel scanned and not shipped yet). */
function ModeToggle({ mode, setMode }) {
  const opt = (key, label) => (
    <button key={key} role="tab" aria-selected={mode === key} onClick={() => setMode(key)} className="os-btn"
      style={{ flex: 1, border: "none", borderRadius: R.md, padding: "8px 14px", minHeight: 38, fontSize: 13, fontWeight: 600, cursor: "pointer",
        background: mode === key ? C.surface : "transparent", color: mode === key ? C.brand : C.ink2,
        whiteSpace: "nowrap" }}>{label}</button>
  );
  return (
    <div role="tablist" aria-label="Show" style={{ display: "flex", background: C.sunken, borderRadius: R.md, padding: 3, maxWidth: 420 }}>
      {opt("scanned", "📦 Scanned")}
      {opt("unshipped", "🚚 Unshipped")}
    </div>
  );
}

const UNSHIPPED_TABS = [
  { key: "unshipped", label: "Unshipped", tone: C.brand },
  { key: "gone", label: "Shipped · gone", tone: C.good },
  { key: "cancelled", label: "Cancelled after packing", tone: C.bad },
];
const ago = (iso) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/**
 * Every Meesho parcel scanned or linked at the desk that Meesho hasn't shipped
 * yet — across days, oldest first. The server settles each scan against what
 * the Meesho sync last read (Shipped / Cancelled lists, the orders table) on
 * every read and after every sync, so a parcel leaves this list as soon as
 * Meesho shows it shipped. Read again every 15 seconds.
 */
function UnshippedOrders({ isMobile, setMode, businesses, onScopeChanged }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("unshipped");
  const [courier, setCourier] = useState("");
  const [q, setQ] = useState("");
  const [checking, setChecking] = useState(false);
  const [readAt, setReadAt] = useState(null);
  const load = useCallback(async () => {
    const res = await fetch(`${API}/order-scan/unshipped/`).catch(() => null);
    if (res?.ok) { setData(await res.json()); setReadAt(new Date()); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 15000);
    return () => clearInterval(t);
  }, [load]);
  // Ask the sync to read Meesho's lists now, then read this again as it lands.
  const checkNow = async () => {
    setChecking(true);
    await fetch(`${API}/meesho-orders/linking/check/`, { method: "POST" }).catch(() => null);
    for (let i = 0; i < 20; i++) {
      await new Promise((ok) => setTimeout(ok, 3000));
      const st = await fetch(`${API}/order-scan/unshipped/`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (st) { setData(st); setReadAt(new Date()); if (!st.syncing) break; }
    }
    setChecking(false);
  };

  const needle = q.trim().toLowerCase();
  const rows = (data?.rows || []).filter((r) => r.state === tab && (!courier || r.courier === courier)
    && (!needle || [r.sku, r.awb, r.packet_id, r.sub_order_no].some((v) => String(v || "").toLowerCase().includes(needle))));
  const sum = data?.summary || {};
  const stale = !readAt || Date.now() - readAt.getTime() > 45000;

  const body = (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, padding: isMobile ? 10 : 0 }}>
      {!data ? <Loading /> : (
        <>
          <Card style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 220px", minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.muted }}>Scanned, not shipped yet</div>
              <div style={{ fontWeight: 700, fontSize: isMobile ? 38 : 46, color: C.ink, lineHeight: 1.05 }}>{sum.unshipped}</div>
              <div style={{ fontSize: 13, color: C.ink2, marginTop: 2 }}>
                {sum.ready_to_ship} in Meesho's Ready to ship · {sum.not_on_lists} not on its lists yet
                {sum.old ? <b style={{ color: C.bad }}> · {sum.old} waiting since an earlier day</b> : null}
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: isMobile ? "flex-start" : "flex-end" }}>
              <span style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 12, fontWeight: 600, color: stale ? C.faint : C.good }}>
                <span aria-hidden style={{ width: 8, height: 8, borderRadius: R.full, background: stale ? C.lineStrong : C.good }} />{stale ? "Reconnecting" : "Live"}
              </span>
              <span style={{ fontSize: 12, color: C.muted }}>Meesho's lists read {ago(data.checked_at)}{data.syncing ? " · reading now…" : ""}</span>
              <Button icon="refresh" onClick={checkNow} disabled={checking} className="os-btn" size="sm">
                {checking ? "Checking with Meesho…" : "Check with Meesho now"}</Button>
            </div>
          </Card>
          <div role="tablist" aria-label="Show" style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            {UNSHIPPED_TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)} className="os-btn"
                style={{ textAlign: "left", cursor: "pointer", borderRadius: R.lg, padding: "10px 12px", minWidth: 0,
                  border: `2px solid ${tab === t.key ? t.tone : C.line}`, background: tab === t.key ? C.surface : C.subtle }}>
                <div style={{ fontWeight: 700, fontSize: isMobile ? 24 : 24, color: C.ink, lineHeight: 1 }}>{sum[t.key] || 0}</div>
                <div style={{ fontSize: 12, fontWeight: 600, color: t.tone, marginTop: 4 }}>{t.label}</div>
              </button>
            ))}
          </div>
          {data.by_courier.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <Button onClick={() => setCourier("")} className="os-btn" variant={courier ? "secondary" : "soft"} size="sm">All couriers</Button>
              {data.by_courier.map((c) => {
                const t = courierTone(c.courier);
                return (
                  <button key={c.courier} onClick={() => setCourier(courier === c.courier ? "" : c.courier)} className="os-btn"
                    style={{ minHeight: 34, borderRadius: R.full, padding: "4px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                      border: `1px solid ${courier === c.courier ? t.solid : t.border}`, background: courier === c.courier ? t.bg : C.surface, color: t.fg }}>
                    {c.courier} · {c[tab]}
                  </button>
                );
              })}
            </div>
          )}
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, AWB, packet, sub-order…" aria-label="Search" className="os-in"
            style={{ ...S.inp, minHeight: 42 }} />
          <Card pad={false}>
            {rows.length === 0 ? <div style={{ padding: 24, textAlign: "center", color: C.muted, fontSize: 13 }}>
              {tab === "unshipped" ? "✓ Every scanned parcel has shipped." : tab === "gone" ? `Nothing shipped in the last ${data.gone_hours} hours.` : "Nothing cancelled after packing."}</div>
              : rows.map((r) => {
                const t = courierTone(r.courier);
                return (
                  <div key={r.id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 12px", borderBottom: `1px solid ${C.sunken}` }}>
                    <Photo url={r.image_url} fallback={r.image_fallback_url} size={44} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-all" }}>
                        {r.sku || r.sub_order_no || "—"}{r.size ? <span style={{ fontWeight: 600, color: C.muted, fontSize: 12 }}> · {r.size}</span> : null}
                        {r.qty > 1 && <span style={{ marginLeft: 6, color: C.onBrand, background: C.bad, borderRadius: R.sm, padding: "0 6px" }}>×{r.qty}</span>}
                      </div>
                      <div style={{ fontSize: 12, color: C.ink2, marginTop: 2, wordBreak: "break-all" }}>
                        <span style={{ fontWeight: 600, color: t.fg, background: t.bg, border: `1px solid ${t.border}`, borderRadius: R.sm, padding: "0 6px", marginRight: 6 }}>{r.courier}</span>
                        {[r.awb, r.packet_id, r.business_name].filter(Boolean).join(" · ")}
                      </div>
                      <div style={{ fontSize: 12, color: C.faint }}>
                        scanned {r.scan_day ? fmtDay(String(r.scan_day)) : ""} {fmtTime(r.scanned_at)}
                        {r.state !== "unshipped" && r.ship_status_raw ? ` · ${r.ship_status_raw}` : ""}
                      </div>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-end", flexShrink: 0 }}>
                      {r.state === "unshipped" && (r.on_meesho === "ready_to_ship" ? <Badge tone="warn">Ready to ship</Badge> : <Badge>Not on Meesho's lists</Badge>)}
                      {r.state === "gone" && <Badge tone="good">Shipped</Badge>}
                      {r.state === "cancelled" && <Badge tone="bad">Cancelled</Badge>}
                      {r.state === "unshipped" && r.age_days > 0 && <span style={{ fontSize: 12, fontWeight: 600, color: C.bad }}>{r.age_days} day{r.age_days === 1 ? "" : "s"} waiting</span>}
                    </div>
                  </div>
                );
              })}
          </Card>
          <div style={{ fontSize: 12, color: C.faint }}>Meesho parcels scanned in the last {data.days} days. A parcel leaves this list once Meesho shows it shipped; shipped ones stay under “Shipped · gone” for {data.gone_hours} hours.</div>
        </>
      )}
    </div>
  );

  if (!isMobile) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>Order scan · unshipped</h1>
            <p style={{ fontSize: 13, color: C.muted, marginTop: 3 }}>Every Meesho parcel scanned at the desk that hasn't shipped yet — gone as soon as Meesho ships it.</p>
            <div style={{ marginTop: 8 }}><ModeToggle mode="unshipped" setMode={setMode} /></div>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <DeskBusinesses desk={businesses} onChanged={() => { onScopeChanged(); load(); }} />
            <Button icon="refresh" onClick={load} className="os-btn" size="sm">Refresh</Button>
          </div>
        </div>
        {body}
      </div>
    );
  }
  return (
    <div className="os-desk" style={{ position: "fixed", inset: 0, zIndex: 3000, background: C.subtle, display: "flex", flexDirection: "column", height: "100dvh", paddingTop: "env(safe-area-inset-top)" }}>
      <style>{DESK_CSS}</style>
      <div style={{ padding: "6px 10px", display: "flex", alignItems: "center", gap: 6, background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        <button onClick={() => window.dispatchEvent(new Event("app:open-menu"))} aria-label="Menu — other tabs" className="os-btn"
          style={{ background: "none", border: "none", width: 44, height: 44, cursor: "pointer", lineHeight: 0, color: C.ink2, flexShrink: 0 }}>
          <Icon name="menu" />
        </button>
        <div style={{ flex: 1, fontSize: 16, fontWeight: 700, color: C.ink }}>Unshipped parcels</div>
        <DeskBusinesses desk={businesses} onChanged={() => { onScopeChanged(); load(); }} compact />
        <Button icon="refresh" onClick={load} aria-label="Refresh" className="os-btn" size="sm" style={{ minWidth: 44 }}></Button>
      </div>
      <div style={{ padding: "6px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}><ModeToggle mode="unshipped" setMode={setMode} /></div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", paddingBottom: "env(safe-area-inset-bottom)" }}>{body}</div>
    </div>
  );
}
