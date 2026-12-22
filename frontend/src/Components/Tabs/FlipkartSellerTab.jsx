import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge as UiBadge, Button, C, Card, EmptyState, Input, Loading, MONO, R, Select, Stat, StatGrid, confirm, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { LatestLabels } from "./MeeshoAutomation";
import { AcceptMode } from "../shared/AcceptMode";

/*
 * Flipkart → Seller Hub: connect the business's Flipkart Seller Hub login
 * (password, then the OTP Flipkart sends — it asks for one at every login), and
 * see its dashboard as last read. The session lives on the server, encrypted;
 * the sync reads it every 10 minutes, which keeps it alive. When Flipkart ends
 * it the server logs in again by itself and the OTP is sent (again, while nobody
 * enters it); a banner on every page asks for it (FlipkartLoginBanner). Server: flipkart_seller.py.
 * Orders and payments go into the Flipkart tables and are reconciled: flipkart_sync.py.
 */

const STATUS = {
  ACTIVE: { label: "Connected", fg: C.good, bg: C.goodSoft },
  OTP_SENT: { label: "Waiting for the OTP", fg: C.warn, bg: C.warnLine },
  EXPIRED: { label: "Session ended — log in again", fg: C.bad, bg: C.badSoft },
  FAILED: { label: "Login refused", fg: C.bad, bg: C.badSoft },
  NEW: { label: "Connecting…", fg: C.ink2, bg: C.sunken },
};
const GROUPS = [["sales", "Sales"], ["impressions", "Impressions"], ["out_of_stock", "Out of stock"]];
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "never");
// Seller Hub's own names for its figures, in words.
const NAMES = {
  gross_units: "units", gross_gmv: "sales value", impressions_latest: "impressions (latest day)",
  impressions_prev: "impressions (day before)", bring_listing_instock: "listings to bring back in stock",
  potential_loss: "potential loss",
};
const pretty = (label) => label.split(" · ").map((p) => NAMES[p] || p.replace(/_/g, " ")).join(" · ");
const value = (label, v) => (/gmv|value/i.test(label) ? `₹${Number(v).toLocaleString("en-IN")}` : Number(v).toLocaleString("en-IN"));

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/flipkart-seller/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: j };
}

function Badge({ status }) {
  const s = STATUS[status] || { label: "Not connected", fg: C.ink2, bg: C.sunken };
  return <span style={{ fontSize: 12, fontWeight: 600, color: s.fg, background: s.bg, padding: "4px 10px", borderRadius: R.full, whiteSpace: "nowrap" }}>{s.label}</span>;
}

/** Password (and pickup location) → Flipkart sends an OTP. */
function ConnectForm({ d, onDone, setErr }) {
  const [username, setUsername] = useState(d.username || "");
  const [password, setPassword] = useState("");
  const [location, setLocation] = useState(d.location_id || "");
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const r = await call("connect/", "POST", { business: d.business, username, password, location_id: location });
    setBusy(false);
    if (!r.ok) setErr(r.data.error || "Couldn't start the login.");
    onDone(r.data);
  };
  return (
    <form onSubmit={submit} style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))", alignItems: "end" }}>
      <label style={lbl}>Seller Hub mobile number (or email)
        <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" inputMode="tel" required />
      </label>
      <label style={lbl}>Password {d.username ? <span style={{ fontWeight: 500, color: C.faint }}>(leave blank to use the saved one)</span> : null}
        <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required={!d.username} />
      </label>
      <label style={lbl}>Pickup location id <span style={{ fontWeight: 500, color: C.faint }}>(LOC…, optional)</span>
        <Input value={location} onChange={(e) => setLocation(e.target.value.trim())} placeholder="LOC…" mono />
      </label>
      <Button type="submit" disabled={busy} variant="primary">{busy ? "Sending…" : "Log in → send OTP"}</Button>
    </form>
  );
}

/** The OTP Flipkart sent to the phone. */
function OtpForm({ d, onDone, setErr }) {
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    const r = await call("otp/", "POST", { business: d.business, otp });
    setBusy(false);
    if (!r.ok) setErr(r.data.error || "OTP not accepted.");
    onDone(r.data);
  };
  const resend = async () => {
    setBusy(true); setErr(null);
    const r = await call("resend/", "POST", { business: d.business });
    setBusy(false);
    if (!r.ok) setErr(r.data.error || "Couldn't send a new OTP.");
    onDone(r.data);
  };
  return (
    <form onSubmit={submit} style={{ display: "flex", gap: 10, alignItems: "end", flexWrap: "wrap" }}>
      <label style={{ ...lbl, flex: "0 1 220px" }}>OTP sent to {d.username}
        <Input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code"
          autoFocus placeholder="6 digits" mono />
      </label>
      <Button type="submit" disabled={busy || otp.length < 4} variant="primary">{busy ? "Checking…" : "Verify"}</Button>
      <Button onClick={resend} disabled={busy} >Send a new OTP</Button>
    </form>
  );
}

const LOGIN_OUTCOME = {
  otp_sent: ["OTP sent", "#B45309"], logged_in: ["In — no OTP needed", "#15803D"], otp_accepted: ["OTP accepted", "#15803D"],
  otp_refused: ["OTP not accepted", C.bad], refused: ["Refused — no OTP sent", C.bad], unreachable: ["Flipkart not reached", C.bad],
};

/** The last logins and what Flipkart answered each — so an OTP that never came shows why. */
function LoginLog({ log }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 2, fontSize: 13 }}>
      <div style={{ fontWeight: 600, color: C.ink2 }}>Logins</div>
      {log.slice(0, 10).map((e, i) => {
        const [label, color] = LOGIN_OUTCOME[e.outcome] || [e.outcome, C.ink2];
        return (
          <div key={i} style={{ display: "flex", gap: 8, flexWrap: "wrap", borderTop: `1px solid ${C.sunken}`, padding: "4px 0" }}>
            <span style={{ color: C.muted, minWidth: 110 }}>{when(e.at)}</span>
            <b style={{ color }}>{label}</b>
            {e.by && <span style={{ color: C.muted }}>{e.by === "auto" ? "by itself" : `by ${e.by}`}</span>}
            {e.message && <span style={{ color: C.ink2, wordBreak: "break-word" }}>Flipkart: “{e.message}”</span>}
          </div>
        );
      })}
    </div>
  );
}

