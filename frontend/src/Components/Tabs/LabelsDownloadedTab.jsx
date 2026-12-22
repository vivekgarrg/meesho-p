import React, { useState, useEffect, useCallback } from "react";
import { Badge, Button, C, Card, Icon, Loading, R, Spinner, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { LabelItems, fetchPdf } from "./MeeshoAutomation";

/*
 * Labels Downloaded — every labels PDF made (each automatic run, and each
 * Generate on Meesho Orders), newest first, with what's on it: the pick list
 * by SKU, or every order, packed vs left, by courier. The newest is open.
 *
 * For the packing desk: anyone with Order Scan sees it, without needing the
 * rest of Meesho.
 */

const when = (iso) => new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" });

export function LabelsDownloadedTab() {
  const isMobile = useIsMobile();
  const [files, setFiles] = useState(null);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(null);         // the file whose items are shown
  const [busy, setBusy] = useState(null);
  const [meta, setMeta] = useState({ channels: [], admin: false });
  const [note, setNote] = useState(null);
  const [platform, setPlatform] = useState("");      // "" both, or one marketplace's

  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/label-files/?limit=30${platform ? `&platform=${platform}` : ""}`).catch(() => null);
    if (!res) { setErr("Couldn't reach the server."); return; }
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d.error || d.detail || "Couldn't read the labels."); return; }
    setErr(null);
    setFiles(d.files || []);
    setMeta({ channels: d.send_channels || [], admin: !!d.is_admin });
    setOpen((o) => o ?? (d.files?.[0]?.id || null));
  }, [platform]);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  const pdf = async (f, download) => {
    setBusy(`${download ? "d" : "p"}${f.id}`);
    try {
      const url = await fetchPdf(f, download);
      if (download) {
        const a = document.createElement("a");
        a.href = url; a.download = f.file_name;
        document.body.appendChild(a); a.click(); a.remove();
      } else {
        window.open(url, "_blank");
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { setErr(e.message); }
    finally { setBusy(null); }
  };

  // Send now — the PDF and its list of items, or only the list (to check it).
  const send = async (f, what) => {
    setBusy(`s${what}${f.id}`); setNote(null);
    try {
      const res = await fetch(`${API}/meesho-orders/label-files/${f.id}/send/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ what }) });
      const d = await res.json().catch(() => ({}));
      const how = Object.entries(d.sent || {}).map(([k, v]) => `${k}: ${v}`).join(", ");
      setNote(res.ok ? { ok: true, text: `Sent ${what === "items" ? "the list of items" : "the PDF and its list of items"} — ${how}` }
        : { ok: false, text: d.error || how || "Couldn't send it." });
    } catch { setNote({ ok: false, text: "Network error." }); }
    finally { setBusy(null); }
  };
  const canSend = meta.admin && meta.channels.length > 0;
  const where = meta.channels.includes("telegram") ? "Telegram" : meta.channels.map((c) => c[0].toUpperCase() + c.slice(1)).join(" / ");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 1100 }}>
      <div>
        <h1 style={{ fontSize: 24, fontWeight: 700, color: C.ink, margin: 0 }}>Labels downloaded</h1>
        <p style={{ fontSize: 13, color: C.muted, margin: "4px 0 0" }}>
          Every labels PDF made — Meesho's and Flipkart's, each automatic run and each Generate — with what's on it, to pack from
          and to print again. Newest first.
        </p>
      </div>
      <div role="tablist" aria-label="Marketplace" style={{ display: "flex", gap: 4, padding: 3, borderRadius: R.md, background: C.sunken, alignSelf: "flex-start" }}>
        {[["", "All"], ["meesho", "Meesho"], ["flipkart", "Flipkart"]].map(([k, l]) => (
          <button key={k || "all"} role="tab" aria-selected={platform === k} onClick={() => { setPlatform(k); setFiles(null); }}
            style={{ border: "none", borderRadius: R.md, padding: "6px 14px", fontSize: 13, fontWeight: 600, cursor: "pointer",
              background: platform === k ? (k === "flipkart" ? C.flipkart : k === "meesho" ? C.meesho : C.surface) : "transparent",
              color: platform === k ? (k ? C.onBrand : C.ink) : C.muted }}>{l}</button>
        ))}
      </div>
      {err && <div role="alert" style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{err}</div>}
      {note && <div role="status" style={{ color: note.ok ? C.good : C.bad, fontWeight: 600, fontSize: 13 }}>{note.ok ? "" : ""}{note.text}</div>}
      {meta.admin && !meta.channels.length && files?.length > 0 && (
        <div style={{ fontSize: 13, color: C.muted }}>To send these to Telegram, add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to the server's .env.</div>
      )}
      {!files ? <Loading />
        : files.length === 0 ? (
          <Card style={{ color: C.muted, fontSize: 13 }}>
            No labels yet. They appear here after each automatic label run (set the times under Meesho → Settings) or a Generate on Meesho Orders → Ready to ship.
          </Card>
        ) : files.map((f, i) => {
          const isOpen = open === f.id;
          return (
            <Card key={f.id} pad={false}>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: isMobile ? "10px 12px" : "12px 16px" }}>
                <button onClick={() => setOpen(isOpen ? null : f.id)} aria-expanded={isOpen}
                  style={{ flex: 1, minWidth: 200, textAlign: "left", background: "none", border: "none", padding: 0, cursor: "pointer" }}>
                  <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>
                    {<Icon name={isOpen ? "down" : "right"} size={16} />} {f.labels} label{f.labels === 1 ? "" : "s"} · {when(f.created_at)}{" "}
                    <Badge tone={f.platform === "flipkart" ? "flipkart" : "meesho"}>{f.platform === "flipkart" ? "Flipkart" : "Meesho"}</Badge>{" "}
                    <Badge tone={f.trigger === "AUTO" ? "info" : "neutral"}>{f.trigger === "AUTO" ? "Automatic" : f.platform === "flipkart" ? "Run by hand" : "Generated"}</Badge>
                    {i === 0 && <> <Badge tone="warn">Latest</Badge></>}
                  </div>
                  <div style={{ fontSize: 13, color: C.muted, marginTop: 2 }}>
                    {f.businesses.join(", ")}{f.sorted ? " · sorted by parent SKU" : ""}{f.pages ? ` · ${f.pages} pages` : ""}
                  </div>
                </button>
                <Button icon="printer" onClick={() => pdf(f, false)} disabled={!!busy} size="sm">
                  {busy === `p${f.id}` ? <Spinner size={13} /> : "Open PDF"}</Button>
                <Button icon="download" onClick={() => pdf(f, true)} disabled={!!busy} size="sm">
                  {busy === `d${f.id}` ? <Spinner size={13} /> : "Download"}</Button>
                {!isOpen && <Button icon="copy" onClick={() => setOpen(f.id)} variant="soft" size="sm">Items</Button>}
                {canSend && (
                  <>
                    <Button onClick={() => send(f, "both")} disabled={!!busy} title={`The PDF, then its list of items, to ${where}`} size="sm">
                      {busy === `sboth${f.id}` ? <Spinner size={13} /> : `📨 PDF + items to ${where}`}</Button>
                    <Button onClick={() => send(f, "items")} disabled={!!busy} title={`Only the list of items, to ${where}`} size="sm">
                      {busy === `sitems${f.id}` ? <Spinner size={13} /> : `📋 Items only to ${where}`}</Button>
                  </>
                )}
              </div>
              {isOpen && <LabelItems file={f} inline />}
            </Card>
          );
        })}
    </div>
  );
}
