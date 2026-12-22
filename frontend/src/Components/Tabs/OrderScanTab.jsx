import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Alert, Badge, Button, Card, Chip, Code, Columns, Count, EmptyState, FilterChips, IconButton, Input, Loading, Modal, PageHeader,
  Pagination, SearchInput, Segmented, Select, SelectionBar, Stack, Stat, StatGrid, Switch, Tabs, Toolbar, Waiting, ago, confirm, toast,
  useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import { PlatformToggle } from "../shared/Platform";
import {
  CourierCards, Courier, DayPicker, DeskBusinesses, DeskCard, DeskProgress, DeskSplit, LiveDot, Parcel, ParcelGrid, PhoneDesk, ScanBox, ScanResult,
  cleanCourier, fmtDay, fmtTime, useDeskBusinesses,
} from "../shared/ScanDesk";
import { CourierSummary } from "./CourierSummary";
// Loaded when opened: Flipkart's "Ready to dispatch", and Meesho scan with linking on.
const FlipkartRtdBoard = React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m.FlipkartRtdBoard })));
const MeeshoLinkingTab = React.lazy(() => import("./MeeshoLinkingTab").then((m) => ({ default: m.MeeshoLinkingTab })));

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
  SHIPPED:     { label: "Shipped",         tone: "good" },
  NOT_SHIPPED: { label: "Not shipped yet", tone: "warn" },
  CANCELLED:   { label: "Cancelled",       tone: "bad" },
  UNKNOWN:     { label: "No status yet",   tone: "neutral" },
  RETURNED:    { label: "Returned (RTO)",  tone: "brand" },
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
function dayLabel(iso, current) {
  if (!iso) return "";
  if (iso === current) return `Today, ${fmtDay(iso)} (from 1 pm)`;
  const prev = new Date(`${current}T00:00:00`); prev.setDate(prev.getDate() - 1);
  const p = (n) => String(n).padStart(2, "0");
  const prevIso = `${prev.getFullYear()}-${p(prev.getMonth() + 1)}-${p(prev.getDate())}`;
  return iso === prevIso ? `Previous day, ${fmtDay(iso)}` : fmtDay(iso);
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
      const where = [item?.courier || row.courier_name, item?.customer_city || row.customer_city].filter(Boolean).join(", ");
      if (where) lines.push(where);

      let kind = "ok";
      let title = mode === "DISPATCHED" ? "Dispatched" : "Packed";
      if (ship === "CANCELLED") {
        kind = "err"; title = "Cancelled. Do not ship.";
        lines.push("Meesho shows this order as cancelled.");
        navigator.vibrate?.([120, 80, 120]);
      } else if (row.matched_from === "NONE") {
        kind = "err"; title = "Not recognised. Check with an admin.";
        if (!what) lines.unshift(code);
        lines.push("No label or order matches this code. Set this parcel aside. An admin checks it and files it under the right courier.");
        navigator.vibrate?.([120, 80, 120]);
      } else if (!item) {
        kind = "warn"; title = `${title}, but not in this day's list`;
      } else if (data.already_scanned) {
        kind = "warn"; title = `Already scanned ${row.scan_count}×`;
      } else if (mode === "DISPATCHED" && ship === "NOT_SHIPPED") {
        kind = "warn"; title = "Dispatched, but Meesho doesn't show it as shipped";
        lines.push("The panel still lists it as ready to ship.");
      }
      if (data.earlier_day) {
        lines.push(`From ${fmtDay(data.earlier_day.day)}'s list, not today's.`);
        if (kind === "ok") { kind = "warn"; title = `${title}, an earlier day's order`; }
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
    if (d.error) { toast(d.error, "bad"); return; }
    {
      const n = d.updated + d.created + d.reset;
      setNote(`${n} order${n === 1 ? "" : "s"} set to ${STATE_META[status]?.label || status}${d.not_found ? `, ${d.not_found} not found` : ""}`);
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

const ALERT_GROUPS = [
  { key: "not_packed", title: "Labels never scanned", help: "Labels from earlier days nobody has scanned at the desk, and not cancelled or shipped." },
  { key: "not_dispatched", title: "Packed, not marked dispatched", help: "Scanned over a day ago but never marked as handed to the courier." },
  { key: "not_shipped", title: "Sent, but marketplace says not shipped", help: "Packed or dispatched over a day ago, yet the latest sheet still shows it as not shipped. Its status wasn't updated." },
  { key: "unrecognised", title: "Scanned but no order found", help: "Codes scanned this week that match no order yet. Upload their labels / orders sheet." },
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

// ── Pieces ────────────────────────────────────────────────────────────────────

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const orderKey = (i) => `${i.business_id}-${i.order_id}`;
const statusOptions = (words = {}) => Object.entries(STATE_META).map(([k, m]) => <option key={k} value={k}>{words[k] || m.label}</option>);

/** Admin: put one order on another day's list. */
function MoveDay({ maxDay, onMove }) {
  const [open, setOpen] = useState(false);
  const [day, setDay] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return <Button variant="link" size="sm" onClick={() => setOpen(true)}>Move to a day</Button>;
  return (
    <span className="ui-actions">
      <Input type="date" size="sm" value={day} max={maxDay} onChange={(e) => setDay(e.target.value)} aria-label="Move to day" />
      <Button variant="primary" size="sm" disabled={!day} loading={busy}
        onClick={async () => { setBusy(true); await onMove(day); setBusy(false); setOpen(false); }}>Move</Button>
      <IconButton icon="close" size="sm" label="Don't move" onClick={() => setOpen(false)} />
    </span>
  );
}

function ItemRow({ item, compact, showBusiness, admin, selecting, selected, onToggle, onSetStatus, onMoveBack, onMoveTo, maxDay }) {
  const bucket = bucketOf(item);
  // The badge says where the order is now, not just the last thing scanned.
  const st = bucket === "shipped" ? { label: "Shipped", tone: "good" }
    : bucket === "cancelled" ? { label: "Cancelled", tone: "bad" }
    : bucket === "returned" ? { label: "Returned", tone: "brand" }
    : item.state === "DISPATCHED" ? { label: "Dispatched, not shipped yet", tone: "warn" }
    : (STATE_META[item.state] || STATE_META.PENDING);
  const ship = SHIP_META[item.ship_status] || SHIP_META.UNKNOWN;
  const cancelled = bucket === "cancelled";
  const showShip = item.state !== "PENDING" && item.ship_status !== "UNKNOWN" && !["shipped", "returned", "cancelled"].includes(bucket) && item.state !== "DISPATCHED";
  return (
    <Parcel image={item.image_url} fallback={item.image_fallback_url} sku={item.sku} qty={item.qty} courier={item.courier} tone={cancelled ? "bad" : undefined} active={selected}
      codes={[item.awb && <Code>{item.awb}</Code>, item.customer_city, showBusiness && item.business_name, item.platform === "flipkart" && "Flipkart"]}
      lead={selecting && <input type="checkbox" className="desk-parcel__check" checked={!!selected} onChange={onToggle} aria-label={`Select ${item.sku || item.order_id}`} />}
      meta={item.shifted_from && (
        <>
          <span>Moved from {fmtDay(item.shifted_from)}</span>
          {admin && !selecting && onMoveBack && <Button variant="link" size="sm" onClick={onMoveBack}>Move back</Button>}
        </>
      )}
      right={(
        <>
          {admin && !selecting && !compact
            ? <Select size="sm" value={item.state} onChange={(e) => onSetStatus(e.target.value)} aria-label="Status">{statusOptions()}</Select>
            : <Badge tone={st.tone}>{st.label}</Badge>}
          {showShip && <span>{ship.label}</span>}
          {admin && !selecting && onMoveTo && <MoveDay maxDay={maxDay} onMove={onMoveTo} />}
        </>
      )} />
  );
}

/** Admin: start picking orders to set their status by hand. */
function AdminPick({ sel, shownCount }) {
  if (!sel.admin) return null;
  if (!sel.selecting) return <Button icon="edit" size="sm" onClick={sel.start}>Change status</Button>;
  return (
    <>
      <Button size="sm" onClick={sel.allShown}>Select all {shownCount}</Button>
      <Button size="sm" variant="quiet" onClick={sel.stop}>Stop selecting</Button>
    </>
  );
}

function AdminBar({ sel }) {
  const [status, setStatus] = useState("DISPATCHED");
  if (!sel.admin || !sel.selecting) return null;
  return (
    <SelectionBar count={sel.count} onClear={sel.stop}>
      <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="New status">{statusOptions({ PENDING: "To pack (undo scan)" })}</Select>
      <Button variant="primary" onClick={() => sel.applyPicked(status)}>Set status</Button>
    </SelectionBar>
  );
}

/** Which packing day is open: today's (counting since 1 pm) or an earlier one picked on purpose. */
function DayNotice({ desk, compact }) {
  const { date, currentDay, backToToday, startToday, following, queue } = desk;
  if (!date) return null;
  if (following && queue?.carried_over) {
    return (
      <Alert tone="info" title={`Showing ${fmtDay(date)}'s counts${compact ? " until today's first scan" : ""}`} actions={<Button size="sm" onClick={startToday}>Start today's list</Button>}>
        {!compact && "They stay up until today has work: a scan, a link on Order linking, or its labels downloaded from 1 pm. Then today's list takes over."}
      </Alert>
    );
  }
  if (date === currentDay) return null;
  return (
    <Alert tone="warn" title={`You're scanning for ${fmtDay(date)}, an earlier day`} actions={<Button size="sm" onClick={backToToday}>Back to today</Button>}>
      {!compact && "Scans count toward that day's list."}
    </Alert>
  );
}

/** Packages on the list that Meesho still flags "Not Downloaded" — shown, only pointed out. */
function HiddenNotDownloaded({ sum }) {
  const [open, setOpen] = useState(false);
  const n = sum?.meesho_not_downloaded || 0;
  if (!n) return null;
  return (
    <Alert tone="warn" title={`Meesho still shows ${plural(n, "label")} as “Not Downloaded”`}
      actions={<Button size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? "Hide orders" : "Show orders"}</Button>}>
      The labels are here, so the orders are on the list. If Meesho refuses the next label request, download these once on the Meesho panel.
      {open && (
        <ul className="ui-notes">
          {(sum.meesho_not_downloaded_orders || []).map((o) => <li key={o.order_id}><Code>{o.order_id}</Code> {[o.sku, o.business].filter(Boolean).join(", ")}</li>)}
        </ul>
      )}
    </Alert>
  );
}

/**
 * Where the day stands: how much is packed, then each courier's packed count
 * (what the pickup is checked against) and how many are left. Scans that aren't
 * on the day's labels count under their courier too. With nothing for the day,
 * it says why and offers the latest day that has labels.
 */
function DayBoard({ desk, items, sum, counts, active, onPick }) {
  const off = (sum?.off_list_by_courier || []).filter((c) => c.scanned);
  const tiles = courierStats(items, off);
  const latest = desk.queue?.latest_label_day;
  if (!items.length && !off.length) {
    if (desk.loading && !desk.queue) return null;
    return (
      <EmptyState compact icon="truck" title={`No labels for ${fmtDay(desk.date)} yet`}
        action={latest && latest !== desk.date && <Button size="sm" onClick={() => desk.setDate(latest)}>Open {fmtDay(latest)}, the latest day with labels</Button>}>
        Orders and courier counts appear here once that day's labels are uploaded on the Labels page.
      </EmptyState>
    );
  }
  const done = items.filter(wentOut).length;
  const packedTotal = tiles.reduce((n, c) => n + c.total, 0);
  return (
    <Stack gap={16}>
      <DeskProgress done={done} total={done + counts.pending + counts.issues} left={counts.pending} none=""
        facts={[
          sum && <>Pieces <b>{sum.pieces_packed ?? 0} of {sum.pieces ?? 0}</b></>,
          packedTotal !== done && <>Including scans not on the labels <b>{packedTotal}</b></>,
          desk.date === desk.currentDay && `Counting since 1 pm, ${fmtDay(desk.date)}`,
        ]} />
      <CourierCards active={active} onPick={onPick} couriers={tiles.map((c) => ({
        courier: c.courier, value: c.total, unit: "packed", done: c.total, total: c.total + c.left, left: c.left,
        lines: [
          [c.packed && `${c.packed} waiting`, c.shipped && `${c.shipped} shipped`].filter(Boolean).join(", "),
          c.cancelled > 0 && <span className="desk-bad">{c.cancelled} cancelled after packing: keep out of the pickup</span>,
          c.cancelledUnpacked > 0 && `${c.cancelledUnpacked} cancelled before packing, not counted`,
        ],
      }))} />
    </Stack>
  );
}

/**
 * Phone stand-in for a list: orders per courier for the open tab. The full
 * order-by-order list is for the bigger screen — on a phone the number per
 * courier is what matters and it can be read at a glance.
 */
function BucketCounts({ items, hint }) {
  return (
    <>
      <Columns rows={countsByCourier(items)} rowKey={(r) => r.courier} empty="Nothing here."
        cols={[
          { label: "Courier", render: (r) => <Courier name={r.courier} /> },
          { label: "Pieces", num: true, muted: true, render: (r) => r.pieces },
          { label: "Orders", num: true, strong: true, render: (r) => r.orders },
        ]} />
      <p className="ui-foot">{hint} The full order list opens on a larger screen.</p>
    </>
  );
}

// ── What needs a look: each opens in a dialog ─────────────────────────────────

function AlertsDialog({ alerts, onClose }) {
  const groups = ALERT_GROUPS.filter((g) => alerts[g.key]?.count);
  return (
    <Modal onClose={onClose} size="lg" title="Orders not sent" desc="Last 7 days. Pack each one, mark it dispatched, or update its status on the marketplace." pad={false}>
      {groups.map((g) => (
        <section key={g.key}>
          <div className="ui-pad"><b>{g.title}</b> <Count>{alerts[g.key].count}</Count><p className="ui-small ui-muted">{g.help}</p></div>
          <Columns rows={alerts[g.key].items} rowKey={(i) => i.order_id}
            cols={[
              { label: "Order", render: (i) => <Code>{i.order_id}</Code> },
              { label: "Item", render: (i) => <span className="ui-twoline"><b>{i.sku ? `${i.sku} × ${i.qty}` : "—"}</b><small>{[i.courier, i.awb, i.platform === "flipkart" && "Flipkart"].filter(Boolean).join(", ")}</small></span> },
              { label: "Date", muted: true, nowrap: true, render: (i) => i.date || fmtTime(i.scanned_at) },
              { label: "On the sheet", muted: true, render: (i) => i.ship_status_raw || "—" },
            ]} />
          {alerts[g.key].count > alerts[g.key].items.length && <p className="ui-foot">And {alerts[g.key].count - alerts[g.key].items.length} more.</p>}
        </section>
      ))}
    </Modal>
  );
}

/** Admin only: orders from earlier days that never went out. Nothing moves by itself — the admin picks which join the day on screen. */
function ShiftDialog({ desk, onClose }) {
  const u = desk.queue?.earlier_unsent || { items: [], count: 0, by_day: [] };
  const [picked, setPicked] = useState(() => new Set(u.items.map(orderKey)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const toggle = (i) => setPicked((s) => { const n = new Set(s); n.has(orderKey(i)) ? n.delete(orderKey(i)) : n.add(orderKey(i)); return n; });
  const move = async () => {
    setBusy(true); setError(null);
    const d = await desk.shiftOrders(u.items.filter((i) => picked.has(orderKey(i))), { toDay: desk.date });
    setBusy(false);
    if (d.error) setError(d.error); else onClose(d.moved);
  };
  return (
    <Modal onClose={() => onClose()} busy={busy} size="lg" pad={false} title={`Move unsent orders to ${fmtDay(desk.date)}`}
      desc={`These haven't shipped on the marketplace. The ones you pick join ${fmtDay(desk.date)}'s list and courier counts; the rest stay on their own day. Packed orders, and cancelled ones still in the bag, are included.`}
      top={(
        <Toolbar>
          <Button size="sm" onClick={() => setPicked(new Set(u.items.map(orderKey)))}>Select all</Button>
          <Button size="sm" variant="quiet" onClick={() => setPicked(new Set())}>Clear</Button>
          <span className="ui-muted">{picked.size} of {u.items.length} selected</span>
        </Toolbar>
      )}
      footer={(
        <>
          {error && <Alert tone="bad" compact>{error}</Alert>}
          <Button onClick={() => onClose()} disabled={busy}>Cancel</Button>
          <Button variant="primary" onClick={move} disabled={!picked.size} loading={busy}>Move {picked.size} to {fmtDay(desk.date)}</Button>
        </>
      )}>
      {u.by_day.map(({ day }) => {
        const list = u.items.filter((i) => i.day === day);
        return (
          <section key={day}>
            <div className="desk-group"><span>{fmtDay(day)}</span>
              <Button variant="link" size="sm" onClick={() => setPicked((s) => new Set([...s, ...list.map(orderKey)]))}>Select this day</Button></div>
            <ParcelGrid single>
              {list.map((i) => (
                <Parcel key={orderKey(i)} noImage sku={i.sku} qty={i.qty} courier={i.courier} codes={[i.awb && <Code>{i.awb}</Code>, i.order_id, i.business_name]} active={picked.has(orderKey(i))}
                  lead={<input type="checkbox" className="desk-parcel__check" checked={picked.has(orderKey(i))} onChange={() => toggle(i)} aria-label={`Select ${i.sku || i.order_id}`} />}
                  right={i.ship_status === "CANCELLED" ? <Badge tone="bad">Cancelled, in the bag</Badge>
                    : <Badge tone={(STATE_META[i.state] || STATE_META.PENDING).tone}>{(STATE_META[i.state] || STATE_META.PENDING).label}</Badge>} />
              ))}
            </ParcelGrid>
          </section>
        );
      })}
    </Modal>
  );
}

/**
 * Scanned parcels that belong to an earlier day's list. They are only added to
 * today's list when someone says so, so it can't be closed without an answer.
 * The scan box keeps the cursor behind it: parcels scanned meanwhile still count.
 */
function EarlierAsk({ desk }) {
  const { asks, addEarlier, keepEarlier, date } = desk;
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  if (!asks.length) return null;
  const one = asks.length === 1;
  const today = date === desk.currentDay ? "today's" : `${fmtDay(date)}'s`;
  const run = async (which, fn) => {
    setBusy(which); setError(null);
    const d = await fn(asks);
    setBusy(null);
    if (d.error) setError(d.error);
  };
  return (
    <Modal title={one ? "This order is from an earlier day" : `${asks.length} orders are from an earlier day`} disableAutoFocus disableEnforceFocus disableRestoreFocus
      desc={`Add ${one ? "it" : "them"} to ${today} list to count ${one ? "it" : "them"} in ${today} courier totals. Otherwise ${one ? "it stays on its" : "they stay on their"} own day.`}
      footer={(
        <>
          <Button onClick={() => run("keep", keepEarlier)} disabled={!!busy} loading={busy === "keep"}>Keep on {[...new Set(asks.map((a) => fmtDay(a.day)))].join(", ")}</Button>
          <Button variant="primary" onClick={() => run("add", addEarlier)} disabled={!!busy} loading={busy === "add"}>Add to {today} list</Button>
        </>
      )}>
      <Stack gap={10}>
        {asks.map((a) => <Parcel key={orderKey(a)} noImage sku={a.sku || a.order_id} qty={a.qty} courier={a.courier} codes={[a.order_id]} right={<Badge tone="info">{fmtDay(a.day)}</Badge>} />)}
        {error && <Alert tone="bad">{error}</Alert>}
      </Stack>
    </Modal>
  );
}

const COURIER_CHOICES = ["Valmo", "Delhivery", "XpressBees", "Shadowfax", "Ekart"];

function UnrecognisedDialog({ desk, onClose }) {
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
    <Modal onClose={onClose} size="lg" pad={false} title="Parcels not recognised"
      desc={`No label or order matches these codes. ${admin ? "Check the parcel, then choose its courier: it then counts under that courier." : "Keep them aside. An admin checks each one and files it under the right courier."}`}>
      {error && <div className="ui-pad"><Alert tone="bad">{error}</Alert></div>}
      <Columns rows={list} rowKey={(u) => u.id} empty="All filed."
        cols={[
          { label: "Code", render: (u) => <Code wrap>{u.code}</Code> },
          { label: "Scanned", muted: true, render: (u) => `${fmtTime(u.scanned_at)}${u.scan_count > 1 ? `, ${u.scan_count} times` : ""}` },
          ...(admin ? [{ label: "Courier", render: (u) => (
            <span className="ui-actions">
              <Select value={pick[u.id] || ""} onChange={(e) => setPick((p) => ({ ...p, [u.id]: e.target.value }))} aria-label={`Courier for ${u.code}`}>
                <option value="">Choose…</option>
                {couriers.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
              <Button variant="primary" onClick={() => assign(u)} disabled={!pick[u.id]} loading={busyId === u.id}>Assign</Button>
            </span>
          ) }] : []),
        ]} />
    </Modal>
  );
}

/** What needs a look, as one row of chips. Each opens what it is about, so the work isn't pushed down the screen by a stack of banners. */
function Notices({ desk, alerts, reloadAlerts }) {
  const [open, setOpen] = useState(null);
  const q = desk.queue;
  const unsent = q?.is_admin === false ? 0 : q?.earlier_unsent?.count || 0;
  const unrec = q?.unrecognised?.length || 0;
  const moved = q?.is_admin ? (q?.items || []).filter((i) => i.shifted_from) : [];
  const moveBack = async () => {
    if (!(await confirm({ title: `Send ${plural(moved.length, "order")} back to the day they came from?`, action: "Send back" }))) return;
    await desk.shiftOrders(moved, { undo: true });
    reloadAlerts();
  };
  const chips = [
    alerts?.total && { key: "alerts", tone: "bad", text: "Not sent", n: alerts.total, onClick: () => { setOpen("alerts"); reloadAlerts(); } },
    unrec && { key: "unrec", tone: "bad", text: "Not recognised", n: unrec, onClick: () => setOpen("unrec") },
    unsent && { key: "shift", tone: "warn", text: "Unsent from earlier days", n: unsent, title: (q.earlier_unsent.by_day || []).map((d) => `${fmtDay(d.day)}: ${d.count}`).join(", "), onClick: () => setOpen("shift") },
    moved.length && { key: "moved", tone: "warn", text: "Moved in, send back", n: moved.length, onClick: moveBack },
  ].filter(Boolean);
  return (
    <>
      {chips.length > 0 && (
        <div className="ui-chips" role="group" aria-label="Needs a look">
          {chips.map((c) => <Chip key={c.key} tone={c.tone} count={c.n} onClick={c.onClick} title={c.title}>{c.text}</Chip>)}
        </div>
      )}
      {open === "alerts" && alerts && <AlertsDialog alerts={alerts} onClose={() => setOpen(null)} />}
      {open === "unrec" && <UnrecognisedDialog desk={desk} onClose={() => setOpen(null)} />}
      {open === "shift" && <ShiftDialog desk={desk} onClose={(n) => { setOpen(null); if (n) reloadAlerts(); }} />}
    </>
  );
}

/** Pack or dispatch: what a scan will do. */
function ModeSwitch({ mode, setMode, onChanged, showHelp }) {
  return (
    <div>
      <Segmented block label="What a scan does" value={mode} onChange={(m) => { setMode(m); onChanged?.(); }}
        options={[{ value: "PACKED", label: "Pack" }, { value: "DISPATCHED", label: "Dispatch" }]} />
      {showHelp && <p className="ui-small ui-muted" style={{ marginTop: 6 }}>Scans are {MODES.find((m) => m.key === mode).help}.</p>}
    </div>
  );
}

/** What both layouts of the desk read from the queue: the open tab, one courier or all, and the orders that match. */
function useDeskList(desk, tabKeys) {
  const [tab, setTab] = useState("pending");
  const [courier, setCourier] = useState(null);
  const items = useMemo(() => desk.queue?.items || [], [desk.queue]);
  const inCourier = useMemo(() => (courier ? items.filter((i) => courierKey(i.courier) === courierKey(courier)) : items), [items, courier]);
  const counts = useMemo(() => summaryCounts(inCourier), [inCourier]);
  const allCounts = useMemo(() => summaryCounts(items), [items]);
  const shown = inCourier.filter(FILTERS.find((f) => f.key === tab).test);
  const tabs = FILTERS.filter((f) => tabKeys(f.key) && (!["issues", "returned"].includes(f.key) || allCounts[f.key] > 0 || tab === f.key))
    .map((f) => ({ value: f.key, label: f.label, count: counts[f.key] }));
  return { tab, setTab, courier, setCourier, items, counts, allCounts, shown, tabs };
}

function OrderList({ desk, list, sel, multi, compact, reloadAlerts }) {
  const { items, shown, tab } = list;
  if (!desk.queue) return <Waiting failed={!desk.loading} onRetry={desk.reload} />;
  if (!shown.length) {
    return !items.length ? <EmptyState compact icon="inbox" title="No orders for this day">Upload the day's labels first.</EmptyState>
      : tab === "pending" ? <EmptyState compact icon="checkCircle" title="Everything is packed" />
      : <EmptyState compact title="Nothing here" />;
  }
  return (
    <ParcelGrid single>
      {shown.map((i) => (
        <ItemRow key={orderKey(i)} item={i} compact={compact} showBusiness={multi} admin={sel.admin} selecting={sel.selecting} selected={sel.isPicked(i)}
          onToggle={() => sel.toggle(i)} onSetStatus={(st) => sel.applyOne(i, st)} maxDay={desk.currentDay}
          onMoveBack={async () => { await desk.shiftOrders([i], { undo: true }); reloadAlerts(); }}
          onMoveTo={async (d) => { await desk.shiftOrders([i], { toDay: d }); reloadAlerts(); }} />
      ))}
    </ParcelGrid>
  );
}

// ── Phone: full screen, stable ────────────────────────────────────────────────

const PHONE_HINT = {
  packed: "Packed or handed to the courier, but the marketplace doesn't show it shipped yet.",
  shipped: "The marketplace shows these as shipped.",
  returned: "Went out and came back.",
  cancelled: "Don't hand these over. Keep them aside.",
};

function MobilePack({ desk, platform, businesses, onScopeChanged, scopeTick, multi, switcher }) {
  const { queue, loading, mode, setMode, latest, busy, date, setDate, record } = desk;
  const [camera, setCamera] = useState(false);
  const [showSummary, setShowSummary] = useState(false);
  const [typed, setTyped] = useState("");
  const [alerts, reloadAlerts] = useScanAlerts(platform, scopeTick);
  const list = useDeskList(desk, (k) => k !== "all");
  const { tab, setTab, courier, setCourier, items, allCounts, shown, tabs } = list;
  const sel = useAdminSelect(desk, shown);
  const listTab = PHONE_LIST_TABS.includes(tab);
  const progress = { done: items.filter(wentOut).length, total: items.filter((i) => wentOut(i) || bucketOf(i) === "pending").length,
    label: MODES.find((m) => m.key === mode).label };

  return (
    <PhoneDesk title="Pack orders" top={<>{switcher}<ScanResult latest={latest} busy={busy} minHeight={84} idle="Scan a parcel. The result shows here." /></>}
      sub={<DayPicker value={date} days={queue?.dates} onChange={setDate} label={(d) => dayLabel(d, desk.currentDay)} />}
      actions={(
        <>
          <DeskBusinesses desk={businesses} onChanged={onScopeChanged} compact />
          <IconButton icon="printer" label="Courier summary, to print" onClick={() => setShowSummary(true)} />
        </>
      )}
      bottom={(
        <>
          <Button variant="primary" size="lg" block icon="camera" onClick={() => setCamera(true)}>Scan parcel</Button>
          <ModeSwitch mode={mode} setMode={setMode} />
          <ScanBox small value={typed} onChange={setTyped} placeholder="Type AWB or order no." aria-label="Type an AWB or order number"
            onSubmit={() => { if (typed.trim()) { record(typed); setTyped(""); } }} />
        </>
      )}>
      {camera && (
        <BarcodeScanner continuous title="Pack orders" hint={`${MODES.find((m) => m.key === mode).help}, keep scanning`} progress={progress}
          latest={latest} busy={busy} onDetected={(code) => record(code)} onClose={() => setCamera(false)} />
      )}
      {/* Asked once the camera is closed, so it never stops someone in the middle of a bag. */}
      {!camera && <EarlierAsk desk={desk} />}
      {showSummary && (
        <Modal onClose={() => setShowSummary(false)} title="Packed by courier" size="full"><CourierSummary platform={platform} day={date} /></Modal>
      )}
      {!queue ? <Waiting failed={!loading} onRetry={desk.reload} /> : (
        <>
          <DayNotice desk={desk} compact />
          <Notices desk={desk} alerts={alerts} reloadAlerts={reloadAlerts} />
          <HiddenNotDownloaded sum={queue?.summary} />
          <Card><DayBoard desk={desk} items={items} sum={queue?.summary} counts={allCounts} active={courier} onPick={setCourier} /></Card>
          <Card pad={false}>
            <Toolbar inCard right={listTab && sel.admin && shown.length > 0 && <AdminPick sel={sel} shownCount={shown.length} />}>
              <FilterChips label="Orders by status" options={tabs} value={tab} onChange={setTab} />
              {courier && <Chip active onRemove={() => setCourier(null)}>{courier}</Chip>}
            </Toolbar>
            {listTab ? <OrderList desk={desk} list={list} sel={sel} multi={multi} compact reloadAlerts={reloadAlerts} />
              : <BucketCounts items={shown} hint={PHONE_HINT[tab] || ""} />}
          </Card>
          {listTab && <AdminBar sel={sel} />}
        </>
      )}
    </PhoneDesk>
  );
}

// ── Desktop ───────────────────────────────────────────────────────────────────

const SHIPS = [["", "All"], ["PROBLEM", "Cancelled or not shipped"], ["SHIPPED", "Shipped"], ["NOT_SHIPPED", "Not shipped yet"], ["RETURNED", "Returned"], ["CANCELLED", "Cancelled"], ["UNKNOWN", "No status"], ["UNMATCHED", "Not recognised"]];
const PAGE = 40;

/** The scan record: every scan ever made, with the marketplace's status beside our own. */
function ScanRecord({ platform, multi }) {
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [ship, setShip] = useState("");
  const [busy, setBusy] = useState(false);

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
      toast(`Checked ${d.checked}: ${plural(d.changed, "status change")}${d.relinked ? `, ${plural(d.relinked, "unrecognised scan")} now matched to an order` : ""}`);
      await load();
    } finally { setBusy(false); }
  };
  const setStatus = async (id, status) => {
    await fetch(`${API}/order-scan/${id}/`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    load();
  };
  const remove = async (id) => {
    if (!(await confirm({ title: "Remove this scan from the record?", body: "The order itself is not touched.", action: "Remove", danger: true }))) return;
    await fetch(`${API}/order-scan/${id}/`, { method: "DELETE" });
    load();
  };
  const by = (k) => ({ active: ship === k, onClick: () => setShip(ship === k ? "" : k) });

  return (
    <Stack>
      {stats && (
        <StatGrid min={130}>
          <Stat label="Scanned in total" value={stats.total} {...by("")} />
          <Stat label="Packed" value={stats.packed + stats.dispatched} />
          <Stat label="Shipped" value={stats.ship_shipped} {...by("SHIPPED")} />
          <Stat label="Not shipped yet" value={stats.ship_not_shipped} {...by("NOT_SHIPPED")} />
          <Stat label="Returned" value={stats.ship_returned} {...by("RETURNED")} />
          <Stat label="Cancelled" value={stats.ship_cancelled} {...by("CANCELLED")} />
          <Stat label="Not recognised" value={stats.unrecognised} tone={stats.unrecognised ? "warn" : undefined} {...by("UNMATCHED")} />
          <Stat label="On hold or problem" value={stats.needs_attention} tone={stats.needs_attention ? "bad" : undefined} />
        </StatGrid>
      )}
      <Card pad={false}>
        <Toolbar inCard right={<Button icon="refresh" size="sm" onClick={recheck} loading={busy}>Check against uploaded sheets</Button>}>
          <SearchInput value={q} onChange={setQ} placeholder="Search order, AWB or SKU" />
          <Select value={ship} onChange={(e) => setShip(e.target.value)} aria-label="Marketplace status">{SHIPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        </Toolbar>
        {loading && !rows.length ? <Loading /> : (
          <Columns rows={rows} rowKey={(r) => r.id} empty={q || ship ? "No scans match." : "Nothing scanned yet."}
            cols={[
              { label: "Scanned", nowrap: true, muted: true, render: (r) => `${fmtTime(r.last_scanned_at)}${r.scan_count > 1 ? `, ${r.scan_count} times` : ""}` },
              { label: "Order", render: (r) => <span className="ui-twoline"><Code>{r.sub_order_no}</Code><small>{[multi && r.business_name, r.awb_number, r.courier_name].filter(Boolean).join(", ")}</small>
                {r.matched_from === "NONE" && <Badge tone="warn">Not recognised</Badge>}</span> },
              { label: "Item", render: (r) => <><Code>{r.sku || "—"}</Code> {r.qty > 1 && <b>× {r.qty}</b>}</> },
              { label: "Our status", render: (r) => (
                <Select size="sm" value={r.status} onChange={(e) => setStatus(r.id, e.target.value)} aria-label="Our status">
                  {Object.entries(STATE_META).filter(([k]) => k !== "PENDING").map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
                </Select>
              ) },
              { label: "On the marketplace", render: (r) => { const m = SHIP_META[r.ship_status] || SHIP_META.UNKNOWN;
                return <span className="ui-twoline"><Badge tone={m.tone}>{m.label}</Badge>{r.ship_status_raw && <small>{r.ship_status_raw}</small>}</span>; } },
              { label: "", num: true, render: (r) => <IconButton icon="trash" size="sm" label="Remove this scan" onClick={() => remove(r.id)} /> },
            ]} />
        )}
        <Pagination page={page} pageSize={PAGE} total={total} onChange={setPage} />
      </Card>
    </Stack>
  );
}

function DesktopPack({ desk, platform, scopeTick, multi }) {
  const { mode, setMode, latest, busy, record, reload } = desk;
  const [scan, setScan] = useState("");
  const [alerts, reloadAlerts] = useScanAlerts(platform, scopeTick);
  const list = useDeskList(desk, () => true);
  const { tab, setTab, courier, setCourier, items, allCounts, shown, tabs } = list;
  const sel = useAdminSelect(desk, shown);
  const input = useRef(null);
  const refocus = useCallback(() => setTimeout(() => input.current?.focus(), 0), []);
  useEffect(() => { refocus(); }, [refocus]);

  const submit = async () => {
    const code = scan.trim();
    if (!code) return;
    setScan("");                       // cleared as soon as it is read — ready for the next parcel
    await record(code);
    refocus();
  };

  return (
    <>
      <EarlierAsk desk={desk} />
      <DayNotice desk={desk} />
      <HiddenNotDownloaded sum={desk.queue?.summary} />
      <Notices desk={desk} alerts={alerts} reloadAlerts={reloadAlerts} />
      <DeskSplit aside={(
        <DeskCard title="Scan a parcel">
          <ModeSwitch mode={mode} setMode={setMode} onChanged={refocus} showHelp />
          <ScanBox ref={input} value={scan} onChange={setScan} onSubmit={submit} placeholder="Scan or type AWB or order no." aria-label="Scan or type an AWB or order number"
            onBlur={(e) => { if (!e.relatedTarget) refocus(); }} />
          <ScanResult latest={latest} busy={busy} minHeight={150} />
        </DeskCard>
      )}>
        <Card title="Packed by courier" desc="Press a courier to see only its orders.">
          <DayBoard desk={desk} items={items} sum={desk.queue?.summary} counts={allCounts} active={courier}
            onPick={(c) => { setCourier(c); if (c) setTab("packed"); refocus(); }} />
        </Card>
        <Card pad={false}>
          <Toolbar inCard right={<><AdminPick sel={sel} shownCount={shown.length} /><IconButton icon="refresh" label="Read the list again" onClick={() => { reload(); refocus(); }} /></>}>
            <FilterChips label="Orders by status" options={tabs} value={tab} onChange={(k) => { setTab(k); refocus(); }} />
            {courier && <Chip active onRemove={() => { setCourier(null); refocus(); }}>{courier}</Chip>}
          </Toolbar>
          <OrderList desk={desk} list={list} sel={sel} multi={multi} reloadAlerts={reloadAlerts} />
        </Card>
        <AdminBar sel={sel} />
      </DeskSplit>
    </>
  );
}


function useStored(key, initial) {
  const [v, setV] = useState(() => {
    try { const s = localStorage.getItem(key); return s == null ? initial : JSON.parse(s); } catch { return initial; }
  });
  const set = (next) => { setV(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* not kept */ } };
  return [v, set];
}

const readShow = () => { try { const v = localStorage.getItem("order-scan-show"); return v === "linked" ? "unshipped" : v || "scanned"; } catch { return "scanned"; } };

const DESC = {
  linked: "Scan each parcel's AWB and packet: it's linked on Meesho and marked packed here.",
  meesho: "Each scan marks the parcel packed here and ticks it off the day's list. Linking on Meesho is off.",
  flipkart: "Scan each Flipkart parcel to mark it packed and tick it off the day's list.",
  unshipped: "Every Meesho parcel scanned at the desk that hasn't shipped yet. It leaves the list as soon as Meesho ships it.",
  rtd: "Flipkart orders to mark Ready to Dispatch once they're packed.",
};

/**
 * Order scan: Meesho or Flipkart, and what to look at. On Meesho, "Link on
 * Meesho" (on unless turned off) makes each scan link the parcel's packet there
 * as well as marking it packed here. All three choices are kept on this device.
 */
export function OrderScanTab() {
  const isMobile = useIsMobile();
  const [platform, setPlatformState] = useStored("scan-platform", "meesho");
  const [link, setLink] = useStored("scan-link-meesho", true);
  const [fkView, setFkView] = useStored("scan-flipkart-view", "scan");
  const [show, setShowState] = useState(readShow);
  const [aside, setAside] = useState(null);             // the record or the courier summary, while it's open
  const flipkart = platform === "flipkart";
  const linking = !flipkart && link;
  const setPlatform = (p) => { setAside(null); setPlatformState(p === "flipkart" ? "flipkart" : "meesho"); };
  const view = aside || (flipkart ? (fkView === "rtd" ? "rtd" : "pack") : show === "unshipped" ? "unshipped" : "pack");
  const setView = (v) => {
    setAside(v === "record" || v === "summary" ? v : null);
    if (flipkart) { setFkView(v === "rtd" ? "rtd" : "scan"); return; }
    const next = v === "unshipped" ? "unshipped" : "scanned";
    setShowState(next);
    try { localStorage.setItem("order-scan-show", next); } catch { /* fine */ }
  };

  const businesses = useDeskBusinesses();
  const linkSwitch = !flipkart && <Switch checked={link} onChange={setLink} label="Link on Meesho" title={link ? "Each scan is linked on Meesho and marked packed here" : "A scan only marks the parcel packed here"} />;
  const toggle = <PlatformToggle platform={platform} onChange={setPlatform} />;
  const tabs = (
    <Tabs value={view} onChange={setView} right={linkSwitch} tabs={[
      { key: "pack", label: "Pack", icon: "scan" },
      flipkart ? { key: "rtd", label: "Ready to dispatch", icon: "truck" } : { key: "unshipped", label: "Not shipped yet", icon: "truck" },
      { key: "record", label: "Scan record", icon: "history", hidden: isMobile },
      { key: "summary", label: "Courier summary", icon: "printer", hidden: isMobile },
    ]} />
  );
  const page = (body, { actions, desc, nav = tabs }) => (
    <Stack>
      <PageHeader title="Order scan" desc={desc} actions={<>{actions}{toggle}</>} />
      {nav}
      <React.Suspense fallback={<Loading />}>{body}</React.Suspense>
    </Stack>
  );

  if (linking) return page(<MeeshoLinkingTab right={linkSwitch} />, { desc: DESC.linked, nav: null });
  if (view === "rtd") return page(<FlipkartRtdBoard />, { desc: DESC.rtd });
  // On a phone the desk covers the app, so its own bar carries the same choices.
  const phoneNav = (
    <>
      <div className="desk-phone__nav">{toggle}{linkSwitch}</div>
      <Segmented block size="sm" label="Show" value={view} onChange={setView}
        options={[{ value: "pack", label: "Pack" }, flipkart ? { value: "rtd", label: "Ready to dispatch" } : { value: "unshipped", label: "Not shipped yet" }]} />
    </>
  );
  return <ScanDesk key={platform} platform={platform} view={view} page={page} phoneNav={phoneNav} businesses={businesses} isMobile={isMobile} />;
}

// The packing desk for one marketplace: scan marks packed (or dispatched) here.
function ScanDesk({ platform, view, page, phoneNav, businesses, isMobile }) {
  const desk = useScanDesk(platform);
  // Bumped when the combined businesses change, so everything re-reads.
  const [scopeTick, setScopeTick] = useState(0);
  const onScopeChanged = () => { setScopeTick((t) => t + 1); desk.reload(); };
  const multi = (businesses.info?.selected?.length || 0) > 1;
  if (view === "unshipped") return <UnshippedOrders isMobile={isMobile} page={page} phoneNav={phoneNav} businesses={businesses} onScopeChanged={onScopeChanged} />;
  if (isMobile) return <MobilePack desk={desk} platform={platform} businesses={businesses} onScopeChanged={onScopeChanged} scopeTick={scopeTick} multi={multi} switcher={phoneNav} />;
  const body = view === "summary" ? <CourierSummary key={scopeTick} platform={platform} day={desk.date} />
    : view === "record" ? <ScanRecord key={scopeTick} platform={platform} multi={multi} />
    : <DesktopPack desk={desk} platform={platform} scopeTick={scopeTick} multi={multi} />;
  return page(body, {
    desc: DESC[platform] || DESC.meesho,
    actions: (
      <>
        <DeskBusinesses desk={businesses} onChanged={onScopeChanged} />
        {view === "pack" && <DayPicker value={desk.date} days={desk.queue?.dates} onChange={desk.setDate} label={(d) => dayLabel(d, desk.currentDay)} />}
      </>
    ),
  });
}

const UNSHIPPED_TABS = [
  { key: "unshipped", label: "Not shipped" },
  { key: "gone", label: "Shipped" },
  { key: "cancelled", label: "Cancelled after packing" },
];

/**
 * Every Meesho parcel scanned or linked at the desk that Meesho hasn't shipped
 * yet — across days, oldest first. The server settles each scan against what
 * the Meesho sync last read (Shipped / Cancelled lists, the orders table) on
 * every read and after every sync, so a parcel leaves this list as soon as
 * Meesho shows it shipped. Read again every 15 seconds.
 */
function UnshippedOrders({ isMobile, page, phoneNav, businesses, onScopeChanged }) {
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("unshipped");
  const [courier, setCourier] = useState("");
  const [q, setQ] = useState("");
  const [checking, setChecking] = useState(false);
  const [readAt, setReadAt] = useState(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch(`${API}/order-scan/unshipped/`).catch(() => null);
    setFailed(!res?.ok);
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
  const filtered = needle || courier;

  const body = !data ? <Waiting failed={failed} onRetry={load} /> : (
    <Stack>
      <StatGrid>
        <Stat label="Scanned, not shipped" value={sum.unshipped} sub={sum.old ? `${sum.old} waiting since an earlier day` : "none from an earlier day"} />
        <Stat label="In Meesho's Ready to ship" value={sum.ready_to_ship} />
        <Stat label="Not on Meesho's lists yet" value={sum.not_on_lists} />
      </StatGrid>
      <Card pad={false} title="Parcels" desc={`Meesho's lists read ${ago(data.checked_at)}${data.syncing ? ", reading now…" : ""}`}
        actions={<><LiveDot at={readAt} everySeconds={45} /><Button icon="refresh" size="sm" onClick={checkNow} loading={checking}>{checking ? "Checking with Meesho" : "Check with Meesho"}</Button></>}>
        <Toolbar inCard>
          <FilterChips value={tab} onChange={setTab} options={UNSHIPPED_TABS.map((t) => ({ value: t.key, label: t.label, count: sum[t.key] || 0 }))} />
          <SearchInput value={q} onChange={setQ} placeholder="Search SKU, AWB, packet, sub-order" />
          {data.by_courier.length > 0 && (
            <Select value={courier} onChange={(e) => setCourier(e.target.value)} aria-label="Courier">
              <option value="">All couriers</option>
              {data.by_courier.map((c) => <option key={c.courier} value={c.courier}>{c.courier} ({c[tab]})</option>)}
            </Select>
          )}
        </Toolbar>
        {rows.length === 0 ? (
          <EmptyState compact icon={tab === "unshipped" && !filtered ? "checkCircle" : "inbox"} title={filtered ? "Nothing matches" : tab === "unshipped" ? "Every scanned parcel has shipped"
            : tab === "gone" ? `Nothing shipped in the last ${data.gone_hours} hours` : "Nothing cancelled after packing"} />
        ) : (
          <ParcelGrid single>
            {rows.map((r) => (
              <Parcel key={r.id} image={r.image_url} fallback={r.image_fallback_url} sku={r.sku || r.sub_order_no} size={r.size} qty={r.qty} courier={r.courier}
                codes={[r.awb && <Code>{r.awb}</Code>, r.packet_id && <Code>{r.packet_id}</Code>, r.business_name]}
                meta={<span>Scanned {fmtTime(r.scanned_at)}{r.state !== "unshipped" && r.ship_status_raw ? `, ${r.ship_status_raw}` : ""}</span>}
                right={(
                  <>
                    {r.state === "unshipped" && (r.on_meesho === "ready_to_ship" ? <Badge tone="warn">Ready to ship</Badge> : <Badge>Not on Meesho's lists</Badge>)}
                    {r.state === "gone" && <Badge tone="good">Shipped</Badge>}
                    {r.state === "cancelled" && <Badge tone="bad">Cancelled</Badge>}
                    {r.state === "unshipped" && r.age_days > 0 && <span className="desk-bad">{plural(r.age_days, "day")} waiting</span>}
                  </>
                )} />
            ))}
          </ParcelGrid>
        )}
        <p className="ui-foot">Parcels scanned in the last {data.days} days. Shipped ones stay under Shipped for {data.gone_hours} hours.</p>
      </Card>
    </Stack>
  );
  const scope = <DeskBusinesses desk={businesses} onChanged={() => { onScopeChanged(); load(); }} compact={isMobile} />;
  if (!isMobile) return page(body, { desc: DESC.unshipped, actions: scope });
  return (
    <PhoneDesk title="Not shipped yet" top={phoneNav} actions={<>{scope}<IconButton icon="refresh" label="Read again" onClick={load} /></>}>{body}</PhoneDesk>
  );
}

