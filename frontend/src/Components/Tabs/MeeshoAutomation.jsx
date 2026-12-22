import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Chip, Code, EmptyState, ErrorState, Field, IconButton, Input, List, ListRow, Loading, Modal, Row,
  SearchInput, SectionTitle, Segmented, Select, Setting, Stack, StatusDot, Switch, Toolbar,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { AcceptMode } from "../shared/AcceptMode";
import { Photo } from "../shared/ScanDesk";
import { ParentLinkButton } from "./ParentLink";

/*
 * The Meesho automation and its labels, for the Meesho Orders page:
 *
 *  AutomationCard — admins set how often pending orders are accepted and at
 *    at what times of day (IST) labels are made — at the time, asked of Meesho once, then sent. The sync worker's every-minute
 *    scheduler follows it (MeeshoAutoSetting).
 *  LatestLabels — the newest labels PDFs (automatic runs and Generate), merged
 *    and sorted by parent SKU, kept in the app so they can be printed or
 *    downloaded straight away — Meesho's own links expire.
 */

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const timeLabel = (t) => {
  const [h, m] = t.split(":").map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
};


const CHANNEL = { whatsapp: "WhatsApp", telegram: "Telegram", email: "Email" };

/** Send each automatic labels PDF as soon as it's made — on the channels set up in the server's .env. */
function SendLabels({ s, admin, busy, onToggle }) {
  const channels = s.send_channels || [];
  const names = channels.map((c) => CHANNEL[c] || c).join(", ");
  return (
    <Setting title={`Send the labels ${names ? `to ${names}` : ""}`}
      desc={channels.length ? "After each automatic labels run, the sorted PDF is sent straight away."
        : "No channel is set up yet. Add the WhatsApp settings to the server's .env (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE, WHATSAPP_TO)."}
      control={admin ? <Switch checked={s.send_labels} onChange={onToggle} disabled={busy || (!channels.length && !s.send_labels)} aria-label="Send the labels" />
        : <Badge tone={s.send_labels ? "good" : "neutral"}>{s.send_labels ? "Sending" : "Not sending"}</Badge>} />
  );
}

/** Every night: each live (not paused) SKU's stock on Meesho set back to a quantity, so nothing runs out by itself. */
function NightlyStock({ s, admin, busy, save }) {
  const [time, setTime] = useState(s.stock_refill_time || "21:00");
  const [qty, setQty] = useState(String(s.stock_refill_qty ?? 5000));
  useEffect(() => { setTime(s.stock_refill_time || "21:00"); setQty(String(s.stock_refill_qty ?? 5000)); }, [s.stock_refill_time, s.stock_refill_qty]);
  const changed = time !== s.stock_refill_time || Number(qty) !== s.stock_refill_qty;
  return (
    <Setting title="Nightly stock"
      desc={<>Every night at {timeLabel(s.stock_refill_time || "21:00")}, every live SKU of every business is set to {s.stock_refill_qty} on Meesho, one after another. Paused ones are left alone.{s.last_stock_refill_at ? ` Last done ${when(s.last_stock_refill_at)}.` : ""}</>}
      control={admin ? <Switch checked={s.stock_refill_enabled} onChange={(on) => save({ stock_refill_enabled: on })} disabled={busy} aria-label="Nightly stock" />
        : <Badge tone={s.stock_refill_enabled ? "good" : "neutral"}>{s.stock_refill_enabled ? "On" : "Off"}</Badge>}>
      {admin && (
        <Row gap={10} align="flex-end">
          <Field label="At (India time)"><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 130 }} /></Field>
          <Field label="Stock per SKU"><Input type="number" min={1} max={99999} value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: 120 }} /></Field>
          {changed && <Button variant="primary" onClick={() => save({ stock_refill_time: time, stock_refill_qty: Number(qty) })} disabled={busy}>Save</Button>}
        </Row>
      )}
    </Setting>
  );
}

