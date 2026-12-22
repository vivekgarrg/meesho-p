import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, Badge, BarList, Button, C, Card, EmptyState, ErrorState, Grid, Lines, Loading, Money, Rates, Segmented, Stack, Stat, StatGrid, fmt,
  inr, num, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useNavigate } from 'react-router-dom';
import { useBusiness } from '../../contexts/BusinessContext';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { FlipkartDeepDive } from './FlipkartDeepDive';
import { CompareTable, Delta, LifetimeTotals, NoChart, Nudge, OutcomeStrip, OutcomeTable, ProfitHeadline, daysCovered, fmtNum, fmtPct, pctOf, previousRange, ratio } from "../shared/ProfitParts";
import { ORDER_STATUS_META, useFlipkartApi } from "./FlipkartShared";

/*
 * Flipkart overview: the same page as Meesho's, from the same parts (shared/ProfitParts).
 * Only the numbers differ: they come from Flipkart's settlement and orders reports.
 */

const orderDays = (orders) => (orders?.daily || []).map((d) => d.order_date);

function metricsOf(d, days) {
  if (!d) return null;
  const items = d.orders.total_items || 0;
  const net = Number(d.net_profit || 0);
  const cost = Number(d.summary.totals.total_cost || 0);
  const sales = Number(d.summary.payment_breakdown?.sale_amount || 0);
  return {
    items, days, net,
    roi: ratio(net, cost),
    margin: ratio(net, sales),
    returnPct: Number(d.orders.return_rate_pct || 0),
    cancelPct: Number(d.orders.cancel_rate_pct || 0),
    deliveredPct: ratio(d.orders.delivered, items),
    ordersPerDay: items / days,
    profitPerDay: net / days,
    profitPerOrder: items > 0 ? net / items : null,
  };
}

