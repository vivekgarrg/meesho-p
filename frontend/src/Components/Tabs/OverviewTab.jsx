import React, { useState, useEffect } from 'react';
import {
  Alert, Badge, Button, C, CHART_COLORS, Card, Checkbox, EmptyState, Grid, Lines, Loading, Money, PageSkeleton, Row, SectionTitle,
  Segmented, Stack, Stat, StatGrid, StatusDot, Table, Td, Th, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
// Seller Hub as it is now — loaded only when its tab opens.
const FlipkartLive = (name) => React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m[name] })));
import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";
// Loaded only when its tab is opened: it brings every Meesho section with it.
const MeeshoHubTab = React.lazy(() => import("./MeeshoHubTab").then((m) => ({ default: m.MeeshoHubTab })));
import { withPlatformSplit } from "../shared/Platform";
import { CompareTable, Delta, LifetimeTotals, NoChart, Nudge, OutcomeStrip, OutcomeTable, ProfitHeadline, daysCovered, fmtNum, fmtPct, parseYmd, pctOf, previousRange, ratio } from "../shared/ProfitParts";
import { FlipkartOverviewPanel } from '../Flipkart/FlipkartOverviewPanel';
import { TodayFlowStrip } from './DailyFlow';
import { useNavigate } from 'react-router-dom';
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { useBusiness } from '../../contexts/BusinessContext';
import { useCombinedView } from '../../contexts/CombinedViewContext';
import { mergeProfitResponses, mergeDashboardResponses } from '../../lib/combinedMerge';

const fmtShort = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleString('en-IN', { month: 'short', year: '2-digit' });
};

/**
 * Packaging actually charged to profit, and the switch that decides it.
 *
 * A box is consumed the moment an order is packed, so whether a return or an
 * RTO should still carry that cost is the owner's call rather than something
 * the data can answer — which is why the policy is edited right next to the
 * number it moves.
 */
function PackagingCard({ profit, settings, onSave, saving }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(null);

  const charged = settings?.packaging_statuses || profit?.packaging_statuses || [];
  const current = picked ?? charged;
  const sold = Number(profit?.total_packaging_cost ?? 0);
  const back = Number(profit?.total_packaging_cost_for_returns ?? 0);
  const all = Number(profit?.total_packaging_cost_all ?? sold + back);

  const toggle = (v) =>
    setPicked((p) => {
      const base = p ?? charged;
      return base.includes(v) ? base.filter((x) => x !== v) : [...base, v];
    });

  const dirty = picked && (picked.length !== charged.length || picked.some((v) => !charged.includes(v)));

  const statuses = settings?.available_statuses || [];
  return (
    <Card title="Packaging" desc="Taken off profit in this period."
      actions={<Button size="sm" onClick={() => { setOpen((o) => !o); setPicked(null); }}>{open ? 'Close' : 'Change'}</Button>}>
      <Lines rows={[
        { label: 'On orders that sold', note: 'Delivered, exchanged and claim orders', value: fmt(sold) },
        { label: 'On orders that came back', value: fmt(back),
          note: back > 0 ? 'Returns and RTO: the box went out and was lost' : 'Not charged. Use Change to include them' },
        { label: 'Packaging in all', value: fmt(all), total: true },
      ]} />
      <Row gap={6} style={{ marginTop: 10 }}>
        <span className="ui-label">Charged on</span>
        {statuses.map((s) => <Badge key={s.value} tone={current.includes(s.value) ? "good" : "neutral"} icon={current.includes(s.value) ? "check" : undefined}>{s.label}</Badge>)}
      </Row>

      {open && (
        <div className="ui-inset" style={{ marginTop: 14 }}>
          <p className="ui-muted" style={{ fontSize: 13 }}>Which outcomes should carry the cost of their box? Only you can say; the data can't.</p>
          <Stack gap={8} style={{ marginTop: 10 }}>
            {statuses.map((s) => <Checkbox key={s.value} checked={current.includes(s.value)} onChange={() => toggle(s.value)} label={s.label} />)}
            <Checkbox checked={!!settings?.exchange_uses_two_packets} onChange={(on) => onSave({ exchange_uses_two_packets: on })}
              label="An exchange uses two boxes" hint="It ships out twice. Saved straight away." />
          </Stack>
          <Row style={{ marginTop: 12 }}>
            <Button size="sm" variant="primary" loading={saving} disabled={!dirty} onClick={() => onSave({ packaging_statuses: current }).then(() => setPicked(null))}>Save</Button>
            <Button size="sm" onClick={() => setPicked(null)} disabled={!dirty}>Undo</Button>
          </Row>
        </div>
      )}
    </Card>
  );
}

/**
 * The GST position: tax collected on what sold, less tax already paid on the
 * stock that sold. The difference is what actually has to be handed over.
 */
function TaxCard({ profit, settings, onSave, saving }) {
  const g = profit?.gst_summary;
  if (!g) return null;
  const out = Number(g.output_gst || 0);
  const inp = Number(g.input_gst || 0);
  const due = Number(g.net_payable || 0);
  const owing = due >= 0;

  return (
    <Card title="GST to pay" desc={`On the ${num(g.orders_counted)} orders that sold. A return never transferred goods, so it carries no tax.`}>
      <Lines rows={[
        { sign: "+", label: 'GST collected on sales', note: `On ${fmt(g.output_base)} of taxable sales`, value: fmt(out) },
        { sign: "−", label: 'GST already paid on purchases', note: `On ${fmt(g.input_base)} of stock that sold`, value: fmt(inp) },
        { sign: "=", label: owing ? 'To pay the government' : 'Credit carried forward', value: fmt(Math.abs(due)), tone: Number(due) ? (owing ? "bad" : "good") : undefined, total: true },
      ]} />
      <div className="ui-inset" style={{ marginTop: 12 }}>
        <Checkbox checked={!!settings?.sale_price_includes_gst} disabled={saving} onChange={(on) => onSave({ sale_price_includes_gst: on })}
          label="My Meesho prices already include GST"
          hint="On: a ₹340 sale at 5% has ₹16.19 of tax inside it. Off: ₹17.00 is added on top. Meesho's own field is “listing price incl. taxes”, so on is almost always right." />
      </div>
    </Card>
  );
}

