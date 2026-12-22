import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Badge, Button, C, Card, Icon, Loading, MONO, R, confirm, toast, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { useNavigate } from "react-router-dom";
import { S } from "../../legacy";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import {
  Photo, LatestPanel, StatTabs, DeskBusinesses, useDeskBusinesses, DESK_CSS, courierTone, cleanCourier, fmtDay, fmtTime,
} from "./OrderScanTab";
import {
  todayISO, useWide, PlatformTabs, DamageDialog, DaySelect, DamageLatest, DamagedBanner,
} from "./ReturnDeskParts";
import { FlipkartDesktop, FlipkartMobile, fkResult } from "./FlipkartReturnDesk";

/*
 * Return Scan — the returns desk, the same desk as Order Scan run the other way.
 *
 * The Returns → Delivered sheet uploaded on Returns & Claims says which returns
 * came back on each day: that is the day's list. Scan every returned parcel as
 * it is unpacked; the courier cards show received against the sheet's count, so
 * the desk knows the day matches. Returns still in transit on the In-transit
 * sheet are tracked by their expected date, and anything the sheet says was
 * delivered on an earlier day but never scanned is flagged as missing — the
 * ones to raise a claim for.
 *
 * Every parcel scanned is received — the counts go up the moment it's scanned,
 * whatever Meesho says. A return Meesho still shows in transit (handed over by the
 * delivery boy before Meesho caught up) waits on "In transit" until Meesho marks it
 * delivered, then moves to "Delivered" — courier by courier. The page refreshes
 * itself, so a second phone at the desk sees the same counts.
 *
 * Flipkart's returns have their own tab (FlipkartReturnDesk.jsx): the returns
 * Flipkart delivered back that day, scanned and left, upcoming and missing. Either
 * tab's scan box takes any parcel — one of the other marketplace's is received
 * and counted on its own tab.
 */

const TABS = [
  { key: "received",   label: "Received" },
  { key: "pending",    label: "To receive" },
  { key: "verified",   label: "In transit" },
  { key: "delivered",  label: "Delivered" },
  { key: "upcoming",   label: "Upcoming" },
  { key: "extra",      label: "Not ours" },
  { key: "missing",    label: "Missing" },
  { key: "damaged",    label: "Damaged" },
];
const TONES = { pending: C.brand, received: C.good, upcoming: "#0891B2", verified: "#7C3AED", delivered: "#15803D", extra: "#2563EB", missing: C.bad, damaged: "#B45309" };
const LIVE_EVERY = 20000;   // ms — the desk refreshes itself this often while it's on screen
const DUE = {
  out_for_delivery: { text: "Out for delivery", tone: "warn" },
  overdue: { text: "Overdue", tone: "bad" },
  today: { text: "Due today", tone: "info" },
  later: { text: "Expected", tone: "neutral" },
};
const WHY = {
  early: "Arrived early — sheet still shows it in transit",
  earlier: "From an earlier day's list",
  later: "Sheet says delivered on a later day",
  unknown: "Not recognised — keep aside",
};
const PLATFORM_KEY = "returnScan.platform";
const NAMES = { meesho: "Meesho", flipkart: "Flipkart" };

// ── The desk ──────────────────────────────────────────────────────────────────

