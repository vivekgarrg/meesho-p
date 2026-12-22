import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Chip, Code, Columns, Count, EmptyState, Field, FilterChips, IconButton, Input, Modal, PageHeader,
  Pagination, SearchInput, Stack, Stat, StatGrid, Tabs, Toolbar, Waiting, confirm, useIsMobile, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Courier, CourierCards, DeskProgress, LiveDot, Parcel, ParcelGrid, ScanResult, cleanCourier } from "../shared/ScanDesk";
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
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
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
  const check = CHECK[l.check];
  return (
    <ScanResult latest={{ kind: "ok", title: r.relinked ? "Relinked on Meesho and packed" : "Linked and packed", image_url: p.image_url, image_fallback_url: p.image_fallback_url,
      lines: [
        <>{p.sku || l.sku || "—"}{p.size ? `, ${p.size}` : ""} <Badge tone={(p.qty || 1) > 1 ? "bad" : "neutral"}>× {p.qty || 1}</Badge></>,
        <><Courier name={l.courier}>{l.courier || (l.carrier_id ? `Courier #${l.carrier_id}` : "Courier not known")}</Courier> <Code>{l.awb}</Code> <Code>{l.packet_id}</Code></>,
        [l.business_name, l.sub_order_no, r.ms != null && `took ${secs(r.ms)}`].filter(Boolean).join(", "),
        r.previous_packet && r.previous_packet !== l.packet_id && `Was linked to ${r.previous_packet} before.`,
        r.already_scanned && "Scanned before at the desk. Now marked packed.",
        r.via && r.via !== l.business_name && `Sent through ${r.via}'s Meesho login, because ${l.business_name}'s isn't connected right now.`,
      ].filter(Boolean) }}>
      {check && l.check !== "MATCH" && <Badge tone={check.tone}>{check.label}</Badge>}
    </ScanResult>
  );
}

