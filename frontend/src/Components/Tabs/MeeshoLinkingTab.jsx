import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Alert, Badge, Button, C, Card, Icon, Input, Loading, MONO, R, Spinner, Stat, StatGrid, Table, Tabs, Td, confirm, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Photo, courierTone } from "./OrderScanTab";
import { sounds, isMuted, setMuted } from "../../lib/sounds";
import { useTabParam } from "../shared/TabbedPage";
import { BarcodeScanner } from "../shared/BarcodeScanner";

/*
 * Meesho Orders → Order linking: link each shipment's AWB to its packet QR
 * ("KP…") at the packing desk. Scan the two in either order; the link is
 * checked against the packet Meesho has for that AWB, stored, and the parcel
 * is recorded PACKED in Order Scan (so the packed counts are right). Every
 * attempt is logged — a failed one can be corrected and retried from the log.
 *
 * Every outcome is heard: a chirp when linked, an alarm when not. The packed
 * count is live: every green scan is counted the moment Meesho answers — from
 * that answer itself, which carries the day's counts as they now stand — and
 * the counts are read again every few seconds, so a scan at another desk shows
 * here too. Nothing queued or synced adds to it: only a green scan here does,
 * and it stays counted until the order is cancelled or the link undone. The link itself goes through the server: the
 * Meesho session lives there, encrypted, and is never handed to a browser.
 */

const isPacket = (c) => /^KP[A-Z0-9]{6,}$/.test(c);
// As Order Scan: some couriers' barcodes carry the AWB and a routing code — "VL0085968979439|0G349GGK";
// only the part before the "|" is the AWB.
const clean = (c) => String(c || "").replace(/\s+/g, "").split("|")[0].toUpperCase();
const time = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—");
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
// Where each link stands on Meesho now (meesho_linking.link_state), from its latest Ready to ship / Shipped lists.
const STATE = {
  linked: { label: "Linked on Meesho", tone: "good" },
  other_packet: { label: "Different packet on Meesho", tone: "bad" },
  linked_here_only: { label: "Not on Meesho yet", tone: "warn" },
  not_seen: { label: "Not in Meesho's lists", tone: "neutral" },
};
const CHECK = {
  MATCH: { label: "Matches Meesho", tone: "good" },
  UNKNOWN: { label: "Not in Meesho data yet", tone: "neutral" },
  OVERRIDDEN: { label: "Linked anyway", tone: "warn" },
};

const TIMEOUT_MS = 30000;

async function call(path, method = "GET", body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}/meesho-orders/linking/${path}`, {
      method, signal: ctl.signal,
      headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

const secs = (ms) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The parcel just linked: its product, big enough to check against what's in hand. */
function LinkedCard({ r }) {
  const p = r.product || {};
  const l = r.link;
  const t = courierTone(l.courier || "");
  return (
    <div role="status" style={{ background: C.goodSoft, border: `2px solid ${C.goodLine}`, borderRadius: R.lg, padding: 12,
      display: "flex", gap: 12, alignItems: "center", color: C.good }}>
      <Photo url={p.image_url} fallback={p.image_fallback_url} size={72} />
      <div style={{ minWidth: 0, flex: 1 }}>
        <div style={{ fontSize: 16, fontWeight: 700 }}>{r.relinked ? "Relinked on Meesho" : "Linked"} & packed{r.ms != null ? <span style={{ fontSize: 12, fontWeight: 600, color: C.good }}> · {secs(r.ms)}</span> : null}</div>
        <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap", marginTop: 2 }}>
          <span style={{ fontFamily: MONO, fontWeight: 700, fontSize: 16, color: C.ink, wordBreak: "break-all" }}>{p.sku || l.sku || "—"}</span>
          {p.size ? <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{p.size}</span> : null}
          <span style={{ fontWeight: 700, fontSize: 16, borderRadius: R.sm, padding: "0 7px",
            color: (p.qty || 1) > 1 ? C.onBrand : C.brand, background: (p.qty || 1) > 1 ? C.bad : C.brandSoft }}>×{p.qty || 1}</span>
        </div>
        <div style={{ fontSize: 13, color: C.ink2, marginTop: 3, wordBreak: "break-word" }}>
          <span style={{ fontWeight: 600, color: t.fg, background: t.bg, border: `1px solid ${t.border}`, borderRadius: R.sm, padding: "0 6px", marginRight: 6 }}>
            {l.courier || (l.carrier_id ? `Courier #${l.carrier_id}` : "Courier not known")}</span>
          <span style={{ fontFamily: MONO }}>{l.awb}</span> <span style={{ fontFamily: MONO }}>{l.packet_id}</span>
          {" · "}{l.business_name}{l.sub_order_no ? ` · ${l.sub_order_no}` : ""}
        </div>
        {" "}{CHECK[l.check] && l.check !== "MATCH" && <Badge tone={CHECK[l.check].tone}>{CHECK[l.check].label}</Badge>}
        {r.previous_packet && r.previous_packet !== l.packet_id && <div style={{ fontSize: 13 }}>Was linked to {r.previous_packet} before.</div>}
        {r.already_scanned && <div style={{ fontSize: 13 }}>Scanned before at the desk — now marked packed.</div>}
        {r.via && r.via !== l.business_name && <div style={{ fontSize: 13 }}>Sent through {r.via}'s Meesho session — {l.business_name}'s isn't connected right now.</div>}
      </div>
    </div>
  );
}