function useReturnDesk(platform) {
  const [picked, setPicked] = useState("");
  const [queue, setQueue] = useState(null);
  const [loading, setLoading] = useState(true);
  const [latest, setLatest] = useState(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const scans = useRef(0);        // bumps on every scan: a load started before one is stale
  const lastScan = useRef(0);
  const timer = useRef(null);
  const date = picked || queue?.date || "";

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (picked) p.set("date", picked);
    if (platform === "flipkart") p.set("platform", "flipkart");
    const at = scans.current;
    try {
      const res = await fetch(`${API}/return-scan/queue/?${p}`);
      // A scan landed while this was on its way: its answer is older than the counts on screen.
      if (res.ok) { const d = await res.json(); if (at === scans.current) setQueue(d); }
    } catch { /* offline a moment — the next refresh catches up */ } finally { setLoading(false); }
  }, [picked, platform]);
  useEffect(() => { setLoading(true); setLatest(null); setQueue(null); load(); }, [load]);
  const reloadSoon = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(load, 900); }, [load]);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Live: refresh every LIVE_EVERY while on screen (not mid-scanning), and on coming back to the tab.
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible" && Date.now() - lastScan.current > 4000) load(); };
    const id = setInterval(tick, LIVE_EVERY);
    const back = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", back); window.removeEventListener("focus", back); };
  }, [load]);

  const record = async (raw, extra = {}) => {
    const code = (raw ?? "").trim();
    if (!code) return null;
    setBusy(true);
    const my = ++seq.current;
    lastScan.current = Date.now();
    try {
      const res = await fetch(`${API}/return-scan/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, day: picked || undefined, platform, ...extra }),
      });
      const d = await res.json().catch(() => ({}));
      let out;
      if (!res.ok) {
        out = { kind: "err", title: "Not recorded", lines: [d.error || "Could not record that scan."] };
      } else if (d.matched && d.platform !== platform) {
        // The other marketplace's parcel: received all the same, counted on its own tab.
        const i = d.item;
        const other = NAMES[d.platform] || d.platform;
        out = { kind: "warn", title: `${other} return — received, counts on the ${other} tab`,
          lines: [`${i.sku || i.suborder_no} × ${i.qty || 1}`, [i.awb, i.order_no, i.courier, i.business_name].filter(Boolean).join(" · "),
            `Switch to ${other} returns to see it on that day's list.`],
          image_url: i.image_url, image_fallback_url: i.image_fallback_url, scanId: i.scan_id, damaged: i.damaged,
          label: [i.sku || i.suborder_no, i.awb].filter(Boolean).join(" · ") };
        navigator.vibrate?.([80, 60, 80]);
      } else if (platform === "flipkart") {
        out = fkResult(d, code);
        scans.current += 1;
        setQueue((q) => q && addScan(q, d.item));
      } else if (!d.matched) {
        out = { kind: "err", title: "NOT RECOGNISED — keep aside", lines: [code, "No Meesho return of any business here matches this code yet — it's counted, and links up by itself once the returns sync brings it in."],
          scanId: d.item?.scan_id, damaged: d.item?.damaged, label: code };
        navigator.vibrate?.([120, 80, 120]);
        scans.current += 1;
        setQueue((q) => q && addScan(q, d.item));
      } else {
        const i = d.item;
        const lines = [`${i.sku || i.suborder_no} × ${i.qty || 1}`, [i.courier, i.rto ? "RTO" : "Customer return", i.business_name].filter(Boolean).join(" · ")];
        if (i.return_reason) lines.push(i.return_reason);
        let kind = "ok"; let title = `Received · ${i.rto ? "RTO" : "customer return"}`;
        if (d.already_scanned) { kind = "warn"; title = `Already received · ${fmtDay(i.received_day)}`; }
        else if (d.where === "in_transit") { title = `Received · ${i.rto ? "RTO" : "customer return"} · in transit on Meesho`; lines.push(`It's with us now. Meesho still shows it in transit${i.expected_date ? ` (expected ${fmtDay(i.expected_date)})` : ""} — it moves to Delivered when ${cleanCourier(i.courier)} marks it delivered.`); }
        else if (d.where === "earlier") { kind = "warn"; title = `Received · from ${fmtDay(i.delivered_date)}'s list`; }
        else if (d.where === "later") { kind = "warn"; title = "Received · not on this day's list"; lines.push(`Sheet says delivered ${fmtDay(i.delivered_date)}.`); }
        out = { kind, title, lines, image_url: i.image_url, image_fallback_url: i.image_fallback_url, scanId: i.scan_id, damaged: i.damaged,
          label: [i.sku || i.suborder_no, i.awb].filter(Boolean).join(" · ") };
        scans.current += 1;
        setQueue((q) => q && addScan(q, i));
      }
      if (my === seq.current) setLatest(out);
      reloadSoon();
      return out;
    } catch {
      const out = { kind: "err", title: "Network error", lines: ["The scan was not recorded."] };
      if (my === seq.current) setLatest(out);
      return out;
    } finally { setBusy(false); }
  };

  // Damaged / tampered packet, and whether it was raised with the delivery boy.
  const mark = async (scanId, patch) => {
    const res = await fetch(`${API}/return-scan/${scanId}/`, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    }).catch(() => null);
    if (!res?.ok) { toast("Couldn't save that — try again.", "bad"); return; }
    const d = await res.json();
    const upd = (r) => (r.scan_id === scanId ? { ...r, ...d } : r);
    setQueue((q) => q && { ...q, items: q.items.map(upd), extra: (q.extra || []).map(upd), damaged: (q.damaged || []).map(upd),
      verified: (q.verified || []).map(upd), scanned: (q.scanned || []).map(upd), delivered: (q.delivered || []).map(upd) });
    setLatest((l) => (l && l.scanId === scanId ? { ...l, damaged: d.damaged } : l));
    load();
  };
  // {scanId?, code?, label} — the packet the Damaged dialog is open for.
  const [damageFor, setDamageFor] = useState(null);
  const markDamaged = async (scanId, on = true, label = "") => {
    if (!on) {
      if (!(await confirm("Take the damaged mark off this packet?"))) return null;
      return mark(scanId, { damaged: false });
    }
    setDamageFor({ scanId, label });
    return null;
  };
  // A packet on the list that arrived damaged: receive it and mark it in one go.
  const receiveDamaged = (row) => setDamageFor({ code: row.awb || row.suborder_no, label: [row.sku || row.suborder_no, row.awb].filter(Boolean).join(" · ") });
  const saveDamage = async (note) => {
    const f = damageFor;
    setDamageFor(null);
    if (f?.scanId) await mark(f.scanId, { damaged: true, note });
    else if (f?.code) await record(f.code, { damaged: true, note });
  };

  const undo = async (scanId) => {
    if (!(await confirm("Undo this scan? The return goes back to “to receive”."))) return;
    const res = await fetch(`${API}/return-scan/${scanId}/`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) { toast("Couldn't undo that — try again.", "bad"); return; }
    scans.current += 1;
    setQueue((q) => q && dropScan(q, scanId));
    setLatest((l) => (l && l.scanId === scanId ? null : l));
    load();
  };

  const today = queue?.today || todayISO();
  return { date, setDate: (d) => setPicked(d === today ? "" : d), today, queue, loading, latest, busy, record, undo, reload: load, mark, markDamaged,
    receiveDamaged, damageFor, closeDamage: () => setDamageFor(null), saveDamage };
}

// ── Live counts: the lists change the moment a scan lands; the counts follow them ──