const LOG_PAGE = 50;
function Logs({ onChanged }) {
  const [errorsOnly, setErrorsOnly] = useState(true);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState({});        // log id → {awb, packet_id}
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ page: String(page) });
    if (errorsOnly) p.set("errors", "1");
    if (q.trim()) p.set("q", q.trim());
    const r = await call(`logs/?${p}`);
    setFailed(!r.ok);
    if (r.ok) setData(r.data);
  }, [errorsOnly, q, page]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setPage(1); }, [errorsOnly, q]);

  const retry = async (log, override = false, relink = false) => {
    setBusy(log.id); setNote(null);
    const e = editing[log.id] || {};
    const r = await call(`logs/${log.id}/`, "POST", { awb: e.awb ?? log.awb, packet_id: e.packet_id ?? log.packet_id, override, relink });
    setBusy(null);
    setNote(r.ok ? { ok: true, text: `${r.data.relinked ? "Relinked on Meesho" : "Linked"} ${r.data.link.awb} to ${r.data.link.packet_id} and marked packed.` }
      : { ok: false, text: r.data.error || "Retry failed.", log, canOverride: r.data.can_override, canRelink: r.data.can_relink });
    load(); onChanged();
  };
  const handled = async (log) => {
    await call(`logs/${log.id}/`, "PATCH", { resolved: !log.resolved });
    load(); onChanged();
  };
  const edit = (l, k) => (editing[l.id]
    ? <Input size="sm" mono value={editing[l.id][k]} aria-label={k === "awb" ? "AWB" : "Packet"} onChange={(ev) => setEditing({ ...editing, [l.id]: { ...editing[l.id], [k]: clean(ev.target.value) } })} style={{ width: 150 }} />
    : l[k] ? <Code>{l[k]}</Code> : "—");

  return (
    <Card pad={false} title="Log" desc="Every attempt to link. Correct a failed one here and try it again.">
      <Toolbar inCard>
        <SearchInput value={q} onChange={setQ} placeholder="Search AWB, packet or error" />
        <Checkbox checked={errorsOnly} onChange={setErrorsOnly} label="Open problems only" />
      </Toolbar>
      {note && (
        <div className="ui-pad">
          <Alert tone={note.ok ? "good" : "bad"} onClose={() => setNote(null)} actions={note.canRelink ? <Button icon="refresh" size="sm" onClick={() => retry(note.log, false, true)}>Relink on Meesho</Button>
            : note.canOverride && <Button size="sm" onClick={() => retry(note.log, true)}>Link anyway</Button>}>{note.text}</Alert>
        </div>
      )}
      {!data ? <Waiting failed={failed} onRetry={load} /> : (
        <Columns rows={data.logs} rowKey={(l) => l.id} empty={errorsOnly ? "No open problems." : "Nothing logged yet."}
          cols={[
            { label: "When", nowrap: true, muted: true, render: (l) => when(l.at) },
            { label: "What", render: (l) => <span className="ui-twoline"><b>{words(l.action)}</b>{l.business_name && <small>{l.business_name}</small>}</span> },
            { label: "AWB", render: (l) => edit(l, "awb") },
            { label: "Packet", render: (l) => edit(l, "packet_id") },
            { label: "Result", render: (l) => (
              <span className="ui-twoline">{l.ok ? <Badge tone="good">Linked</Badge> : l.resolved ? <Badge>Handled</Badge> : <Badge tone="bad">Failed</Badge>}{l.error && <small>{l.error}</small>}</span>
            ) },
            { label: "By", muted: true, render: (l) => l.user || "—" },
            { label: "", num: true, render: (l) => {
              const fixable = !l.ok && !l.resolved && ["LINK", "RELINK", "RETRY"].includes(l.action);
              return (
                <span className="ui-actions ui-actions--end">
                  {fixable && !editing[l.id] && <Button size="sm" variant="quiet" onClick={() => setEditing({ ...editing, [l.id]: { awb: l.awb, packet_id: l.packet_id } })}>Edit</Button>}
                  {fixable && <Button size="sm" onClick={() => retry(l)} loading={busy === l.id}>Try again</Button>}
                  {!l.ok && <Button size="sm" variant="quiet" onClick={() => handled(l)}>{l.resolved ? "Reopen" : "Mark handled"}</Button>}
                </span>
              );
            } },
          ]} />
      )}
      {data && <Pagination page={page} pageSize={data.page_size || LOG_PAGE} total={data.total || 0} onChange={setPage} />}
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
  useEffect(() => {
    const swallow = (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); } };
    window.addEventListener("keydown", swallow, true);
    return () => window.removeEventListener("keydown", swallow, true);
  }, []);
  const already = e.code === "already_linked" || e.code === "already_linked_here";
  const title = e.code === "already_linked_here" ? "Already linked here" : already ? "Already linked on Meesho" : e.code === "cancelled" ? "Order cancelled" : "Not linked";
  return (
    <Modal title={title} desc="This parcel is not marked packed. Put it aside and check it." role="alertdialog"
      footer={(
        <>
          {onRelink ? <Button icon="refresh" size="lg" onClick={onRelink}>Relink on Meesho</Button>
            : onOverride && <Button size="lg" onClick={onOverride}>Link anyway</Button>}
          <Button variant="primary" size="lg" onClick={onOk}>OK, next parcel</Button>
        </>
      )}>
      <Stack gap={14}>
        <Alert tone={already ? "warn" : "bad"}>{e.error || "Meesho didn't link it."}</Alert>
        <dl className="ui-facts">
          <div><dt>AWB</dt><dd><Code wrap>{e.awb || "—"}</Code></dd></div>
          <div><dt>Packet</dt><dd><Code wrap>{e.packet || "—"}</Code></dd></div>
          {e.meesho_code && <div><dt>Meesho said</dt><dd>{e.meesho_code}</dd></div>}
        </dl>
        <p className="ui-muted">
          {onRelink ? "Packed with another label? If this label is the right one, relink it: Meesho moves the packet to this AWB and the parcel is marked packed here."
            : onOverride ? "It's in the log below. If the two really do belong together, link it anyway." : "It's in the log below."}
        </p>
      </Stack>
    </Modal>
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
const leftOf = (x) => x.to_pack + x.no_label + x.meesho_only;

// The board's kinds of parcel, in the order a desk deals with them.
const KINDS = [
  { k: "to_pack", label: "To pack", hint: "The label is made, but it hasn't been scanned here yet." },
  { k: "packed", label: "Packed, waiting for pickup", hint: "Scanned here, or already linked to a packet on Meesho. The courier hasn't picked it up yet." },
  { k: "cancelled_after", label: "Packed, then cancelled", hint: "Cancelled after packing. The parcel is here: keep it aside." },
];

/** One parcel of the board or the scan lists. */
function LinkParcel({ o, showPacked, state }) {
  return (
    <Parcel image={o.image_url} fallback={o.image_fallback_url} sku={o.sku} size={o.size} qty={o.qty} courier={named(o.courier) ? o.courier : null} tone={o.overdue && !showPacked ? "warn" : undefined}
      codes={[o.awb ? <Code>{o.awb}</Code> : "No label yet", showPacked && o.packet_id && <Code>{o.packet_id}</Code>, o.business_name]}
      meta={(
        <>
          {o.sub_order_no && <Code>{o.sub_order_no}</Code>}
          {o.dispatch_by && !showPacked && <span className={o.overdue ? "desk-bad" : undefined}>Dispatch by {dayName(o.dispatch_by)}</span>}
          {o.linked_at && <span>Packed {when(o.linked_at)}</span>}
          {state && <span>{state}</span>}
        </>
      )} />
  );
}

/** Everything still here: the totals, and each courier with its packed parcels by the day they were packed. */
function WithUsBoard({ w, kind, setKind, courier, setCourier }) {
  if (!w) return null;
  const t = w.totals;
  return (
    <>
      <StatGrid>
        <Stat label="With us" value={t.with_us} sub="packed and still to pack" onClick={() => setKind(null)} active={!kind} />
        {KINDS.map((x) => (
          <Stat key={x.k} label={x.label} value={t[x.k]} onClick={() => setKind(kind === x.k ? null : x.k)} active={kind === x.k} tone={x.k === "cancelled_after" && t[x.k] ? "bad" : undefined}
            sub={x.k === "to_pack" ? (t.overdue ? `${t.overdue} past dispatch-by` : "none past dispatch-by") : x.k === "packed" ? w.packed_by_day.map((d) => `${dayName(d.day)} ${d.count}`).join(", ") || "none" : "keep aside"} />
        ))}
      </StatGrid>
      {w.by_courier.some((c) => named(c.courier)) && (
        <Card title="By courier" desc={`Every Meesho order the courier hasn't picked up yet, whatever day it's from${w.read_at ? `. Meesho's Ready to ship list was read ${when(w.read_at)}` : ""}.`}>
          <CourierCards min={230} active={courier} onPick={setCourier} leftWord="to pack" couriers={w.by_courier.filter((c) => named(c.courier)).map((c) => ({
            courier: c.courier, value: c.packed, unit: `of ${c.with_us} packed`, done: c.packed, total: c.with_us, left: leftOf(c),
            lines: [
              c.packed_by_day.length > 0 && `Packed: ${c.packed_by_day.map((d) => `${dayName(d.day)} ${d.count}`).join(", ")}`,
              [c.no_label && `${c.no_label} without a label`, c.meesho_only && `${c.meesho_only} on Meesho only`].filter(Boolean).join(", "),
              (c.overdue || c.cancelled_after) && <span className="desk-bad">{[c.overdue && `${c.overdue} overdue`, c.cancelled_after && `${c.cancelled_after} cancelled after packing`].filter(Boolean).join(", ")}</span>,
            ],
          }))} />
        </Card>
      )}
    </>
  );
}

const matches = (o, needle) => !needle || [o.sku, o.awb, o.sub_order_no, o.business_name, o.packet_id].some((v) => String(v || "").toLowerCase().includes(needle));

/** The parcels of one kind (or every kind still to pack), by courier — cards that fit a phone or a desk. */
function BoardOrders({ w, kind, setKind, courier, setCourier, isMobile }) {
  const [q, setQ] = useState("");
  if (!w?.orders) return null;
  const k = kind || "to_pack_all";
  const list = k === "to_pack_all" ? [...w.orders.to_pack, ...w.orders.meesho_only, ...w.orders.no_label] : w.orders[k] || [];
  const needle = q.trim().toLowerCase();
  const rows = list.filter((o) => (!courier || o.courier === courier) && matches(o, needle));
  const groups = new Map();
  for (const o of rows) {
    const g = k === "packed" ? `${o.courier}|${dayName(String(o.packed_on || ""))}` : o.courier;
    groups.set(g, [...(groups.get(g) || []), o]);
  }
  const meesho = new Set(w.orders.meesho_only), bare = new Set(w.orders.no_label);
  return (
    <Card id="not-scanned" pad={false}>
      <Toolbar inCard>
        <FilterChips value={kind || ""} onChange={(v) => setKind(v || null)}
          options={[{ value: "", label: "Still to pack", count: leftOf(w.totals) }, ...KINDS.filter((x) => x.k !== "to_pack" || w.totals.to_pack !== leftOf(w.totals)).map((x) => ({ value: x.k, label: x.k === "to_pack" ? "Label made" : x.label, count: w.totals[x.k] }))]} />
        <SearchInput value={q} onChange={setQ} placeholder="Search SKU, AWB, sub-order, packet" />
        {courier && <Chip active onRemove={() => setCourier(null)}>{courier}</Chip>}
      </Toolbar>
      {rows.length === 0 ? (
        <EmptyState compact icon={!list.length && k === "to_pack_all" ? "checkCircle" : "inbox"} title={list.length ? "Nothing matches" : k === "to_pack_all" ? "Every parcel here is packed" : "None"} />
      ) : (
        <div style={isMobile ? undefined : { maxHeight: 640, overflowY: "auto" }}>
          {[...groups].map(([name, items]) => (
            <section key={name}>
              <div className="desk-group"><Courier name={items[0].courier}>{name.includes("|") ? `${items[0].courier}, packed ${name.split("|")[1].toLowerCase()}` : cleanCourier(name)}</Courier><span>{items.length}</span></div>
              <ParcelGrid>
                {items.map((o) => <LinkParcel key={`${o.business_id}-${o.sub_order_no}-${o.awb}`} o={o} showPacked={k === "packed" || k === "cancelled_after"}
                  state={k === "to_pack_all" ? (meesho.has(o) ? "On Meesho only" : bare.has(o) ? "No label yet" : null) : null} />)}
              </ParcelGrid>
            </section>
          ))}
        </div>
      )}
      {KINDS.find((x) => x.k === k) && <p className="ui-foot">{KINDS.find((x) => x.k === k).hint}</p>}
    </Card>
  );
}

/**
 * Scan → where the day stands: how many of the parcels with us are packed, this
 * session's pace, and each courier (press one to list only its parcels).
 */
function TodayProgress({ w, plan, count, cancelledAfter, session, at, courier, setCourier }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  if (!w) return null;
  const t = w.totals;
  const recent = session.filter((x) => Date.now() - x < 10 * 60000).length;
  const lastAt = session.length ? session[session.length - 1] : null;
  const since = lastAt ? Math.round((Date.now() - lastAt) / 1000) : null;
  const cancelled = t.cancelled_after || cancelledAfter;
  return (
    <Card title="With us now" desc="Every Meesho order the courier hasn't picked up yet." actions={<LiveDot at={at} />}>
      <Stack gap={16}>
        <DeskProgress done={t.packed} total={t.with_us} left={leftOf(t)}
          facts={[
            <>Packed today <b>{count ?? 0}</b></>,
            plan?.total && <>Today's labels <b>{plan.linked} of {plan.total}</b></>,
            <>This session <b>{session.length}</b>{recent ? `, ${(recent / 10).toFixed(1)} a minute` : ""}</>,
            since != null && <>Last scan <b>{since < 60 ? `${since} s ago` : since < 3600 ? `${Math.floor(since / 60)} min ago` : time(new Date(lastAt).toISOString())}</b></>,
            t.overdue && <span className="desk-bad">{t.overdue} past dispatch-by</span>,
            cancelled && <span className="desk-bad">{cancelled} cancelled after packing: keep aside</span>,
          ]} />
        <CourierCards active={courier} onPick={setCourier} couriers={w.by_courier.filter((c) => named(c.courier) && c.with_us > 0)
          .map((c) => ({ courier: c.courier, value: c.packed, unit: `of ${c.with_us} packed`, done: c.packed, total: c.with_us, left: leftOf(c) }))} />
      </Stack>
    </Card>
  );
}

/** Scan → the parcels: what's left to pack, or what was packed; one courier when one is picked. */
function ScanLists({ w, courier, setCourier, isMobile }) {
  const [show, setShow] = useState("left");
  const [q, setQ] = useState("");
  if (!w?.orders) return null;
  const needle = q.trim().toLowerCase();
  const match = (o) => (!courier || o.courier === courier) && matches(o, needle);
  // Overdue first, then by courier; packed newest first.
  const rows = (show === "left"
    ? [...w.orders.to_pack, ...w.orders.meesho_only, ...w.orders.no_label].sort((a, b) => (b.overdue ? 1 : 0) - (a.overdue ? 1 : 0) || String(a.courier).localeCompare(String(b.courier)))
    : [...w.orders.packed].sort((a, b) => String(b.linked_at || "").localeCompare(String(a.linked_at || "")))).filter(match);
  return (
    <Card pad={false}>
      <Toolbar inCard>
        <FilterChips value={show} onChange={setShow} options={[{ value: "left", label: "Left to pack", count: leftOf(w.totals) }, { value: "packed", label: "Packed", count: w.totals.packed }]} />
        <SearchInput value={q} onChange={setQ} placeholder="Search SKU, AWB or sub-order" />
        {courier && <Chip active onRemove={() => setCourier(null)}>{courier}</Chip>}
      </Toolbar>
      {rows.length === 0 ? (
        <EmptyState compact icon={show === "left" && !needle && !courier ? "checkCircle" : "inbox"}
          title={needle || courier ? "Nothing matches" : show === "left" ? "Every parcel with us is packed" : "Nothing packed and waiting for pickup"} />
      ) : (
        <ParcelGrid maxHeight={isMobile ? undefined : 600}>
          {rows.map((o) => <LinkParcel key={`${o.business_id}-${o.sub_order_no}-${o.awb}`} o={o} showPacked={show === "packed"} state={show === "packed" && o.on_meesho ? "Linked on Meesho" : null} />)}
        </ParcelGrid>
      )}
    </Card>
  );
}

/** Admin: the name shown for a courier Meesho only gives an id for. */
function RenameCourier({ c, onClose, onSave }) {
  const [name, setName] = useState(c.name || "");
  return (
    <Modal size="sm" title={`Name for courier #${c.carrier_id}`} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSave(name)}>Save name</Button></>}>
      <Input value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onSave(name); }} aria-label="Courier name" />
    </Modal>
  );
}

