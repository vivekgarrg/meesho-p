import React, { useState, useEffect, useCallback } from "react";
import { Badge, Button, C, Card, Input, Loading, MONO, R, Select, Spinner } from "../../ui";
import { API } from "../../lib/apiBase";
import { AcceptMode } from "../shared/AcceptMode";
import { S } from "../../legacy";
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

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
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
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap",
      padding: "12px 14px", borderRadius: R.lg, background: C.subtle, border: `1px solid ${C.line}` }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Send the labels {names ? `to ${names}` : ""}</div>
        <div style={{ fontSize: 13, color: C.muted, marginTop: 2 }}>
          {channels.length
            ? "After each automatic labels run, the sorted PDF is sent straight away."
            : "No channel set up yet — add the WhatsApp settings to the server's .env (WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE, WHATSAPP_TO)."}
        </div>
      </div>
      {admin ? (
        <Button onClick={onToggle} disabled={busy || (!channels.length && !s.send_labels)}
 variant={s.send_labels ? "secondary" : "primary"} size="sm" style={{ ...(s.send_labels ? { color: C.bad } : {}), minWidth: 110 }}>
          {s.send_labels ? "Stop sending" : "Start sending"}
        </Button>
      ) : <Badge tone={s.send_labels ? "good" : "neutral"}>{s.send_labels ? "Sending" : "Not sending"}</Badge>}
    </div>
  );
}

