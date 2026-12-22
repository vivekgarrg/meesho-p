import React, { useState, useEffect, useCallback } from "react";
import { Alert, Badge, Button, Card, EmptyState, ErrorState, Icon, Loading, PageHeader, Segmented, Stack } from "../../ui";
import { API } from "../../lib/apiBase";
import { LabelFileRow, LabelItems, fetchPdf } from "./MeeshoAutomation";

/*
 * Labels Downloaded — every labels PDF made (each automatic run, and each
 * Generate on Meesho Orders), newest first, with what's on it: the pick list
 * by SKU, or every order, packed vs left, by courier. The newest is open.
 *
 * For the packing desk: anyone with Order Scan sees it, without needing the
 * rest of Meesho.
 */

export function LabelsDownloadedTab() {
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
      setNote(res.ok ? { ok: true, text: `Sent ${what === "items" ? "the list of items" : "the PDF and its list of items"}: ${how}` }
        : { ok: false, text: d.error || how || "Couldn't send it." });
    } catch { setNote({ ok: false, text: "Network error." }); }
    finally { setBusy(null); }
  };
  const canSend = meta.admin && meta.channels.length > 0;
  const where = meta.channels.includes("telegram") ? "Telegram" : meta.channels.map((c) => c[0].toUpperCase() + c.slice(1)).join(" / ");

  const wait = !!busy;
  return (
    <Stack>
      <PageHeader title="Labels downloaded" desc="Every labels PDF made, from an automatic run or Generate, newest first: what's on it, to pack from and print again."
        actions={<Segmented label="Marketplace" value={platform} onChange={(p) => { setPlatform(p); setFiles(null); }}
          options={[{ value: "", label: "All" }, { value: "meesho", label: "Meesho", tone: "meesho" }, { value: "flipkart", label: "Flipkart", tone: "flipkart" }]} />} />
      {err && files && <Alert tone="bad" onClose={() => setErr(null)}>{err}</Alert>}
      {note && <Alert tone={note.ok ? "good" : "bad"} onClose={() => setNote(null)}>{note.text}</Alert>}
      {meta.admin && !meta.channels.length && files?.length > 0 && <Alert tone="info" compact>To send these to Telegram, add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to the server's .env.</Alert>}
      <Card pad={false}>
        {!files ? (err ? <ErrorState message={err} onRetry={load} /> : <Loading />) : files.length === 0 ? (
          <EmptyState icon="printer" title="No labels yet">They appear here after each automatic labels run, or a Generate on Meesho orders under Ready to ship. Label times are set in Meesho's settings.</EmptyState>
        ) : files.map((f, i) => {
          const isOpen = open === f.id;
          return (
            <section key={f.id} className={`ui-fold${isOpen ? " is-open" : ""}`}>
              <LabelFileRow f={f} onClick={() => setOpen(isOpen ? null : f.id)} lead={<Icon name={isOpen ? "down" : "right"} />}
                badges={<><Badge tone={f.platform === "flipkart" ? "flipkart" : "meesho"}>{f.platform === "flipkart" ? "Flipkart" : "Meesho"}</Badge>{i === 0 && <Badge tone="brand">Latest</Badge>}</>}
                actions={(
                  <>
                    <Button icon="printer" size="sm" onClick={() => pdf(f, false)} disabled={wait} loading={busy === `p${f.id}`}>Open PDF</Button>
                    <Button icon="download" size="sm" onClick={() => pdf(f, true)} disabled={wait} loading={busy === `d${f.id}`}>Download</Button>
                    {canSend && (
                      <>
                        <Button icon="send" size="sm" onClick={() => send(f, "both")} disabled={wait} loading={busy === `sboth${f.id}`} title={`The PDF, then its list of items, to ${where}`}>Send to {where}</Button>
                        <Button size="sm" variant="quiet" onClick={() => send(f, "items")} disabled={wait} loading={busy === `sitems${f.id}`} title={`Only the list of items, to ${where}`}>Send items only</Button>
                      </>
                    )}
                  </>
                )} />
              {isOpen && <LabelItems file={f} inline />}
            </section>
          );
        })}
      </Card>
    </Stack>
  );
}
