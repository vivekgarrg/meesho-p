import React, { useState, useEffect, useCallback } from "react";
import {
  Alert, Badge, Button, C, Card, Chip, Code, Columns, Count, EmptyState, Field, FieldGrid, FilterChips, Grid, Input, List, ListRow, Loading,
  Meter, PageHeader, Row, SearchInput, SectionTitle, Select, Stack, Stat, StatGrid, StatusDot, Switch, Thumb, Toolbar, confirm, num, words,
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
  ACTIVE: { label: "Connected", tone: "good" },
  OTP_SENT: { label: "Waiting for the OTP", tone: "warn" },
  EXPIRED: { label: "Logged out", tone: "bad" },
  FAILED: { label: "Login refused", tone: "bad" },
  NEW: { label: "Connecting…", tone: "neutral" },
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
const firstUpper = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const value = (label, v) => (/gmv|value/i.test(label) ? `₹${Number(v).toLocaleString("en-IN")}` : Number(v).toLocaleString("en-IN"));

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/flipkart-seller/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, data: j };
}

function LoginState({ status }) {
  const s = STATUS[status] || { label: "Not connected", tone: "neutral" };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

/** Which business is shown, where a login has more than one. `all` adds "All businesses" (value null). */
function BusinessPick({ accounts, value, onChange, all = false, count }) {
  if (accounts.length < 2) return null;
  return (
    <FilterChips label="Business" value={value} onChange={(v) => onChange(all && v === value ? null : v)}
      options={[...(all ? [{ value: null, label: "All businesses" }] : []), ...accounts.map((a) => ({ value: a.business, label: a.business_name, count: count?.(a) }))]} />
  );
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
    <form onSubmit={submit}>
      <Stack gap={14}>
        <FieldGrid min={220}>
          <Field label="Mobile number or email">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" inputMode="tel" required />
          </Field>
          <Field label="Password" hint={d.username ? "Leave blank to use the saved one" : undefined}>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required={!d.username} />
          </Field>
          <Field label="Pickup location id" optional>
            <Input value={location} onChange={(e) => setLocation(e.target.value.trim())} placeholder="LOC…" mono />
          </Field>
        </FieldGrid>
        <Row><Button type="submit" loading={busy} variant="primary">{busy ? "Sending…" : "Log in and send OTP"}</Button></Row>
      </Stack>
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
    <form onSubmit={submit}>
      <Row gap={10} style={{ alignItems: "flex-end" }}>
        <Field label={`OTP sent to ${d.username}`} style={{ flex: "0 1 220px" }}>
          <Input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code"
            autoFocus placeholder="6 digits" mono />
        </Field>
        <Button type="submit" disabled={busy || otp.length < 4} variant="primary">{busy ? "Checking…" : "Verify"}</Button>
        <Button onClick={resend} disabled={busy}>Send a new OTP</Button>
      </Row>
    </form>
  );
}

const LOGIN_OUTCOME = {
  otp_sent: ["OTP sent", "warn"], logged_in: ["In — no OTP needed", "good"], otp_accepted: ["OTP accepted", "good"],
  otp_refused: ["OTP not accepted", "bad"], refused: ["Refused — no OTP sent", "bad"], unreachable: ["Flipkart not reached", "bad"],
};

/** The last logins and what Flipkart answered each — so an OTP that never came shows why. */
function LoginLog({ log }) {
  return (
    <div>
      <SectionTitle small>Recent logins</SectionTitle>
      <Columns dense rows={log.slice(0, 10)} rowKey={(e, i) => i} cols={[
        { label: "When", nowrap: true, muted: true, render: (e) => when(e.at) },
        { label: "Result", nowrap: true, render: (e) => { const [label, tone] = LOGIN_OUTCOME[e.outcome] || [e.outcome, "neutral"]; return <Badge tone={tone}>{label}</Badge>; } },
        { label: "By", muted: true, nowrap: true, render: (e) => (e.by ? (e.by === "auto" ? "Itself" : e.by) : "—") },
        { label: "Flipkart said", render: (e) => e.message || "—" },
      ]} />
    </div>
  );
}

