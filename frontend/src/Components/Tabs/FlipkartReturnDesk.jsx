import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { C, S, btn, Tag } from "../../App";
import { BarcodeScanner } from "../shared/BarcodeScanner";
import RefreshIcon from "@mui/icons-material/Refresh";
import { CircularProgress } from "@mui/material";
import { Photo, LatestPanel, DESK_CSS, courierTone, cleanCourier, fmtDay, fmtTime } from "./OrderScanTab";
import { DamageDialog, DamageLatest, DamagedBanner, FlipkartSync, useWide } from "./ReturnDeskParts";
import { MobileTop, MobileScanBar, ScanPanel, DeskHeader } from "./ReturnDeskTab";

/*
 * Return Scan — Flipkart's tab.
 *
 * Flipkart's returns are read from Seller Hub (every 30 minutes, or ↻ Sync now). The day's list is the
 * returns Flipkart delivered back that day: scan each parcel as it's unpacked and it's ticked off — the
 * tiles say how many came back, how many are scanned and how many are left. A parcel not on the list
 * (still on its way on Flipkart, another day's, or one Flipkart closed — lost / do not expect) is received
 * all the same and shows under "Not on list". Every row has its photo, AWB, order id, order item and return id.
 */

const BLUE = "#1D4ED8";
const LIST_LIMIT = 300;

export const FK_STATE = {
  delivered: { text: "Delivered back on Flipkart", variant: "green" },
  returned: { text: "Returned on Flipkart", variant: "green" },
  out_for_delivery: { text: "Out for delivery on Flipkart", variant: "blue" },
  on_the_way: { text: "On the way on Flipkart", variant: "blue" },
  lost: { text: "Flipkart marked it LOST", variant: "red" },
  not_expected: { text: "Flipkart: do not expect", variant: "red" },
  cancelled: { text: "Return cancelled on Flipkart", variant: "red" },
  not_a_return: { text: "Flipkart shows no return", variant: "red" },
};
const DUE = {
  out_for_delivery: { text: "🛵 Out for delivery", variant: "amber" },
  overdue: { text: "Overdue", variant: "red" },
  today: { text: "Due today", variant: "blue" },
  later: { text: "On the way", variant: "gray" },
};

// The tiles are the tabs: what came back today, what's scanned, what's left — and around the day.
const TILES = [
  { key: "today", label: "Delivered back today", tone: "#0F766E" },
  { key: "received", label: "Scanned", tone: "#15803D" },
  { key: "pending", label: "Left to receive", tone: C.orange },
  { key: "extra", label: "Not on today's list", tone: "#2563EB" },
  { key: "upcoming", label: "Upcoming", tone: "#0891B2" },
  { key: "missing", label: "Missing", tone: C.red },
];
const EMPTY = {
  today: "Flipkart delivered no returns back on this day — scan any that came anyway.",
  pending: "Every return Flipkart delivered back this day is received. 🎉",
  received: "Nothing scanned yet for this day — scan a returned Flipkart parcel.",
  extra: "Every parcel scanned is on the day's list.",
  upcoming: "No Flipkart returns on the way.",
  missing: "No Flipkart returns missing. 🎉",
  damaged: "No damaged packets.",
};

