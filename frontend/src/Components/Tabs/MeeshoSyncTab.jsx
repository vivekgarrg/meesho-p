import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Badge, Button, Card, Columns, EmptyState, Facts, Field, FieldGrid, Input, Modal, Segmented, Select, Setting, Stack, Switch,
  Textarea, Waiting, ago, confirm, num, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { SESSION_SAMPLE, SessionSteps } from "./MeeshoAccounts";

/*
 * This business's Meesho connection — log its supplier account in once; the sync
 * worker (Rails + Sidekiq, sync/) keeps the session and pulls the data on a
 * schedule (every 5 minutes by default). Refresh pulls straight away.
 */

const STATUS = {
  NEW: { label: "Logging in", tone: "info" }, LOGGING_IN: { label: "Logging in", tone: "info" }, ACTIVE: { label: "Connected", tone: "good" }, FAILED: { label: "Login failed", tone: "bad" }, DISABLED: { label: "Disconnected", tone: "neutral" },
};
const RUN = { QUEUED: ["neutral", "Waiting"], RUNNING: ["info", "Running"], OK: ["good", "Done"], FAILED: ["bad", "Failed"], STUCK: ["warn", "Stuck"] };
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

/** Phone and password: the server logs in by itself. */
function LoginForm({ onSubmit, busy, existing, onCancel }) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [adv, setAdv] = useState(false);
  const [extra, setExtra] = useState({ device_id: existing?.advanced?.device_id || "", instance: existing?.advanced?.instance || "", browser_id: existing?.advanced?.browser_id || "", supplier_identifier: existing?.supplier_identifier || "" });
  const more = (k, label, hint) => <Field label={label} hint={hint}><Input mono value={extra[k]} onChange={(e) => setExtra({ ...extra, [k]: e.target.value })} /></Field>;
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit({ phone_number: phone, password, ...extra }); }} autoComplete="off">
      <Stack gap={14}>
        <p className="ui-small ui-muted">The server logs in by itself. If Meesho refuses it (error 403), use a session from your browser instead.</p>
        <FieldGrid min={220}>
          <Field label="Meesho login phone number" required><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" placeholder="10 digits" required autoComplete="off" /></Field>
          <Field label="Password" required hint="Saved encrypted, and never shown again."><Input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required autoComplete="new-password" /></Field>
        </FieldGrid>
        <div><Button size="sm" variant="quiet" icon={adv ? "up" : "down"} onClick={() => setAdv((v) => !v)}>Advanced</Button></div>
        {adv && (
          <FieldGrid min={220}>
            {more("supplier_identifier", "Supplier code", "The short code in the panel's address, as in fulfillment/xzvey/orders. Found by itself after login, so set it only if orders don't come.")}
            {more("device_id", "Device id", "Empty uses the phone number, as the panel does.")}
            {more("instance", "Instance")}
            {more("browser_id", "Browser id")}
          </FieldGrid>
        )}
        <div className="ui-actions"><Button type="submit" variant="primary" loading={busy}>Log in to Meesho</Button>{onCancel && <Button onClick={onCancel}>Cancel</Button>}</div>
      </Stack>
    </form>
  );
}

/** A session copied out of a browser that is already logged in. */
function SessionForm({ onSubmit, busy, existing, onCancel }) {
  const [session, setSession] = useState("");
  const [phone, setPhone] = useState("");
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit({ session, phone_number: phone }); }} autoComplete="off">
      <Stack gap={14}>
        <SessionSteps />
        <Field label="Session" required hint="A cURL command, a cookie header or a cookie export. Saved encrypted, and never shown again. Logging out of Meesho in that browser ends this session too.">
          <Textarea value={session} onChange={(e) => setSession(e.target.value)} required rows={6} spellCheck={false} placeholder={SESSION_SAMPLE} mono />
        </Field>
        {!existing?.phone && <Field label="Meesho login phone number" optional hint="Only to show which account is connected."><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" autoComplete="off" style={{ maxWidth: 260 }} /></Field>}
        <div className="ui-actions"><Button type="submit" variant="primary" loading={busy}>Use this session</Button>{onCancel && <Button onClick={onCancel}>Cancel</Button>}</div>
      </Stack>
    </form>
  );
}

