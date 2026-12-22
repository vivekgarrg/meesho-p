import React, { useState } from 'react';
import {
  Alert, C, Card, Code, Columns, EmptyState, ErrorState, FilterChips, Grid, Loading, OrderStatus, Stack, Stat, StatGrid, dayLabel, fmt,
  words,
} from "../../ui";
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { useFlipkartApi } from "./FlipkartShared";

/*
 * The numbers behind three Overview figures, taken apart: the marketplace fee,
 * SLA breaches, and fines / other settlement charges. Each section answers "what
 * is this, how big, where does it come from, and what should I look at".
 */

const pct = (v) => (v == null ? '—' : `${v}%`);
const monthLabel = (m) => (m && m !== 'Unknown' ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : m);

const List = ({ title, desc, extra, ...rest }) => <Card pad={false} title={title} desc={desc}>{extra && <div className="ui-pad">{extra}</div>}<Columns {...rest} /></Card>;
const lossTone = (v) => (Number(v) < 0 ? 'bad' : Number(v) > 0 ? 'good' : undefined);

// ── Marketplace fees ──────────────────────────────────────────────────────────

function Fees({ f }) {
  if (!f.items) return <Card><EmptyState icon="receipt" title="Marketplace fees">No settled items in this period.</EmptyState></Card>;
  const avg = f.rate_pct || 0;
  const monthly = f.by_month.map((m) => ({ month: m.month, rate: m.rate_pct ?? 0, fee: m.fee }));
  const high = f.by_sku.filter((s) => s.rate_pct != null && s.rate_pct > avg * 1.25 && s.items >= 2);
  const biggest = f.by_sku[0];
  return (
    <>
      <StatGrid>
        <Stat label="Total marketplace cost" value={fmt(f.total_fee)} sub={`fee ${fmt(f.marketplace_fee)} + GST ${fmt(f.gst_on_fee)}`} tone="bad" />
        <Stat label="Effective fee rate" value={pct(f.rate_pct)} sub="of the sale amount" />
        <Stat label="Fee an item" value={fmt(f.avg_fee_per_item)} sub={`${f.items.toLocaleString('en-IN')} settled items`} />
        <Stat label="Gross sales" value={fmt(f.sale)} sub="before fees and refunds" />
      </StatGrid>

      <Alert tone="info">
        Out of every <b>₹100</b> you sell, Flipkart keeps about <b>₹{avg}</b> in marketplace fees and the GST on them. Flipkart reports the fee
        as one figure per item, so the split below is by <b>where</b> it was charged — month, fulfilment type, category and SKU.
        {biggest && <> Your biggest fee bill is <b>{biggest.sku}</b> at {fmt(biggest.fee)} ({pct(biggest.rate_pct)} of its sales).</>}
      </Alert>
      {high.length > 0 && (
        <Alert tone="warn">
          {high.length} SKU{high.length === 1 ? ' is' : 's are'} paying a fee rate more than a quarter above your {avg}% average:{' '}
          <b>{high.slice(0, 4).map((s) => `${s.sku} (${s.rate_pct}%)`).join(', ')}</b>. Check the weight/price slab or the category on those listings.
        </Alert>
      )}

      <Grid min={380}>
        {monthly.length > 1 && (
          <Card title="Fee rate by month" desc="% of sales taken as marketplace fee">
            <AppLineChart dataset={monthly} indexKey="month" series={[{ dataKey: 'rate', label: 'Fee rate %', color: C.warn }]} valueFormatter={(v) => `${v}%`} indexFormatter={monthLabel} height={220} />
          </Card>
        )}
        {monthly.length > 0 && (
          <Card title="Fee paid by month">
            <AppBarChart dataset={monthly} indexKey="month" series={[{ dataKey: 'fee', label: 'Fee', color: C.bad }]} valueFormatter={fmt} indexFormatter={monthLabel} height={220} />
          </Card>
        )}
      </Grid>

      <Grid min={380}>
        <List title="By fulfilment type"
            cols={[
              { label: 'Type', render: (r) => words(r.label) },
              { label: 'Items', num: true, render: (r) => r.items },
              { label: 'Sales', num: true, render: (r) => fmt(r.sale) },
              { label: 'Fee', num: true, render: (r) => fmt(r.fee) },
              { label: 'Rate', num: true, render: (r) => pct(r.rate_pct) },
            ]}
            rows={f.by_fulfilment} />
        <List title="By category" desc="Top categories by fee"
            cols={[
              { label: 'Category', render: (r) => words(r.label) },
              { label: 'Items', num: true, render: (r) => r.items },
              { label: 'Fee', num: true, render: (r) => fmt(r.fee) },
              { label: 'Rate', num: true, render: (r) => pct(r.rate_pct) },
            ]}
            rows={f.by_category} />
      </Grid>

      <List title="SKUs paying the most fee" desc="Highlighted when the fee rate is well above your average"
          cols={[
            { label: 'SKU', render: (r) => <Code>{r.sku}</Code> },
            { label: 'Items', num: true, render: (r) => r.items },
            { label: 'Sales', num: true, render: (r) => fmt(r.sale) },
            { label: 'Fee', num: true, render: (r) => fmt(r.fee) },
            { label: 'Per item', num: true, render: (r) => fmt(r.fee_per_item) },
            { label: 'Rate', num: true, render: (r) => pct(r.rate_pct), tone: (r) => (r.rate_pct > avg * 1.25 ? 'bad' : undefined) },
          ]}
          rows={f.by_sku} />

      {f.highest_rate_items.length > 0 && (
        <List title="Individual items with the highest fee rate" desc="Fee as a share of that one item's sale — worth checking against the order"
            cols={[
              { label: 'Order item', render: (r) => <Code>{r.order_item_id}</Code> },
              { label: 'SKU', render: (r) => (r.sku ? <Code>{r.sku}</Code> : '—') },
              { label: 'Sale', num: true, render: (r) => fmt(r.sale) },
              { label: 'Fee', num: true, render: (r) => fmt(r.fee) },
              { label: 'Rate', num: true, render: (r) => pct(r.rate_pct), strong: true },
            ]}
            rows={f.highest_rate_items} />
      )}
    </>
  );
}

