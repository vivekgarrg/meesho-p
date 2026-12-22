import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, Card, Code, Columns, Count, EmptyState, FileButton, IconButton, Loading, PageHeader, Stack, Step, confirm,
} from "../../ui";
import { API } from "../../lib/apiBase";

// The download/info endpoints are not business-scoped — the client is the same
// whichever business you're looking at — so they sit outside the API base.
const EXT_INFO = "/api/extension/info/";
const EXT_DOWNLOAD = "/api/extension/download/";

const fmtBytes = (n) =>
  n == null ? "—" : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;

const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString("en-IN") : "—");

export function ExtensionTab() {
  const [info, setInfo] = useState(null);
  const [infoError, setInfoError] = useState(null);
  const [loading, setLoading] = useState(true);

  const [templates, setTemplates] = useState([]);
  const [tplLoading, setTplLoading] = useState(false);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(EXT_INFO);
        const data = await res.json();
        if (cancelled) return;
        if (!res.ok || data.available === false) {
          setInfoError(data.error || "The extension isn't available on this server.");
        } else {
          setInfo(data);
        }
      } catch {
        if (!cancelled) setInfoError("Could not reach the server.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const loadTemplates = useCallback(async () => {
    setTplLoading(true);
    try {
      const res = await fetch(`${API}/listing-templates/?full=0`);
      const data = await res.json();
      setTemplates(res.ok ? data.results || [] : []);
    } catch {
      setTemplates([]);
    } finally {
      setTplLoading(false);
    }
  }, []);

  useEffect(() => { loadTemplates(); }, [loadTemplates]);

  const exportTemplates = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`${API}/listing-templates/export/`);
      if (!res.ok) throw new Error();
      const payload = await res.json();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `meesho-templates-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setMsg({ type: "success", text: `Exported ${Object.keys(payload).length} ${Object.keys(payload).length === 1 ? "template" : "templates"}.` });
    } catch {
      setMsg({ type: "error", text: "Export failed." });
    } finally {
      setBusy(false);
    }
  };

  const importTemplates = async (file) => {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const text = await file.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        setMsg({ type: "error", text: "That file isn't valid JSON." });
        return;
      }
      const res = await fetch(`${API}/listing-templates/import/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templates: parsed }),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg({ type: "error", text: data.error || "Import failed." });
        return;
      }
      const bits = [`${data.created} new`, `${data.updated} updated`];
      if (data.skipped) bits.push(`${data.skipped} skipped`);
      setMsg({ type: "success", text: `Imported: ${bits.join(", ")}.` });
      loadTemplates();
    } catch {
      setMsg({ type: "error", text: "Import failed." });
    } finally {
      setBusy(false);
    }
  };

  const deleteTemplate = async (row) => {
    if (!(await confirm({ title: `Delete "${row.name}"?`, body: "Anyone in this business using it will lose it.", action: "Delete", danger: true }))) return;
    setBusy(true);
    try {
      const res = await fetch(`${API}/listing-templates/${row.id}/`, { method: "DELETE" });
      if (!res.ok) {
        setMsg({ type: "error", text: "Could not delete that template." });
        return;
      }
      loadTemplates();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack>
      <PageHeader title="Browser extension" desc="Fill Meesho and Flipkart listing forms from saved templates, kept on this account." />

      {loading ? <Card><Loading /></Card> : infoError ? <Alert tone="bad">{infoError}</Alert> : (
        <Card title={<>{info.name} <Badge>v{info.version}</Badge></>} desc={info.description}
          actions={<Button variant="primary" icon="download" href={EXT_DOWNLOAD} download>Download (.zip, {fmtBytes(info.size_bytes)})</Button>}>
          <p className="ui-small ui-muted">Already set to sync with <b>{info.api_base}</b>, so there's nothing to set up after installing.</p>
        </Card>
      )}

      <Card title="Install it in Chrome, Edge or Brave">
        <Stack gap={18}>
          <Step n={1} title="Unzip the download"><p className="ui-muted">You'll get a folder called <Code wrap>{info?.zip_root || "meesho-lister-extension"}</Code>. Keep it somewhere permanent: the browser loads it from there every time it starts.</p></Step>
          <Step n={2} title="Open the extensions page"><p className="ui-muted">Go to <Code wrap>chrome://extensions</Code> (or <Code wrap>edge://extensions</Code>) and turn on <b>Developer mode</b> at the top right.</p></Step>
          <Step n={3} title="Load it"><p className="ui-muted">Click <b>Load unpacked</b> and choose the unzipped folder.</p></Step>
          <Step n={4} title="Sign in"><p className="ui-muted">Pin the extension, click its icon and sign in with the username and password you use here. Templates you save are kept on this account, so they're on every browser you sign in from.</p></Step>
          <Step n={5} title="Use it on Meesho"><p className="ui-muted">Open a Meesho listing form, press <b>Scan page</b>, edit anything you like, then press <b>Prefill all</b>. Or apply a saved template in one click.</p></Step>
        </Stack>
      </Card>

      <Card pad={false} title={<>Saved templates {templates.length > 0 && <Count>{templates.length}</Count>}</>}
        actions={(
          <>
            <Button size="sm" icon="download" onClick={exportTemplates} disabled={busy || !templates.length}>Export</Button>
            <FileButton size="sm" icon="upload" accept="application/json" disabled={busy} onFiles={([f]) => importTemplates(f)}>Import</FileButton>
          </>
        )}>
        {msg && <div className="ui-pad"><Alert tone={msg.type === "success" ? "good" : "bad"} onClose={() => setMsg(null)}>{msg.text}</Alert></div>}
        {tplLoading ? <Loading /> : templates.length === 0 ? (
          <EmptyState compact icon="extension" title="No templates yet">Save one from the extension on a Meesho listing form, or import a JSON export here.</EmptyState>
        ) : (
          <Columns rows={templates} rowKey={(t) => t.id} minWidth={680} cols={[
            { label: "Template", strong: true, render: (t) => t.name },
            { label: "Fields", num: true, render: (t) => t.field_count },
            { label: "Saved from", muted: true, render: (t) => <span className="ui-clip" title={t.source_url}>{t.source_url || "—"}</span> },
            { label: "Updated", nowrap: true, render: (t) => fmtWhen(t.updated_at) },
            { label: "By", render: (t) => t.updated_by_name || t.created_by_name || "—" },
            { label: "", num: true, render: (t) => <IconButton size="sm" icon="trash" label={`Delete ${t.name}`} onClick={() => deleteTemplate(t)} disabled={busy} /> },
          ]} />
        )}
      </Card>

      <Card title="What's stored where">
        <dl className="ui-lines ui-lines--text">
          <div><dt>Listing templates</dt><dd>On this account, under the business chosen in the extension. Everyone with access to that business can use them.</dd></div>
          <div><dt>Your password</dt><dd>Never stored. The extension swaps it for a session token when you sign in, then forgets it.</dd></div>
          <div><dt>Image-generation API key</dt><dd>Stays in your browser and goes only to the image provider you choose, never to this server.</dd></div>
        </dl>
      </Card>
    </Stack>
  );
}