/** The queue with one more scan in it: received now, off "to receive" / upcoming, on "in transit" if Meesho has it so. */
function addScan(q, i) {
  const row = { ...i, bucket: "scanned" };
  const scanned = [row, ...(q.scanned || []).filter((x) => x.scan_id !== i.scan_id)];
  const out = { ...q, scanned, upcoming: (q.upcoming || []).filter((x) => !i.id || x.id !== i.id) };
  const was = i.id && (q.upcoming || []).find((x) => x.id === i.id);
  if (was && q.summary) {
    // Off the way here: the server's counts (the list stops at 300) drop by one.
    const sm = q.summary;
    const less = (n) => Math.max(0, (n || 0) - 1);
    out.summary = { ...sm, upcoming: less(sm.upcoming), in_transit: less(sm.in_transit),
      ...(was.rto ? { upcoming_rto: less(sm.upcoming_rto) } : { upcoming_customer: less(sm.upcoming_customer) }) };
  }
  if (q.platform === "flipkart") {
    // Flipkart's tab: a parcel not on the day's list shows under "Not on list".
    const rest = (q.extra || []).filter((x) => x.scan_id !== i.scan_id);
    out.extra = i.on_list ? rest : [{ ...i, bucket: "extra" }, ...rest];
    if (i.id && q.summary && (q.missing || []).some((x) => x.id === i.id))
      out.summary = { ...(out.summary || q.summary), missing: Math.max(0, (q.summary.missing || 0) - 1) };
  }
  if (i.id) {
    out.items = (q.items || []).map((x) => (x.id === i.id ? { ...x, bucket: "received", scan_id: i.scan_id, received_day: i.received_day, received_at: i.received_at } : x));
    out.missing = (q.missing || []).filter((x) => x.id !== i.id);
    if (q.platform !== "flipkart" && i.meesho === "in_transit" && !(q.verified || []).some((x) => x.scan_id === i.scan_id))
      out.verified = [{ ...i, bucket: "verified" }, ...(q.verified || [])];
  }
  return out;
}

function dropScan(q, scanId) {
  const gone = (x) => x.scan_id !== scanId;
  return { ...q, scanned: (q.scanned || []).filter(gone), verified: (q.verified || []).filter(gone), delivered: (q.delivered || []).filter(gone),
    damaged: (q.damaged || []).filter(gone), extra: (q.extra || []).filter(gone),
    items: (q.items || []).map((x) => (x.scan_id === scanId ? { ...x, bucket: "pending", scan_id: null, received_day: null } : x)) };
}

const blankTile = (courier) => ({ courier, expected: 0, received: 0, left: 0, scanned: 0, scanned_rto: 0, scanned_customer: 0,
  scanned_delivered: 0, scanned_in_transit: 0, tracked: 0, tracked_delivered: 0, tracked_waiting: 0 });

/** Today's numbers worked out from the lists on screen — so a scan moves them at once, before the server is asked again. */
function liveSummary(queue) {
  const s = queue?.summary;
  if (!s) return null;
  const scanned = queue.scanned || [];
  const items = queue.items || [];
  const tiles = new Map();
  const tile = (name) => {
    const k = cleanCourier(name).toLowerCase();
    if (!tiles.has(k)) tiles.set(k, blankTile(cleanCourier(name)));
    return tiles.get(k);
  };
  // Over the last weeks (the server's): received in transit, and how many Meesho has since marked delivered.
  (s.by_courier || []).forEach((c) => { if (c.tracked) Object.assign(tile(c.courier), { tracked: c.tracked, tracked_delivered: c.tracked_delivered, tracked_waiting: c.tracked_waiting }); });
  items.forEach((i) => { const t = tile(i.courier); t.expected += 1; if (i.bucket === "received") t.received += 1; else t.left += 1; });
  scanned.forEach((r) => {
    const t = tile(r.courier);
    t.scanned += 1;
    if (r.id) t[r.rto ? "scanned_rto" : "scanned_customer"] += 1;
    if (r.meesho === "delivered") t.scanned_delivered += 1;
    else if (r.meesho === "in_transit") t.scanned_in_transit += 1;
  });
  const known = scanned.filter((r) => r.id);
  const received = items.filter((i) => i.bucket === "received").length;
  return {
    ...s,
    scanned: scanned.length,
    scanned_rto: known.filter((r) => r.rto).length,
    scanned_customer: known.filter((r) => !r.rto).length,
    scanned_unknown: scanned.length - known.length,
    scanned_delivered: scanned.filter((r) => r.meesho === "delivered").length,
    scanned_in_transit: scanned.filter((r) => r.meesho === "in_transit").length,
    expected: items.length, received, left: items.length - received,
    upcoming_due: (queue.upcoming || []).filter((r) => r.due && r.due !== "later").length,
    out_for_delivery: (queue.upcoming || []).filter((r) => r.due === "out_for_delivery").length,
    verified: (queue.verified || []).length,
    missing: (queue.missing || []).length,
    by_courier: [...tiles.values()].sort((a, b) => (b.scanned + b.expected) - (a.scanned + a.expected) || b.tracked - a.tracked || a.courier.localeCompare(b.courier)),
  };
}

function rowsFor(queue, tab) {
  if (!queue) return [];
  if (tab === "received") {
    // Everything received this day, plus the sheet's own returns received earlier (before Meesho marked them delivered).
    const scanned = queue.scanned || [];
    const ids = new Set(scanned.map((r) => r.scan_id));
    return [...scanned, ...(queue.items || []).filter((i) => i.bucket === "received" && !ids.has(i.scan_id))];
  }
  if (tab === "extra") return (queue.scanned || []).filter((r) => !r.id);
  if (tab === "upcoming") return queue.upcoming || [];
  if (tab === "verified") return queue.verified || [];
  if (tab === "delivered") return queue.delivered || [];
  if (tab === "missing") return queue.missing || [];
  if (tab === "damaged") return queue.damaged || [];
  return (queue.items || []).filter((i) => i.bucket === tab);
}

// ── Pieces ────────────────────────────────────────────────────────────────────

