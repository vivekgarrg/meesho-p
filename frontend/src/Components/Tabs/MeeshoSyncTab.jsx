import React, { useState, useEffect, useCallback, useRef } from "react";
import { Alert, Badge, Button, C, Card as UiCard, Input, Loading, MONO, R, Select, Spinner, Table, Td, Textarea, confirm } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho Sync — log the business's Meesho supplier account in once; the sync
 * worker (Rails + Sidekiq, sync/) keeps the session and pulls the data on a
 * schedule (every 5 minutes by default). Refresh pulls straight away.
 */

const STATUS = {
  NEW:        { label: "Logging in…", tone: "info" },
  LOGGING_IN: { label: "Logging in…", tone: "info" },
  ACTIVE:     { label: "Connected", tone: "good" },
  FAILED:     { label: "Login failed", tone: "bad" },
  DISABLED:   { label: "Disconnected", tone: "neutral" },
};
const RUN_TONE = { QUEUED: "neutral", RUNNING: "info", OK: "good", FAILED: "bad", STUCK: "warn" };
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
const ago = (iso) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return when(iso);
};

function Card({ title, children, right }) {
  return (
    <UiCard style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: C.ink }}>{title}</div>
        {right}
      </div>
      {children}
    </UiCard>
  );
}

function Field({ label, children, hint }) {
  return (
    <label style={{ display: "flex", flexDirection: "column", gap: 5 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{label}</span>
      {children}
      {hint && <span style={{ fontSize: 12, color: C.faint }}>{hint}</span>}
    </label>
  );
}

function LoginForm({ onSubmit, busy, existing, onCancel }) {
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [adv, setAdv] = useState(false);
  const [extra, setExtra] = useState({ device_id: existing?.advanced?.device_id || "", instance: existing?.advanced?.instance || "",
    browser_id: existing?.advanced?.browser_id || "", supplier_identifier: existing?.supplier_identifier || "" });
  const submit = (e) => { e.preventDefault(); onSubmit({ phone_number: phone, password, ...extra }); };
  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 440 }} autoComplete="off">
      <Field label="Meesho login phone number">
        <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" placeholder="10-digit mobile number" required autoComplete="off" />
      </Field>
      <Field label="Password" hint="Saved encrypted on the server so the sync can log in again by itself. It is never shown again.">
        <Input value={password} onChange={(e) => setPassword(e.target.value)} type="password" required autoComplete="new-password" />
      </Field>
      <Button onClick={() => setAdv((v) => !v)} size="sm" style={{ alignSelf: "flex-start" }}>
        {adv ? "Hide" : "Show"} advanced (from the panel's login request)
      </Button>
      {adv && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10, padding: 12, borderRadius: R.md, background: C.subtle, border: `1px solid ${C.line}` }}>
          <Field label="Supplier code" hint="The short code in the panel's address, e.g. …/fulfillment/xzvey/orders. Found automatically after login — set it only if orders don't pull.">
            <Input value={extra.supplier_identifier} onChange={(e) => setExtra({ ...extra, supplier_identifier: e.target.value })} mono />
          </Field>
          <Field label="device_id" hint="Leave blank to use the phone number (what the panel sends).">
            <Input value={extra.device_id} onChange={(e) => setExtra({ ...extra, device_id: e.target.value })} mono />
          </Field>
          <Field label="instance">
            <Input value={extra.instance} onChange={(e) => setExtra({ ...extra, instance: e.target.value })} mono />
          </Field>
          <Field label="browser-id header">
            <Input value={extra.browser_id} onChange={(e) => setExtra({ ...extra, browser_id: e.target.value })} mono />
          </Field>
        </div>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <Button type="submit" disabled={busy} variant="primary">{busy ? "Saving…" : "Log in to Meesho"}</Button>
        {onCancel && <Button onClick={onCancel} >Cancel</Button>}
      </div>
    </form>
  );
}