/** Every night: each live (not paused) SKU's stock on Meesho set back to a quantity, so nothing runs out by itself. */
function NightlyStock({ s, admin, busy, save }) {
  const [time, setTime] = useState(s.stock_refill_time || "21:00");
  const [qty, setQty] = useState(String(s.stock_refill_qty ?? 5000));
  useEffect(() => { setTime(s.stock_refill_time || "21:00"); setQty(String(s.stock_refill_qty ?? 5000)); }, [s.stock_refill_time, s.stock_refill_qty]);
  const changed = time !== s.stock_refill_time || Number(qty) !== s.stock_refill_qty;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 14px", borderRadius: R.lg, background: C.subtle, border: `1px solid ${C.line}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Nightly stock</div>
          <div style={{ fontSize: 13, color: C.muted, marginTop: 2 }}>
            Every night at {timeLabel(s.stock_refill_time || "21:00")}, every <b>live</b> SKU of every business is set to {s.stock_refill_qty} on Meesho —
            one SKU after another; paused ones are left alone.{s.last_stock_refill_at ? ` Last: ${when(s.last_stock_refill_at)}.` : ""}
          </div>
        </div>
        {admin ? (
          <Button onClick={() => save({ stock_refill_enabled: !s.stock_refill_enabled })} disabled={busy}
 variant={s.stock_refill_enabled ? "secondary" : "primary"} size="sm" style={{ ...(s.stock_refill_enabled ? { color: C.bad } : {}), minWidth: 110 }}>
            {s.stock_refill_enabled ? "Switch off" : "Switch on"}
          </Button>
        ) : <Badge tone={s.stock_refill_enabled ? "good" : "neutral"}>{s.stock_refill_enabled ? "On" : "Off"}</Badge>}
      </div>
      {admin && (
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12, fontWeight: 600, color: C.ink2 }}>
            At (India time)<Input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 130 }} />
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 12, fontWeight: 600, color: C.ink2 }}>
            Stock per SKU<Input type="number" min={1} max={99999} value={qty} onChange={(e) => setQty(e.target.value)} style={{ width: 120 }} />
          </label>
          {changed && <Button onClick={() => save({ stock_refill_time: time, stock_refill_qty: Number(qty) })} disabled={busy} variant="primary" size="sm">Save</Button>}
        </div>
      )}
    </div>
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
      setS(d); setDraft(d); setMsg({ error: false, text: "Saved — the worker follows it from the next minute." });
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
    <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>Automation</div>
          <div style={{ fontSize: 13, color: C.muted, marginTop: 2 }}>
            For every connected business: accept pending orders — on an interval, or together with the labels — and at set
            times make the labels of every ready-to-ship order not downloaded yet, ready to print under “Latest labels”.
          </div>
        </div>
        {admin ? (
          <Button onClick={() => save({ enabled: !s.enabled })} disabled={busy}
 variant={s.enabled ? "secondary" : "primary"} style={{ ...(s.enabled ? { color: C.bad } : {}), minWidth: 140 }}>
            {s.enabled ? "Switch off" : "Switch on"}
          </Button>
        ) : <Badge tone={s.enabled ? "good" : "neutral"}>{s.enabled ? "On" : "Off"}</Badge>}
      </div>

      <AcceptMode every={draft.accept_every_minutes} choices={s.accept_choices} disabled={!admin} labelTimes={draft.label_times}
        onChange={(m) => setDraft({ ...draft, accept_every_minutes: m })} />
      {s.enabled && <span style={{ fontSize: 12, color: C.muted, marginTop: -6 }}>
        Last accepted: {when(s.last_accept_at)}
        {s.accept_every_minutes ? (s.next_accept_at ? ` · next: ${when(s.next_accept_at)}` : "") : " · next: with the next labels"}
      </span>}

      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))" }}>

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>
            {draft.accept_every_minutes ? "Labels ready at (India time)" : "Accept & labels ready at (India time)"}</span>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {draft.label_times.length === 0 && <span style={{ fontSize: 13, color: C.faint }}>No label times — labels by hand only.</span>}
            {draft.label_times.map((t) => (
              <span key={t} style={{ display: "inline-flex", alignItems: "center", gap: 4, padding: "4px 10px", borderRadius: R.full,
                background: C.brandSoft, border: `1px solid ${C.brandLine}`, fontWeight: 600, fontSize: 13 }}>
                {timeLabel(t)}
                {admin && <button aria-label={`Remove ${timeLabel(t)}`} onClick={() => setDraft({ ...draft, label_times: draft.label_times.filter((x) => x !== t) })}
                  style={{ border: "none", background: "none", cursor: "pointer", color: C.muted, fontSize: 16, lineHeight: 1, padding: 0 }}>×</button>}
              </span>
            ))}
          </div>
          {admin && (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <Input type="time" value={newTime} onChange={(e) => setNewTime(e.target.value)} style={{ width: 130 }} />
              <Button icon="add" onClick={addTime} size="sm">Add time</Button>
            </div>
          )}
          {draft.label_times.length > 0 && <span style={{ fontSize: 12, color: C.muted }}>
            At each time every business's orders are accepted and its labels asked of Meesho once — never again and again — then
            sent merged. Labels Meesho doesn't make then are made at the next time (or Generate them on Meesho Orders).
          </span>}
          {s.enabled && <span style={{ fontSize: 12, color: C.muted }}>
            Last run started: {when(s.last_labels_at)}{s.next_labels_at ? ` · next: ${when(s.next_labels_at)}` : ""}
          </span>}
        </div>
      </div>

      <SendLabels s={s} admin={admin} busy={busy} onToggle={() => save({ send_labels: !s.send_labels })} />
      <NightlyStock s={s} admin={admin} busy={busy} save={save} />

      {admin && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <Button onClick={() => save({ accept_every_minutes: draft.accept_every_minutes, label_times: draft.label_times })}
            disabled={!changed || busy} variant="primary">
            {busy ? "Saving…" : "Save schedule"}
          </Button>
          {changed && <Button onClick={() => setDraft(s)} >Undo</Button>}
          {msg && <span style={{ fontSize: 13, fontWeight: 600, color: msg.error ? C.bad : C.good }}>{msg.text}</span>}
        </div>
      )}
      {!s.enabled && <div style={{ fontSize: 12, color: C.muted }}>
        Switched off — nothing is accepted or labelled by itself. Each copy of the app has its own switch, so a test copy stays off.
      </div>}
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
      setSent(`Sent ${f.labels} labels and their list of items — ${Object.entries(d.sent).map(([k, v]) => `${k}: ${v}`).join(", ")}`);
    } catch { setError("Network error."); }
    finally { setBusy(null); }
  };
  const canSend = meta.admin && meta.channels.length > 0;
  const sendLabel = meta.channels.includes("telegram") ? "Telegram" : meta.channels.map((c) => c[0].toUpperCase() + c.slice(1)).join(" / ");

  if (!files || files.length === 0) {
    if (!emptyHint || !files) return null;
    return (
      <Card style={{ display: "flex", flexDirection: "column", gap: 6, height: "100%", boxSizing: "border-box" }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>Latest labels</span>
        <span style={{ fontSize: 13, color: C.muted }}>
          {platform === "flipkart"
            ? "No Flipkart labels yet. They're printed at the label times set under Business Settings → Flipkart setup → Automation & Telegram (or by its Run now) — kept here, sorted, to print again any time."
            : "No labels yet. Generate them on Orders → Ready to ship, or set label times under Settings — they'll be here, sorted and ready to print."}</span>
      </Card>
    );
  }
  const [latest, ...older] = files;
  const Row = ({ f, big }) => (
    <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: big ? 0 : "8px 0", borderTop: big ? "none" : `1px solid ${C.sunken}` }}>
      <div style={{ flex: 1, minWidth: 200, display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontWeight: 600, fontSize: big ? 16 : 13, color: C.ink }}>
          {f.labels} label{f.labels === 1 ? "" : "s"} · {when(f.created_at)}
          {" "}<Badge tone={f.trigger === "AUTO" ? "info" : "neutral"}>{f.trigger === "AUTO" ? "Automatic" : "Generated"}</Badge>
          {!f.sorted && <> <Badge tone="warn">Not sorted</Badge></>}
        </span>
        <span style={{ fontSize: 12, color: C.muted }}>{f.businesses.join(", ")}{f.sorted ? " · sorted by parent SKU" : ""}{f.pages ? ` · ${f.pages} pages` : ""}</span>
      </div>
      <Button icon="printer" onClick={() => print(f)} disabled={!!busy} variant={big ? "primary" : "secondary"} size={big ? "md" : "sm"} style={{ minWidth: big ? 110 : 0 }}>
        {busy === `p${f.id}` ? <Spinner size={13} /> : "Print"}
      </Button>
      <Button icon="copy" onClick={() => setItemsOf(f)} title="What's on these labels — to pack from" variant={big ? "soft" : "secondary"} size={big ? "md" : "sm"}>
        Items
      </Button>
      <Button icon="download" onClick={() => download(f)} disabled={!!busy} size={big ? "md" : "sm"}>
        {busy === `d${f.id}` ? <Spinner size={13} /> : "Download"}
      </Button>
      {canSend && (
        <Button onClick={() => send(f)} disabled={!!busy} title={`Send this PDF to ${sendLabel} now`} size={big ? "md" : "sm"}>
          {busy === `s${f.id}` ? <Spinner size={13} /> : `📨 Send to ${sendLabel}`}
        </Button>
      )}
    </div>
  );

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 8, height: "100%", boxSizing: "border-box" }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: C.brand }}>Latest labels</span>
      <Row f={latest} big />
      {error && <span style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{error}</span>}
      {sent && <span style={{ fontSize: 13, color: C.good, fontWeight: 600 }}>{sent}</span>}
      {older.length > 0 && (
        <>
          <Button onClick={() => setShowAll((v) => !v)} size="sm" style={{ alignSelf: "flex-start" }}>
            {showAll ? "Hide earlier" : `Earlier labels (${older.length})`}
          </Button>
          {showAll && older.map((f) => <Row key={f.id} f={f} />)}
        </>
      )}
      {platform === "meesho" && <LabelLog refreshKey={latest.id} />}
      {itemsOf && <LabelItems file={itemsOf} onClose={() => setItemsOf(null)} />}
    </Card>
  );
}

