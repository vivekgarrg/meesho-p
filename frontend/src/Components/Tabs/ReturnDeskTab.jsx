import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Badge, Card, EmptyState, Stack, confirm, toast } from "../../ui";
import { API } from "../../lib/apiBase";
import { CourierCards, DeskProgress, cleanCourier, fmtDay, fmtTime, useDeskBusinesses } from "../shared/ScanDesk";
import { ReturnDesk, ReturnRow, todayISO } from "./ReturnDeskParts";
import { FlipkartReturns, fkResult } from "./FlipkartReturnDesk";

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
const LIVE_EVERY = 20000;   // ms — the desk refreshes itself this often while it's on screen
const DUE = {
  out_for_delivery: { text: "Out for delivery", tone: "warn" },
  overdue: { text: "Overdue", tone: "bad" },
  today: { text: "Due today", tone: "info" },
  later: { text: "Expected", tone: "neutral" },
};
const WHY = {
  early: "Arrived early: the sheet still shows it in transit",
  earlier: "From an earlier day's list",
  later: "Sheet says delivered on a later day",
  unknown: "Not recognised, keep aside",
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
        out = { kind: "warn", title: `${other} return: received, and counted under ${other}`,
          lines: [`${i.sku || i.suborder_no} × ${i.qty || 1}`, [i.awb, i.order_no, i.courier, i.business_name].filter(Boolean).join(" · "),
            `Switch to ${other} to see it on that day's list.`],
          image_url: i.image_url, image_fallback_url: i.image_fallback_url, scanId: i.scan_id, damaged: i.damaged,
          label: [i.sku || i.suborder_no, i.awb].filter(Boolean).join(" · ") };
        navigator.vibrate?.([80, 60, 80]);
      } else if (platform === "flipkart") {
        out = fkResult(d, code);
        scans.current += 1;
        setQueue((q) => q && addScan(q, d.item));
      } else if (!d.matched) {
        out = { kind: "err", title: "Not recognised. Keep it aside", lines: [code, "No Meesho return of any business here matches this code yet. It's counted, and links up by itself once the returns sync brings it in."],
          scanId: d.item?.scan_id, damaged: d.item?.damaged, label: code };
        navigator.vibrate?.([120, 80, 120]);
        scans.current += 1;
        setQueue((q) => q && addScan(q, d.item));
      } else {
        const i = d.item;
        const lines = [`${i.sku || i.suborder_no} × ${i.qty || 1}`, [i.courier, i.rto ? "RTO" : "Customer return", i.business_name].filter(Boolean).join(" · ")];
        if (i.return_reason) lines.push(i.return_reason);
        let kind = "ok"; let title = `Received: ${i.rto ? "RTO" : "customer return"}`;
        if (d.already_scanned) { kind = "warn"; title = `Already received on ${fmtDay(i.received_day)}`; }
        else if (d.where === "in_transit") { title = `Received: ${i.rto ? "RTO" : "customer return"}, in transit on Meesho`; lines.push(`It's with us now. Meesho still shows it in transit${i.expected_date ? ` (expected ${fmtDay(i.expected_date)})` : ""} — it moves to Delivered when ${cleanCourier(i.courier)} marks it delivered.`); }
        else if (d.where === "earlier") { kind = "warn"; title = `Received, from ${fmtDay(i.delivered_date)}'s list`; }
        else if (d.where === "later") { kind = "warn"; title = "Received, but not on this day's list"; lines.push(`Sheet says delivered ${fmtDay(i.delivered_date)}.`); }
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
      if (!(await confirm({ title: "Take the damaged mark off this packet?", action: "Take it off" }))) return null;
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
    if (!(await confirm({ title: "Undo this scan?", body: "The return goes back to “To receive”.", action: "Undo scan" }))) return;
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

// ── The screen ────────────────────────────────────────────────────────────────

const sameCourier = (a, b) => cleanCourier(a).toLowerCase() === cleanCourier(b).toLowerCase();

const EMPTY = {
  pending: { icon: "checkCircle", title: "Every return on the sheet for this day is received" },
  received: { title: "Nothing received yet for this day", children: "Scan a returned parcel to start." },
  extra: { icon: "checkCircle", title: "Every parcel scanned is a return of ours" },
  upcoming: { title: "No returns on the way", children: "Everything Meesho shows in transit is received." },
  verified: { title: "Nothing waiting on Meesho", children: "Every return received is marked delivered." },
  delivered: { title: "None yet", children: "Returns received while still in transit show here once Meesho marks them delivered." },
  missing: { icon: "checkCircle", title: "No returns missing" },
  damaged: { icon: "checkCircle", title: "No damaged packets" },
};
const TAB_DESC = {
  received: "Everything received this day.",
  pending: "On the Delivered sheet for this day, and not scanned yet.",
  verified: "Received here, but Meesho still shows them on the way.",
  delivered: "Received while in transit, and marked delivered by Meesho since.",
  upcoming: "On their way back. Scan each one as the delivery boy hands it over.",
  extra: "Scanned parcels that match no return of ours. Keep them aside.",
  missing: "Delivered on an earlier day according to Meesho, but never received here. Check, then raise a claim.",
  damaged: "Raise these with the delivery boy in the evening.",
};

function rowBadges(r) {
  if (r.bucket === "scanned") return <ScannedBadges r={r} />;
  if (r.bucket === "delivered") return <Badge tone="good">Received {fmtDay(r.received_day)}, delivered on Meesho {fmtDay(r.delivered_date)}</Badge>;
  if (r.bucket === "received") return <Badge tone="good">{r.received_early ? "Received early" : "Received"} {r.received_day ? fmtDay(r.received_day) : ""}</Badge>;
  if (r.bucket === "upcoming") {
    const due = DUE[r.due] || DUE.later;
    return <Badge tone={due.tone}>{due.text}{r.expected_date && r.due !== "today" ? `, ${fmtDay(r.expected_date)}` : ""}</Badge>;
  }
  if (r.bucket === "verified") return <Badge tone="info">Received {r.received_day ? fmtDay(r.received_day) : ""}, in transit on Meesho</Badge>;
  if (r.bucket === "extra") return <Badge tone={r.why === "unknown" ? "bad" : "info"}>{WHY[r.why] || "Extra"}</Badge>;
  if (r.bucket === "missing") return <Badge tone="bad">Not received, delivered {fmtDay(r.delivered_date)}</Badge>;
  if (r.bucket === "damaged") return <Badge tone="warn">Damaged, received {r.received_day ? fmtDay(r.received_day) : ""}</Badge>;
  return <Badge>To receive</Badge>;
}

/** A parcel received this day: when, and where Meesho has it — delivered back by the courier, or still in transit. */
function ScannedBadges({ r }) {
  const at = r.received_at ? fmtTime(r.received_at) : "";
  if (!r.id) return <Badge tone="bad">Not recognised, keep aside{at ? `, ${at}` : ""}</Badge>;
  return (
    <>
      <Badge tone="good">Received {at}</Badge>
      {r.meesho === "delivered" ? (r.on_list || !r.delivered_date ? <Badge tone="good">Delivered on Meesho</Badge> : <Badge tone="warn">Delivered on Meesho {fmtDay(r.delivered_date)}</Badge>)
        : r.meesho === "in_transit" ? <Badge tone="info">In transit on Meesho</Badge> : <Badge tone="bad">Meesho: {r.meesho}</Badge>}
    </>
  );
}

/** Meesho's returns: received (whatever Meesho says yet), checked against the Delivered sheet, and what's still coming or missing. */
function MeeshoDesk({ desk, multi, ...frame }) {
  const { queue } = desk;
  const [tab, setTab] = useState("received");
  const [courier, setCourier] = useState(null);
  const keep = useCallback((r) => !courier || sameCourier(r.courier, courier), [courier]);
  const s = useMemo(() => liveSummary(queue), [queue]);
  const counts = useMemo(() => Object.fromEntries(TABS.map((t) => [t.key, rowsFor(queue, t.key).filter(keep).length])), [queue, keep]);
  const rows = rowsFor(queue, tab).filter(keep);
  const sub = !s ? {} : {
    received: [`${s.scanned_rto} RTO`, `${s.scanned_customer} customer`].join(", "),
    pending: !s.expected ? "no sheet for this day" : s.left ? `of ${s.expected} on the sheet` : "matches the sheet",
    verified: "on Meesho",
    delivered: "since received",
    upcoming: s.upcoming_due ? `${s.upcoming_due} due${s.out_for_delivery ? `, ${s.out_for_delivery} out for delivery` : ""}` : "none due yet",
    extra: "keep aside",
    missing: s.missing ? "check and claim" : "from earlier days",
    damaged: s.damaged_unreported ? `${s.damaged_unreported} to raise` : "all raised",
  };
  const TONE = { extra: "bad", missing: "bad", damaged: s?.damaged_unreported ? "warn" : undefined };
  const couriers = (s?.by_courier || []).map((c) => ({
    courier: c.courier, value: c.scanned, unit: "received", done: c.received, total: c.expected || null, left: c.left,
    lines: [
      c.scanned_rto + c.scanned_customer > 0 && `${c.scanned_rto} RTO, ${c.scanned_customer} customer`,
      c.expected > 0 && `Delivered sheet: ${c.received} of ${c.expected}`,
      (c.scanned_delivered > 0 || c.scanned_in_transit > 0) && `On Meesho: ${[c.scanned_delivered && `${c.scanned_delivered} delivered`, c.scanned_in_transit && `${c.scanned_in_transit} in transit`].filter(Boolean).join(", ")}`,
      c.tracked > 0 && `Received in transit: ${c.tracked_delivered} of ${c.tracked} delivered since`,
    ],
  }));
  const board = (
    <Card title="Received by courier" desc={fmtDay(desk.date)}>
      <Stack gap={16}>
        {s?.expected > 0 && <DeskProgress done={s.received} total={s.expected} left={s.left} doneWord="on the Delivered sheet received" leftWord="to receive" allDone="Matches the sheet"
          facts={[`${s.rto} RTO, ${s.customer} customer on the sheet`, s.scanned_unknown > 0 && <span className="desk-bad">{s.scanned_unknown} not recognised</span>]} />}
        {couriers.length ? <CourierCards couriers={couriers} active={courier} onPick={setCourier} leftWord="to receive" doneWord="All received" />
          : <EmptyState compact icon="returns" title={`Nothing received yet for ${fmtDay(desk.date)}`}>There's no Delivered sheet for this day either. Scan a returned parcel to start.</EmptyState>}
      </Stack>
    </Card>
  );
  return (
    <ReturnDesk {...frame} desk={desk} desc="Scan every returned parcel as it's handed over. It counts at once and is ticked off Meesho's Delivered sheet."
      tabs={TABS.map((t) => ({ ...t, n: counts[t.key], sub: sub[t.key], tone: TONE[t.key], desc: TAB_DESC[t.key] }))} tab={tab} setTab={setTab}
      board={board} courier={courier} clearCourier={() => setCourier(null)} rows={rows}
      empty={tab === "pending" && !s?.expected ? { title: "No returns on the Delivered sheet for this day", children: "Upload the sheet on Returns & claims to check the day against it." } : EMPTY[tab]}
      row={(r) => (
        <ReturnRow key={`${r.id}-${r.scan_id}`} r={r} desk={desk} showBusiness={multi} badges={rowBadges(r)} codes={[r.suborder_no !== r.sku && r.suborder_no]}
          canReceive={["pending", "missing", "upcoming"].includes(r.bucket) && (r.awb || r.suborder_no)}
          claim={r.id && (r.awb || r.suborder_no) && (r.damaged || ["missing", "damaged", "received", "scanned", "delivered"].includes(r.bucket))
            ? { to: `/return-claim?code=${encodeURIComponent(r.awb || r.suborder_no)}`, label: "Raise claim" } : null} />
      )}
      scan={{ title: "Scan a returned parcel", placeholder: "Scan or type AWB, sub-order or order no.", idle: "Scan a returned parcel. Whether it's on the day's sheet shows here.",
        hint: "Scan each returned parcel, delivered or still on its way",
        progress: s ? { done: s.scanned, total: s.scanned + s.left + s.upcoming_due, label: `Received: ${s.scanned_rto} RTO, ${s.scanned_customer} customer` } : null }} />
  );
}

function readPlatform() {
  try {
    const p = new URLSearchParams(window.location.search).get("p") || localStorage.getItem(PLATFORM_KEY);
    return p === "flipkart" ? "flipkart" : "meesho";
  } catch { return "meesho"; }
}

export function ReturnDeskTab() {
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
  return platform === "flipkart" ? <FlipkartReturns key="flipkart" {...props} /> : <MeeshoDesk key="meesho" {...props} />;
}