function SessionForm({ onSubmit, busy, existing, onCancel }) {
  const [session, setSession] = useState("");
  const [phone, setPhone] = useState("");
  const submit = (e) => { e.preventDefault(); onSubmit({ session, phone_number: phone }); };
  return (
    <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 640 }} autoComplete="off">
      <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: C.ink2, display: "flex", flexDirection: "column", gap: 3 }}>
        <li>In Chrome, log in to <b>supplier.meesho.com</b> and open the orders page.</li>
        <li>Open DevTools (F12) → <b>Network</b>, and click any request to <span >supplier.meesho.com/api/…</span></li>
        <li>Right-click it → <b>Copy</b> → <b>Copy as cURL (bash)</b>, and paste it below.</li>
      </ol>
      <Field label="Session from your browser" hint="A cURL command, the request's cookie header, or a cookie-extension JSON export. Saved encrypted and never shown again. Don't log out of Meesho in that browser — it ends this session too.">
        <Textarea value={session} onChange={(e) => setSession(e.target.value)} required rows={6} spellCheck={false}
          placeholder="curl 'https://supplier.meesho.com/api/…' -H 'cookie: connect.sid=…'"
 mono style={{ resize: "vertical" }} />
      </Field>
      {!existing?.phone && (
        <Field label="Meesho login phone number (optional)" hint="Only to show which account is connected.">
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" style={{ maxWidth: 260 }} autoComplete="off" />
        </Field>
      )}
      <div style={{ display: "flex", gap: 8 }}>
        <Button type="submit" disabled={busy} variant="primary">{busy ? "Saving…" : "Use this session"}</Button>
        {onCancel && <Button onClick={onCancel} >Cancel</Button>}
      </div>
    </form>
  );
}

function SetupNotice({ setup }) {
  if (!setup) return null;
  const issues = [];
  if (!setup.key) issues.push(`Server not set up: ${setup.key_message || "MEESHO_SYNC_KEY is missing."}`);
  if (!setup.queue) issues.push("The job queue (Redis) can't be reached on the server.");
  else if (!setup.worker) issues.push("The sync worker (Sidekiq) isn't running — logins and pulls will wait in the queue until it starts.");
  if (!issues.length) return null;
  return (
    <Alert tone="warn">
      {issues.map((i) => <span key={i}>{i}</span>)}
    </Alert>
  );
}

