import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert, C, Card, Code, EmptyState, Grid, Lines, Money, Rates, Row, Select, Stat, StatGrid, StatusDot, Table, Td, Th, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useDateFilter } from '../../contexts/DateFilterContext';
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { SkuPaymentDetailRows } from '../Tabs/FlipkartProfitTab';
import { SkuReportModal, pct, rateTone } from "../shared/SkuReport";

/*
 * Full report for one Flipkart SKU — the same window Meesho's SKU analysis opens:
 * Overview · Settlement · Payments · Charts · By month, over a period. Plus a
 * Returns and delays tab for what Flipkart's Orders report adds.
 */

const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const monthShort = (ym) => (ym && ym !== 'Unknown' ? new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : ym);
const monthRange = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return { date_from: `${ym}-01`, date_to: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
};

const COMPONENTS = [
  ['sale_amount', 'Sale amount', 1],
  ['total_offer_amount', 'Offers (Flipkart / seller funded)', 0],
  ['my_share', 'My share of offers', 0],
  ['marketplace_fee', 'Marketplace fee', 0],
  ['gst_on_mp_fees', 'GST on marketplace fee', 0],
  ['taxes', 'Taxes', 0],
  ['tcs', 'TCS', 0],
  ['tds', 'TDS', 0],
  ['offer_adjustments', 'Offer adjustments', 0],
  ['protection_fund', 'Protection fund', 0],
  ['refund', 'Refunds', 0],
];