// Seller Hub's Forward Orders tabs. "To accept" and "Upcoming" are one list there (pendingToAccept):
// an order is upcoming until its dispatch-after time, then it's to accept.
const ORDER_TABS = [
  { key: "accept", label: "To accept", count: "pendingToAccept", list: "pendingToAccept" },
  { key: "upcoming", label: "Upcoming", count: "upcoming", list: "pendingToAccept" },
  { key: "pack", label: "To pack", count: "pendingToPack", list: "pendingToPack" },
  { key: "dispatch", label: "To dispatch", count: "pendingToDispatch", list: "pendingToDispatch" },
  { key: "transit", label: "In transit", count: "inTransit", list: "inTransit" },
  { key: "service", label: "Pending service", count: "pendingService", list: "pendingService" },
  { key: "completed", label: "Completed", count: "completed", list: null },
];
const istDate = (s) => (s ? new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : `${s}+05:30`) : null);   // Seller Hub's times are IST
const dayTime = (s) => { const d = istDate(s); return d ? d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—"; };
const isUpcoming = (o) => { const d = istDate(o.dispatch_after); return !!d && d > new Date(); };

/** Seller Hub's Forward Orders, as last read: a tile per tab, the SKUs to pack, and the orders. */
function FlipkartOrders({ accounts }) {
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
  const toShip = (a) => (a.orders?.counts?.pendingToDispatch || 0) + (a.orders?.counts?.pendingToPack || 0);
  const waiting = ["pendingToPack", "pendingToDispatch", "pendingToAccept"];
  return (
    <Card pad={false} title="Flipkart orders" desc={`As Seller Hub had them ${when(ordersAt)}`}>
      {read.length > 1 && <Toolbar inCard><BusinessPick all accounts={read} value={biz} onChange={setBiz} count={toShip} /></Toolbar>}
      <StatGrid min={118} className="ui-stats--in">
        {ORDER_TABS.map((x) => <Stat key={x.key} label={x.label} value={num(counts[x.count] ?? 0)} active={tab === x.key} onClick={() => setTab(x.key)} />)}
      </StatGrid>
      {(o.cut || []).length > 0 && <div className="ui-pad"><Alert tone="warn" compact>Some tabs have more orders than are read here. Seller Hub has them all.</Alert></div>}
      {!t.list ? (
        <EmptyState compact icon="check" title="Completed orders are only counted here">Every order and how it ended is under All orders.</EmptyState>
      ) : (
        <>
          <Toolbar inCard right={<span className="ui-muted ui-small">{num(rows.length)} {rows.length === 1 ? "order" : "orders"}</span>}>
            <SearchInput value={q} onChange={setQ} placeholder="Order id, SKU or tracking id" aria-label="Search orders" />
          </Toolbar>
          {skus.length > 0 && (
            <div className="ui-pad ui-skus" role="group" aria-label="By SKU">
              {skus.map((x) => (
                <Chip key={x.sku} active={q === x.sku} onClick={() => setQ(q === x.sku ? "" : x.sku)} count={x.qty}>
                  <Thumb src={x.image} size={22} /><Code>{x.sku}</Code>
                </Chip>
              ))}
            </div>
          )}
          <List empty={needle ? "No order matches that." : `Nothing ${t.label.toLowerCase()} right now.`}>
            {rows.map((r) => {
              const by = istDate(r.dispatch_by);
              const late = by && by < now && waiting.includes(r.tab);
              const today = by && by.toDateString() === now.toDateString();
              return (
                <ListRow key={r.shipment_id || r.order_id} image={r.items[0]?.image || true}
                  title={r.items.map((i) => (
                    <div key={i.sku + i.fsn}><Code>{i.sku}</Code> <Badge tone={i.qty > 1 ? "bad" : "neutral"}>× {i.qty}</Badge></div>
                  ))}
                  sub={<>{[read.length > 1 && !biz && r.business_name, r.order_id, r.tracking_id && `${r.courier || "Courier"} ${r.tracking_id}`, r.tier && words(r.tier)].filter(Boolean).join(" · ")}</>}
                  right={<>
                    {r.price != null && <div><b>₹{num(r.price)}</b></div>}
                    {r.tab === "pendingToAccept" && isUpcoming(r) ? <div>From {dayTime(r.dispatch_after)}</div>
                      : <StatusDot tone={late ? "bad" : today ? "warn" : "neutral"}>{late ? "Late, was due " : "Ship by "}{dayTime(r.dispatch_by)}</StatusDot>}
                  </>} />
              );
            })}
          </List>
        </>
      )}
    </Card>
  );
}

// ── Acting on the orders: accept, then (labels printed in Seller Hub) mark RTD ───────────
const STAGE_INFO = {
  accept: { title: "To accept", verb: "Accept", path: "accept/" },
  label: { title: "Labels to print" },
  rtd: { title: "Ready to mark RTD", verb: "Mark RTD", path: "rtd/" },
};

function FlipkartActions({ accounts, onState }) {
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
    <Card title="Accept and mark ready to dispatch" desc="Done in Seller Hub, for the business picked."
      actions={<Button icon="refresh" onClick={check} disabled={!!busy} size="sm">{busy === "check" ? "Reading Seller Hub…" : "Check Seller Hub"}</Button>}>
      <Stack gap={14}>
        <BusinessPick accounts={accounts} value={biz} onChange={setBiz} />
        {msg && <Alert tone={msg.bad ? "bad" : "good"}>{msg.text}</Alert>}
        {!w ? (busy === "check" && <Loading />) : (
          <Grid min={260}>
            {Object.entries(STAGE_INFO).map(([stage, info]) => {
              const list = w[stage] || [];
              const n = list.reduce((t, g) => t + g.shipments, 0);
              return (
                <Card key={stage} pad={false} title={<>{info.title} <Count>{n}</Count></>}
                  desc={stage === "label" && n > 0 ? "Print these in Seller Hub. They then move to Ready to mark RTD." : undefined}
                  actions={info.verb && list.length > 1 && (
                    <Button onClick={() => act(stage)} disabled={!!busy} variant="primary" size="sm">{busy === stage ? "Working…" : `${info.verb} all ${n}`}</Button>
                  )}>
                  <List empty="Nothing waiting." maxHeight={420}>
                    {list.map((g) => (
                      <ListRow key={`${g.group_id}-${g.dispatch_by || "breached"}`} image={g.items[0]?.image || true} size={36}
                        title={<><Code>{g.items.map((i) => i.sku).join(", ")}</Code> × {g.shipments}</>}
                        sub={g.missing_dimensions ? <StatusDot tone="bad">No package size. Accept in Seller Hub</StatusDot>
                          : g.breached ? <StatusDot tone="bad">Past its ship-by time</StatusDot> : `Ship by ${dayTime(g.dispatch_by)}`}
                        actions={info.verb && !(stage === "accept" && g.missing_dimensions) && (
                          <Button onClick={() => act(stage, [g])} disabled={!!busy} size="sm">{info.verb}</Button>
                        )} />
                    ))}
                  </List>
                </Card>
              );
            })}
          </Grid>
        )}
      </Stack>
    </Card>
  );
}

