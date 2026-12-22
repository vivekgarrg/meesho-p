import React, { useEffect, useState } from "react";
import { Alert, Button, Columns, Field, Input, Modal, Segmented, Stack, StatusDot, Textarea, ago } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho accounts on the Meesho page: the banner when a session breaks, the
 * Reconnect dialog (password — or a session pasted from the browser when
 * Meesho blocks the server's login), and the accounts' health at a glance.
 */

export const accountTone = (b) => (!b.status ? "neutral" : b.needs_login ? "bad" : b.logging_in ? "info"
  : b.status === "DISABLED" ? "neutral" : "good");
export const accountWord = (b) => (!b.status ? "Not connected" : b.needs_login ? "Session expired" : b.logging_in ? "Logging in"
  : b.status === "DISABLED" ? "Disconnected" : "Connected");

/** One alert for every business whose Meesho session broke. */
export function SessionAlerts({ businesses, isAdmin, onReconnect }) {
  return businesses.filter((b) => b.needs_login).map((b) => (
    <Alert key={b.business_id} tone="bad" icon="lock" title={`${b.business_name}: the Meesho session has expired`}
      actions={isAdmin && <Button size="sm" variant="primary" onClick={() => onReconnect(b)}>Reconnect</Button>}>
      Its orders, stock and payments aren't updating, and nothing is accepted or linked, until it's logged in again.
      {b.status_message ? ` Meesho said: ${String(b.status_message).slice(0, 140)}` : ""}{!isAdmin && " Ask an admin to reconnect it."}
    </Alert>
  ));
}

/** Copying a session out of Chrome, step by step. */
export const SessionSteps = () => (
  <ol className="ui-steps-list">
    <li>In Chrome, log in to <b>supplier.meesho.com</b> and open the orders page.</li>
    <li>Press F12, open <b>Network</b>, and click any request to supplier.meesho.com/api.</li>
    <li>Right-click it, choose <b>Copy</b>, then <b>Copy as cURL (bash)</b>, and paste it below.</li>
  </ol>
);
export const SESSION_SAMPLE = "curl 'https://supplier.meesho.com/api/…' -H 'cookie: connect.sid=…'";

/** Log a business's Meesho account in again — and watch it until it's connected or refused. */
export function ReconnectDialog({ business, onClose, onDone }) {
  const [mode, setMode] = useState("password");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [session, setSession] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [watching, setWatching] = useState(false);
  const [state, setState] = useState(null);       // the account as the overview sees it while logging in


  // Follow the login the worker is doing.
  useEffect(() => {
    if (!watching) return undefined;
    let stop = false;
    const tick = async () => {
      const r = await fetch(`${API}/meesho-orders/overview/`).catch(() => null);
      const d = r?.ok ? await r.json() : null;
      const b = d?.businesses.find((x) => x.business_id === business.business_id);
      if (stop || !b) return;
      setState(b);
      if (b.status === "ACTIVE") { setWatching(false); onDone(); }
      else if (b.needs_login) { setWatching(false); setError(b.status_message || "Meesho refused the login."); }
    };
    tick();
    const t = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(t); };
  }, [watching, business.business_id, onDone]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError(null); setState(null);
    const body = mode === "session" ? { session } : { password, ...(phone ? { phone_number: phone } : {}) };
    try {
      const r = await fetch(`${API}/meesho-orders/accounts/${business.business_id}/login/`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) setError(d.error || "Couldn't start the login.");
      else setWatching(true);
    } catch { setError("Couldn't reach the server. Check your connection."); }
    finally { setBusy(false); }
  };

  const session_ = mode === "session";
  return (
    <Modal open onClose={onClose} busy={busy || watching} title={`Reconnect ${business.business_name}`}
      desc="Log in to this business's Meesho supplier account again. The password is saved encrypted, so the sync can log in by itself next time."
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>{watching ? "Close" : "Cancel"}</Button>
          <Button type="submit" form="meesho-reconnect" variant="primary" loading={busy || watching}>{session_ ? "Use this session" : "Log in"}</Button>
        </>
      )}>
      <form id="meesho-reconnect" onSubmit={submit}>
        <Stack gap={14}>
          <Segmented label="How to log in" value={mode} onChange={(m) => { if (!watching) { setMode(m); setError(null); } }} options={[{ value: "password", label: "Phone and password" }, { value: "session", label: "Session from a browser" }]} />
          {!session_ ? (
            <>
              <Field label="Meesho login phone number" hint={business.phone ? `Leave empty to keep ${business.phone}.` : undefined}>
                <Input autoFocus value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" disabled={watching} placeholder="10 digits" />
              </Field>
              <Field label="Password" required={!business.has_password} hint={business.has_password ? "Leave empty to try the saved one again." : undefined}>
                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" disabled={watching} required={!business.has_password} />
              </Field>
            </>
          ) : (
            <>
              <p className="ui-small ui-muted">For when Meesho blocks the server's own login.</p>
              <SessionSteps />
              <Field label="Session" required><Textarea autoFocus value={session} onChange={(e) => setSession(e.target.value)} rows={5} required spellCheck={false} disabled={watching} placeholder={SESSION_SAMPLE} mono /></Field>
            </>
          )}
          {watching && <Alert tone="info" title={session_ ? "Checking the session with Meesho" : "Logging in to Meesho"}>{state?.status_message && !/^Logging in/.test(state.status_message) ? state.status_message : "This takes a few seconds."}</Alert>}
          {error && <Alert tone="bad">{error}</Alert>}
        </Stack>
      </form>
    </Modal>
  );
}

/** Every business's Meesho account: is it connected, and when each kind of data was last read. */
export function AccountsHealth({ businesses, isAdmin, onReconnect, compact = false }) {
  const read = (x) => (!x ? "—" : x.status === "FAILED" ? <StatusDot tone="bad">Failed {ago(x.at)}</StatusDot> : <StatusDot tone={x.at ? "good" : "neutral"}>{ago(x.at)}</StatusDot>);
  return (
    <Columns rows={businesses} rowKey={(b) => b.business_id} minWidth={680} empty="No business yet." cols={[
      { label: "Business", strong: true, nowrap: true, render: (b) => <>{b.business_name}{b.supplier_name && !compact && <div className="ui-small ui-muted" style={{ fontWeight: 400 }}>{b.supplier_name}</div>}</> },
      { label: "Meesho account", nowrap: true, render: (b) => <><StatusDot tone={accountTone(b)}>{accountWord(b)}</StatusDot>{b.phone && !compact && <div className="ui-small ui-muted">{b.phone}</div>}</> },
      { label: "Orders", nowrap: true, render: (b) => (b.status ? read({ at: b.orders?.at, status: b.orders?.status }) : "—") },
      { label: "Inventory", nowrap: true, render: (b) => (b.status ? read(b.inventory) : "—") },
      { label: "Payments", nowrap: true, render: (b) => (b.status ? read(b.payments) : "—") },
      { label: "", num: true, render: (b) => isAdmin && b.status && b.status !== "DISABLED" && <Button size="sm" variant={b.needs_login ? "primary" : "secondary"} onClick={() => onReconnect(b)}>{b.needs_login ? "Reconnect" : "Log in again"}</Button> },
    ]} />
  );
}
