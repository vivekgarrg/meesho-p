/**
 * Meesho catalog upload, shared by the Quadrant Cropper and Bulk Listing:
 *   MeeshoCategoryDialog — the Meesho category the cropped photos are listed in (Meesho's own list, read
 *                          on the catalog account), then the photos go to Meesho for its prefilled sheet.
 *   SubmitToMeesho       — a generated sheet sent to every business (or the ones ticked), each on its own
 *                          Meesho, what Meesho says of it after, and the sheet to download.
 *   allTargets, confirmListing, sendSheet, saveBlob — the same steps for Bulk Listing's own buttons.
 */
import React, { useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Card, Checkbox, Columns, List, ListRow, Loading, Modal, SearchInput, SectionTitle, Stack, StatusDot, confirm,
} from "../../ui";
import { API } from "../../lib/apiBase";

export function MeeshoCategoryDialog({ photos, onCancel, onConfirm, busy, error }) {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(null);

  const load = (method = "GET") =>
    fetch(`${API}/meesho-catalog/categories/`, { method })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
        setData(d);
        setLoadError("");
        return d;
      })
      .catch((e) => setLoadError(e.message));

  useEffect(() => { load(); }, []);
  // Meesho's list is being read on the worker: look again until it's there.
  useEffect(() => {
    if (!data?.refreshing || data.categories?.length) return undefined;
    const t = setTimeout(load, 3000);
    return () => clearTimeout(t);
  }, [data]);

  const shown = useMemo(() => {
    const all = data?.categories || [];
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return all.filter((c) => words.every((w) => c.path.toLowerCase().includes(w))).slice(0, 60);
  }, [data, q]);

  const list = (rows) => <div className="ui-frame"><List maxHeight={300}>{rows.map((c) => <ListRow key={c.id} title={c.name} sub={c.path} active={picked?.id === c.id} onClick={() => setPicked(c)} />)}</List></div>;
  return (
    <Modal open onClose={onCancel} busy={busy} title="Which Meesho category?"
      desc={<>The {photos === 1 ? "photo goes" : `${photos} photos go`} to Meesho's bulk catalog upload{data?.account ? <> on <b>{data.account}</b>'s account</> : null}. Meesho makes its sheet with one listing for each photo, and it opens in Bulk listing to fill in.</>}
      footer={(
        <>
          {picked && <span className="ui-small" style={{ flex: 1, minWidth: 0 }}>{picked.path}</span>}
          <Button onClick={onCancel} disabled={busy}>Not now</Button>
          <Button variant="primary" onClick={() => picked && onConfirm(picked)} disabled={!picked} loading={busy}>Upload photos to Meesho</Button>
        </>
      )}>
      <Stack gap={12}>
        <SearchInput autoFocus value={q} onChange={setQ} placeholder="Search, e.g. bottle, puja thali, kurti" />
        {loadError && <Alert tone="bad">{loadError}</Alert>}
        {!loadError && !data && <Loading>Reading Meesho's categories</Loading>}
        {data && !data.categories?.length && (data.refreshing ? <Loading>Reading Meesho's categories. This takes a few seconds.</Loading>
          : <Alert tone="bad" actions={<Button size="sm" onClick={() => load("POST")}>Read again</Button>}>Meesho's categories couldn't be read{data.error ? `: ${data.error}` : ""}.</Alert>)}
        {shown === null && data?.yours?.length > 0 && <div><SectionTitle small>Categories you list in</SectionTitle><div style={{ marginTop: 8 }}>{list(data.yours)}</div></div>}
        {shown === null && data?.categories?.length > 0 && !data?.yours?.length && <p className="ui-small ui-muted">Type to find the category.</p>}
        {shown !== null && (shown.length ? list(shown) : <p className="ui-small ui-muted">No category matches “{q}”.</p>)}
        {error && <Alert tone="bad">{error}</Alert>}
      </Stack>
    </Modal>
  );
}

/** Every business with Meesho, as {ready: logged in, out: not}. */
export async function allTargets() {
  const r = await fetch(`${API}/meesho-catalog/targets/`);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  const all = d.results || [];
  return { all, ready: all.filter((t) => t.connected), out: all.filter((t) => !t.connected) };
}

/** Listing on Meesho is public, so it's always asked first, naming each business. Callers must await the answer. */
export function confirmListing(targets, listings, categoryLabel, out = []) {
  return confirm({
    title: `List ${listings} ${listings === 1 ? "listing" : "listings"} on Meesho for ${targets.length} ${targets.length === 1 ? "business" : "businesses"}?`,
    body: <>{categoryLabel ? `In ${categoryLabel}, for ` : "For "}<b>{targets.map((t) => t.business).join(", ")}</b>.{out.length > 0 && <><br /><br />Not sent to {out.map((t) => t.business).join(", ")}, which {out.length === 1 ? "isn't" : "aren't"} logged in to Meesho.</>}</>,
    action: "List on Meesho",
  });
}

