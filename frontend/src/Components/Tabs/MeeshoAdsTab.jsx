import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, C, Card, Columns, EmptyState, ErrorState, FilterChips, Input, Meter, PageSkeleton, SearchInput, SectionTitle,
  Segmented, Stack, Stat, StatGrid, StatusDot, Switch, Thumb, Toolbar, ago, confirm, dayLabel, inr, inrShort, num, toast, words,
} from "../../ui";
import { DayColumns } from "../Charts/DayColumns";
import { API } from "../../lib/apiBase";

/*
 * Meesho → Ads. What the sync reads off the panel's Advertisement page every
 * few minutes (server: meesho_ads.py, worker: MeeshoAdsJob):
 *   the days' spend, ad orders and Meesho's ROI;
 *   today's live catalogs against the auto-pause rule (over ₹X today with no
 *   order → paused in its campaign), with Pause / Resume by hand;
 *   each catalog's true ROI — its ad orders × what an order of it really nets
 *   (settled payments less costs, returns included) less the ad cost with GST;
 *   every campaign, and every pause the rule or a person made.
 */

async function api(path = "", method = "GET", body) {
  const res = await fetch(`${API}/meesho-ads/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const data = res ? await res.json().catch(() => ({})) : { error: "Couldn't reach the server." };
  return { ok: !!res && res.ok, data };
}

const RANGES = [7, 14, 30, 90];
const isoDay = (d) => d.toISOString().slice(0, 10);
const pct = (v, d = 1) => (v === null || v === undefined ? "—" : `${Number(v).toFixed(d).replace("-", "−")}%`);
const x2 = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(2));
const VERDICT = {
  scale: ["good", "Scale up"], keep: ["good", "Profitable"], learning: ["info", "Too early"], losing: ["bad", "Losing"], pause: ["bad", "Pause it"], loss_anyway: ["bad", "Loss without ads"], no_cost: ["neutral", "No cost price"],
};
const PAUSE_STATE = { PAUSED: ["warn", "Paused"], RESUMED: ["good", "Resumed"], FAILED: ["bad", "Failed"], QUEUED: ["info", "Sending"] };

const Name = ({ img, name, sub }) => (
  <span className="ui-product"><Thumb src={img} size={36} /><span className="ui-product__text"><span className="ui-clip" style={{ maxWidth: 230 }} title={name}>{name || "—"}</span>{sub && <span className="ui-product__meta">{sub}</span>}</span></span>
);

function RuleCard({ rule, admin, onSaved }) {
  const [spend, setSpend] = useState(rule.spend);
  const [orders, setOrders] = useState(rule.orders);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSpend(rule.spend); setOrders(rule.orders); }, [rule.spend, rule.orders]);
  const save = async (patch) => {
    if (patch.auto_pause && !(await confirm({ title: "Turn on auto-pause?", action: "Turn on", body: `Every ${rule.every || 5} minutes, any catalog in a live campaign that has spent over ₹${spend} today with ${Number(orders) ? `${orders} or fewer orders` : "no order"} is paused in that campaign on Meesho. The product stays live. Only its ad stops.` }))) return;
    setBusy(true);
    const r = await api("rule/", "POST", patch);
    setBusy(false);
    if (r.ok) { onSaved(r.data.rule); toast("Auto-pause saved.", "good"); } else toast(r.data.error || "Couldn't save it.", "bad");
  };
  const changed = Number(spend) !== rule.spend || Number(orders) !== rule.orders;
  return (
    <Card title="Auto-pause" desc={`Every ${rule.every || 5} minutes, stops the ad of a catalog that spends too much without orders. The product stays live.`}
      actions={admin ? <Switch label={rule.auto_pause ? "On" : "Off"} checked={!!rule.auto_pause} disabled={busy} onChange={() => save({ auto_pause: !rule.auto_pause, spend, orders })} /> : <StatusDot tone={rule.auto_pause ? "good" : "neutral"}>{rule.auto_pause ? "On" : "Off"}</StatusDot>}>
      <div className="ui-actions ui-small">
        <span>Pause when today's spend is over ₹</span>
        <Input type="number" min={5} step={1} size="sm" value={spend} disabled={!admin || busy} onChange={(e) => setSpend(e.target.value)} style={{ width: 80 }} aria-label="Spend limit in rupees" />
        <span>with at most</span>
        <Input type="number" min={0} max={20} size="sm" value={orders} disabled={!admin || busy} onChange={(e) => setOrders(e.target.value)} style={{ width: 64 }} aria-label="Orders allowed" />
        <span>orders today.</span>
        {admin && changed && <Button size="sm" variant="primary" loading={busy} onClick={() => save({ spend, orders })}>Save</Button>}
      </div>
      <p className="ui-small ui-muted" style={{ marginTop: 10 }}>A catalog you resume by hand is left alone for the rest of that day. Every pause is logged at the bottom of the page.</p>
    </Card>
  );
}

function LiveToday({ b, rule, admin, onAct, acting }) {
  const rows = b.today.catalogs;
  return (
    <Card pad={false} title="Live today" desc={`${dayLabel(b.today.date)}: ${inr(b.today.spend, 2)} spent, ${num(b.today.orders)} ${b.today.orders === 1 ? "order" : "orders"}, ROI ${x2(b.today.roi)}`}>
      {!rows.length ? <EmptyState compact icon="campaign" title="No live campaign today" /> : (
        <Columns rows={rows} rowKey={(r) => `${r.campaign_id}-${r.catalog_id}`} maxHeight={520} minWidth={980} cols={[
          { label: "Catalog", render: (r) => <Name img={r.image} name={r.name} sub={r.catalog_id} /> },
          { label: "Ad", nowrap: true, render: (r) => <StatusDot tone={r.status === "ACTIVE" ? "good" : "neutral"}>{r.status === "ACTIVE" ? "Active" : "Paused"}</StatusDot> },
          { label: "Spend", num: true, strong: true, render: (r) => {
            const share = Math.min(100, (100 * r.spend) / Math.max(rule.spend, 1));
            return <>{inr(r.spend, 2)}{r.status === "ACTIVE" && r.orders <= rule.orders && <Meter label={`Spent of the ₹${rule.spend} limit`} value={share} height={4} tone={share >= 100 ? "bad" : share > 70 ? "warn" : "info"} style={{ width: 90, marginLeft: "auto", marginTop: 4 }} />}</>;
          } },
          { label: "Orders", num: true, render: (r) => num(r.orders) },
          { label: "Revenue", num: true, render: (r) => inr(r.revenue) },
          { label: "ROI", num: true, render: (r) => x2(r.roi) },
          { label: "Clicks", num: true, render: (r) => num(r.clicks) },
          { label: "Click rate", num: true, render: (r) => pct(r.ctr, 2) },
          { label: "Auto-pause", nowrap: true, render: (r) => (r.over_limit ? <Badge tone="bad">{rule.auto_pause ? "Over, pausing" : "Over the limit"}</Badge> : r.left_before_pause !== null ? <span className="ui-muted">{inr(r.left_before_pause, 2)} left</span> : "—") },
          ...(admin ? [{ label: "", num: true, render: (r) => <Button size="sm" disabled={acting} onClick={() => onAct(b, r, r.status === "ACTIVE" ? "pause" : "resume")}>{r.status === "ACTIVE" ? "Pause ad" : "Resume ad"}</Button> }] : []),
        ]} />
      )}
    </Card>
  );
}

// v: what a column sorts by. hint: what it means, on hover and in the note under the table.
const CAT_COLS = [
  { k: "name", label: "Catalog", render: (c) => <Name img={c.image} name={c.name} sub={`${c.catalog_id}, ${c.campaigns} ${c.campaigns === 1 ? "campaign" : "campaigns"}${c.live_in.length ? ", live" : ""}`} /> },
  { k: "verdict", label: "Verdict", render: (c) => { const [tone, label] = VERDICT[c.verdict] || VERDICT.no_cost; return <div style={{ minWidth: 200 }}><Badge tone={tone}>{label}</Badge><div className="ui-small ui-muted">{c.verdict_text}</div></div>; } },
  { k: "profit", label: "True profit", num: true, strong: true, v: (c) => c.true_profit, tone: (c) => (c.true_profit === null ? undefined : c.true_profit >= 0 ? "good" : "bad"), render: (c) => inr(c.true_profit) },
  { k: "troi", label: "True ROI", num: true, v: (c) => c.true_roi_pct, render: (c) => pct(c.true_roi_pct, 0) },
  { k: "spend", label: "Spend", num: true, v: (c) => c.lifetime.spend, render: (c) => inr(c.lifetime.spend) },
  { k: "orders", label: "Ad orders", num: true, v: (c) => c.lifetime.orders, render: (c) => num(c.lifetime.orders) },
  { k: "revenue", label: "Ad revenue", num: true, v: (c) => c.lifetime.revenue, render: (c) => inr(c.lifetime.revenue) },
  { k: "cpo", label: "Cost per order", num: true, v: (c) => c.lifetime.cpo, render: (c) => inr(c.lifetime.cpo) },
  { k: "npo", label: "Earns per order", num: true, v: (c) => c.economics.net_per_order, render: (c) => <span title={`${c.economics.orders} orders judged${c.economics.unpriced ? `, ${c.economics.unpriced} without a cost price` : ""}`}>{inr(c.economics.net_per_order)}</span> },
  { k: "roi", label: "Meesho ROI", num: true, v: (c) => c.lifetime.roi, render: (c) => x2(c.lifetime.roi) },
  { k: "be", label: "Break-even ROI", num: true, v: (c) => c.breakeven_roi, tone: (c) => (c.breakeven_roi && c.lifetime.roi !== null ? (c.lifetime.roi >= c.breakeven_roi ? "good" : "bad") : undefined), render: (c) => x2(c.breakeven_roi) },
  { k: "ret", label: "Returns", num: true, v: (c) => c.economics.return_pct, render: (c) => pct(c.economics.return_pct, 0) },
].map((c) => ({ ...c, sort: c.v ? c.k : undefined }));

function Catalogs({ b }) {
  const [sort, setSort] = useState({ k: "spend", dir: "desc" });
  const [only, setOnly] = useState("all");
  const [q, setQ] = useState("");
  const rows = useMemo(() => {
    const col = CAT_COLS.find((c) => c.k === sort.k);
    let xs = b.catalogs.filter((c) => (only === "all" || (only === "live" ? c.live_in.length : c.verdict === only))
      && (!q || `${c.name} ${c.catalog_id}`.toLowerCase().includes(q.toLowerCase())));
    if (col?.v) xs = [...xs].sort((a, z) => ((col.v(a) ?? -1e12) - (col.v(z) ?? -1e12)) * (sort.dir === "desc" ? -1 : 1));
    return xs;
  }, [b.catalogs, sort, only, q]);
  const counts = b.catalogs.reduce((m, c) => ({ ...m, [c.verdict]: (m[c.verdict] || 0) + 1 }), {});
  const live = b.catalogs.filter((c) => c.live_in.length).length;
  return (
    <Card pad={false} title="What each catalog really earns" desc="All its campaigns together. True profit is its ad orders times what an order earns after every cost and return, less the ad spend with 18% GST.">
      <Toolbar inCard>
        <SearchInput value={q} onChange={setQ} placeholder="Search catalogs" />
        <FilterChips value={only} onChange={setOnly} options={[{ value: "all", label: "All", count: b.catalogs.length }, { value: "live", label: "In a live campaign", count: live },
          ...Object.entries(VERDICT).filter(([k]) => counts[k]).map(([k, [, label]]) => ({ value: k, label, count: counts[k] }))]} />
      </Toolbar>
      <Columns rows={rows} rowKey={(c) => c.catalog_id} maxHeight={560} minWidth={1320} empty="No catalog matches." sort={{ by: sort.k, dir: sort.dir }} cols={CAT_COLS}
        onSort={(k) => setSort((s) => ({ k, dir: s.k === k && s.dir === "desc" ? "asc" : "desc" }))} />
      <p className="ui-foot">Earns per order comes from your own settled payments and costs over the last 120 days. Below its break-even ROI, a catalog's ads cost more than its orders earn.</p>
    </Card>
  );
}

function Campaigns({ b }) {
  const [all, setAll] = useState(false);
  const rows = all ? b.campaigns : b.campaigns.slice(0, 15);
  return (
    <Card pad={false} title="Campaigns" desc="Figures since each one started, from Meesho" actions={b.campaigns.length > 15 && <Button size="sm" onClick={() => setAll(!all)}>{all ? "Show the newest 15" : `Show all ${b.campaigns.length}`}</Button>}>
      <Columns rows={rows} rowKey={(c) => c.campaign_id} maxHeight={520} minWidth={1080} cols={[
        { label: "Campaign", render: (c) => <Name img={c.image} name={c.name} sub={[c.campaign_id, words(c.bid_type || c.type), c.bid && `bid ${c.bid}`].filter(Boolean).join(", ")} /> },
        { label: "Status", nowrap: true, render: (c) => <StatusDot tone={c.status === "LIVE" ? "good" : "neutral"}>{c.status === "LIVE" ? `Live${c.feedback ? `, ${c.feedback.toLowerCase()}` : ""}` : words(c.reason || c.status)}</StatusDot> },
        { label: "Ran", nowrap: true, render: (c) => <>{dayLabel(c.start)}{c.end && <div className="ui-small ui-muted">to {dayLabel(c.end)}</div>}</> },
        { label: "Catalogs", num: true, render: (c) => num(c.catalog_count) },
        { label: "Budget", num: true, render: (c) => inr(c.budget) },
        { label: "Spend", num: true, strong: true, render: (c) => inr(c.spend) },
        { label: "Orders", num: true, render: (c) => num(c.orders) },
        { label: "Revenue", num: true, render: (c) => inr(c.revenue) },
        { label: "ROI", num: true, render: (c) => x2(c.roi) },
        { label: "Cost per order", num: true, render: (c) => inr(c.cpo) },
        { label: "Click rate", num: true, render: (c) => pct(c.ctr, 2) },
      ]} />
    </Card>
  );
}

function PauseLog({ b }) {
  if (!b.pauses.length) return null;
  return (
    <Card pad={false} title="Ads paused and resumed" desc="By auto-pause or by hand, with the day's figures at the time">
      <Columns rows={b.pauses} rowKey={(p) => p.id} maxHeight={360} minWidth={760} cols={[
        { label: "When", nowrap: true, muted: true, render: (p) => ago(p.at) },
        { label: "Catalog", render: (p) => <>{p.name || p.catalog_id}<div className="ui-small ui-muted">Catalog {p.catalog_id}, campaign {p.campaign_id}</div></> },
        { label: "What", render: (p) => `${p.action === "PAUSE" ? "Pause" : "Resume"}, ${p.trigger === "AUTO" ? `auto-pause over ₹${p.limit}` : `by ${p.by || "hand"}`}` },
        { label: "Spend that day", num: true, render: (p) => inr(p.spend, 2) },
        { label: "Orders", num: true, render: (p) => num(p.orders) },
        { label: "Result", render: (p) => { const [tone, label] = PAUSE_STATE[p.status] || ["neutral", words(p.status)]; return <><Badge tone={tone}>{label}</Badge>{p.status === "FAILED" && <div className="ui-small ui-muted">{p.message}</div>}</>; } },
      ]} />
    </Card>
  );
}

function Business({ b, rule, admin, onAct, acting, showName }) {
  const t = b.totals;
  const tp = b.true;
  const deductedOff = b.deducted.ads_cost !== null && b.deducted.panel_with_gst
    && Math.abs(b.deducted.ads_cost - b.deducted.panel_with_gst) > Math.max(50, b.deducted.panel_with_gst * 0.1);
  const spend = b.series.map((d) => ({ ...d, sold: d.orders ? d.spend : 0, unsold: d.orders ? 0 : d.spend }));
  return (
    <Stack>
      {showName && <SectionTitle>{b.business}</SectionTitle>}
      {!b.campaigns.length ? (
        <Card><EmptyState compact icon="campaign" title="No ads read yet">{b.last_run ? `Last read: ${words(b.last_run.status).toLowerCase()}. ${b.last_run.message}` : "Press Refresh, or wait for the next read. Meesho is read every 5 minutes."}</EmptyState></Card>
      ) : <>
        <StatGrid min={175}>
          <Stat label="Ad spend" value={inrShort(t.spend)} sub={`${inr(t.cost_with_gst)} with GST`} />
          <Stat label="Ad orders" value={num(t.orders)} sub={t.orders ? `${inr(t.cpo)} each, from ${pct(t.cvr, 2)} of clicks` : "None from ads yet"} />
          <Stat label="Ad revenue" value={inrShort(t.revenue)} sub={t.orders ? `${inr(t.aov)} an order` : undefined} />
          <Stat label="Meesho ROI" value={x2(t.roi)} sub="Ad revenue for each ₹1 spent" tone={t.roi === null || t.roi >= 5 ? undefined : "bad"} />
          <Stat label="True profit from ads" value={inr(tp.profit)} tone={tp.spend_judged ? (tp.profit >= 0 ? "good" : "bad") : undefined}
            sub={tp.spend_judged ? `On ${inr(tp.spend_judged)} of spend${tp.spend_unpriced ? `. ${inr(tp.spend_unpriced)} has no cost price` : ""}` : "No daily catalog figures yet"} />
          <Stat label="Clicks" value={num(t.clicks)} sub={t.clicks ? `${pct(t.ctr, 2)} of ${num(t.views)} views, ${inr(t.cpc, 2)} each` : `${num(t.views)} views`} />
        </StatGrid>
        {b.range.days_read < b.range.days && <Alert tone="info" compact>{b.range.days_read} of these {b.range.days} days have been read from Meesho so far.</Alert>}
        {deductedOff && (
          <Alert tone="warn" title={`Meesho took ${inr(b.deducted.ads_cost)} for ads in these days' payments, but its panel shows ${inr(b.deducted.panel_with_gst)} with GST`}>
            The payment can cover other days' spend, or a payment file isn't uploaded yet.
          </Alert>
        )}
        {b.insights?.map((i, k) => <Alert key={k} tone={["good", "bad"].includes(i.level) ? i.level : "warn"} title={i.title}>{i.detail}</Alert>)}
        <LiveToday b={b} rule={rule} admin={admin} onAct={onAct} acting={acting} />
        <Card title="Spend per day" desc={`${dayLabel(b.range.from)} to ${dayLabel(b.range.to)}`}>
          <DayColumns data={spend} height={190} format={(v) => inrShort(v)} ariaLabel="Ad spend per day" series={[{ k: "sold", label: "Days with orders", color: C.info }, { k: "unsold", label: "Days without an order", color: C.faint }]}
            tip={(d) => (d.read ? <><div>Spend {inr(d.spend, 2)}, {num(d.orders)} orders</div><div>Revenue {inr(d.revenue)}, ROI {d.spend ? x2(d.revenue / d.spend) : "—"}</div></> : <div>Not read yet</div>)} />
        </Card>
        <Catalogs b={b} />
        <Campaigns b={b} />
        <PauseLog b={b} />
      </>}
    </Stack>
  );
}