/** What the scan box shows for a scan on the Flipkart tab. */
export function fkResult(d, code) {
  const i = d.item || {};
  const ids = [i.awb && `AWB ${i.awb}`, i.order_no && `Order ${i.order_no}`].filter(Boolean).join(" · ");
  if (!d.matched) {
    navigator.vibrate?.([120, 80, 120]);
    return { kind: "err", title: "NOT RECOGNISED — keep aside", label: code, scanId: i.scan_id, damaged: i.damaged,
      lines: [code, "No Flipkart return of any business here matches this code yet — it's counted under Not on list, and links up by itself once Flipkart's returns sync brings it in."] };
  }
  const lines = [`${i.sku || i.suborder_no} × ${i.qty || 1}`, ids, [i.courier, i.rto ? "RTO" : "Customer return", i.business_name].filter(Boolean).join(" · ")];
  if (i.return_reason) lines.push(i.return_reason);
  let kind = "ok";
  let title = `Received · ${i.rto ? "RTO" : "customer return"} · on today's list`;
  const said = (i.flipkart_status || "").toLowerCase().replace(/_/g, " ");
  if (d.already_scanned) { kind = "warn"; title = `Already received · ${fmtDay(i.received_day)}`; }
  else if (d.where === "in_transit" || d.where === "on_the_way") {
    title = `Received early · ${i.rto ? "RTO" : "customer return"}`;
    lines.push(`Flipkart still shows it ${i.flipkart === "out_for_delivery" ? "out for delivery" : "on its way"} — it's with us now.`);
  } else if (d.where === "earlier") { kind = "warn"; title = `Received · Flipkart delivered it back ${fmtDay(i.delivered_date)}`; }
  else if (d.where === "later") { kind = "warn"; title = "Received · not on this day's list"; lines.push(`Flipkart says delivered back ${fmtDay(i.delivered_date)}.`); }
  else if (d.where === "returned") { title = `Received · returned on Flipkart`; }
  else if (d.where === "not_expected") {
    kind = "warn"; title = `Received · ${(FK_STATE[i.flipkart] || FK_STATE.not_expected).text}`;
    lines.push("Keep it aside — Flipkart closed this return without it coming. Raise it with Flipkart.");
    navigator.vibrate?.([120, 80, 120]);
  } else if (d.where === "not_a_return") {
    kind = "warn"; title = `Received · Flipkart shows NO return${said ? ` (${said})` : ""}`;
    lines.push("Keep it aside — check the order on Flipkart and raise it with Flipkart if needed.");
    navigator.vibrate?.([120, 80, 120]);
  }
  return { kind, title, lines, image_url: i.image_url, image_fallback_url: i.image_fallback_url, scanId: i.scan_id, damaged: i.damaged,
    label: [i.sku || i.suborder_no, i.awb].filter(Boolean).join(" · ") };
}

function rowsFor(queue, tab) {
  if (!queue) return [];
  const items = queue.items || [];
  if (tab === "today") return items;
  if (tab === "pending") return items.filter((i) => i.bucket === "pending");
  if (tab === "received") {
    const scanned = queue.scanned || [];
    const ids = new Set(scanned.map((r) => r.scan_id));
    return [...scanned, ...items.filter((i) => i.bucket === "received" && !ids.has(i.scan_id))];
  }
  return queue[tab] || [];
}

/** The day's numbers from the lists on screen — a scan moves them at once. */
function liveSummary(queue) {
  const s = queue?.summary;
  if (!s) return null;
  const items = queue.items || [];
  const scanned = queue.scanned || [];
  const extra = queue.extra || [];
  const received = items.filter((i) => i.bucket === "received").length;
  const capped = (server, list) => (server > LIST_LIMIT ? server : list.length);
  const damaged = queue.damaged || [];
  return {
    ...s,
    expected: items.length, received, left: items.length - received,
    rto: items.filter((i) => i.rto).length, customer: items.filter((i) => !i.rto).length,
    scanned: scanned.length,
    scanned_rto: scanned.filter((r) => r.id && r.rto).length,
    scanned_customer: scanned.filter((r) => r.id && !r.rto).length,
    scanned_unknown: scanned.filter((r) => !r.id).length,
    not_on_list: extra.length,
    early: extra.filter((r) => r.why === "early").length,
    flagged: extra.filter((r) => r.why === "flagged" || r.why === "unknown").length,
    upcoming: capped(s.upcoming, queue.upcoming || []),
    missing: capped(s.missing, queue.missing || []),
    damaged: damaged.length,
    damaged_unreported: damaged.filter((d) => !d.reported_at).length,
  };
}

function useView(deskQueue) {
  // Only Flipkart's lists — for a moment after switching tabs, Meesho's may still be on hand.
  const queue = deskQueue?.platform === "flipkart" ? deskQueue : null;
  const [tab, setTab] = useState("pending");
  const summary = useMemo(() => liveSummary(queue), [queue]);
  // Nothing left to receive: open on what was scanned instead.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !summary) return;
    opened.current = true;
    if (!summary.left) setTab(summary.scanned ? "received" : summary.upcoming ? "upcoming" : "today");
  }, [summary]);
  return { tab, setTab, summary, queue, shown: rowsFor(queue, tab) };
}