function Logs({ onChanged }) {
  const [errorsOnly, setErrorsOnly] = useState(true);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [editing, setEditing] = useState({});        // log id → {awb, packet_id}
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    if (errorsOnly) p.set("errors", "1");
    if (q.trim()) p.set("q", q.trim());
    const r = await call(`logs/?${p}`);
    if (r.ok) setData(r.data);
  }, [errorsOnly, q, page]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [errorsOnly, q]);

  const retry = async (log, override = false, relink = false) => {
    setBusy(log.id); setNote(null);
    const e = editing[log.id] || {};
    const r = await call(`logs/${log.id}/`, "POST", { awb: e.awb ?? log.awb, packet_id: e.packet_id ?? log.packet_id, override, relink });
    setBusy(null);
    setNote(r.ok ? { ok: true, text: `${r.data.relinked ? "Relinked on Meesho" : "Linked"} ${r.data.link.awb} → ${r.data.link.packet_id} and marked packed.` }
      : { ok: false, text: r.data.error || "Retry failed.", log, canOverride: r.data.can_override, canRelink: r.data.can_relink });
    load(); onChanged();
  };
  const handled = async (log) => {
    await call(`logs/${log.id}/`, "PATCH", { resolved: !log.resolved });
    load(); onChanged();
  };

  return (
    <Card pad={false}>
      <div style={{ padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
        <span style={{ fontWeight: 600, fontSize: 14, flex: 1, minWidth: 140 }}>Log</span>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13, fontWeight: 600 }}>
          <input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} /> Open problems only
        </label>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search AWB, packet, error…" style={{ width: 220 }} />
      </div>
      {note && (
        <div style={{ padding: "8px 14px", fontSize: 13, fontWeight: 600, color: note.ok ? C.good : C.bad, display: "flex", gap: 8, alignItems: "center" }}>
          {note.text}
          {note.canRelink && <Button icon="refresh" onClick={() => retry(note.log, false, true)} size="sm">Relink on Meesho</Button>}
          {note.canOverride && !note.canRelink && <Button onClick={() => retry(note.log, true)} size="sm">Link anyway</Button>}
        </div>
      )}

        <Table>
          <thead><tr>{["When", "What", "AWB", "Packet", "Result", "By", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {data?.logs.length === 0 && <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>{errorsOnly ? "No open problems." : "Nothing logged yet."}</Td></tr>}
            {data?.logs.map((l) => {
              const e = editing[l.id];
              const fixable = !l.ok && !l.resolved && ["LINK", "RELINK", "RETRY"].includes(l.action);
              return (
                <tr key={l.id} style={{ background: !l.ok && !l.resolved ? C.badSoft : undefined }}>
                  <Td nowrap muted>{when(l.at)}</Td>
                  <td>{l.action.toLowerCase()}{l.business_name ? <div style={{ fontSize: 11, color: C.faint }}>{l.business_name}</div> : null}</td>
                  <td style={{ fontFamily: MONO }}>
                    {e ? <Input value={e.awb} onChange={(ev) => setEditing({ ...editing, [l.id]: { ...e, awb: clean(ev.target.value) } })} style={{ width: 150 }} />
                      : l.awb || "—"}
                  </td>
                  <td style={{ fontFamily: MONO }}>
                    {e ? <Input value={e.packet_id} onChange={(ev) => setEditing({ ...editing, [l.id]: { ...e, packet_id: clean(ev.target.value) } })} style={{ width: 150 }} />
                      : l.packet_id || "—"}
                  </td>
                  <td style={{ maxWidth: 380 }}>
                    {l.ok ? <Badge tone="good">OK</Badge> : l.resolved ? <Badge>Handled</Badge> : <Badge tone="bad">Failed</Badge>}
                    {l.error && <div style={{ fontSize: 12, color: l.ok || l.resolved ? C.muted : C.bad, marginTop: 3 }}>{l.error}</div>}
                  </td>
                  <Td muted>{l.user || "—"}</Td>
                  <Td nowrap>
                    {fixable && !e && <Button onClick={() => setEditing({ ...editing, [l.id]: { awb: l.awb, packet_id: l.packet_id } })} size="sm">Edit</Button>}
                    {fixable && <Button onClick={() => retry(l)} disabled={busy === l.id} variant="primary" size="sm" style={{ marginLeft: 4 }}>{busy === l.id ? "…" : "Retry"}</Button>}
                    {!l.ok && <Button onClick={() => handled(l)} size="sm" style={{ marginLeft: 4 }}>{l.resolved ? "Reopen" : "Mark handled"}</Button>}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>

      {data && data.total > data.page_size && (
        <div style={{ padding: 10, display: "flex", gap: 8, justifyContent: "center", alignItems: "center", fontSize: 13 }}>
          <Button icon="back" disabled={page <= 1} onClick={() => setPage(page - 1)} size="sm">Newer</Button>
          Page {page} of {Math.ceil(data.total / data.page_size)}
          <Button iconRight="next" disabled={page * data.page_size >= data.total} onClick={() => setPage(page + 1)} size="sm">Older</Button>
        </div>
      )}
    </Card>
  );
}

/**
 * A linking error that stops the desk: nothing was marked packed, and nothing
 * can be scanned until someone presses OK. Enter / Space don't dismiss it — a
 * scanner ends every code with Enter, and the next parcel's scan mustn't slip
 * past the error.
 */
function BlockingError({ e, onOk, onOverride, onRelink }) {
  const stopKeys = (ev) => { if (["Enter", " ", "Spacebar"].includes(ev.key)) { ev.preventDefault(); ev.stopPropagation(); } };
  useEffect(() => {
    const swallow = (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); } };
    window.addEventListener("keydown", swallow, true);
    return () => window.removeEventListener("keydown", swallow, true);
  }, []);
  const already = e.code === "already_linked" || e.code === "already_linked_here";
  const cancelled = e.code === "cancelled";
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="link-error-title"
      style={{ position: "fixed", inset: 0, zIndex: 4000, background: "rgba(127,29,29,.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card style={{ maxWidth: 520, width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
        <div id="link-error-title" style={{ fontSize: 20, fontWeight: 700, color: already ? C.warn : C.bad }}>
          {e.code === "already_linked_here" ? "⚠ Already linked here" : already ? "⚠ Already linked on Meesho" : cancelled ? "✕ Order cancelled" : "✕ Not linked"} — not marked packed
        </div>
        <div style={{ fontSize: 16, color: C.ink, lineHeight: 1.5, fontWeight: 500 }}>{e.error || "Meesho didn't link it."}</div>
        <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", fontSize: 13 }}>
          <span style={{ color: C.muted }}>AWB</span><b style={{ fontFamily: MONO }}>{e.awb || "—"}</b>
          <span style={{ color: C.muted }}>Packet</span><b style={{ fontFamily: MONO }}>{e.packet || "—"}</b>
          {e.meesho_code && <><span style={{ color: C.muted }}>Meesho said</span><span >{e.meesho_code}</span></>}
        </div>
        {onRelink ? (
          <Alert tone="brand">
            Packed with another label? <b>Relink on Meesho</b> moves packet <b style={{ fontFamily: MONO }}>{e.packet}</b> to
            AWB <b style={{ fontFamily: MONO }}>{e.awb}</b> on Meesho (its own relink) — and marks it packed here.
          </Alert>
        ) : null}
        <div style={{ fontSize: 13, color: C.muted }}>Put this parcel aside and check it. It's in the log below{onRelink ? " — or relink it if this label is the right one" : onOverride ? " — or link it anyway if the packet is right" : ""}.</div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          {onRelink && <Button icon="refresh" onClick={onRelink} onKeyDown={stopKeys} size="lg">Relink on Meesho</Button>}
          {onOverride && !onRelink && <Button onClick={onOverride} onKeyDown={stopKeys} size="lg">Link anyway</Button>}
          <Button onClick={onOk} onKeyDown={stopKeys} variant="primary" size="lg" style={{ minWidth: 140 }}>OK — next</Button>
        </div>
      </Card>
    </div>
  );
}

const dayName = (d) => {
  if (!d) return "Day not known";
  const t = new Date(); const k = (x) => x.toISOString().slice(0, 10);
  const y = new Date(Date.now() - 86400000);
  if (d === k(t)) return "Today";
  if (d === k(y)) return "Yesterday";
  return new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
};
// Meesho names a courier only by id, and a label may carry none: those parcels
// are counted and listed, but get no courier card of their own.
const UNNAMED = new Set(["courier not known", "no courier on label"]);
const named = (c) => !UNNAMED.has(String(c || "").trim().toLowerCase());

// The board's kinds of parcel, in the order a desk deals with them.
const KINDS = [
  { k: "to_pack", label: "To pack", hint: "Label made, not scanned here yet", color: C.brand },
  { k: "packed", label: "Packed · waiting pickup", hint: "Scanned here, or already linked to a packet on Meesho; the courier hasn't picked it up yet", color: C.good },
  { k: "cancelled_after", label: "Packed, then cancelled", hint: "Cancelled after packing — the parcel is here: keep it aside", color: C.bad },
];

/** Everything still here: the totals, and each courier with its packed parcels by the day they were packed. */
function WithUsBoard({ w, kind, setKind, courier, setCourier, isMobile }) {
  if (!w) return null;
  const t = w.totals;
  const done = t.with_us > 0 && t.to_pack + t.no_label + t.meesho_only === 0;
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ fontSize: 16, fontWeight: 700, color: C.ink }}>With us now</span>
        <span style={{ fontSize: 13, color: C.muted, flex: 1, minWidth: 200 }}>
          Every Meesho order not picked up by the courier yet, whatever day it's from — from Meesho's Ready to ship
          {w.read_at ? ` (read ${when(w.read_at)})` : ""} and every scan here, counted the moment it's linked.
        </span>
        <span style={{ fontSize: 14, fontWeight: 700, color: done ? C.good : C.brand }}>
          {t.with_us === 0 ? "Nothing waiting" : done ? "✓ Everything here is packed" : `${t.to_pack + t.no_label + t.meesho_only} still to pack`}
        </span>
      </div>
      <StatGrid>
        <Stat label="With us" value={t.with_us} sub="packed + to pack" onClick={() => setKind(null)} active={!kind} />
        {KINDS.map((x) => (
          <Stat key={x.k} label={x.label} value={t[x.k]} sub={x.k === "to_pack" && t.overdue ? `${t.overdue} past dispatch-by` : x.hint} onClick={() => setKind(kind === x.k ? null : x.k)} active={kind === x.k} tone={x.color} />
        ))}
      </StatGrid>
      {w.packed_by_day.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
          <span style={{ fontWeight: 600, color: C.ink2 }}>Packed, waiting pickup:</span>
          {w.packed_by_day.map((d) => (
            <Badge key={d.day} tone="good">
              {dayName(d.day)} · {d.count}</Badge>
          ))}
        </div>
      )}
      {w.by_courier.some((c) => named(c.courier)) && (
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "repeat(auto-fill, minmax(250px, 1fr))" }}>
          {w.by_courier.filter((c) => named(c.courier)).map((c) => {
            const tone = courierTone(c.courier);
            const on = courier === c.courier;
            const left = c.to_pack + c.no_label + c.meesho_only;
            const pct = c.with_us ? (100 * c.packed) / c.with_us : 0;
            return (
              <button key={c.courier} onClick={() => setCourier(on ? null : c.courier)} aria-pressed={on}
                style={{ textAlign: "left", cursor: "pointer", minWidth: 0, background: on ? tone.bg : C.surface,
                  border: `2px solid ${on ? tone.solid : tone.border}`, borderRadius: R.lg, padding: "10px 12px",
                  display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ fontWeight: 700, color: tone.fg, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.courier}</span>
                  <span style={{ fontWeight: 700, color: C.ink }}>{c.with_us} with us</span>
                </span>
                <span style={{ display: "flex", gap: 12, alignItems: "baseline" }}>
                  <span><span style={{ fontWeight: 700, fontSize: 24, color: C.good }}>{c.packed}</span>
                    <span style={{ fontSize: 12, color: C.muted }}> packed</span></span>
                  <span><span style={{ fontWeight: 700, fontSize: 24, color: left ? C.brand : C.lineStrong }}>{left}</span>
                    <span style={{ fontSize: 12, color: C.muted }}> to pack</span></span>
                </span>
                <span style={{ height: 6, borderRadius: R.full, background: C.sunken, overflow: "hidden" }}>
                  <span style={{ display: "block", height: "100%", width: `${pct}%`, background: left ? tone.solid : C.good }} /></span>
                {c.packed_by_day.length > 0 && (
                  <span style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {c.packed_by_day.map((d) => <Badge key={d.day} tone="good">{dayName(d.day)} {d.count}</Badge>)}
                  </span>
                )}
                <span style={{ fontSize: 12, color: C.muted }}>
                  {[c.to_pack && `${c.to_pack} labelled`, c.no_label && `${c.no_label} no label`, c.meesho_only && `${c.meesho_only} on Meesho only`,
                    c.overdue && `${c.overdue} overdue`, c.cancelled_after && `${c.cancelled_after} cancelled after packing`].filter(Boolean).join(" · ") || (left ? "" : "✓ all packed")}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/** The parcels of one kind (or every kind still to pack), by courier — cards that fit a phone or a desk. */
function BoardOrders({ w, kind, setKind, courier, setCourier, isMobile }) {
  const [q, setQ] = useState("");
  if (!w?.orders) return null;
  const k = kind || "to_pack_all";
  const list = k === "to_pack_all" ? [...w.orders.to_pack, ...w.orders.meesho_only, ...w.orders.no_label] : w.orders[k] || [];
  const needle = q.trim().toLowerCase();
  const rows = list.filter((o) => (!courier || o.courier === courier)
    && (!needle || [o.sku, o.awb, o.sub_order_no, o.business_name, o.packet_id].some((v) => String(v || "").toLowerCase().includes(needle))));
  const groups = {};
  for (const o of rows) {
    const g = k === "packed" ? `${o.courier} · packed ${dayName(String(o.packed_on || ""))}` : o.courier;
    (groups[g] = groups[g] || []).push(o);
  }
  const meta = KINDS.find((x) => x.k === k);
  const kindOf = new Map();
  KINDS.forEach((x) => (w.orders[x.k] || []).forEach((o) => kindOf.set(o, x)));
  const tabs = [{ k: null, label: "Still to pack", n: w.totals.to_pack + w.totals.no_label + w.totals.meesho_only }, ...KINDS.map((x) => ({ k: x.k, label: x.label, n: w.totals[x.k] }))];
  return (
    <Card id="not-scanned" pad={false} style={{ scrollMarginTop: 12 }}>
      <div style={{ padding: "10px 14px", display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", borderBottom: `1px solid ${C.sunken}` }}>
        {tabs.map((t) => (
          <Button key={t.k || "all"} onClick={() => setKind(t.k)} aria-pressed={kind === t.k}
 variant={kind === t.k ? "soft" : "secondary"} size="sm">{t.label} · {t.n}</Button>
        ))}
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, AWB, sub-order, packet…"
 style={{ width: isMobile ? "100%" : 240, marginLeft: isMobile ? 0 : "auto" }} />
      </div>
      {courier && (
        <div style={{ padding: "6px 14px", fontSize: 13, borderBottom: `1px solid ${C.sunken}` }}>
          Showing {courier} only · <Button onClick={() => setCourier(null)} size="sm">All couriers</Button>
        </div>
      )}
      {meta && <div style={{ padding: "6px 14px", fontSize: 12, color: C.muted }}>{meta.hint}</div>}
      {rows.length === 0 ? (
        <div style={{ padding: 22, textAlign: "center", fontSize: 14, fontWeight: 600, color: list.length ? C.muted : C.good }}>
          {list.length ? "Nothing matches." : k === "to_pack_all" ? "✓ Every parcel here is packed." : "None."}</div>
      ) : (
        <div style={{ maxHeight: isMobile ? "none" : 640, overflowY: isMobile ? "visible" : "auto" }}>
          {Object.entries(groups).map(([name, items]) => {
            const t = courierTone(items[0].courier);
            return (
              <div key={name}>
                <div style={{ position: "sticky", top: 0, zIndex: 1, padding: "6px 14px", background: t.bg, color: t.fg, fontWeight: 700, fontSize: 13,
                  borderTop: `1px solid ${t.border}`, borderBottom: `1px solid ${t.border}` }}>{name} · {items.length}</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 290px), 1fr))" }}>
                  {items.map((o) => {
                    const ko = kindOf.get(o);
                    return (
                      <div key={`${o.business_id}-${o.sub_order_no}-${o.awb}`} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 12px",
                        borderBottom: `1px solid ${C.sunken}`, borderRight: `1px solid ${C.sunken}`, minWidth: 0,
                        background: o.overdue ? C.warnSoft : undefined }}>
                        <Photo url={o.image_url} fallback={o.image_fallback_url} size={48} />
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, wordBreak: "break-all" }}>
                            {o.sku || "—"}{o.size && o.size !== "Free Size" ? <span style={{ fontWeight: 600, color: C.muted, fontSize: 12 }}> · {o.size}</span> : null}
                            {(o.qty || 1) > 1 && <span style={{ marginLeft: 6, color: C.onBrand, background: C.bad, borderRadius: R.sm, padding: "0 6px" }}>×{o.qty}</span>}
                          </div>
                          <div style={{ fontSize: 12, color: C.ink2, marginTop: 2, wordBreak: "break-all" }}>
                            <span style={{ fontFamily: MONO }}>{o.awb || "no AWB yet"}</span>
                            {o.packet_id ? <> <span style={{ fontFamily: MONO }}>{o.packet_id}</span></> : null}
                            {o.business_name ? ` · ${o.business_name}` : ""}</div>
                          <div style={{ fontSize: 12, color: C.faint, display: "flex", gap: 6, flexWrap: "wrap" }}>
                            <span style={{ fontFamily: MONO }}>{o.sub_order_no}</span>
                            {o.dispatch_by && <span style={{ color: o.overdue ? C.bad : C.muted, fontWeight: o.overdue ? 600 : 500 }}>dispatch by {dayName(o.dispatch_by)}</span>}
                            {o.linked_at && <span>packed {when(o.linked_at)}</span>}
                            {k === "to_pack_all" && ko && ko.k !== "to_pack" && <span style={{ color: ko.color, fontWeight: 600 }}>{ko.label.toLowerCase()}</span>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/**
 * Scan → today: the day's labels, how many are packed and how many are left —
 * one big number and a bar — this session's pace, and each courier as a slim
 * row (tap one to list only its parcels).
 */
function TodayProgress({ w, plan, count, cancelledAfter, session, at, courier, setCourier, isMobile }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  if (!w) return null;
  const t0 = w.totals;
  const total = t0.with_us, packed = t0.packed, left = t0.to_pack + t0.no_label + t0.meesho_only;
  const pct = total ? Math.round((100 * packed) / total) : 0;
  const done = total > 0 && left === 0;
  const recent = session.filter((t) => Date.now() - t < 10 * 60000).length;
  const lastAt = session.length ? session[session.length - 1] : null;
  const since = lastAt ? Math.round((Date.now() - lastAt) / 1000) : null;
  const couriers = w.by_courier.filter((c) => named(c.courier) && c.with_us > 0)
    .map((c) => ({ courier: c.courier, total: c.with_us, linked: c.packed, left: c.to_pack + c.no_label + c.meesho_only }));
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>With us now</span>
        <LiveDot at={at} />
        <span style={{ marginLeft: "auto", fontSize: 13, color: C.ink2 }}><b style={{ color: C.good }}>{count ?? 0}</b> packed today</span>
      </div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 14, flexWrap: "wrap" }}>
        <div style={{ lineHeight: 1 }}>
          <span style={{ fontWeight: 700, fontSize: isMobile ? 40 : 48, color: done ? C.good : C.ink }}>{packed}</span>
          <span style={{ fontSize: 16, fontWeight: 600, color: C.faint }}> / {total} packed</span>
        </div>
        <div style={{ fontSize: 16, fontWeight: 700, color: done ? C.good : left ? C.brand : C.faint, paddingBottom: 4 }}>
          {total === 0 ? "Nothing waiting" : done ? "✓ All packed" : `${left} left to pack`}
        </div>
      </div>
      <div style={{ height: 10, borderRadius: R.full, background: C.sunken, overflow: "hidden" }} role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${pct}%`, height: "100%", borderRadius: R.full, background: done ? C.good : C.brand }} />
      </div>
      <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13, color: C.ink2 }}>
        <span>This session <b style={{ color: C.ink }}>{session.length}</b>{recent ? ` · ${(recent / 10).toFixed(1)}/min` : ""}</span>
        <span>Last scan <b style={{ color: C.ink }}>{since == null ? "—" : since < 60 ? `${since}s ago` : since < 3600 ? `${Math.floor(since / 60)} min ago` : time(new Date(lastAt).toISOString())}</b></span>
        {t0.overdue ? <span style={{ color: C.bad, fontWeight: 600 }}>{t0.overdue} past dispatch-by</span> : null}
        {t0.cancelled_after || cancelledAfter ? <span style={{ color: C.bad, fontWeight: 600 }}>{t0.cancelled_after || cancelledAfter} cancelled after packing — keep aside</span> : null}
        {plan?.total ? <span>Today's labels <b style={{ color: C.ink }}>{plan.linked}/{plan.total}</b></span> : null}
      </div>
      {couriers.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))", gap: "4px 16px",
          borderTop: `1px solid ${C.sunken}`, paddingTop: 10 }}>
          {couriers.map((c) => {
            const t = courierTone(c.courier);
            const on = courier === c.courier;
            const cp = c.total ? (100 * c.linked) / c.total : 0;
            return (
              <button key={c.courier} onClick={() => setCourier(on ? null : c.courier)} aria-pressed={on}
                style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: "2px 10px", alignItems: "center", textAlign: "left",
                  border: `1px solid ${on ? t.solid : "transparent"}`, background: on ? t.bg : "transparent", borderRadius: R.md,
                  padding: "6px 8px", cursor: "pointer", minHeight: 0 }}>
                <span style={{ fontWeight: 600, fontSize: 13, color: t.fg, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.courier}</span>
                <span style={{ fontSize: 13, color: C.ink2, whiteSpace: "nowrap" }}>
                  <b style={{ color: c.left ? C.ink : C.good }}>{c.linked}/{c.total}</b>
                  {c.left ? <span style={{ color: C.brand, fontWeight: 600 }}> · {c.left} left</span> : " ✓"}
                </span>
                <span style={{ gridColumn: "1 / -1", height: 5, borderRadius: R.full, background: C.sunken, overflow: "hidden" }}>
                  <span style={{ display: "block", height: "100%", width: `${cp}%`, background: c.left ? t.solid : C.good }} />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/** Scan → the parcels: what's left to pack today, or what was packed — tap to switch; one courier when one is picked. */
function ScanLists({ w, courier, setCourier, isMobile }) {
  const [show, setShow] = useState("left");
  const [q, setQ] = useState("");
  if (!w?.orders) return null;
  const needle = q.trim().toLowerCase();
  const match = (o) => (!courier || o.courier === courier)
    && (!needle || [o.sku, o.awb, o.sub_order_no, o.packet_id, o.business_name].some((v) => String(v || "").toLowerCase().includes(needle)));
  // Overdue first, then by courier; packed newest first.
  const leftAll = [...w.orders.to_pack, ...w.orders.meesho_only, ...w.orders.no_label]
    .sort((a, b) => (b.overdue ? 1 : 0) - (a.overdue ? 1 : 0) || String(a.courier).localeCompare(String(b.courier)));
  const left = leftAll.filter(match);
  const packed = [...w.orders.packed].sort((a, b) => String(b.linked_at || "").localeCompare(String(a.linked_at || ""))).filter(match);
  const nLeft = w.totals.to_pack + w.totals.no_label + w.totals.meesho_only;
  const rows = show === "left" ? left : packed;
  const seg = (k, label, n, color) => (
    <button key={k} onClick={() => setShow(k)} aria-pressed={show === k}
      style={{ flex: 1, border: "none", borderRadius: R.md, padding: "8px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer",
        background: show === k ? C.surface : "transparent", color: show === k ? color : C.muted }}>{label} · {n}</button>
  );
  return (
    <Card pad={false}>
      <div style={{ padding: isMobile ? 10 : 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", borderBottom: `1px solid ${C.sunken}` }}>
        <div role="tablist" style={{ display: "flex", gap: 3, padding: 3, borderRadius: R.md, background: C.sunken, flex: isMobile ? "1 1 100%" : "0 0 300px" }}>
          {seg("left", "Left to pack", nLeft, C.brand)}
          {seg("packed", "Packed", w.totals.packed, "#15803D")}
        </div>
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, AWB, sub-order…" aria-label="Search parcels"
 style={{ flex: 1, minWidth: 160 }} />
        {courier && <Button onClick={() => setCourier(null)} size="sm">{courier} </Button>}
      </div>
      {rows.length === 0 ? (
        <div style={{ padding: 22, textAlign: "center", fontSize: 14, fontWeight: 600, color: show === "left" && !needle && !courier ? C.good : C.muted }}>
          {needle || courier ? "Nothing matches." : show === "left" ? "✓ Every parcel with us is packed." : "Nothing packed and waiting for pickup."}
        </div>
      ) : (
        <div style={{ maxHeight: isMobile ? "none" : 600, overflowY: isMobile ? "visible" : "auto",
          display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 340px), 1fr))", alignContent: "start" }}>
          {rows.map((o) => {
            const t = courierTone(o.courier || "");
            return (
              <div key={`${o.business_id}-${o.sub_order_no}-${o.awb}`}
                style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", borderBottom: `1px solid ${C.sunken}`,
                  borderRight: isMobile ? "none" : `1px solid ${C.sunken}`, minWidth: 0,
                  background: o.overdue && show === "left" ? C.warnSoft : undefined }}>
                <Photo url={o.image_url} fallback={o.image_fallback_url} size={44} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", gap: 6, alignItems: "baseline", flexWrap: "wrap" }}>
                    <span style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-all" }}>{o.sku || "—"}</span>
                    {o.size && o.size !== "Free Size" ? <span style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>{o.size}</span> : null}
                    {(o.qty || 1) > 1 && <span style={{ fontSize: 12, fontWeight: 700, color: C.onBrand, background: C.bad, borderRadius: R.sm, padding: "0 6px" }}>×{o.qty}</span>}
                  </div>
                  <div style={{ fontSize: 12, color: C.muted, display: "flex", gap: 6, flexWrap: "wrap", marginTop: 2 }}>
                    {named(o.courier) && <span style={{ fontWeight: 600, color: t.fg }}>{o.courier}</span>}
                    <span style={{ fontFamily: MONO, wordBreak: "break-all" }}>{o.awb || "no label yet"}{show === "packed" && o.packet_id ? ` ↔ ${o.packet_id}` : ""}</span>
                    {o.business_name && <span>· {o.business_name}</span>}
                  </div>
                  <div style={{ fontSize: 12, color: C.faint, display: "flex", gap: 6, flexWrap: "wrap" }}>
                    {show === "packed" && o.linked_at && <span style={{ color: C.good, fontWeight: 600 }}>packed {when(o.linked_at)}</span>}
                    {show === "left" && o.dispatch_by && <span style={{ color: o.overdue ? C.bad : C.muted, fontWeight: o.overdue ? 600 : 500 }}>dispatch by {dayName(o.dispatch_by)}</span>}
                    {show === "packed" && o.on_meesho && <span style={{ color: C.good, fontWeight: 600 }}>linked on Meesho</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

/** "● Live" — the counts are read every few seconds; grey if they haven't been for a while. */
function LiveDot({ at }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 5000); return () => clearInterval(t); }, []);
  const stale = !at || Date.now() - at.getTime() > 20000;
  return (
    <span title={at ? `Counts read at ${at.toLocaleTimeString("en-IN")}` : "Not read yet"}
      style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 11, fontWeight: 600, color: stale ? C.faint : C.good,
         }}>
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: R.full, background: stale ? C.lineStrong : C.good }} />
      {stale ? "Reconnecting" : "Live"}
    </span>
  );
}

export function MeeshoLinkingTab() {
  const isMobile = useIsMobile();
  const [data, setData] = useState(null);
  const [awb, setAwb] = useState("");
  const [packet, setPacket] = useState("");
  const [result, setResult] = useState(null);
  const [blocked, setBlocked] = useState(null);     // an error the desk must acknowledge before scanning on
  const [sending, setSending] = useState(false);
  const [q, setQ] = useState("");
  const [logKey, setLogKey] = useState(0);
  const [courierBusy, setCourierBusy] = useState(false);
  const [relinking, setRelinking] = useState(null);     // {id, packet} — a link being sent to Meesho again
  const [checking, setChecking] = useState(false);
  const [rowNote, setRowNote] = useState(null);
  const [courier, setCourier] = useState(null);
  const [muted, setMute] = useState(isMuted());
  const [countsAt, setCountsAt] = useState(null);     // when the counts on screen were read
  const [kind, setKind] = useState(null);             // the board's list: null = everything still to pack
  const [session, setSession] = useState([]);         // when each green scan of this session was made
  const [showLinks, setShowLinks] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [pick, setPick] = useState(null);             // Scan: one courier's parcels only
  const [view, setView] = useTabParam("view", ["scan", "with-us"]);
  // The phone's camera as the scanner: AWB, then packet QR (either order) — linked when both are in.
  const [camera, setCamera] = useState(false);
  const cameraRef = useRef(false);
  cameraRef.current = camera;
  const camPending = useRef({ awb: null, packet: null });
  const [camStep, setCamStep] = useState(null);       // {awb} | {packet} — the half scanned so far
  const camDone = useRef({ codes: new Set(), at: 0 }); // the last parcel's codes: the camera still sees them
  const inFlight = useRef(false);
  const blockedRef = useRef(null);
  const reloadTimer = useRef(null);
  const awbRef = useRef(null);
  const packetRef = useRef(null);
  // When each code started arriving: a scanner types a whole code in a blink,
  // a person doesn't — Meesho is told which ("SCAN" / "MANUAL"), as its panel does.
  const typed = useRef({ awb: null, packet: null, awbAt: null });

  const load = useCallback(async () => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    const r = await call(`?${p}`);
    if (r.ok) { setData(r.data); setCountsAt(new Date()); }
  }, [q]);
  // The day's counts as the server has them right now — from a scan's own answer, or read again.
  const applyCounts = useCallback((c) => {
    if (!c) return false;
    let sameDay = true;
    setData((prev) => {
      if (!prev) return prev;
      if (String(c.day) !== String(prev.day)) { sameDay = false; return prev; }
      const left = c.plan.left_awbs ? new Set(c.plan.left_awbs) : null;
      const plan = prev.plan && { ...prev.plan, ...c.plan, left_awbs: undefined,
        left_orders: left ? prev.plan.left_orders.filter((o) => left.has(o.awb)) : prev.plan.left_orders };
      let with_us = prev.with_us;
      if (c.with_us && with_us) {
        const still = new Set(c.with_us.to_pack_awbs || []);
        with_us = { ...with_us, ...c.with_us, orders: with_us.orders && { ...with_us.orders,
          to_pack: with_us.orders.to_pack.filter((o) => still.has(o.awb)) } };
      }
      return { ...prev, count: c.count, cancelled_after: c.cancelled_after, by_courier: c.by_courier, plan, with_us };
    });
    setCountsAt(new Date());
    return sameDay;
  }, []);
  const readCounts = useCallback(async () => {
    const r = await call("counts/").catch(() => null);
    if (r?.ok && !applyCounts(r.data)) load();      // the packing day turned: read everything again
  }, [applyCounts, load]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { awbRef.current?.focus(); }, []);
  // The full list again a few seconds after the last link — never in a scan's way.
  const reloadSoon = useCallback((ms = 4000) => { clearTimeout(reloadTimer.current); reloadTimer.current = setTimeout(load, ms); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (!inFlight.current) load(); }, 60000);   // labels downloaded meanwhile
    // The counts, live: read again every 5 seconds while the page is open — scans at another desk show too.
    const live = setInterval(() => { if (!inFlight.current && document.visibilityState === "visible") readCounts(); }, 5000);
    return () => { clearInterval(t); clearInterval(live); clearTimeout(reloadTimer.current); };
  }, [load, readCounts]);

  // A link Meesho took: shown from its own answer at once — the link, and the day's counts with it in them.
  const applyLinked = (d) => {
    if (!d?.link) return;
    const l = d.link;
    const fresh = !data?.links.some((x) => x.id === l.id);
    setData((prev) => {
      if (!prev) return prev;
      const links = [l, ...prev.links.filter((x) => x.id !== l.id)];
      // The parcel moves from "left to pack" to "packed" on the With us lists at once — the reload a few seconds later confirms it.
      const wo = prev.with_us?.orders;
      if (wo) {
        const hit = [...wo.to_pack, ...wo.meesho_only, ...wo.no_label].find((o) => o.awb === l.awb);
        const drop = (xs) => xs.filter((o) => o.awb !== l.awb);
        if (hit) {
          prev = { ...prev, with_us: { ...prev.with_us, orders: { ...wo, to_pack: drop(wo.to_pack), meesho_only: drop(wo.meesho_only), no_label: drop(wo.no_label),
            packed: [{ ...hit, packet_id: l.packet_id, linked_at: l.linked_at, packed_on: l.linked_at?.slice(0, 10) }, ...drop(wo.packed)] } } };
        }
      }
      if (d.counts) return { ...prev, links };
      // No counts in the answer: count it here — it's packed the moment Meesho said yes.
      let plan = prev.plan;
      const hit = plan?.left_orders.find((o) => o.awb === l.awb);
      if (plan && fresh) {
        const courier = hit?.courier;
        plan = { ...plan, linked: plan.linked + 1, total: hit ? plan.total : plan.total + 1, left: hit ? Math.max(0, plan.left - 1) : plan.left,
          left_orders: plan.left_orders.filter((o) => o.awb !== l.awb),
          by_courier: plan.by_courier.map((c) => (courier && c.courier === courier ? { ...c, linked: c.linked + 1, left: Math.max(0, c.left - 1) } : c)) };
      }
      return { ...prev, links, count: (prev.count || 0) + (fresh ? 1 : 0), plan };
    });
    if (d.counts) applyCounts(d.counts);
  };
  // Any error or alert: both fields are emptied at once, so the next scan starts fresh —
  // the error itself still shows which AWB and packet it was (and "Link anyway" uses those).
  const stop = (b) => {
    setResult(null);
    setAwb(""); setPacket("");
    typed.current = { awb: null, packet: null, awbAt: null };
    setBlocked(b);
    document.activeElement?.blur?.();
    if (String(b.code || "").startsWith("already_linked")) sounds.warn(); else sounds.error();
    navigator.vibrate?.([200, 100, 200, 100, 200]);
  };

  // Put the cursor in a field, its text selected — a fresh scan replaces it.
  const focusField = (ref) => setTimeout(() => { if (cameraRef.current) return; ref.current?.focus(); ref.current?.select(); }, 50);   // after the fields are enabled again
  // Which field a refusal is about — its border shows red.
  const AWB_ERRORS = ["unknown_awb", "two_packets", "scan_failed"];
  const method = (startedAt) => (startedAt && Date.now() - startedAt < 600 ? "SCAN" : "MANUAL");
  const onType = (field, setter) => (e) => {
    if (!e.target.value) typed.current[field] = null;
    else if (!typed.current[field]) typed.current[field] = Date.now();
    setter(e.target.value);
  };

  const link = async (a, p, override = false, relink = false) => {
    if (inFlight.current) return;                          // one link at a time — a double Enter never sends twice
    // Linked here already with this very packet: said at once, without asking Meesho.
    const dup = !override && !relink && data?.links.find((x) => x.awb === a && x.packet_id === p);
    if (dup) {
      stop({ awb: a, packet: p, code: "already_linked_here",
        error: `AWB ${a} was linked to ${p} here at ${time(dup.linked_at)}${dup.linked_by ? ` by ${dup.linked_by}` : ""} — scan the next parcel.` });
      return;
    }
    inFlight.current = true;
    setSending(true);
    setBlocked(null);
    const t = typed.current;
    let r;
    try {
      r = await call("", "POST", {
        awb: a, packet_id: p, override, relink,
        awb_method: t.awbMethod || "MANUAL", awb_ts: t.awbAt || Date.now(),
        packet_method: method(t.packet), packet_ts: Date.now(),
      });
    } catch (e) {
      r = { ok: false, data: e?.name === "AbortError"
        ? { error: "No answer in 30 seconds — it may or may not have linked. Check “Today's links” (or the log) before scanning this parcel again.", code: "timeout" }
        : { error: "Couldn't reach the server — nothing was linked or marked packed. Check the internet connection.", code: "network" } };
    } finally {
      inFlight.current = false;
      setSending(false);
    }
    if (r.ok) {
      // Linked on Meesho, and only then marked packed: on to the next parcel.
      sounds.ok();
      navigator.vibrate?.(60);
      setResult({ ok: true, ...r.data });
      camPending.current = { awb: null, packet: null }; setCamStep(null);
      camDone.current = { codes: new Set([a, p]), at: Date.now() };
      if (!data?.links.some((x) => x.id === r.data.link?.id)) setSession((xs) => [...xs, Date.now()]);
      applyLinked(r.data);
      setAwb(""); setPacket("");
      typed.current = { awb: null, packet: null, awbAt: null };
      focusField(awbRef);
      reloadSoon();
    } else {
      // Anything else — refused, already linked, not found: nothing was marked
      // packed. The screen stops until someone presses OK.
      stop({ awb: a, packet: p, ...r.data });
      camPending.current = { awb: null, packet: null }; setCamStep(null);
      camDone.current = { codes: new Set([a, p]), at: Date.now() };
      setLogKey((k) => k + 1);
      reloadSoon(r.data.code === "timeout" ? 500 : 4000);
    }
  };
  // Scanned with another label: Meesho's relink moves the packet to this AWB.
  const relinkBlocked = () => { const b = blockedRef.current; if (b) link(b.awb, b.packet, false, true); };
  // OK on the error: both fields are already empty — start again from the AWB.
  const acknowledge = () => {
    setBlocked(null);
    // The refused parcel's codes can be read again in a few seconds (fix it and rescan), not 30.
    camDone.current = { ...camDone.current, at: Date.now() - 25000 };
    setAwb(""); setPacket("");
    typed.current = { awb: null, packet: null, awbAt: null };
    focusField(awbRef);
  };

  // A scanner types the code and presses Enter: AWB → on to the packet; packet → link.
  const onAwbEnter = (e) => {
    e.preventDefault();
    const code = clean(awb);
    if (!code) return;
    if (isPacket(code)) {                                   // the packet QR scanned first: put it where it belongs
      setPacket(code); setAwb("");
      focusField(awbRef);
      return;
    }
    setAwb(code);
    typed.current.awbMethod = method(typed.current.awb);
    typed.current.awbAt = Date.now();
    if (clean(packet)) link(code, clean(packet));
    else focusField(packetRef);
  };
  const onPacketEnter = (e) => {
    e.preventDefault();
    const code = clean(packet);
    if (!code) return;
    setPacket(code);
    if (!clean(awb)) { focusField(awbRef); return; }
    link(clean(awb), code);
  };
  const clearAll = () => { setAwb(""); setPacket(""); setResult(null); focusField(awbRef); };

  // A code the camera read: the AWB or the packet QR, in either order; both in → link.
  const onCamera = (raw) => {
    const code = clean(raw);
    if (!code || inFlight.current || blockedRef.current) return;          // linking, or an error to acknowledge first
    const done = camDone.current;
    if (done.codes.has(code) && Date.now() - done.at < 30000) return;     // the parcel just linked, still in view
    const pend = camPending.current;
    const now = Date.now();
    if (isPacket(code)) {
      if (pend.packet === code) return;
      if (pend.awb) {
        typed.current = { awbMethod: "SCAN", awbAt: pend.awbAt, packet: now };
        link(pend.awb, code);
      } else {
        camPending.current = { awb: null, packet: code };
        setCamStep({ packet: code });
      }
      return;
    }
    if (pend.awb === code) return;
    if (pend.packet) {
      typed.current = { awbMethod: "SCAN", awbAt: now, packet: now };
      link(code, pend.packet);
    } else {
      camPending.current = { awb: code, packet: null, awbAt: now };
      setCamStep({ awb: code });
    }
  };
  // What the camera's panel shows: linking, the error, the parcel just linked, or the half scanned so far.
  const camLatest = blocked ? { kind: "err", title: blocked.code?.startsWith?.("already_linked") ? "Already linked" : "Not linked — stop and look",
                                lines: [blocked.error || "Refused.", blocked.awb && `AWB ${blocked.awb}${blocked.packet ? ` ↔ ${blocked.packet}` : ""}`].filter(Boolean) }
    : camStep?.awb ? { kind: "warn", title: "AWB read — now the packet QR", lines: [camStep.awb] }
    : camStep?.packet ? { kind: "warn", title: "Packet read — now the AWB", lines: [camStep.packet] }
    : result?.ok ? { kind: "ok", title: result.relinked ? "Relinked on Meesho & packed — scan the next AWB" : "Linked & packed — scan the next AWB",
                     lines: [[result.product?.sku || result.link?.sku, result.product?.qty > 1 ? `× ${result.product.qty}` : ""].filter(Boolean).join(" "),
                             `${result.link?.awb} ↔ ${result.link?.packet_id}`, result.link?.courier].filter(Boolean),
                     image_url: result.product?.image_url }
    : null;

  // Send a link to Meesho again — the same packet, or a new one typed in.
  const relink = async (l, packetId) => {
    setRowNote(null);
    const r = await call(`${l.id}/relink/`, "POST", { packet_id: packetId || l.packet_id, packet_method: packetId ? "SCAN" : "MANUAL" })
      .catch(() => ({ ok: false, data: { error: "No answer from the server." } }));
    if (r.ok) sounds.ok(); else sounds.error();
    setRelinking(null);
    setRowNote(r.ok
      ? { ok: true, text: `Relinked ${l.awb} → ${r.data.link?.packet_id || packetId || l.packet_id} on Meesho.` }
      : { ok: false, text: `${r.data.error || "Relink failed — it's in the log."} Not marked packed.` });
    load(); setLogKey((k) => k + 1);
  };
  // Read Meesho's lists again, then show each link's state from them.
  const checkMeesho = async () => {
    setChecking(true);
    await call("check/", "POST");
    for (let i = 0; i < 20; i++) {
      await new Promise((ok) => setTimeout(ok, 3000));
      const st = await fetch(`${API}/meesho-orders/linking/`).then((x) => x.json()).catch(() => null);
      if (st && !st.syncing) break;
    }
    await load();
    setChecking(false);
  };
  const unlink = async (l) => {
    if (!(await confirm(`Unlink AWB ${l.awb} from packet ${l.packet_id}? (It stays packed in Order Scan.)`))) return;
    await call(`${l.id}/`, "DELETE");
    load(); setLogKey((k) => k + 1);
  };
  const refreshCouriers = async () => {
    setCourierBusy(true);
    await call("couriers/refresh/", "POST");
    setCourierBusy(false);
    load();
  };
  const renameCourier = async (c) => {
    const name = window.prompt(`Name for courier #${c.carrier_id}:`, c.name || "");
    if (name === null) return;
    await call(`couriers/${c.carrier_id}/`, "PATCH", { name });
    load();
  };

  blockedRef.current = blocked;
  if (!data) return <Loading />;
  const r = result;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {blocked && !camera && <BlockingError e={blocked} onOk={acknowledge}
        onOverride={blocked.can_override ? () => link(blocked.awb, blocked.packet, true) : null}
        onRelink={blocked.can_relink ? relinkBlocked : null} />}
      {camera && (
        <BarcodeScanner
          continuous
          title="Link parcels"
          hint="Point at the label's AWB, then the packet QR — linked when both are read"
          progress={data.with_us ? { done: data.with_us.totals.packed, total: data.with_us.totals.with_us, label: "packed" } : undefined}
          latest={camLatest}
          busy={sending}
          onDetected={onCamera}
          onClose={() => { setCamera(false); camPending.current = { awb: null, packet: null }; setCamStep(null); }}
          latestAction={blocked ? (
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={acknowledge} variant="primary" style={{ flex: 1 }}>OK — next parcel</Button>
              {blocked.can_relink
                ? <Button icon="refresh" onClick={relinkBlocked} >Relink</Button>
                : blocked.can_override && <Button onClick={() => link(blocked.awb, blocked.packet, true)} >Link anyway</Button>}
            </div>
          ) : camStep ? (
            <Button onClick={() => { camPending.current = { awb: null, packet: null }; setCamStep(null); }}
 size="sm" style={{ alignSelf: "flex-start" }}>Start this parcel again</Button>
          ) : null}
 />
      )}

      <Tabs value={view} onChange={setView} tabs={[
        { key: "scan", label: "Scan", icon: "scan", count: data.with_us ? `${data.with_us.totals.packed}/${data.with_us.totals.with_us}` : null },
        { key: "with-us", label: "With us", icon: "inventory", count: data.with_us?.totals.with_us ?? null },
      ]} />

      {view === "scan" && <>
        {/* The scanner: AWB, then packet — Enter (a scanner sends it) moves on and links. */}
        <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13, color: C.muted, flex: 1 }}>Scan the label's AWB, then the packet QR. A chirp means linked; an alarm means stop and look.</span>
            <Button icon="soundOff" onClick={() => { const m = !muted; setMuted(m); setMute(m); if (!m) sounds.ok(); }} aria-pressed={!muted} aria-label={muted ? "Sound off" : "Sound on"}
 size="sm">{muted ? "" : ""}</Button>
          </div>
          <div style={{ display: "grid", gap: 10, gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "minmax(0, 1fr) minmax(0, 1fr) auto", alignItems: "end" }}>
            <form onSubmit={onAwbEnter} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="link-awb" style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>1 · AWB</label>
              <Input id="link-awb" ref={awbRef} value={awb} onChange={onType("awb", setAwb)} autoFocus readOnly={sending} disabled={!!blocked}
                inputMode={isMobile ? "text" : undefined} enterKeyHint="next"
                autoComplete="off" placeholder="Scan the AWB…"
 mono />
            </form>
            <form onSubmit={onPacketEnter} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <label htmlFor="link-packet" style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>2 · Packet QR (KP…)</label>
              <Input id="link-packet" ref={packetRef} value={packet} onChange={onType("packet", setPacket)} readOnly={sending} disabled={!!blocked}
                enterKeyHint="go"
                autoComplete="off" placeholder="Scan the packet QR…"
 mono />
            </form>
            <div style={{ display: "flex", gap: 8 }}>
              <Button onClick={() => (clean(awb) && clean(packet) ? link(clean(awb), clean(packet)) : focusField(clean(awb) ? packetRef : awbRef))}
                disabled={sending} variant="primary" style={{ flex: isMobile ? 1 : "none", minWidth: 110 }}>
                {sending ? "Linking…" : "Link"}
              </Button>
              {(awb || packet || r) && <Button onClick={clearAll} >Clear</Button>}
            </div>
          </div>
          <Button icon="camera" onClick={() => { setResult(null); setCamera(true); }} disabled={!!blocked}
 variant={isMobile ? "primary" : "secondary"} size={isMobile ? "lg" : "sm"} style={{ alignSelf: isMobile ? "stretch" : "flex-start" }}>
            Scan with the camera
          </Button>
          {sending && (
            <div role="status" style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14, fontWeight: 600, color: C.ink2, padding: "4px 2px" }}>
              <Spinner size={18} /> Linking on Meesho…
            </div>
          )}
          {!sending && r?.ok && <LinkedCard r={r} />}
          {data.open_errors > 0 && (
            <Button icon="alert" onClick={() => { setShowMore(true); setTimeout(() => document.getElementById("link-log")?.scrollIntoView({ behavior: "smooth" }), 50); }}
 variant="danger" size="sm" style={{ alignSelf: "flex-start" }}>{data.open_errors} scan problem{data.open_errors === 1 ? "" : "s"} to look at</Button>
          )}
        </Card>

        <TodayProgress w={data.with_us} plan={data.plan} count={data.count} cancelledAfter={data.cancelled_after} session={session} at={countsAt}
          courier={pick} setCourier={setPick} isMobile={isMobile} />
        <ScanLists w={data.with_us} courier={pick} setCourier={setPick} isMobile={isMobile} />

        {/* Everything else, out of the way: every link with its state on Meesho (relink / unlink), courier names, the log. */}
        <Button icon="down" onClick={() => setShowMore((x) => !x)} aria-expanded={showMore}
 size="sm" style={{ alignSelf: "flex-start" }}>{showMore ? "Less" : "More — today's links on Meesho, couriers, log"}</Button>
        {showMore && <>
      <Card pad={false}>
        <div style={{ padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
          <Button icon="down" onClick={() => setShowLinks((x) => !x)} size="sm">{showLinks ? "" : ""}</Button>
          <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>
            Today's links · {data.links.length}
            {data.states && <span style={{ fontSize: 12, fontWeight: 500, color: C.muted, marginLeft: 8 }}>
              {Object.entries(data.states).map(([k, n]) => `${n} ${(STATE[k]?.label || k).toLowerCase()}`).join(" · ")}
              {data.checked_at ? ` · Meesho checked ${when(data.checked_at)}` : ""}
            </span>}
          </span>
          <Button icon="refresh" onClick={checkMeesho} disabled={checking} size="sm">
            {checking ? "Checking with Meesho…" : "Check with Meesho"}
          </Button>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search AWB, packet, sub-order, SKU…" style={{ width: 240 }} />
        </div>
        {rowNote && <div role="status" style={{ padding: "8px 14px", fontSize: 13, fontWeight: 600, color: rowNote.ok ? C.good : C.bad, borderBottom: `1px solid ${C.sunken}` }}>
          {rowNote.ok ? "" : ""}{rowNote.text}</div>}
        {showLinks &&
          <Table maxHeight={460}>
            <thead><tr>{["Time", "AWB", "Packet", "Business", "Sub-order / SKU", "Courier", "On Meesho now", "Order Scan", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>
              {data.links.length === 0 && <tr><Td colSpan={9} muted style={{ textAlign: "center" }}>Nothing linked yet today.</Td></tr>}
              {data.links.map((l) => (
                <tr key={l.id}>
                  <Td nowrap muted>{time(l.linked_at)}</Td>
                  <td style={{ fontFamily: MONO }}>{l.awb}</td>
                  <td style={{ fontFamily: MONO }}>
                    {relinking?.id === l.id ? (
                      <span style={{ display: "inline-flex", gap: 4 }}>
                        <Input autoFocus value={relinking.packet} onChange={(e) => setRelinking({ id: l.id, packet: e.target.value.toUpperCase() })}
                          onKeyDown={(e) => { if (e.key === "Enter") relink(l, relinking.packet.trim()); if (e.key === "Escape") setRelinking(null); }}
                          placeholder="New KP…" size="sm" mono style={{ width: 150 }} />
                        <Button onClick={() => relink(l, relinking.packet.trim())} variant="primary" size="sm">Send</Button>
                      </span>
                    ) : l.packet_id}
                  </td>
                  <td>{l.business_name}</td>
                  <td><span style={{ fontFamily: MONO }}>{l.sub_order_no || "—"}</span><div style={{ fontSize: 12, color: C.muted }}>{l.sku}</div></td>
                  <td>{l.courier || (l.carrier_id ? `#${l.carrier_id}` : "—")}</td>
                  <td>
                    <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                      {STATE[l.state] ? <Badge tone={STATE[l.state].tone}>{STATE[l.state].label}</Badge> : <Badge>{l.meesho_status || "Not sent"}</Badge>}
                      {l.state === "other_packet" && <span style={{ fontSize: 11, fontFamily: MONO, color: C.ink2 }}>Meesho has {l.meesho_packet}</span>}
                      {l.check === "OVERRIDDEN" && <Badge tone="warn">Linked anyway</Badge>}
                      {["linked_here_only", "other_packet"].includes(l.state) && (
                        <span style={{ display: "inline-flex", gap: 4 }}>
                          <Button icon="refresh" onClick={() => relink(l)} title="Send this AWB and packet to Meesho again" size="sm">Relink</Button>
                          <Button onClick={() => setRelinking({ id: l.id, packet: "" })} title="Link a different packet" size="sm">New packet</Button>
                        </span>
                      )}
                    </div>
                  </td>
                  <td>{l.scan_status ? <Badge tone={l.scan_status === "PACKED" ? "good" : "info"}>{l.scan_status.toLowerCase()}</Badge> : "—"}</td>
                  <td><button onClick={() => unlink(l)} title="Unlink" style={{ border: "none", background: "none", color: C.faint, cursor: "pointer", fontSize: 16 }}>×</button></td>
                </tr>
              ))}
            </tbody>
          </Table>
        }
      </Card>

      <Card style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>Courier partners</span>
          <Button icon="refresh" onClick={refreshCouriers} disabled={courierBusy} size="sm">{courierBusy ? "Reading…" : "Learn from shipments & labels"}</Button>
        </div>
        <span style={{ fontSize: 12, color: C.muted }}>Meesho names couriers only by id; each id's name is read off the labels of its shipments.{data.is_admin ? " Click a name to change it." : ""}</span>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {data.couriers.length === 0 && <span style={{ fontSize: 13, color: C.faint }}>None yet — press “Learn from shipments & labels”.</span>}
          {data.couriers.map((c) => (
            <button key={c.carrier_id} onClick={data.is_admin ? () => renameCourier(c) : undefined}
              style={{ border: `1px solid ${C.line}`, background: C.surface, borderRadius: R.md, padding: "6px 10px", fontSize: 13, cursor: data.is_admin ? "pointer" : "default", textAlign: "left" }}>
              <span style={{ color: C.faint }}>#{c.carrier_id}</span> <b>{c.name || "name not known"}</b>
              <span style={{ color: C.faint }}> · {c.shipments} shipments{c.source === "manual" ? " · set by hand" : ""}</span>
            </button>
          ))}
        </div>
      </Card>

          <div id="link-log"><Logs key={logKey} onChanged={load} /></div>
        </>}
      </>}

      {view === "with-us" && <>
        <WithUsBoard w={data.with_us} kind={kind} setKind={setKind} courier={courier} setCourier={setCourier} isMobile={isMobile} />
        <BoardOrders w={data.with_us} kind={kind} setKind={setKind} courier={courier} setCourier={setCourier} isMobile={isMobile} />
      </>}
    </div>
  );
}

/**
 * Order Linking as a page of its own (/meesho-linking), so it can be given to a
 * packing-desk person on its own — without the rest of Meesho.
 */
export function MeeshoLinkingPage() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 1440 }}>
      <h1 style={{ fontSize: 24, fontWeight: 700, color: C.ink, margin: 0 }}>
        <Icon name="link" size={18} />Order linking
      </h1>
      <MeeshoLinkingTab />
    </div>
  );
}
