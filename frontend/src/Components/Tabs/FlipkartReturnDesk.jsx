import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Badge, Button, C, Card, Icon, Loading, MONO, R } from "../../ui";
import { useNavigate } from "react-router-dom";
import { BarcodeScanner } from "../shared/BarcodeScanner";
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

const BLUE = C.info;
const LIST_LIMIT = 300;

export const FK_STATE = {
  delivered: { text: "Delivered back on Flipkart", tone: "good" },
  returned: { text: "Returned on Flipkart", tone: "good" },
  out_for_delivery: { text: "Out for delivery on Flipkart", tone: "info" },
  on_the_way: { text: "On the way on Flipkart", tone: "info" },
  lost: { text: "Flipkart marked it LOST", tone: "bad" },
  not_expected: { text: "Flipkart: do not expect", tone: "bad" },
  cancelled: { text: "Return cancelled on Flipkart", tone: "bad" },
  not_a_return: { text: "Flipkart shows no return", tone: "bad" },
};
const DUE = {
  out_for_delivery: { text: "Out for delivery", tone: "warn" },
  overdue: { text: "Overdue", tone: "bad" },
  today: { text: "Due today", tone: "info" },
  later: { text: "On the way", tone: "neutral" },
};

// The tiles are the tabs: what came back today, what's scanned, what's left — and around the day.
const TILES = [
  { key: "today", label: "Delivered back today", tone: C.info },
  { key: "received", label: "Scanned", tone: C.good },
  { key: "pending", label: "Left to receive", tone: C.brand },
  { key: "extra", label: "Not on today's list", tone: C.info },
  { key: "upcoming", label: "Upcoming", tone: C.info },
  { key: "missing", label: "Missing", tone: C.bad },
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
            style={{ textAlign: "left", cursor: "pointer", minWidth: 0, borderRadius: R.lg,
              padding: compact ? "8px 10px" : "12px 14px", border: `2px solid ${on ? t.tone : C.line}`,
              background: on ? t.tone : C.surface, color: on ? C.onBrand : C.ink, display: "flex", flexDirection: "column", gap: 2 }}>
            <span style={{ fontSize: compact ? 12 : 13, fontWeight: 600, color: on ? "rgba(255,255,255,.92)" : C.ink2,
              whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.label}</span>
            <span style={{ fontWeight: 700, fontSize: compact ? 24 : 32, lineHeight: 1.05,
              color: on ? C.onBrand : alarm ? t.tone : C.ink }}>{n}</span>
            <span style={{ fontSize: compact ? 11 : 12, fontWeight: 600, color: on ? "rgba(255,255,255,.85)" : C.muted,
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
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 13, fontWeight: 600 }}>
        <span style={{ color: C.ink2 }}>Delivered back today: <b style={{ color: C.ink }}>{s.received}</b> of {s.expected} received</span>
        <span style={{ fontWeight: 600, color: s.expected === 0 ? C.muted : done ? C.good : C.brand }}>
          {s.expected === 0 ? "No Flipkart returns delivered back this day" : done ? "✓ All received" : `${s.left} still to receive`}
        </span>
      </div>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={s.expected} aria-valuenow={s.received} aria-label="Received of delivered back today"
        style={{ height: 8, borderRadius: R.full, background: C.sunken, overflow: "hidden", marginTop: 6 }}>
        <div style={{ height: "100%", width: `${pct}%`, background: C.good, borderRadius: R.full }} />
      </div>
    </div>
  );
}

function Banner({ tone, icon, text, onOpen }) {
  const t = { red: [C.badSoft, C.badLine, C.bad], cyan: ["#ECFEFF", "#67E8F9", "#155E75"] }[tone];
  return (
    <button onClick={onOpen} className="os-btn" style={{ textAlign: "left", cursor: "pointer", background: t[0],
      border: `1px solid ${t[1]}`, borderRadius: R.lg, padding: "9px 14px", color: t[2], display: "flex", gap: 10, alignItems: "center" }}>
      <span style={{ fontSize: 20 }}>{icon}</span>
      <span style={{ flex: 1, fontSize: 13, fontWeight: 600 }}>{text}</span>
      <span style={{ fontSize: 13, fontWeight: 600 }}>View →</span>
    </button>
  );
}

function Id({ k, v }) {
  if (!v) return null;
  return (
    <span style={{ whiteSpace: "nowrap" }}>
      <span style={{ color: C.faint, fontWeight: 600 }}>{k} </span>
      <span style={{ fontWeight: 600, color: C.ink }}>{v}</span>
    </span>
  );
}

