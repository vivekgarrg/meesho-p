import React, { useState, useEffect, useCallback } from "react";
import { Badge, Button, C, Card, R, ago, confirm, inr, num } from "../../ui";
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
  OPEN: { label: "Selling at a loss", tone: "bad" },
  PAUSING: { label: "Pausing on Meesho…", tone: "warn" },
  PAUSED: { label: "Paused on Meesho", tone: "neutral" },
  FIXED: { label: "Fixed", tone: "good" },
  DISMISSED: { label: "Kept selling", tone: "neutral" },
};
const s = (n, one, many) => `${num(n)} ${n === 1 ? one : many || `${one}s`}`;

export function LossAlerts({ emptyHint = false }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`${API}/meesho-orders/loss-alerts/`).catch(() => null);
    if (res?.ok) setD(await res.json());
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  const post = async (key, path, body, confirmText) => {
    if (confirmText && !(await confirm(confirmText))) return;
    setBusy(key); setError(null);
    try {
      const res = await fetch(`${API}/meesho-orders/loss-alerts/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) setError(r.error || "That didn't work — try again.");
      await load();
    } catch { setError("Network error."); }
    finally { setBusy(null); }
  };

  if (!d) return null;
  const active = d.alerts.filter((a) => a.state === "OPEN" || a.state === "PAUSING");
  const closed = d.alerts.filter((a) => !(a.state === "OPEN" || a.state === "PAUSING"));
  if (!emptyHint && !active.length) return null;

  const subtitle = d.open
    ? `${s(d.open, "SKU")} selling below cost · about ${inr(d.open_loss)} lost on the orders labelled`
    : active.length ? "Being paused on Meesho" : "Every SKU in the labels made sells above its cost";

  return (
    <Card title={d.open ? "Selling at a loss" : "Selling at a loss"} desc={subtitle}
      actions={d.can_act ? (
        <label title="As soon as labels show a SKU selling below cost, pause its losing listings on Meesho without asking"
          style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: C.ink2, cursor: "pointer", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={!!d.auto_pause} disabled={busy === "auto"}
            onChange={(e) => post("auto", "auto/", { on: e.target.checked })} />
          Pause on Meesho by itself
        </label>
      ) : (d.auto_pause ? <span style={{ fontSize: 12, color: C.muted }}>Auto-pause on</span> : null)}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {error && <div role="alert" style={{ fontSize: 13, fontWeight: 600, color: C.bad }}>{error}</div>}
        {!active.length && (
          <div style={{ fontSize: 13, color: C.muted }}>
            Each time labels are made, every SKU on them is checked: its price on Meesho, less what Meesho keeps
            (about {Math.round((d.share_default || 0.97) * 100)}% is paid out), against its cost on SKU Pricing.
            One selling below cost shows here and is sent on Telegram / WhatsApp / email.
          </div>
        )}
        {active.map((a) => <Alert key={a.id} a={a} canAct={d.can_act} busy={busy} post={post} />)}
        {closed.length > 0 && (
          <>
            <Button onClick={() => setShowClosed((v) => !v)} size="sm" style={{ alignSelf: "flex-start" }}>
              {showClosed ? "Hide closed" : `Closed in the last week (${closed.length})`}
            </Button>
            {showClosed && closed.map((a) => <Alert key={a.id} a={a} canAct={d.can_act} busy={busy} post={post} />)}
          </>
        )}
      </div>
    </Card>
  );
}

function Alert({ a, canAct, busy, post }) {
  const st = STATE[a.state] || { label: a.state, tone: "neutral" };
  const open = a.state === "OPEN";
  const listings = a.listings || [];
  return (
    <div style={{ display: "flex", gap: 10, padding: "9px 10px", borderRadius: R.md, minWidth: 0,
      border: `1px solid ${open ? C.badLine : C.line}`, background: open ? C.badSoft : "transparent" }}>
      {a.image
        ? <img src={a.image} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: R.md, objectFit: "cover", flexShrink: 0, background: C.sunken }} />
        : <span style={{ width: 44, height: 44, borderRadius: R.md, background: C.sunken, flexShrink: 0 }} />}
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1, fontSize: 13 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ color: C.ink, wordBreak: "break-all" }}>{a.sku}</b>
          <Badge tone={st.tone}>{st.label}</Badge>
          <span style={{ color: C.muted }}>{a.business_name}{a.parent ? ` · ${a.parent}` : ""}</span>
        </div>
        <div style={{ color: C.ink }}>
          Meesho price <b>{inr(a.price)}</b>{listings.length > 1 ? ` (lowest of ${listings.length} listings)` : ""} → Meesho pays ~<b>{inr(a.payout)}</b>
          {" · "}costs <b>{inr(a.cost, a.cost % 1 ? 2 : 0)}</b>
          {" · "}<b style={{ color: C.bad }}>loses {inr(a.loss_per_unit, a.loss_per_unit % 1 ? 2 : 0)} a unit</b>
        </div>
        <div style={{ color: C.ink2 }}>
          {s(a.orders, "order")} labelled{a.units !== a.orders ? ` (${s(a.units, "unit")})` : ""} · about {inr(a.loss)} lost · since {ago(a.created_at)}
          {listings.length > 0 && <> · catalog{listings.length === 1 ? "" : "s"} {listings.map((l) => l.catalog_id).join(", ")}</>}
        </div>
        {a.note && <div style={{ color: C.muted }}>{a.note}{a.acted_by ? ` — ${a.acted_by}` : ""}</div>}
        {canAct && open && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
            <Button disabled={!!busy} variant="danger" size="sm"
              onClick={() => post(`p${a.id}`, `${a.id}/pause/`, {},
                `Pause ${a.sku} on Meesho?\n\nIts ${s(listings.length, "listing")} selling below cost go${listings.length === 1 ? "es" : ""} off sale. ` +
                "To sell it again, raise its price and give it stock on Meesho Inventory.")}>
              {busy === `p${a.id}` ? "Pausing…" : "Pause on Meesho"}
            </Button>
            <Button disabled={!!busy} size="sm"
              onClick={() => {
                const note = window.prompt(`Keep selling ${a.sku} at a loss? Say why (optional) — it's alerted again only if it starts losing more.`, "");
                if (note !== null) post(`d${a.id}`, `${a.id}/dismiss/`, { note });
              }}>
              Keep selling
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
