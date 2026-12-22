import React, { useState, useEffect } from "react";
import { Alert, Badge, Button, Card, Field, FieldGrid, Input, List, ListRow, Loading, Modal, Select, Stack, Textarea } from "../../ui";

/*
 * Send a price change straight to Meesho — the sheet the Download button gives,
 * uploaded and attached to a Support ticket ("change the price of these
 * catalogs") on the chosen business's Meesho account.
 *
 * The business is picked here every time (nothing is preselected unless the
 * sheet can only belong to one business), and named again on the button, so a
 * price change never goes to the wrong account. Callback number and email are
 * remembered on this browser.
 */

const REMEMBER = "meesho-price-ticket";
const remembered = () => {
  try { return JSON.parse(localStorage.getItem(REMEMBER) || "{}"); } catch { return {}; }
};

export function PriceTicketDialog({ base, what, rows, lockBusiness = null, send, onClose }) {
  const [info, setInfo] = useState(null);
  const [target, setTarget] = useState(lockBusiness ? String(lockBusiness.id) : "");
  const mem = remembered();
  const [form, setForm] = useState({
    description: "I want to change the price of these catalogs.", reason: "raw_material_cost_increase",
    callback_number: mem.callback_number || "", email: mem.email || "",
  });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    fetch(`${base}/meesho-price-tickets/`).then((r) => (r.ok ? r.json() : null)).then(setInfo).catch(() => setInfo(null));
  }, [base]);

  const businesses = (info?.businesses || []).filter((b) => !lockBusiness || b.id === lockBusiness.id);
  const chosen = businesses.find((b) => String(b.id) === target);
  const ready = chosen?.connected && /^\d{10}$/.test(form.callback_number.replace(/\D/g, "").slice(-10)) && /\S+@\S+\.\S+/.test(form.email);

  const go = async () => {
    setBusy(true); setResult(null);
    try { localStorage.setItem(REMEMBER, JSON.stringify({ callback_number: form.callback_number, email: form.email })); } catch { /* fine */ }
    try {
      const { ok, data } = await send({ ...form, target_business: Number(target) });
      setResult(ok ? { ok: true, ...data } : { ok: false, ...data });
    } catch { setResult({ ok: false, error: "The connection dropped. Nothing may have been sent, so check the ticket log before trying again." }); }
    finally { setBusy(false); }
  };

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const skipped = result?.skipped?.length > 0 && <p>Left out: {result.skipped.map((s) => `${s.sku_id} (${s.why})`).join("; ")}</p>;

  return (
    <Modal open onClose={onClose} busy={busy} title="Send the price change to Meesho"
      desc={`${what}, ${rows} ${rows === 1 ? "row" : "rows"}. The sheet is uploaded to the business's Meesho account with a support ticket. Meesho checks it and changes the prices from the ticket.`}
      footer={(
        <>
          <Button onClick={onClose} disabled={busy}>{result?.ok ? "Done" : "Cancel"}</Button>
          {!result?.ok && <Button variant="primary" onClick={go} disabled={!ready} loading={busy}>{chosen ? `Send to Meesho for ${chosen.name}` : "Choose the business first"}</Button>}
        </>
      )}>
      {result?.ok ? <Alert tone="good" title={`Sent to Meesho for ${result.run?.business_name}`}>{result.run?.message}{skipped}</Alert> : (
        <Stack gap={14}>
          {!info ? <Loading /> : (
            <Field label="Which business is this price change for?" required>
              <Select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!lockBusiness}>
                {!lockBusiness && <option value="">Choose the business</option>}
                {businesses.map((b) => <option key={b.id} value={b.id} disabled={!b.connected}>{b.name}{b.connected ? "" : " (Meesho not connected)"}</option>)}
              </Select>
            </Field>
          )}
          <Field label="Description"><Textarea rows={2} value={form.description} onChange={set("description")} /></Field>
          <Field label="Why do you want to change the price?">
            <Select value={form.reason} onChange={set("reason")}>
              {(info?.reasons || [{ key: "raw_material_cost_increase", label: "Increase in raw material costs temporarily" }]).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </Select>
          </Field>
          <FieldGrid min={180}>
            <Field label="Callback number" required><Input inputMode="numeric" value={form.callback_number} placeholder="10 digits" onChange={set("callback_number")} /></Field>
            <Field label="Email for Meesho's reply" required><Input type="email" value={form.email} onChange={set("email")} /></Field>
          </FieldGrid>
          {result && !result.ok && <Alert tone="bad" title={result.error || "Meesho refused it"}>{skipped}</Alert>}
        </Stack>
      )}
    </Modal>
  );
}

/** The price changes sent to Meesho lately — with their ticket, or why Meesho refused. */
export function PriceTicketLog({ base, refreshKey = 0 }) {
  const [tickets, setTickets] = useState(null);
  useEffect(() => {
    fetch(`${base}/meesho-price-tickets/`).then((r) => (r.ok ? r.json() : null)).then((d) => setTickets(d?.tickets || [])).catch(() => setTickets([]));
  }, [base, refreshKey]);
  if (!tickets || tickets.length === 0) return null;
  return (
    <Card pad={false} title="Price changes sent to Meesho">
      <List>
        {tickets.map((t) => (
          <ListRow key={t.id} title={`${t.business_name}: ${t.what}`} sub={[`${t.rows} rows`, t.at && new Date(t.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), t.by && `by ${t.by}`].filter(Boolean).join(", ")}
            right={<Badge tone={t.status === "OK" ? "good" : t.status === "FAILED" ? "bad" : "info"}>{t.status === "OK" ? (t.ticket ? `Ticket ${t.ticket}` : "Sent") : t.status === "FAILED" ? "Refused" : "Sending"}</Badge>}>
            {t.status !== "OK" && t.message && <span className="ui-small ui-muted">{t.message}</span>}
          </ListRow>
        ))}
      </List>
    </Card>
  );
}
