/**
 * Meesho catalog upload, shared by the Quadrant Cropper and Bulk Listing:
 *   MeeshoCategoryDialog — the Meesho category the cropped photos are listed in (Meesho's own list, read
 *                          on the catalog account), then the photos go to Meesho for its prefilled sheet.
 *   SubmitToMeesho       — a generated sheet sent to every business (or the ones ticked), each on its own
 *                          Meesho, what Meesho says of it after, and the sheet to download.
 *   allTargets, confirmListing, sendSheet, saveBlob — the same steps for Bulk Listing's own buttons.
 */
import React, { useEffect, useMemo, useState } from "react";
import { API, C, S, btn } from "../../App";

const box = { position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 1000,
  display: "flex", alignItems: "center", justifyContent: "center", padding: 16 };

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

  const row = (c) => (
    <button key={c.id} onClick={() => setPicked(c)}
      style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 10px", border: "none",
        borderRadius: 8, cursor: "pointer", background: picked?.id === c.id ? "#FFF7ED" : "transparent",
        boxShadow: picked?.id === c.id ? `inset 0 0 0 2px ${C.orange}` : "none" }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: C.gray800 }}>{c.name}</div>
      <div style={{ fontSize: 11.5, color: C.gray500 }}>{c.path}</div>
    </button>
  );

  return (
    <div style={box} role="dialog" aria-modal="true" aria-label="Choose the Meesho category">
      <div style={{ ...S.card, width: "min(620px, 100%)", maxHeight: "90vh", display: "flex", flexDirection: "column", padding: 18 }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: C.gray800 }}>Which Meesho category?</div>
        <div style={{ fontSize: 12, color: C.gray500, marginTop: 3 }}>
          The {photos} photo{photos === 1 ? "" : "s"} go to Meesho's bulk catalog upload
          {data?.account ? <> on <b>{data.account}</b>'s account</> : null}, and Meesho makes its sheet for this
          category with them in it — one listing per photo. It opens in Bulk Listing to fill in.
        </div>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search — e.g. bottle, puja thali, kurti"
          style={{ ...S.inp, marginTop: 12 }} />
        <div style={{ overflowY: "auto", marginTop: 8, minHeight: 180, flex: 1 }}>
          {loadError && <div style={{ color: C.red, fontSize: 12.5, fontWeight: 700 }}>{loadError}</div>}
          {!loadError && !data && <div style={{ fontSize: 12.5, color: C.gray500 }}>Loading Meesho's categories…</div>}
          {data && !data.categories?.length && (
            <div style={{ fontSize: 12.5, color: C.gray500 }}>
              {data.refreshing ? "Reading Meesho's categories — a few seconds…"
                : `Meesho's categories couldn't be read${data.error ? ` — ${data.error}` : ""}. `}
              {!data.refreshing && <button onClick={() => load("POST")} style={btn("ghost", "sm")}>Read again</button>}
            </div>
          )}
          {shown === null && data?.yours?.length > 0 && (
            <>
              <div style={{ fontSize: 11, fontWeight: 800, color: C.gray400, textTransform: "uppercase", margin: "6px 10px" }}>
                Categories you list in
              </div>
              {data.yours.map(row)}
            </>
          )}
          {shown === null && data?.categories?.length > 0 && !data?.yours?.length && (
            <div style={{ fontSize: 12.5, color: C.gray500, padding: 10 }}>Type to find the category.</div>
          )}
          {shown !== null && (shown.length ? shown.map(row)
            : <div style={{ fontSize: 12.5, color: C.gray500, padding: 10 }}>No category matches “{q}”.</div>)}
        </div>
        {error && <div style={{ color: C.red, fontSize: 12.5, fontWeight: 700, marginTop: 8 }}>{error}</div>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12, alignItems: "center" }}>
          {picked && <div style={{ fontSize: 12, color: C.gray600, flex: 1 }}>→ <b>{picked.path}</b></div>}
          <button onClick={onCancel} style={btn("ghost", "sm")} disabled={busy}>Not now</button>
          <button onClick={() => picked && onConfirm(picked)} disabled={!picked || busy}
            style={{ ...btn("primary", "sm"), ...(!picked || busy ? { opacity: 0.5, cursor: "not-allowed" } : {}) }}>
            {busy ? "Sending…" : "Upload photos to Meesho"}
          </button>
        </div>
      </div>
    </div>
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

/** Listing on Meesho is public — always asked, naming each business. */
export function confirmListing(targets, listings, categoryLabel, out = []) {
  return window.confirm(`List ${listings} listing${listings === 1 ? "" : "s"} on Meesho${categoryLabel ? ` in ${categoryLabel}` : ""} for ${targets.length} business${targets.length === 1 ? "" : "es"}: ${targets.map((t) => t.business).join(", ")}?`
    + (out.length ? `\n\nNot sent to (Meesho not logged in): ${out.map((t) => t.business).join(", ")}` : ""));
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
  if (!r.ok) throw new Error(`couldn't download the sheet (HTTP ${r.status})`);
  const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || fallbackName;
  saveBlob(await r.blob(), name);
}

const TONE = { QUEUED: C.gray500, UPLOADING: C.amber, UPLOADED: C.green, FAILED: C.red };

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
    if (!chosen.length || !confirmListing(chosen, listings, categoryLabel, out)) return;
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
  const off = { opacity: 0.5, cursor: "not-allowed" };

  return (
    <div style={{ ...S.card, padding: 14, borderLeft: `4px solid ${C.orange}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, fontWeight: 800, color: C.gray800, marginRight: "auto" }}>Submit to Meesho</div>
        <button onClick={download} disabled={downloading} style={btn("secondary", "sm")}>
          {downloading ? "Downloading…" : "Download sheet"}
        </button>
        {canSubmit && left.length > 0 && (
          <button onClick={() => submit(left, targets.filter((t) => !t.connected && !sentTo.has(t.business_id)))} disabled={busy}
            style={{ ...btn("primary", "sm"), ...(busy ? off : {}) }}>
            {busy ? "Sending…" : `Upload to all ${left.length} business${left.length === 1 ? "" : "es"}`}
          </button>
        )}
      </div>
      <div style={{ fontSize: 12, color: C.gray500, marginTop: 2 }}>
        {canSubmit ? "Upload it to every business at once, or tick some" : "An admin can list this sheet"}{categoryLabel ? <> — <b>{categoryLabel}</b></> : null}. Each gets it on its own Meesho account.
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {targets.map((t) => {
          const done = sentTo.has(t.business_id);
          return (
            <label key={t.account_id} style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 10px",
              border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 12.5, fontWeight: 700,
              color: done || !t.connected ? C.gray400 : C.gray800, cursor: done || !t.connected ? "default" : "pointer" }}>
              <input type="checkbox" disabled={!canSubmit || done || !t.connected} checked={ticked.has(t.account_id)}
                onChange={() => toggle(t.account_id)} />
              {t.business}
              {done && <span style={{ fontWeight: 600 }}>· sent</span>}
              {!t.connected && <span style={{ fontWeight: 600 }}>· Meesho not logged in</span>}
            </label>
          );
        })}
        {!targets.length && <div style={{ fontSize: 12, color: C.gray500 }}>No business with Meesho connected.</div>}
      </div>
      {err && <div style={{ color: C.red, fontSize: 12.5, fontWeight: 700, marginTop: 8 }}>{err}</div>}
      {canSubmit && ticked.size > 0 && (
        <button onClick={() => submit(targets.filter((t) => ticked.has(t.account_id)))} disabled={busy}
          style={{ ...btn("secondary", "sm"), marginTop: 10, ...(busy ? off : {}) }}>
          {busy ? "Sending…" : `Upload to the ${ticked.size} ticked`}
        </button>
      )}
      {subs.length > 0 && (
        <div style={{ marginTop: 12, display: "grid", gap: 6 }}>
          {subs.map((s) => (
            <div key={s.id} style={{ display: "flex", gap: 8, alignItems: "baseline", fontSize: 12.5 }}>
              <span style={{ fontWeight: 800, color: C.gray800, minWidth: 110 }}>{s.business}</span>
              <span style={{ fontWeight: 800, color: TONE[s.status] || C.gray500 }}>
                {s.status === "UPLOADED" ? "✓ Uploaded" : s.status === "FAILED" ? "✕ Failed" : s.status === "UPLOADING" ? "Sending…" : "Waiting…"}
              </span>
              <span style={{ color: C.gray500 }}>{s.meesho_status ? `Meesho: ${s.meesho_status}` : s.message}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
