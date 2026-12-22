import React from "react";
import { BarList, Button, C, Card, Grid, Stack, Stat, StatGrid, StatusDot, ago, at, dayLabel, inr, inrShort, num } from "../../ui";
import { AccountsHealth } from "./MeeshoAccounts";
import { LatestLabels } from "./MeeshoAutomation";
import { LossAlerts } from "./LossAlerts";

/*
 * Meesho → Overview: what needs doing now (the KPI strip — each tile opens the
 * tab that deals with it), how orders and money stand, stock, the labels to
 * print, the automation, and every account's health. Built from what the sync
 * worker last read (GET meesho-orders/summary/ + overview/).
 */

const STAGES = [
  { key: "hold", label: "On hold" },
  { key: "pending", label: "Pending" },
  { key: "ready_to_ship", label: "Ready to ship" },
  { key: "shipped", label: "Shipped" },
  { key: "cancelled", label: "Cancelled" },
];
const every = (m) => (!m ? "off" : m < 60 ? `every ${m} min` : m === 60 ? "every hour" : `every ${m / 60} h`);
const clock = (t) => { const [h, m] = t.split(":").map(Number); return new Date(2000, 0, 1, h, m).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }); };

export function MeeshoOverview({ summary, overview, go, onReconnect }) {
  if (!summary || !overview) return null;
  const o = summary.orders, m = summary.money, st = summary.stock, p = summary.packing, auto = summary.automation;
  const atRisk = o.breached + o.breaching_soon;

  return (
    <Stack>
      {/* ── What needs doing now ─────────────────────────────────────────── */}
      <StatGrid>
        <Stat label="To accept" value={num(o.tabs.pending.count)} sub={auto.enabled && auto.accept_every_minutes ? `Accepted automatically ${every(auto.accept_every_minutes)}` : "Accept them on Orders"} onClick={() => go("pending")} tone={o.tabs.pending.count ? "brand" : "neutral"} />
        <Stat label="Ready to ship" value={num(o.tabs.ready_to_ship.count)} sub={o.labels_pending ? `${num(o.labels_pending)} labels not downloaded` : "All labels downloaded"} onClick={() => go("ready_to_ship")} tone="info" />
        <Stat label="SLA at risk" value={num(atRisk)} sub={atRisk ? `${num(o.breached)} breached · ${num(o.breaching_soon)} breaching soon` : `On time · ${num(o.due_today)} to dispatch today`} onClick={() => go("ready_to_ship")} tone={o.breached ? "bad" : atRisk ? "warn" : "good"} />
        <Stat label="Packed today" value={num(p.linked_today)} sub={p.open_problems ? `${num(p.open_problems)} linking problems to look at` : "AWBs linked to packets"} onClick={() => go("linking")} tone={p.open_problems ? "warn" : "good"} />
        <Stat label="Next payout" value={m.next_payout ? inrShort(m.next_payout.net) : "—"} sub={m.next_payout ? dayLabel(m.next_payout.date) : "Nothing scheduled"} onClick={() => go("payments")} tone="good" />
        <Stat label="Outstanding" value={inrShort(m.outstanding_total)} sub={`${num(m.outstanding_orders)} orders still to be paid`} onClick={() => go("payments")} />
      </StatGrid>

      {/* ── SKUs the labels show selling below cost ──────────────────────── */}
      <LossAlerts emptyHint />

      {/* ── Orders & money ───────────────────────────────────────────────── */}
      <Grid min={360}>
        <Card title="Order pipeline" desc={`${num(o.open)} open orders · updated ${ago(o.updated_at)}`}
          actions={<Button onClick={() => go("pending")} size="sm">Open orders</Button>}>
          <BarList color={C.info} onRow={(r) => go(r.key === "hold" ? "pending" : r.key)}
            rows={STAGES.map((s) => ({
              key: s.key, label: s.label, value: o.tabs[s.key]?.count || 0,
              tooltip: `${s.label}: ${num(o.tabs[s.key]?.count || 0)}` + Object.entries(o.tabs[s.key]?.by_business || {}).map(([b, n]) => `\n${b}: ${num(n)}`).join(""),
            }))} />
          <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 14, paddingTop: 12, borderTop: `1px solid ${C.sunken}` }}>
            <StatusDot tone={o.breached ? "bad" : "good"}>{num(o.breached)} past SLA</StatusDot>
            <StatusDot tone={o.breaching_soon ? "warn" : "good"}>{num(o.breaching_soon)} breaching soon</StatusDot>
            <StatusDot tone="info">{num(o.due_today)} to dispatch today</StatusDot>
          </div>
        </Card>

        <Card title="Money" desc={m.last_payout ? `Last payout ${inr(m.last_payout.net)} on ${dayLabel(m.last_payout.date)}` : "From Meesho's payments page"}
          actions={<Button onClick={() => go("payments")} size="sm">Open payments</Button>}>
          <StatGrid min={110} style={{ marginBottom: 14 }}>
            <Stat label="Paid · 30 days" value={inrShort(m.paid_30d)} tone="good" hint={inr(m.paid_30d)} />
            <Stat label="Upcoming · 7 days" value={inrShort(m.upcoming_7d)} tone="info" hint={inr(m.upcoming_7d)} />
            <Stat label="Outstanding" value={inrShort(m.outstanding_total)} hint={inr(m.outstanding_total)} />
          </StatGrid>
          <div style={{ fontSize: 12, fontWeight: 600, color: C.muted, marginBottom: 8 }}>Upcoming payouts</div>
          {m.upcoming.length ? (
            <BarList color={C.good} format={(v) => inr(v)} rows={m.upcoming.map((d) => ({ key: d.date, label: dayLabel(d.date), value: d.net }))} />
          ) : <div style={{ fontSize: 13, color: C.faint }}>No payouts scheduled — or payments not read yet.</div>}
        </Card>
      </Grid>

      {/* ── Stock, labels, automation ────────────────────────────────────── */}
      <Grid min={300}>
        <Card title="Stock" desc={`${num(st.skus_live)} SKUs live on Meesho`}
          actions={<Button onClick={() => go("inventory")} size="sm">Open inventory</Button>}>
          <StatGrid min={110}>
            <Stat label="Live catalogs" value={num(st.active)} />
            <Stat label="Paused" value={num(st.paused)} tone={st.paused ? "warn" : undefined} />
            <Stat label="Out of stock" value={num(st.out_of_stock)} tone={st.out_of_stock ? "bad" : "good"} hint="Live SKUs with 0 stock" />
            <Stat label="Low stock" value={num(st.low_stock)} tone={st.low_stock ? "warn" : undefined} hint="Live SKUs with under 10 in stock" />
          </StatGrid>
          <div style={{ fontSize: 12, color: C.muted, marginTop: 12 }}>
            {num(st.activation_pending)} waiting for activation · {num(st.blocked)} blocked
          </div>
        </Card>

        <div style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
          <LatestLabels emptyHint />
        </div>

        <Card title="Automation" desc={auto.enabled ? "Running for every connected business" : "Switched off"}
          actions={<Button onClick={() => go("settings")} size="sm">Settings</Button>}>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13 }}>
            <StatusDot tone={auto.enabled ? "good" : "neutral"}>{auto.enabled ? "On" : "Off — nothing is accepted or labelled by itself"}</StatusDot>
            <div><span style={{ color: C.muted }}>Accept pending: </span><b>{every(auto.accept_every_minutes)}</b>
              {auto.enabled && auto.next_accept_at ? <span style={{ color: C.muted }}> · next {at(auto.next_accept_at)}</span> : null}</div>
            <div><span style={{ color: C.muted }}>Labels ready: </span><b>{auto.label_times.length ? auto.label_times.map(clock).join(", ") : "by hand only"}</b>
              {auto.enabled && auto.next_labels_at ? <span style={{ color: C.muted }}> · next {at(auto.next_labels_at)}</span> : null}</div>
          </div>
        </Card>
      </Grid>

      {/* ── Accounts ─────────────────────────────────────────────────────── */}
      <Card title="Meesho accounts" desc="When each business's data was last read from Meesho" pad={false}
        actions={<Button onClick={() => go("settings")} size="sm">Manage</Button>}>
        <AccountsHealth businesses={overview.businesses} isAdmin={overview.is_admin} onReconnect={onReconnect} compact />
      </Card>
    </Stack>
  );
}
