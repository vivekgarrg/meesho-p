import React, { useState } from 'react';
import { C, Card, ErrorState, FilterChips, Loading, MONO, R, Stat, StatGrid, Table as UiTable, fmt } from "../../ui";
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { useFlipkartApi } from "./FlipkartShared";

/*
 * The numbers behind three Overview figures, taken apart: the marketplace fee,
 * SLA breaches, and fines / other settlement charges. Each section answers "what
 * is this, how big, where does it come from, and what should I look at".
 */

const th = { padding: '8px 10px', textAlign: 'right', fontSize: 11, fontWeight: 600, color: C.muted, borderBottom: `2px solid ${C.line}`, background: C.subtle, whiteSpace: 'nowrap' };
const td = { padding: '8px 10px', textAlign: 'right', fontFamily: MONO, fontSize: 13, color: C.ink2, borderBottom: `1px solid ${C.sunken}`, whiteSpace: 'nowrap' };
const tdL = { ...td, textAlign: 'left', whiteSpace: 'normal' };
const pct = (v) => (v == null ? '—' : `${v}%`);
const monthLabel = (m) => (m && m !== 'Unknown' ? new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : m);

function Table({ cols, rows, empty = 'Nothing in this period.', maxHeight }) {
  if (!rows.length) return <p style={{ fontSize: 12, color: C.faint }}>{empty}</p>;
  return (

      <UiTable maxHeight={maxHeight}>
        <thead>
          <tr>{cols.map((c, i) => <th key={c.label} style={th}>{c.label}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>{cols.map((c, i) => <td key={c.label} style={i === 0 ? tdL : { ...td, ...(c.style ? c.style(r) : {}) }}>{c.render(r)}</td>)}</tr>
          ))}
        </tbody>
      </UiTable>

  );
}

/** A plain-language read of the numbers — the "so what". */
function Insight({ children, tone = 'info' }) {
  const t = { info: [C.infoSoft, '#BFDBFE', '#1E40AF'], warn: [C.warnSoft, C.warnLine, '#92400E'], bad: [C.badSoft, C.badLine, C.bad], good: [C.goodSoft, C.goodLine, C.good] }[tone];
  return (
    <div style={{ background: t[0], border: `1px solid ${t[1]}`, color: t[2], borderRadius: R.md, padding: '10px 14px', fontSize: 13, lineHeight: 1.6, fontWeight: 500 }}>
      {children}
    </div>
  );
}

// ── Marketplace fees ──────────────────────────────────────────────────────────