export function MeeshoSyncTab({ embedded = false }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState("session");   // how to connect: "session" (pasted from a browser) or "login"
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-sync/`);
      if (res.ok) setData(await res.json());
    } catch { /* keep the last state */ }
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
      setError("Network error."); return false;
    } finally { setBusy(false); }
  };

  if (!data) return <Loading />;
  const a = data.account;
  const admin = data.is_admin;
  const connected = a && a.status !== "DISABLED";
  const st = a ? STATUS[a.status] || STATUS.NEW : null;
  const lastRun = data.runs.find((r) => r.kind === "SYNC");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 1000 }}>
      <div>
        {!embedded && <h1 style={{ fontSize: 24, fontWeight: 600, color: C.ink, margin: 0 }}>Meesho Sync</h1>}
        <p style={{ fontSize: 13, color: C.muted, marginTop: embedded ? 0 : 3 }}>
          Log in to the Meesho supplier panel once — the data is then pulled automatically every few minutes. Refresh pulls it now.
        </p>
      </div>
      <SetupNotice setup={data.setup} />
      {error && <Alert tone="bad">{error}</Alert>}

      {(!connected || editing) ? (
        <Card title={connected ? "Change the Meesho login" : "Connect your Meesho account"}>
          {admin ? (
            <>
              <div style={{ display: "flex", gap: 6 }}>
                {[["session", "Paste session from browser"], ["login", "Phone & password"]].map(([k, label]) => (
                  <Button key={k} onClick={() => setMode(k)} variant={mode === k ? "primary" : "secondary"} size="sm">{label}</Button>
                ))}
              </div>
              {mode === "session" ? (
                <SessionForm busy={busy} existing={a} onCancel={connected ? () => setEditing(false) : null}
                  onSubmit={async (body) => { if (await call("session/", "POST", body)) setEditing(false); }} />
              ) : (
                <>
                  <div style={{ fontSize: 13, color: C.muted }}>The server logs in by itself. If Meesho's bot protection refuses it (HTTP 403), paste a session from your browser instead.</div>
                  <LoginForm busy={busy} existing={a} onCancel={connected ? () => setEditing(false) : null}
                    onSubmit={async (body) => { if (await call("connect/", "POST", body)) setEditing(false); }} />
                </>
              )}
            </>
          ) : (
            <div style={{ fontSize: 13, color: C.ink2 }}>Ask an admin to connect the Meesho account.</div>
          )}
          {a?.status === "DISABLED" && <div style={{ fontSize: 13, color: C.muted }}>{a.status_message}</div>}
        </Card>
      ) : (
        <>
          <Card title="Meesho account" right={st && <Badge tone={st.tone}>{st.label}</Badge>}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
              <div><div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>Login</div><div style={{ fontFamily: MONO, fontWeight: 600 }}>{a.phone || <span style={{ color: C.muted }}>browser session</span>}</div></div>
              <div><div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>Supplier</div>
                <div style={{ fontWeight: 600 }}>{a.supplier_name || <span style={{ color: C.faint }}>name not set</span>} · {a.supplier_id || <span style={{ color: C.bad }}>ID not set</span>}
                  {admin && <button onClick={() => {
                    const id = window.prompt("Meesho supplier ID (a number, e.g. 4313711 — shown in the panel):", a.supplier_id || ""); if (id === null) return;
                    const name = window.prompt("Supplier name as on Meesho:", a.supplier_name || ""); if (name === null) return;
                    call("settings/", "PATCH", { supplier_id: id, supplier_name: name });
                  }} style={{ marginLeft: 6, border: "none", background: "none", color: C.brand, fontWeight: 600, cursor: "pointer", fontSize: 12 }}>edit</button>}
                </div></div>
              <div><div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>Supplier code</div>
                <div style={{ fontFamily: MONO, fontWeight: 600 }}>
                  {a.supplier_identifier || <span style={{ color: C.faint }}>not known yet</span>}
                  {admin && <button onClick={() => { const v = window.prompt("Supplier code (from the panel's address, e.g. …/fulfillment/xzvey/orders):", a.supplier_identifier || ""); if (v !== null) call("settings/", "PATCH", { supplier_identifier: v }); }}
                    style={{ marginLeft: 6, border: "none", background: "none", color: C.brand, fontWeight: 600, cursor: "pointer", fontSize: 12 }}>edit</button>}
                </div></div>
              <div><div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>Last login</div><div style={{ fontWeight: 600 }}>{when(a.last_login_at)}</div></div>
              <div><div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>Session</div><div style={{ fontWeight: 600, color: a.has_session ? C.good : C.muted }}>{a.has_session ? "Held" : "None"}</div></div>
            </div>
            {a.status_message && (
              <div style={{ fontSize: 13, fontWeight: 500, color: a.status === "FAILED" ? C.bad : C.ink2 }}>
                {["NEW", "LOGGING_IN"].includes(a.status) && <Spinner size={13} />}
                {a.status_message}
              </div>
            )}
            {admin && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <Button onClick={() => { setMode("session"); setEditing(true); }} variant={a.status === "FAILED" ? "primary" : "secondary"} size="sm">Paste new session</Button>
                <Button onClick={() => { setMode("login"); setEditing(true); }} size="sm">{a.status === "FAILED" && a.has_password ? "Fix the login" : "Change login"}</Button>
                <Button onClick={async () => { if (await confirm("Disconnect Meesho? The saved password and session are deleted and syncing stops.")) call("disconnect/"); }}
 variant="danger" size="sm">Disconnect</Button>
              </div>
            )}
          </Card>

          <Card title="Sync" right={
            <Button icon="refresh" onClick={() => call("refresh/")} disabled={busy || active} variant="primary" style={{ minWidth: 150 }}>
              {active ? <><Spinner size={14} />Syncing…</> : "Refresh now"}
            </Button>
          }>
            <div style={{ display: "flex", gap: 18, flexWrap: "wrap", alignItems: "center", fontSize: 13 }}>
              <span>Last pull: <b>{ago(a.last_sync_at)}</b>{a.last_sync_status && <> · <Badge tone={a.last_sync_status === "OK" ? "good" : "bad"}>{a.last_sync_status}</Badge></>}</span>
              {a.sync_enabled && a.next_sync_at && <span style={{ color: C.muted }}>Next: {when(a.next_sync_at)}</span>}
              {admin ? (
                <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                  <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontWeight: 600 }}>
                    <input type="checkbox" checked={a.sync_enabled} onChange={(e) => call("settings/", "PATCH", { sync_enabled: e.target.checked })} />
                    Auto-pull every
                  </label>
                  <Select value={a.sync_interval_minutes} onChange={(e) => call("settings/", "PATCH", { sync_interval_minutes: Number(e.target.value) })}
 size="sm">
                    {[1, 2, 5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m} min</option>)}
                  </Select>
                </span>
              ) : <span style={{ color: C.muted }}>{a.sync_enabled ? `Auto-pull every ${a.sync_interval_minutes} min` : "Auto-pull is off"}</span>}
            </div>
            {a.last_sync_message && <div style={{ fontSize: 13, color: a.last_sync_status === "FAILED" ? C.bad : C.ink2 }}>{a.last_sync_message}</div>}
            {lastRun && lastRun.status === "FAILED" && lastRun.message !== a.last_sync_message && <div style={{ fontSize: 13, color: C.bad }}>{lastRun.message}</div>}
          </Card>

          <Card title="What's fetched">
            {data.snapshots.length === 0 ? (
              <div style={{ fontSize: 13, color: C.muted }}>Nothing pulled yet. Each Meesho endpoint the sync reads shows here with when it was last fetched.</div>
            ) : (
              data.snapshots.map((s) => (
                <div key={s.endpoint} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", gap: 14, alignItems: "baseline", flexWrap: "wrap", fontSize: 13 }}>
                    <span style={{ fontWeight: 600, fontSize: 14 }}>{s.endpoint.replace(/_/g, " ")}</span>
                    <span><b style={{ fontSize: 16 }}>{s.rows ?? "—"}</b> rows</span>
                    <span style={{ color: C.muted }}>fetched {when(s.fetched_at)} · HTTP {s.http_status}</span>
                  </div>
                  {s.preview.length > 0 && (

                      <Table minWidth={"100%"}>
                        <thead><tr>{s.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                        <tbody>{s.preview.map((row, i) => (
                          <tr key={i}>{row.map((v, j) => <Td key={j} nowrap style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>{v === null || v === undefined ? "—" : String(v)}</Td>)}</tr>
                        ))}</tbody>
                      </Table>

                  )}
                  {s.rows > s.preview.length && <span style={{ fontSize: 12, color: C.muted }}>Showing the first {s.preview.length} of {s.rows}.</span>}
                </div>
              ))
            )}
          </Card>
        </>
      )}

      {a && (
        <Card title="Recent runs">

            <Table>
              <thead><tr>{["Queued", "What", "Status", "Rows", "Details"].map((h) => <th key={h}>{h}</th>)}</tr></thead>
              <tbody>
                {data.runs.length === 0 && <tr><Td colSpan={5} muted style={{ textAlign: "center" }}>No runs yet.</Td></tr>}
                {data.runs.map((r) => (
                  <tr key={r.id}>
                    <Td nowrap muted>{when(r.queued_at)}</Td>
                    <Td nowrap>{r.kind === "LOGIN" ? "Login" : "Pull"} · {r.trigger === "MANUAL" ? "manual" : "scheduled"}</Td>
                    <td><Badge tone={RUN_TONE[r.status] || "neutral"}>{r.status}</Badge></td>
                    <td>{r.records || "—"}</td>
                    <Td tone={r.status === "FAILED" ? "bad" : undefined}>{r.message}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>

        </Card>
      )}
    </div>
  );
}