export async function sendSheet(batchId, accountIds, sscatId) {
  const r = await fetch(`${API}/meesho-catalog/submit/`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ batch_id: batchId, account_ids: accountIds, ...(sscatId ? { sscat_id: sscatId } : {}) }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

export function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** A file of ours fetched (with the login) and saved under the name the server gives it. */
export async function downloadFrom(path, fallbackName) {
  const r = await fetch(`${API}${path}`);
  if (!r.ok) throw new Error(`Couldn't download the sheet (HTTP ${r.status})`);
  const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || fallbackName;
  saveBlob(await r.blob(), name);
}

const SENT = { QUEUED: ["neutral", "Waiting"], UPLOADING: ["info", "Sending"], UPLOADED: ["good", "Uploaded"], FAILED: ["bad", "Failed"] };

export function SubmitToMeesho({ batchId, sscatId, categoryLabel, listings, canSubmit = true }) {
  const [targets, setTargets] = useState([]);
  const [ticked, setTicked] = useState(new Set());
  const [subs, setSubs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [err, setErr] = useState("");

  const loadSubs = () => fetch(`${API}/meesho-catalog/submit/?batch_id=${batchId}`)
    .then((r) => r.json()).then((d) => setSubs(d.results || [])).catch(() => {});

  useEffect(() => {
    allTargets().then((t) => setTargets(t.all)).catch(() => {});
    loadSubs();
  }, [batchId]);
  // Meesho's check of a sheet takes a while — keep the statuses current while any is still going.
  useEffect(() => {
    const going = subs.some((s) => s.status === "QUEUED" || s.status === "UPLOADING"
      || (s.status === "UPLOADED" && !/pass|live|success|complete|done|fail|reject|error/i.test(s.meesho_status || "")));
    if (!going) return undefined;
    const sending = subs.some((s) => s.status === "QUEUED" || s.status === "UPLOADING");
    const t = setTimeout(loadSubs, sending ? 2500 : 10000);
    return () => clearTimeout(t);
  }, [subs]);

  const sentTo = new Set(subs.filter((s) => s.status !== "FAILED").map((s) => s.business_id));
  const toggle = (id) => setTicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  // Every business logged in to Meesho this sheet hasn't gone to yet.
  const left = targets.filter((t) => t.connected && !sentTo.has(t.business_id));

  const submit = async (chosen, out = []) => {
    if (!chosen.length || !(await confirmListing(chosen, listings, categoryLabel, out))) return;
    setBusy(true);
    setErr("");
    try {
      await sendSheet(batchId, chosen.map((t) => t.account_id), sscatId);
      setTicked(new Set());
      loadSubs();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    setDownloading(true);
    setErr("");
    try {
      await downloadFrom(`/bulk-listing/batches/${batchId}/download/`, "bulk-listing.xlsx");
    } catch (e) {
      setErr(e.message);
    } finally {
      setDownloading(false);
    }
  };
  return (
    <Card title="Submit to Meesho" desc={`${canSubmit ? "Upload it to every business at once, or tick some." : "An admin can list this sheet."} Each gets it on its own Meesho account${categoryLabel ? `, in ${categoryLabel}` : ""}.`}
      actions={(
        <>
          <Button size="sm" icon="download" onClick={download} loading={downloading}>Download sheet</Button>
          {canSubmit && left.length > 0 && <Button size="sm" variant="primary" icon="upload" onClick={() => submit(left, targets.filter((t) => !t.connected && !sentTo.has(t.business_id)))} loading={busy}>{`Upload to all ${left.length} ${left.length === 1 ? "business" : "businesses"}`}</Button>}
        </>
      )}>
      <Stack gap={14}>
        {targets.length ? (
          <div className="ui-actions" style={{ gap: "8px 20px" }}>
            {targets.map((t) => {
              const done = sentTo.has(t.business_id);
              return <Checkbox key={t.account_id} disabled={!canSubmit || done || !t.connected} checked={ticked.has(t.account_id)} onChange={() => toggle(t.account_id)} label={`${t.business}${done ? " (sent)" : t.connected ? "" : " (not logged in to Meesho)"}`} />;
            })}
            {canSubmit && ticked.size > 0 && <Button size="sm" onClick={() => submit(targets.filter((t) => ticked.has(t.account_id)))} loading={busy}>{`Upload to the ${ticked.size} ticked`}</Button>}
          </div>
        ) : <p className="ui-small ui-muted">No business has Meesho connected.</p>}
        {err && <Alert tone="bad">{err}</Alert>}
        {subs.length > 0 && (
          <div className="ui-frame">
            <Columns rows={subs} rowKey={(x) => x.id} minWidth={300} cols={[
              { label: "Business", strong: true, nowrap: true, render: (x) => x.business },
              { label: "Upload", nowrap: true, render: (x) => { const [tone, label] = SENT[x.status] || ["neutral", "Waiting"]; return <StatusDot tone={tone}>{label}</StatusDot>; } },
              { label: "What Meesho says", render: (x) => x.meesho_status || x.message },
            ]} />
          </div>
        )}
      </Stack>
    </Card>
  );
}