function Fees({ f }) {
  if (!f.items) return <Card title="Marketplace fees"><p style={{ fontSize: 12, color: C.faint }}>No settled items in this period.</p></Card>;
  const avg = f.rate_pct || 0;
  const monthly = f.by_month.map((m) => ({ month: m.month, rate: m.rate_pct ?? 0, fee: m.fee }));
  const high = f.by_sku.filter((s) => s.rate_pct != null && s.rate_pct > avg * 1.25 && s.items >= 2);
  const biggest = f.by_sku[0];
  return (
    <>
      <StatGrid>
        <Stat label="Total marketplace cost" value={fmt(f.total_fee)} sub={`fee ${fmt(f.marketplace_fee)} + GST ${fmt(f.gst_on_fee)}`} tone="bad" />
        <Stat label="Effective fee rate" value={pct(f.rate_pct)} sub="of the sale amount" />
        <Stat label="Avg fee per item" value={fmt(f.avg_fee_per_item)} sub={`${f.items.toLocaleString('en-IN')} settled items`} />
        <Stat label="Gross sales" value={fmt(f.sale)} sub="before fees and refunds" />
      </StatGrid>

      <Insight>
        Out of every <b>₹100</b> you sell, Flipkart keeps about <b>₹{avg}</b> in marketplace fees and the GST on them. Flipkart reports the fee
        as one figure per item, so the split below is by <b>where</b> it was charged — month, fulfilment type, category and SKU.
        {biggest && <> Your biggest fee bill is <b>{biggest.sku}</b> at {fmt(biggest.fee)} ({pct(biggest.rate_pct)} of its sales).</>}
      </Insight>
      {high.length > 0 && (
        <Insight tone="warn">
          {high.length} SKU{high.length === 1 ? ' is' : 's are'} paying a fee rate more than a quarter above your {avg}% average:{' '}
          <b>{high.slice(0, 4).map((s) => `${s.sku} (${s.rate_pct}%)`).join(', ')}</b>. Check the weight/price slab or the category on those listings.
        </Insight>
      )}

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        {monthly.length > 1 && (
          <Card title="Fee rate by month" desc="% of sales taken as marketplace fee" style={{ flex: '1 1 380px' }}>
            <AppLineChart dataset={monthly} indexKey="month" series={[{ dataKey: 'rate', label: 'Fee rate %', color: C.warn }]} valueFormatter={(v) => `${v}%`} indexFormatter={monthLabel} height={220} />
          </Card>
        )}
        {monthly.length > 0 && (
          <Card title="Fee paid by month" style={{ flex: '1 1 380px' }}>
            <AppBarChart dataset={monthly} indexKey="month" series={[{ dataKey: 'fee', label: 'Fee', color: C.bad }]} valueFormatter={fmt} indexFormatter={monthLabel} height={220} />
          </Card>
        )}
      </div>

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        <Card title="By fulfilment type" style={{ flex: '1 1 340px' }}>
          <Table
            cols={[
              { label: 'Type', render: (r) => r.label },
              { label: 'Items', render: (r) => r.items },
              { label: 'Sales', render: (r) => fmt(r.sale) },
              { label: 'Fee', render: (r) => fmt(r.fee), style: () => ({ color: C.bad }) },
              { label: 'Rate', render: (r) => pct(r.rate_pct) },
            ]}
            rows={f.by_fulfilment}
 />
        </Card>
        <Card title="By category" desc="Top categories by fee" style={{ flex: '1 1 340px' }}>
          <Table
            cols={[
              { label: 'Category', render: (r) => r.label },
              { label: 'Items', render: (r) => r.items },
              { label: 'Fee', render: (r) => fmt(r.fee), style: () => ({ color: C.bad }) },
              { label: 'Rate', render: (r) => pct(r.rate_pct) },
            ]}
            rows={f.by_category}
 />
        </Card>
      </div>

      <Card title="SKUs paying the most fee" desc="Highlighted when the fee rate is well above your average">
        <Table
          cols={[
            { label: 'SKU', render: (r) => <span style={{ fontFamily: MONO, fontWeight: 600 }}>{r.sku}</span> },
            { label: 'Items', render: (r) => r.items },
            { label: 'Sales', render: (r) => fmt(r.sale) },
            { label: 'Fee', render: (r) => fmt(r.fee), style: () => ({ color: C.bad }) },
            { label: 'Per item', render: (r) => fmt(r.fee_per_item) },
            { label: 'Rate', render: (r) => pct(r.rate_pct), style: (r) => (r.rate_pct > avg * 1.25 ? { color: C.bad, fontWeight: 600 } : {}) },
          ]}
          rows={f.by_sku}
 />
      </Card>

      {f.highest_rate_items.length > 0 && (
        <Card title="Individual items with the highest fee rate" desc="Fee as a share of that one item's sale — worth checking against the order">
          <Table
            cols={[
              { label: 'Order item', render: (r) => <span >{r.order_item_id}</span> },
              { label: 'SKU', render: (r) => r.sku || '—' },
              { label: 'Sale', render: (r) => fmt(r.sale) },
              { label: 'Fee', render: (r) => fmt(r.fee), style: () => ({ color: C.bad }) },
              { label: 'Rate', render: (r) => pct(r.rate_pct), style: () => ({ fontWeight: 600 }) },
            ]}
            rows={f.highest_rate_items}
 />
        </Card>
      )}
    </>
  );
}

// ── SLA breaches ──────────────────────────────────────────────────────────────