function ReturnRow({ r, desk, compact, showBusiness }) {
  const navigate = useNavigate();
  const t = courierTone(r.courier);
  let tag;
  if (r.bucket === "scanned") tag = <ScannedTag r={r} />;
  else if (r.bucket === "delivered") tag = <Badge tone="good">Received {fmtDay(r.received_day)} → delivered by {cleanCourier(r.courier)} {fmtDay(r.delivered_date)}</Badge>;
  else if (r.bucket === "received") tag = <Badge tone="good">{r.received_early ? "Verified early" : "Received"} {r.received_day ? fmtDay(r.received_day) : ""}</Badge>;
  else if (r.bucket === "upcoming") {
    const due = DUE[r.due] || DUE.later;
    tag = <Badge tone={due.tone}>{due.text}{r.expected_date && r.due !== "today" ? ` · ${fmtDay(r.expected_date)}` : ""}</Badge>;
  }
  else if (r.bucket === "verified") tag = <Badge tone="info">Received {r.received_day ? fmtDay(r.received_day) : ""} · in transit on Meesho</Badge>;
  else if (r.bucket === "extra") tag = <Badge tone={r.why === "unknown" ? "bad" : "info"}>{WHY[r.why] || "Extra"}</Badge>;
  else if (r.bucket === "missing") tag = <Badge tone="bad">Not received · delivered {fmtDay(r.delivered_date)}</Badge>;
  else if (r.bucket === "damaged") tag = <Badge tone="warn">Damaged · received {r.received_day ? fmtDay(r.received_day) : ""}</Badge>;
  else tag = <Badge>To receive</Badge>;
  const label = [r.sku || r.suborder_no, r.awb].filter(Boolean).join(" · ");
  const small = { minHeight: 36, fontSize: 13, padding: "6px 12px", borderRadius: R.md };

  const actions = [];
  if (r.bucket === "damaged") {
    actions.push(
      <Button icon="alert" key="rep" onClick={() => desk.mark(r.scan_id, { reported: !r.reported_at })} className="os-btn"
 variant={r.reported_at ? "secondary" : "primary"} size="sm" style={{ ...small, ...(r.reported_at ? { color: C.good, borderColor: C.goodLine } : {}) }}>
        {r.reported_at ? `✓ Marked tampered with delivery boy · ${fmtTime(r.reported_at)}` : "Mark tampered with delivery boy"}
      </Button>,
      <Button key="off" onClick={() => desk.markDamaged(r.scan_id, false)} className="os-btn" size="sm" style={small}>Not damaged</Button>,
    );
  } else if (r.scan_id) {
    actions.push(
      <Button icon="close" key="dmg" onClick={() => desk.markDamaged(r.scan_id, !r.damaged, label)} className="os-btn"
 size="sm" style={small}>
        {r.damaged ? "Not damaged" : "Damaged / tampered"}
      </Button>,
      <Button key="undo" onClick={() => desk.undo(r.scan_id)} className="os-btn" size="sm" style={small}>Undo scan</Button>,
    );
  } else if ((r.bucket === "pending" || r.bucket === "missing" || r.bucket === "upcoming") && (r.awb || r.suborder_no)) {
    actions.push(
      <Button icon="alert" key="rcv" onClick={() => desk.receiveDamaged(r)} className="os-btn"
 size="sm" style={small}>Received damaged</Button>,
    );
  }

  // A return to claim for — damaged, missing, or anything received that's ours: straight to Raise Return Claim.
  if (r.id && (r.awb || r.suborder_no) && (r.damaged || ["missing", "damaged", "received", "scanned", "delivered"].includes(r.bucket))) {
    actions.push(
      <Button icon="mail" key="claim" onClick={() => navigate(`/return-claim?code=${encodeURIComponent(r.awb || r.suborder_no)}`)} className="os-btn"
 size="sm" style={small}>Raise claim</Button>,
    );
  }

  return (
    <div style={{ padding: compact ? "11px 12px" : "12px 16px", borderBottom: `1px solid ${C.sunken}`,
      background: r.bucket === "missing" ? C.badSoft : r.damaged && r.bucket !== "damaged" ? C.warnSoft : C.surface }}>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Photo url={r.image_url} fallback={r.image_fallback_url} size={compact ? 46 : 52} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
            <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.sku || r.suborder_no || "—"}</span>
            {r.qty ? <Badge tone="brand" style={{ flexShrink: 0 }}>×{r.qty}</Badge> : null}
            {r.id && <span style={{ fontSize: 11, fontWeight: 700, borderRadius: R.sm, padding: "0 5px", flexShrink: 0,
              color: r.rto ? C.bad : C.bad, background: r.rto ? C.badSoft : C.warnSoft, border: `1px solid ${r.rto ? C.badLine : C.warnLine}` }}>{r.rto ? "RTO" : "Customer"}</span>}
          </div>
          <div style={{ fontSize: 13, color: C.ink2, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            <span style={{ fontWeight: 600, color: t.fg, background: t.bg, border: `1px solid ${t.border}`, borderRadius: R.sm, padding: "0 6px", marginRight: 6 }}>{cleanCourier(r.courier)}</span>
            {[showBusiness && r.business_name, r.awb, r.suborder_no !== r.sku ? r.suborder_no : null].filter(Boolean).join(" · ")}
          </div>
          {r.return_reason && !compact && <div style={{ fontSize: 12, color: C.muted, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.return_reason}</div>}
          {r.damaged && r.damage_note && <div style={{ fontSize: 13, color: C.warn, marginTop: 3, fontWeight: 600 }}>{r.damage_note}</div>}
          {compact && <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 5 }}>{tag}{r.damaged && r.bucket !== "damaged" && <Badge tone="warn">Damaged</Badge>}</div>}
        </div>
        {!compact && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end", flexShrink: 0 }}>
            {tag}
            {r.damaged && r.bucket !== "damaged" && <Badge tone="warn">Damaged</Badge>}
            {actions.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>{actions}</div>}
          </div>
        )}
      </div>
      {compact && actions.length > 0 && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, paddingLeft: 58 }}>{actions}</div>}
    </div>
  );
}

