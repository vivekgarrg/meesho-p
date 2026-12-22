import React, { useState, useEffect, useMemo, useRef } from "react";
import { Badge, Card, Stack } from "../../ui";
import { DeskProgress, fmtDay, fmtTime } from "../shared/ScanDesk";
import { FlipkartSync, ReturnDesk, ReturnRow } from "./ReturnDeskParts";

/*
 * Return Scan — Flipkart's tab.
 *
 * Flipkart's returns are read from Seller Hub (every 30 minutes, or ↻ Sync now). The day's list is the
 * returns Flipkart delivered back that day: scan each parcel as it's unpacked and it's ticked off — the
 * tiles say how many came back, how many are scanned and how many are left. A parcel not on the list
 * (still on its way on Flipkart, another day's, or one Flipkart closed — lost / do not expect) is received
 * all the same and shows under "Not on list". Every row has its photo, AWB, order id, order item and return id.
 */

const LIST_LIMIT = 300;

export const FK_STATE = {
  delivered: { text: "Delivered back on Flipkart", tone: "good" },
  returned: { text: "Returned on Flipkart", tone: "good" },
  out_for_delivery: { text: "Out for delivery on Flipkart", tone: "info" },
  on_the_way: { text: "On the way on Flipkart", tone: "info" },
  lost: { text: "Flipkart marked it lost", tone: "bad" },
  not_expected: { text: "Flipkart says don't expect it", tone: "bad" },
  cancelled: { text: "Return cancelled on Flipkart", tone: "bad" },
  not_a_return: { text: "Flipkart shows no return", tone: "bad" },
};
const DUE = {
  out_for_delivery: { text: "Out for delivery", tone: "warn" },
  overdue: { text: "Overdue", tone: "bad" },
  today: { text: "Due today", tone: "info" },
  later: { text: "On the way", tone: "neutral" },
};