export function MeeshoAdsTab() {
  const [days, setDays] = useState(30);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);

  const load = useCallback(async (quiet) => {
    if (!quiet) setLoading(true);
    const to = new Date();
    const from = new Date(Date.now() - (days - 1) * 86400000);
    const r = await api(`?date_from=${isoDay(from)}&date_to=${isoDay(to)}`);
    setLoading(false);
    if (r.ok) { setData(r.data); setErr(null); } else setErr(r.data.error || "Couldn't load the ads.");
  }, [days]);
  useEffect(() => { load(); }, [load]);
  // The worker reads every few minutes: keep the page current while it's open.
  useEffect(() => { const t = setInterval(() => load(true), 60000); return () => clearInterval(t); }, [load]);

  const refresh = async () => {
    const r = await api("refresh/", "POST", {});
    toast(r.ok ? "Reading Meesho Ads. The page updates in a minute or so." : r.data.error || "Couldn't start the read.", r.ok ? "good" : "bad");
    if (r.ok) setTimeout(() => load(true), 45000);
  };
  const act = async (b, row, action) => {
    const what = action === "pause" ? "Pause ad" : "Resume ad";
    if (!(await confirm({ title: `${what} ${row.name || row.catalog_id}?`, action: what, body: `In campaign ${row.campaign_id} on Meesho. Today: ${inr(row.spend, 2)} spent, ${row.orders} orders.${action === "resume" ? " Auto-pause leaves it alone for the rest of today." : ""}` }))) return;
    setActing(true);
    const r = await api("catalog/", "POST", { business: b.business_id, campaign_id: row.campaign_id, catalog_id: row.catalog_id, action });
    setActing(false);
    toast(r.ok ? "Sent to Meesho. The log at the bottom shows when it's done." : r.data.error || "Couldn't send it.", r.ok ? "good" : "bad");
    if (r.ok) { setTimeout(() => load(true), 8000); setTimeout(() => load(true), 25000); }
  };

  if (loading && !data) return <PageSkeleton />;
  if (err && !data) return <ErrorState title="Couldn't load the ads" message={err} onRetry={() => load()} />;
  const many = data.businesses.length > 1;
  const lastRead = data.businesses.map((b) => b.last_read).filter(Boolean).sort().pop();
  return (
    <Stack>
      <Toolbar right={<><span className="ui-small ui-muted">Read {ago(lastRead)}</span><Button size="sm" icon="refresh" onClick={refresh}>Refresh</Button></>}>
        <Segmented label="Days" value={days} onChange={setDays} options={RANGES.map((n) => ({ value: n, label: `${n} days` }))} />
      </Toolbar>
      {err && <Alert tone="bad">{err}</Alert>}
      <RuleCard rule={data.rule} admin={data.admin} onSaved={(rule) => setData((d) => ({ ...d, rule }))} />
      {data.businesses.map((b) => <Business key={b.business_id} b={b} rule={data.rule} admin={data.admin} onAct={act} acting={acting} showName={many} />)}
    </Stack>
  );
}