const orderDays = (dash) => (dash?.order_stats?.daily || []).map((r) => r.order_date);

function periodMetrics(profit, dash, days) {
  if (!profit) return null;
  const os = profit.order_summary || {};
  const packed = dash?.order_stats?.total || profit.order_count || 0;
  const net = Number(profit.net_revenue ?? 0);
  const invested = Number(profit.total_purchase_cost ?? 0);
  const gross = Number(profit.gross_revenue ?? 0);
  const nRet = os.return_summary?.order_count ?? 0;
  const nRTO = os.rto_summary?.order_count ?? 0;
  const nDel = os.delivered_summary?.order_count ?? 0;
  return {
    packed,
    days,
    net,
    roi: ratio(net, invested),
    margin: ratio(net, gross),
    returnPct: ratio(nRet, packed),
    rtoPct: ratio(nRTO, packed),
    deliveredPct: ratio(nDel, packed),
    adsPct: ratio(Math.abs(Number(profit.total_ads_cost ?? 0)), gross),
    ordersPerDay: packed / days,
    profitPerDay: net / days,
    profitPerOrder: packed > 0 ? net / packed : null,
  };
}

function PercentageInsights({ cur, prev, prevLabel, hasPeriod }) {
  if (!cur) return null;
  const rows = [
    { label: 'Orders packed', cur: cur.packed, prev: prev?.packed, f: fmtNum, mode: 'pct' },
    { label: 'Net profit', cur: cur.net, prev: prev?.net, f: fmt, mode: 'pct' },
    { label: 'ROI', cur: cur.roi, prev: prev?.roi, f: fmtPct, mode: 'pts' },
    { label: 'Profit margin', cur: cur.margin, prev: prev?.margin, f: fmtPct, mode: 'pts' },
    { label: 'Delivered', cur: cur.deliveredPct, prev: prev?.deliveredPct, f: fmtPct, mode: 'pts' },
    { label: 'Returned', cur: cur.returnPct, prev: prev?.returnPct, f: fmtPct, mode: 'pts', down: true },
    { label: 'RTO', cur: cur.rtoPct, prev: prev?.rtoPct, f: fmtPct, mode: 'pts', down: true },
    { label: 'Ads, of revenue', cur: cur.adsPct, prev: prev?.adsPct, f: fmtPct, mode: 'pts', down: true },
    { label: 'Orders a day', cur: cur.ordersPerDay, prev: prev?.ordersPerDay, f: fmtNum, mode: 'pct' },
    { label: 'Profit a day', cur: cur.profitPerDay, prev: prev?.profitPerDay, f: fmt, mode: 'pct' },
    { label: 'Profit an order', cur: cur.profitPerOrder, prev: prev?.profitPerOrder, f: (v) => (v == null ? '—' : fmt(v)), mode: 'pct' },
  ];
  return (
    <>
      <StatGrid>
        <Stat label="ROI" value={fmtPct(cur.roi)} sub="Net profit over purchase cost" tone={cur.roi == null ? undefined : cur.roi >= 0 ? "good" : "bad"} />
        <Stat label="Returned" value={fmtPct(cur.returnPct)} sub={`Of ${fmtNum(cur.packed)} orders packed`} />
        <Stat label="RTO" value={fmtPct(cur.rtoPct)} sub="Of orders packed" />
        <Stat label="Orders against before" value={prev ? <Delta cur={cur.packed} prev={prev.packed} /> : '—'} sub={prev ? `${fmtNum(prev.packed)} to ${fmtNum(cur.packed)}` : hasPeriod ? 'No earlier data' : 'Pick a month to compare'} />
        <Stat label="Orders a day" value={fmtNum(cur.ordersPerDay)} sub={`Over ${cur.days} day${cur.days === 1 ? '' : 's'}`} />
        <Stat label="Profit a day" value={<Money value={cur.profitPerDay} />} sub={cur.profitPerOrder == null ? undefined : `${fmt(cur.profitPerOrder)} an order`} />
      </StatGrid>
      <Card pad={false} title={prev ? 'This period against the one before' : 'Figures for this period'}
        desc={prev ? 'Shares are of orders packed; their change is in percentage points. A month in progress is compared with the whole month before it, so the per-day figures are the fairer read.'
          : `Shares are of orders packed. ${hasPeriod ? 'There is no earlier data to compare with.' : 'Pick a month at the top to compare it with the one before.'}`}>
        <CompareTable rows={rows} hasPrev={!!prev} prevLabel={prevLabel} />
      </Card>
    </>
  );
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const shortDate = (d) => String(d).slice(5);

/** Sum the per-day rows of several businesses into one, keyed by date. */
function mergeDailyRows(responses) {
  const byDate = {};
  responses.forEach((r) =>
    (r?.days || []).forEach((row) => {
      const acc = (byDate[row.date] ||= { date: row.date });
      Object.entries(row).forEach(([k, v]) => {
        if (k !== 'date' && typeof v === 'number') acc[k] = (acc[k] || 0) + v;
      });
    }),
  );
  return Object.values(byDate).sort((a, b) => (a.date > b.date ? 1 : -1));
}

function InsightsPanel({ cur, prev, prevLabel, hasPeriod, profit, dash, daily, dailyLoading, isAllTime }) {
  const os = profit?.order_summary || {};

  const dailyRows = (() => {
    let running = 0;
    return (daily || []).map((d) => {
      running += Number(d.net_profit || 0);
      const shipped = Number(d.shipped_count || 0);
      return {
        date: d.date,
        net_profit: Number(d.net_profit || 0),
        cumulative: Math.round(running * 100) / 100,
        shipped,
        delivered: Number(d.delivered_count || 0),
        returns: Number(d.return_count || 0),
        rto: Number(d.rto_count || 0),
        returnPct: shipped > 0 ? Math.round(((Number(d.return_count || 0) + Number(d.rto_count || 0)) / shipped) * 1000) / 10 : 0,
      };
    });
  })();

  const outcomeMix = [
    { label: 'Delivered', value: os.delivered_summary?.order_count ?? 0, color: C.good },
    { label: 'Returned', value: os.return_summary?.order_count ?? 0, color: C.bad },
    { label: 'RTO', value: os.rto_summary?.order_count ?? 0, color: C.warn },
    { label: 'Exchanged', value: os.exchanged_summary?.order_count ?? 0, color: C.info },
    { label: 'Claim', value: os.claim_summary?.order_count ?? 0, color: C.brand },
    { label: 'Shipped', value: os.shipped_summary?.order_count ?? 0, color: C.lineStrong },
    { label: 'Other', value: os.unknown_summary?.order_count ?? 0, color: C.faint },
  ].filter((d) => d.value > 0);

  const net = Number(profit?.net_revenue ?? 0);
  const moneySplit = [
    { label: 'Net profit', value: Math.max(net, 0), color: C.good },
    { label: 'Purchase cost', value: Math.abs(Number(profit?.total_purchase_cost ?? 0)), color: C.info },
    { label: 'Commission', value: Math.abs(Number(profit?.total_commission_paid ?? 0)), color: C.warn },
    { label: 'Ads', value: Math.abs(Number(profit?.total_ads_cost ?? 0)), color: C.brand },
    { label: 'TCS + TDS', value: Math.abs(Number(profit?.total_tcs ?? 0)) + Math.abs(Number(profit?.total_tds ?? 0)), color: C.faint },
    { label: 'Shipping', value: Math.abs(Number(profit?.total_shipping_cost ?? 0)), color: CHART_COLORS[1] },
  ].filter((d) => d.value > 0.01);

  const profitByStatus = [
    ['Delivered', os.delivered_summary],
    ['Return', os.return_summary],
    ['RTO', os.rto_summary],
    ['Exchanged', os.exchanged_summary],
    ['Claim', os.claim_summary],
    ['Unknown', os.unknown_summary],
  ]
    .filter(([, v]) => v && (v.order_count ?? 0) > 0)
    .map(([label, v]) => ({ status: label, profit: Math.round(Number(v.net_profit_loss || 0)) }));

  const weekdayData = (() => {
    const tot = Array(7).fill(0);
    const occ = Array(7).fill(0);
    (dash?.order_stats?.daily || []).forEach(({ order_date, count }) => {
      const wd = parseYmd(String(order_date)).getDay();
      tot[wd] += count;
      occ[wd] += 1;
    });
    return WEEKDAYS.map((day, i) => ({ day, orders: occ[i] ? Math.round((tot[i] / occ[i]) * 10) / 10 : 0 }));
  })();

  const rateCompare = prev
    ? [
        { metric: 'Delivered %', This: cur.deliveredPct ?? 0, Previous: prev.deliveredPct ?? 0 },
        { metric: 'Return %', This: cur.returnPct ?? 0, Previous: prev.returnPct ?? 0 },
        { metric: 'RTO %', This: cur.rtoPct ?? 0, Previous: prev.rtoPct ?? 0 },
        { metric: 'Margin %', This: cur.margin ?? 0, Previous: prev.margin ?? 0 },
        { metric: 'ROI %', This: cur.roi ?? 0, Previous: prev.roi ?? 0 },
      ].map((r) => ({ ...r, This: Math.round(r.This * 10) / 10, Previous: Math.round(r.Previous * 10) / 10 }))
    : [];

  return (
    <>
      <PercentageInsights cur={cur} prev={prev} prevLabel={prevLabel} hasPeriod={hasPeriod} />

      <Grid min={320}>
        <Card title="How orders ended" desc="The share that stuck against what came back.">
          {outcomeMix.length ? <AppPieChart data={outcomeMix} height={230} showLegend /> : <NoChart />}
        </Card>
        <Card title="Where the money goes" desc="Net profit beside each cost and deduction.">
          {moneySplit.length ? <AppPieChart data={moneySplit} height={230} showLegend valueFormatter={fmt} /> : <NoChart />}
        </Card>
        <Card title="Net profit by outcome" desc="Which outcomes earn and which lose.">
          {profitByStatus.length ? <AppBarChart dataset={profitByStatus} indexKey="status" series={[{ dataKey: 'profit', label: 'Net profit' }]} diverging height={230} valueFormatter={fmt} /> : <NoChart />}
        </Card>
      </Grid>

      {dailyLoading ? <Card><Loading /></Card> : dailyRows.length > 0 && (
        <Grid min={420}>
          <Card title="Profit by ship day" desc={`${isAllTime ? 'The last 30 days; pick a month for a full one. ' : ''}Recent days are still settling, so they firm up over the next weeks.`}>
            <AppBarChart dataset={dailyRows} indexKey="date" series={[{ dataKey: 'net_profit', label: 'Net profit' }]} diverging height={240} maxTicks={12} valueFormatter={fmt} indexFormatter={shortDate} />
          </Card>
          <Card title="Profit adding up" desc="The same days, one on top of the other.">
            <AppLineChart dataset={dailyRows} indexKey="date" series={[{ dataKey: 'cumulative', label: 'Profit so far', color: C.good }]} height={240} maxTicks={12} valueFormatter={fmt} indexFormatter={shortDate} />
          </Card>
          <Card title="Packed, delivered, returned" desc="By ship day. The gap is returns, RTO and orders still on their way.">
            <AppLineChart dataset={dailyRows} indexKey="date" height={250} maxTicks={12} indexFormatter={shortDate}
              series={[
                { dataKey: 'shipped', label: 'Packed', color: C.info },
                { dataKey: 'delivered', label: 'Delivered', color: C.good },
                { dataKey: 'returns', label: 'Returned', color: C.bad },
                { dataKey: 'rto', label: 'RTO', color: C.warn },
              ]} />
          </Card>
          <Card title="Share that came back" desc="Returns and RTO by ship day. Very recent days read low until the returns land.">
            <AppLineChart dataset={dailyRows} indexKey="date" series={[{ dataKey: 'returnPct', label: 'Came back', color: C.bad }]} height={250} maxTicks={12} valueFormatter={(v) => `${v}%`} indexFormatter={shortDate} />
          </Card>
        </Grid>
      )}

      <Grid min={420}>
        <Card title="Orders by weekday" desc="The average for each day of the week.">
          {weekdayData.some((d) => d.orders > 0) ? <AppBarChart dataset={weekdayData} indexKey="day" series={[{ dataKey: 'orders', label: 'Orders', color: C.info }]} height={230} /> : <NoChart />}
        </Card>
        <Card title={`Rates against ${prev ? prevLabel : 'the period before'}`} desc="Delivered, returned, RTO, margin and ROI.">
          {rateCompare.length ? (
            <AppBarChart dataset={rateCompare} indexKey="metric" height={230} valueFormatter={(v) => `${v}%`}
              series={[{ dataKey: 'Previous', label: prevLabel || 'Before', color: C.lineStrong }, { dataKey: 'This', label: 'This period', color: C.info }]} />
          ) : <NoChart>{hasPeriod ? 'No earlier data to compare.' : 'Pick a month to compare it with the one before.'}</NoChart>}
        </Card>
      </Grid>
    </>
  );
}

function MeeshoOverviewTab() {
  const navigate = useNavigate();
  const { range: activeRange, label: filterLabel } = useDateFilter();
  const { businesses } = useBusiness();
  const combined = useCombinedView();
  const [profit, setProfit] = useState(null);
  const [dash, setDash] = useState(null);
  const [settings, setSettings] = useState(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [prevData, setPrevData] = useState(null);
  const [subTab, setSubTab] = useState('overview');
  // Profit and loss figures stay masked until the eye icon is clicked.
  const [showPnl, setShowPnl] = useState(false);
  const [daily, setDaily] = useState(null);
  const [dailyLoading, setDailyLoading] = useState(false);
  const onInsights = subTab === 'insights';
  // Today's (business-day, noon cutoff) labels count — independent of the
  // page's date-range filter above, since "how many will the courier pick up
  // today" is always about right now, not whatever period is selected.
  const [labelsToday, setLabelsToday] = useState(null);
  // Salary owed for months that have already closed. Like the labels card it
  // ignores the page's date filter — wages are late or they aren't, regardless
  // of which period you happen to be looking at. Silently absent for users
  // whose nav rules don't grant them the Employees section.
  const [salaryDue, setSalaryDue] = useState(null);
  // Orders that should have gone out but haven't (packing desk). Silently
  // absent for users without Order Scan or Overview access to it.
  const [scanAlerts, setScanAlerts] = useState(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`${API}/bulk-labels/today/`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(setLabelsToday)
      .catch(() => {});
    fetch(`${API}/employees/salary-due/`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(setSalaryDue)
      .catch(() => {});
    fetch(`${API}/order-scan/alerts/`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(setScanAlerts)
      .catch(() => {});
    return () => ctrl.abort();
  }, []);

  // Combined mode: fan out profit/ and dashboard/ to every ticked business and
  // merge (see lib/combinedMerge.js) into an object shaped exactly like one
  // business's response, so none of this tab's rendering below needs to know
  // the difference. cost-settings/ is a per-business policy, not data — always
  // the active business's own, combined or not.
  const combinedIds = combined.active ? combined.selectedIds : null;

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    const qs = Object.keys(activeRange).length ? `?${new URLSearchParams(activeRange)}` : '';
    const ids = combinedIds;
    const profitUrls = ids ? ids.map((id) => `/api/business/${id}/profit/${qs}`) : [`${API}/profit/${qs}`];
    const dashUrls = ids ? ids.map((id) => `/api/business/${id}/dashboard/${qs}`) : [`${API}/dashboard/${qs}`];
    const getJson = (url) => fetch(url, { signal: ctrl.signal }).then((r) => r.json());
    Promise.all([
      Promise.all(profitUrls.map(getJson)),
      Promise.all(dashUrls.map(getJson)),
      fetch(`${API}/cost-settings/`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(([profits, dashes, s]) => {
        const bizList = ids ? ids.map((id) => businesses.find((b) => b.id === id)) : null;
        setProfit(ids ? mergeProfitResponses(profits, bizList) : profits[0]);
        setDash(ids ? mergeDashboardResponses(dashes, bizList) : dashes[0]);
        if (s) setSettings(s);
        setLoading(false);
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setLoading(false);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(activeRange), reloadKey, combinedIds?.join(',')]);

  // Previous period (last month when a month is selected) for the comparison
  // in Percentage Insights. Best-effort: a failure just hides the comparison.
  const prevRange = previousRange(activeRange);
  useEffect(() => {
    if (!prevRange || !onInsights) {
      setPrevData(null);
      return undefined;
    }
    const ctrl = new AbortController();
    const qs = `?${new URLSearchParams(prevRange)}`;
    const ids = combinedIds;
    const getJson = (url) => fetch(url, { signal: ctrl.signal }).then((r) => r.json());
    const profitUrls = ids ? ids.map((id) => `/api/business/${id}/profit/${qs}`) : [`${API}/profit/${qs}`];
    const dashUrls = ids ? ids.map((id) => `/api/business/${id}/dashboard/${qs}`) : [`${API}/dashboard/${qs}`];
    Promise.all([Promise.all(profitUrls.map(getJson)), Promise.all(dashUrls.map(getJson))])
      .then(([profits, dashes]) => {
        const bizList = ids ? ids.map((id) => businesses.find((b) => b.id === id)) : null;
        setPrevData({
          profit: ids ? mergeProfitResponses(profits, bizList) : profits[0],
          dash: ids ? mergeDashboardResponses(dashes, bizList) : dashes[0],
          range: prevRange,
        });
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setPrevData(null);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(activeRange), reloadKey, combinedIds?.join(','), onInsights]);

  // Per-day profit for the Insights charts. /profit/daily/ is capped at 92 days
  // and defaults to the last 30 when no range is given (i.e. "All time").
  useEffect(() => {
    if (!onInsights) return undefined;
    const ctrl = new AbortController();
    setDailyLoading(true);
    const qs = Object.keys(activeRange).length ? `?${new URLSearchParams(activeRange)}` : '';
    const urls = combinedIds ? combinedIds.map((id) => `/api/business/${id}/profit/daily/${qs}`) : [`${API}/profit/daily/${qs}`];
    Promise.all(urls.map((u) => fetch(u, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : null))))
      .then((rs) => {
        setDaily(mergeDailyRows(rs));
        setDailyLoading(false);
      })
      .catch((e) => {
        if (e.name !== 'AbortError') {
          setDaily([]);
          setDailyLoading(false);
        }
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(activeRange), reloadKey, combinedIds?.join(','), onInsights]);


  // Profit is computed on read, so a policy change has to re-pull it — the
  // packaging and GST figures move the moment the setting does.
  const saveSettings = async (patch) => {
    setSavingSettings(true);
    try {
      const res = await fetch(`${API}/cost-settings/`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        setSettings(await res.json());
        setReloadKey((k) => k + 1);
      }
    } finally {
      setSavingSettings(false);
    }
  };

  // ── Derived values ────────────────────────────────────────────────────────
  const netProfit = Number(profit?.net_revenue ?? 0);
  const { order_stats, payment_stats, join_stats, unsettled } = dash || {};

  const matchRate = join_stats?.match_rate ?? 0;
  const netSettle = payment_stats?.total_settlement ?? 0;
  const totalSale = payment_stats?.total_sale ?? 0;
  const settleEff = totalSale > 0 ? ((netSettle / totalSale) * 100).toFixed(1) : '—';

  const nTotal = profit?.order_count;
  const nClaim = profit?.order_summary?.claim_summary?.order_count ?? 0;
  const nOther = profit?.order_summary?.unknown_summary?.order_count ?? 0;

  const taxSummary = profit?.tax_summary ?? {};
  const grossRev = profit?.gross_revenue ?? 0;
  const tcsAmt = profit?.total_tcs ?? 0;
  const tdsAmt = profit?.total_tds ?? 0;
  const commAmt = profit?.total_commission_paid ?? 0;
  const totalDeductPct = taxSummary.total_deduction_rate_pct?.toFixed(2) ?? '0.00';

  const curMetrics = periodMetrics(profit, dash, daysCovered(activeRange, orderDays(dash)));
  const prevMetrics = prevData ? periodMetrics(prevData.profit, prevData.dash, daysCovered(prevData.range, orderDays(prevData.dash))) : null;
  const prevLabel = prevRange ? fmtShort(prevRange.date_from.slice(0, 7)) : '';

  const matchPieData = [
    { id: 0, value: join_stats?.matched_count ?? 0, label: 'Matched', color: C.good },
    { id: 1, value: join_stats?.unmatched_count ?? 0, label: 'Unmatched', color: C.warn },
  ].filter((d) => d.value > 0);

  const deductionPieData = [
    { label: 'Commission', value: Math.abs(Number(commAmt)) },
    { label: 'Ads', value: Math.abs(Number(profit?.total_ads_cost)) },
    { label: 'TCS', value: Math.abs(Number(tcsAmt)) },
    { label: 'TDS', value: Math.abs(Number(tdsAmt)) },
    { label: 'Shipping', value: Math.abs(Number(profit?.total_shipping_cost)) },
  ].filter((d) => d.value > 0.01);

  const timelineData = (() => {
    if (!dash) return [];
    const map = {};
    (dash.payment_stats?.daily || []).forEach(({ payment_date, count }) => {
      const d = String(payment_date);
      if (!map[d]) map[d] = { date: d, settlements: 0, orders: 0 };
      map[d].settlements = count;
    });
    (dash.order_stats?.daily || []).forEach(({ order_date, count }) => {
      const d = String(order_date);
      if (!map[d]) map[d] = { date: d, settlements: 0, orders: 0 };
      map[d].orders = count;
    });
    return Object.values(map).sort((a, b) => (a.date > b.date ? 1 : -1));
  })();

  // The sub-labels below used to assert "settlement − packaging" whatever the
  // policy said. They now read it, so the wording can't promise a deduction the
  // business has switched off.
  const pkgOn = (key) => (settings?.packaging_statuses || profit?.packaging_statuses || []).includes(key);
  const pkgNote = (key, base) => (pkgOn(key) ? `${base}; packaging taken off` : `${base}; packaging not charged`);

  // Each way an order can end. RETURN and RTO carry no item cost — the goods came
  // back — but do carry packaging once the business turns that on. Clicking one opens
  // Payments filtered to it (its status names, see PaymentsTab).
  const os = profit?.order_summary || {};
  const outcome = (key, label, tone, note, status) => {
    const d = os[key];
    return d && {
      label, tone, note, count: d.order_count ?? 0, pct: pctOf(d.order_count ?? 0, nTotal),
      gross: d.total_settlement, cost: d.final_item_cost, purchase: d.purchase_cost, packaging: d.packaging_cost, gst: d.tax_cost,
      net: Number(d.net_profit_loss || 0), onClick: () => navigate(`/payments?status=${status}`), apart: key === 'shipped_summary',
    };
  };
  const outcomes = [
    outcome('delivered_summary', 'Delivered', 'good', 'Settlement less item cost', 'DELIVERED'),
    outcome('return_summary', 'Returned', 'bad', pkgNote('RETURN', 'Item back, no claim'), 'RETURN'),
    outcome('rto_summary', 'RTO', 'warn', pkgNote('RTO', 'Item back, no claim'), 'RTO'),
    outcome('exchanged_summary', 'Exchanged', 'info', pkgOn('EXCHANGE')
      ? `Settlement less item cost and ${settings?.exchange_uses_two_packets ? 'two boxes' : 'packaging'}` : 'Settlement less item cost; packaging not charged', 'EXCHANGE'),
    outcome('claim_summary', 'Claim', 'brand', 'Any order with a claim payment counts here first', 'CLAIM'),
    outcome('unknown_summary', 'Other', 'neutral', 'Cancelled, affiliate fee or manual pickup', 'UNKNOWN'),
    outcome('shipped_summary', 'Shipped', 'info', 'On the way: provisional, not in the total', 'SHIPPED'),
  ].filter(Boolean);
  const claimCost = Number(os.claim_summary?.final_item_cost || 0);

  // What Meesho kept, as a share of what was sold.
  const share = (v) => (grossRev > 0 && Number(v) ? `${pctOf(Math.abs(Number(v)), grossRev)}%` : '');
  const kept = (label, note, value) => ({ label, note, value: Number(value) ? <>{share(value) && <span className="ui-muted" style={{ marginRight: 10, fontWeight: 400 }}>{share(value)}</span>}{fmt(Math.abs(Number(value)))}</> : '—', muted: !Number(value) });
  const settledNet = Number(profit?.net_settlement_revenue ?? profit?.total_settled ?? 0);

  const cost = (label, value, on, note, setting) => Number(value || 0) !== 0 && (on
    ? { sign: '−', label, value: fmt(value), note }
    : { sign: '', label: `${label} (not taken off)`, value: fmt(value), muted: true, note: `Turn on “${setting}” in Business Settings to subtract it` });
  const salary = profit?.salary_cost_breakdown || {};
  const formula = profit ? [
    { sign: '+', label: 'Net settlement', value: fmt(profit.total_settled) },
    { sign: '−', label: 'Purchase cost', value: fmt(profit.total_purchase_cost), note: `With packaging ${fmt(profit.total_packaging_cost_all ?? profit.total_packaging_cost ?? 0)} and GST ${fmt(profit.total_tax_cost ?? 0)}${Number(profit.total_buffer_cost || 0) > 0 ? `, and a loss buffer of ${fmt(profit.total_buffer_cost)}` : ''} inside it` },
    Number(profit.total_other || 0) !== 0 && { sign: '±', label: `Other, ${nOther} orders`, value: fmt(profit.total_other), note: 'Cancelled, affiliate fee or manual pickup' },
    { sign: '=', label: 'Profit from orders', value: <Money value={Number(profit.net_profit_loss)} />, total: true },
    { sign: '−', label: 'Ads', value: fmt(Math.abs(Number(profit.total_ads_cost || 0))) },
    { sign: '±', label: 'Compensation and recovery', value: fmt(profit.total_compensation_recovery) },
    { sign: '+', label: 'Referral income', value: fmt(profit.total_referral_income) },
    // Overheads are listed whenever there are any, so the figure is never invisible:
    // taken off when the business has the switch on, for information when it hasn't.
    cost('Transport', profit.total_transport_charges, profit.transport_charges_deducted, 'Daily transport recorded under Expenses', 'Deduct transportation charges'),
    cost('Salaries', profit.total_salary_cost, profit.salary_cost_deducted, [`Salary ${fmt(salary.earned_salary)}`,
      Number(salary.extra_pay) > 0 && `extra pay ${fmt(salary.extra_pay)}`, Number(salary.bonus) > 0 && `bonus ${fmt(salary.bonus)}`].filter(Boolean).join(' + '), 'Deduct employee salaries'),
    cost('Owner spent', profit.total_owner_spent, profit.owner_spent_deducted, 'Taken by the owner (Employees, Spent)', 'Deduct owner spent'),
    { sign: '=', label: 'Net profit', value: <Money value={netProfit} />, total: true },
  ] : [];

  if (loading) return <PageSkeleton />;
  if (!profit) return <Card><EmptyState icon="chart" title="Nothing for this period">Pick another month, or All time, at the top.</EmptyState></Card>;

  return (
    <Stack gap={16}>
      <Segmented label="Show" value={subTab} onChange={setSubTab} options={[{ value: 'overview', label: 'Figures' }, { value: 'insights', label: 'Insights and charts' }]} />

      <ProfitHeadline label={filterLabel} net={netProfit} shown={showPnl} onToggle={() => setShowPnl((v) => !v)} combinedCount={combinedIds?.length}
        figures={[
          { label: 'Gross revenue', value: fmt(profit.gross_revenue) },
          { label: 'Net settlement', value: fmt(profit.total_settled) },
          // Included in the overall figures; the Settled-only switch leaves it out.
          ...(Number(profit.outstanding_settlement || 0) !== 0 ? [{ label: `Of it not paid yet (${num(profit.outstanding_orders)} orders)`, value: fmt(profit.outstanding_settlement), tone: 'warn' }] : []),
          { label: 'Profit from orders', value: <Money value={Number(profit.net_profit_loss)} />, secret: true },
        ]}>
        <Badge>{num(profit.order_count ?? 0)} settled orders</Badge>
        <Badge>{num(profit.ads_campaigns ?? 0)} ad campaigns</Badge>
      </ProfitHeadline>

      {onInsights ? (
        <InsightsPanel
          cur={curMetrics}
          prev={prevMetrics && prevMetrics.packed > 0 ? prevMetrics : null}
          prevLabel={prevLabel}
          hasPeriod={!!prevRange}
          profit={profit}
          dash={dash}
          daily={daily}
          dailyLoading={dailyLoading}
          isAllTime={!prevRange}
 />
      ) : (
        <>
          {/* What needs someone. The first four ignore the period: late is late. */}
          {scanAlerts && scanAlerts.total > 0 && (
            <Nudge tone="bad" icon="inventory" title={`${num(scanAlerts.total)} order${scanAlerts.total === 1 ? '' : 's'} not sent, or their status not updated`} action="Order scan" onClick={() => navigate('/order-scan')}>
              {[
                ['not_packed', 'never scanned'],
                ['not_dispatched', 'packed, not dispatched'],
                ['not_shipped', 'sent, but the marketplace says not shipped'],
                ['unrecognised', 'scanned, no order found'],
              ].filter(([k]) => scanAlerts[k]?.count).map(([k, label]) => `${scanAlerts[k].count} ${label}`).join(', ')}
            </Nudge>
          )}
          {salaryDue && Number(salaryDue.total_due) > 0 && (
            <Nudge icon="rupee" title={`${fmt(salaryDue.total_due)} salary due to ${salaryDue.employee_count} ${salaryDue.employee_count === 1 ? 'employee' : 'employees'}`} action="Run payroll" onClick={() => navigate('/employees')}>
              {salaryDue.months.map((m) => `${fmtShort(m.month)} ${fmt(m.due)}`).join(', ')}
            </Nudge>
          )}
          {/* The Unsettled tab reads the same period, so there is no need to pass it along. */}
          {unsettled && (
            <Nudge icon="hourglass" title={`${num(unsettled.count ?? 0)} unsettled orders`} action="See them" onClick={() => navigate('/unsettled')}>
              {unsettled.total_value ? `Worth ${fmt(unsettled.total_value)}` : 'No payment record yet'}
            </Nudge>
          )}
          {labelsToday && labelsToday.total > 0 && (
            <Nudge tone="info" icon="truck" title={`${num(labelsToday.total)} labels processed today, ready for pickup`} action="Check them" onClick={() => navigate('/bulk-labels')}>
              {labelsToday.couriers.map((c) => `${c.courier_name} ${c.count}`).join(', ')}
            </Nudge>
          )}

          {!nTotal && <Alert tone="info" title={`Nothing settled in ${filterLabel} yet`}>The figures below fill in as Meesho pays for these orders. Pick an earlier month at the top to see one that has settled.</Alert>}

          <LifetimeTotals combinedIds={combinedIds} />

          <OutcomeStrip desc="Click one to see its payments. Shipped orders are provisional: they stay out of net profit until they are delivered or come back." rows={outcomes} />

          <Grid min={400}>
            <Card title="How the profit is worked out" desc="Meesho has already taken its commission, TCS, TDS and shipping out of the settlement, so they aren't subtracted again.">
              <Lines rows={formula} />
            </Card>
            <Stack gap={16}>
              <PackagingCard profit={profit} settings={settings} onSave={saveSettings} saving={savingSettings} />
              <TaxCard profit={profit} settings={settings} onSave={saveSettings} saving={savingSettings} />
            </Stack>
          </Grid>

          <OutcomeTable rows={outcomes} split />

          <Card title="What Meesho kept" desc="Already taken off before you were paid; the share is of gross revenue.">
            <Grid min={340} gap={28}>
              <Lines rows={[
                kept('Commission with GST', "Meesho's fee on each sale", commAmt),
                kept('TCS', 'Tax collected at source, 1% on marketplace sales', tcsAmt),
                kept('TDS', 'Tax deducted before the payout', tdsAmt),
                { label: 'Commission, TCS and TDS', total: true, value: <><span className="ui-muted" style={{ marginRight: 10, fontWeight: 400 }}>{totalDeductPct.replace('-', '')}%</span>{fmt(Math.abs(Number(commAmt) + Number(tcsAmt) + Number(tdsAmt)))}</> },
                kept('Shipping', 'Forward and return', profit.total_shipping_cost),
                kept('Ads', 'Smart Store and performance ads', profit.total_ads_cost),
                kept('Affiliate fee', 'Paid to influencers and partners', profit.total_affiliate_fee),
                kept('Return assurance', 'Return Assurance Program', profit.total_return_assurance_fee),
              ]} />
              <Stack gap={18}>
                <div>
                  <SectionTitle small>From sale to payout</SectionTitle>
                  <Lines rows={[
                    { label: 'Gross revenue', value: fmt(grossRev) },
                    Number(commAmt) !== 0 && { sign: '−', label: 'Commission with GST', value: fmt(Math.abs(commAmt)) },
                    (Number(tcsAmt) !== 0 || Number(tdsAmt) !== 0) && { sign: '−', label: 'TCS and TDS', value: fmt(Math.abs(tcsAmt) + Math.abs(tdsAmt)) },
                    Number(profit.total_shipping_cost || 0) !== 0 && { sign: '−', label: 'Shipping', value: fmt(Math.abs(Number(profit.total_shipping_cost))) },
                    { sign: '=', label: 'Net settlement', value: <Money value={settledNet} sign={false} />, total: true },
                  ]} />
                </div>
                <div>
                  <SectionTitle small>Claims</SectionTitle>
                  <Lines rows={[
                    { label: 'Claim orders', note: `${pctOf(nClaim, nTotal)}% of settled orders`, value: num(nClaim) },
                    { label: 'Settled on claims', value: <Money value={Number(os.claim_summary?.total_settlement || 0)} /> },
                    { label: 'Item cost taken off', value: fmt(claimCost) },
                  ]} />
                </div>
              </Stack>
            </Grid>
          </Card>

          <StatGrid min={150}>
            <Stat label="Orders settled" value={num(profit.order_count ?? 0)} sub={`${num(profit.orders_with_price ?? 0)} with a price`} />
            <Stat label="Without a price" value={num(profit.orders_missing_price ?? 0)} sub="Left out of profit" tone={profit.orders_missing_price ? 'warn' : undefined} />
            <Stat label="Ad campaigns" value={num(profit.ads_campaigns ?? 0)} sub={`${num(profit.adjustment_count ?? 0)} adjustment rows`} />
            <Stat label="Referrals" value={num(profit.referral_count ?? 0)} sub={fmt(profit.total_referral_income ?? 0)} />
          </StatGrid>

          {dash && (
            <Card title="Payments matched to orders" desc="How much of the payment data on file could be tied to an order.">
              <Grid min={300} gap={24}>
                <div style={{ textAlign: 'center' }}>
                  {matchPieData.length > 0 ? <AppPieChart data={matchPieData} height={170} showLegend /> : <NoChart />}
                  <p style={{ marginTop: 8 }}><b style={{ fontSize: 20, color: matchRate >= 80 ? C.good : C.warn }}>{matchRate}%</b> <span className="ui-muted">matched, {num(join_stats?.matched_count ?? 0)} payments</span></p>
                </div>
                <Lines rows={[
                  { label: 'Payment rows', value: num(payment_stats?.total ?? 0) },
                  { label: 'Orders on file', value: num(order_stats?.total ?? 0) },
                  { label: 'Payments with no order', value: num(join_stats?.unmatched_count ?? 0), tone: join_stats?.unmatched_count ? 'warn' : undefined },
                  { label: 'Settlement over sale', value: settleEff === '—' ? '—' : `${settleEff}%` },
                ]} />
                <Lines rows={[
                  { label: 'Sale amount', value: fmt(payment_stats?.total_sale) },
                  { label: 'Commission with GST', value: fmt(payment_stats?.total_commission) },
                  { label: 'TCS', value: fmt(payment_stats?.total_tcs) },
                  { label: 'TDS', value: fmt(payment_stats?.total_tds) },
                  { label: 'Net settlement', value: <Money value={netSettle} sign={false} />, total: true },
                ]} />
              </Grid>
            </Card>
          )}

          <Grid min={380}>
            {deductionPieData.length > 0 && (
              <Card title="Deductions, split">
                <AppPieChart data={deductionPieData} height={230} showLegend valueFormatter={fmt} />
              </Card>
            )}
            {timelineData.length > 0 && (
              <Card title="Settlements and orders by day" desc="The gap is what's still to be settled.">
                <AppLineChart dataset={timelineData} indexKey="date" maxTicks={15} height={230}
                  series={[{ dataKey: 'settlements', label: 'Settlements', color: C.good }, { dataKey: 'orders', label: 'Orders placed', color: C.info }]} />
              </Card>
            )}
            {dash && order_stats?.by_status?.length > 0 && (
                <Card title="Orders by status">
                  <AppBarChart dataset={order_stats.by_status} indexKey="reason_for_credit_entry" series={[{ dataKey: 'count', label: 'Orders', color: C.info }]} height={220} />
                </Card>
            )}
            {dash && payment_stats?.by_status?.length > 0 && (
                <Card title="Payments by status">
                  <AppBarChart dataset={payment_stats.by_status} indexKey="live_order_status" series={[{ dataKey: 'count', label: 'Payments', color: C.info }]} height={220} />
                </Card>
            )}
          </Grid>

          {profit?.payout_breakdown?.length > 0 && (
            <Card pad={false} title="Check against Meesho's payout summary"
              desc="The settlement on file for this period, by type. If a count or amount differs from Meesho's own CSV, a payment Excel is missing. Claims are often paid in batches over several weeks, so upload every weekly file.">
              <Table>
                <thead><tr><Th>Type</Th><Th num>Orders</Th><Th num>Settlement</Th><Th num>Return shipping</Th><Th num>Claims</Th></tr></thead>
                <tbody>
                  {profit.payout_breakdown.map((row) => (
                    <tr key={row.type}>
                      <Td><StatusDot tone={row.type === 'Claims Accepted' ? 'brand' : row.type.startsWith('Adj:') ? 'warn' : 'neutral'}>{row.type}</StatusDot></Td>
                      <Td num>{num(row.count || 0)}</Td>
                      <Td num strong tone={row.settlement >= 0 ? undefined : 'bad'}>{fmt(row.settlement)}</Td>
                      <Td num tone={(row.return_shipping || 0) < 0 ? 'bad' : undefined}>{row.return_shipping ? fmt(row.return_shipping) : '—'}</Td>
                      <Td num>{row.type === 'Claims Accepted' ? fmt(row.claims_amount) : '—'}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </>
      )}
    </Stack>
  );
}

// Meesho by default; the Flipkart view sits beside it under ?platform=flipkart.
// Meesho: the business's profit and sales, and the live Meesho panel — what needs
// doing now, orders, money, stock and accounts (?section=panel; it was its own
// "Meesho Overview" page). Each shows to whoever may see it.
function MeeshoPanelOverview() {
  return <MeeshoHubTab forceSection="" />;
}

function MeeshoOverviewSections() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage tabs={[
      { key: "business", label: "Profit & sales", icon: "chart", Component: MeeshoOverviewTab, hidden: !isPathVisible("/") },
      { key: "panel", label: "Meesho panel", icon: "dashboard", Component: MeeshoPanelOverview, hidden: !isPathVisible("/meesho-orders") },
    ]} />
  );
}

// Flipkart, as Meesho: profit & sales, and Seller Hub as it is now (?section=panel) — accounts, today's numbers,
// what's waiting to accept / print / dispatch, orders and payments.
const FlipkartSellerPage = FlipkartLive("FlipkartSellerTab");
const FlipkartSellerPanel = () => <FlipkartSellerPage embedded />;
// Every labels run, its PDF to print / download again, and Reprint (?section=labels).
const FlipkartLabelsDashboard = React.lazy(() => import("../Flipkart/FlipkartLabelsDashboard").then((m) => ({ default: m.FlipkartLabelsDashboard })));
function FlipkartOverviewSections() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage tabs={[
      { key: "business", label: "Profit & sales", icon: "chart", Component: FlipkartOverviewPanel },
      { key: "panel", label: "Seller Hub panel", icon: "cart", Component: FlipkartSellerPanel, hidden: !isPathVisible("/flipkart-seller") },
      { key: "labels", label: "Labels", icon: "tag", Component: FlipkartLabelsDashboard, hidden: !isPathVisible("/flipkart-seller") },
    ]} />
  );
}

// Today's orders in and returns back — Meesho and Flipkart together — above both.
function TodayIntro() {
  const { isPathVisible } = useAccess();
  return isPathVisible("/") ? <TodayFlowStrip /> : null;
}

export const OverviewTab = withPlatformSplit(MeeshoOverviewSections, FlipkartOverviewSections, {
  title: "Overview",
  desc: "Profit, sales and what needs doing today.",
  Intro: TodayIntro,
});
