import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, C, Card, Count, EmptyState, ErrorState, List, ListRow, PageSkeleton, Segmented, Stack, Stat, StatGrid, Toolbar, at,
  num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";

/*
 * Overview → Flipkart → Labels: every Flipkart labels run — automatic, by hand,
 * reprints — with how it went and its PDF to print or download again, the
 * totals, and a Reprint for orders whose labels are printed and waiting RTD.
 * Server: flipkart_auto.label_runs_view / reprint_view.
 */

const STATUS = {
  OK: { label: "Printed", tone: "good" },
  PARTIAL: { label: "Partly printed", tone: "warn" },
  EMPTY: { label: "Nothing to print", tone: "neutral" },
  FAILED: { label: "Failed", tone: "bad" },
};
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

  if (!d) return err ? <Card><ErrorState title="The labels history didn't load" message={err} onRetry={load} /></Card> : <PageSkeleton />;
  const t = d.totals, td = d.today;
  const what = (r) => (r.kind === "reprint" ? `${r.printed} reprinted` : r.kind === "rtd" ? `${r.rtd} marked ready to dispatch, packed at the scan desk`
    : `${r.accepted} accepted, ${r.printed} printed, ${r.rtd} marked ready`);

  return (
    <Stack>
      <Toolbar right={<Button to="/business-profile?section=flipkart&part=automation" icon="settings">Automation settings</Button>}>
        <Segmented label="Period" value={days} onChange={setDays} options={[7, 30, 90].map((n) => ({ value: n, label: `${n} days` }))} />
      </Toolbar>

      <StatGrid min={165}>
        <Stat label="Printed today" value={num(td.printed)} sub={`${td.runs} run${td.runs === 1 ? "" : "s"}`} />
        <Stat label="Marked ready today" value={num(td.rtd)} />
        <Stat label={`Printed in ${days} days`} value={num(t.printed)} sub={`${num(t.runs)} runs, ${num(t.accepted)} accepted`} />
        <Stat label={`Marked ready in ${days} days`} value={num(t.rtd)} />
        <Stat label="Labels not printed" value={num(t.not_printed)} tone={t.not_printed ? "bad" : undefined} sub={t.failed ? `${num(t.failed)} runs failed` : "No run failed"} />
      </StatGrid>

      {note && <Alert tone={note.ok ? "good" : "bad"} onClose={() => setNote(null)}>{note.text}</Alert>}
      {d.businesses.length > 0 && (
        <Card title="Print again" desc="Every label already printed and still waiting to be marked ready to dispatch. The PDF is kept below, and nothing is marked."
          actions={d.businesses.map((b) => (
            <Button key={b.business} icon="printer" onClick={() => reprint(b)} disabled={!b.connected || !!busy} title={b.connected ? undefined : "Not connected. Log in under Business Settings → Flipkart setup"} size="sm">
              {busy === `r${b.business}` ? "Reprinting…" : b.business_name}{b.connected ? "" : " (logged out)"}
            </Button>
          ))} />
      )}

      <Card pad={false} title={<>Labels history <Count>{num(d.runs.length)}</Count></>} desc={`Every run in the last ${days} days, with its PDF to print or download again.`}>
        {d.runs.length === 0 ? (
          <EmptyState icon="tag" title="No Flipkart labels yet">They run at the label times under Automation settings, or by Run now there.</EmptyState>
        ) : (
          <List>
            {d.runs.map((r) => {
              const st = STATUS[r.status] || STATUS.OK;
              const isOpen = open === r.id;
              return (
                <ListRow key={r.id} title={<>{at(r.started_at)} · {r.business_name} <Badge tone={st.tone}>{st.label}</Badge></>}
                  sub={<>{kindOf(r)}. {what(r)}{r.not_printed ? <span style={{ color: C.bad }}>, {r.not_printed} not printed</span> : null}</>}
                  actions={<>
                    {r.file && <Button icon="printer" onClick={() => print(r.file.id)} disabled={!!busy} size="sm">{busy === `p${r.file.id}` ? "Opening…" : "Print"}</Button>}
                    {r.file && <Button icon="download" onClick={() => download(r.file.id, r.file.name)} disabled={!!busy} size="sm">Download</Button>}
                    <Button variant="quiet" iconRight={isOpen ? "up" : "down"} onClick={() => setOpen(isOpen ? null : r.id)} aria-expanded={isOpen} size="sm">{isOpen ? "Less" : "Details"}</Button>
                  </>}>
                  {r.error && <div style={{ color: C.bad, fontSize: 13 }}>{r.error}</div>}
                  {isOpen && (
                    <ul className="ui-notes">
                      {(r.steps || []).map((s, i) => <li key={i}>{s}</li>)}
                      {r.file && <li>PDF: {r.file.labels} labels on {r.file.pages} pages{r.file.sorted ? ", sorted by parent SKU" : ", not sorted"}. Also under <Link to="/label-items">Labels downloaded</Link></li>}
                      <li>Took {r.finished_at ? Math.max(1, Math.round((new Date(r.finished_at) - new Date(r.started_at)) / 1000)) : "—"} seconds</li>
                    </ul>
                  )}
                </ListRow>
              );
            })}
          </List>
        )}
      </Card>
    </Stack>
  );
}