function tileCount(s, key) {
  if (!s) return 0;
  return { today: s.expected, received: s.scanned, pending: s.left, extra: s.not_on_list, upcoming: s.upcoming, missing: s.missing }[key] ?? 0;
}

function tileNote(s, key) {
  if (!s) return "";
  if (key === "today") return s.expected ? `${s.rto} RTO · ${s.customer} customer` : "none";
  if (key === "received") return `${s.received} of today's list`;
  if (key === "pending") return s.expected ? (s.left ? "scan them" : "✓ all received") : "—";
  if (key === "extra") return [s.early && `${s.early} early`, s.flagged && `${s.flagged} to check`].filter(Boolean).join(" · ") || "—";
  if (key === "upcoming") return s.out_for_delivery ? `${s.out_for_delivery} out for delivery` : "on the way back";
  if (key === "missing") return "last 30 days";
  return "";
}

/** The six numbers of the day — each opens its list. */
function Tiles({ s, tab, onPick, compact }) {
  return (
    <div role="tablist" aria-label="Flipkart returns"
      style={{ display: "grid", gap: compact ? 8 : 10, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
      {TILES.map((t) => {
        const on = tab === t.key;
        const n = tileCount(s, t.key);
        const alarm = (t.key === "pending" || t.key === "missing") && n > 0;
        return (
          <button key={t.key} role="tab" aria-selected={on} onClick={() => onPick(t.key)} className="os-btn"
            style={{ textAlign: "left", cursor: "pointer", fontFamily: "inherit", minWidth: 0, borderRadius: 14,
              padding: compact ? "8px 10px" : "12px 14px", border: `2px solid ${on ? t.tone : C.gray200}`,
              background: on ? t.tone : C.white, color: on ? "#fff" : C.gray800, display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: compact ? 11.5 : 12.5, fontWeight: 800, color: on ? "rgba(255,255,255,.92)" : C.gray600,
              whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.label}</span>
            <span style={{ fontFamily: "monospace", fontWeight: 900, fontSize: compact ? 26 : 32, lineHeight: 1.05,
              color: on ? "#fff" : alarm ? t.tone : C.gray900 }}>{n}</span>
            <span style={{ fontSize: compact ? 10.5 : 11.5, fontWeight: 700, color: on ? "rgba(255,255,255,.85)" : C.gray500,
              whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{tileNote(s, t.key)}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Today's list: received out of what Flipkart delivered back. */
function Progress({ s }) {
  if (!s) return null;
  const pct = s.expected ? Math.min(100, (s.received / s.expected) * 100) : 0;
  const done = s.expected > 0 && s.left === 0;
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 13, fontWeight: 700 }}>
        <span style={{ color: C.gray600 }}>Delivered back today: <b style={{ color: C.gray900 }}>{s.received}</b> of {s.expected} received</span>
        <span style={{ fontWeight: 800, color: s.expected === 0 ? C.gray500 : done ? C.green : C.orange }}>
          {s.expected === 0 ? "No Flipkart returns delivered back this day" : done ? "✓ All received" : `${s.left} still to receive`}
        </span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={s.expected} aria-valuenow={s.received} aria-label="Received of delivered back today"
        style={{ height: 8, borderRadius: 99, background: C.gray100, overflow: "hidden", marginTop: 6 }}>
        <div style={{ height: "100%", width: `${pct}%`, background: C.green, borderRadius: 99, transition: "width .25s" }} />
      </div>
    </div>
  );
}

function Banner({ tone, icon, text, onOpen }) {
  const t = { red: [C.redLight, C.redBorder, C.red], cyan: ["#ECFEFF", "#67E8F9", "#155E75"] }[tone];
  return (
    <button onClick={onOpen} className="os-btn" style={{ textAlign: "left", cursor: "pointer", fontFamily: "inherit", background: t[0],
      border: `1.5px solid ${t[1]}`, borderRadius: 12, padding: "9px 14px", color: t[2], display: "flex", gap: 10, alignItems: "center" }}>
      <span style={{ fontSize: 18 }}>{icon}</span>
      <span style={{ flex: 1, fontSize: 13, fontWeight: 800 }}>{text}</span>
      <span style={{ fontSize: 12.5, fontWeight: 800 }}>View →</span>
    </button>
  );
}

function Id({ k, v }) {
  if (!v) return null;
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      <span style={{ color: C.gray400, fontWeight: 700 }}>{k} </span>
      <span style={{ fontFamily: "monospace", fontWeight: 800, color: C.gray800 }}>{v}</span>
    </span>
  );
}

function rowTags(r) {
  const out = [];
  const at = r.received_at ? fmtTime(r.received_at) : "";
  if (r.bucket === "pending") out.push(<Tag key="p" variant="gray">To receive · back {fmtDay(r.delivered_date)}</Tag>);
  else if (r.bucket === "upcoming") {
    const due = DUE[r.due] || DUE.later;
    out.push(<Tag key="u" variant={due.variant}>{due.text}{r.expected_date ? ` · by ${fmtDay(r.expected_date)}` : r.return_date ? ` · since ${fmtDay(r.return_date)}` : ""}</Tag>);
  } else if (r.bucket === "missing") {
    out.push(<Tag key="m" variant="red">Not received · {r.delivered_date ? `delivered back ${fmtDay(r.delivered_date)}` : `returned${r.return_date ? ` ${fmtDay(r.return_date)}` : ""}`}</Tag>);
  } else if (!r.id) {
    out.push(<Tag key="x" variant="red">Not recognised · keep aside{at ? ` · ${at}` : ""}</Tag>);
  } else {
    out.push(<Tag key="r" variant="green">✓ Received {r.bucket === "received" && !r.received_at ? fmtDay(r.received_day) : at}</Tag>);
    if (r.on_list) out.push(<Tag key="o" variant="green">On today's list</Tag>);
    else if (r.why === "early") out.push(<Tag key="o" variant="blue">Early · {(FK_STATE[r.flipkart] || FK_STATE.on_the_way).text}</Tag>);
    else if (r.why === "earlier") out.push(<Tag key="o" variant="amber">{r.delivered_date ? `Delivered back ${fmtDay(r.delivered_date)}` : "Returned on Flipkart"}</Tag>);
    else if (r.why === "later") out.push(<Tag key="o" variant="amber">Flipkart says back {fmtDay(r.delivered_date)}</Tag>);
    else if (r.why === "flagged") out.push(<Tag key="o" variant="red">⚠ {(FK_STATE[r.flipkart] || FK_STATE.not_a_return).text}</Tag>);
  }
  if (r.damaged) out.push(<Tag key="d" variant="amber">⚠ Damaged{r.reported_at ? " · raised" : ""}</Tag>);
  return out;
}

/** One Flipkart return: photo, SKU × qty, title, every id to find it by, and where it stands. */
function FlipkartRow({ r, desk, compact, showBusiness }) {
  const navigate = useNavigate();
  const t = courierTone(r.courier);
  const label = [r.sku || r.suborder_no, r.awb].filter(Boolean).join(" · ");
  const small = { minHeight: 36, fontSize: 12.5, padding: "6px 12px", borderRadius: 10 };
  const actions = [];
  if (r.bucket === "damaged") {
    actions.push(
      <button key="rep" onClick={() => desk.mark(r.scan_id, { reported: !r.reported_at })} className="os-btn"
        style={{ ...btn(r.reported_at ? "ghost" : "primary", "sm"), ...small }}>
        {r.reported_at ? `✓ Raised with delivery boy · ${fmtTime(r.reported_at)}` : "🚩 Mark tampered with delivery boy"}
      </button>,
      <button key="off" onClick={() => desk.markDamaged(r.scan_id, false)} className="os-btn" style={{ ...btn("ghost", "sm"), ...small }}>Not damaged</button>,
    );
  } else if (r.scan_id) {
    actions.push(
      <button key="dmg" onClick={() => desk.markDamaged(r.scan_id, !r.damaged, label)} className="os-btn"
        style={{ ...btn("ghost", "sm"), ...small, color: "#B45309", borderColor: "#FCD34D", background: r.damaged ? "#FFFBEB" : C.white }}>
        {r.damaged ? "✕ Not damaged" : "⚠ Damaged / tampered"}
      </button>,
      <button key="undo" onClick={() => desk.undo(r.scan_id)} className="os-btn" style={{ ...btn("ghost", "sm"), ...small, color: C.gray500 }}>Undo scan</button>,
    );
  } else if (r.awb || r.suborder_no) {
    actions.push(
      <button key="rcv" onClick={() => desk.receiveDamaged(r)} className="os-btn"
        style={{ ...btn("ghost", "sm"), ...small, color: "#B45309", borderColor: "#FCD34D" }}>⚠ Received damaged</button>,
    );
  }
  if (r.return_pk && (r.scan_id || r.bucket === "missing")) {
    actions.push(
      <button key="claim" onClick={() => navigate(`/returns?platform=flipkart&q=${encodeURIComponent(r.awb || r.return_id)}`)} className="os-btn"
        style={{ ...btn("ghost", "sm"), ...small, color: BLUE, borderColor: "#93C5FD" }}>📨 Check & claim</button>,
    );
  }
  const tags = rowTags(r);
  return (
    <div style={{ padding: compact ? "11px 12px" : "12px 16px", borderBottom: `1px solid ${C.gray100}`,
      background: r.bucket === "missing" ? C.redLight : r.damaged && r.bucket !== "damaged" ? "#FFFBEB" : C.white }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <Photo url={r.image_url} fallback={r.image_fallback_url} size={compact ? 60 : 72} />
        <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 3 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
            <span style={{ fontFamily: "monospace", fontWeight: 800, fontSize: 14.5, color: C.gray900, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.sku || r.suborder_no || "—"}
            </span>
            {r.qty ? <span style={{ fontFamily: "monospace", fontWeight: 900, fontSize: 12.5, color: C.orange, background: C.orangeLight, borderRadius: 6, padding: "1px 6px", flexShrink: 0 }}>×{r.qty}</span> : null}
            {r.id && <span style={{ fontSize: 10.5, fontWeight: 900, borderRadius: 6, padding: "0 5px", flexShrink: 0,
              color: r.rto ? "#B91C1C" : "#7C2D12", background: r.rto ? "#FEF2F2" : "#FFF7ED", border: `1px solid ${r.rto ? "#FCA5A5" : "#FDBA74"}` }}>{r.rto ? "RTO" : "Customer"}</span>}
            {showBusiness && r.business_name && <span style={{ fontSize: 11, fontWeight: 800, color: C.gray500, flexShrink: 0 }}>{r.business_name}</span>}
          </div>
          {r.title && <div style={{ fontSize: 12.5, color: C.gray600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", columnGap: 12, rowGap: 2, fontSize: 12 }}>
            {r.id && <span style={{ fontWeight: 800, color: t.fg, background: t.bg, border: `1px solid ${t.border}`, borderRadius: 6, padding: "0 6px" }}>{cleanCourier(r.courier)}</span>}
            {r.id ? <Id k="AWB" v={r.awb} /> : <span style={{ color: C.gray500 }}>Scanned code — no Flipkart return matches it yet</span>}
            <Id k="Order" v={r.order_no} />
            {!compact && r.id && <Id k="Item" v={r.suborder_no} />}
            {!compact && r.id && <Id k="Return" v={r.return_id} />}
          </div>
          {r.return_reason && <div style={{ fontSize: 12, color: C.gray500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.return_reason}</div>}
          {r.damaged && r.damage_note && <div style={{ fontSize: 12.5, color: "#92400E", fontWeight: 700 }}>⚠ {r.damage_note}</div>}
          {compact && <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 3 }}>{tags}</div>}
        </div>
        {!compact && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-end", flexShrink: 0, maxWidth: "42%" }}>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" }}>{tags}</div>
            {actions.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>{actions}</div>}
          </div>
        )}
      </div>
      {compact && actions.length > 0 && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8, paddingLeft: 72 }}>{actions}</div>}
    </div>
  );
}

function Rows({ v, desk, compact, multi, loading, queue }) {
  if (loading && !queue) return <div style={{ display: "flex", justifyContent: "center", padding: 44 }}><CircularProgress style={{ color: BLUE }} /></div>;
  if (!v.shown.length) {
    const never = !(queue?.flipkart_accounts || []).some((a) => a.synced_at);
    return (
      <div style={{ textAlign: "center", padding: 40, color: C.gray500, fontSize: 14 }}>
        {never && v.tab !== "received" && v.tab !== "extra"
          ? "Flipkart's returns haven't been read yet — log in to Flipkart Seller Hub, then press ↻ Sync now."
          : EMPTY[v.tab]}
      </div>
    );
  }
  return v.shown.map((r) => <FlipkartRow key={`${r.id}-${r.scan_id}-${r.bucket}`} r={r} compact={compact} showBusiness={multi} desk={desk} />);
}

function Banners({ s, setTab, refocus = () => {} }) {
  return (
    <>
      <DamagedBanner n={s?.damaged_unreported} onOpen={() => { setTab("damaged"); refocus(); }} />
      {s?.flagged > 0 && <Banner tone="red" icon="⚠️" onOpen={() => { setTab("extra"); refocus(); }}
        text={`${s.flagged} parcel${s.flagged === 1 ? "" : "s"} to check — Flipkart shows no return, closed it (lost / do not expect), or it isn't recognised`} />}
      {s?.upcoming_due > 0 && <Banner tone="cyan" icon="🛵" onOpen={() => { setTab("upcoming"); refocus(); }}
        text={`${s.upcoming_due} Flipkart return${s.upcoming_due === 1 ? "" : "s"} due${s.out_for_delivery ? ` (${s.out_for_delivery} out for delivery)` : ""} — scan each as it's handed over`} />}
    </>
  );
}

// ── Tablet & desktop ──────────────────────────────────────────────────────────

export function FlipkartDesktop({ desk, businesses, onScopeChanged, multi, platform, setPlatform }) {
  const { loading, record, reload } = desk;
  const v = useView(desk.queue);
  const wide = useWide();
  const [scan, setScan] = useState("");
  const input = useRef(null);
  const refocus = useCallback(() => setTimeout(() => input.current?.focus({ preventScroll: true }), 0), []);
  useEffect(() => { refocus(); }, [refocus]);
  const s = v.summary;
  const submit = async () => { const code = scan.trim(); if (!code) return; setScan(""); await record(code); refocus(); };
  const pick = (k) => { v.setTab(k); refocus(); };

  const footer = s && (
    <div style={{ fontSize: 12.5, color: C.gray500, lineHeight: 1.6 }}>
      Scanned: <b style={{ color: C.gray800 }}>{s.scanned}</b> ({s.scanned_rto} RTO · {s.scanned_customer} customer{s.scanned_unknown ? ` · ${s.scanned_unknown} not recognised` : ""})
      <br />Today's list: <b style={{ color: C.gray800 }}>{s.received}</b>/{s.expected} received · <b style={{ color: s.left ? C.orange : C.gray800 }}>{s.left}</b> left
      {s.damaged ? <> · damaged <b style={{ color: "#B45309" }}>{s.damaged}</b></> : null}
    </div>
  );
  const panel = (
    <ScanPanel desk={desk} input={input} scan={scan} setScan={setScan} submit={submit} refocus={refocus} wide={wide} footer={footer} accent={BLUE}
      placeholder="Scan or type AWB / order id / return id…" idle="Scan a returned Flipkart parcel — whether it's on today's list shows here." />
  );
  const day = (
    <div style={{ ...S.card, padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
      <Tiles s={s} tab={v.tab} onPick={pick} />
      <Progress s={s} />
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <FlipkartSync desk={desk} />
      </div>
    </div>
  );
  const list = (
    <div style={{ ...S.card, padding: 0, overflow: "hidden" }}>
      <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.gray100}`, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 14, fontWeight: 900, color: C.gray900 }}>
          {v.tab === "damaged" ? "Damaged packets" : TILES.find((t) => t.key === v.tab)?.label}
        </span>
        <span style={{ fontSize: 12.5, color: C.gray500 }}>· {v.shown.length}{v.shown.length >= LIST_LIMIT ? "+" : ""}</span>
        {v.tab === "damaged" && <button onClick={() => pick("pending")} className="os-btn" style={btn("ghost", "sm")}>← Back to the day</button>}
        <button onClick={() => { reload(); refocus(); }} className="os-btn" style={{ ...btn("ghost", "sm"), marginLeft: "auto" }}>
          <RefreshIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Refresh
        </button>
      </div>
      <Rows v={v} desk={desk} multi={multi} loading={loading} queue={v.queue} />
    </div>
  );

  return (
    <div className="os-desk" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <style>{DESK_CSS}</style>
      <DeskHeader desk={desk} businesses={businesses} onScopeChanged={onScopeChanged} platform={platform} setPlatform={setPlatform}
        note="Flipkart's returns, read from Seller Hub every 30 minutes. Scan each returned parcel as it's handed over — it's ticked off the returns Flipkart delivered back that day. Refreshes by itself." />
      <DamageDialog desk={desk} />
      <Banners s={s} setTab={v.setTab} refocus={refocus} />
      {wide ? (
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(360px, 420px)", gap: 20, alignItems: "start" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>{day}{list}</div>
          <div style={{ position: "sticky", top: 12 }}>{panel}</div>
        </div>
      ) : (
        <>{panel}{day}{list}</>
      )}
    </div>
  );
}

// ── Phone ─────────────────────────────────────────────────────────────────────

export function FlipkartMobile({ desk, businesses, onScopeChanged, multi, platform, setPlatform }) {
  const { loading, latest, busy, record } = desk;
  const v = useView(desk.queue);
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
    <div className="os-desk" style={{ position: "fixed", inset: 0, zIndex: 3000, background: C.gray50, display: "flex", flexDirection: "column",
      height: "100dvh", paddingTop: "env(safe-area-inset-top)" }}>
      <style>{DESK_CSS}</style>
      <DamageDialog desk={desk} />
      {camera && (
        <BarcodeScanner continuous title="Receive Flipkart returns" hint="Scan each returned Flipkart parcel — keep scanning"
          progress={s ? { done: s.received, total: s.expected, label: `Today's list · ${s.scanned} scanned` } : null}
          latest={latest} busy={busy} onDetected={(code) => record(code)} onClose={() => setCamera(false)}
          latestAction={<DamageLatest desk={desk} dark />} />
      )}
      <MobileTop desk={desk} businesses={businesses} onScopeChanged={onScopeChanged} platform={platform} setPlatform={setPlatform} />
      <div style={{ padding: "8px 10px", background: C.white, borderBottom: `1px solid ${C.gray200}`, flexShrink: 0 }}>
        <LatestPanel latest={latest} busy={busy} minHeight={76} idle="Scan a returned Flipkart parcel — the result shows here." />
        {latest?.scanId && !busy && <div style={{ marginTop: 8 }}><DamageLatest desk={desk} /></div>}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <Banners s={s} setTab={v.setTab} />
          <div style={{ background: C.white, border: `1px solid ${C.gray200}`, borderRadius: 16, padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
            <Tiles s={s} tab={v.tab} onPick={v.setTab} compact />
            <Progress s={s} />
            <FlipkartSync desk={desk} />
          </div>
        </div>
        <div style={{ background: C.white, borderTop: `1px solid ${C.gray200}` }}>
          {v.tab === "damaged" && (
            <div style={{ padding: "8px 12px" }}><button onClick={() => v.setTab("pending")} className="os-btn" style={btn("ghost", "sm")}>← Back to the day</button></div>
          )}
          <Rows v={v} desk={desk} compact multi={multi} loading={loading} queue={v.queue} />
        </div>
      </div>
      <MobileScanBar onCamera={() => setCamera(true)} typed={typed} setTyped={setTyped} submit={submit}
        label="Scan Flipkart return" placeholder="Type AWB / order id / return id" />
    </div>
  );
}