// ── Payments: what Flipkart paid, matched against what it paid for ───────────────────────
const rupees = (v) => (v == null ? "—" : `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const day = (iso) => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—");
const PAYOUT_STATE = {
  matched: { label: "Matches its orders", tone: "good" },
  other_charges: { label: "Differs. Upload the Settlement Report for its ads and fines", tone: "warn" },
  mismatch: { label: "Doesn't add up", tone: "bad" },
  not_read: { label: "Its orders not read yet", tone: "neutral" },
  in_progress: { label: "On its way to the bank", tone: "info" },
};
const ORDER_STATES = [
  ["paid", "Paid", "good"], ["coming", "Payment coming"], ["on_the_way", "Not delivered yet"],
  ["delivered_unpaid", "Delivered, not paid", "bad"], ["returned", "Returned"], ["cancelled", "Cancelled"],
];

function FlipkartPayments({ accounts }) {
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
  const toCheck = mine?.totals.to_check;
  return (
    <Stack gap={16}>
      <BusinessPick accounts={accounts} value={biz} onChange={setBiz} />
      {err && <Alert tone="bad">{err}</Alert>}
      {!mine ? (!err && <Loading />) : (
        <>
          {mine.sync?.refused && <Alert tone="bad">{mine.sync.message}</Alert>}
          <Card pad={false} title="Flipkart payments" desc={`The last ${mine.days} days, read ${when(mine.sync_at)}`}>
            <StatGrid className="ui-stats--in">
              <Stat label="Paid to the bank" value={rupees(mine.totals.transferred)} sub={`${mine.payouts.filter((p) => p.status === "paid").length} transfers`} />
              <Stat label="On its way" value={rupees(mine.totals.in_progress)} />
              <Stat label="Coming in 30 days" value={rupees(mine.totals.upcoming)} sub={`${num(mine.totals.upcoming_items)} order items`} />
              <Stat label="Transfers that match" value={`${mine.totals.matched} of ${mine.totals.matched + toCheck}`} sub={toCheck ? `${toCheck} to check` : "All add up"} tone={toCheck ? "warn" : "good"} />
            </StatGrid>
          </Card>

          <Card pad={false} title="Where the orders stand" desc={`${num(mine.orders_total)} order items since ${day(mine.since)}`}>
            <StatGrid className="ui-stats--in">
              {ORDER_STATES.map(([k, label, tone]) => (
                <Stat key={k} label={label} value={num(mine.orders[k]?.count || 0)} sub={mine.orders[k]?.amount ? rupees(mine.orders[k].amount) : null} tone={mine.orders[k]?.count ? tone : undefined} />
              ))}
            </StatGrid>
          </Card>

          {mine.unpaid.length > 0 && (
            <Card pad={false} title={<>Delivered but not paid <Count tone="bad">{num(mine.unpaid_count)}</Count></>} desc="Delivered 20 or more days ago, and Flipkart shows no payment coming.">
              <Columns rows={mine.unpaid.slice(0, 50)} rowKey={(o) => o.order_item_id} maxHeight={420} cols={[
                { label: "SKU", render: (o) => (o.sku ? <Code>{o.sku}</Code> : "—") },
                { label: "Order", nowrap: true, render: (o) => <Code>{o.order_id}</Code> },
                { label: "Item", nowrap: true, muted: true, render: (o) => <Code muted>{o.order_item_id}</Code> },
                { label: "Ordered", nowrap: true, render: (o) => day(o.order_date) },
                { label: "Waiting", num: true, strong: true, tone: () => "bad", render: (o) => `${o.days} days` },
              ]} />
            </Card>
          )}

          <Card pad={false} title="Transfers" desc="Each payment to the bank, against the orders it was for.">
            <Columns rows={payouts} rowKey={(p) => p.advice_id} empty="No transfers read yet." cols={[
              { label: "Date", nowrap: true, strong: true, render: (p) => day(p.date) },
              { label: "Kind", nowrap: true, muted: true, render: (p) => (p.type === "PREPAID" ? "Prepaid" : "Postpaid") },
              { label: "Bank reference", nowrap: true, render: (p) => <Code muted>{p.utr || `advice ${p.advice_id}`}</Code> },
              { label: "What it was for", render: (p) => (p.status !== "paid" ? "—" : <>
                {num(p.items)} order items {rupees(p.items_amount)}{p.other_charges ? ` · other charges ${rupees(p.other_charges)}` : ""}
                {(p.breakdown || []).filter((g) => g.group !== "orderItem" && g.amount).map((g) => ` · ${g.label} ${rupees(g.amount)}`).join("")}
                {p.difference != null && Math.abs(p.difference) > 1 ? <b> · difference {rupees(p.difference)}</b> : null}
              </>) },
              { label: "Check", render: (p) => { const st = PAYOUT_STATE[p.state] || PAYOUT_STATE.not_read; return <StatusDot tone={st.tone}>{st.label}</StatusDot>; } },
              { label: "Amount", num: true, strong: true, render: (p) => rupees(p.transfer) },
            ]} />
            {mine.payouts.length > 12 && <div className="ui-foot"><Button onClick={() => setShowAll(!showAll)} size="sm">{showAll ? "Show fewer" : `Show all ${mine.payouts.length}`}</Button></div>}
          </Card>
        </>
      )}
    </Stack>
  );
}

/** Every connected Flipkart account's pickup OTC (Seller Hub's "Get OTC"), together — read with each refresh. */
function FlipkartOtc({ accounts }) {
  const rows = accounts.filter((a) => a.connected || a.otc?.details?.length);
  if (!rows.length) return null;
  return (
    <Card pad={false} title="Pickup code" desc="Give this to the courier when they collect.">
      <StatGrid min={220} className="ui-stats--in">
        {rows.flatMap((a) => {
          const list = a.otc?.details?.length ? a.otc.details : [null];
          return list.map((o, i) => (
            <Stat key={`${a.business}-${i}`} label={[a.business_name, o?.type && words(o.type)].filter(Boolean).join(" · ")} value={o?.otc || "—"}
              sub={<>{!o && `${a.otc?.error || "No code read yet"} · `}{!a.connected && "Logged out · "}read {when(a.otc?.at)}</>} />
          ));
        })}
      </StatGrid>
    </Card>
  );
}

/** One business's Seller Hub login: where it stands, logging it in (password → OTP), and its dashboard. */
function AccountCard({ d, isAdmin, onState }) {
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

  const facts = [
    d.seller_id && ["Seller id", <Code key="s">{d.seller_id}</Code>], ["Pickup location", d.location_id ? <Code key="l">{d.location_id}</Code> : "Not set"],
    ["Logged in", when(d.last_login_at)], ["Last read", when(d.last_check_at)],
  ].filter(Boolean);
  const sync = d.sync || {};
  const canRelogin = isAdmin && d.status && !showLogin && open;
  return (
    <Card title={<>{d.business_name} <LoginState status={d.status} /></>} desc={d.username}
      actions={<>
        {d.connected && <Button icon="refresh" onClick={refresh} disabled={busy} size="sm">{busy ? "Reading Flipkart…" : "Read now"}</Button>}
        {d.status && <Button iconRight={open ? "up" : "down"} variant="quiet" onClick={() => setOpen(!open)} aria-expanded={open} size="sm">{open ? "Less" : "More"}</Button>}
      </>}>
      <Stack gap={14}>
        {d.connected && groups.length > 0 && (
          <StatGrid min={150}>
            {groups.flatMap(([k]) => d.summary[k]).map((t) => <Stat key={t.label} label={firstUpper(pretty(t.label))} value={value(t.label, t.value)} />)}
          </StatGrid>
        )}
        {d.status_message && <Alert tone={d.status === "OTP_SENT" || d.status === "ACTIVE" ? "warn" : "bad"}>
          {d.status === "ACTIVE" ? "Some figures couldn't be read: " : ""}{d.status_message}</Alert>}
        {d.connected && d.sync_at && (sync.ok ? (
          <p className="ui-muted ui-small">
            Read {when(d.sync_at)}: {num(sync.orders_added || 0)} new orders, {num(sync.orders_status_changed || 0)} moved on,
            {" "}{num(sync.payments_added || 0)} new payments, {num(sync.charges_added || 0)} charges (ads, fines, TDS), {num(sync.payouts_added || 0)} new transfers,
            {" "}{num(sync.upcoming || 0)} payments coming.{sync.payouts_left ? ` ${num(sync.payouts_left)} older transfers are still to be read, on the next runs.` : ""}</p>
        ) : sync.message ? <Alert tone={sync.refused ? "bad" : "warn"}>Not saved: {sync.message}</Alert> : null)}
        {err && <Alert tone="bad">{err}</Alert>}
        {open && d.status && (
          <dl className="ui-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        )}
        {!isAdmin && !d.connected && <p className="ui-muted ui-small">Not connected. An admin connects Flipkart here.</p>}
        {isAdmin && d.status === "OTP_SENT" && !relogin && <OtpForm d={d} onDone={got} setErr={setErr} />}
        {showLogin && (open || !d.status) && <ConnectForm d={d} onDone={got} setErr={setErr} />}
        {open && (d.login_log || []).length > 0 && <LoginLog log={d.login_log} />}
        {(canRelogin || (isAdmin && (relogin || (d.status && open)))) && (
          <Row>
            {canRelogin && <Button onClick={() => setRelogin(true)} size="sm">Log in again</Button>}
            {isAdmin && relogin && <Button onClick={() => setRelogin(false)} size="sm">Cancel</Button>}
            {isAdmin && d.status && open && <Button onClick={disconnect} variant="danger" size="sm">Disconnect</Button>}
          </Row>
        )}
      </Stack>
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
  const { d, err } = useFlipkart();
  if (!d) return <Waiting err={err} />;
  const accounts = d.accounts.filter((a) => a.connected || a.sync_at);
  return accounts.length ? <FlipkartPayments accounts={accounts} /> : <NotConnected />;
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
  const how = !a.enabled ? "Nothing is accepted or printed by itself."
    : !a.label_times.length ? "No label times yet, so add one."
      : a.accept_every ? `Accepts every ${a.accept_every} minutes and prints at ${times}.` : `Accepts and prints together at ${times}.`;
  const last = a.last_result?.results;
  return (
    <Card title={<>Automation <Badge tone={a.enabled ? "good" : "neutral"}>{a.enabled ? "On" : "Off"}</Badge></>}
      desc={<>{how}{a.enabled && a.mark_rtd ? " Marks orders ready to dispatch once printed." : ""}{a.enabled && a.send_labels ? " Sends the labels to Telegram." : ""}</>}
      actions={<Button to="/business-profile?section=flipkart&part=automation" size="sm">Change</Button>}>
      {(last || a.label_retry?.at) && (
        <Stack gap={8}>
          {last && <div><div className="ui-label">Last {RUN_KIND[a.last_result.kind] || "accept"}, {fmtAt(a.last_result.at)}</div>
            {Object.entries(last).map(([n, r]) => <RunLine key={n} name={n} r={r} />)}</div>}
          <LabelRetry r={a.label_retry} />
        </Stack>
      )}
    </Card>
  );
}

const RUN_KIND = { labels: "labels run", labels_retry: "labels retry", accept: "accept", reprint: "reprint" };

/** Labels Flipkart didn't make, being tried again every few minutes: which try is next, and when. */
function LabelRetry({ r }) {
  if (!r?.at) return null;
  return (
    <Alert tone="warn">
      Some labels weren't made. Trying again every {r.every_minutes} minutes: try {r.attempt} of {r.of} at {fmtAt(r.at)}.
      Printed ones are sent to Telegram as they come.
    </Alert>
  );
}

export function FlipkartLiveOrders() {
  const { d, setD, err } = useFlipkart();
  if (!d) return <Waiting err={err} />;
  const connected = d.accounts.filter((a) => a.connected);
  const withOrders = d.accounts.filter((a) => a.connected || a.orders_at);
  if (!withOrders.length) return <NotConnected />;
  return (
    <Stack gap={16}>
      {err && <Alert tone="bad">{err}</Alert>}
      <FlipkartOtc accounts={withOrders} />
      <FlipkartAutoStatus />
      <FlipkartActions accounts={connected} onState={setD} />
      {/* The labels printed (automatically or by Run now) — print again, download, send, see what's on them. */}
      <LatestLabels platform="flipkart" emptyHint />
      <FlipkartOrders accounts={withOrders} />
    </Stack>
  );
}

const fmtAt = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "never");

/** One line of what a run did, for one business. */
function RunLine({ name, r }) {
  if (r.error) return <div className="ui-small"><StatusDot tone="bad"><span><b>{name}</b>: {r.error}</span></StatusDot></div>;
  const bits = r.steps || [r.accepted != null && `Accepted ${r.accepted}`, r.skipped && `${r.skipped} need package sizes`].filter(Boolean);
  return <div className="ui-small"><b>{name}</b>: {bits.join(" · ") || "nothing to do"}
    {r.rtd_errors?.length ? <span style={{ color: C.bad }}> · {r.rtd_errors.join("; ")}</span> : null}</div>;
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
    <div>
      <SectionTitle small desc="When each business's orders are marked in Seller Hub.">Mark ready to dispatch</SectionTitle>
      <FieldGrid min={240}>
        {withLogin.map((a) => {
          const m = RTD_MODES.find(([k]) => k === modes[a.business]) || RTD_MODES[0];
          return (
            <Field key={a.business} label={a.business_name} hint={m[2]}>
              <Select value={modes[a.business]} disabled={!isAdmin} onChange={(e) => set(a, e.target.value)}>
                {RTD_MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Select>
            </Field>
          );
        })}
      </FieldGrid>
      {err && <Alert tone="bad" compact style={{ marginTop: 8 }}>{err}</Alert>}
    </div>
  );
}

/**
 * Order Scan → Flipkart scan → Ready to dispatch: per business, the orders printed and waiting RTD — each
 * product group with how many of its orders are packed — and Mark RTD now. With RTD on scan, a group wholly
 * packed is marked within a minute by itself.
 */
export function FlipkartRtdBoard() {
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
    setBoards((b) => ({ ...b, [biz]: r.ok ? { ...r.data, note: `Marked ${r.data.marked} ready to dispatch.` } : { ...(b[biz] || {}), error: r.data.error || "Couldn't mark RTD." } }));
  };
  if (!d) return <Waiting err={err} />;
  if (!connected.length) return <NotConnected />;
  return (
    <Stack gap={16}>
      {connected.map((a) => {
        const b = boards[a.business];
        const mode = RTD_MODES.find(([k]) => k === (b?.rtd_mode || a.rtd_mode)) || RTD_MODES[0];
        const groups = b && !b.error ? [...(b.ready || []).map((g) => ({ ...g, ready: true })), ...(b.waiting || [])] : [];
        const toPack = groups.reduce((n, g) => n + g.shipments - g.packed, 0);
        const ready = (b?.ready || []).reduce((n, g) => n + g.shipments, 0);
        return (
          <Card key={a.business} pad={false} title={a.business_name} desc={`${mode[1]}. ${mode[2]}.`}
            actions={<Button icon="truck" onClick={() => markNow(a.business)} disabled={busy === a.business || !(b?.ready || []).length} variant="primary" size="sm">
              {busy === a.business ? "Marking…" : `Mark RTD now${ready ? ` (${ready})` : ""}`}</Button>}>
            {b && !b.error && (
              <StatGrid className="ui-stats--in">
                <Stat label="Printed, still to pack" value={num(toPack)} />
                <Stat label="Marked ready to dispatch today" value={num(b.marked_today ?? 0)} />
              </StatGrid>
            )}
            {b?.note && <div className="ui-pad"><Alert tone="good" compact>{b.note}</Alert></div>}
            {b?.error ? <div className="ui-pad"><Alert tone="bad">{b.error}</Alert></div>
              : !b || (b.loading && !groups.length) ? <Loading>Reading Seller Hub…</Loading> : (
                <List empty="Nothing printed is waiting to be marked.">
                  {groups.map((g) => (
                    <ListRow key={g.group_id} image={g.image || true} title={<Code>{g.sku || g.group_id}</Code>}
                      right={<>
                        <div><b>{g.packed} of {g.shipments}</b> packed</div>
                        <div className={g.ready ? undefined : "ui-muted"} style={g.ready ? { color: C.good } : undefined}>
                          {g.ready ? (mode[0] === "scan" ? "Marked within a minute" : "Ready to mark") : "Rest still to scan"}</div>
                      </>}>
                      <Meter value={g.shipments ? (100 * g.packed) / g.shipments : 0} tone={g.ready ? "good" : "info"} style={{ marginTop: 6, maxWidth: 320 }} />
                    </ListRow>
                  ))}
                </List>
              )}
          </Card>
        );
      })}
    </Stack>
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
  if (!d) return <Waiting err={err} />;
  const connected = accounts.filter((a) => a.connected);
  const last = d.last_result?.results;
  return (
    <Stack gap={16}>
      {err && <Alert tone="bad">{err}</Alert>}
      <Card title="Automation" desc="Accepts orders by itself. At each label time it prints every label waiting, keeps the PDF under Labels downloaded and sends it to Telegram."
        actions={<Switch checked={d.enabled} disabled={!isAdmin} onChange={(v) => save({ enabled: v })} label={d.enabled ? "On" : "Off"} />}>
        <Stack gap={20}>
          <div>
            <AcceptMode every={d.accept_every} choices={[0, 15, 30, 45, 60, 120]} disabled={!isAdmin} labelTimes={d.label_times}
              onChange={(m) => save({ accept_every: m })} />
            <p className="ui-muted ui-small" style={{ marginTop: 8 }}>Last accepted: {fmtAt(d.last_accept_at)}</p>
          </div>
          <div>
            <SectionTitle small desc={`India time. Last printed: ${fmtAt(d.last_labels_at)}`}>{d.accept_every ? "Print labels at" : "Accept and print at"}</SectionTitle>
            <Row gap={8}>
              {d.label_times.length === 0 && <span className="ui-muted ui-small">No times yet</span>}
              {d.label_times.map((t) => (
                isAdmin ? <Chip key={t} onRemove={() => save({ label_times: d.label_times.filter((x) => x !== t) })} title={`Remove ${timeOf(t)}`}>{timeOf(t)}</Chip> : <Badge key={t}>{timeOf(t)}</Badge>
              ))}
              {isAdmin && <>
                <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="New label time" style={{ width: 130 }} />
                <Button icon="add" onClick={() => time && save({ label_times: [...d.label_times, time] })}>Add time</Button>
              </>}
            </Row>
          </div>
          <Switch checked={d.send_labels} disabled={!isAdmin} onChange={(v) => save({ send_labels: v })} label="Send the labels to Telegram" />
          <RtdModes accounts={accounts} isAdmin={isAdmin} />
          <LabelRetry r={d.label_retry} />
          {last && (
            <div>
              <SectionTitle small desc={fmtAt(d.last_result.at)}>Last {RUN_KIND[d.last_result.kind] || "accept"}</SectionTitle>
              {Object.entries(last).map(([n, r]) => <RunLine key={n} name={n} r={r} />)}
            </div>
          )}
        </Stack>
      </Card>

      {isAdmin && connected.length > 0 && (
        <Card pad={false} title="Run now" desc="Accepts and prints on Flipkart straight away. Accepting waits about a minute for Seller Hub to make the labels.">
          <List>
            {connected.map((a) => (
              <ListRow key={a.business} title={a.business_name} actions={<>
                <Button onClick={() => runNow(a.business, a.business_name, 1)} disabled={!!running} size="sm">
                  {running === `${a.business}-1` ? "Testing…" : "Test with one order"}</Button>
                <Button onClick={() => runNow(a.business, a.business_name, null)} disabled={!!running} size="sm">
                  {running === `${a.business}-all` ? "Running…" : "Accept and print everything"}</Button>
              </>} />
            ))}
          </List>
          {(running || result) && (
            <div className="ui-pad">
              {running && <Loading>Working on Flipkart…</Loading>}
              {result?.error && <Alert tone="bad">{result.error}</Alert>}
              {result?.results && Object.entries(result.results).map(([n, r]) => (
                <Row key={n} gap={8}>
                  <RunLine name={n} r={r} />
                  {r.file_id && <Button icon="printer" onClick={() => openPdf(r.file_id)} variant="primary" size="sm">Print the labels</Button>}
                </Row>
              ))}
            </div>
          )}
        </Card>
      )}

      {d.files.length > 0 && (
        <Card pad={false} title="Labels printed" desc="Open any of these to print it again." actions={<Button to="/label-items" size="sm" iconRight="next">All labels</Button>}>
          <List>
            {d.files.map((f) => (
              <ListRow key={f.id} title={`${f.labels} label${f.labels === 1 ? "" : "s"}`}
                sub={`${fmtAt(f.created_at)} · ${f.businesses.join(", ")} · ${f.trigger === "AUTO" ? "Automatic" : "Run by hand"}`}
                actions={<Button icon="printer" onClick={() => openPdf(f.id)} size="sm">Reprint</Button>} />
            ))}
          </List>
        </Card>
      )}
    </Stack>
  );
}

/** Every business's login card, with the ones that have none behind a button. */
function AccountCards({ d, setD }) {
  const [showAll, setShowAll] = useState(false);
  // Businesses with a login first; the others on request (an admin may have many).
  const withLogin = d.accounts.filter((a) => a.status);
  const without = d.accounts.filter((a) => !a.status);
  const cards = showAll || withLogin.length === 0 ? [...withLogin, ...without] : withLogin;
  return (
    <>
      {cards.map((a) => <AccountCard key={a.business} d={a} isAdmin={d.is_admin} onState={setD} />)}
      {d.is_admin && without.length > 0 && withLogin.length > 0 && (
        <Row><Button icon={showAll ? undefined : "add"} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Hide businesses without Flipkart" : `Connect Flipkart for another business (${without.length})`}
        </Button></Row>
      )}
    </>
  );
}

/** Business Settings → Flipkart: each business's Seller Hub login (connect, OTP, log out) and nothing else. */
export function FlipkartAccounts() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok && Array.isArray(r.data.accounts)) setD(r.data);
    else setErr(r.data.error || r.data.detail || "Couldn't read the Flipkart connections.");
  }, []);
  useEffect(() => { load(); }, [load]);
  if (!d) return <Waiting err={err} />;
  return (
    <Stack gap={16}>
      <SectionTitle desc="Flipkart asks for an OTP at every login. Once in, the login is kept alive and read every 10 minutes.">Seller Hub logins</SectionTitle>
      {err && <Alert tone="bad">{err}</Alert>}
      <AccountCards d={d} setD={setD} />
    </Stack>
  );
}

export function FlipkartSellerTab({ embedded = false }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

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

  if (!ready) return <>{!embedded && <PageHeader title="Flipkart Seller Hub" />}<Waiting err={err} /></>;
  const about = "Each business's Seller Hub login, kept alive and read every 10 minutes. Orders and payments are saved every 30 minutes.";
  const readAll = d.accounts.filter((a) => a.status && a.connected).length > 1 && (
    <Button icon="refresh" onClick={refreshAll} disabled={busy}>{busy ? "Reading Flipkart…" : "Read all now"}</Button>
  );

  return (
    <Stack>
      {!embedded && <PageHeader title="Flipkart Seller Hub" desc={about} actions={readAll} />}
        {embedded && <SectionTitle desc={about} actions={readAll}>Seller Hub logins</SectionTitle>}
        {err && <Alert tone="bad">{err}</Alert>}
        <AccountCards d={d} setD={setD} />
        <FlipkartOtc accounts={d.accounts} />
        <FlipkartActions accounts={d.accounts.filter((a) => a.connected)} onState={setD} />
        <FlipkartOrders accounts={d.accounts.filter((a) => a.connected || a.orders_at)} />
        <FlipkartPayments accounts={d.accounts.filter((a) => a.connected || a.sync_at)} />
        {d.is_admin && <p className="ui-muted ui-small">Printing labels and the manifest will come here once their Seller Hub requests are added. Until then, print labels in Seller Hub.</p>}
    </Stack>
  );
}