export function AutomationCard() {
  const [s, setS] = useState(null);
  const [draft, setDraft] = useState(null);
  const [newTime, setNewTime] = useState("17:00");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [admin, setAdmin] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/automation/`).catch(() => null);
    if (res?.ok) { const d = await res.json(); setS(d); setDraft(d); }
    const ov = await fetch(`${API}/meesho-orders/overview/`).catch(() => null);
    if (ov?.ok) setAdmin((await ov.json()).is_admin);
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async (patch) => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`${API}/meesho-orders/automation/`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ error: true, text: d.error || "Couldn't save." }); return; }
      setS(d); setDraft(d); setMsg({ error: false, text: "Saved. The worker follows it from the next minute." });
    } catch { setMsg({ error: true, text: "Network error." }); }
    finally { setBusy(false); }
  };

  if (!s || !draft) return null;
  const changed = draft.accept_every_minutes !== s.accept_every_minutes || draft.label_times.join() !== s.label_times.join();
  const addTime = () => {
    if (!newTime || draft.label_times.includes(newTime)) return;
    setDraft({ ...draft, label_times: [...draft.label_times, newTime].sort() });
  };

  return (
    <Card title="Automation" desc="For every connected business: pending orders are accepted, and at set times the labels of every ready-to-ship order not downloaded yet are made, ready to print under Latest labels."
      actions={admin ? <Switch checked={s.enabled} onChange={(on) => save({ enabled: on })} disabled={busy} label={s.enabled ? "On" : "Off"} />
        : <Badge tone={s.enabled ? "good" : "neutral"}>{s.enabled ? "On" : "Off"}</Badge>}>
      <Stack>
        {!s.enabled && <Alert tone="info" compact>Switched off: nothing is accepted or labelled by itself. Each copy of the app has its own switch, so a test copy stays off.</Alert>}
        <div>
          <AcceptMode every={draft.accept_every_minutes} choices={s.accept_choices} disabled={!admin} labelTimes={draft.label_times}
            onChange={(m) => setDraft({ ...draft, accept_every_minutes: m })} />
          {s.enabled && <p className="ui-small ui-muted" style={{ marginTop: 8 }}>
            Last accepted {when(s.last_accept_at)}{s.accept_every_minutes ? (s.next_accept_at ? `, next ${when(s.next_accept_at)}` : "") : ", next with the next labels"}</p>}
        </div>

        <div>
          <SectionTitle small desc={draft.label_times.length > 0 ? "At each time every business's orders are accepted and its labels asked of Meesho once, then sent merged. Labels Meesho doesn't make then are made at the next time, or Generate them on Meesho orders." : undefined}>
            {draft.accept_every_minutes ? "Labels ready at (India time)" : "Accept and labels ready at (India time)"}</SectionTitle>
          <div className="ui-chips">
            {draft.label_times.length === 0 && <span className="ui-small ui-muted">No label times: labels by hand only.</span>}
            {draft.label_times.map((t) => admin
              ? <Chip key={t} onRemove={() => setDraft({ ...draft, label_times: draft.label_times.filter((x) => x !== t) })} title={`Remove ${timeLabel(t)}`}>{timeLabel(t)}</Chip>
              : <Badge key={t}>{timeLabel(t)}</Badge>)}
          </div>
          {admin && (
            <Row gap={8} style={{ marginTop: 10 }}>
              <Input type="time" value={newTime} onChange={(e) => setNewTime(e.target.value)} aria-label="New label time" style={{ width: 130 }} />
              <Button icon="add" onClick={addTime}>Add time</Button>
            </Row>
          )}
          {s.enabled && <p className="ui-small ui-muted" style={{ marginTop: 8 }}>Last run started {when(s.last_labels_at)}{s.next_labels_at ? `, next ${when(s.next_labels_at)}` : ""}</p>}
        </div>

        {admin && (
          <div className="ui-actions">
            <Button variant="primary" onClick={() => save({ accept_every_minutes: draft.accept_every_minutes, label_times: draft.label_times })} disabled={!changed || busy} loading={busy}>Save schedule</Button>
            {changed && <Button onClick={() => setDraft(s)}>Undo</Button>}
            {msg && <StatusDot tone={msg.error ? "bad" : "good"}>{msg.text}</StatusDot>}
          </div>
        )}

        <div>
          <SendLabels s={s} admin={admin} busy={busy} onToggle={() => save({ send_labels: !s.send_labels })} />
          <NightlyStock s={s} admin={admin} busy={busy} save={save} />
        </div>
      </Stack>
    </Card>
  );
}

export async function fetchPdf(file, download) {
  const res = await fetch(`${API}/meesho-orders/label-files/${file.id}/pdf/${download ? "?download=1" : ""}`);
  if (!res.ok) throw new Error("Couldn't get the labels.");
  return URL.createObjectURL(await res.blob());
}

// platform: "meesho" (Orders → Ready to ship) or "flipkart" (Orders → Live on Flipkart) — each its own kept PDFs.
export function LatestLabels({ emptyHint = false, platform = "meesho" }) {
  const [files, setFiles] = useState(null);
  const [meta, setMeta] = useState({ channels: [], admin: false });
  const [sent, setSent] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const [itemsOf, setItemsOf] = useState(null);       // the file whose items table is open

  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/label-files/?platform=${platform}`).catch(() => null);
    if (res?.ok) {
      const d = await res.json();
      setFiles(d.files);
      setMeta({ channels: d.send_channels || [], admin: !!d.is_admin });
    }
  }, [platform]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  const print = async (f) => {
    setBusy(`p${f.id}`); setError(null);
    try {
      const url = await fetchPdf(f, false);
      // Print straight from a hidden frame; if the browser won't, open the PDF to print from its viewer.
      const frame = document.createElement("iframe");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      frame.src = url;
      frame.onload = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch { window.open(url, "_blank"); }
        setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
      };
      document.body.appendChild(frame);
    } catch (e) { setError(e.message); }
    finally { setBusy(null); }
  };
  const download = async (f) => {
    setBusy(`d${f.id}`); setError(null);
    try {
      const url = await fetchPdf(f, true);
      const a = document.createElement("a");
      a.href = url; a.download = f.file_name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setError(e.message); }
    finally { setBusy(null); }
  };

  // Send a kept PDF now — to the Telegram group (and any other channel set up).
  const send = async (f) => {
    setBusy(`s${f.id}`); setError(null); setSent(null);
    try {
      const res = await fetch(`${API}/meesho-orders/label-files/${f.id}/send/`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error || Object.values(d.sent || {}).join("; ") || "Couldn't send it."); return; }
      setSent(`Sent ${f.labels} labels and their list of items: ${Object.entries(d.sent).map(([k, v]) => `${k}: ${v}`).join(", ")}`);
    } catch { setError("Network error."); }
    finally { setBusy(null); }
  };
  const canSend = meta.admin && meta.channels.length > 0;
  const sendLabel = meta.channels.includes("telegram") ? "Telegram" : meta.channels.map((c) => c[0].toUpperCase() + c.slice(1)).join(" / ");

  if (!files) return null;
  if (!files.length && !emptyHint) return null;
  const [latest, ...older] = files;
  const row = (f, i) => (
    <LabelFileRow key={f.id} f={f} actions={(
      <>
        <Button icon="printer" size="sm" variant={i ? "secondary" : "primary"} onClick={() => print(f)} disabled={!!busy} loading={busy === `p${f.id}`}>Print</Button>
        <Button icon="list" size="sm" onClick={() => setItemsOf(f)} title="What's on these labels, to pack from">Items</Button>
        <IconButton icon="download" size="sm" label="Download the PDF" onClick={() => download(f)} disabled={!!busy} />
        {canSend && <IconButton icon="send" size="sm" label={`Send this PDF to ${sendLabel} now`} onClick={() => send(f)} disabled={!!busy} />}
      </>
    )} />
  );
  return (
    <Card pad={false} title="Latest labels" actions={older.length > 0 && <Button size="sm" variant="quiet" onClick={() => setShowAll((v) => !v)}>{showAll ? "Hide earlier" : `Earlier labels (${older.length})`}</Button>}>
      {!files.length ? (
        <EmptyState compact icon="printer" title={platform === "flipkart" ? "No Flipkart labels yet" : "No labels yet"}>
          {platform === "flipkart"
            ? "They're printed at the label times set in Business settings, under Flipkart setup, or by its Run now. They're kept here, sorted, to print again any time."
            : "Generate them on Orders, under Ready to ship, or set label times in Settings. They'll be here, sorted and ready to print."}</EmptyState>
      ) : (
        <>
          {(error || sent) && <div className="ui-pad"><Alert compact tone={error ? "bad" : "good"} onClose={() => { setError(null); setSent(null); }}>{error || sent}</Alert></div>}
          <List>{[latest, ...(showAll ? older : [])].map(row)}</List>
          {platform === "meesho" && <LabelLog refreshKey={latest.id} />}
        </>
      )}
      {itemsOf && <LabelItems file={itemsOf} onClose={() => setItemsOf(null)} />}
    </Card>
  );
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** One labels PDF: how many labels, when, how it came about and for whom. */
export function LabelFileRow({ f, badges, actions, ...row }) {
  return (
    <ListRow {...row} title={<b>{plural(f.labels, "label")}, {when(f.created_at)}</b>}
      sub={[f.businesses.join(", "), f.sorted && "sorted by parent SKU", f.pages && `${f.pages} pages`].filter(Boolean).join(", ")} actions={actions}>
      <div className="ui-chips" style={{ marginTop: 6 }}>
        {badges}
        <Badge tone={f.trigger === "AUTO" ? "info" : "neutral"}>{f.trigger === "AUTO" ? "Automatic" : f.platform === "flipkart" ? "Run by hand" : "Generated"}</Badge>
        {!f.sorted && <Badge tone="warn">Not sorted</Badge>}
      </div>
    </ListRow>
  );
}