function rowTags(r) {
  const out = [];
  const at = r.received_at ? fmtTime(r.received_at) : "";
  if (r.bucket === "pending") out.push(<Badge key="p">To receive · back {fmtDay(r.delivered_date)}</Badge>);
  else if (r.bucket === "upcoming") {
    const due = DUE[r.due] || DUE.later;
    out.push(<Badge key="u" tone={due.tone}>{due.text}{r.expected_date ? ` · by ${fmtDay(r.expected_date)}` : r.return_date ? ` · since ${fmtDay(r.return_date)}` : ""}</Badge>);
  } else if (r.bucket === "missing") {
    out.push(<Badge key="m" tone="bad">Not received · {r.delivered_date ? `delivered back ${fmtDay(r.delivered_date)}` : `returned${r.return_date ? ` ${fmtDay(r.return_date)}` : ""}`}</Badge>);
  } else if (!r.id) {
    out.push(<Badge key="x" tone="bad">Not recognised · keep aside{at ? ` · ${at}` : ""}</Badge>);
  } else {
    out.push(<Badge key="r" tone="good">Received {r.bucket === "received" && !r.received_at ? fmtDay(r.received_day) : at}</Badge>);
    if (r.on_list) out.push(<Badge key="o" tone="good">On today's list</Badge>);
    else if (r.why === "early") out.push(<Badge key="o" tone="info">Early · {(FK_STATE[r.flipkart] || FK_STATE.on_the_way).text}</Badge>);
    else if (r.why === "earlier") out.push(<Badge key="o" tone="warn">{r.delivered_date ? `Delivered back ${fmtDay(r.delivered_date)}` : "Returned on Flipkart"}</Badge>);
    else if (r.why === "later") out.push(<Badge key="o" tone="warn">Flipkart says back {fmtDay(r.delivered_date)}</Badge>);
    else if (r.why === "flagged") out.push(<Badge key="o" tone="bad">{(FK_STATE[r.flipkart] || FK_STATE.not_a_return).text}</Badge>);
  }
  if (r.damaged) out.push(<Badge key="d" tone="warn">Damaged{r.reported_at ? " · raised" : ""}</Badge>);
  return out;
}

/** One Flipkart return: photo, SKU × qty, title, every id to find it by, and where it stands. */
function FlipkartRow({ r, desk, compact, showBusiness }) {
  const navigate = useNavigate();
  const t = courierTone(r.courier);
  const label = [r.sku || r.suborder_no, r.awb].filter(Boolean).join(" · ");
  const small = { minHeight: 36, fontSize: 13, padding: "6px 12px", borderRadius: R.md };
  const actions = [];
  if (r.bucket === "damaged") {
    actions.push(
      <Button icon="alert" key="rep" onClick={() => desk.mark(r.scan_id, { reported: !r.reported_at })} className="os-btn"
 variant={r.reported_at ? "secondary" : "primary"} size="sm" style={small}>
        {r.reported_at ? `✓ Raised with delivery boy · ${fmtTime(r.reported_at)}` : "Mark tampered with delivery boy"}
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
  } else if (r.awb || r.suborder_no) {
    actions.push(
      <Button icon="alert" key="rcv" onClick={() => desk.receiveDamaged(r)} className="os-btn"
 size="sm" style={small}>Received damaged</Button>,
    );
  }
  if (r.return_pk && (r.scan_id || r.bucket === "missing")) {
    actions.push(
      <Button icon="mail" key="claim" onClick={() => navigate(`/returns?platform=flipkart&q=${encodeURIComponent(r.awb || r.return_id)}`)} className="os-btn"
 size="sm" style={small}>Check & claim</Button>,
    );
  }
  const tags = rowTags(r);
  return (
    <div style={{ padding: compact ? "11px 12px" : "12px 16px", borderBottom: `1px solid ${C.sunken}`,
      background: r.bucket === "missing" ? C.badSoft : r.damaged && r.bucket !== "damaged" ? C.warnSoft : C.surface }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
        <Photo url={r.image_url} fallback={r.image_fallback_url} size={compact ? 60 : 72} />
        <div style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 3 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, minWidth: 0 }}>
            <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {r.sku || r.suborder_no || "—"}
            </span>
            {r.qty ? <Badge tone="brand" style={{ flexShrink: 0 }}>×{r.qty}</Badge> : null}
            {r.id && <span style={{ fontSize: 11, fontWeight: 700, borderRadius: R.sm, padding: "0 5px", flexShrink: 0,
              color: r.rto ? C.bad : C.bad, background: r.rto ? C.badSoft : C.warnSoft, border: `1px solid ${r.rto ? C.badLine : C.warnLine}` }}>{r.rto ? "RTO" : "Customer"}</span>}
            {showBusiness && r.business_name && <span style={{ fontSize: 11, fontWeight: 600, color: C.muted, flexShrink: 0 }}>{r.business_name}</span>}
          </div>
          {r.title && <div style={{ fontSize: 13, color: C.ink2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</div>}
          <div style={{ display: "flex", flexWrap: "wrap", columnGap: 12, rowGap: 2, fontSize: 12 }}>
            {r.id && <span style={{ fontWeight: 600, color: t.fg, background: t.bg, border: `1px solid ${t.border}`, borderRadius: R.sm, padding: "0 6px" }}>{cleanCourier(r.courier)}</span>}
            {r.id ? <Id k="AWB" v={r.awb} /> : <span style={{ color: C.muted }}>Scanned code — no Flipkart return matches it yet</span>}
            <Id k="Order" v={r.order_no} />
            {!compact && r.id && <Id k="Item" v={r.suborder_no} />}
            {!compact && r.id && <Id k="Return" v={r.return_id} />}
          </div>
          {r.return_reason && <div style={{ fontSize: 12, color: C.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.return_reason}</div>}
          {r.damaged && r.damage_note && <div style={{ fontSize: 13, color: C.warn, fontWeight: 600 }}>{r.damage_note}</div>}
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
  if (loading && !queue) return <Loading />;
  if (!v.shown.length) {
    const never = !(queue?.flipkart_accounts || []).some((a) => a.synced_at);
    return (
      <div style={{ textAlign: "center", padding: 40, color: C.muted, fontSize: 14 }}>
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
      {s?.flagged > 0 && <Banner tone="red" icon="alert" onOpen={() => { setTab("extra"); refocus(); }}
        text={`${s.flagged} parcel${s.flagged === 1 ? "" : "s"} to check — Flipkart shows no return, closed it (lost / do not expect), or it isn't recognised`} />}
      {s?.upcoming_due > 0 && <Banner tone="cyan" icon="truck" onOpen={() => { setTab("upcoming"); refocus(); }}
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
    <div style={{ fontSize: 13, color: C.muted, lineHeight: 1.6 }}>
      Scanned: <b style={{ color: C.ink }}>{s.scanned}</b> ({s.scanned_rto} RTO · {s.scanned_customer} customer{s.scanned_unknown ? ` · ${s.scanned_unknown} not recognised` : ""})
      <br />Today's list: <b style={{ color: C.ink }}>{s.received}</b>/{s.expected} received · <b style={{ color: s.left ? C.brand : C.ink }}>{s.left}</b> left
      {s.damaged ? <> · damaged <b style={{ color: C.warn }}>{s.damaged}</b></> : null}
    </div>
  );
  const panel = (
    <ScanPanel desk={desk} input={input} scan={scan} setScan={setScan} submit={submit} refocus={refocus} wide={wide} footer={footer} accent={BLUE}
      placeholder="Scan or type AWB / order id / return id…" idle="Scan a returned Flipkart parcel — whether it's on today's list shows here." />
  );
  const day = (
    <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Tiles s={s} tab={v.tab} onPick={pick} />
      <Progress s={s} />
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <FlipkartSync desk={desk} />
      </div>
    </Card>
  );
  const list = (
    <Card pad={false}>
      <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.sunken}`, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 14, fontWeight: 700, color: C.ink }}>
          {v.tab === "damaged" ? "Damaged packets" : TILES.find((t) => t.key === v.tab)?.label}
        </span>
        <span style={{ fontSize: 13, color: C.muted }}>· {v.shown.length}{v.shown.length >= LIST_LIMIT ? "+" : ""}</span>
        {v.tab === "damaged" && <Button icon="back" onClick={() => pick("pending")} className="os-btn" size="sm">Back to the day</Button>}
        <Button onClick={() => { reload(); refocus(); }} className="os-btn" size="sm" style={{ marginLeft: "auto" }}>
          <Icon name="refresh" size={16} style={{ verticalAlign: "-3px" }} />&nbsp;Refresh
        </Button>
      </div>
      <Rows v={v} desk={desk} multi={multi} loading={loading} queue={v.queue} />
    </Card>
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
    <div className="os-desk" style={{ position: "fixed", inset: 0, zIndex: 3000, background: C.subtle, display: "flex", flexDirection: "column",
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
      <div style={{ padding: "8px 10px", background: C.surface, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        <LatestPanel latest={latest} busy={busy} minHeight={76} idle="Scan a returned Flipkart parcel — the result shows here." />
        {latest?.scanId && !busy && <div style={{ marginTop: 8 }}><DamageLatest desk={desk} /></div>}
      </div>
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ padding: 10, display: "flex", flexDirection: "column", gap: 10 }}>
          <Banners s={s} setTab={v.setTab} />
          <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.lg, padding: 12, display: "flex", flexDirection: "column", gap: 12 }}>
            <Tiles s={s} tab={v.tab} onPick={v.setTab} compact />
            <Progress s={s} />
            <FlipkartSync desk={desk} />
          </div>
        </div>
        <div style={{ background: C.surface, borderTop: `1px solid ${C.line}` }}>
          {v.tab === "damaged" && (
            <div style={{ padding: "8px 12px" }}><Button icon="back" onClick={() => v.setTab("pending")} className="os-btn" size="sm">Back to the day</Button></div>
          )}
          <Rows v={v} desk={desk} compact multi={multi} loading={loading} queue={v.queue} />
        </div>
      </div>
      <MobileScanBar onCamera={() => setCamera(true)} typed={typed} setTyped={setTyped} submit={submit}
        label="Scan Flipkart return" placeholder="Type AWB / order id / return id" />
    </div>
  );
}
