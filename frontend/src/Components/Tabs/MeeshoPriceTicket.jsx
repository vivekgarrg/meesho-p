import React, { useState, useEffect } from "react";
import { Alert, Badge, Button, C, Card, Input, Loading, Select, Spinner, Textarea } from "../../ui";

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
    } catch { setResult({ ok: false, error: "Network error — nothing may have been sent; check the ticket log before trying again." }); }
    finally { setBusy(false); }
  };

  const field = (label, el) => (
    <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13, fontWeight: 600, color: C.ink2 }}>{label}{el}</label>
  );

  return (
    <div role="dialog" aria-modal="true" aria-label="Send price change to Meesho" onClick={busy ? undefined : onClose}
      style={{ position: "fixed", inset: 0, zIndex: 3400, background: "rgba(15,23,42,.5)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <Card onClick={(e) => e.stopPropagation()} as="div" style={{ maxWidth: 520, width: "100%", display: "flex", flexDirection: "column", gap: 12, maxHeight: "92vh", overflowY: "auto" }}>
        <div style={{ fontSize: 20, fontWeight: 700, color: C.ink }}>Send the price change to Meesho</div>
        <div style={{ fontSize: 13, color: C.ink2, lineHeight: 1.5 }}>
          {what} — {rows} row{rows === 1 ? "" : "s"}. The sheet is uploaded to the business's Meesho account and attached to a
          Support ticket, as the panel does it. Meesho checks the sheet and changes the prices from the ticket.
        </div>

        {result?.ok ? (
          <Alert tone="good">
            <b>Sent to Meesho for {result.run?.business_name}</b>
            <div style={{ marginTop: 4 }}>{result.run?.message}</div>
            {result.skipped?.length > 0 && <div style={{ marginTop: 4, fontSize: 13 }}>Left out: {result.skipped.map((s) => `${s.sku_id} (${s.why})`).join("; ")}</div>}
          </Alert>
        ) : (
          <>
            {!info ? <Loading /> : (
              field("Which business is this price change for?", (
                <Select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!lockBusiness}>
                  {!lockBusiness && <option value="">— choose the business —</option>}
                  {businesses.map((b) => <option key={b.id} value={b.id} disabled={!b.connected}>{b.name}{b.connected ? "" : " (Meesho not connected)"}</option>)}
                </Select>
              ))
            )}
            {field("Description", <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} style={{ resize: "vertical" }} />)}
            {field("Why do you want to change the price?", (
              <Select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })}>
                {(info?.reasons || [{ key: "raw_material_cost_increase", label: "Increase in raw material costs temporarily" }])
                  .map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </Select>
            ))}
            <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
              {field("Callback number", <Input inputMode="numeric" value={form.callback_number} placeholder="10 digits"
                onChange={(e) => setForm({ ...form, callback_number: e.target.value })} />)}
              {field("Email for Meesho's reply", <Input type="email" value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })} />)}
            </div>
            {result && !result.ok && (
              <Alert tone="bad">
                {result.error || "Meesho refused it."}
                {result.skipped?.length > 0 && <div style={{ fontWeight: 500, marginTop: 4 }}>Left out: {result.skipped.map((s) => `${s.sku_id} (${s.why})`).join("; ")}</div>}
              </Alert>
            )}
          </>
        )}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <Button onClick={onClose} disabled={busy} >{result?.ok ? "Done" : "Cancel"}</Button>
          {!result?.ok && (
            <Button onClick={go} disabled={!ready || busy} variant="primary">
              {busy ? <><Spinner size={13} />Uploading & raising the ticket…</>
                : chosen ? `📨 Send to Meesho for ${chosen.name}` : "Choose the business first"}
            </Button>
          )}
        </div>
      </Card>
    </div>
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
    <Card pad={false}>
      <div style={{ padding: "10px 14px", fontWeight: 600, fontSize: 14, borderBottom: `1px solid ${C.sunken}` }}>Price changes sent to Meesho</div>
      {tickets.map((t) => (
        <div key={t.id} style={{ padding: "8px 14px", borderBottom: `1px solid ${C.sunken}`, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
          <Badge tone={t.status === "OK" ? "good" : t.status === "FAILED" ? "bad" : "info"}>{t.status === "OK" ? (t.ticket ? `Ticket ${t.ticket}` : "Sent") : t.status === "FAILED" ? "Refused" : "Sending"}</Badge>
          <b>{t.business_name}</b>
          <span style={{ color: C.ink2 }}>{t.what} · {t.rows} rows</span>
          <span style={{ color: C.muted, flex: 1, minWidth: 200 }}>{t.status === "OK" ? "" : t.message}</span>
          <span style={{ color: C.faint, whiteSpace: "nowrap" }}>{t.at ? new Date(t.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}{t.by ? ` · ${t.by}` : ""}</span>
        </div>
      ))}
    </Card>
  );
}