export function MeeshoSyncTab() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [supplier, setSupplier] = useState(null);   // the supplier details while they are edited
  const [mode, setMode] = useState("session");   // how to connect: "session" (pasted from a browser) or "login"
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-sync/`);
      setFailed(!res.ok);
      if (res.ok) setData(await res.json());
    } catch { setFailed(true); /* the last state stays */ }
  }, []);

  // Poll quickly while something is happening, slowly otherwise.
  const active = data && data.runs.some((r) => ["QUEUED", "RUNNING"].includes(r.status));
  useEffect(() => {
    load();
    timer.current = setInterval(load, active ? 3000 : 30000);
    return () => clearInterval(timer.current);
  }, [load, active]);

  const call = async (path, method = "POST", body) => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(`${API}/meesho-sync/${path}`, {
        method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined,
      });
      const d = await res.json().catch(() => ({}));
      if (d.account !== undefined) setData(d);
      if (!res.ok) setError(d.error || "Something went wrong.");
      return res.ok;
    } catch {
      setError("Couldn't reach the server. Check your connection."); return false;
    } finally { setBusy(false); }
  };

  if (!data) return <Waiting failed={failed} onRetry={load} />;
  const a = data.account;
  const admin = data.is_admin;
  const connected = a && a.status !== "DISABLED";
  const st = a ? STATUS[a.status] || STATUS.NEW : null;

  const connect = (
    <Stack gap={14}>
      <Segmented label="How to log in" value={mode} onChange={setMode} options={[{ value: "session", label: "Session from a browser" }, { value: "login", label: "Phone and password" }]} />
      {mode === "session"
        ? <SessionForm busy={busy} existing={a} onCancel={connected ? () => setEditing(false) : null} onSubmit={async (body) => { if (await call("session/", "POST", body)) setEditing(false); }} />
        : <LoginForm busy={busy} existing={a} onCancel={connected ? () => setEditing(false) : null} onSubmit={async (body) => { if (await call("connect/", "POST", body)) setEditing(false); }} />}
    </Stack>
  );

  return (
    <Stack>
      {data.setup && !data.setup.key && <Alert tone="warn">This server isn't set up for Meesho yet: {data.setup.key_message || "MEESHO_SYNC_KEY is missing."}</Alert>}
      {error && <Alert tone="bad" onClose={() => setError(null)}>{error}</Alert>}

      {!connected ? (
        <Card title="Connect your Meesho account" desc="Log in to the Meesho supplier panel once. Its data is then read by itself every few minutes.">
          {admin ? connect : <p className="ui-small">Ask an admin to connect the Meesho account.</p>}
          {a?.status === "DISABLED" && a.status_message && <p className="ui-small ui-muted" style={{ marginTop: 12 }}>{a.status_message}</p>}
        </Card>
      ) : (
        <Card title={<>This business's connection <Badge tone={st.tone}>{st.label}</Badge></>} desc="The Meesho account of the business chosen at the top of the app."
          actions={<Button size="sm" icon="refresh" onClick={() => call("refresh/")} disabled={busy} loading={!!active}>Read now</Button>}>
          <Stack gap={16}>
            {a.status_message && a.status !== "ACTIVE" && <Alert tone={a.status === "FAILED" ? "bad" : "info"}>{a.status_message}</Alert>}
            <Facts keepEmpty items={[["Login", a.phone || "Browser session"], ["Supplier", a.supplier_name], ["Supplier id", a.supplier_id, true], ["Supplier code", a.supplier_identifier, true], ["Last login", when(a.last_login_at)], ["Session", a.has_session ? "Held" : "None"]]} />
            {admin && (
              <div className="ui-actions">
                <Button size="sm" variant={a.status === "FAILED" ? "primary" : "secondary"} onClick={() => { setMode(a.status === "FAILED" && a.has_password ? "login" : "session"); setEditing(true); }}>Log in again</Button>
                <Button size="sm" onClick={() => setSupplier({ supplier_id: a.supplier_id || "", supplier_name: a.supplier_name || "", supplier_identifier: a.supplier_identifier || "" })}>Edit supplier details</Button>
                <Button size="sm" variant="danger" onClick={async () => { if (await confirm({ title: "Disconnect Meesho?", body: "The saved password and session are deleted, and nothing more is read.", action: "Disconnect", danger: true })) call("disconnect/"); }}>Disconnect</Button>
              </div>
            )}
          </Stack>
          <Setting title="Read this business on a schedule"
            desc={<>Last read {ago(a.last_sync_at)}{a.last_sync_status === "FAILED" ? <span className="ui-bad">, but it failed</span> : ""}.{a.sync_enabled && a.next_sync_at ? ` Next at ${when(a.next_sync_at)}.` : ""}{a.last_sync_message ? ` ${a.last_sync_message}` : ""}</>}
            control={admin ? <Switch aria-label="Read this business on a schedule" checked={a.sync_enabled} onChange={(on) => call("settings/", "PATCH", { sync_enabled: on })} /> : a.sync_enabled ? `Every ${a.sync_interval_minutes} min` : "Off"}>
            {admin && a.sync_enabled && (
              <Select size="sm" aria-label="How often" value={a.sync_interval_minutes} onChange={(e) => call("settings/", "PATCH", { sync_interval_minutes: Number(e.target.value) })} style={{ width: "auto" }}>
                {[1, 2, 5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m === 60 ? "Every hour" : m === 1 ? "Every minute" : `Every ${m} minutes`}</option>)}
              </Select>
            )}
          </Setting>
        </Card>
      )}

      {connected && (
        <Card pad={false} title="What's read">
          {data.snapshots.length === 0 ? <EmptyState compact icon="download" title="Nothing read yet">Everything read from Meesho is listed here, with when it was last read.</EmptyState> : (
            <Columns rows={data.snapshots} rowKey={(x) => x.endpoint} minWidth={520} cols={[
              { label: "Data", strong: true, render: (x) => words(x.endpoint) }, { label: "Rows", num: true, render: (x) => num(x.rows) }, { label: "Last read", nowrap: true, render: (x) => when(x.fetched_at) },
              { label: "Answer", nowrap: true, render: (x) => <Badge tone={x.http_status < 300 ? "good" : "bad"}>HTTP {x.http_status}</Badge> },
            ]} detail={(x) => (x.preview.length ? (
              <Stack gap={8}>
                <div className="ui-frame"><Columns dense rows={x.preview} minWidth={x.columns.length * 130} cols={x.columns.map((c, j) => ({ label: c, nowrap: true, render: (row) => <span className="ui-clip" style={{ display: "block", maxWidth: 260 }}>{row[j] === null || row[j] === undefined ? "—" : String(row[j])}</span> }))} /></div>
                {x.rows > x.preview.length && <p className="ui-small ui-muted">The first {x.preview.length} of {num(x.rows)}.</p>}
              </Stack>
            ) : <p className="ui-small ui-muted">No rows to show.</p>)} />
          )}
        </Card>
      )}

      {a && (
        <Card pad={false} title="Recent runs">
          <Columns dense rows={data.runs} rowKey={(r) => r.id} maxHeight={420} minWidth={640} empty="No runs yet." cols={[
            { label: "When", nowrap: true, muted: true, render: (r) => when(r.queued_at) },
            { label: "What", nowrap: true, render: (r) => `${r.kind === "LOGIN" ? "Login" : "Read"}, ${r.trigger === "MANUAL" ? "by hand" : "on schedule"}` },
            { label: "Result", nowrap: true, render: (r) => { const [tone, label] = RUN[r.status] || ["neutral", words(r.status)]; return <Badge tone={tone}>{label}</Badge>; } },
            { label: "Rows", num: true, render: (r) => r.records || "—" },
            { label: "Details", render: (r) => <span className={r.status === "FAILED" ? "ui-bad" : undefined}>{r.message}</span> },
          ]} />
        </Card>
      )}

      <Modal open={editing && !!connected} onClose={() => setEditing(false)} busy={busy} title="Log in to Meesho again" size="lg">{connect}</Modal>
      <Modal open={!!supplier} onClose={() => setSupplier(null)} busy={busy} title="Supplier details" desc="As shown in the Meesho panel."
        footer={<><Button onClick={() => setSupplier(null)}>Cancel</Button><Button variant="primary" loading={busy} onClick={async () => { if (await call("settings/", "PATCH", supplier)) setSupplier(null); }}>Save</Button></>}>
        {supplier && (
          <Stack gap={14}>
            <Field label="Supplier name"><Input value={supplier.supplier_name} onChange={(e) => setSupplier({ ...supplier, supplier_name: e.target.value })} /></Field>
            <Field label="Supplier id" hint="A number, e.g. 4313711."><Input mono inputMode="numeric" value={supplier.supplier_id} onChange={(e) => setSupplier({ ...supplier, supplier_id: e.target.value })} /></Field>
            <Field label="Supplier code" hint="From the panel's address, as in fulfillment/xzvey/orders."><Input mono value={supplier.supplier_identifier} onChange={(e) => setSupplier({ ...supplier, supplier_identifier: e.target.value })} /></Field>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