// Seller Hub's Forward Orders tabs. "To accept" and "Upcoming" are one list there (pendingToAccept):
// an order is upcoming until its dispatch-after time, then it's to accept.
const ORDER_TABS = [
  { key: "accept", label: "To accept", count: "pendingToAccept", list: "pendingToAccept", tone: C.warn },
  { key: "upcoming", label: "Upcoming", count: "upcoming", list: "pendingToAccept", tone: C.brand },
  { key: "pack", label: "To pack", count: "pendingToPack", list: "pendingToPack", tone: C.flipkart },
  { key: "dispatch", label: "To dispatch", count: "pendingToDispatch", list: "pendingToDispatch", tone: C.bad },
  { key: "transit", label: "In transit", count: "inTransit", list: "inTransit", tone: C.info },
  { key: "service", label: "Pending service", count: "pendingService", list: "pendingService", tone: C.muted },
  { key: "completed", label: "Completed", count: "completed", list: null, tone: C.good },
];
const istDate = (s) => (s ? new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}+05:30`) : null);   // Seller Hub's times are IST
const dayTime = (s) => { const d = istDate(s); return d ? d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—"; };
const isUpcoming = (o) => { const d = istDate(o.dispatch_after); return !!d && d > new Date(); };

/** Seller Hub's Forward Orders, as last read: a tile per tab, the SKUs to pack, and the orders. */
function FlipkartOrders({ accounts, mobile }) {
  const [tab, setTab] = useState("dispatch");
  const [q, setQ] = useState("");
  const [biz, setBiz] = useState(null);          // one business, or all of them
  const read = accounts.filter((a) => a.orders_at);
  const shown = read.filter((a) => !biz || a.business === biz);
  // Every business's orders together (as Meesho's), each order marked with its business.
  const counts = {};
  const tabs = {};
  for (const a of shown) {
    for (const [k, v] of Object.entries(a.orders?.counts || {})) counts[k] = (counts[k] || 0) + v;
    for (const [k, v] of Object.entries(a.orders?.tabs || {})) tabs[k] = [...(tabs[k] || []), ...v.map((r) => ({ ...r, business_name: a.business_name }))];
  }
  const o = { cut: shown.flatMap((a) => a.orders?.cut || []) };
  const ordersAt = shown.map((a) => a.orders_at).sort()[0];
  const t = ORDER_TABS.find((x) => x.key === tab);
  const base = t.list ? (tabs[t.list] || []) : [];
  const listed = t.key === "accept" ? base.filter((x) => !isUpcoming(x)) : t.key === "upcoming" ? base.filter(isUpcoming) : base;
  const needle = q.trim().toLowerCase();
  const rows = listed.filter((x) => !needle || [x.order_id, x.tracking_id, ...x.items.map((i) => `${i.sku} ${i.title}`)]
    .some((v) => String(v || "").toLowerCase().includes(needle)));
  const bySku = {};
  for (const r of listed) for (const i of r.items) {
    const k = i.sku || i.title;
    bySku[k] = bySku[k] || { sku: k, image: i.image, qty: 0, orders: 0 };
    bySku[k].qty += i.qty; bySku[k].orders += 1;
  }
  const skus = Object.values(bySku).sort((a, b) => b.qty - a.qty);
  const now = new Date();
  if (!read.length) return null;
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700, fontSize: 16, color: C.ink, flex: 1 }}>Flipkart orders</span>
        <span style={{ fontSize: 12, color: C.faint }}>read {when(ordersAt)}</span>
      </div>
      {read.length > 1 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <Button onClick={() => setBiz(null)} aria-pressed={!biz} variant={biz ? "secondary" : "primary"} size="sm">All businesses</Button>
          {read.map((a) => (
            <Button key={a.business} onClick={() => setBiz(biz === a.business ? null : a.business)} aria-pressed={biz === a.business}
 variant={biz === a.business ? "primary" : "secondary"} size="sm">
              {a.business_name} · {(a.orders?.counts?.pendingToDispatch || 0) + (a.orders?.counts?.pendingToPack || 0)} to ship</Button>
          ))}
        </div>
      )}
      <div role="tablist" aria-label="Order tabs" style={{ display: "grid", gap: 8, gridTemplateColumns: mobile ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fill, minmax(140px, 1fr))" }}>
        {ORDER_TABS.map((x) => (
          <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => setTab(x.key)}
            style={{ textAlign: "left", cursor: "pointer", borderRadius: R.lg, padding: "10px 12px", minWidth: 0,
              border: `2px solid ${tab === x.key ? x.tone : C.line}`, background: tab === x.key ? C.surface : C.subtle }}>
            <div style={{ fontSize: 24, fontWeight: 700, color: C.ink, fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>{counts[x.count] ?? 0}</div>
            <div style={{ fontSize: 13, fontWeight: 600, color: x.tone }}>{x.label}</div>
          </button>
        ))}
      </div>
      {(o.cut || []).length > 0 && <div style={{ fontSize: 13, color: C.warn }}>Some tabs have more orders than are read here — Seller Hub has them all.</div>}
      {!t.list ? (
        <div style={{ fontSize: 13, color: C.muted }}>Completed orders are counted only.</div>
      ) : (
        <>
          {skus.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 6 }}>By SKU</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {skus.map((x) => (
                  <button key={x.sku} onClick={() => setQ(q === x.sku ? "" : x.sku)} aria-pressed={q === x.sku}
                    style={{ display: "inline-flex", gap: 6, alignItems: "center", border: `1px solid ${q === x.sku ? t.tone : C.line}`, background: C.surface,
                      borderRadius: R.full, padding: "3px 10px 3px 3px", cursor: "pointer", maxWidth: "100%" }}>
                    {x.image ? <img src={x.image} alt="" style={{ width: 24, height: 24, borderRadius: R.full, objectFit: "cover" }} /> : null}
                    <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.sku}</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: t.tone }}>×{x.qty}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order id, SKU, tracking id…" aria-label="Search orders" />
          <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, overflow: "hidden" }}>
            {rows.length === 0 ? <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: C.muted }}>No orders here.</div> : rows.map((r) => {
              const by = istDate(r.dispatch_by);
              const late = by && by < now && ["pendingToPack", "pendingToDispatch", "pendingToAccept"].includes(r.tab);
              const today = by && by.toDateString() === now.toDateString();
              return (
                <div key={r.shipment_id || r.order_id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "9px 12px", borderBottom: `1px solid ${C.sunken}`, minWidth: 0 }}>
                  {r.items[0]?.image ? <img src={r.items[0].image} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: R.md, objectFit: "cover", flexShrink: 0 }} />
                    : <div style={{ width: 44, height: 44, borderRadius: R.md, background: C.sunken, flexShrink: 0 }} />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    {r.items.map((i) => (
                      <div key={i.sku + i.fsn} style={{ fontSize: 13, fontWeight: 600, color: C.ink, wordBreak: "break-word" }}>
                        <span style={{ fontFamily: MONO }}>{i.sku}</span>
                        <span style={{ marginLeft: 6, color: i.qty > 1 ? C.onBrand : C.flipkart, background: i.qty > 1 ? C.bad : C.infoSoft, borderRadius: R.sm, padding: "0 6px", fontSize: 13 }}>×{i.qty}</span>
                      </div>
                    ))}
                    <div style={{ fontSize: 12, color: C.muted, marginTop: 2, wordBreak: "break-all" }}>
                      {[read.length > 1 && !biz && r.business_name, r.order_id, r.tracking_id && `${r.courier || "Courier"} ${r.tracking_id}`, r.tier].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0, maxWidth: "38%", fontSize: 12, color: C.ink2, lineHeight: 1.5 }}>
                    {r.price != null && <div style={{ fontWeight: 700, fontSize: 13, color: C.ink }}>₹{Number(r.price).toLocaleString("en-IN")}</div>}
                    {r.tab === "pendingToAccept" && isUpcoming(r)
                      ? <div>from {dayTime(r.dispatch_after)}</div>
                      : <div style={{ fontWeight: late || today ? 600 : 500, color: late ? C.bad : today ? C.warn : C.ink2 }}>
                          {late ? "late · " : ""}dispatch by {dayTime(r.dispatch_by)}</div>}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Card>
  );
}

// ── Acting on the orders: accept, then (labels printed in Seller Hub) mark RTD ───────────
const STAGE_INFO = {
  accept: { title: "To accept", verb: "Accept", path: "accept/", tone: C.warn },
  label: { title: "Labels to print", tone: C.brand },
  rtd: { title: "Ready to mark RTD", verb: "Mark RTD", path: "rtd/", tone: C.bad },
};

function FlipkartActions({ accounts, mobile, onState }) {
  const [biz, setBiz] = useState(accounts[0]?.business);
  const [w, setW] = useState(null);
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const name = accounts.find((a) => a.business === biz)?.business_name || "";
  const check = useCallback(async () => {
    if (!biz) return;
    setBusy("check"); setMsg(null);
    const r = await call(`actions/?business=${biz}`);
    setBusy(null);
    if (r.ok) setW(r.data); else { setW(null); setMsg({ bad: true, text: r.data.error || "Couldn't read Seller Hub." }); }
  }, [biz]);
  useEffect(() => { setW(null); check(); }, [check]);
  if (!accounts.length) return null;

  const act = async (stage, groups) => {
    const info = STAGE_INFO[stage];
    const list = groups || w[stage].filter((g) => stage !== "accept" || !g.missing_dimensions);
    const n = list.reduce((t, g) => t + g.shipments, 0);
    if (!(await confirm(`${info.verb} ${n} Flipkart order${n === 1 ? "" : "s"} for ${name} in Seller Hub now?`))) return;
    setBusy(stage); setMsg(null);
    const r = await call(info.path, "POST", { business: biz, groups: groups ? groups.map((g) => g.group_id) : undefined });
    setBusy(null);
    if (r.data?.accounts) onState(r.data);
    if (!r.ok && r.status !== 207 && !r.data.results) { setMsg({ bad: true, text: r.data.error || `Couldn't ${info.verb.toLowerCase()}.` }); return; }
    const failed = (r.data.results || []).flatMap((x) => x.failed || []);
    const errors = r.data.errors || [];
    setMsg({ bad: failed.length > 0 || errors.length > 0,
      text: `${info.verb}: ${(r.data.shipments || 0) - failed.length} of ${r.data.shipments || 0} done.`
        + (failed.length ? ` Flipkart refused ${failed.length}: ${[...new Set(failed.map((f) => f.error))].join("; ")}.` : "")
        + (errors.length ? ` ${errors.join("; ")}` : "")
        + ((r.data.skipped || []).length ? ` ${r.data.skipped.length} group(s) have no package size — accept those in Seller Hub.` : "") });
    check();
  };

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700, fontSize: 16, color: C.ink, flex: 1 }}>Accept & mark RTD</span>
        <Button icon="refresh" onClick={check} disabled={!!busy} size="sm">{busy === "check" ? "Reading Seller Hub…" : "Check Seller Hub"}</Button>
      </div>
      {accounts.length > 1 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {accounts.map((a) => (
            <Button key={a.business} onClick={() => setBiz(a.business)} aria-pressed={biz === a.business}
 variant={biz === a.business ? "primary" : "secondary"} size="sm">{a.business_name}</Button>
          ))}
        </div>
      )}
      {msg && <div role="status" style={{ fontSize: 13, fontWeight: 600, color: msg.bad ? C.bad : C.good }}>{msg.bad ? "" : ""} {msg.text}</div>}
      {!w ? (busy === "check" && <Loading />) : (
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: mobile ? "1fr" : "repeat(3, minmax(0, 1fr))" }}>
          {Object.entries(STAGE_INFO).map(([stage, info]) => {
            const list = w[stage] || [];
            const n = list.reduce((t, g) => t + g.shipments, 0);
            return (
              <div key={stage} style={{ border: `1px solid ${C.line}`, borderRadius: R.lg, padding: 10, display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                  <span style={{ fontWeight: 700, color: C.ink, flex: 1 }}>{info.title}</span>
                  <span style={{ fontSize: 20, fontWeight: 700, color: info.tone, fontVariantNumeric: "tabular-nums" }}>{n}</span>
                </div>
                {stage === "label" && n > 0 && <div style={{ fontSize: 13, color: C.ink2 }}>Print these labels in Seller Hub; they then show under "Ready to mark RTD".</div>}
                {list.length === 0 ? <div style={{ fontSize: 13, color: C.muted }}>Nothing waiting.</div> : list.map((g) => (
                  <div key={`${g.group_id}-${g.dispatch_by || "breached"}`} style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 0 }}>
                    {g.items[0]?.image ? <img src={g.items[0].image} alt="" loading="lazy" style={{ width: 32, height: 32, borderRadius: R.sm, objectFit: "cover", flexShrink: 0 }} /> : null}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontFamily: MONO, fontSize: 13, fontWeight: 600, color: C.ink, wordBreak: "break-word" }}>{g.items.map((i) => i.sku).join(", ")} ×{g.shipments}</div>
                      <div style={{ fontSize: 12, color: g.missing_dimensions ? C.bad : C.muted }}>
                        {g.missing_dimensions ? "No package size — accept in Seller Hub" : g.breached ? "past dispatch-by — breached" : `dispatch by ${dayTime(g.dispatch_by)}`}</div>
                    </div>
                    {info.verb && !(stage === "accept" && g.missing_dimensions) && (
                      <Button onClick={() => act(stage, [g])} disabled={!!busy} size="sm">{info.verb}</Button>
                    )}
                  </div>
                ))}
                {info.verb && list.length > 1 && (
                  <Button onClick={() => act(stage)} disabled={!!busy} variant="primary" size="sm">
                    {busy === stage ? "Working…" : `${info.verb} all ${n}`}</Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// ── Payments: what Flipkart paid, matched against what it paid for ───────────────────────
const rupees = (v) => (v == null ? "—" : `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const day = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—");
const PAYOUT_STATE = {
  matched: { icon: "check", label: "Matches its orders", fg: C.good, bg: C.goodSoft },
  other_charges: { icon: "!", label: "Differs — upload the Settlement Report for its ads / fines", fg: C.warn, bg: C.warnLine },
  mismatch: { icon: "close", label: "Doesn't add up", fg: C.bad, bg: C.badSoft },
  not_read: { icon: "…", label: "Its orders not read yet", fg: C.ink2, bg: C.sunken },
  in_progress: { icon: "next", label: "On its way to the bank", fg: C.info, bg: C.infoSoft },
};
const ORDER_STATES = [
  ["paid", "Paid", "#15803D"], ["coming", "Payment coming", "#1D4ED8"], ["on_the_way", "Not delivered yet", "#475569"],
  ["delivered_unpaid", "Delivered, not paid", "#B91C1C"], ["returned", "Returned", "#B45309"], ["cancelled", "Cancelled", "#64748B"],
];

function FlipkartPayments({ accounts, mobile }) {
  const [biz, setBiz] = useState(accounts[0]?.business);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const stamp = accounts.find((a) => a.business === biz)?.sync_at;   // read again when the sync has written
  useEffect(() => {
    if (!biz) return;
    let live = true;
    setErr(null);
    call(`reconcile/?business=${biz}`).then((r) => {
      if (!live) return;
      if (r.ok) setD(r.data); else setErr(r.data.error || "Couldn't read the payments.");
    });
    return () => { live = false; };
  }, [biz, stamp]);
  if (!accounts.length) return null;
  const mine = d && d.business === biz ? d : null;
  const payouts = mine ? (showAll ? mine.payouts : mine.payouts.slice(0, 12)) : [];
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700, fontSize: 16, color: C.ink, flex: 1 }}>Flipkart payments</span>
        {mine && <span style={{ fontSize: 12, color: C.faint }}>last {mine.days} days · written to the tables {when(mine.sync_at)}</span>}
      </div>
      {accounts.length > 1 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {accounts.map((a) => (
            <Button key={a.business} onClick={() => setBiz(a.business)} aria-pressed={biz === a.business}
 variant={biz === a.business ? "primary" : "secondary"} size="sm">{a.business_name}</Button>
          ))}
        </div>
      )}
      {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}
      {!mine ? (!err && <Loading />) : (
        <>
          {mine.sync?.refused && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{mine.sync.message}</div>}
          <StatGrid>
            <Stat label="Paid to the bank" value={rupees(mine.totals.transferred)} sub={`${mine.payouts.filter((p) => p.status === "paid").length} transfers`} />
            <Stat label="On its way" value={rupees(mine.totals.in_progress)} tone="info" />
            <Stat label="Coming (next 30 days)" value={rupees(mine.totals.upcoming)} sub={`${mine.totals.upcoming_items} order items`} tone="info" />
            <Stat label="Transfers that match" value={`${mine.totals.matched} of ${mine.totals.matched + mine.totals.to_check}`} sub={mine.totals.to_check ? `${mine.totals.to_check} to check` : "all add up"} tone={mine.totals.to_check ? "warn" : "good"} />
          </StatGrid>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 6 }}>
              Order items since {day(mine.since)} · {mine.orders_total}</div>
            <StatGrid>
              {ORDER_STATES.map(([k, label, tone]) => (
                <Stat key={k} label={label} value={(mine.orders[k]?.count || 0).toLocaleString("en-IN")} sub={mine.orders[k]?.amount ? rupees(mine.orders[k].amount) : null} tone={tone} />
              ))}
            </StatGrid>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 6 }}>Transfers</div>
            <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, overflow: "hidden" }}>
              {payouts.length === 0 ? <div style={{ padding: 20, textAlign: "center", fontSize: 13, color: C.muted }}>No transfers read yet.</div> : payouts.map((p) => {
                const st = PAYOUT_STATE[p.state] || PAYOUT_STATE.not_read;
                return (
                  <div key={p.advice_id} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: mobile ? "wrap" : "nowrap", padding: "9px 12px", borderBottom: `1px solid ${C.sunken}`, minWidth: 0 }}>
                    <div style={{ width: mobile ? "auto" : 92, flexShrink: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 700, color: C.ink }}>{day(p.date)}</div>
                      <div style={{ fontSize: 12, color: C.muted, fontWeight: 600 }}>{p.type === "PREPAID" ? "Prepaid" : "Postpaid"}</div>
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, color: C.muted, fontFamily: MONO, wordBreak: "break-all" }}>{p.utr || `advice ${p.advice_id}`}</div>
                      {p.status === "paid" && (
                        <div style={{ fontSize: 13, color: C.ink2 }}>
                          {p.items} order items {rupees(p.items_amount)}{p.other_charges ? ` · other charges ${rupees(p.other_charges)}` : ""}
                          {(p.breakdown || []).filter((g) => g.group !== "orderItem" && g.amount).map((g) => ` · ${g.label} ${rupees(g.amount)}`).join("")}
                          {p.difference != null && Math.abs(p.difference) > 1 ? <b style={{ color: st.fg }}> · difference {rupees(p.difference)}</b> : null}
                        </div>
                      )}
                    </div>
                    <span title={st.label} style={{ fontSize: 12, fontWeight: 600, color: st.fg, background: st.bg, padding: "3px 9px", borderRadius: R.full, whiteSpace: mobile ? "normal" : "nowrap", maxWidth: mobile ? "100%" : 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {st.icon} {st.label}</span>
                    <div style={{ width: 92, textAlign: "right", fontWeight: 700, fontSize: 14, color: C.ink, fontVariantNumeric: "tabular-nums", flexShrink: 0 }}>{rupees(p.transfer)}</div>
                  </div>
                );
              })}
            </div>
            {mine.payouts.length > 12 && <Button onClick={() => setShowAll(!showAll)} size="sm" style={{ marginTop: 6 }}>{showAll ? "Show fewer" : `Show all ${mine.payouts.length}`}</Button>}
          </div>

          {mine.unpaid.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.bad, marginBottom: 6 }}>
                Delivered 20+ days ago, neither paid nor coming · {mine.unpaid_count}</div>
              <div style={{ border: `1px solid ${C.sunken}`, borderRadius: R.lg, overflow: "hidden" }}>
                {mine.unpaid.slice(0, 50).map((o) => (
                  <div key={o.order_item_id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 12px", borderBottom: `1px solid ${C.sunken}`, minWidth: 0 }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, fontFamily: MONO, wordBreak: "break-word" }}>{o.sku || "—"}</div>
                      <div style={{ fontSize: 12, color: C.muted, wordBreak: "break-all" }}>{o.order_id} · item {o.order_item_id} · ordered {day(o.order_date)}</div>
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: C.bad, flexShrink: 0 }}>{o.days} days</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

const lbl = { display: "flex", flexDirection: "column", gap: 5, fontSize: 13, fontWeight: 600, color: C.ink2, minWidth: 0 };

/** One business's Seller Hub login: where it stands, logging it in (password → OTP), and its dashboard. */
/** Every connected Flipkart account's pickup OTC (Seller Hub's "Get OTC"), together — read with each refresh. */
function FlipkartOtc({ accounts, mobile }) {
  const rows = accounts.filter((a) => a.connected || a.otc?.details?.length);
  if (!rows.length) return null;
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>Pickup OTC — all accounts</div>
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: mobile ? "1fr" : "repeat(auto-fill, minmax(260px, 1fr))" }}>
        {rows.map((a) => {
          const list = a.otc?.details || [];
          return (
            <div key={a.business} style={{ border: `1px solid ${a.connected ? C.line : C.badLine}`, borderRadius: R.lg, padding: "10px 12px", minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.ink2, display: "flex", justifyContent: "space-between", gap: 8 }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.business_name}</span>
                {!a.connected && <span style={{ color: C.bad }}>logged out</span>}
              </div>
              {list.length ? list.map((o, i) => (
                <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                  <span style={{ fontSize: 12, color: C.muted, textTransform: "capitalize" }}>{(o.type || "OTC").replace(/_/g, " ").toLowerCase()}</span>
                  <span style={{ fontSize: 24, fontWeight: 700, color: C.ink }}>{o.otc || "—"}</span>
                </div>
              )) : <div style={{ fontSize: 13, color: C.muted }}>{a.otc?.error || "No OTC read yet"}</div>}
              <div style={{ fontSize: 12, color: C.faint || C.muted }}>read {when(a.otc?.at)}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function AccountCard({ d, isAdmin, mobile, onState }) {
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [relogin, setRelogin] = useState(false);
  const got = (data) => { if (data?.accounts) { onState(data); setRelogin(false); } };
  const refresh = async () => {
    setBusy(true); setErr(null);
    const r = await call("refresh/", "POST", { business: d.business });
    setBusy(false);
    if (!r.ok) setErr(r.data.error || "Couldn't read Flipkart.");
    got(r.data);
  };
  const disconnect = async () => {
    if (!(await confirm(`Disconnect Flipkart for ${d.business_name}? Its saved login and session are deleted from the server.`))) return;
    const r = await call("", "DELETE", { business: d.business });
    if (!r.ok) setErr(r.data.error || "Couldn't disconnect.");
    got(r.data);
  };
  const showLogin = isAdmin && (!d.status || ["FAILED", "EXPIRED", "NEW"].includes(d.status) || relogin);
  const [open, setOpen] = useState(!d.connected);
  const groups = GROUPS.filter(([k]) => (d.summary?.[k] || []).length);

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontWeight: 700, fontSize: 16, color: C.ink, flex: "1 1 200px", minWidth: 0 }}>
          {d.business_name}
          {d.username && <span style={{ fontWeight: 500, fontSize: 13, color: C.muted }}> · {d.username}</span>}
        </span>
        <Badge status={d.status} />
        {d.status && <Button icon="down" onClick={() => setOpen(!open)} aria-expanded={open} size="sm">{open ? "Less" : "More"}</Button>}
      </div>
      {d.connected && groups.length > 0 && (
        <div style={{ display: "grid", gap: 8, gridTemplateColumns: mobile ? "repeat(2, minmax(0, 1fr))" : "repeat(auto-fill, minmax(150px, 1fr))" }}>
          {groups.flatMap(([k]) => d.summary[k]).map((t) => (
            <div key={t.label} style={{ border: `1px solid ${C.line}`, borderRadius: R.lg, padding: "8px 10px", minWidth: 0 }}>
              <div style={{ fontSize: 12, color: C.muted, fontWeight: 600, textTransform: "capitalize", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{pretty(t.label)}</div>
              <div style={{ fontSize: 20, fontWeight: 700, color: C.ink, fontVariantNumeric: "tabular-nums" }}>{value(t.label, t.value)}</div>
            </div>
          ))}
        </div>
      )}
      {d.status_message && <div style={{ fontSize: 13, color: d.status === "OTP_SENT" || d.status === "ACTIVE" ? C.warn : C.bad, fontWeight: 600 }}>
        {d.status === "ACTIVE" ? "Some figures couldn't be read: " : ""}{d.status_message}</div>}
      {d.connected && d.sync_at && (d.sync?.ok ? (
        <div style={{ fontSize: 13, color: C.muted }}>
          Written to the Flipkart tables {when(d.sync_at)}: {d.sync.orders_added || 0} new orders, {d.sync.orders_status_changed || 0} moved on,
          {" "}{d.sync.payments_added || 0} new payments, {d.sync.charges_added || 0} charges (ads, fines, TDS…), {d.sync.payouts_added || 0} new transfers,
          {" "}{d.sync.upcoming || 0} coming.{d.sync.payouts_left ? ` ${d.sync.payouts_left} older transfers still to read — they follow on the next runs.` : ""}</div>
      ) : d.sync?.message ? <div style={{ fontSize: 13, color: d.sync.refused ? C.bad : C.warn, fontWeight: 600 }}>Not written to the tables: {d.sync.message}</div> : null)}
      {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}
      {open && d.status && (
        <div style={{ display: "grid", gap: "4px 14px", gridTemplateColumns: mobile ? "1fr" : "repeat(3, minmax(0, 1fr))", fontSize: 13, color: C.ink2 }}>
          {d.seller_id && <span>Seller id: <b style={{ color: C.ink }}>{d.seller_id}</b></span>}
          <span>Pickup location: <b style={{ color: C.ink }}>{d.location_id || "not set"}</b></span>
          <span>Logged in: {when(d.last_login_at)}</span>
          <span>Last read: {when(d.last_check_at)}</span>
        </div>
      )}
      {open && (d.login_log || []).length > 0 && <LoginLog log={d.login_log} />}
      {!isAdmin && !d.connected && <div style={{ fontSize: 13, color: C.muted }}>Not connected — an admin connects Flipkart here.</div>}
      {isAdmin && d.status === "OTP_SENT" && !relogin && <OtpForm d={d} onDone={got} setErr={setErr} />}
      {showLogin && (open || !d.status) && <ConnectForm d={d} onDone={got} setErr={setErr} />}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {d.connected && <Button icon="refresh" onClick={refresh} disabled={busy} variant="primary" size="sm">{busy ? "Reading Flipkart…" : "Read now"}</Button>}
        {isAdmin && d.status && !showLogin && open && <Button onClick={() => setRelogin(true)} size="sm">Log in again</Button>}
        {isAdmin && relogin && <Button onClick={() => setRelogin(false)} size="sm">Cancel</Button>}
        {isAdmin && d.status && open && <Button onClick={disconnect} variant="danger" size="sm">Disconnect</Button>}
      </div>
    </Card>
  );
}

/**
 * Flipkart's side of Orders Panel: what's to accept, pack and dispatch on every
 * connected Seller Hub, as last read, with the same actions as on Seller Hub —
 * logins and payments stay on that page.
 */
/** Seller Hub's accounts as last read — read again every minute (the server reads Flipkart every 10). */
function useFlipkart(every = 60000) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok && Array.isArray(r.data.accounts)) { setD(r.data); setErr(null); }
    else setErr(r.data.error || r.data.detail || "Couldn't read Flipkart.");
  }, []);
  useEffect(() => {
    load();
    if (!every) return undefined;
    const t = setInterval(load, every);
    return () => clearInterval(t);
  }, [load, every]);
  return { d, setD, err, load };
}

const Waiting = ({ err }) => (err ? <Alert tone="bad">{err}</Alert> : <Loading />);

const NotConnected = () => (
  <Card>
    <EmptyState icon="key" title="No Flipkart Seller Hub connected yet" action={<Button to="/business-profile?section=flipkart" variant="primary" size="sm">Connect Flipkart</Button>}>
      Log in once under Business Settings → Flipkart setup, and orders and payments are read from there.
    </EmptyState>
  </Card>
);

/** Payments → Flipkart → On Flipkart now: paid, on its way and outstanding, as Seller Hub shows them (Meesho's "On Meesho now"). */
export function FlipkartLivePayments() {
  const mobile = useIsMobile();
  const { d, err } = useFlipkart();
  if (!d) return <Waiting err={err} />;
  const accounts = d.accounts.filter((a) => a.connected || a.sync_at);
  return accounts.length ? <FlipkartPayments accounts={accounts} mobile={mobile} /> : <NotConnected />;
}

/** Business Settings → Flipkart setup → Automation & Telegram, on its own. */
export function FlipkartAutomationPage() {
  const { d, err } = useFlipkart(0);
  if (!d) return <Waiting err={err} />;
  return <FlipkartAutomation accounts={d.accounts} isAdmin={d.is_admin} />;
}

const timeOf = (t) => { const [h, m] = t.split(":").map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }); };

/** Orders → Live on Flipkart: the automation at a glance — on or off, when it accepts and prints, what the last run did. */
function FlipkartAutoStatus() {
  const [a, setA] = useState(null);
  useEffect(() => { call("auto/").then((r) => r.ok && setA(r.data)); }, []);
  if (!a) return null;
  const times = a.label_times.map(timeOf).join(", ");
  const how = !a.enabled ? "Off — nothing is accepted or printed by itself."
    : !a.label_times.length ? "On, but no label times — add one."
      : a.accept_every ? `Accepts every ${a.accept_every} min · prints at ${times}` : `Accepts & prints together at ${times}`;
  const last = a.last_result?.results;
  return (
    <Card style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ fontWeight: 700, fontSize: 13, color: C.ink }}>Automation</span>
      <span style={{ fontSize: 13, color: a.enabled ? C.ink2 : C.muted }}>{how}
        {a.enabled && a.mark_rtd ? " · marks RTD once printed" : ""}{a.enabled && a.send_labels ? " · sends to Telegram" : ""}</span>
      {last && (
        <span style={{ fontSize: 12, color: C.muted, flexBasis: "100%" }}>
          Last {RUN_KIND[a.last_result.kind] || "accept"} {fmtAt(a.last_result.at)}:{" "}
          {Object.entries(last).map(([n, r]) => `${n} — ${r.error ? `✕ ${r.error}` : (r.steps || []).join(" · ") || `accepted ${r.accepted ?? 0}`}`).join("  |  ")}
        </span>
      )}
      <LabelRetry r={a.label_retry} />
      <a href="/business-profile?section=flipkart&part=automation" style={{ marginLeft: "auto", fontSize: 13, fontWeight: 600, color: C.flipkart }}>Change</a>
    </Card>
  );
}

const RUN_KIND = { labels: "labels run", labels_retry: "labels retry", accept: "accept", reprint: "reprint" };

/** Labels Flipkart didn't make, being tried again every few minutes: which try is next, and when. */
function LabelRetry({ r }) {
  if (!r?.at) return null;
  return (
    <Alert tone="warn">
      Some labels weren't made — trying again every {r.every_minutes} min: try {r.attempt} of {r.of} at {fmtAt(r.at)}.
      Printed ones are sent to Telegram as they come.
    </Alert>
  );
}

export function FlipkartLiveOrders() {
  const mobile = useIsMobile();
  const { d, setD, err } = useFlipkart();
  if (!d) return <Waiting err={err} />;
  const connected = d.accounts.filter((a) => a.connected);
  const withOrders = d.accounts.filter((a) => a.connected || a.orders_at);
  if (!withOrders.length) return <NotConnected />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, minWidth: 0 }}>
      {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}
      <FlipkartOtc accounts={withOrders} mobile={mobile} />
      <FlipkartAutoStatus />
      <FlipkartActions accounts={connected} mobile={mobile} onState={setD} />
      {/* The labels printed (automatically or by Run now) — print again, download, send, see what's on them. */}
      <LatestLabels platform="flipkart" emptyHint />
      <FlipkartOrders accounts={withOrders} mobile={mobile} />
    </div>
  );
}

const BLUE_FK = C.flipkart;
const fmtAt = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "never");

/** One line of what a run did, for one business. */
function RunLine({ name, r }) {
  if (r.error) return <div style={{ fontSize: 13, color: C.bad }}><b>{name}</b>: ✕ {r.error}</div>;
  const bits = r.steps || [r.accepted != null && `Accepted ${r.accepted}`, r.skipped && `${r.skipped} need package sizes`].filter(Boolean);
  return <div style={{ fontSize: 13, color: C.ink2 }}><b>{name}</b>: {bits.join(" · ") || "nothing to do"}
    {r.rtd_errors?.length ? <span style={{ color: C.bad }}> — {r.rtd_errors.join("; ")}</span> : null}</div>;
}

function Switch({ on, onChange, label, sub, disabled }) {
  return (
    <label style={{ display: "flex", gap: 10, alignItems: "flex-start", cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.6 : 1 }}>
      <span role="switch" aria-checked={on} tabIndex={0} onClick={() => !disabled && onChange(!on)}
        onKeyDown={(e) => { if (!disabled && (e.key === " " || e.key === "Enter")) { e.preventDefault(); onChange(!on); } }}
        style={{ width: 38, height: 22, borderRadius: R.md, background: on ? C.flipkart : C.lineStrong, position: "relative", flexShrink: 0, marginTop: 1 }}>
        <span style={{ position: "absolute", top: 3, left: on ? 19 : 3, width: 16, height: 16, borderRadius: R.md, background: C.surface }} />
      </span>
      <span><span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>{label}</span>
        {sub && <span style={{ display: "block", fontSize: 12, color: C.muted }}>{sub}</span>}</span>
    </label>
  );
}

const RTD_MODES = [
  ["scan", "When packed (scanned)", "A product group is marked RTD once every order of it is scanned at Order Scan → Flipkart scan"],
  ["print", "When labels are printed", "Straight after the labels run prints them"],
  ["off", "Never by itself", "Mark RTD in Seller Hub, or with Mark RTD now on Order Scan"],
];

/** When each business's Flipkart orders are marked Ready to Dispatch — its own setting. */
function RtdModes({ accounts, isAdmin }) {
  const [modes, setModes] = useState(() => Object.fromEntries(accounts.map((a) => [a.business, a.rtd_mode || "scan"])));
  const [err, setErr] = useState(null);
  const set = async (a, mode) => {
    const before = modes[a.business];
    setModes((m) => ({ ...m, [a.business]: mode })); setErr(null);
    const r = await call("rtd-mode/", "PATCH", { business: a.business, mode });
    if (!r.ok) { setModes((m) => ({ ...m, [a.business]: before })); setErr(r.data.error || "Couldn't save."); }
  };
  const withLogin = accounts.filter((a) => a.status);
  if (!withLogin.length) return null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Mark Ready to Dispatch</span>
      {withLogin.map((a) => {
        const m = RTD_MODES.find(([k]) => k === modes[a.business]) || RTD_MODES[0];
        return (
          <label key={a.business} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>{a.business_name}</span>
            <Select value={modes[a.business]} disabled={!isAdmin} onChange={(e) => set(a, e.target.value)} size="sm">
              {RTD_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
            <span style={{ fontSize: 12, color: C.muted }}>{m[2]}</span>
          </label>
        );
      })}
      {err && <span style={{ fontSize: 12, color: C.bad, fontWeight: 600 }}>{err}</span>}
    </div>
  );
}

/**
 * Order Scan → Flipkart scan → Ready to dispatch: per business, the orders printed and waiting RTD — each
 * product group with how many of its orders are packed — and Mark RTD now. With RTD on scan, a group wholly
 * packed is marked within a minute by itself.
 */
export function FlipkartRtdBoard() {
  const mobile = useIsMobile();
  const { d, err } = useFlipkart(0);
  const [boards, setBoards] = useState({});
  const [busy, setBusy] = useState(null);
  const load = useCallback(async (biz) => {
    setBoards((b) => ({ ...b, [biz]: { ...(b[biz] || {}), loading: true } }));
    const r = await call(`rtd-scan/?business=${biz}`);
    setBoards((b) => ({ ...b, [biz]: r.ok ? r.data : { error: r.data.error || "Couldn't read Seller Hub." } }));
  }, []);
  const connected = (d?.accounts || []).filter((a) => a.connected);
  useEffect(() => {
    connected.forEach((a) => load(a.business));
    const t = setInterval(() => connected.forEach((a) => load(a.business)), 60000);
    return () => clearInterval(t);
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const markNow = async (biz) => {
    setBusy(biz);
    const r = await call("rtd-scan/", "POST", { business: biz });
    setBusy(null);
    setBoards((b) => ({ ...b, [biz]: r.ok ? { ...r.data, note: `Marked ${r.data.marked} Ready to Dispatch.` } : { ...(b[biz] || {}), error: r.data.error || "Couldn't mark RTD." } }));
  };
  if (!d) return <Waiting err={err} />;
  if (!connected.length) return <NotConnected />;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {connected.map((a) => {
        const b = boards[a.business];
        const mode = RTD_MODES.find(([k]) => k === (b?.rtd_mode || a.rtd_mode)) || RTD_MODES[0];
        const groups = b && !b.error ? [...(b.ready || []).map((g) => ({ ...g, ready: true })), ...(b.waiting || [])] : [];
        const toPack = groups.reduce((n, g) => n + g.shipments - g.packed, 0);
        return (
          <Card key={a.business} pad={false}>
            <div style={{ padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
              <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>{a.business_name}</div>
                <div style={{ fontSize: 12, color: C.muted }}>RTD: <b style={{ color: C.ink2 }}>{mode[1]}</b> — {mode[2]}</div>
              </div>
              {b && !b.error && <span style={{ fontSize: 13, color: C.ink2 }}>
                <b style={{ color: C.good }}>{b.marked_today ?? 0}</b> marked RTD today · <b style={{ color: toPack ? C.brand : C.good }}>{toPack}</b> printed, still to pack</span>}
              <Button onClick={() => markNow(a.business)} disabled={busy === a.business || !(b?.ready || []).length}
 variant="primary" size="sm">
                {busy === a.business ? "Marking…" : `🚚 Mark RTD now${(b?.ready || []).length ? ` · ${(b.ready || []).reduce((n, g) => n + g.shipments, 0)}` : ""}`}</Button>
            </div>
            {b?.note && <div role="status" style={{ padding: "6px 14px", fontSize: 13, fontWeight: 600, color: C.good }}>{b.note}</div>}
            {b?.error ? <div role="alert" style={{ padding: 14, color: C.bad, fontWeight: 600, fontSize: 13 }}>{b.error}</div>
              : !b || b.loading && !groups.length ? <div style={{ padding: 18, color: C.faint, fontSize: 13 }}>Reading Seller Hub…</div>
              : groups.length === 0 ? <div style={{ padding: 18, color: C.muted, fontSize: 13 }}>Nothing printed and waiting RTD.</div>
              : groups.map((g) => {
                const pct = g.shipments ? (100 * g.packed) / g.shipments : 0;
                return (
                  <div key={g.group_id} style={{ display: "flex", gap: 10, alignItems: "center", padding: "8px 14px", borderTop: `1px solid ${C.sunken}` }}>
                    {g.image ? <img src={g.image} alt="" loading="lazy" style={{ width: 40, height: 40, borderRadius: R.md, objectFit: "cover", flexShrink: 0 }} />
                      : <div style={{ width: 40, height: 40, borderRadius: R.md, background: C.sunken, flexShrink: 0 }} />}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink, wordBreak: "break-word" }}>{g.sku || g.group_id}</div>
                      <div style={{ height: 6, borderRadius: R.full, background: C.sunken, marginTop: 4, overflow: "hidden", maxWidth: mobile ? "100%" : 320 }}>
                        <div style={{ width: `${pct}%`, height: "100%", background: g.ready ? C.good : BLUE_FK }} />
                      </div>
                    </div>
                    <div style={{ textAlign: "right", fontSize: 13, flexShrink: 0, maxWidth: "45%" }}>
                      <div style={{ fontWeight: 700, color: g.ready ? C.good : C.ink }}>{g.packed}/{g.shipments} packed</div>
                      <div style={{ fontSize: 12, color: g.ready ? C.good : C.muted }}>
                        {g.ready ? (mode[0] === "scan" ? "all packed — goes RTD within a minute" : "all packed — ready to mark RTD") : "waiting for the rest to be scanned"}</div>
                    </div>
                  </div>
                );
              })}
          </Card>
        );
      })}
    </div>
  );
}

/**
 * Business Settings → Flipkart → Automation: accept every N minutes; at each label time accept, print every
 * label waiting, keep the PDF (Labels Downloaded, to print again), send it to Telegram, mark RTD.
 * And the one-order test: accept one order, print its label, mark it RTD — now.
 */
export function FlipkartAutomation({ accounts, isAdmin }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [time, setTime] = useState("17:00");
  const [running, setRunning] = useState(null);
  const [result, setResult] = useState(null);
  const load = useCallback(async () => {
    const r = await call("auto/");
    if (r.ok) { setD(r.data); setErr(null); } else setErr(r.data.error || "Couldn't read the automation.");
  }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (patch) => {
    const r = await call("auto/", "PATCH", patch);
    if (r.ok) { setD(r.data); setErr(null); } else setErr(r.data.error || "Couldn't save.");
  };
  const runNow = async (business, name, limit) => {
    const what = limit === 1
      ? `Test with one order for ${name}: accept ONE order on Flipkart, print its label, keep it and send it to Telegram — RTD as ${name} is set. Go ahead?`
      : `For ${name}: accept every order waiting, print every label waiting, keep and send the PDF — RTD as ${name} is set. Go ahead?`;
    if (!(await confirm(what))) return;
    setRunning(`${business}-${limit || "all"}`); setResult(null);
    const r = await call("auto/run/", "POST", { business, kind: "labels", ...(limit ? { limit } : {}) });
    setRunning(null);
    setResult(r.data.results ? { results: r.data.results } : { error: r.data.error || "The run failed." });
    load();
  };
  const openPdf = async (id) => {
    const res = await fetch(`${API}/meesho-orders/label-files/${id}/pdf/`);
    if (!res.ok) { setErr("Couldn't open that labels file."); return; }
    window.open(URL.createObjectURL(await res.blob()), "_blank");
  };
  if (!d) return err ? <div role="alert" style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{err}</div> : null;
  const connected = accounts.filter((a) => a.connected);
  const last = d.last_result?.results;
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 280px" }}>
          <div style={{ fontWeight: 700, fontSize: 16, color: C.ink }}>Automation</div>
          <div style={{ fontSize: 13, color: C.muted }}>
            Accept orders on a schedule, and at each label time: accept, print every label waiting, keep the PDF (Labels Downloaded — print it
            again any time) and send it to Telegram. Orders are marked Ready to Dispatch as each business is set below — by default once
            they're packed at Order Scan → Flipkart scan.
          </div>
        </div>
        <Switch on={d.enabled} disabled={!isAdmin} onChange={(v) => save({ enabled: v })} label={d.enabled ? "On" : "Off"} />
      </div>
      {err && <div role="alert" style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{err}</div>}

      <AcceptMode every={d.accept_every} choices={[0, 15, 30, 45, 60, 120]} disabled={!isAdmin} labelTimes={d.label_times}
        color={C.flipkart} onChange={(m) => save({ accept_every: m })} />
      <span style={{ fontSize: 12, color: C.muted, marginTop: -8 }}>Last accepted: {fmtAt(d.last_accept_at)}</span>

      <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>{d.accept_every ? "Print labels at (India time)" : "Accept & print at (India time)"}</span>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {d.label_times.length === 0 && <span style={{ fontSize: 13, color: C.faint }}>No times yet</span>}
            {d.label_times.map((t) => (
              <UiBadge key={t} tone="info">
                {t}{isAdmin && <button onClick={() => save({ label_times: d.label_times.filter((x) => x !== t) })} aria-label={`Remove ${t}`}
                  style={{ border: "none", background: "none", color: C.info, cursor: "pointer", padding: 0, fontSize: 14, minHeight: 0 }}>×</button>}
              </UiBadge>
            ))}
          </div>
          {isAdmin && (
            <div style={{ display: "flex", gap: 6 }}>
              <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} style={{ width: 130 }} />
              <Button icon="add" onClick={() => time && save({ label_times: [...d.label_times, time] })} size="sm">Add time</Button>
            </div>
          )}
          <span style={{ fontSize: 12, color: C.muted }}>Last: {fmtAt(d.last_labels_at)}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <Switch on={d.send_labels} disabled={!isAdmin} onChange={(v) => save({ send_labels: v })} label="Send the labels to Telegram" />
          <RtdModes accounts={accounts} isAdmin={isAdmin} />
        </div>
      </div>

      <LabelRetry r={d.label_retry} />
      {last && (
        <div style={{ background: C.subtle, borderRadius: R.md, padding: "8px 12px", display: "flex", flexDirection: "column", gap: 3 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>Last {RUN_KIND[d.last_result.kind] || "accept"} · {fmtAt(d.last_result.at)}</span>
          {Object.entries(last).map(([n, r]) => <RunLine key={n} name={n} r={r} />)}
        </div>
      )}

      {isAdmin && connected.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: `1px solid ${C.sunken}`, paddingTop: 12 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>Run now</span>
          {connected.map((a) => (
            <div key={a.business} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span style={{ fontWeight: 600, fontSize: 13, minWidth: 120 }}>{a.business_name}</span>
              <Button icon="sparkle" onClick={() => runNow(a.business, a.business_name, 1)} disabled={!!running} size="sm">
                {running === `${a.business}-1` ? "Testing…" : "Test with one order"}</Button>
              <Button onClick={() => runNow(a.business, a.business_name, null)} disabled={!!running} size="sm">
                {running === `${a.business}-all` ? "Running…" : "Accept & print everything"}</Button>
            </div>
          ))}
          {running && <span style={{ fontSize: 13, color: C.muted }}>Working on Flipkart — accepting waits about a minute for Seller Hub to make the labels…</span>}
          {result?.error && <div role="alert" style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{result.error}</div>}
          {result?.results && Object.entries(result.results).map(([n, r]) => (
            <div key={n} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <RunLine name={n} r={r} />
              {r.file_id && <Button icon="printer" onClick={() => openPdf(r.file_id)} variant="primary" size="sm">Print the labels</Button>}
            </div>
          ))}
        </div>
      )}

      {d.files.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: `1px solid ${C.sunken}`, paddingTop: 12 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.ink2 }}>Labels printed — print again <a href="/label-items" style={{ color: C.flipkart, fontWeight: 600, marginLeft: 6 }}>All in Labels Downloaded →</a></span>
          {d.files.map((f) => (
            <div key={f.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
              <span style={{ minWidth: 0, flex: 1 }}><b>{f.labels} label{f.labels === 1 ? "" : "s"}</b> · {fmtAt(f.created_at)} · {f.businesses.join(", ")}
                <span style={{ color: C.muted }}> · {f.trigger === "AUTO" ? "automatic" : "run by hand"}</span></span>
              <Button icon="printer" onClick={() => openPdf(f.id)} size="sm">Reprint</Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Business Settings → Flipkart: each business's Seller Hub login (connect, OTP, log out) and nothing else. */
export function FlipkartAccounts() {
  const mobile = useIsMobile();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok && Array.isArray(r.data.accounts)) setD(r.data);
    else setErr(r.data.error || r.data.detail || "Couldn't read the Flipkart connections.");
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!d) {
    return err ? <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{err}</Card>
      : <Loading />;
  }
  const withLogin = d.accounts.filter((a) => a.status);
  const without = d.accounts.filter((a) => !a.status);
  const cards = showAll || withLogin.length === 0 ? [...withLogin, ...without] : withLogin;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 1100 }}>
      <p style={{ fontSize: 13, color: C.muted, margin: 0 }}>
        Each business's own Flipkart Seller Hub login — Flipkart asks for an OTP at every login. Once in, it's kept alive and read every 10 minutes.
      </p>
      {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}
      {cards.map((a) => <AccountCard key={a.business} d={a} isAdmin={d.is_admin} mobile={mobile} onState={setD} />)}
      {d.is_admin && without.length > 0 && withLogin.length > 0 && (
        <Button onClick={() => setShowAll(!showAll)} style={{ alignSelf: "flex-start" }}>
          {showAll ? "Hide businesses without Flipkart" : `+ Connect Flipkart for another business (${without.length})`}
        </Button>
      )}
    </div>
  );
}

export function FlipkartSellerTab() {
  const mobile = useIsMobile();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok && Array.isArray(r.data.accounts)) setD(r.data);
    else setErr(r.data.error || r.data.detail || "Couldn't read the Flipkart connections.");
  }, []);
  // Read again whenever what's held isn't this page's shape (e.g. kept over from an older version of it).
  const ready = !!d && Array.isArray(d.accounts);
  useEffect(() => { if (!ready) load(); }, [ready, load]);
  const anyConnected = (d?.accounts || []).some((a) => a.connected);
  // While any is connected, read again every minute (the server's own refresh runs every 10).
  useEffect(() => {
    if (!anyConnected) return undefined;
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [anyConnected, load]);

  const refreshAll = async () => {
    setBusy(true); setErr(null);
    const r = await call("refresh/", "POST", {});
    setBusy(false);
    if (!r.ok) setErr(r.data.error || "Couldn't read Flipkart.");
    if (r.data?.accounts) setD(r.data);
  };

  if (!ready) {
    return err ? <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{err}</Card>
      : <Loading />;
  }
  // Businesses with a login first; the others on request (an admin may have many).
  const withLogin = d.accounts.filter((a) => a.status);
  const without = d.accounts.filter((a) => !a.status);
  const cards = showAll || withLogin.length === 0 ? [...withLogin, ...without] : withLogin;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14, maxWidth: 1100, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px", minWidth: 0 }}>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: C.ink, margin: 0 }}>Flipkart Seller Hub</h1>
          <p style={{ fontSize: 13, color: C.muted, margin: "4px 0 0", maxWidth: 760 }}>
            Each business's own Seller Hub login, held on the server (encrypted) — Flipkart asks for an OTP at every login. Once in, each is kept alive
            and read every 10 minutes, and their orders show together below. Every 30 minutes (or on Read now) their orders and payments are
            written into the app's Flipkart tables — as Meesho's are — every payment with its orders, ads, fines, protection fund and taxes,
            which the Flipkart profit and loss uses; each payment is matched against what it paid for.
          </p>
        </div>
        {withLogin.filter((a) => a.connected).length > 1 && (
          <Button icon="refresh" onClick={refreshAll} disabled={busy} variant="primary" size="sm">{busy ? "Reading Flipkart…" : "Read all now"}</Button>
        )}
      </div>
      {err && <div role="alert" style={{ fontSize: 13, color: C.bad, fontWeight: 600 }}>{err}</div>}

      {cards.map((a) => <AccountCard key={a.business} d={a} isAdmin={d.is_admin} mobile={mobile} onState={setD} />)}
      {d.is_admin && without.length > 0 && withLogin.length > 0 && (
        <Button onClick={() => setShowAll(!showAll)} style={{ alignSelf: "flex-start" }}>
          {showAll ? "Hide businesses without Flipkart" : `+ Connect Flipkart for another business (${without.length})`}
        </Button>
      )}

      <FlipkartOtc accounts={d.accounts} mobile={mobile} />
      <FlipkartActions accounts={d.accounts.filter((a) => a.connected)} mobile={mobile} onState={setD} />
      <FlipkartOrders accounts={d.accounts.filter((a) => a.connected || a.orders_at)} mobile={mobile} />
      <FlipkartPayments accounts={d.accounts.filter((a) => a.connected || a.sync_at)} mobile={mobile} />

      {d.is_admin && (
        <Card style={{ fontSize: 13, color: C.ink2, lineHeight: 1.6 }}>
          <b style={{ color: C.ink }}>Printing labels and the manifest</b> come next, once their Seller Hub requests are added — until then print labels in Seller Hub.
        </Card>
      )}
    </div>
  );
}