/** A parcel received this day: when, and where Meesho has it — delivered back by the courier, or still in transit. */
function ScannedTag({ r }) {
  const at = r.received_at ? fmtTime(r.received_at) : "";
  if (!r.id) return <Badge tone="bad">Not recognised · keep aside{at ? ` · ${at}` : ""}</Badge>;
  let meesho;
  if (r.meesho === "delivered") {
    meesho = r.on_list || !r.delivered_date ? <Badge tone="good">Delivered · {cleanCourier(r.courier)}</Badge>
      : <Badge tone="warn">Delivered {fmtDay(r.delivered_date)} on Meesho</Badge>;
  } else if (r.meesho === "in_transit") meesho = <Badge tone="info">In transit on Meesho</Badge>;
  else meesho = <Badge tone="bad">Meesho: {r.meesho}</Badge>;
  return <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}><Badge tone="good">Received {at}</Badge>{meesho}</span>;
}

/**
 * One card per courier: received at the desk this day (RTO / customer), where
 * Meesho has those (delivered or still in transit), the Delivered sheet's own
 * count, and — over the last weeks — returns received in transit that the
 * courier has since marked delivered.
 */
function CourierCards({ couriers, active, onPick, compact }) {
  if (!couriers?.length) return null;
  const line = (color, text) => <span style={{ fontSize: 12, fontWeight: 600, color, lineHeight: 1.35 }}>{text}</span>;
  return (
    <div style={{ display: "grid", gap: compact ? 8 : 10, gridTemplateColumns: compact ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fill, minmax(200px, 1fr))" }}>
      {couriers.map((c) => {
        const t = courierTone(c.courier);
        const on = active === c.courier;
        const done = c.expected > 0 && c.left === 0;
        return (
          <button key={c.courier} onClick={() => onPick(on ? null : c.courier)} aria-pressed={on} className="os-btn"
            style={{ textAlign: "left", cursor: "pointer", minWidth: 0, background: on ? t.bg : C.surface,
              border: `2px solid ${on ? t.solid : t.border}`, borderRadius: R.lg,
              padding: compact ? "8px 12px 10px" : "10px 14px 12px", display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: compact ? 13 : 14, fontWeight: 700, color: t.fg, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.courier}</span>
            <span style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
              <span style={{ fontWeight: 700, fontSize: compact ? 32 : 36, lineHeight: 1, color: C.ink }}>{c.scanned}</span>
              <span style={{ fontSize: 12, fontWeight: 600, color: C.muted }}>received</span>
            </span>
            {c.scanned > 0 && (c.scanned_rto + c.scanned_customer) > 0 && line(C.ink2, `${c.scanned_rto} RTO · ${c.scanned_customer} customer`)}
            {c.scanned > 0 && (c.scanned_delivered > 0 || c.scanned_in_transit > 0) && line(C.ink2,
              [c.scanned_delivered && `${c.scanned_delivered} delivered`, c.scanned_in_transit && `${c.scanned_in_transit} in transit`].filter(Boolean).join(" · ") + " on Meesho")}
            {c.expected > 0 && line(done ? C.good : C.bad, done ? `✓ Sheet: all ${c.expected} received` : `Sheet: ${c.received}/${c.expected} · ${c.left} to receive`)}
            {c.tracked > 0 && line("#7C3AED", `Received in transit: ${c.tracked_delivered}/${c.tracked} delivered since`)}
          </button>
        );
      })}
    </div>
  );
}

/** The day in two lines: everything received (RTO / customer, where Meesho has it), then the Delivered sheet's check. */
function MatchLine({ s }) {
  const done = s.expected > 0 && s.left === 0;
  const pct = s.expected ? Math.min(100, (s.received / s.expected) * 100) : 0;
  const chip = (bg, fg, text) => <span style={{ background: bg, color: fg, borderRadius: R.full, padding: "2px 9px", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>{text}</span>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: C.ink, marginRight: 4 }}>
          <span style={{ fontSize: 24, color: C.ink }}>{s.scanned}</span>
          <span style={{ color: C.muted }}> received</span>
        </span>
        {chip("#FEF2F2", "#B91C1C", `${s.scanned_rto} RTO`)}
        {chip("#FFF7ED", "#9A3412", `${s.scanned_customer} customer return`)}
        {s.scanned_unknown > 0 && chip(C.sunken, C.ink2, `${s.scanned_unknown} not recognised`)}
        {s.scanned_in_transit > 0 && chip("#EFF6FF", "#1D4ED8", `${s.scanned_in_transit} still in transit`)}
      </div>
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", alignItems: "baseline", fontSize: 13, fontWeight: 600 }}>
          <span style={{ color: C.ink2 }}>
            Delivered sheet: <b style={{ color: C.ink }}>{s.received}</b> of {s.expected} received
            {s.expected > 0 && <span style={{ color: C.muted, fontWeight: 500 }}> · {s.rto} RTO · {s.customer} customer</span>}
          </span>
          <span style={{ fontWeight: 600, color: s.expected === 0 ? C.muted : done ? C.good : C.brand }}>
            {s.expected === 0 ? "No sheet for this day" : done ? "✓ Matches the sheet" : `${s.left} still to receive`}
          </span>
        </div>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={s.expected} aria-valuenow={s.received} aria-label="Delivered sheet received"
          style={{ height: 8, borderRadius: R.full, background: C.sunken, overflow: "hidden", marginTop: 6 }}>
          <div style={{ height: "100%", width: `${pct}%`, background: C.good, borderRadius: R.full }} />
        </div>
      </div>
    </div>
  );
}

function MissingBanner({ n, onOpen, compact }) {
  if (!n) return null;
  return (
    <button onClick={onOpen} className="os-btn" style={{ textAlign: "left", cursor: "pointer", background: C.badSoft,
      border: `1px solid ${C.badLine}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px", color: C.bad, display: "flex", gap: 10, alignItems: "center" }}>
      <Icon name="alert" size={24} />
      <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{n} return{n === 1 ? "" : "s"} delivered on earlier days never received — check, raise a claim</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>View →</span>
    </button>
  );
}

const sameCourier = (a, b) => cleanCourier(a).toLowerCase() === cleanCourier(b).toLowerCase();

function useDeskView(queue) {
  const [tab, setTab] = useState("received");
  const [courier, setCourier] = useState(null);
  const keep = useCallback((r) => !courier || sameCourier(r.courier, courier), [courier]);
  const counts = useMemo(() => {
    const out = {};
    TABS.forEach((t) => { out[t.key] = rowsFor(queue, t.key).filter(keep).length; });
    return out;
  }, [queue, keep]);
  const shown = rowsFor(queue, tab).filter(keep);
  const summary = useMemo(() => liveSummary(queue), [queue]);
  return { tab, setTab, courier, setCourier, counts, shown, summary };
}

const EMPTY = {
  pending: "Every return on the sheet for this day is received. 🎉",
  received: "Nothing received yet for this day — scan a returned parcel.",
  extra: "Every parcel scanned is a return of ours.",
  upcoming: "No returns on the way — everything Meesho shows in transit is received.",
  verified: "Nothing waiting on Meesho — every return received is marked delivered.",
  delivered: "None yet — returns received while still in transit show here once Meesho marks them delivered.",
  missing: "No returns missing. 🎉",
  damaged: "No damaged packets.",
};

/** Returns Meesho shows out for delivery or due — scan them as the delivery boy hands them over. */
function UpcomingBanner({ s, onOpen, compact }) {
  if (!s?.upcoming_due) return null;
  return (
    <button onClick={onOpen} className="os-btn" style={{ textAlign: "left", cursor: "pointer", background: C.infoSoft,
      border: `1px solid ${C.info}`, borderRadius: R.lg, padding: compact ? "8px 12px" : "10px 14px", color: C.info, display: "flex", gap: 10, alignItems: "center" }}>
      <Icon name="truck" size={24} />
      <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>
        {s.upcoming_due} upcoming return{s.upcoming_due === 1 ? "" : "s"} due{s.out_for_delivery ? ` (${s.out_for_delivery} out for delivery)` : ""}{s.upcoming_rto != null ? ` · ${s.upcoming_rto} RTO, ${s.upcoming_customer} customer on the way` : ""} — scan each as it's handed over
      </span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>View →</span>
    </button>
  );
}

// ── Phone ─────────────────────────────────────────────────────────────────────

function MobileDesk({ desk, businesses, onScopeChanged, multi, platform, setPlatform }) {
  const { queue, loading, latest, busy, record } = desk;
  const v = useDeskView(queue);
  const [camera, setCamera] = useState(false);
  const [typed, setTyped] = useState("");
  const s = v.summary;
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);
  const submit = () => { if (typed.trim()) { record(typed); setTyped(""); } };

  return (
    <div className="os-desk" style={{ position: "fixed", inset: 0, zIndex: 3000, background: C.subtle, display: "flex", flexDirection: "column",
      height: "100dvh", paddingTop: "env(safe-area-inset-top)" }}>
      <style>{DESK_CSS}</style>
      <DamageDialog desk={desk} />
      {camera && (
        <BarcodeScanner continuous title="Receive Meesho returns" hint="Scan each returned parcel — delivered or still upcoming — keep scanning"
          progress={s ? { done: s.scanned, total: s.scanned + s.left + s.upcoming_due, label: `Received · ${s.scanned_rto} RTO · ${s.scanned_customer} customer` } : null}
          latest={latest} busy={busy} onDetected={(code) => record(code)} onClose={() => setCamera(false)}
          latestAction={<DamageLatest desk={desk} dark />} />
      )}
      <MobileTop desk={desk} businesses={businesses} onScopeChanged={onScopeChanged} platform={platform} setPlatform={setPlatform} />
      <div style={{ padding: "8px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        <LatestPanel latest={latest} busy={busy} minHeight={76} idle="Scan a returned parcel — the result shows here." />
        {latest?.scanId && !busy && <div style={{ marginTop: 8 }}><DamageLatest desk={desk} /></div>}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          {loading && !queue ? (
            <Loading />
          ) : (
            <>
              <DamagedBanner n={s?.damaged_unreported} onOpen={() => v.setTab("damaged")} compact />
              <UpcomingBanner s={s} onOpen={() => v.setTab("upcoming")} compact />
              <MissingBanner n={s?.missing} onOpen={() => v.setTab("missing")} compact />
              <CourierCards couriers={s?.by_courier} active={v.courier} onPick={v.setCourier} compact />
              <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.lg, padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
                {s && <MatchLine s={s} />}
                <StatTabs tabs={TABS} tab={v.tab} onPick={v.setTab} counts={v.counts} tones={TONES} compact columns={4} />
                {v.courier && (
                  <Button icon="truck" onClick={() => v.setCourier(null)} className="os-btn" variant="soft" size="sm" style={{ alignSelf: "flex-start" }}>{v.courier} · all couriers ✕</Button>
                )}
              </div>
            </>
          )}
        </div>
        <div style={{ background: C.surface, borderTop: `1px solid ${C.line}` }}>
          {v.shown.length === 0
            ? <div style={{ textAlign: "center", padding: 36, color: C.muted, fontSize: 14 }}>{(s?.expected || v.tab !== "pending") ? EMPTY[v.tab] : "No returns on the Delivered sheet for this day — upload it on Returns & Claims."}</div>
            : v.shown.map((r) => <ReturnRow key={`${r.id}-${r.scan_id}`} r={r} compact showBusiness={multi} desk={desk} />)}
        </div>
      </div>
      <MobileScanBar onCamera={() => setCamera(true)} typed={typed} setTyped={setTyped} submit={submit}
        placeholder="Type AWB / sub-order / order no" />
    </div>
  );
}

/** The phone desk's top: menu, title and day, businesses, and the Meesho / Flipkart switch. */
export function MobileTop({ desk, businesses, onScopeChanged, platform, setPlatform }) {
  return (
    <div style={{ background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
      <div style={{ padding: "6px 10px", display: "flex", alignItems: "center", gap: 6 }}>
        <button onClick={() => window.dispatchEvent(new Event("app:open-menu"))} aria-label="Menu — other tabs" className="os-btn"
          style={{ background: "none", border: "none", width: 44, height: 44, cursor: "pointer", lineHeight: 0, color: C.ink2, flexShrink: 0 }}>
          <Icon name="menu" />
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: C.ink, whiteSpace: "nowrap" }}>Receive returns</div>
          <DaySelect desk={desk} style={{ border: "none", background: "none", fontSize: 13, color: C.ink2, fontWeight: 600, padding: 0, maxWidth: "100%" }} />
        </div>
        <DeskBusinesses desk={businesses} onChanged={onScopeChanged} compact />
      </div>
      <div style={{ padding: "0 10px 8px" }}><PlatformTabs platform={platform} onPick={setPlatform} compact /></div>
    </div>
  );
}

/** The phone desk's bottom: the camera scan button and a box to type a code. */
export function MobileScanBar({ onCamera, typed, setTyped, submit, placeholder, label = "Scan return" }) {
  return (
    <div style={{ flexShrink: 0, padding: "8px 10px calc(8px + env(safe-area-inset-bottom))", borderTop: `1px solid ${C.line}`, background: C.surface, display: "flex", flexDirection: "column", gap: 8 }}>
      <Button onClick={onCamera} className="os-btn" variant="primary" size="lg" block>
        <Icon name="scan" size={24} style={{ verticalAlign: "-7px" }} />&nbsp;{label}
      </Button>
      <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={placeholder} aria-label={placeholder}
        onKeyDown={(e) => { if (e.key === "Enter") submit(); }} enterKeyHint="go" autoComplete="off" className="os-in"
        style={{ ...S.inp, fontFamily: MONO, minHeight: 48, fontSize: 16 }} />
    </div>
  );
}

// ── Tablet & desktop ──────────────────────────────────────────────────────────

/** The scan box with the last result — a side column on a wide screen, a full-width card on a tablet. */
export function ScanPanel({ desk, input, scan, setScan, submit, refocus, placeholder, idle, footer, wide, accent = C.brand }) {
  const { latest, busy } = desk;
  const box = (
    <div style={{ position: "relative" }}>
      <Icon name="scan" size={24} style={{ position: "absolute", left: 13, top: "50%", transform: "translateY(-50%)", color: accent }} />
      <input ref={input} value={scan} onChange={(e) => setScan(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
        onBlur={(e) => { if (!e.relatedTarget) refocus(); }}
        placeholder={placeholder} aria-label={placeholder} autoComplete="off" spellCheck={false} className="os-in"
        style={{ ...S.inp, width: "100%", boxSizing: "border-box", fontSize: 20, fontFamily: MONO, fontWeight: 600,
          padding: "16px 16px 16px 52px", background: C.brandSoft, borderColor: C.brandLine }} />
    </div>
  );
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Scan a returned parcel</div>
      {wide ? (
        <>
          {box}
          <LatestPanel latest={latest} busy={busy} minHeight={150} idle={idle} />
          <DamageLatest desk={desk} />
          {footer}
        </>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: 14, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>{box}<DamageLatest desk={desk} />{footer}</div>
          <LatestPanel latest={latest} busy={busy} minHeight={120} idle={idle} />
        </div>
      )}
    </Card>
  );
}

/** The page's title row and the Meesho / Flipkart switch. */
export function DeskHeader({ desk, businesses, onScopeChanged, platform, setPlatform, note, extra }) {
  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 320px" }}>
          <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>Return scan</h1>
          <p style={{ fontSize: 13, color: C.muted, marginTop: 3, maxWidth: 760 }}>{note}</p>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          {extra}
          <DeskBusinesses desk={businesses} onChanged={onScopeChanged} />
          <DaySelect desk={desk} style={{ ...S.inp, width: "auto", fontWeight: 600 }} />
        </div>
      </div>
      <div style={{ maxWidth: 560 }}><PlatformTabs platform={platform} onPick={setPlatform} /></div>
    </>
  );
}

function DesktopDesk({ desk, businesses, onScopeChanged, multi, platform, setPlatform }) {
  const { queue, loading, record, reload } = desk;
  const v = useDeskView(queue);
  const wide = useWide();
  const [scan, setScan] = useState("");
  const input = useRef(null);
  const refocus = useCallback(() => setTimeout(() => input.current?.focus({ preventScroll: true }), 0), []);
  useEffect(() => { refocus(); }, [refocus]);
  const s = v.summary;
  const submit = async () => { const code = scan.trim(); if (!code) return; setScan(""); await record(code); refocus(); };

  const footer = s && (
    <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6 }}>
      Received: <b style={{ color: C.ink }}>{s.scanned}</b> ({s.scanned_rto} RTO · {s.scanned_customer} customer{s.scanned_unknown ? ` · ${s.scanned_unknown} not recognised` : ""})
      {s.damaged ? <> · damaged <b style={{ color: C.warn }}>{s.damaged}</b>{s.damaged_unreported ? ` (${s.damaged_unreported} to raise with delivery boys)` : ""}</> : null}
      <br />Upcoming: <b style={{ color: C.ink }}>{s.upcoming}</b>{s.out_for_delivery ? <> (<b>{s.out_for_delivery}</b> out for delivery)</> : null}
      {" "}· received, in transit on Meesho: <b style={{ color: C.brand }}>{s.verified}</b>
      {s.tracked_delivered ? <> · delivered since: <b style={{ color: C.good }}>{s.tracked_delivered}</b></> : null}
      <br />Missing earlier: <b style={{ color: s.missing ? C.bad : C.ink }}>{s.missing}</b>
    </div>
  );
  const panel = (
    <ScanPanel desk={desk} input={input} scan={scan} setScan={setScan} submit={submit} refocus={refocus} wide={wide} footer={footer}
      placeholder="Scan or type AWB / sub-order / order no…" idle="Scan a returned parcel — whether it's on the day's sheet shows here." />
  );
  const couriers = (
    <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Received by courier · {fmtDay(desk.date)}</span>
      {s?.by_courier?.length
        ? <CourierCards couriers={s.by_courier} active={v.courier} onPick={(c) => { v.setCourier(c); refocus(); }} />
        : <div style={{ fontSize: 13, color: C.muted }}>Nothing received yet for {fmtDay(desk.date)}, and no Delivered sheet for it — scan a returned parcel.</div>}
      {s && <MatchLine s={s} />}
    </Card>
  );
  const list = (
    <Card pad={false}>
      <div style={{ padding: 14, borderBottom: `1px solid ${C.sunken}`, display: "flex", flexDirection: "column", gap: 10 }}>
        <StatTabs tabs={TABS} tab={v.tab} onPick={(k) => { v.setTab(k); refocus(); }} counts={v.counts} tones={TONES} columns={wide ? 8 : 4} />
        <div style={{ display: "flex", gap: 8, alignItems: "center", minHeight: 32, flexWrap: "wrap" }}>
          {v.courier
            ? <Button icon="truck" onClick={() => v.setCourier(null)} className="os-btn" variant="soft" size="sm">{v.courier} · all couriers ✕</Button>
            : <span style={{ fontSize: 13, color: C.muted }}>Showing {v.shown.length} · all couriers</span>}
          <Button onClick={() => { reload(); refocus(); }} className="os-btn" size="sm" style={{ marginLeft: "auto" }}>
            <Icon name="refresh" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Refresh
          </Button>
        </div>
      </div>
      {loading && !queue
        ? <Loading />
        : v.shown.length === 0
          ? <div style={{ textAlign: "center", padding: 44, color: C.muted, fontSize: 14 }}>{EMPTY[v.tab]}</div>
          : v.shown.map((r) => <ReturnRow key={`${r.id}-${r.scan_id}`} r={r} showBusiness={multi} desk={desk} />)}
    </Card>
  );

  return (
    <div className="os-desk" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <style>{DESK_CSS}</style>
      <DeskHeader desk={desk} businesses={businesses} onScopeChanged={onScopeChanged} platform={platform} setPlatform={setPlatform}
        note="Scan every returned Meesho parcel as it's handed over — it counts at once and is ticked off the Delivered sheet. One Meesho still shows in transit waits under In transit until the courier marks it delivered. Refreshes by itself." />
      <DamageDialog desk={desk} />
      <DamagedBanner n={s?.damaged_unreported} onOpen={() => v.setTab("damaged")} />
      <UpcomingBanner s={s} onOpen={() => { v.setTab("upcoming"); refocus(); }} />
      <MissingBanner n={s?.missing} onOpen={() => { v.setTab("missing"); refocus(); }} />
      {wide ? (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(360px, 420px)", gap: 20, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>{couriers}{list}</div>
          <div style={{ position: "sticky", top: 12 }}>{panel}</div>
        </div>
      ) : (
        <>{panel}{couriers}{list}</>
      )}
    </div>
  );
}

function readPlatform() {
  try {
    const p = new URLSearchParams(window.location.search).get("p") || localStorage.getItem(PLATFORM_KEY);
    return p === "flipkart" ? "flipkart" : "meesho";
  } catch { return "meesho"; }
}

export function ReturnDeskTab() {
  const isMobile = useIsMobile();
  const [platform, setPlatformState] = useState(readPlatform);
  const setPlatform = (p) => {
    setPlatformState(p);
    try {
      localStorage.setItem(PLATFORM_KEY, p);
      const u = new URL(window.location.href);
      u.searchParams.set("p", p);
      window.history.replaceState(window.history.state, "", u);
    } catch { /* the choice still holds for now */ }
  };
  const desk = useReturnDesk(platform);
  const businesses = useDeskBusinesses();
  const onScopeChanged = () => desk.reload();
  const props = { desk, businesses, onScopeChanged, multi: (businesses.info?.selected?.length || 0) > 1, platform, setPlatform };
  if (platform === "flipkart") return isMobile ? <FlipkartMobile {...props} /> : <FlipkartDesktop {...props} />;
  return isMobile ? <MobileDesk {...props} /> : <DesktopDesk {...props} />;
}