export function FlipkartOverviewPanel() {
  const navigate = useNavigate();
  const { activeBusiness } = useBusiness();
  const { range, label: periodLabel } = useDateFilter();
  const { data, loading, error } = useFlipkartApi('/flipkart-overview/');
  const [subTab, setSubTab] = useState('overview');
  const [deepSection, setDeepSection] = useState('fees');
  // Open the full breakdown of a figure (fees / sla / fines) from wherever it appears.
  const goDeep = (section) => { setDeepSection(section); setSubTab('deep'); };
  const [showPnl, setShowPnl] = useState(false);       // profit & loss stay masked until the eye is clicked

  // The previous period, only fetched once the Insights tab is opened.
  const prevRange = previousRange(range);
  const [prev, setPrev] = useState(null);
  useEffect(() => {
    if (subTab !== 'insights' || !prevRange) { setPrev(null); return undefined; }
    const ctrl = new AbortController();
    fetch(`${API}/flipkart-overview/?${new URLSearchParams(prevRange)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then(setPrev)
      .catch(() => {});
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, JSON.stringify(range)]);

  const businessName = activeBusiness?.name || 'this business';
  const cur = useMemo(() => metricsOf(data, daysCovered(range, orderDays(data?.orders))), [data, range]);
  const prevM = useMemo(() => (prev && prev.orders.total_items > 0 ? metricsOf(prev, daysCovered(prevRange, orderDays(prev.orders))) : null), [prev]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loading && !data) {
    return (
      <Loading />
    );
  }
  if (error) return <ErrorState message={error} />;
  if (!data) return null;
  if (!data.has_data) {
    return (
      <Card>
        <EmptyState icon="cart" title={`No Flipkart data for ${businessName} yet`}
          action={<Button variant="primary" onClick={() => navigate('/upload')}>Go to Upload data</Button>}>
          Upload the Settlement Report and the Orders report, and {businessName}'s Flipkart overview appears here.
        </EmptyState>
      </Card>
    );
  }

  const { summary, orders, other_charges: other } = data;
  const totals = summary.totals;
  const pay = summary.payment_breakdown || {};
  const net = Number(data.net_profit || 0);
  const pos = net >= 0;
  const orderNet = Number(totals.net_profit || 0);
  const nTotal = totals.order_count || 0;
  const bucket = Object.fromEntries((summary.status_breakdown || []).map((b) => [b.status, b]));
  const delivered = bucket.Delivered || { count: 0, gross: 0, cost: 0, net: 0 };
  const returned = bucket.Returned || { count: 0, gross: 0, cost: 0, net: 0 };
  const sales = Number(pay.sale_amount || 0);

  // ── Deductions: what came off the sale on the way to the bank ─────────────
  const deductions = [
    { label: 'Marketplace fee', value: pay.marketplace_fee, color: C.warn },
    { label: 'Taxes (GST on sale)', value: pay.taxes, color: C.muted },
    { label: 'GST on marketplace fees', value: pay.gst_on_mp_fees, color: C.muted },
    { label: 'TCS', value: pay.tcs, color: C.muted },
    { label: 'TDS', value: pay.tds, color: C.muted },
    { label: 'Protection fund', value: pay.protection_fund, color: C.warn },
    { label: 'Refunds', value: pay.refund, color: C.bad },
    { label: 'Offer adjustments', value: pay.offer_adjustments, color: C.bad },
  ].filter((d) => Math.abs(Number(d.value || 0)) > 0.005);
  const deductPie = deductions.map((d) => ({ label: d.label, value: Math.abs(Number(d.value)) }));

  const outcomes = [
    { label: 'Delivered', tone: 'good', note: 'Settlement less item cost', count: delivered.count, pct: pctOf(delivered.count, nTotal), gross: delivered.gross, cost: delivered.cost, net: Number(delivered.net || 0) },
    { label: 'Returned', tone: 'bad', note: 'What the return cost after the refund', count: returned.count, pct: pctOf(returned.count, nTotal), gross: returned.gross, cost: returned.cost, net: Number(returned.net || 0) },
  ].map((o) => ({ ...o, onClick: () => navigate('/payments?platform=flipkart') }));

  // ── Insights data ─────────────────────────────────────────────────────────
  const statusPie = orders.by_status.map((s) => ({
    id: s.status, label: (ORDER_STATUS_META[s.status] || {}).label || words(s.status), value: s.count,
    color: (ORDER_STATUS_META[s.status] || {}).color || C.faint,
  }));
  const moneySplit = [
    { label: 'Net profit', value: Math.max(net, 0), color: C.good },
    { label: 'Cost of goods', value: Math.abs(Number(totals.total_cost || 0)), color: C.info },
    { label: 'Marketplace fee', value: Math.abs(Number(pay.marketplace_fee || 0)), color: C.warn },
    { label: 'Taxes & TCS/TDS', value: Math.abs(Number(pay.taxes || 0)) + Math.abs(Number(pay.tcs || 0)) + Math.abs(Number(pay.tds || 0)) + Math.abs(Number(pay.gst_on_mp_fees || 0)), color: C.faint },
    { label: 'Ads, fines & other', value: Math.abs(Math.min(Number(other.total || 0), 0)), color: C.brand },
  ].filter((d) => d.value > 0.01);
  const outcomeBars = (summary.status_breakdown || []).filter((r) => r.count > 0).map((r) => ({ status: r.status, net: r.net }));
  const winners = summary.top_profit_skus || [];
  const losers = summary.top_loss_skus || [];
  const tornado = [...losers].reverse().concat(winners).map((r) => ({ sku: r.sku_id, net: r.net_profit }));
  const daily = orders.daily.map((d) => ({ day: d.order_date, count: d.count }));
  // Settlements per payment day against orders placed per day — the same
  // "Daily Settlement Activity" chart as the Meesho Overview.
  const payments = data.payments || { daily: [], by_status: [] };
  const timelineData = (() => {
    const map = {};
    (payments.daily || []).forEach(({ payment_date, count: n }) => {
      const d = String(payment_date);
      map[d] = { ...(map[d] || { date: d, settlements: 0, orders: 0 }), settlements: n };
    });
    (orders.daily || []).forEach(({ order_date, count: n }) => {
      const d = String(order_date);
      map[d] = { ...(map[d] || { date: d, settlements: 0, orders: 0 }), orders: n };
    });
    return Object.values(map).sort((a, b) => (a.date > b.date ? 1 : -1));
  })();
  const orderStatusBars = (orders.by_status || []).map((r) => ({ status: String(r.status || 'UNKNOWN'), count: r.count }));
  const paymentStatusBars = (payments.by_status || []).map((r) => ({ status: r.status, count: r.count }));

  const compareRows = cur && [
    { label: 'Order items', cur: cur.items, prev: prevM?.items, f: fmtNum, mode: 'pct' },
    { label: 'Net profit', cur: cur.net, prev: prevM?.net, f: fmt, mode: 'pct' },
    { label: 'ROI', cur: cur.roi, prev: prevM?.roi, f: fmtPct, mode: 'pts' },
    { label: 'Profit margin', cur: cur.margin, prev: prevM?.margin, f: fmtPct, mode: 'pts' },
    { label: 'Delivered', cur: cur.deliveredPct, prev: prevM?.deliveredPct, f: fmtPct, mode: 'pts' },
    { label: 'Returned', cur: cur.returnPct, prev: prevM?.returnPct, f: fmtPct, mode: 'pts', down: true },
    { label: 'Cancelled', cur: cur.cancelPct, prev: prevM?.cancelPct, f: fmtPct, mode: 'pts', down: true },
    { label: 'Orders a day', cur: cur.ordersPerDay, prev: prevM?.ordersPerDay, f: fmtNum, mode: 'pct' },
    { label: 'Profit a day', cur: cur.profitPerDay, prev: prevM?.profitPerDay, f: fmt, mode: 'pct' },
    { label: 'Profit an order', cur: cur.profitPerOrder, prev: prevM?.profitPerOrder, f: (v) => (v == null ? '—' : fmt(v)), mode: 'pct' },
  ];

  const chartLine = [
    { dataKey: 'settlements', label: 'Settlements', color: C.good },
    { dataKey: 'orders', label: 'Orders placed', color: C.info },
  ];
  const unpriced = summary.missing_price_skus || [];

  return (
    <Stack gap={16}>
      <Segmented label="Show" value={subTab} onChange={setSubTab} options={[
        { value: 'overview', label: 'Figures' }, { value: 'insights', label: 'Insights and charts' }, { value: 'deep', label: 'Fees, SLA and fines' },
      ]} />

      {summary.has_any_rows && (
        <ProfitHeadline label={periodLabel} net={net} shown={showPnl} onToggle={() => setShowPnl((v) => !v)}
          figures={[
            { label: 'Gross sales', value: fmt(sales) },
            { label: 'Net settlement', value: fmt(pay.settlement_value) },
            { label: 'Profit from orders', value: <Money value={orderNet} />, secret: true },
          ]}>
          <Badge>{num(nTotal)} settled items</Badge>
          <Badge>{num(other.count)} ads, fines and other</Badge>
        </ProfitHeadline>
      )}

      {summary.missing_price_count > 0 && (
        <Nudge icon="tag" title={`${num(summary.missing_price_count)} settled items left out of profit: ${num(unpriced.length)} SKUs have no price`}
          action="SKU analysis" onClick={() => navigate('/sku-analysis?platform=flipkart')}>
          {unpriced.slice(0, 8).join(', ')}{unpriced.length > 8 && ` and ${unpriced.length - 8} more`}. Add a price there, or link each to a parent.
        </Nudge>
      )}

      {subTab === 'overview' && (
        <>
          {!nTotal && <Alert tone="info" title={`Nothing settled in ${periodLabel} yet`}>The figures below fill in as Flipkart pays for these orders. Pick an earlier month at the top to see one that has settled.</Alert>}
          <LifetimeTotals combinedIds={null} path="flipkart-overall/" />
          <OutcomeStrip desc="Click one to see its payments." rows={outcomes} />

          <Grid min={400}>
            <Card title="How the profit is worked out" desc="Marketplace fees, taxes and offers are already taken off inside Flipkart's settlement, so they aren't subtracted again.">
              <Lines rows={[
                { sign: '+', label: 'Net settlement', value: fmt(totals.gross_payout), note: 'Bank settlement of the order items we have a price for' },
                { sign: '−', label: 'Cost of goods', value: fmt(Math.abs(Number(totals.total_cost || 0))), note: 'Item price, GST and packaging from SKU pricing' },
                { sign: '=', label: 'Profit from orders', value: <Money value={orderNet} />, total: true },
                ...other.by_category.map((c) => ({ key: c.category, sign: c.total < 0 ? '−' : '+', label: c.label, value: fmt(Math.abs(Number(c.total))), note: `${num(c.count)} settlement line${c.count === 1 ? '' : 's'}` })),
                { sign: '=', label: 'Net profit', value: <Money value={net} />, total: true },
              ]} />
            </Card>
            {deductions.length > 0 && (
              <Card title="What Flipkart kept" desc={`What came off ${fmt(sales)} of sales on the way to ${fmt(pay.settlement_value)} in the bank.`}
                actions={<Button size="sm" iconRight="next" onClick={() => goDeep('fees')}>Fee analysis</Button>}>
                <Lines rows={deductions.map((d) => ({
                  label: d.label,
                  value: <>{sales > 0 && <span className="ui-muted" style={{ marginRight: 10, fontWeight: 400 }}>{pctOf(Math.abs(Number(d.value)), sales)}%</span>}{fmt(d.value)}</>,
                }))} />
              </Card>
            )}
          </Grid>

          <OutcomeTable rows={outcomes} desc={`Ads, fines and other settlement charges (${num(other.count)} lines, ${fmt(other.total)}) sit outside any order, so they are not in this table.`} />

          {orders.total_items > 0 && (
            <>
              <StatGrid min={150}>
                <Stat label="Order items" value={num(orders.total_items)} sub={`${num(orders.total_units)} units`} />
                <Stat label="Cancelled" value={num(orders.cancelled)} sub={`${orders.cancel_rate_pct}% of orders`} />
                <Stat label="Delivered, not paid yet" value={num(orders.delivered_unsettled)} sub="No settlement row yet" tone={orders.delivered_unsettled ? 'warn' : undefined} />
                <Stat label="Returned after payout" value={num(orders.returned_after_settlement)} sub="Will be taken back" tone={orders.returned_after_settlement ? 'bad' : undefined} />
                <Stat label="Marketplace fee" value={inr(Math.abs(Number(pay.marketplace_fee || 0)))} onClick={() => goDeep('fees')} hint="See the fee analysis"
                  sub={`${pctOf(Math.abs(Number(pay.marketplace_fee || 0)) + Math.abs(Number(pay.gst_on_mp_fees || 0)), sales)}% of sales`} />
                <Stat label="SLA breaches" value={num(orders.dispatch_sla_breached + orders.delivery_sla_breached)} onClick={() => goDeep('sla')} hint="See the late orders"
                  sub={`${orders.dispatch_sla_breached} dispatch, ${orders.delivery_sla_breached} delivery`} />
                <Stat label="Ads, fines and other" value={inr(other.total)} onClick={() => goDeep('fines')} hint="See every line" sub={`${num(other.count)} lines`} />
              </StatGrid>
              {(orders.return_reasons.length > 0 || orders.cancel_reasons.length > 0) && (
                <Grid min={340}>
                  {orders.return_reasons.length > 0 && (
                    <Card title="Why items come back"><BarList rows={orders.return_reasons.map((r) => ({ label: words(r.reason), value: r.count }))} /></Card>
                  )}
                  {orders.cancel_reasons.length > 0 && (
                    <Card title="Why orders are cancelled"><BarList rows={orders.cancel_reasons.map((r) => ({ label: words(r.reason), value: r.count }))} /></Card>
                  )}
                </Grid>
              )}
            </>
          )}

          <Grid min={380}>
            {deductPie.length > 0 && (
              <Card title="Deductions, split"><AppPieChart data={deductPie} height={230} showLegend valueFormatter={fmt} /></Card>
            )}
            {timelineData.length > 0 && (
              <Card title="Settlements and orders by day" desc="The gap is what's still to be settled.">
                <AppLineChart dataset={timelineData} indexKey="date" series={chartLine} maxTicks={15} height={230} />
              </Card>
            )}
            {orderStatusBars.length > 0 && (
              <Card title="Orders by status">
                <AppBarChart dataset={orderStatusBars} indexKey="status" series={[{ dataKey: 'count', label: 'Orders', color: C.info }]} height={220} />
              </Card>
            )}
            {paymentStatusBars.length > 0 && (
              <Card title="Payments by status">
                <AppBarChart dataset={paymentStatusBars} indexKey="status" series={[{ dataKey: 'count', label: 'Payments', color: C.info }]} height={220} />
              </Card>
            )}
          </Grid>
        </>
      )}

      {subTab === 'deep' && <FlipkartDeepDive key={deepSection} initial={deepSection} />}

      {subTab === 'insights' && cur && (
        <>
          <StatGrid min={150}>
            <Stat label="ROI" value={fmtPct(cur.roi)} sub="Net profit over cost of goods" tone={cur.roi == null ? undefined : cur.roi >= 0 ? 'good' : 'bad'} />
            <Stat label="Returned" value={fmtPct(cur.returnPct)} sub={`${num(orders.returned)} items`} />
            <Stat label="Cancelled" value={fmtPct(cur.cancelPct)} sub={`${num(orders.cancelled)} items`} />
            <Stat label="Orders against before" value={prevM ? <Delta cur={cur.items} prev={prevM.items} /> : '—'}
              sub={prevM ? `${fmtNum(prevM.items)} to ${fmtNum(cur.items)}` : prevRange ? 'No earlier data' : 'Pick a month to compare'} />
            <Stat label="Orders a day" value={fmtNum(cur.ordersPerDay)} sub={`Over ${cur.days} day${cur.days === 1 ? '' : 's'}`} />
            <Stat label="Profit a day" value={<Money value={cur.profitPerDay} />} sub={cur.profitPerOrder == null ? undefined : `${fmt(cur.profitPerOrder)} an order`} />
          </StatGrid>

          <Card pad={false} title={prevM ? 'This period against the one before' : 'Figures for this period'} desc={prevM ? 'The change in a share is in percentage points.' : prevRange ? 'There is no earlier data to compare with.' : 'Pick a month at the top to compare it with the one before.'}>
            <CompareTable rows={compareRows} hasPrev={!!prevM} />
          </Card>

          <Grid min={320}>
            <Card title="How orders ended">
              <Rates rows={[
                { label: 'Delivered', pct: Number(pctOf(orders.delivered, orders.total_items)), count: orders.delivered, tone: 'good' },
                { label: 'Returned', pct: Number(orders.return_rate_pct || 0), count: orders.returned, tone: 'bad' },
                { label: 'Cancelled', pct: Number(orders.cancel_rate_pct || 0), count: orders.cancelled, tone: 'neutral' },
              ]} />
            </Card>
            <Card title="Order items by status"><AppPieChart data={statusPie} height={220} showLegend /></Card>
            <Card title="Where the money goes">
              {moneySplit.length ? <AppPieChart data={moneySplit} height={230} showLegend valueFormatter={fmt} /> : <NoChart />}
            </Card>
          </Grid>

          <Grid min={400}>
            {outcomeBars.length > 0 && (
              <Card title="Net profit by outcome">
                <AppBarChart dataset={outcomeBars} indexKey="status" series={[{ dataKey: 'net', label: 'Net profit' }]} diverging valueFormatter={fmt} height={230} />
              </Card>
            )}
            {summary.monthly_trend.length > 1 && (
              <Card title="Net profit by month">
                <AppLineChart dataset={summary.monthly_trend} indexKey="month" valueFormatter={fmt} height={230}
                  series={[{ dataKey: 'gross', label: 'Settlement', color: C.info }, { dataKey: 'net', label: 'Net profit', color: C.good }]} />
              </Card>
            )}
            {daily.length > 1 && (
              <Card title="Orders by day">
                <AppBarChart dataset={daily} indexKey="day" series={[{ dataKey: 'count', label: 'Orders', color: C.info }]} height={230} maxTicks={14} />
              </Card>
            )}
          </Grid>

          {tornado.length > 0 && (
            <Card title="Best and worst SKUs" desc="By net profit in this period.">
              <AppBarChart dataset={tornado} indexKey="sku" series={[{ dataKey: 'net', label: 'Net profit' }]} diverging layout="horizontal"
                margin={{ top: 10, right: 30, bottom: 30, left: 180 }} valueFormatter={fmt} height={Math.max(160, tornado.length * 28)} />
            </Card>
          )}
        </>
      )}
    </Stack>
  );
}