// ── The labels log ──────────────────────────────────────────────────────────

const LOG_STATE = {
  in_labels: { label: "In Labels", tone: "good" },
  waiting: { label: "Comes with the next labels", tone: "warn" },
  missing: { label: "Some not in Labels", tone: "bad" },
  not_made: { label: "Not made", tone: "neutral" },
  running: { label: "Being made", tone: "info" },
  lost: { label: "Couldn't get them", tone: "bad" },
  superseded: { label: "Made again", tone: "neutral" },
};

/**
 * Every labels request of the last two days and where its labels are — so a label Meesho made is never
 * silently missing from Labels: in Labels, waiting to come with the next labels (a PDF that wouldn't
 * download, a request Meesho finished late), or not made. Also the orders Meesho shows with their label
 * made that aren't in Labels.
 */
function LabelLog({ refreshKey }) {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/label-log/`).catch(() => null);
    if (res?.ok) setD(await res.json());
  }, []);
  useEffect(() => { load(); }, [load, refreshKey]);
  if (!d) return null;
  const t = d.totals || {};
  const gone = d.made_not_in_labels || [];
  const problems = (t.waiting || 0) + (t.missing || 0) + (t.lost || 0) + gone.length;
  return (
    <div className="ui-pad ui-pad--line">
      <Stack gap={10}>
        {t.waiting > 0 && <Alert compact tone="warn">{plural(t.waiting, "label")} made on Meesho {t.waiting === 1 ? "isn't" : "aren't"} in Labels yet. They come with the next labels.</Alert>}
        {t.lost > 0 && <Alert compact tone="bad">{plural(t.lost, "label")} couldn't be downloaded from Meesho. Download them on the Meesho panel.</Alert>}
        {t.missing > 0 && <Alert compact tone="bad">{plural(t.missing, "label")} printed but not in Labels. See the log.</Alert>}
        {gone.length > 0 && (
          <Alert compact tone="bad">
            {plural(gone.length, "order")} Meesho shows with the label made {gone.length === 1 ? "isn't" : "aren't"} in Labels: <Code wrap>{gone.slice(0, 6).map((g) => g.sub_order_no).join(", ")}{gone.length > 6 ? " …" : ""}</Code>
          </Alert>
        )}
        <div className="ui-actions">
          <Button size="sm" variant="quiet" icon={open ? "down" : "right"} onClick={() => setOpen((v) => !v)} aria-expanded={open}>Labels log ({d.runs.length})</Button>
          {problems === 0 && d.runs.length > 0 && <StatusDot tone="good">All in Labels</StatusDot>}
        </div>
      </Stack>
      {open && (
        <List maxHeight={380} style={{ margin: "10px -18px 0" }} empty="No labels asked for in the last two days.">
          {d.runs.map((r) => {
            const st = LOG_STATE[r.state] || { label: r.state, tone: "neutral" };
            const said = [r.recovered && "Meesho finished it late.", r.state === "not_made" && r.message, r.keep_error && r.state !== "in_labels" && r.keep_error].filter(Boolean).join(" ");
            return (
              <ListRow key={r.id} title={r.business} sub={when(r.at)} right={<b>{r.made != null ? `${r.made} of ${r.asked ?? r.made}` : `${r.asked ?? 0}`} label{(r.made ?? r.asked) === 1 ? "" : "s"}</b>}>
                <div className="ui-chips" style={{ marginTop: 4 }}><Badge tone={st.tone}>{st.label}</Badge>{said && <span className="ui-small ui-muted">{said}</span>}</div>
                {r.missing.length > 0 && <Code wrap>{r.missing.join(", ")}</Code>}
              </ListRow>
            );
          })}
        </List>
      )}
    </div>
  );
}

// ── What's on a labels PDF ──────────────────────────────────────────────────

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** How many pieces, and how many of them are packed. */
function Pieces({ g }) {
  const done = g.packed_qty >= g.qty;
  return <><b className="ui-pieces">{g.qty}</b><div><StatusDot tone={done ? "good" : g.packed_qty ? "brand" : "neutral"}>{done ? "Packed" : g.packed_qty ? `${g.packed_qty} packed` : "To pack"}</StatusDot></div></>;
}

/**
 * Every item on one labels PDF, to pack from: a pick list (each SKU and size
 * with how many pieces, over how many orders, and how many are packed) or the
 * orders one by one, in the PDF's order. Filter by courier, show only what's
 * left, search; print it or take it as CSV.
 */
export function LabelItems({ file, onClose, inline = false }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [view, setView] = useState("parents");
  const [courier, setCourier] = useState("");
  const [left, setLeft] = useState(false);
  const [q, setQ] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch(`${API}/meesho-orders/label-files/${file.id}/items/`)
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (r.ok) setData(d); else setErr(d.error || "Couldn't read the labels."); })
      .catch(() => setErr("Network error."));
  }, [file.id, reload]);

  const couriers = data ? [...new Set(data.orders.map((o) => o.courier))].sort() : [];
  const needle = q.trim().toLowerCase();
  const orders = (data?.orders || []).filter((o) => (!courier || o.courier === courier) && (!left || !o.packed)
    && (!needle || [o.sku, o.order_id, o.awb, o.size].some((v) => String(v || "").toLowerCase().includes(needle))));
  // The pick list follows the same filters, from the orders that pass them.
  const skus = Object.values(orders.reduce((acc, o) => {
    const k = `${(o.sku || "").toLowerCase()}|${(o.size || "").toLowerCase()}`;
    const g = acc[k] || (acc[k] = { sku: o.sku, size: o.size, qty: 0, orders: 0, packed_qty: 0, image_url: o.image_url, image_fallback_url: o.image_fallback_url, couriers: {} });
    g.qty += o.qty; g.orders += 1; g.packed_qty += o.packed ? o.qty : 0;
    g.couriers[o.courier] = (g.couriers[o.courier] || 0) + 1;
    return acc;
  }, {})).sort((a, b) => b.qty - a.qty || String(a.sku).localeCompare(String(b.sku)));
  // By parent SKU (SKU Pricing): a SKU with no parent stands on its own, to be linked.
  const parents = Object.values(orders.reduce((acc, o) => {
    const name = o.parent || o.sku || "—";
    const k = `${o.parent ? "p" : "s"}|${name.toLowerCase()}`;
    const g = acc[k] || (acc[k] = { parent: o.parent, name, qty: 0, orders: 0, packed_qty: 0, image_url: o.image_url, image_fallback_url: o.image_fallback_url,
      skus: {}, couriers: {}, businesses: {} });
    g.qty += o.qty; g.orders += 1; g.packed_qty += o.packed ? o.qty : 0;
    g.skus[o.sku || "—"] = (g.skus[o.sku || "—"] || 0) + o.qty;
    g.couriers[o.courier] = (g.couriers[o.courier] || 0) + 1;
    g.businesses[o.business_id] = o.business_name;
    g.image_url = g.image_url || o.image_url;
    return acc;
  }, {})).sort((a, b) => b.qty - a.qty || String(a.name).localeCompare(String(b.name)));
  const canLink = new Set(data?.can_link || []);
  const pieces = orders.reduce((n, o) => n + o.qty, 0);
  const title = `Labels ${new Date(file.created_at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;

  const csv = () => {
    const rows = view === "parents"
      ? [["Parent SKU", "Pieces", "Orders", "Packed pieces", "SKUs"], ...parents.map((g) => [g.parent || `${g.name} (no parent)`, g.qty, g.orders, g.packed_qty,
        Object.entries(g.skus).map(([k, n]) => `${k} ${n}`).join("; ")])]
      : view === "skus"
      ? [["SKU", "Size", "Pieces", "Orders", "Packed pieces", "Couriers"], ...skus.map((g) => [g.sku, g.size, g.qty, g.orders, g.packed_qty,
        Object.entries(g.couriers).map(([c, n]) => `${c} ${n}`).join("; ")])]
      : [["#", "Sub-order", "SKU", "Size", "Qty", "Courier", "AWB", "Business", "Packed"], ...orders.map((o, i) => [i + 1, o.order_id, o.sku, o.size, o.qty,
        o.courier, o.awb, o.business_name, o.packed ? "yes" : "no"])];
    const text = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = `${title.replace(/[^A-Za-z0-9]+/g, "-")}-${view}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  };
  const print = () => {
    const head = view === "parents" ? ["", "Parent SKU", "Pieces", "Orders", "SKUs", "✓"]
      : view === "skus" ? ["", "SKU", "Size", "Pieces", "Orders", "Couriers", "✓"] : ["#", "", "SKU", "Size", "Qty", "Courier", "AWB", "✓"];
    const img = (u) => (u ? `<img src="${esc(u)}" style="width:40px;height:40px;object-fit:cover;border-radius:4px">` : "");
    const body = view === "parents"
      ? parents.map((g) => `<tr><td>${img(g.image_url || g.image_fallback_url)}</td><td><b>${esc(g.name)}</b>${g.parent ? "" : " <i>(no parent)</i>"}</td><td style="font-size:18px"><b>${g.qty}</b></td><td>${g.orders}</td><td>${esc(Object.entries(g.skus).map(([k, n]) => `${k} ${n}`).join(", "))}</td><td>☐</td></tr>`).join("")
      : view === "skus"
      ? skus.map((g) => `<tr><td>${img(g.image_url || g.image_fallback_url)}</td><td><b>${esc(g.sku)}</b></td><td>${esc(g.size)}</td><td style="font-size:18px"><b>${g.qty}</b></td><td>${g.orders}</td><td>${esc(Object.entries(g.couriers).map(([c, n]) => `${c} ${n}`).join(", "))}</td><td>☐</td></tr>`).join("")
      : orders.map((o, i) => `<tr><td>${i + 1}</td><td>${img(o.image_url || o.image_fallback_url)}</td><td><b>${esc(o.sku)}</b></td><td>${esc(o.size)}</td><td><b>${o.qty}</b></td><td>${esc(o.courier)}</td><td>${esc(o.awb)}</td><td>${o.packed ? "✔" : "☐"}</td></tr>`).join("");
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
      body{font-family:system-ui,sans-serif;margin:16px;color:#111} h1{font-size:16px;margin:0 0 4px} p{margin:0 0 10px;font-size:12px;color:#555}
      table{border-collapse:collapse;width:100%;font-size:12px} th,td{border:1px solid #ccc;padding:4px 6px;text-align:left;vertical-align:middle}
      th{background:#f3f4f6} tr{page-break-inside:avoid}</style></head><body>
      <h1>${esc(title)} — ${view === "parents" ? "pick list by parent" : view === "skus" ? "pick list" : "orders"}</h1>
      <p>${esc((file.businesses || []).join(", "))} · ${orders.length} orders · ${pieces} pieces${courier ? ` · ${esc(courier)}` : ""}${left ? " · left to pack" : ""}</p>
      <table><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></body></html>`);
    w.document.close();
    w.onload = () => w.print();
    setTimeout(() => { try { w.print(); } catch { /* the window was closed */ } }, 800);
  };

  const byCourier = (g) => Object.entries(g.couriers).map(([c, n]) => `${c} ${n}`).join(", ");
  const photo = (x, size = 44) => <Photo url={x.image_url} fallback={x.image_fallback_url} size={size} />;
  const tools = (
    <>
      <Button size="sm" icon="printer" onClick={print} disabled={!data}>Print list</Button>
      <Button size="sm" icon="download" onClick={csv} disabled={!data}>CSV</Button>
    </>
  );
  const body = err ? <ErrorState compact message={err} onRetry={() => { setErr(null); setReload((n) => n + 1); }} /> : !data ? <Loading /> : (
    <>
      <Toolbar inCard right={inline ? tools : null}>
        <Segmented size="sm" label="Show" value={view} onChange={setView} options={[
          { value: "parents", label: `By parent (${parents.length})` }, { value: "skus", label: `By SKU (${skus.length})` }, { value: "orders", label: `Every order (${orders.length})` }]} />
        <Select value={courier} onChange={(e) => setCourier(e.target.value)} aria-label="Courier">
          <option value="">All couriers</option>
          {couriers.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <SearchInput value={q} onChange={setQ} placeholder="Search SKU, sub-order or AWB" />
        <Checkbox checked={left} onChange={setLeft} label="Left to pack only" />
      </Toolbar>
      <List maxHeight={inline ? "65vh" : undefined} empty={data.orders.length ? "Nothing matches these filters." : "No orders could be read off these labels."}>
        {view === "parents" ? parents.map((g) => {
          const linkable = g.parent ? [] : Object.entries(g.businesses).filter(([id]) => canLink.has(Number(id)));
          return (
            <ListRow key={`${g.parent ? "p" : "s"}|${g.name}`} lead={photo(g)} title={<>{g.parent ? <b>{g.name}</b> : <Code wrap>{g.name}</Code>} {!g.parent && <Badge tone="warn">No parent</Badge>}</>} right={<Pieces g={g} />}
              sub={<>{plural(g.orders, "order")}, {byCourier(g)}{g.parent && <div>{Object.entries(g.skus).map(([k, n]) => `${k} ×${n}`).join(", ")}</div>}</>}>
              {linkable.length > 0 && (
                <div className="ui-actions" style={{ marginTop: 6 }}>
                  {linkable.map(([id, name]) => (
                    <span key={id} className="ui-actions ui-small ui-muted">
                      <ParentLinkButton compact businessId={Number(id)} businessName={name} sku={g.name} onLinked={() => setReload((n) => n + 1)} />
                      {Object.keys(g.businesses).length > 1 ? name : ""}
                    </span>
                  ))}
                </div>
              )}
            </ListRow>
          );
        }) : view === "skus" ? skus.map((g) => (
          <ListRow key={`${g.sku}|${g.size}`} lead={photo(g)} title={<><Code wrap>{g.sku || "—"}</Code> {g.size && <span className="ui-small ui-muted">{g.size}</span>}</>} sub={`${plural(g.orders, "order")}, ${byCourier(g)}`} right={<Pieces g={g} />} />
        )) : orders.map((o, i) => (
          <ListRow key={o.order_id} lead={<><span className="ui-rownum">{i + 1}</span>{photo(o, 40)}</>}
            title={<><Code wrap>{o.sku || "—"}</Code> {o.size && <span className="ui-small ui-muted">{o.size}</span>} {o.qty > 1 && <Badge tone="warn">{o.qty} pieces</Badge>}</>}
            sub={[o.courier, o.awb, o.order_id, o.business_name].filter(Boolean).join(", ")} right={<Badge tone={o.packed ? "good" : "neutral"}>{o.packed ? "Packed" : "To pack"}</Badge>} />
        ))}
      </List>
      {data.summary.not_found > 0 && <p className="ui-foot">{plural(data.summary.not_found, "label")} on the PDF {data.summary.not_found === 1 ? "isn't" : "aren't"} in the labels table.</p>}
    </>
  );
  // A dialog from Latest labels, or part of the Labels downloaded page.
  if (inline) return body;
  return (
    <Modal title={title} size="lg" pad={false} onClose={onClose} actions={tools}
      desc={[(file.businesses || []).join(", "), data && `${data.summary.orders} orders, ${data.summary.pieces} pieces, ${data.summary.skus} SKUs, ${data.summary.packed} packed`].filter(Boolean).join(". ")}>{body}</Modal>
  );
}