/** What the scan box shows for a scan on the Flipkart tab. */
export function fkResult(d, code) {
  const i = d.item || {};
  const ids = [i.awb && `AWB ${i.awb}`, i.order_no && `Order ${i.order_no}`].filter(Boolean).join(" · ");
  if (!d.matched) {
    navigator.vibrate?.([120, 80, 120]);
    return { kind: "err", title: "Not recognised. Keep it aside", label: code, scanId: i.scan_id, damaged: i.damaged,
      lines: [code, "No Flipkart return of any business here matches this code yet. It's counted under Not on today's list, and links up by itself once Flipkart's returns sync brings it in."] };
  }
  const lines = [`${i.sku || i.suborder_no} × ${i.qty || 1}`, ids, [i.courier, i.rto ? "RTO" : "Customer return", i.business_name].filter(Boolean).join(" · ")];
  if (i.return_reason) lines.push(i.return_reason);
  let kind = "ok";
  let title = `Received: ${i.rto ? "RTO" : "customer return"}, on today's list`;
  const said = (i.flipkart_status || "").toLowerCase().replace(/_/g, " ");
  if (d.already_scanned) { kind = "warn"; title = `Already received on ${fmtDay(i.received_day)}`; }
  else if (d.where === "in_transit" || d.where === "on_the_way") {
    title = `Received early: ${i.rto ? "RTO" : "customer return"}`;
    lines.push(`Flipkart still shows it ${i.flipkart === "out_for_delivery" ? "out for delivery" : "on its way"}. It's with us now.`);
  } else if (d.where === "earlier") { kind = "warn"; title = `Received. Flipkart delivered it back ${fmtDay(i.delivered_date)}`; }
  else if (d.where === "later") { kind = "warn"; title = "Received, but not on this day's list"; lines.push(`Flipkart says delivered back ${fmtDay(i.delivered_date)}.`); }
  else if (d.where === "returned") { title = "Received, returned on Flipkart"; }
  else if (d.where === "not_expected") {
    kind = "warn"; title = `Received. ${(FK_STATE[i.flipkart] || FK_STATE.not_expected).text}`;
    lines.push("Keep it aside. Flipkart closed this return without it coming: raise it with Flipkart.");
    navigator.vibrate?.([120, 80, 120]);
  } else if (d.where === "not_a_return") {
    kind = "warn"; title = `Received, but Flipkart shows no return${said ? ` (${said})` : ""}`;
    lines.push("Keep it aside. Check the order on Flipkart, and raise it with Flipkart if needed.");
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

function rowTags(r) {
  const out = [];
  const at = r.received_at ? fmtTime(r.received_at) : "";
  if (r.bucket === "pending") out.push(<Badge key="p">To receive, back {fmtDay(r.delivered_date)}</Badge>);
  else if (r.bucket === "upcoming") {
    const due = DUE[r.due] || DUE.later;
    out.push(<Badge key="u" tone={due.tone}>{due.text}{r.expected_date ? `, by ${fmtDay(r.expected_date)}` : r.return_date ? `, since ${fmtDay(r.return_date)}` : ""}</Badge>);
  } else if (r.bucket === "missing") {
    out.push(<Badge key="m" tone="bad">Not received, {r.delivered_date ? `delivered back ${fmtDay(r.delivered_date)}` : `returned${r.return_date ? ` ${fmtDay(r.return_date)}` : ""}`}</Badge>);
  } else if (!r.id) {
    out.push(<Badge key="x" tone="bad">Not recognised, keep aside{at ? `, ${at}` : ""}</Badge>);
  } else {
    out.push(<Badge key="r" tone="good">Received {r.bucket === "received" && !r.received_at ? fmtDay(r.received_day) : at}</Badge>);
    if (r.on_list) out.push(<Badge key="o" tone="good">On today's list</Badge>);
    else if (r.why === "early") out.push(<Badge key="o" tone="info">Early. {(FK_STATE[r.flipkart] || FK_STATE.on_the_way).text}</Badge>);
    else if (r.why === "earlier") out.push(<Badge key="o" tone="warn">{r.delivered_date ? `Delivered back ${fmtDay(r.delivered_date)}` : "Returned on Flipkart"}</Badge>);
    else if (r.why === "later") out.push(<Badge key="o" tone="warn">Flipkart says back {fmtDay(r.delivered_date)}</Badge>);
    else if (r.why === "flagged") out.push(<Badge key="o" tone="bad">{(FK_STATE[r.flipkart] || FK_STATE.not_a_return).text}</Badge>);
  }
  if (r.bucket === "damaged") out.push(<Badge key="d" tone="warn">Damaged{r.reported_at ? ", raised" : ""}</Badge>);
  return out;
}

// ── The screen ────────────────────────────────────────────────────────────────

// The numbers are the lists: what came back today, what's scanned, what's left, and around the day.
const TABS = [
  { key: "today", label: "Delivered back today", desc: "Returns Flipkart says it delivered back this day." },
  { key: "received", label: "Scanned", desc: "Everything received this day." },
  { key: "pending", label: "Left to receive", desc: "Delivered back this day, and not scanned yet." },
  { key: "extra", label: "Not on today's list", desc: "Received, but not among the returns Flipkart delivered back this day." },
  { key: "upcoming", label: "Upcoming", desc: "On their way back. Scan each one as it's handed over." },
  { key: "missing", label: "Missing", desc: "Delivered back in the last 30 days according to Flipkart, but never received here." },
  { key: "damaged", label: "Damaged", desc: "Raise these with the delivery boy in the evening." },
];
const EMPTY = {
  today: { title: "Flipkart delivered no returns back on this day", children: "Scan any that came anyway." },
  pending: { icon: "checkCircle", title: "Every return Flipkart delivered back this day is received" },
  received: { title: "Nothing scanned yet for this day", children: "Scan a returned Flipkart parcel to start." },
  extra: { icon: "checkCircle", title: "Every parcel scanned is on the day's list" },
  upcoming: { title: "No Flipkart returns on the way" },
  missing: { icon: "checkCircle", title: "No Flipkart returns missing" },
  damaged: { icon: "checkCircle", title: "No damaged packets" },
};

/** Flipkart's returns: the ones it delivered back this day, ticked off as they're scanned. */
export function FlipkartReturns({ desk, multi, ...frame }) {
  // Only Flipkart's lists — for a moment after switching, Meesho's may still be on hand.
  const queue = desk.queue?.platform === "flipkart" ? desk.queue : null;
  const [tab, setTab] = useState("pending");
  const s = useMemo(() => liveSummary(queue), [queue]);
  // Nothing left to receive: open on what was scanned instead.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !s) return;
    opened.current = true;
    if (!s.left) setTab(s.scanned ? "received" : s.upcoming ? "upcoming" : "today");
  }, [s]);
  const rows = rowsFor(queue, tab);
  const n = !s ? {} : { today: s.expected, received: s.scanned, pending: s.left, extra: s.not_on_list, upcoming: s.upcoming, missing: s.missing, damaged: s.damaged };
  const sub = !s ? {} : {
    today: s.expected ? `${s.rto} RTO, ${s.customer} customer` : "none",
    received: `${s.received} of today's list`,
    pending: !s.expected ? "none came back" : s.left ? "scan them" : "all received",
    extra: [s.early && `${s.early} early`, s.flagged && `${s.flagged} to check`].filter(Boolean).join(", ") || "none",
    upcoming: s.upcoming_due ? `${s.upcoming_due} due${s.out_for_delivery ? `, ${s.out_for_delivery} out for delivery` : ""}` : "on the way back",
    missing: "last 30 days",
    damaged: s.damaged_unreported ? `${s.damaged_unreported} to raise` : "all raised",
  };
  const TONE = { extra: s?.flagged ? "bad" : undefined, missing: "bad", damaged: s?.damaged_unreported ? "warn" : undefined };
  const never = !(queue?.flipkart_accounts || []).some((a) => a.synced_at);
  return (
    <ReturnDesk {...frame} desk={{ ...desk, queue }} desc="Scan each returned Flipkart parcel as it's handed over. It's ticked off the returns Flipkart delivered back that day."
      tabs={TABS.map((t) => ({ ...t, n: n[t.key] ?? 0, sub: sub[t.key], tone: TONE[t.key] }))} tab={tab} setTab={setTab} rows={rows}
      more={rows.length >= LIST_LIMIT ? `The first ${LIST_LIMIT} are shown.` : null}
      empty={never && !["received", "extra"].includes(tab) ? { title: "Flipkart's returns haven't been read yet", children: "Log in to Flipkart Seller Hub, then press “Read now”." } : EMPTY[tab]}
      board={s && (
        <Card title="Delivered back today">
          <Stack gap={14}>
            <DeskProgress done={s.received} total={s.expected} left={s.left} doneWord="received" leftWord="to receive" allDone="All received" none="Flipkart delivered none back this day"
              facts={[`Scanned ${s.scanned}: ${s.scanned_rto} RTO, ${s.scanned_customer} customer${s.scanned_unknown ? `, ${s.scanned_unknown} not recognised` : ""}`,
                s.flagged > 0 && <span className="desk-bad">{s.flagged} to check: Flipkart shows no return, closed it, or it isn't recognised</span>]} />
            <FlipkartSync desk={desk} />
          </Stack>
        </Card>
      )}
      row={(r) => (
        <ReturnRow key={`${r.id}-${r.scan_id}-${r.bucket}`} r={r} desk={desk} showBusiness={multi} badges={rowTags(r)}
          codes={r.id ? [r.order_no && `Order ${r.order_no}`, r.suborder_no && `Item ${r.suborder_no}`, r.return_id && `Return ${r.return_id}`] : ["No Flipkart return matches this code yet"]}
          canReceive={r.awb || r.suborder_no}
          claim={r.return_pk && (r.scan_id || r.bucket === "missing") ? { to: `/returns?platform=flipkart&q=${encodeURIComponent(r.awb || r.return_id)}`, label: "Check and claim" } : null} />
      )}
      scan={{ title: "Scan a Flipkart return", placeholder: "Scan or type AWB, order id or return id", idle: "Scan a returned Flipkart parcel. Whether it's on today's list shows here.",
        hint: "Scan each returned Flipkart parcel, one after another", progress: s ? { done: s.received, total: s.expected, label: `Today's list, ${s.scanned} scanned` } : null }} />
  );
}