// ── The labels log ──────────────────────────────────────────────────────────

const LOG_STATE = {
  in_labels: { label: "In Labels", tone: "good" },
  waiting: { label: "Comes with the next labels", tone: "warn" },
  missing: { label: "Some not in Labels", tone: "bad" },
  not_made: { label: "Not made", tone: "neutral" },
  running: { label: "Making…", tone: "info" },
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
    <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: `1px solid ${C.sunken}`, paddingTop: 8 }}>
      {(t.waiting > 0 || t.lost > 0 || t.missing > 0) && (
        <span role="status" style={{ fontSize: 13, fontWeight: 600, color: t.lost || t.missing ? C.bad : C.warn }}>
          {t.waiting > 0 && `⟳ ${t.waiting} label${t.waiting === 1 ? "" : "s"} made on Meesho not in Labels yet — they come with the next labels. `}
          {t.lost > 0 && `⚠ ${t.lost} label${t.lost === 1 ? "" : "s"} couldn't be downloaded from Meesho — download them on the Meesho panel. `}
          {t.missing > 0 && `⚠ ${t.missing} label${t.missing === 1 ? "" : "s"} printed but not in Labels — see the log.`}
        </span>
      )}
      {gone.length > 0 && (
        <span role="status" style={{ fontSize: 13, fontWeight: 600, color: C.bad }}>
          {gone.length} order{gone.length === 1 ? "" : "s"} Meesho shows with the label made {gone.length === 1 ? "isn't" : "aren't"} in Labels:{" "}
          <span style={{ fontFamily: MONO, fontWeight: 500 }}>{gone.slice(0, 6).map((g) => g.sub_order_no).join(", ")}{gone.length > 6 ? " …" : ""}</span>
        </span>
      )}
      <Button onClick={() => setOpen((v) => !v)} size="sm" style={{ alignSelf: "flex-start" }}>
        {open ? "Hide labels log" : `Labels log (${d.runs.length})`}{!open && problems === 0 && d.runs.length > 0 ? " · all in Labels ✓" : ""}
      </Button>
      {open && (
        <div style={{ maxHeight: 380, overflowY: "auto", display: "flex", flexDirection: "column" }}>
          {d.runs.map((r) => {
            const st = LOG_STATE[r.state] || { label: r.state, tone: "neutral" };
            return (
              <div key={r.id} style={{ borderTop: `1px solid ${C.sunken}`, padding: "7px 2px", display: "flex", flexDirection: "column", gap: 3, fontSize: 13 }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <b style={{ color: C.ink }}>{r.business}</b>
                  <span style={{ color: C.muted }}>{when(r.at)}</span>
                  <span style={{ marginLeft: "auto", fontWeight: 600, color: C.ink, whiteSpace: "nowrap" }}>
                    {r.made != null ? `${r.made} of ${r.asked ?? r.made}` : `${r.asked ?? 0}`} label{(r.made ?? r.asked) === 1 ? "" : "s"}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  {r.recovered && <span style={{ color: C.muted }}>Meesho finished it late</span>}
                </div>
                {r.state === "not_made" && r.message && <span style={{ color: C.muted }}>{r.message}</span>}
                {r.keep_error && r.state !== "in_labels" && <span style={{ color: C.muted }}>{r.keep_error}</span>}
                {r.missing.length > 0 && <span style={{ color: C.bad, wordBreak: "break-all" }}>{r.missing.join(", ")}</span>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── What's on a labels PDF ──────────────────────────────────────────────────

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function Thumb({ url, fallback, size = 44 }) {
  const [src, setSrc] = useState(url || fallback || "");
  useEffect(() => { setSrc(url || fallback || ""); }, [url, fallback]);
  if (!src) return <span style={{ width: size, height: size, borderRadius: R.md, background: C.sunken, flexShrink: 0, display: "inline-block" }} />;
  return <img src={src} alt="" loading="lazy" onError={() => setSrc(src === url && fallback ? fallback : "")}
    style={{ width: size, height: size, borderRadius: R.md, objectFit: "cover", flexShrink: 0, background: C.sunken }} />;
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
  useEffect(() => {
    if (inline || !onClose) return undefined;
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, inline]);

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
  const title = `Labels ${new Date(file.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })}`;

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

  const pill = (on) => ({ border: `1px solid ${on ? C.brand : C.line}`, background: on ? C.brandSoft : C.surface, color: on ? C.brand : C.ink2,
    borderRadius: R.full, padding: "6px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer", minHeight: 36 });

  // A pop-up from Latest labels, or part of the Labels Downloaded page.
  const wrap = (content) => (inline ? content : (
    <div role="dialog" aria-modal="true" aria-label={`${title} — items`} onClick={onClose}
      style={{ position: "fixed", inset: 0, zIndex: 3500, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: 12 }}>
      {content}
    </div>
  ));
  return wrap(
      <div onClick={(e) => e.stopPropagation()} style={{ ...(inline ? {} : S.card), width: "100%", maxWidth: inline ? "none" : 1000,
        maxHeight: inline ? "75vh" : "94dvh", display: "flex", flexDirection: "column",
        padding: 0, overflow: "hidden", borderTop: inline ? `1px solid ${C.sunken}` : `5px solid ${C.brand}` }}>
        <div style={{ padding: "12px 14px", borderBottom: `1px solid ${C.sunken}`, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <div style={{ fontSize: 16, fontWeight: 700, color: C.ink }}>{title}</div>
              <div style={{ fontSize: 13, color: C.muted }}>
                {(file.businesses || []).join(", ")}{data ? ` · ${data.summary.orders} orders · ${data.summary.pieces} pieces · ${data.summary.skus} SKUs · ${data.summary.packed} packed` : ""}
              </div>
            </div>
            <Button icon="printer" onClick={print} disabled={!data} size="sm">Print</Button>
            <Button icon="download" onClick={csv} disabled={!data} size="sm">CSV</Button>
            {onClose && <Button onClick={onClose} aria-label="Close" size="sm" style={{ minWidth: 36 }}>✕</Button>}
          </div>
          {data && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <button onClick={() => setView("parents")} style={pill(view === "parents")}>By parent ({parents.length})</button>
              <button onClick={() => setView("skus")} style={pill(view === "skus")}>By SKU ({skus.length})</button>
              <button onClick={() => setView("orders")} style={pill(view === "orders")}>Every order ({orders.length})</button>
              <Select value={courier} onChange={(e) => setCourier(e.target.value)} aria-label="Courier" style={{ minHeight: 36 }}>
                <option value="">All couriers</option>
                {couriers.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
              <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13, fontWeight: 600 }}>
                <input type="checkbox" checked={left} onChange={(e) => setLeft(e.target.checked)} /> Left to pack only
              </label>
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search SKU, sub-order, AWB…" aria-label="Search"
 style={{ flex: 1, minWidth: 160 }} />
            </div>
          )}
        </div>
        <div style={{ overflowY: "auto", flex: 1 }}>
          {err ? <div style={{ padding: 20, color: C.bad, fontWeight: 600 }}>{err}</div>
            : !data ? <Loading />
              : data.orders.length === 0 ? <div style={{ padding: 20, color: C.muted }}>No orders could be read off these labels.</div>
                : view === "parents" ? parents.map((g) => {
                  const done = g.packed_qty >= g.qty;
                  return (
                    <div key={`${g.parent ? "p" : "s"}|${g.name}`} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderBottom: `1px solid ${C.sunken}`,
                      background: done ? C.goodSoft : C.surface, flexWrap: "wrap" }}>
                      <Thumb url={g.image_url} fallback={g.image_fallback_url} />
                      <div style={{ flex: 1, minWidth: 160 }}>
                        <div style={{ fontWeight: 600, fontSize: 14, color: C.ink, wordBreak: "break-all" }}>{g.name}
                          {!g.parent && <span style={{ marginLeft: 6 }}><Badge tone="warn">No parent</Badge></span>}</div>
                        <div style={{ fontSize: 12, color: C.muted, wordBreak: "break-word" }}>
                          {g.orders} order{g.orders === 1 ? "" : "s"}{g.parent ? ` · ${Object.entries(g.skus).map(([k, n]) => `${k} ×${n}`).join(", ")}` : ""}
                          {" · "}{Object.entries(g.couriers).map(([c, n]) => `${c} ${n}`).join(", ")}</div>
                        {!g.parent && Object.entries(g.businesses).filter(([id]) => canLink.has(Number(id))).length > 0 && (
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                            {Object.entries(g.businesses).filter(([id]) => canLink.has(Number(id))).map(([id, name]) => (
                              <span key={id} style={{ display: "inline-flex", gap: 4, alignItems: "center", fontSize: 12, color: C.muted }}>
                                <ParentLinkButton compact businessId={Number(id)} businessName={name} sku={g.name} onLinked={() => setReload((n) => n + 1)} />
                                {Object.keys(g.businesses).length > 1 ? name : ""}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 24, color: C.ink, lineHeight: 1 }}>×{g.qty}</div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: done ? C.good : g.packed_qty ? C.brand : C.faint }}>
                          {done ? "✓ packed" : g.packed_qty ? `${g.packed_qty} packed` : "to pack"}</div>
                      </div>
                    </div>
                  );
                })
                : view === "skus" ? skus.map((g) => {
                  const done = g.packed_qty >= g.qty;
                  return (
                    <div key={`${g.sku}|${g.size}`} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderBottom: `1px solid ${C.sunken}`,
                      background: done ? C.goodSoft : C.surface }}>
                      <Thumb url={g.image_url} fallback={g.image_fallback_url} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: C.ink, wordBreak: "break-all" }}>{g.sku || "—"}
                          {g.size && <span style={{ fontWeight: 600, fontSize: 12, color: C.muted }}> · {g.size}</span>}</div>
                        <div style={{ fontSize: 12, color: C.muted }}>{g.orders} order{g.orders === 1 ? "" : "s"} · {Object.entries(g.couriers).map(([c, n]) => `${c} ${n}`).join(", ")}</div>
                      </div>
                      <div style={{ textAlign: "right", flexShrink: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 24, color: C.ink, lineHeight: 1 }}>×{g.qty}</div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: done ? C.good : g.packed_qty ? C.brand : C.faint }}>
                          {done ? "✓ packed" : g.packed_qty ? `${g.packed_qty} packed` : "to pack"}</div>
                      </div>
                    </div>
                  );
                }) : orders.map((o, i) => (
                  <div key={o.order_id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderBottom: `1px solid ${C.sunken}`,
                    background: o.packed ? C.goodSoft : C.surface }}>
                    <span style={{ width: 26, fontSize: 12, color: C.faint, textAlign: "right", flexShrink: 0 }}>{i + 1}</span>
                    <Thumb url={o.image_url} fallback={o.image_fallback_url} size={40} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-all" }}>{o.sku || "—"}
                        {o.size && <span style={{ fontWeight: 600, fontSize: 12, color: C.muted }}> · {o.size}</span>}
                        {o.qty > 1 && <span style={{ marginLeft: 6, color: C.onBrand, background: C.bad, borderRadius: R.sm, padding: "0 6px" }}>×{o.qty}</span>}</div>
                      <div style={{ fontSize: 12, color: C.muted, wordBreak: "break-all" }}>{[o.courier, o.awb, o.order_id, o.business_name].filter(Boolean).join(" · ")}</div>
                    </div>
                    <Badge tone={o.packed ? "good" : "neutral"}>{o.packed ? "Packed" : "To pack"}</Badge>
                  </div>
                ))}
          {data?.summary.not_found > 0 && <div style={{ padding: "8px 14px", fontSize: 12, color: C.muted }}>{data.summary.not_found} label(s) on the PDF aren't in the labels table.</div>}
        </div>
      </div>
  );
}
