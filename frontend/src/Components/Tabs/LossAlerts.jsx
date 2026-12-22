import React, { useCallback, useEffect, useState } from "react";
import { Alert, Badge, Button, Card, Code, Columns, Field, Input, Modal, Stack, Switch, Thumb, ago, confirm, inr, num } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Selling at a loss (GET meesho-orders/loss-alerts/): each SKU whose labels were
 * made while its price on Meesho pays less than it costs (SKU Pricing's final
 * price) — checked by the server every time labels are saved. Admins pause it on
 * Meesho from here (its losing listings go off sale), let it keep selling, or
 * turn on auto-pause. An alert closes by itself when the price or cost changes
 * so nothing loses, and shows Paused once Meesho has it paused.
 *
 * emptyHint: show the panel (and the auto-pause switch) even with nothing to
 * say — the Overview does; Ready to ship shows it only when there's an alert.
 */

const STATE = {
  OPEN: ["bad", "Selling at a loss"], PAUSING: ["warn", "Pausing on Meesho"], PAUSED: ["neutral", "Paused on Meesho"], FIXED: ["good", "Fixed"], DISMISSED: ["neutral", "Kept selling"],
};
const s = (n, one, many) => `${num(n)} ${n === 1 ? one : many || `${one}s`}`;
const money = (v) => inr(v, v % 1 ? 2 : 0);

export function LossAlerts({ emptyHint = false }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [showClosed, setShowClosed] = useState(false);
  const [keeping, setKeeping] = useState(null);   // the alert being dismissed, while its reason is asked
  const [why, setWhy] = useState("");

  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/loss-alerts/`).catch(() => null);
    if (res?.ok) setD(await res.json());
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  const post = async (key, path, body, ask) => {
    if (ask && !(await confirm(ask))) return;
    setBusy(key); setError(null);
    try {
      const res = await fetch(`${API}/meesho-orders/loss-alerts/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) setError(r.error || "That didn't work. Try again.");
      await load();
    } catch { setError("Couldn't reach the server. Check your connection."); }
    finally { setBusy(null); }
  };

  if (!d) return null;
  const active = d.alerts.filter((a) => a.state === "OPEN" || a.state === "PAUSING");
  const closed = d.alerts.filter((a) => !(a.state === "OPEN" || a.state === "PAUSING"));
  if (!emptyHint && !active.length) return null;

  const askPause = (a) => ({ title: `Pause ${a.sku} on Meesho?`, action: "Pause", danger: true,
    body: `Its ${s((a.listings || []).length, "listing")} selling below cost ${(a.listings || []).length === 1 ? "goes" : "go"} off sale. To sell it again, raise its price and give it stock in Meesho inventory.` });
  const table = (rows) => (
    <Columns rows={rows} rowKey={(a) => a.id} minWidth={d.can_act ? 900 : 720} cols={[
      { label: "SKU id", render: (a) => (
        <span className="ui-product"><Thumb src={a.image} size={40} /><span className="ui-product__text"><Code wrap>{a.sku}</Code><span className="ui-product__meta">{[a.business_name, a.parent].filter(Boolean).join(", ")}</span>
          {a.listings?.length > 0 && <span className="ui-product__meta">{a.listings.length === 1 ? "Catalog" : "Catalogs"} {a.listings.map((l) => l.catalog_id).join(", ")}</span>}</span></span>
      ) },
      { label: "Meesho pays", num: true, render: (a) => <>{inr(a.payout)}<div className="ui-small ui-muted">of {inr(a.price)}{a.listings?.length > 1 ? ", the lowest price" : ""}</div></> },
      { label: "It costs", num: true, render: (a) => money(a.cost) },
      { label: "Loss a unit", num: true, strong: true, tone: "bad", render: (a) => money(a.loss_per_unit) },
      { label: "Lost so far", num: true, render: (a) => <>{inr(a.loss)}<div className="ui-small ui-muted">{s(a.orders, "order")}{a.units !== a.orders ? `, ${s(a.units, "unit")}` : ""}</div></> },
      { label: "Status", render: (a) => { const [tone, label] = STATE[a.state] || ["neutral", a.state]; return <><Badge tone={tone}>{label}</Badge><div className="ui-small ui-muted">Since {ago(a.created_at)}{a.note ? `. ${a.note}` : ""}{a.acted_by ? ` (${a.acted_by})` : ""}</div></>; } },
      ...(d.can_act ? [{ label: "", num: true, render: (a) => a.state === "OPEN" && (
        <span className="ui-actions ui-actions--end" style={{ flexWrap: "nowrap" }}>
          <Button size="sm" variant="danger" disabled={!!busy} loading={busy === `p${a.id}`} onClick={() => post(`p${a.id}`, `${a.id}/pause/`, {}, askPause(a))}>Pause</Button>
          <Button size="sm" variant="quiet" disabled={!!busy} onClick={() => { setKeeping(a); setWhy(""); }}>Keep selling</Button>
        </span>
      ) }] : []),
    ]} />
  );

  return (
    <Card pad={false} title="Selling at a loss"
      desc={d.open ? `${s(d.open, "SKU")} selling below cost, about ${inr(d.open_loss)} lost on the orders labelled` : active.length ? "Being paused on Meesho" : "Every SKU in the labels made sells above its cost"}
      actions={d.can_act ? <Switch label="Pause them without asking" title="As soon as labels show a SKU selling below cost, pause its losing listings on Meesho" checked={!!d.auto_pause} disabled={busy === "auto"} onChange={(on) => post("auto", "auto/", { on })} />
        : d.auto_pause && <Badge>Paused without asking</Badge>}>
      {(error || !active.length) && (
        <div className="ui-card__body">
          <Stack gap={10}>
            {error && <Alert tone="bad">{error}</Alert>}
            {!active.length && (
              <p className="ui-small ui-muted">
                Each time labels are made, the price of every SKU on them, less what Meesho keeps (about {Math.round((d.share_default || 0.97) * 100)}% is paid out), is checked against its cost in SKU pricing.
                One that sells below cost is listed here and sent on Telegram, WhatsApp or email.
              </p>
            )}
          </Stack>
        </div>
      )}
      {active.length > 0 && table(active)}
      {closed.length > 0 && <div className="ui-foot"><Button size="sm" onClick={() => setShowClosed((v) => !v)}>{showClosed ? "Hide closed" : `Closed in the last week (${closed.length})`}</Button></div>}
      {showClosed && closed.length > 0 && table(closed)}
      <Modal open={!!keeping} size="sm" onClose={() => setKeeping(null)} title={`Keep selling ${keeping?.sku} at a loss?`} desc="You're alerted again only if it starts losing more."
        footer={<><Button onClick={() => setKeeping(null)}>Cancel</Button><Button variant="primary" onClick={() => { post(`d${keeping.id}`, `${keeping.id}/dismiss/`, { note: why }); setKeeping(null); }}>Keep selling</Button></>}>
        <Field label="Why" optional><Input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. clearing old stock" /></Field>
      </Modal>
    </Card>
  );
}