export function FlipkartSkuReport({ sku, onClose }) {
  const { range: globalRange, label: globalLabel, months } = useDateFilter();
  const [period, setPeriod] = useState('selected');           // selected | all | YYYY-MM
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const range = period === 'all' ? {} : period === 'selected' ? globalRange : monthRange(period);
  const label = period === 'all' ? 'All time' : period === 'selected' ? globalLabel : monthName(period);
  const query = new URLSearchParams(range).toString();

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`${API}/flipkart-sku-report/?${new URLSearchParams({ sku: sku.sku_id })}&${query}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch((e) => { if (e.name !== 'AbortError') setLoading(false); });
    return () => ctrl.abort();
  }, [sku.sku_id, query]);

  const row = data?.row;
  const bucket = useMemo(() => Object.fromEntries((data?.status_breakdown || []).map((b) => [b.status, b])), [data]);
  const delivered = bucket.Delivered || { count: 0, gross: 0, cost: 0, net: 0 };
  const returned = bucket.Returned || { count: 0, gross: 0, cost: 0, net: 0 };
  const nTotal = delivered.count + returned.count;
  const net = Number(row?.net_profit ?? data?.totals?.net_profit ?? 0);
  const delQty = Number(row?.delivered_quantity || 0);
  const avg = delQty > 0 ? Number(row.delivered_profit || 0) / delQty : null;
  const o = data?.orders;

  const drPct = pct(delivered.count, nTotal);
  const TABS = [
    { key: "overview", label: "Overview" },
    { key: "settlement", label: "Settlement" },
    { key: "payments", label: "Payments", count: nTotal || undefined },
    { key: "charts", label: "Charts" },
    { key: "history", label: "By month" },
    { key: "orders", label: "Returns and delays" },
  ];

  const pie = [
    { id: 0, value: delivered.count, label: 'Delivered', color: C.good },
    { id: 1, value: returned.count, label: 'Returned', color: C.bad },
  ].filter((x) => x.value > 0);
  const monthly = (data?.monthly || []).filter((m) => m.month !== 'Unknown');
  const monthlyBars = monthly.map((m) => ({ month: m.month, Profit: m.net }));

  const unitCost = row?.one_unit_price ?? sku.one_unit_price;
  const outcomes = [["Delivered", delivered, "good"], ["Returned", returned, "bad"]].filter(([, b]) => b.count > 0);
  const sale = Number(data?.payment_breakdown?.sale_amount || 0);

  return (
    <SkuReportModal onClose={onClose} title={<Code>{sku.sku_id}</Code>}
      desc={[unitCost > 0 && `Unit cost ${fmt(unitCost)}`, data?.parent_id && `Parent ${data.parent_id}`].filter(Boolean).join(" · ") || undefined}
      period={(
        <Row>
          <span className="ui-label">Period</span>
          <Select size="sm" aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="selected">{globalLabel} (as on the page)</option>
            <option value="all">All time</option>
            {(months || []).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
          </Select>
        </Row>
      )}
      net={net} label={label} loading={loading} empty={!data || (nTotal === 0 && tab !== "orders" && tab !== "history")}
      figures={[
        { label: "Settled items", value: num(nTotal) },
        { label: "Delivered", value: `${drPct}%`, tone: rateTone(drPct) },
        { label: "Units delivered", value: num(delQty) },
        ...(avg != null ? [{ label: "Profit a piece", value: <Money value={avg} /> }] : []),
        { label: "Margin", value: row?.margin_pct != null ? `${row.margin_pct}%` : "—" },
      ]}
      tabs={TABS} tab={tab} onTab={setTab}>

      {tab === "overview" && (
        <>
          {data?.missing_price && (
            <Alert tone="warn">This SKU has no price, so its orders are left out of profit. Add a price or link it to a parent from the SKU analysis list.</Alert>
          )}
          <Card title="How the orders ended" desc={`${num(nTotal)} settled`}>
            <Rates rows={[
              { label: "Delivered", pct: drPct, count: delivered.count, tone: "good" },
              { label: "Returned", pct: pct(returned.count, nTotal), count: returned.count, tone: "bad" },
            ]} />
          </Card>
          {row?.is_loss_making && (
            <Alert tone="bad">
              {row.loss_all_from_returns
                ? "This SKU loses money only through returns — fewer returns is the fix, not price or cost."
                : `To break even, cut cost or raise the price by ${fmt(row.required_adjustment_per_unit)} per unit.`}
            </Alert>
          )}
        </>
      )}

      {tab === "settlement" && (
        <>
          <Card pad={false} title="Settlement by outcome" desc="What Flipkart paid on each, and what it cost to make.">
            <Table>
              <thead><tr><Th>Outcome</Th><Th num>Items</Th><Th num>Paid by Flipkart</Th><Th num>Cost</Th><Th num>Net profit</Th></tr></thead>
              <tbody>
                {outcomes.map(([name, b, tone]) => (
                  <tr key={name}>
                    <Td><StatusDot tone={tone}>{name}</StatusDot></Td>
                    <Td num>{b.count}</Td>
                    <Td num>{fmt(b.gross)}</Td>
                    <Td num>{b.cost ? fmt(b.cost) : "—"}</Td>
                    <Td num><Money value={b.net} /></Td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <Td strong>Total</Td>
                  <Td num strong>{nTotal}</Td>
                  <Td num strong>{fmt(delivered.gross + returned.gross)}</Td>
                  <Td num strong>{fmt(delivered.cost + returned.cost)}</Td>
                  <Td num strong><Money value={net} /></Td>
                </tr>
              </tfoot>
            </Table>
          </Card>
          <Card title="From sale to bank" desc={`Every part of the settlement for this SKU, ${label}.`}>
            <Lines rows={[
              ...COMPONENTS.filter(([k, , always]) => always || Math.abs(Number(data?.payment_breakdown?.[k] || 0)) > 0.005).map(([k, name]) => {
                const v = Number(data?.payment_breakdown?.[k] || 0);
                return { key: k, label: name, value: fmt(v), tone: v < 0 ? "bad" : undefined, note: k !== "sale_amount" && sale > 0 ? `${((Math.abs(v) / sale) * 100).toFixed(1)}% of the sale` : undefined };
              }),
              { label: "Paid into the bank", value: fmt(data?.payment_breakdown?.settlement_value), total: true },
            ]} />
          </Card>
        </>
      )}

      {tab === "payments" && (
        <Card pad={false}>
          <Table><tbody><SkuPaymentDetailRows sku={sku.sku_id} dateQuery={query} colSpan={12} /></tbody></Table>
        </Card>
      )}

      {tab === "charts" && (
        <Grid min={300}>
          <Card title="How the orders ended"><AppPieChart data={pie} height={220} showLegend /></Card>
          <Card title="Net profit by outcome">
            <AppBarChart dataset={[{ s: "Delivered", v: delivered.net }, { s: "Returned", v: returned.net }]}
              indexKey="s" series={[{ dataKey: "v", label: "Net profit" }]} diverging valueFormatter={fmt} height={220} />
          </Card>
        </Grid>
      )}

      {tab === "history" && (monthly.length === 0 ? <EmptyState compact icon="calendar" title="No monthly history yet" /> : (
        <>
          <Card title="Settlement and profit, all time">
            <AppLineChart dataset={monthly.map((m) => ({ month: m.month, Settlement: m.gross, "Net profit": m.net }))} indexKey="month"
              series={[{ dataKey: "Settlement", label: "Settlement", color: C.info }, { dataKey: "Net profit", label: "Net profit", color: C.good }]}
              valueFormatter={fmt} indexFormatter={monthShort} height={240} />
          </Card>
          <Card title="Profit by month">
            <AppBarChart dataset={monthlyBars} indexKey="month" series={[{ dataKey: "Profit", label: "Net profit" }]} diverging valueFormatter={fmt} indexFormatter={monthShort} height={220} />
          </Card>
          <Card pad={false}>
            <Table>
              <thead><tr><Th>Month</Th><Th num>Items</Th><Th num>Settlement</Th><Th num>Cost</Th><Th num>Net profit</Th></tr></thead>
              <tbody>
                {[...monthly].reverse().map((m) => (
                  <tr key={m.month}>
                    <Td strong>{monthName(m.month)}</Td>
                    <Td num>{m.count}</Td>
                    <Td num>{fmt(m.gross)}</Td>
                    <Td num>{m.cost ? fmt(m.cost) : "—"}</Td>
                    <Td num><Money value={m.net} /></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        </>
      ))}

      {tab === "orders" && o && (
        <>
          <StatGrid min={130}>
            <Stat label="Order items" value={num(o.total)} />
            <Stat label="Delivered" value={num(o.delivered)} />
            <Stat label="Returned" value={num(o.returned)} />
            <Stat label="Cancelled" value={num(o.cancelled)} />
            <Stat label="Sent late" value={num(o.dispatch_sla_breached)} tone={o.dispatch_sla_breached ? "warn" : undefined} />
            <Stat label="Delivered late" value={num(o.delivery_sla_breached)} tone={o.delivery_sla_breached ? "bad" : undefined} />
          </StatGrid>
          <Grid min={320}>
            {[["Why items come back", o.return_reasons, "No returns for this SKU."], ["Why orders are cancelled", o.cancel_reasons, "No cancellations for this SKU."]].map(([title, list, none]) => (
              <Card key={title} title={title}>
                {list.length === 0 ? <p className="ui-muted">{none}</p> : <Lines rows={list.map((r) => ({ key: r.reason, label: r.reason, value: num(r.count) }))} />}
              </Card>
            ))}
          </Grid>
        </>
      )}
    </SkuReportModal>
  );
}