function Sla({ s, finesTotal }) {
  if (!s.items) return <Card title="SLA breaches"><p style={{ fontSize: 12, color: C.faint }}>No orders in this period — upload the Orders report.</p></Card>;
  const worse = s.bad_outcome_rate_breached_pct != null && s.bad_outcome_rate_on_time_pct != null
    && s.bad_outcome_rate_breached_pct > s.bad_outcome_rate_on_time_pct;
  const months = s.by_month.map((m) => ({ month: m.label, Dispatch: m.dispatch, Delivery: m.delivery }));
  const colsBy = (name) => [
    { label: name, render: (r) => r.label },
    { label: 'Items', render: (r) => r.items },
    { label: 'Dispatch late', render: (r) => r.dispatch || '—' },
    { label: 'Delivery late', render: (r) => r.delivery || '—' },
    { label: 'Breach rate', render: (r) => pct(r.rate_pct), style: (r) => (r.rate_pct >= 20 ? { color: C.bad, fontWeight: 600 } : {}) },
  ];
  return (
    <>
      <StatGrid>
        <Stat label="Items with a breach" value={s.any_breached.toLocaleString('en-IN')} sub={`of ${s.items.toLocaleString('en-IN')} order items`} tone={s.any_breached ? "warn" : undefined} />
        <Stat label="Dispatched late" value={s.dispatch_breached.toLocaleString('en-IN')} sub={`${s.dispatch_rate_pct}% of live orders`} />
        <Stat label="Delivered late" value={s.delivery_breached.toLocaleString('en-IN')} sub={`${s.delivery_rate_pct}% of live orders`} />
        <Stat label="Avg days late (dispatch)" value={s.avg_dispatch_days_late == null ? '—' : `${s.avg_dispatch_days_late}d`} sub={s.worst_dispatch_days_late ? `worst: ${s.worst_dispatch_days_late} days` : 'no late dispatches'} />
        <Stat label="Avg days late (delivery)" value={s.avg_delivery_days_late == null ? '—' : `${s.avg_delivery_days_late}d`} />
      </StatGrid>

      {s.any_breached === 0 ? (
        <Insight tone="good">No SLA breaches in this period — every order was dispatched and delivered inside its deadline.</Insight>
      ) : (
        <>
          <Insight tone={s.dispatch_rate_pct >= 10 ? 'bad' : 'warn'}>
            <b>{s.dispatch_breached}</b> item{s.dispatch_breached === 1 ? ' was' : 's were'} dispatched after the dispatch-by date
            {s.avg_dispatch_days_late != null && <>, on average <b>{s.avg_dispatch_days_late} day(s) late</b></>}.
            {' '}<b>{s.delivery_breached}</b> reached the customer after the promised date — usually the courier, but dispatching late makes it far more likely.
            {finesTotal > 0 && <> Fines in the same period total <b>{fmt(finesTotal)}</b> (see the Fines tab).</>}
          </Insight>
          {s.bad_outcome_rate_breached_pct != null && (
            <Insight tone={worse ? 'bad' : 'info'}>
              Items that missed an SLA ended up returned or cancelled <b>{s.bad_outcome_rate_breached_pct}%</b> of the time, against{' '}
              <b>{s.bad_outcome_rate_on_time_pct}%</b> for on-time items{worse ? ' — late orders are costing you sales.' : '.'}
            </Insight>
          )}
        </>
      )}

      {months.length > 0 && s.any_breached > 0 && (
        <Card title="Breaches by order month">
          <AppBarChart dataset={months} indexKey="month" stacked series={[{ dataKey: 'Dispatch', label: 'Dispatch late', color: C.warn }, { dataKey: 'Delivery', label: 'Delivery late', color: C.bad }]} indexFormatter={monthLabel} height={220} />
        </Card>
      )}

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        <Card title="By logistics partner" style={{ flex: '1 1 340px' }}>
          <Table cols={colsBy('Partner')} rows={s.by_partner} />
        </Card>
        <Card title="By fulfilment type" style={{ flex: '1 1 340px' }}>
          <Table cols={colsBy('Type')} rows={s.by_fulfilment} />
        </Card>
      </div>
      <Card title="SKUs with the most breaches">
        <Table cols={colsBy('SKU')} rows={s.by_sku.filter((r) => r.breached > 0)} empty="No SKU has a breach." />
      </Card>

      {s.worst_orders.length > 0 && (
        <Card title="Worst offenders" desc="The orders that were furthest past their deadline">
          <Table
            cols={[
              { label: 'Order item', render: (r) => <span >{r.order_item_id}</span> },
              { label: 'SKU', render: (r) => r.sku || '—' },
              { label: 'Status', render: (r) => r.status },
              { label: 'Dispatch by', render: (r) => r.dispatch_by || '—' },
              { label: 'Dispatched', render: (r) => r.dispatched || '—' },
              { label: 'Late', render: (r) => (r.dispatch_days_late != null ? `${r.dispatch_days_late}d` : '—'), style: () => ({ color: C.warn, fontWeight: 600 }) },
              { label: 'Deliver by', render: (r) => r.deliver_by || '—' },
              { label: 'Delivered', render: (r) => r.delivered || '—' },
              { label: 'Late ', render: (r) => (r.delivery_days_late != null ? `${r.delivery_days_late}d` : '—'), style: () => ({ color: C.bad, fontWeight: 600 }) },
            ]}
            rows={s.worst_orders}
 />
        </Card>
      )}
    </>
  );
}

// ── Fines & other charges ─────────────────────────────────────────────────────

const CAT_COLORS = { ads: C.brand, fines: C.bad, spf: C.good, mp_fee_rebate: C.good, storage_recall: C.warn, services: C.info, tax: C.faint };