/** `right`: anything the page puts at the end of the tabs (Order scan's "Link on Meesho" switch). */
export function MeeshoLinkingTab({ right }) {
  const isMobile = useIsMobile();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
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
  const [showMore, setShowMore] = useState(false);
  const [naming, setNaming] = useState(null);         // the courier being named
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
    setFailed(!r.ok);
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
        error: `AWB ${a} was linked to ${p} here at ${time(dup.linked_at)}${dup.linked_by ? ` by ${dup.linked_by}` : ""}. Scan the next parcel.` });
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
        ? { error: "No answer in 30 seconds. It may or may not have linked. Check “Today's links” (or the log) before scanning this parcel again.", code: "timeout" }
        : { error: "Couldn't reach the server. Nothing was linked or marked packed. Check the internet connection.", code: "network" } };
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
  const camLatest = blocked ? { kind: "err", title: blocked.code?.startsWith?.("already_linked") ? "Already linked" : "Not linked. Stop and look.",
                                lines: [blocked.error || "Refused.", blocked.awb && `AWB ${blocked.awb}${blocked.packet ? ` ↔ ${blocked.packet}` : ""}`].filter(Boolean) }
    : camStep?.awb ? { kind: "warn", title: "AWB read. Now the packet QR.", lines: [camStep.awb] }
    : camStep?.packet ? { kind: "warn", title: "Packet read. Now the AWB.", lines: [camStep.packet] }
    : result?.ok ? { kind: "ok", title: result.relinked ? "Relinked on Meesho and packed. Scan the next AWB." : "Linked and packed. Scan the next AWB.",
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
      ? { ok: true, text: `Relinked ${l.awb} to ${r.data.link?.packet_id || packetId || l.packet_id} on Meesho.` }
      : { ok: false, text: `${r.data.error || "Relink failed. It's in the log."} Not marked packed.` });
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
    if (!(await confirm({ title: `Unlink AWB ${l.awb} from packet ${l.packet_id}?`, body: "It stays marked packed in Order scan.", action: "Unlink", danger: true }))) return;
    await call(`${l.id}/`, "DELETE");
    load(); setLogKey((k) => k + 1);
  };
  const refreshCouriers = async () => {
    setCourierBusy(true);
    await call("couriers/refresh/", "POST");
    setCourierBusy(false);
    load();
  };
  const renameCourier = async (name) => {
    await call(`couriers/${naming.carrier_id}/`, "PATCH", { name });
    setNaming(null);
    load();
  };

  blockedRef.current = blocked;
  if (!data) return <Waiting failed={failed} onRetry={load} skeleton />;
  const r = result;

  return (
    <Stack>
      {blocked && !camera && <BlockingError e={blocked} onOk={acknowledge}
        onOverride={blocked.can_override ? () => link(blocked.awb, blocked.packet, true) : null}
        onRelink={blocked.can_relink ? relinkBlocked : null} />}
      {camera && (
        <BarcodeScanner
          continuous
          title="Link parcels"
          hint="Point at the label's AWB, then the packet QR. It links when both are read"
          progress={data.with_us ? { done: data.with_us.totals.packed, total: data.with_us.totals.with_us, label: "Packed" } : undefined}
          latest={camLatest}
          busy={sending}
          onDetected={onCamera}
          onClose={() => { setCamera(false); camPending.current = { awb: null, packet: null }; setCamStep(null); }}
          latestAction={blocked ? (
            <div className="ui-actions">
              <Button variant="primary" size="lg" onClick={acknowledge}>OK, next parcel</Button>
              {blocked.can_relink ? <Button icon="refresh" size="lg" onClick={relinkBlocked}>Relink</Button>
                : blocked.can_override && <Button size="lg" onClick={() => link(blocked.awb, blocked.packet, true)}>Link anyway</Button>}
            </div>
          ) : camStep ? (
            <Button size="sm" onClick={() => { camPending.current = { awb: null, packet: null }; setCamStep(null); }} style={{ alignSelf: "flex-start" }}>Start this parcel again</Button>
          ) : null} />
      )}
      {naming && <RenameCourier c={naming} onClose={() => setNaming(null)} onSave={renameCourier} />}

      <Tabs value={view} onChange={setView} right={right} tabs={[
        { key: "scan", label: "Scan", icon: "scan" },
        { key: "with-us", label: "With us", icon: "inventory", count: data.with_us?.totals.with_us ?? null },
      ]} />

      {view === "scan" && <>
        {/* The scanner: AWB, then packet — Enter (a scanner sends it) moves on and links. */}
        <Card title="Link a parcel" desc="Scan the label's AWB, then the packet QR. A chirp means it's linked; an alarm means stop and look."
          actions={<IconButton icon={muted ? "soundOff" : "sound"} label={muted ? "Sound is off. Turn it on" : "Sound is on. Turn it off"} onClick={() => { const m = !muted; setMuted(m); setMute(m); if (!m) sounds.ok(); }} />}>
          <Stack gap={14}>
            <div className="desk-link">
              <form onSubmit={onAwbEnter}>
                <Field label="1. AWB">
                  <Input ref={awbRef} value={awb} onChange={onType("awb", setAwb)} autoFocus readOnly={sending} disabled={!!blocked}
                    inputMode={isMobile ? "text" : undefined} enterKeyHint="next" autoComplete="off" placeholder="Scan the AWB" mono size="lg" />
                </Field>
              </form>
              <form onSubmit={onPacketEnter}>
                <Field label="2. Packet QR (KP…)">
                  <Input ref={packetRef} value={packet} onChange={onType("packet", setPacket)} readOnly={sending} disabled={!!blocked}
                    enterKeyHint="go" autoComplete="off" placeholder="Scan the packet QR" mono size="lg" />
                </Field>
              </form>
              <div className="ui-actions">
                <Button variant="primary" size="lg" loading={sending} style={{ minWidth: 110 }}
                  onClick={() => (clean(awb) && clean(packet) ? link(clean(awb), clean(packet)) : focusField(clean(awb) ? packetRef : awbRef))}>{sending ? "Linking" : "Link"}</Button>
                {(awb || packet || r) && <Button size="lg" variant="quiet" onClick={clearAll}>Clear</Button>}
              </div>
            </div>
            <div className="ui-actions">
              <Button icon="camera" onClick={() => { setResult(null); setCamera(true); }} disabled={!!blocked} variant={isMobile ? "primary" : "secondary"} size={isMobile ? "lg" : "md"} block={isMobile}>Scan with the camera</Button>
              {data.open_errors > 0 && (
                <Button icon="alert" variant="danger" onClick={() => { setShowMore(true); setTimeout(() => document.getElementById("link-log")?.scrollIntoView({ behavior: "smooth" }), 50); }}>
                  {data.open_errors} scan problem{data.open_errors === 1 ? "" : "s"} to look at</Button>
              )}
            </div>
            {sending && <ScanResult busy />}
            {!sending && r?.ok && <LinkedCard r={r} />}
          </Stack>
        </Card>

        <TodayProgress w={data.with_us} plan={data.plan} count={data.count} cancelledAfter={data.cancelled_after} session={session} at={countsAt} courier={pick} setCourier={setPick} />
        <ScanLists w={data.with_us} courier={pick} setCourier={setPick} isMobile={isMobile} />

        {/* Everything else, out of the way: every link with its state on Meesho (relink / unlink), courier names, the log. */}
        <div><Button variant="quiet" icon={showMore ? "up" : "down"} onClick={() => setShowMore((x) => !x)} aria-expanded={showMore}>{showMore ? "Hide today's links, couriers and log" : "Today's links, couriers and log"}</Button></div>
        {showMore && <>
          <Card pad={false} title={<>Today's links <Count>{data.links.length}</Count></>}
            desc={[data.states && Object.entries(data.states).map(([k, n]) => `${n} ${(STATE[k]?.label || k).toLowerCase()}`).join(", "), data.checked_at && `Meesho checked ${when(data.checked_at)}`].filter(Boolean).join(". ") || undefined}
            actions={<Button icon="refresh" size="sm" onClick={checkMeesho} loading={checking}>{checking ? "Checking with Meesho" : "Check with Meesho"}</Button>}>
            <Toolbar inCard><SearchInput value={q} onChange={setQ} placeholder="Search AWB, packet, sub-order, SKU" /></Toolbar>
            {rowNote && <div className="ui-pad"><Alert tone={rowNote.ok ? "good" : "bad"} onClose={() => setRowNote(null)}>{rowNote.text}</Alert></div>}
            <Columns maxHeight={460} rows={data.links} rowKey={(l) => l.id} empty={q ? "No links match." : "Nothing linked yet today."}
              cols={[
                { label: "Time", nowrap: true, muted: true, render: (l) => time(l.linked_at) },
                { label: "AWB", render: (l) => <Code>{l.awb}</Code> },
                { label: "Packet", render: (l) => (relinking?.id === l.id ? (
                  <span className="ui-actions">
                    <Input autoFocus size="sm" mono value={relinking.packet} onChange={(e) => setRelinking({ id: l.id, packet: e.target.value.toUpperCase() })}
                      onKeyDown={(e) => { if (e.key === "Enter") relink(l, relinking.packet.trim()); if (e.key === "Escape") setRelinking(null); }} placeholder="New KP…" aria-label="New packet" style={{ width: 150 }} />
                    <Button variant="primary" size="sm" onClick={() => relink(l, relinking.packet.trim())}>Send</Button>
                  </span>
                ) : <Code>{l.packet_id}</Code>) },
                { label: "Order", render: (l) => <span className="ui-twoline"><Code>{l.sub_order_no || "—"}</Code><small>{[l.sku, l.business_name].filter(Boolean).join(", ")}</small></span> },
                { label: "Courier", render: (l) => l.courier || (l.carrier_id ? `#${l.carrier_id}` : "—") },
                { label: "On Meesho now", render: (l) => (
                  <span className="ui-twoline">
                    <span className="ui-actions"><Badge tone={STATE[l.state]?.tone}>{STATE[l.state]?.label || l.meesho_status || "Not sent"}</Badge>{l.check === "OVERRIDDEN" && <Badge tone="warn">Linked anyway</Badge>}</span>
                    {l.state === "other_packet" && <small>Meesho has {l.meesho_packet}</small>}
                    {["linked_here_only", "other_packet"].includes(l.state) && (
                      <span className="ui-actions">
                        <Button icon="refresh" size="sm" onClick={() => relink(l)} title="Send this AWB and packet to Meesho again">Relink</Button>
                        <Button size="sm" variant="quiet" onClick={() => setRelinking({ id: l.id, packet: "" })} title="Link a different packet">New packet</Button>
                      </span>
                    )}
                  </span>
                ) },
                { label: "At the desk", render: (l) => (l.scan_status ? <Badge tone={l.scan_status === "PACKED" ? "good" : "info"}>{words(l.scan_status)}</Badge> : "—") },
                { label: "", num: true, render: (l) => <IconButton icon="close" size="sm" label={`Unlink ${l.awb}`} onClick={() => unlink(l)} /> },
              ]} />
          </Card>

          <Card title="Couriers" desc={`Meesho names couriers only by id. Each name is read off the labels of its shipments.${data.is_admin ? " Press one to change it." : ""}`}
            actions={<Button icon="refresh" size="sm" onClick={refreshCouriers} loading={courierBusy}>Read names from labels</Button>}>
            {data.couriers.length === 0 ? <EmptyState compact icon="truck" title="No couriers yet">Press “Read names from labels”.</EmptyState> : (
              <div className="ui-chips">
                {data.couriers.map((c) => (
                  <Chip key={c.carrier_id} disabled={!data.is_admin} onClick={() => setNaming(c)} count={c.shipments} title={`#${c.carrier_id}, ${c.shipments} shipments${c.source === "manual" ? ", named by hand" : ""}`}>
                    {c.name || `#${c.carrier_id}, name not known`}</Chip>
                ))}
              </div>
            )}
          </Card>

          <div id="link-log"><Logs key={logKey} onChanged={load} /></div>
        </>}
      </>}

      {view === "with-us" && <>
        <WithUsBoard w={data.with_us} kind={kind} setKind={setKind} courier={courier} setCourier={setCourier} />
        <BoardOrders w={data.with_us} kind={kind} setKind={setKind} courier={courier} setCourier={setCourier} isMobile={isMobile} />
      </>}
    </Stack>
  );
}

/**
 * Order Linking as a page of its own (/meesho-linking), so it can be given to a
 * packing-desk person on its own — without the rest of Meesho.
 */
export function MeeshoLinkingPage() {
  return (
    <Stack>
      <PageHeader title="Order linking" desc="Scan each parcel's AWB and packet: it's linked on Meesho and marked packed here." />
      <MeeshoLinkingTab />
    </Stack>
  );
}
