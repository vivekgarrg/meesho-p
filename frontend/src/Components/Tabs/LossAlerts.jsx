import React, { useState, useEffect, useCallback } from "react";
import { API, C, btn, Tag } from "../../App";
import { Panel, inr, num, ago } from "./MeeshoUI";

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
  OPEN: { label: "Selling at a loss", variant: "red" },
  PAUSING: { label: "Pausing on Meesho…", variant: "amber" },
  PAUSED: { label: "Paused on Meesho", variant: "gray" },
  FIXED: { label: "Fixed", variant: "green" },
  DISMISSED: { label: "Kept selling", variant: "gray" },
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
    if (confirmText && !window.confirm(confirmText)) return;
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
    <Panel title={d.open ? "⚠ Selling at a loss" : "Selling at a loss"} subtitle={subtitle}
      action={d.can_act ? (
        <label title="As soon as labels show a SKU selling below cost, pause its losing listings on Meesho without asking"
          style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, color: C.gray700, cursor: "pointer", whiteSpace: "nowrap" }}>
          <input type="checkbox" checked={!!d.auto_pause} disabled={busy === "auto"}
            onChange={(e) => post("auto", "auto/", { on: e.target.checked })} />
          Pause on Meesho by itself
        </label>
      ) : (d.auto_pause ? <span style={{ fontSize: 12, color: C.gray500 }}>Auto-pause on</span> : null)}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {error && <div role="alert" style={{ fontSize: 12.5, fontWeight: 700, color: C.red }}>{error}</div>}
        {!active.length && (
          <div style={{ fontSize: 12.5, color: C.gray500 }}>
            Each time labels are made, every SKU on them is checked: its price on Meesho, less what Meesho keeps
            (about {Math.round((d.share_default || 0.97) * 100)}% is paid out), against its cost on SKU Pricing.
            One selling below cost shows here and is sent on Telegram / WhatsApp / email.
          </div>
        )}
        {active.map((a) => <Alert key={a.id} a={a} canAct={d.can_act} busy={busy} post={post} />)}
        {closed.length > 0 && (
          <>
            <button onClick={() => setShowClosed((v) => !v)} style={{ ...btn("ghost", "sm"), alignSelf: "flex-start" }}>
              {showClosed ? "Hide closed" : `Closed in the last week (${closed.length})`}
            </button>
            {showClosed && closed.map((a) => <Alert key={a.id} a={a} canAct={d.can_act} busy={busy} post={post} />)}
          </>
        )}
      </div>
    </Panel>
  );
}

function Alert({ a, canAct, busy, post }) {
  const st = STATE[a.state] || { label: a.state, variant: "gray" };
  const open = a.state === "OPEN";
  const listings = a.listings || [];
  return (
    <div style={{ display: "flex", gap: 10, padding: "9px 10px", borderRadius: 10, minWidth: 0,
      border: `1px solid ${open ? C.redBorder : C.gray200}`, background: open ? C.redLight : "transparent" }}>
      {a.image
        ? <img src={a.image} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover", flexShrink: 0, background: C.gray100 }} />
        : <span style={{ width: 44, height: 44, borderRadius: 8, background: C.gray100, flexShrink: 0 }} />}
      <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0, flex: 1, fontSize: 12.5 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <b style={{ color: C.gray900, wordBreak: "break-all" }}>{a.sku}</b>
          <Tag variant={st.variant}>{st.label}</Tag>
          <span style={{ color: C.gray500 }}>{a.business_name}{a.parent ? ` · ${a.parent}` : ""}</span>
        </div>
        <div style={{ color: C.gray800 }}>
          Meesho price <b>{inr(a.price)}</b>{listings.length > 1 ? ` (lowest of ${listings.length} listings)` : ""} → Meesho pays ~<b>{inr(a.payout)}</b>
          {" · "}costs <b>{inr(a.cost, a.cost % 1 ? 2 : 0)}</b>
          {" · "}<b style={{ color: C.red }}>loses {inr(a.loss_per_unit, a.loss_per_unit % 1 ? 2 : 0)} a unit</b>
        </div>
        <div style={{ color: C.gray600 }}>
          {s(a.orders, "order")} labelled{a.units !== a.orders ? ` (${s(a.units, "unit")})` : ""} · about {inr(a.loss)} lost · since {ago(a.created_at)}
          {listings.length > 0 && <> · catalog{listings.length === 1 ? "" : "s"} {listings.map((l) => l.catalog_id).join(", ")}</>}
        </div>
        {a.note && <div style={{ color: C.gray500 }}>{a.note}{a.acted_by ? ` — ${a.acted_by}` : ""}</div>}
        {canAct && open && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 2 }}>
            <button disabled={!!busy} style={btn("danger", "sm")}
              onClick={() => post(`p${a.id}`, `${a.id}/pause/`, {},
                `Pause ${a.sku} on Meesho?\n\nIts ${s(listings.length, "listing")} selling below cost go${listings.length === 1 ? "es" : ""} off sale. ` +
                "To sell it again, raise its price and give it stock on Meesho Inventory.")}>
              {busy === `p${a.id}` ? "Pausing…" : "Pause on Meesho"}
            </button>
            <button disabled={!!busy} style={btn("ghost", "sm")}
              onClick={() => {
                const note = window.prompt(`Keep selling ${a.sku} at a loss? Say why (optional) — it's alerted again only if it starts losing more.`, "");
                if (note !== null) post(`d${a.id}`, `${a.id}/dismiss/`, { note });
              }}>
              Keep selling
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
