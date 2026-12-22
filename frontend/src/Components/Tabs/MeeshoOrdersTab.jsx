import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Code, Columns, Count, EmptyState, Field, Input, List, ListRow, Loading, Modal, ProductCell, Row,
  SearchInput, SectionTitle, Select, SelectionBar, Stack, Stat, StatGrid, StatusDot, Toolbar, ago, num, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho Orders — one of the Meesho panel's order lists as the sync last
 * pulled it, as its own tab on the Meesho page (status = pending |
 * ready_to_ship | shipped | cancelled): the numbers that matter for that step,
 * one row of filters, the orders, and that step's action — accept (Pending),
 * make labels and link packets (Ready to ship), check links (Shipped).
 * Refresh pulls now; otherwise the sync pulls every few minutes.
 */

const SLA = {
  breached: { label: "Late", tone: "bad" },
  breaching_soon: { label: "Due soon", tone: "warn" },
  sla_others: { label: "On time", tone: "neutral" },
};
const slaOf = (s) => SLA[s] || (s && s.includes("breach") ? SLA.breached : s ? { label: s.replace(/_/g, " "), tone: "neutral" } : null);
const day = (iso) => (iso ? new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"))
  .toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) : "—");
const time = (iso) => (iso ? new Date(iso.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const labelDone = (r) => !(r.label === false || r.label === "Not Downloaded" || !r.label);
const LABEL_FILTERS = [
  { key: "all", label: "All labels", test: () => true },
  { key: "todo", label: "To make", test: (r) => !labelDone(r) },
  { key: "done", label: "Downloaded", test: labelDone },
];
const isBreached = (r) => !!r.sla_status && r.sla_status.includes("breach") && !r.sla_status.includes("soon");
const SLA_FILTERS = [
  { key: "all", label: "Any due date", test: () => true },
  { key: "breached", label: "Late", test: isBreached },
  { key: "soon", label: "Due soon", test: (r) => r.sla_status === "breaching_soon" },
  { key: "ok", label: "On time", test: (r) => !isBreached(r) && r.sla_status !== "breaching_soon" },
];
const keyOf = (r) => `${r.business_id}:${r.sub_order_num}`;
const BUSY = ["QUEUED", "RUNNING"];

/** Packet ID (from the Orders CSV) and AWB (once Meesho has labelled it). */
function ShipIds({ r }) {
  if (!r.packet_id && !r.awb) return <span className="ui-faint">—</span>;
  return (
    <span className="ui-ids">
      {r.awb && <span><small>AWB</small> <Code>{r.awb}</Code></span>}
      {r.packet_id && <span><small>Packet</small> <Code>{r.packet_id}</Code></span>}
    </span>
  );
}

const variant = (r) => (r.variation && r.variation !== "Free Size" ? ` · ${r.variation}` : "");

/** An order on a phone. */
function OrderRow({ r, status, selectable, picked, onPick, showBiz, onLink }) {
  const sla = slaOf(r.sla_status);
  return (
    <ListRow active={picked} onClick={selectable ? onPick : undefined} image={r.image || true} size={52}
      lead={selectable && <Checkbox checked={picked} onChange={onPick} aria-label={`Select ${r.sub_order_num}`} />}
      title={<><Code wrap>{r.sku || "—"}</Code> × {r.quantity ?? 1}</>}
      sub={<>{r.product_name}{variant(r)}<br /><Code muted>{r.sub_order_num}</Code></>}>
      <Row gap={6} style={{ marginTop: 6 }}>
        {showBiz && <Badge>{r.business_name}</Badge>}
        {status === "cancelled" ? <Badge tone="bad">{r.cancelled_message || "Cancelled"}</Badge>
          : status === "shipped" ? <Badge tone="good">Shipped</Badge>
            : <>{sla && <Badge tone={sla.tone}>{sla.label}</Badge>}<Badge>Ship by {day(r.dispatch_by)}</Badge></>}
        {r.is_express && <Badge tone="info">Express</Badge>}
      </Row>
      {(r.packet_id || r.awb) && <div style={{ marginTop: 6 }}><ShipIds r={r} /></div>}
      {onLink !== undefined && <div style={{ marginTop: 6 }} onClick={(e) => e.stopPropagation()}><LinkCell r={r} onLink={onLink} /></div>}
    </ListRow>
  );
}

const toneFor = (busy, ok, status) => (busy ? "info" : ok ? "good" : status === "STUCK" ? "warn" : "bad");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The accepts sent together with the newest one (one per business). */
const latestAccepts = (accepts) => {
  const first = accepts?.[0];
  if (!first) return [];
  const t = new Date(first.queued_at);
  return accepts.filter((a) => Math.abs(t - new Date(a.queued_at)) < 60 * 1000);
};

/** How the latest accept went — shown on the Pending tab for half an hour. */
function AcceptStatus({ runs, showBiz }) {
  if (!runs.length || Date.now() - new Date(runs[0].queued_at) > 30 * 60 * 1000) return null;
  const busy = runs.some((r) => BUSY.includes(r.status));
  const ok = runs.every((r) => r.status === "OK");
  const n = runs.reduce((t, r) => t + (r.records || 0), 0);
  return (
    <Alert tone={toneFor(busy, ok, runs.find((r) => r.status !== "OK")?.status)}
      title={busy ? `Accepting ${plural(n, "order")} on Meesho…` : ok && runs.length === 1 ? runs[0].message : ok ? `Accepted ${plural(n, "order")}` : "Some orders weren't accepted"}>
      {(showBiz || runs.length > 1) && runs.map((r) => (
        <div key={r.id}>{r.business_name}: {BUSY.includes(r.status) ? `accepting ${plural(r.records, "order")}…` : r.message}</div>
      ))}
    </Alert>
  );
}

/**
 * The latest label request — one Meesho run per business. While any is still
 * generating it waits; once done, every business's labels download as one
 * PDF, sorted by parent SKU.
 */
function LabelStatus({ batch, onDownload, downloading, showBiz, onRedo, redoing, channels = [] }) {
  // Shown for 3 hours — or a day while a business's labels in it failed, so it can still be retried.
  const age = batch ? Date.now() - new Date(batch.queued_at) : Infinity;
  if (!batch || age > (batch.runs.some((r) => !r.ready) ? 24 : 3) * 60 * 60 * 1000) return null;
  const { runs } = batch;
  const busy = batch.busy;
  const canDownload = !busy && batch.ready > 0;
  const allOk = runs.every((r) => r.ready);
  const names = [...new Set(runs.map((r) => r.business_name))];
  const failed = [...new Set(runs.filter((r) => !r.ready).map((r) => r.business_name))];
  return (
    <Alert tone={toneFor(busy, canDownload && allOk, runs.find((r) => !r.ready)?.status)}
      title={busy ? `Making ${plural(batch.orders, "label")} on Meesho${names.length > 1 ? ` for ${names.length} businesses` : ""}…`
        : canDownload ? `${plural(batch.success || batch.orders, "label")} ready${names.length > 1 ? ` from ${names.join(", ")}` : ""}`
          : runs.length === 1 ? runs[0].message : "The labels couldn't be made"}
      actions={<>
        {/* A business whose labels failed (Meesho busy…): make them again, merge the batch, send it. */}
        {!busy && onRedo && failed.length > 0 && (
          <Button icon="refresh" onClick={() => onRedo(batch, channels.length > 0)} disabled={redoing}>
            {redoing ? "Queued, making them again…" : `Retry ${failed.join(", ")}, merge${channels.length ? " and send" : ""}`}
          </Button>
        )}
        {canDownload && (
          <Button icon="download" onClick={() => onDownload(batch)} loading={downloading} variant="primary">
            {downloading ? "Merging and sorting…" : `Download ${names.length > 1 ? "merged" : "sorted"} labels`}
          </Button>
        )}
      </>}>
      {(showBiz || runs.length > 1) && runs.map((r) => (
        <div key={r.id}>{r.business_name}: {BUSY.includes(r.status) ? `making ${plural(r.records, "label")}…` : r.message}</div>
      ))}
    </Alert>
  );
}

function ConfirmAccept({ count, businesses, onYes, onNo, busy }) {
  return (
    <Modal size="sm" title={`Accept ${plural(count, "order")} on Meesho?`} onClose={onNo} busy={busy}
      footer={<><Button onClick={onNo} disabled={busy}>Cancel</Button><Button onClick={onYes} loading={busy} variant="primary">{busy ? "Sending…" : `Accept ${count}`}</Button></>}>
      <p>
        {businesses > 1 && <>Each goes to its own business's Meesho account ({businesses} businesses). </>}
        They move to <b>Ready to ship</b> on the Meesho panel and must be dispatched by their dates. This can't be undone from here.
      </p>
    </Modal>
  );
}

// What each tab is for, which panel lists it shows, and its action.
const VIEWS = {
  pending: { tabs: ["pending"], title: "Pending", action: "accept",
    help: "New orders to accept before their ship-by date." },
  ready_to_ship: { tabs: ["ready_to_ship"], title: "Ready to ship", action: "labels",
    help: "Accepted orders. Make their labels, pack them, and link each AWB to its packet." },
  shipped: { tabs: ["shipped"], title: "Shipped", action: null,
    help: "With the courier until delivered. Every AWB should be linked to its packet." },
  cancelled: { tabs: ["cancelled"], title: "Cancelled", action: null, help: "Recently cancelled orders, and why." },
};

// Where an AWB ↔ packet link stands (meesho_linking.link_state).
const LINK = {
  linked: { label: "Linked on Meesho", tone: "good" },
  other_packet: { label: "Different packet on Meesho", tone: "bad" },
  linked_here_only: { label: "Not on Meesho yet", tone: "warn" },
  not_linked: { label: "Not linked", tone: "neutral" },
  no_awb: { label: "No label yet", tone: "neutral" },
};
const LINK_FILTERS = [
  { key: "all", label: "Any link", test: () => true },
  { key: "linked", label: "Linked on Meesho", test: (r) => r.link_state === "linked" },
  { key: "todo", label: "Needs linking", test: (r) => ["not_linked", "linked_here_only", "other_packet"].includes(r.link_state) },
  { key: "other_packet", label: "Different packet", test: (r) => r.link_state === "other_packet" },
  { key: "no_awb", label: "No label yet", test: (r) => r.link_state === "no_awb" },
];
const PAGE = 200;

/** A dropdown filter with how many rows each choice has. */
function Pick({ label, options, value, onChange, rows }) {
  return (
    <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((o) => <option key={o.key} value={o.key}>{o.label} ({num(rows.filter(o.test).length)})</option>)}
    </Select>
  );
}

function LinkCell({ r, onLink }) {
  const st = LINK[r.link_state];
  if (!st) return null;
  const can = ["not_linked", "linked_here_only", "other_packet"].includes(r.link_state);
  return (
    <Stack gap={5} style={{ alignItems: "flex-start" }}>
      <StatusDot tone={st.tone}>{st.label}</StatusDot>
      {r.link_state === "other_packet" && <span className="ui-muted ui-small">Meesho <Code>{r.meesho_packet}</Code> · here <Code>{r.link?.packet_id}</Code></span>}
      {can && onLink && <Button icon="link" onClick={() => onLink(r)} size="sm">{r.link_state === "not_linked" ? "Link" : "Relink"}</Button>}
    </Stack>
  );
}

/**
 * Link (or relink) one shipment's AWB to its packet — on Meesho, as the panel's
 * Scan now does, through Order linking (stored, logged, marked packed).
 */
function LinkDialog({ r, onClose, onDone }) {
  const [packet, setPacket] = useState(r.link_state === "other_packet" ? "" : (r.link?.packet_id || ""));
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState(null);
  const relink = !!r.link;
  const submit = async (override = false) => {
    if (!packet.trim()) return;
    setBusy(true); setRes(null);
    try {
      const path = relink ? `meesho-orders/linking/${r.link.id}/relink/` : "meesho-orders/linking/";
      const resp = await fetch(`${API}/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ awb: r.awb, packet_id: packet.trim(), override, awb_method: "MANUAL", packet_method: "SCAN",
          awb_ts: Date.now() - 1000, packet_ts: Date.now() }),
      });
      const d = await resp.json().catch(() => ({}));
      // Only a link Meesho made now marks the parcel packed; anything else is an error.
      if (resp.ok) { setRes({ ok: true, text: `Linked ${r.awb} → ${d.link?.packet_id || packet} and marked packed.` }); onDone(); }
      else setRes({ ok: false, text: `${d.error || "Couldn't link it."} Not marked packed.`, canOverride: d.can_override });
    } catch { setRes({ ok: false, text: "Network error." }); }
    finally { setBusy(false); }
  };
  return (
    <Modal size="sm" title={relink ? "Relink packet" : "Link packet"} onClose={onClose} busy={busy}
      footer={<>
        <Button onClick={onClose}>{res?.ok ? "Done" : "Cancel"}</Button>
        {res?.canOverride && <Button onClick={() => submit(true)} disabled={busy}>Link anyway</Button>}
        {!res?.ok && <Button onClick={() => submit()} disabled={busy || !packet.trim()} variant="primary">
          {busy ? "Linking on Meesho…" : relink ? "Relink on Meesho" : "Link on Meesho"}
        </Button>}
      </>}>
      <Stack gap={16}>
        <dl className="ui-facts">
          <div><dt>Order</dt><dd><Code wrap>{r.sub_order_num}</Code></dd></div>
          {r.sku && <div><dt>SKU</dt><dd><Code wrap>{r.sku}</Code></dd></div>}
          <div><dt>AWB</dt><dd><Code wrap>{r.awb}</Code></dd></div>
          <div><dt>On Meesho</dt><dd>{r.meesho_packet ? <Code wrap>{r.meesho_packet}</Code> : "No packet yet"}</dd></div>
          {r.link && <div><dt>Linked here</dt><dd><Code wrap>{r.link.packet_id}</Code></dd></div>}
        </dl>
        <Field label="Packet ID" hint="Scan the KP… QR on the packet">
          <Input autoFocus value={packet} onChange={(e) => setPacket(e.target.value.toUpperCase())} onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
            placeholder="KP…" mono />
        </Field>
        {res && <Alert tone={res.ok ? "good" : "bad"}>{res.text}</Alert>}
      </Stack>
    </Modal>
  );
}

export function MeeshoOrdersTab({ status = "pending" }) {
  const isMobile = useIsMobile();
  const view = VIEWS[status] || VIEWS.pending;
  const [data, setData] = useState(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [labelFilter, setLabelFilter] = useState("all");
  const [slaFilter, setSlaFilter] = useState("all");
  const [linkFilter, setLinkFilter] = useState("all");
  const [bizFilter, setBizFilter] = useState("all");
  const [downloading, setDownloading] = useState(false);
  const [linking, setLinking] = useState(null);
  const [redoing, setRedoing] = useState(null);
  const [shown, setShown] = useState(PAGE);
  const [showHold, setShowHold] = useState(false);
  useEffect(() => { setShown(PAGE); }, [q, labelFilter, slaFilter, linkFilter, bizFilter]);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-orders/`);
      if (res.ok) setData(await res.json());
      else if (res.status === 403) setError("This page isn't enabled for your account.");
    } catch { /* keep the last data */ }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, data?.syncing ? 3000 : 30000);
    return () => clearInterval(t);
  }, [load, data?.syncing]);

  const post = async (path, body, fail) => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`${API}/meesho-orders/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) setError(d.error || fail);
      else if (body) setPicked(new Set());
      await load();
      return res.ok;
    } finally { setBusy(false); }
  };
  const refresh = () => post("refresh/", null, "Couldn't start a refresh.");
  const accept = async () => { await post("accept/", { orders: chosen() }, "Couldn't accept those orders."); setConfirming(false); };
  const generateLabels = () => post("labels/", { orders: chosen() }, "Couldn't generate those labels.");
  const downloadLabels = async (batch) => {
    setDownloading(true); setError(null);
    try {
      const path = batch.batch.startsWith("run-") ? `labels/${batch.runs[0].id}/pdf/` : `labels/batch/${encodeURIComponent(batch.batch)}/pdf/`;
      const res = await fetch(`${API}/meesho-orders/${path}`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.sorted_pdf_b64) { setError(d.error || "Couldn't download the labels."); return; }
      const bytes = Uint8Array.from(atob(d.sorted_pdf_b64), (ch) => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
      const link = document.createElement("a");
      link.href = url; link.download = d.file_name || "meesho-labels.pdf";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally { setDownloading(false); }
  };

  // Label again the businesses that failed in a batch, then merge, sort, keep (and send).
  const redoLabels = async (batch, send) => {
    setRedoing(batch.batch); setError(null);
    try {
      const res = await fetch(`${API}/meesho-orders/labels/batch/${encodeURIComponent(batch.batch)}/redo/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ send }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || "Couldn't start it."); setRedoing(null); return; }
      setTimeout(() => { setRedoing(null); load(); }, 15000);
    } catch { setError("Network error."); setRedoing(null); }
  };

  const tabOf = (k) => data?.tabs.find((t) => t.key === k);
  const all = useMemo(() => view.tabs.flatMap((k) => tabOf(k)?.rows || []), [data, status]);   // eslint-disable-line react-hooks/exhaustive-deps
  const byBiz = useMemo(() => all.filter((r) => bizFilter === "all" || String(r.business_id) === bizFilter), [all, bizFilter]);
  const rows = useMemo(() => {
    let out = byBiz;
    if (status === "ready_to_ship") out = out.filter(LABEL_FILTERS.find((f) => f.key === labelFilter).test);
    if (status === "pending" || status === "ready_to_ship") out = out.filter(SLA_FILTERS.find((f) => f.key === slaFilter).test);
    if (status === "ready_to_ship" || status === "shipped") out = out.filter(LINK_FILTERS.find((f) => f.key === linkFilter).test);
    const s = q.trim().toLowerCase();
    if (!s) return out;
    return out.filter((r) => [r.sku, r.sub_order_num, r.order_num, r.product_name, r.packet_id, r.awb, r.business_name, r.meesho_packet]
      .some((v) => (v || "").toLowerCase().includes(s)));
  }, [byBiz, q, status, labelFilter, slaFilter, linkFilter]);

  if (!data) {
    return error ? <Alert tone="bad">{error}</Alert> : <Loading />;
  }
  const current = tabOf(view.tabs[0]);
  const accounts = data.accounts || (data.account ? [data.account] : []);
  const multi = accounts.length > 1;
  const syncing = data.syncing || busy;
  const lastAccepts = latestAccepts(data.accepts);
  const lastLabels = data.label_batches?.[0];
  const working = (status === "pending" && lastAccepts.some((r) => BUSY.includes(r.status))) || (status === "ready_to_ship" && !!lastLabels?.busy);
  const synced = accounts.map((x) => x.last_sync_at).filter(Boolean).sort()[0];
  const failedAccounts = accounts.filter((x) => x.last_sync_status === "FAILED" || x.status === "FAILED");
  const canAct = !!view.action && data.is_admin && data.connected;
  const inTab = new Set(all.map(keyOf));
  const pickedNow = [...picked].filter((x) => inTab.has(x));
  const pickedBiz = new Set(pickedNow.map((k) => k.split(":")[0])).size;
  const allShownPicked = rows.length > 0 && rows.every((r) => picked.has(keyOf(r)));
  const togglePick = (k) => setPicked((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const pickAllShown = () => setPicked((p) => {
    const n = new Set(p);
    if (allShownPicked) rows.forEach((r) => n.delete(keyOf(r))); else rows.forEach((r) => n.add(keyOf(r)));
    return n;
  });
  const chosen = () => all.filter((r) => picked.has(keyOf(r))).map((r) => ({ business_id: r.business_id, sub_order_num: r.sub_order_num }));
  const bizOptions = [{ key: "all", label: "All businesses", test: () => true },
    ...accounts.map((x) => ({ key: String(x.business_id), label: x.business_name, test: (r) => r.business_id === x.business_id }))];
  const filtered = [labelFilter, slaFilter, linkFilter, bizFilter].some((f) => f !== "all") || q;
  const clear = () => { setLabelFilter("all"); setSlaFilter("all"); setLinkFilter("all"); setBizFilter("all"); setQ(""); };
  const hold = tabOf("hold")?.rows || [];
  const count = (test) => byBiz.filter(test).length;
  const today = (r) => r.dispatch_by === data.today;
  const needsLink = LINK_FILTERS.find((f) => f.key === "todo").test;

  // The headline numbers for this step — each one filters the list.
  const nums = {
    pending: [
      { label: "To accept", value: byBiz.length, active: slaFilter === "all", onClick: () => setSlaFilter("all") },
      { label: "Late", value: count(isBreached), bad: true, active: slaFilter === "breached", onClick: () => setSlaFilter("breached") },
      { label: "Due soon", value: count((r) => r.sla_status === "breaching_soon"), active: slaFilter === "soon", onClick: () => setSlaFilter("soon") },
      { label: "Ship today", value: count(today) },
      { label: "On hold", value: hold.length, hint: "Meesho holds these back", onClick: hold.length ? () => setShowHold((x) => !x) : undefined, active: showHold },
    ],
    ready_to_ship: [
      { label: "Ready to ship", value: byBiz.length, active: !filtered, onClick: clear },
      { label: "Labels to make", value: count((r) => !labelDone(r)), active: labelFilter === "todo", onClick: () => setLabelFilter(labelFilter === "todo" ? "all" : "todo") },
      { label: "To link", value: count(needsLink), active: linkFilter === "todo", onClick: () => setLinkFilter(linkFilter === "todo" ? "all" : "todo") },
      { label: "Late", value: count(isBreached), bad: true, active: slaFilter === "breached", onClick: () => setSlaFilter(slaFilter === "breached" ? "all" : "breached") },
      { label: "Ship today", value: count(today) },
    ],
    shipped: [
      { label: "Shipped", value: byBiz.length, active: linkFilter === "all", onClick: () => setLinkFilter("all") },
      { label: "Linked on Meesho", value: count((r) => r.link_state === "linked"), active: linkFilter === "linked", onClick: () => setLinkFilter("linked") },
      { label: "To link", value: count(needsLink), active: linkFilter === "todo", onClick: () => setLinkFilter("todo") },
      { label: "Different packet", value: count((r) => r.link_state === "other_packet"), bad: true, active: linkFilter === "other_packet", onClick: () => setLinkFilter("other_packet") },
    ],
    cancelled: [{ label: "Cancelled", value: byBiz.length }],
  }[status];

  const showLink = status === "ready_to_ship" || status === "shipped";
  const linker = data.is_admin ? setLinking : null;
  const tick = (r) => <Checkbox checked={picked.has(keyOf(r))} onChange={() => togglePick(keyOf(r))} disabled={working} aria-label={`Select ${r.sub_order_num}`} />;
  const cols = [
    canAct && { label: "", width: 36, render: tick },
    { label: "Product", render: (r) => <ProductCell zoom src={r.image} sku={r.sku || "—"} name={`${r.product_name || ""}${variant(r)}`} /> },
    multi && { label: "Business", nowrap: true, render: (r) => r.business_name },
    { label: "Qty", num: true, strong: true, render: (r) => r.quantity ?? 1 },
    { label: "Order", nowrap: true, render: (r) => <><Code>{r.sub_order_num}</Code>{status !== "shipped" && <div className="ui-muted ui-small">{time(r.created_iso)}</div>}</> },
    showLink && { label: "AWB and packet", nowrap: true, render: (r) => <ShipIds r={r} /> },
    showLink && { label: "Link", render: (r) => <LinkCell r={r} onLink={linker} /> },
    status === "ready_to_ship" && { label: "Label", render: (r) => <StatusDot tone={labelDone(r) ? "good" : "warn"}>{labelDone(r) ? "Downloaded" : "To make"}</StatusDot> },
    status === "cancelled" ? { label: "Reason", render: (r) => r.cancelled_message || "Cancelled" }
      : status === "shipped" ? { label: "Ordered", nowrap: true, render: (r) => time(r.created_iso) }
        : { label: "Ship by", nowrap: true, render: (r) => { const s = slaOf(r.sla_status); return <Row gap={6} wrap={false}>{day(r.dispatch_by)}{today(r) ? " (today)" : ""}{s && s.tone !== "neutral" && <Badge tone={s.tone}>{s.label}</Badge>}{r.is_express && <Badge tone="info">Express</Badge>}</Row>; } },
  ].filter(Boolean);
  const list = (some) => some.map((r) => (
    <OrderRow key={keyOf(r)} r={r} status={status} showBiz={multi} selectable={canAct && !working} picked={picked.has(keyOf(r))} onPick={() => togglePick(keyOf(r))} onLink={showLink ? linker : undefined} />
  ));
  const word = view.title.toLowerCase();

  return (
    <Stack gap={16}>
      <SectionTitle desc={<>{view.help} {data.connected && <>Read from the Meesho panel {ago(current?.fetched_at || synced)}.</>}</>}
        actions={data.connected && <Button icon="refresh" onClick={refresh} loading={syncing}>{syncing ? "Reading Meesho…" : "Refresh"}</Button>}>{view.title}</SectionTitle>

      {!data.connected && (
        <Card><EmptyState icon="key" title="No Meesho account connected yet" action={<Button to="/meesho/settings" variant="primary" size="sm">Connect Meesho</Button>}>
          Connect one and its orders show here.
        </EmptyState></Card>
      )}
      {failedAccounts.map((x) => (
        <Alert key={x.business_id} tone="bad" title={`${multi ? `${x.business_name}: the last` : "The last"} read failed`} actions={<Button to="/meesho/settings" size="sm">Fix in settings</Button>}>
          {x.last_sync_message || x.status_message}
        </Alert>
      ))}
      {error && <Alert tone="bad">{error}</Alert>}

      {nums.length > 1 && (
        <StatGrid min={140}>
          {nums.map(({ bad, value, ...n }) => <Stat key={n.label} {...n} value={num(value)} tone={bad && value ? "bad" : undefined} />)}
        </StatGrid>
      )}

      {status === "pending" && <AcceptStatus runs={lastAccepts} showBiz={multi} />}
      {status === "ready_to_ship" && <LabelStatus batch={lastLabels} onDownload={downloadLabels} downloading={downloading} showBiz={multi}
        onRedo={data.is_admin ? redoLabels : null} redoing={redoing === lastLabels?.batch} channels={data.send_channels || []} />}
      {status === "pending" && showHold && hold.length > 0 && (
        <Card pad={false} title={<>On hold <Count>{hold.length}</Count></>} desc="Meesho holds these back. They can't be accepted yet.">
          <List>{hold.map((r) => <OrderRow key={keyOf(r)} r={r} status={status} showBiz={multi} />)}</List>
        </Card>
      )}
      {confirming && <ConfirmAccept count={pickedNow.length} businesses={pickedBiz} busy={busy} onYes={accept} onNo={() => setConfirming(false)} />}
      {linking && <LinkDialog r={linking} onClose={() => setLinking(null)} onDone={load} />}

      <Card pad={false}>
        <Toolbar inCard right={<span className="ui-muted ui-small">{num(rows.length)}{rows.length !== byBiz.length ? ` of ${num(byBiz.length)}` : ""} {byBiz.length === 1 ? "order" : "orders"}</span>}>
          {canAct && rows.length > 0 && <Checkbox checked={allShownPicked} onChange={pickAllShown} disabled={working} label={`Select all${filtered ? " shown" : ""}`} />}
          <SearchInput value={q} onChange={setQ} placeholder="SKU, order, AWB or packet" aria-label="Search orders" />
          {multi && <Pick label="Business" options={bizOptions} value={bizFilter} onChange={setBizFilter} rows={all} />}
          {status === "ready_to_ship" && <Pick label="Label" options={LABEL_FILTERS} value={labelFilter} onChange={setLabelFilter} rows={byBiz} />}
          {["pending", "ready_to_ship"].includes(status) && <Pick label="Due date" options={SLA_FILTERS} value={slaFilter} onChange={setSlaFilter} rows={byBiz} />}
          {showLink && <Pick label="Packet link" options={LINK_FILTERS} value={linkFilter} onChange={setLinkFilter} rows={byBiz} />}
          {filtered && <Button variant="quiet" onClick={clear}>Clear filters</Button>}
        </Toolbar>

        {rows.length === 0 ? (
          !current?.fetched_at ? <EmptyState icon="refresh" title="Not read from Meesho yet">Press Refresh to read the orders now.</EmptyState>
            : filtered ? <EmptyState icon="search" title="No order matches" action={<Button onClick={clear} size="sm">Clear filters</Button>} />
              : <EmptyState icon="inventory" title={`No ${word} orders right now`} />
        ) : isMobile ? <List>{list(rows.slice(0, shown))}</List>
          : <Columns rows={rows.slice(0, shown)} rowKey={keyOf} cols={cols} rowActive={(r) => picked.has(keyOf(r))} />}
        {rows.length > shown && (
          <div className="ui-foot">
            <Button onClick={() => setShown((n) => n + PAGE)} size="sm">Show {num(Math.min(PAGE, rows.length - shown))} more of {num(rows.length - shown)}</Button>
          </div>
        )}
      </Card>

      {/* The step's action, always in reach while orders are ticked */}
      {canAct && (
        <SelectionBar count={pickedNow.length} note={pickedBiz > 1 && `across ${pickedBiz} businesses`} onClear={() => setPicked(new Set())} disabled={working}>
          {view.action === "labels"
            ? <Button icon="tag" onClick={generateLabels} disabled={working || busy} variant="primary">Make {plural(pickedNow.length, "label")}</Button>
            : <Button icon="check" onClick={() => setConfirming(true)} disabled={working} variant="primary">Accept {plural(pickedNow.length, "order")}</Button>}
        </SelectionBar>
      )}
    </Stack>
  );
}