// ── SLA breaches ──────────────────────────────────────────────────────────────

function Sla({ s, finesTotal }) {
  if (!s.items) return <Card><EmptyState icon="receipt" title="SLA breaches">No orders in this period — upload the Orders report.</EmptyState></Card>;
  const worse = s.bad_outcome_rate_breached_pct != null && s.bad_outcome_rate_on_time_pct != null
    && s.bad_outcome_rate_breached_pct > s.bad_outcome_rate_on_time_pct;
  const months = s.by_month.map((m) => ({ month: m.label, Dispatch: m.dispatch, Delivery: m.delivery }));
  const colsBy = (name) => [
    { label: name, render: (r) => words(r.label) },
    { label: 'Items', num: true, render: (r) => r.items },
    { label: 'Dispatch late', num: true, render: (r) => r.dispatch || '—' },
    { label: 'Delivery late', num: true, render: (r) => r.delivery || '—' },
    { label: 'Breach rate', num: true, render: (r) => pct(r.rate_pct), tone: (r) => (r.rate_pct >= 20 ? 'bad' : undefined) },
  ];
  return (
    <>
      <StatGrid>
        <Stat label="Items with a breach" value={s.any_breached.toLocaleString('en-IN')} sub={`of ${s.items.toLocaleString('en-IN')} order items`} tone={s.any_breached ? "warn" : undefined} />
        <Stat label="Dispatched late" value={s.dispatch_breached.toLocaleString('en-IN')} sub={`${s.dispatch_rate_pct}% of live orders`} />
        <Stat label="Delivered late" value={s.delivery_breached.toLocaleString('en-IN')} sub={`${s.delivery_rate_pct}% of live orders`} />
        <Stat label="Days late, dispatch" value={s.avg_dispatch_days_late == null ? '—' : `${s.avg_dispatch_days_late}d`} sub={s.worst_dispatch_days_late ? `worst: ${s.worst_dispatch_days_late} days` : 'no late dispatches'} />
        <Stat label="Days late, delivery" value={s.avg_delivery_days_late == null ? '—' : `${s.avg_delivery_days_late}d`} />
      </StatGrid>

      {s.any_breached === 0 ? (
        <Alert tone="good">No SLA breaches in this period — every order was dispatched and delivered inside its deadline.</Alert>
      ) : (
        <>
          <Alert tone={s.dispatch_rate_pct >= 10 ? 'bad' : 'warn'}>
            <b>{s.dispatch_breached}</b> item{s.dispatch_breached === 1 ? ' was' : 's were'} dispatched after the dispatch-by date
            {s.avg_dispatch_days_late != null && <>, on average <b>{s.avg_dispatch_days_late} day(s) late</b></>}.
            {' '}<b>{s.delivery_breached}</b> reached the customer after the promised date — usually the courier, but dispatching late makes it far more likely.
            {finesTotal > 0 && <> Fines in the same period total <b>{fmt(finesTotal)}</b> (see the Fines tab).</>}
          </Alert>
          {s.bad_outcome_rate_breached_pct != null && (
            <Alert tone={worse ? 'bad' : 'info'}>
              Items that missed an SLA ended up returned or cancelled <b>{s.bad_outcome_rate_breached_pct}%</b> of the time, against{' '}
              <b>{s.bad_outcome_rate_on_time_pct}%</b> for on-time items{worse ? ' — late orders are costing you sales.' : '.'}
            </Alert>
          )}
        </>
      )}

      {months.length > 0 && s.any_breached > 0 && (
        <Card title="Breaches by order month">
          <AppBarChart dataset={months} indexKey="month" stacked series={[{ dataKey: 'Dispatch', label: 'Dispatch late', color: C.warn }, { dataKey: 'Delivery', label: 'Delivery late', color: C.bad }]} indexFormatter={monthLabel} height={220} />
        </Card>
      )}

      <Grid min={380}>
        <List title="By logistics partner" cols={colsBy('Partner')} rows={s.by_partner} />
        <List title="By fulfilment type" cols={colsBy('Type')} rows={s.by_fulfilment} />
      </Grid>
      <List title="SKUs with the most breaches" cols={colsBy('SKU')} rows={s.by_sku.filter((r) => r.breached > 0)} empty="No SKU has a breach." />

      {s.worst_orders.length > 0 && (
        <List title="Worst offenders" desc="The orders that were furthest past their deadline"
            cols={[
              { label: 'Order item', render: (r) => <Code>{r.order_item_id}</Code> },
              { label: 'SKU', render: (r) => (r.sku ? <Code>{r.sku}</Code> : '—') },
              { label: 'Status', render: (r) => <OrderStatus status={r.status} /> },
              { label: 'Dispatch by', nowrap: true, render: (r) => dayLabel(r.dispatch_by) },
              { label: 'Dispatched', nowrap: true, render: (r) => dayLabel(r.dispatched) },
              { label: 'Late', num: true, render: (r) => (r.dispatch_days_late != null ? `${r.dispatch_days_late}d` : '—'), tone: 'warn', strong: true },
              { label: 'Deliver by', nowrap: true, render: (r) => dayLabel(r.deliver_by) },
              { label: 'Delivered', nowrap: true, render: (r) => dayLabel(r.delivered) },
              { label: 'Late', num: true, render: (r) => (r.delivery_days_late != null ? `${r.delivery_days_late}d` : '—'), tone: 'bad', strong: true },
            ]}
            rows={s.worst_orders} />
      )}
    </>
  );
}

