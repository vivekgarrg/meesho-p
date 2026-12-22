import React, { useCallback, useEffect, useState } from "react";
import { Badge, Button, C, Card, R, Stat, StatGrid, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Overview → Flipkart → Labels: every Flipkart labels run — automatic, by hand,
 * reprints — with how it went and its PDF to print or download again, the
 * totals, and a Reprint for orders whose labels are printed and waiting RTD.
 * Server: flipkart_auto.label_runs_view / reprint_view.
 */

const BLUE = C.flipkart;
const STATUS = {
  OK: { label: "Printed", color: C.good, bg: C.goodSoft },
  PARTIAL: { label: "Partly printed", color: C.warn, bg: C.warnLine },
  EMPTY: { label: "Nothing to print", color: C.ink2, bg: C.sunken },
  FAILED: { label: "Failed", color: C.bad, bg: C.badSoft },
};
const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const kindOf = (r) => (r.kind === "reprint" ? "Reprint" : r.kind === "rtd" ? (r.trigger === "AUTO" ? "RTD on scan" : "RTD by hand")
  : r.trigger === "AUTO" ? "Automatic" : "Run by hand");

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/flipkart-seller/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

async function pdfUrl(fileId, download) {
  const res = await fetch(`${API}/meesho-orders/label-files/${fileId}/pdf/${download ? "?download=1" : ""}`);
  if (!res.ok) throw new Error("Couldn't open that labels file.");
  return URL.createObjectURL(await res.blob());
}

export function FlipkartLabelsDashboard() {
  const mobile = useIsMobile();
  const [days, setDays] = useState(30);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const [note, setNote] = useState(null);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    const r = await call(`label-runs/?days=${days}`);
    if (r.ok) { setD(r.data); setErr(null); } else setErr(r.data.error || "Couldn't read the labels history.");
  }, [days]);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  const print = async (id) => {
    setBusy(`p${id}`);
    try { window.open(await pdfUrl(id, false), "_blank"); } catch (e) { setNote({ ok: false, text: e.message }); }
    setBusy(null);
  };
  const download = async (id, name) => {
    setBusy(`d${id}`);
    try {
      const a = document.createElement("a");
      a.href = await pdfUrl(id, true); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { setNote({ ok: false, text: e.message }); }
    setBusy(null);
  };
  const reprint = async (b) => {
    setBusy(`r${b.business}`); setNote(null);
    const r = await call("auto/reprint/", "POST", { business: b.business });
    setBusy(null);
    const res = r.data.results?.[b.business_name];
    if (!r.ok && !res) setNote({ ok: false, text: r.data.error || "The reprint failed." });
    else if (res?.error) setNote({ ok: false, text: `${b.business_name}: ${res.error}` });
    else {
      setNote({ ok: true, text: `${b.business_name}: ${(res?.steps || []).join(" · ")}` });
      if (res?.file_id) print(res.file_id);
    }
    load();
  };

  if (!d) return err ? <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{err}</Card>
    : <div style={{ padding: 40, textAlign: "center", color: C.faint }}>Loading the labels history…</div>;
  const t = d.totals, td = d.today;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 260px", fontSize: 13, color: C.muted }}>
          Every Flipkart labels run — automatic, by hand, reprints — and its PDF, kept to print or download again.
        </div>
        <div role="tablist" aria-label="Period" style={{ display: "flex", gap: 3, padding: 3, borderRadius: R.md, background: C.sunken }}>
          {[7, 30, 90].map((n) => (
            <button key={n} role="tab" aria-selected={days === n} onClick={() => setDays(n)}
              style={{ border: "none", borderRadius: R.md, padding: "6px 12px", fontSize: 13, fontWeight: 600, cursor: "pointer",
                background: days === n ? BLUE : "transparent", color: days === n ? C.onBrand : C.ink2 }}>{n} days</button>
          ))}
        </div>
        <a href="/business-profile?section=flipkart&part=automation" style={{ fontSize: 13, fontWeight: 600, color: BLUE }}>Automation settings →</a>
      </div>

      <StatGrid>
        <Stat label="Printed today" value={td.printed} sub={`${td.runs} run${td.runs === 1 ? "" : "s"} today`} tone={BLUE} />
        <Stat label="Marked RTD today" value={td.rtd} tone="good" />
        <Stat label={`Printed · ${days} days`} value={t.printed} sub={`${t.runs} runs · ${t.accepted} accepted`} tone={BLUE} />
        <Stat label={`Marked RTD · ${days} days`} value={t.rtd} tone="good" />
        <Stat label="Not printed / failed" value={`${t.not_printed} · ${t.failed}`} sub="orders left · runs failed" tone={t.failed || t.not_printed ? "bad" : undefined} />
      </StatGrid>

      {d.businesses.length > 0 && (
        <Card style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: C.ink }}>Reprint</div>
          <div style={{ fontSize: 13, color: C.muted }}>
            The labels of every order already printed and waiting to be marked Ready to Dispatch, again — as Seller Hub's Reprint.
            The PDF is kept below. Nothing is marked RTD.
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {d.businesses.map((b) => (
              <Button key={b.business} onClick={() => reprint(b)} disabled={!b.connected || !!busy} title={b.connected ? "" : "Not connected — log in under Business Settings → Flipkart setup"}
 size="sm">
                {busy === `r${b.business}` ? "Reprinting…" : `🖨 Reprint · ${b.business_name}`}{b.connected ? "" : " (not connected)"}
              </Button>
            ))}
          </div>
        </Card>
      )}
      {note && <div role="status" style={{ fontSize: 13, fontWeight: 600, color: note.ok ? C.good : C.bad }}>{note.ok ? "" : ""}{note.text}</div>}

      <Card pad={false}>
        <div style={{ padding: "12px 14px", fontWeight: 700, fontSize: 14, color: C.ink, borderBottom: `1px solid ${C.sunken}` }}>
          Labels history · {d.runs.length} run{d.runs.length === 1 ? "" : "s"} in {days} days
        </div>
        {d.runs.length === 0 ? (
          <div style={{ padding: 22, fontSize: 13, color: C.muted }}>
            No Flipkart labels runs yet. They run at the label times under Automation settings, or by Run now / the one-order test there.
          </div>
        ) : d.runs.map((r) => {
          const st = STATUS[r.status] || STATUS.OK;
          const isOpen = open === r.id;
          return (
            <div key={r.id} style={{ borderTop: `1px solid ${C.sunken}`, padding: mobile ? "10px 12px" : "10px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ fontWeight: 700, fontSize: 13, color: C.ink, minWidth: 120 }}>{at(r.started_at)}</span>
                <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{r.business_name}</span>
                <Badge>{kindOf(r)}</Badge>
                <span style={{ fontSize: 12, fontWeight: 600, color: st.color, background: st.bg, borderRadius: R.full, padding: "2px 8px" }}>{st.label}</span>
                <span style={{ fontSize: 13, color: C.ink2, flex: "1 1 200px" }}>
                  {r.kind === "reprint" ? `${r.printed} reprinted` : r.kind === "rtd" ? `${r.rtd} marked RTD — packed at the scan desk`
                    : `${r.accepted} accepted · ${r.printed} printed · ${r.rtd} marked RTD`}
                  {r.not_printed ? <b style={{ color: C.bad }}> · {r.not_printed} not printed</b> : null}
                </span>
                {r.file && (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button icon="printer" onClick={() => print(r.file.id)} disabled={!!busy} variant="primary" size="sm">{busy === `p${r.file.id}` ? "Opening…" : "Print"}</Button>
                    <Button icon="download" onClick={() => download(r.file.id, r.file.name)} disabled={!!busy} size="sm">Download</Button>
                  </span>
                )}
                <button onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen}
                  style={{ border: "none", background: "none", color: BLUE, fontWeight: 600, fontSize: 12, cursor: "pointer", padding: 0 }}>{isOpen ? "Less" : "Details"}</button>
              </div>
              {r.error && <div style={{ fontSize: 13, color: C.bad }}>{r.error}</div>}
              {isOpen && (
                <div style={{ fontSize: 13, color: C.ink2, background: C.subtle, borderRadius: R.md, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 3 }}>
                  {(r.steps || []).map((s, i) => <div key={i}>• {s}</div>)}
                  {r.file && <div>PDF: {r.file.labels} labels · {r.file.pages} pages{r.file.sorted ? " · sorted by parent SKU" : " · not sorted"} — also under <a href="/label-items" style={{ color: BLUE }}>Labels Downloaded</a></div>}
                  <div>Took {r.finished_at ? Math.max(1, Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 1000)) : "—"} s</div>
                </div>
              )}
            </div>
          );
        })}
      </Card>
    </div>
  );
}