function Fines({ c }) {
  const [cat, setCat] = useState('');
  if (!c.count) return <Card title="Fines & other charges"><p style={{ fontSize: 12, color: C.faint }}>No settlement-report charges in this period.</p></Card>;
  const cats = c.by_category.map((x) => x.category);
  const monthly = c.by_month.map((m) => ({ ...m, month: m.month }));
  const lines = c.lines.filter((l) => !cat || l.category === cat);
  const pie = c.by_category.filter((x) => x.out < 0).map((x) => ({ label: x.label, value: Math.abs(x.out), color: CAT_COLORS[x.category] }));
  return (
    <>
      <StatGrid>
        <Stat label="Net other charges" value={fmt(c.total)} sub={`${c.count} line(s)`} tone={c.total < 0 ? "bad" : "good"} />
        <Stat label="Money out" value={fmt(c.money_out)} tone="bad" />
        <Stat label="Money back in" value={fmt(c.money_in)} sub="rebates, SPF payouts, recoveries" tone={c.money_in ? "good" : undefined} />
        <Stat label="Ads spend" value={fmt(c.ads_spend)} sub={c.ads_pct_of_sales != null ? `${c.ads_pct_of_sales}% of sales` : undefined} />
        <Stat label="Fines" value={fmt(c.fines_total)} sub={c.fines_pct_of_sales != null ? `${c.fines_pct_of_sales}% of sales` : 'none charged'} tone={c.fines_total ? "bad" : undefined} />
      </StatGrid>

      <Insight tone={c.fines_total > 0 ? 'warn' : 'info'}>
        Beyond order payouts, Flipkart moved <b>{fmt(Math.abs(c.money_out))}</b> out of your account in this period
        {c.ads_spend > 0 && <> — <b>{fmt(c.ads_spend)}</b> of it on ads{c.ads_pct_of_sales != null && <> ({c.ads_pct_of_sales}% of sales)</>}</>}
        {c.fines_total > 0 && <>, and <b>{fmt(c.fines_total)}</b> in fines</>}.
        {c.money_in > 0 && <> <b>{fmt(c.money_in)}</b> came back as rebates / payouts.</>}
      </Insight>

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
        <Card title="By category" style={{ flex: '1 1 420px' }}>
          <Table
            cols={[
              { label: 'Category', render: (r) => <><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: CAT_COLORS[r.category] || C.faint, marginRight: 7 }} />{r.label}</> },
              { label: 'Lines', render: (r) => r.count },
              { label: 'Out', render: (r) => (r.out ? fmt(r.out) : '—'), style: () => ({ color: C.bad }) },
              { label: 'In', render: (r) => (r.in ? fmt(r.in) : '—'), style: () => ({ color: C.good }) },
              { label: 'Net', render: (r) => fmt(r.net), style: (r) => ({ fontWeight: 600, color: r.net < 0 ? C.bad : C.good }) },
            ]}
            rows={c.by_category}
 />
        </Card>
        {pie.length > 0 && (
          <Card title="Where the money out went" style={{ flex: '0 0 320px' }}>
            <AppPieChart data={pie} height={210} showLegend valueFormatter={fmt} />
          </Card>
        )}
      </div>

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
        <Card title="Biggest charges" desc="The ten largest deductions in the period">
          <Table
            cols={[
              { label: 'Date', render: (r) => r.date || '—' },
              { label: 'Category', render: (r) => r.category },
              { label: 'Description', render: (r) => r.description || '—' },
              { label: 'Reference', render: (r) => <span style={{ fontFamily: MONO }}>{r.reference || '—'}</span> },
              { label: 'Amount', render: (r) => fmt(r.amount), style: () => ({ color: C.bad, fontWeight: 600 }) },
            ]}
            rows={c.biggest}
 />
        </Card>
      )}

      <Card title="Every line" desc={`${lines.length} of ${c.count} shown${c.count > 200 ? ' (latest 200)' : ''}`}>
        <div style={{ marginBottom: 12 }}>
          <FilterChips value={cat} onChange={setCat} options={[{ value: '', label: 'All' }, ...c.by_category.map((x) => ({ value: x.category, label: x.label, color: CAT_COLORS[x.category] }))]} />
        </div>
        <Table
          maxHeight={420}
          cols={[
            { label: 'Date', render: (r) => r.date || '—' },
            { label: 'Category', render: (r) => r.category_label },
            { label: 'Report sheet', render: (r) => r.sheet || '—' },
            { label: 'Description', render: (r) => r.description || '—' },
            { label: 'Reference', render: (r) => <span style={{ fontFamily: MONO }}>{r.reference || '—'}</span> },
            { label: 'NEFT', render: (r) => <span style={{ color: C.faint }}>{r.neft_id || '—'}</span> },
            { label: 'Amount', render: (r) => fmt(r.amount), style: (r) => ({ fontWeight: 600, color: r.amount < 0 ? C.bad : C.good }) },
          ]}
          rows={lines}
 />
      </Card>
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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <FilterChips
        value={section}
        onChange={setSection}
        options={[
          { value: 'fees', label: "Marketplace fees", color: C.warn },
          { value: 'sla', label: "SLA breaches", color: C.bad },
          { value: 'fines', label: "Fines & other charges", color: C.brand },
        ]}
 />
      {section === 'fees' && <Fees f={data.fees} />}
      {section === 'sla' && <Sla s={data.sla} finesTotal={data.fines.fines_total} />}
      {section === 'fines' && <Fines c={data.fines} />}
    </div>
  );
}