// ── Fines & other charges ─────────────────────────────────────────────────────

const CAT_COLORS = { ads: C.brand, fines: C.bad, spf: C.good, mp_fee_rebate: C.good, storage_recall: C.warn, services: C.info, tax: C.faint };

function Fines({ c }) {
  const [cat, setCat] = useState('');
  if (!c.count) return <Card><EmptyState icon="receipt" title="Fines & other charges">No settlement-report charges in this period.</EmptyState></Card>;
  const cats = c.by_category.map((x) => x.category);
  const monthly = c.by_month.map((m) => ({ ...m, month: m.month }));
  const lines = c.lines.filter((l) => !cat || l.category === cat);
  const pie = c.by_category.filter((x) => x.out < 0).map((x) => ({ label: x.label, value: Math.abs(x.out), color: CAT_COLORS[x.category] }));
  return (
    <>
      <StatGrid>
        <Stat label="Net other charges" value={fmt(c.total)} sub={`${c.count} lines`} tone={c.total < 0 ? "bad" : "good"} />
        <Stat label="Money out" value={fmt(c.money_out)} tone="bad" />
        <Stat label="Money back in" value={fmt(c.money_in)} sub="rebates, SPF payouts, recoveries" tone={c.money_in ? "good" : undefined} />
        <Stat label="Ads spend" value={fmt(c.ads_spend)} sub={c.ads_pct_of_sales != null ? `${c.ads_pct_of_sales}% of sales` : undefined} />
        <Stat label="Fines" value={fmt(c.fines_total)} sub={c.fines_pct_of_sales != null ? `${c.fines_pct_of_sales}% of sales` : 'none charged'} tone={c.fines_total ? "bad" : undefined} />
      </StatGrid>

      <Alert tone={c.fines_total > 0 ? 'warn' : 'info'}>
        Beyond order payouts, Flipkart moved <b>{fmt(Math.abs(c.money_out))}</b> out of your account in this period
        {c.ads_spend > 0 && <> — <b>{fmt(c.ads_spend)}</b> of it on ads{c.ads_pct_of_sales != null && <> ({c.ads_pct_of_sales}% of sales)</>}</>}
        {c.fines_total > 0 && <>, and <b>{fmt(c.fines_total)}</b> in fines</>}.
        {c.money_in > 0 && <> <b>{fmt(c.money_in)}</b> came back as rebates / payouts.</>}
      </Alert>

      <Grid min={380}>
        <List title="By category"
            cols={[
              { label: 'Category', render: (r) => words(r.label) },
              { label: 'Lines', num: true, render: (r) => r.count },
              { label: 'Out', num: true, render: (r) => (r.out ? fmt(r.out) : '—') },
              { label: 'In', num: true, render: (r) => (r.in ? fmt(r.in) : '—') },
              { label: 'Net', num: true, render: (r) => fmt(r.net), strong: true, tone: (r) => lossTone(r.net) },
            ]}
            rows={c.by_category} />
        {pie.length > 0 && (
          <Card title="Where the money out went">
            <AppPieChart data={pie} height={210} showLegend valueFormatter={fmt} />
          </Card>
        )}
      </Grid>

      {monthly.length > 0 && (
        <Card title="By month" desc="Negative = money out, positive = money in">
          <AppBarChart
            dataset={monthly}
            indexKey="month"
            stacked
            series={cats.map((k) => ({ dataKey: k, label: c.by_category.find((x) => x.category === k)?.label || k, color: CAT_COLORS[k] }))}
            valueFormatter={fmt}
            indexFormatter={monthLabel}
            height={230}
 />
        </Card>
      )}

      {c.biggest.length > 0 && (
        <List title="Biggest charges" desc="The ten largest deductions in the period"
            cols={[
              { label: 'Date', nowrap: true, render: (r) => dayLabel(r.date) },
              { label: 'Category', render: (r) => r.category },
              { label: 'Description', render: (r) => words(r.description) || '—' },
              { label: 'Reference', render: (r) => r.reference ? <Code>{r.reference}</Code> : '—' },
              { label: 'Amount', num: true, render: (r) => fmt(r.amount), tone: 'bad', strong: true },
            ]}
            rows={c.biggest} />
      )}

      <List title="Every line" desc={`${lines.length} of ${c.count} shown${c.count > 200 ? ' (latest 200)' : ''}`}
          extra={<FilterChips value={cat} onChange={setCat} options={[{ value: '', label: 'All' }, ...c.by_category.map((x) => ({ value: x.category, label: x.label }))]} />}
          maxHeight={420}
          cols={[
            { label: 'Date', nowrap: true, render: (r) => dayLabel(r.date) },
            { label: 'Category', render: (r) => r.category_label },
            { label: 'Report sheet', render: (r) => r.sheet || '—' },
            { label: 'Description', render: (r) => words(r.description) || '—' },
            { label: 'Reference', render: (r) => r.reference ? <Code>{r.reference}</Code> : '—' },
            { label: 'NEFT', render: (r) => r.neft_id ? <Code>{r.neft_id}</Code> : '—' },
            { label: 'Amount', num: true, render: (r) => fmt(r.amount), strong: true, tone: (r) => lossTone(r.amount) },
          ]}
          rows={lines} />
    </>
  );
}

// ── The tab ───────────────────────────────────────────────────────────────────

export function FlipkartDeepDive({ initial = 'fees' }) {
  const [section, setSection] = useState(initial);
  const { data, loading, error } = useFlipkartApi('/flipkart-deep-dive/');
  if (loading && !data) return <Loading />;
  if (error) return <ErrorState message={error} />;
  if (!data) return null;
  return (
    <Stack gap={16}>
      <FilterChips
        value={section}
        onChange={setSection}
        options={[
          { value: 'fees', label: "Marketplace fees" },
          { value: 'sla', label: "SLA breaches" },
          { value: 'fines', label: "Fines & other charges" },
        ]}
 />
      {section === 'fees' && <Fees f={data.fees} />}
      {section === 'sla' && <Sla s={data.sla} finesTotal={data.fines.fines_total} />}
      {section === 'fines' && <Fines c={data.fines} />}
    </Stack>
  );
}
