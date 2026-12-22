import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Badge as UiBadge, C, Icon, Input, MONO, R, Spinner, Stat, StatGrid, Table, Td, Th, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { AppBarChart } from '../Charts/AppBarChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { ParentLinkInline } from './ParentLinkInline';
import { useDateFilter } from '../../contexts/DateFilterContext';

// ─────────────────────────────────────────────────────────────────────────────
// Design tokens — mirrors EstimatedProfitTab's card/label language.
// ─────────────────────────────────────────────────────────────────────────────
const T = {
  card: {
    background: C.surface,
    border: `1px solid ${C.line}`,
    borderRadius: R.lg,
    padding: '20px 22px',
  },
  label: { fontSize: 11, fontWeight: 600, color: C.faint },
  mono: { fontFamily: MONO },
};

function getStatusMeta() {
  return {
    Delivered: { color: C.good, icon: "checkCircle" },
    Returned: { color: C.bad, icon: "returns" },
  };
}

function SectionCard({ title, subtitle, children, style }) {
  return (
    <div style={{ ...T.card, ...style }}>
      {title && <p style={{ ...T.label, marginBottom: subtitle ? 4 : 14 }}>{title}</p>}
      {subtitle && <p style={{ fontSize: 11, color: C.faint, marginBottom: 14 }}>{subtitle}</p>}
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Upload dropzone
// ─────────────────────────────────────────────────────────────────────────────
function UploadZone({ loading, error, onFile, hasResult }) {
  const [dragging, setDragging] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        onFile(e.dataTransfer.files[0]);
      }}
      style={{
        border: `2px dashed ${dragging ? C.brand : C.lineStrong}`,
        borderRadius: R.lg,
        padding: hasResult ? '18px 22px' : '36px 24px',
        textAlign: 'center',
        background: dragging ? C.brandSoft : C.subtle,
      }}
 >
      {!hasResult && <Icon name="inventory" size={28} style={{ marginBottom: 8, marginInline: "auto" }} />}
      <p style={{ fontSize: hasResult ? 13 : 16, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
        {hasResult
          ? 'Upload a different Flipkart Settlement Report'
          : 'Drop your Flipkart Settlement Report (.xlsx) here'}
      </p>
      {!hasResult && (
        <p style={{ fontSize: 12, color: C.faint, marginBottom: 16 }}>
          The "Orders" sheet of the report — Order ID · Order Item ID · Seller SKU · Bank Settlement Value · Quantity
        </p>
      )}
      <label style={{ display: 'inline-block' }}>
        <span
          style={{
            display: 'inline-block',
            padding: '9px 20px',
            borderRadius: R.md,
            cursor: loading ? 'default' : 'pointer',
            background: C.brand,
            color: C.onBrand,
            fontWeight: 600,
            fontSize: 13,
            opacity: loading ? 0.6 : 1,
          }}
 >
          {loading ? 'Processing…' : 'Choose Excel File'}
        </span>
        <input type="file" accept=".xlsx,.xls" hidden disabled={loading} onChange={(e) => onFile(e.target.files[0])} />
      </label>
      {error && (
        <Alert
 tone="bad" style={{ marginTop: 14 }}
 >
          {error}
        </Alert>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Status breakdown table (Delivered vs Returned)
// ─────────────────────────────────────────────────────────────────────────────
function StatusBreakdownTable({ rows }) {
  const statusMeta = getStatusMeta();
  const total = rows.reduce(
    (a, r) => ({
      count: a.count + r.count,
      gross: a.gross + r.gross,
      cost: a.cost + r.cost,
      net: a.net + r.net,
    }),
    { count: 0, gross: 0, cost: 0, net: 0 },
  );

  return (

      <Table minWidth={520}>
        <thead>
          <tr>
            {['Status', 'Orders', 'Settlement', 'Cost Deducted', 'Net P&L'].map((h, i) => (
              <th
                key={h}
 >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const meta = statusMeta[r.status] || { color: C.muted, icon: '•' };
            return (
              <tr
                key={r.status}
 style={{ opacity: r.count === 0 ? 0.45 : 1 }}
 >
                <td>
                  <span style={{ marginRight: 6 }}>{meta.icon}</span>
                  <span style={{ fontWeight: 500, color: C.ink2 }}>{r.status}</span>
                </td>
                <Td muted>
                  {r.count.toLocaleString()}
                </Td>
                <Td num>
                  {fmt(r.gross)}
                </Td>
                <Td
 num tone={r.cost > 0 ? "bad" : undefined}
 >
                  {r.cost ? `−${fmt(r.cost)}` : '—'}
                </Td>
                <Td
 num strong tone={r.net >= 0 ? "good" : "bad"}
 >
                  {fmt(r.net)}
                </Td>
              </tr>
            );
          })}
          <tr>
            <Td strong>Total</Td>
            <Td strong>
              {total.count.toLocaleString()}
            </Td>
            <Td
 num strong
 >
              {fmt(total.gross)}
            </Td>
            <Td
 num strong tone="bad"
 >
              {total.cost ? `−${fmt(total.cost)}` : '—'}
            </Td>
            <Td
 num strong tone={total.net >= 0 ? "good" : "bad"}
 >
              {fmt(total.net)}
            </Td>
          </tr>
        </tbody>
      </Table>

  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Generic "label / count / settlement / cost / net" breakdown (fulfilment type,
// product category) — same column language as StatusBreakdownTable, without the
// fixed Delivered/Returned icon set.
// ─────────────────────────────────────────────────────────────────────────────
function SimpleBreakdownTable({ rows, nameHeader }) {
  if (!rows.length) return null;
  return (

      <Table minWidth={480}>
        <thead>
          <tr>
            {[nameHeader, 'Orders', 'Settlement', 'Cost Deducted', 'Net P&L'].map((h, i) => (
              <th
                key={h}
 >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.label}>
              <td>{r.label}</td>
              <Td muted>
                {r.count.toLocaleString()}
              </Td>
              <Td num>
                {fmt(r.gross)}
              </Td>
              <Td
 num tone={r.cost > 0 ? "bad" : undefined}
 >
                {r.cost ? `−${fmt(r.cost)}` : '—'}
              </Td>
              <Td
 num strong tone={r.net >= 0 ? "good" : "bad"}
 >
                {fmt(r.net)}
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>

  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Payment reconciliation — where the "Bank Settlement Value" actually came
// from, straight off the raw settlement-report columns (no SKU pricing
// involved, so it's available even for SKUs that haven't been priced yet).
// ─────────────────────────────────────────────────────────────────────────────
const PAYMENT_COMPONENT_ROWS = [
  { key: 'sale_amount', label: 'Sale Amount' },
  { key: 'total_offer_amount', label: 'Total Offer Amount' },
  { key: 'my_share', label: 'My Share' },
  { key: 'marketplace_fee', label: 'Marketplace Fee' },
  { key: 'taxes', label: 'Taxes' },
  { key: 'offer_adjustments', label: 'Offer Adjustments' },
  { key: 'protection_fund', label: 'Protection Fund' },
  { key: 'refund', label: 'Refund' },
];
const PAYMENT_DEDUCTION_ROWS = [
  { key: 'tcs', label: 'TCS' },
  { key: 'tds', label: 'TDS' },
  { key: 'gst_on_mp_fees', label: 'GST on MP Fees' },
];

function PaymentBreakdownTable({ breakdown }) {
  const row = (key, label, bold) => (
    <tr key={key} style={{ borderBottom: `1px solid ${C.line}` }}>
      <td style={{ padding: '7px 12px', fontWeight: bold ? 600 : 500, color: bold ? C.ink : C.ink2 }}>
        {label}
      </td>
      <td
        style={{
          padding: '7px 12px',
          textAlign: 'right',
          fontFamily: MONO,
          fontWeight: bold ? 600 : 500,
          color: breakdown[key] < 0 ? C.bad : bold ? C.ink : C.ink2,
        }}
 >
        {fmt(breakdown[key] || 0)}
      </td>
    </tr>
  );
  return (
    <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
      <div style={{ overflowX: 'auto', flex: '1 1 320px' }}>
        <Table>
          <tbody>
            {PAYMENT_COMPONENT_ROWS.map((r) => row(r.key, r.label))}
            {row('settlement_value', 'Bank Settlement Value', true)}
          </tbody>
        </Table>
      </div>
      <div style={{ overflowX: 'auto', flex: '1 1 220px' }}>
        <p style={{ ...T.label, marginBottom: 6 }}>Withheld at Source</p>
        <Table>
          <tbody>{PAYMENT_DEDUCTION_ROWS.map((r) => row(r.key, r.label))}</tbody>
        </Table>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Full payment list — one row per SKU, every raw settlement component plus
// the final Bank Settlement Value. Independent of cost pricing (unlike the
// SKU-wise P&L table below): every SKU that was ever settled shows up here,
// including ones with no price set and ones that were only returns.
// ─────────────────────────────────────────────────────────────────────────────
const PAYMENT_LIST_COLUMNS = [
  { key: 'sale_amount', label: 'Sale Amt' },
  { key: 'total_offer_amount', label: 'Offer Amt' },
  { key: 'my_share', label: 'My Share' },
  { key: 'marketplace_fee', label: 'Mkt Fee' },
  { key: 'taxes', label: 'Taxes' },
  { key: 'offer_adjustments', label: 'Offer Adj' },
  { key: 'protection_fund', label: 'Prot. Fund' },
  { key: 'refund', label: 'Refund' },
  { key: 'tcs', label: 'TCS' },
  { key: 'tds', label: 'TDS' },
  { key: 'gst_on_mp_fees', label: 'GST' },
];

// Individual order items for one SKU, shown inline when its row in
// SkuPaymentListTable is expanded — "all payments one by one" behind that
// SKU's aggregate. One Flipkart order item can settle across several raw
// rows (e.g. the main sale on one NEFT batch and a separate "offer"
// reimbursement on another) — those are grouped server-side and costed once
// per order item, so a follow-up installment never gets charged the unit's
// cost a second time. The raw installments are still listed underneath each
// order when there's more than one, for full transparency.
export function SkuPaymentDetailRows({ sku, dateQuery, colSpan }) {
  const [state, setState] = useState({ loading: true, error: null, orders: [] });

  useEffect(() => {
    let dead = false;
    setState({ loading: true, error: null, orders: [] });
    const params = new URLSearchParams(dateQuery);
    params.set('sku', sku);
    fetch(`${API}/flipkart-profit/sku-payments/?${params}`)
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (dead) return;
        setState(
          ok ? { loading: false, error: null, orders: d.orders || [] } : { loading: false, error: d.error || 'Failed to load', orders: [] },
        );
      })
      .catch(() => {
        if (!dead) setState({ loading: false, error: 'Network error', orders: [] });
      });
    return () => {
      dead = true;
    };
  }, [sku, dateQuery]);

  const thD = {
    padding: '5px 8px',
    textAlign: 'right',
    fontSize: 11,
    fontWeight: 600,
    color: C.faint,
    borderBottom: `1px solid ${C.line}`,
    whiteSpace: 'nowrap',
  };
  const tdD = { padding: '5px 8px', textAlign: 'right', fontFamily: MONO, fontSize: 11, color: C.ink2, whiteSpace: 'nowrap' };

  return (
    <tr>
      <td colSpan={colSpan} style={{ padding: 0, background: C.brandSoft, borderBottom: `1px solid ${C.line}` }}>
        <div style={{ padding: '10px 16px 16px 40px' }}>
          {state.loading && <p style={{ fontSize: 12, color: C.faint }}>Loading payments…</p>}
          {state.error && <p style={{ fontSize: 12, color: C.bad }}>{state.error}</p>}
          {!state.loading && !state.error && (
            <div style={{ overflowX: 'auto' }}>
              <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 6 }}>
                {state.orders.length} order{state.orders.length === 1 ? '' : 's'} for {sku}
              </p>
              <Table minWidth={1280}>
                <thead>
                  <tr>
                    <th style={thD}>Order ID</th>
                    <th style={thD}>Order Date</th>
                    <th style={thD}>Qty</th>
                    <th style={thD}>Status</th>
                    {PAYMENT_LIST_COLUMNS.map((c) => (
                      <th key={c.key} style={thD}>{c.label}</th>
                    ))}
                    <th style={thD}>Settlement</th>
                    <th style={thD}>Cost</th>
                    <th style={thD}>Net P&L</th>
                  </tr>
                </thead>
                <tbody>
                  {state.orders.length === 0 && (
                    <tr>
                      <Td colSpan={18} muted style={{ textAlign: 'center' }}>
                        No orders found for this period.
                      </Td>
                    </tr>
                  )}
                  {state.orders.map((o) => (
                    <React.Fragment key={o.order_item_id}>
                      <tr>
                        <Td nowrap style={{ fontFamily: MONO }}>
                          {o.order_id}
                        </Td>
                        <Td nowrap muted>
                          {o.order_date || '—'}
                        </Td>
                        <td style={tdD}>{o.quantity}</td>
                        <Td nowrap>
                          {o.is_return ? (
                            <span style={{ color: C.bad }}>{o.return_type}</span>
                          ) : (
                            <span style={{ color: C.good }}>Delivered</span>
                          )}
                          {o.excluded_reason && (
                            <span style={{ marginLeft: 4, color: C.faint, fontStyle: 'italic' }}>
                              ({o.excluded_reason === 'missing_price' ? 'no price set' : 'not a loss'})
                            </span>
                          )}
                        </Td>
                        {PAYMENT_LIST_COLUMNS.map((c) => (
                          <Td key={c.key} tone={o[c.key] < 0 ? "bad" : undefined} style={tdD}>
                            {fmt(o[c.key])}
                          </Td>
                        ))}
                        <Td strong tone={o.settlement_value >= 0 ? "good" : "bad"} style={tdD}>
                          {fmt(o.settlement_value)}
                        </Td>
                        <Td tone={o.cost > 0 ? "bad" : undefined} style={tdD}>{o.cost ? `−${fmt(o.cost)}` : '—'}</Td>
                        <Td strong tone={o.net_profit >= 0 ? "good" : "bad"} style={tdD}>
                          {fmt(o.net_profit)}
                        </Td>
                      </tr>
                      {o.payments.length > 1 && (
                        <tr>
                          <td colSpan={18}>
                            <span style={{ fontSize: 11, color: C.faint }}>
                              settled across {o.payments.length} instalments:{' '}
                              {o.payments.map((p, i) => (
                                <span key={p.neft_id}>
                                  {i > 0 && ', '}
                                  {fmt(p.settlement_value)}
                                  {p.sale_amount ? ' (sale)' : p.total_offer_amount ? ' (offer)' : ''} on {p.payment_date || '—'}
                                </span>
                              ))}
                              — cost is charged once against the combined total, not per instalment
                            </span>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}

function SkuPaymentListTable({ rows, onRelinked, dateQuery }) {
  const [expanded, setExpanded] = useState({});
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('settlement_value');
  const [sortDir, setSortDir] = useState('desc');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const f = rows.filter((r) => !search || r.sku_id.toLowerCase().includes(search.toLowerCase()));
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...f].sort((a, b) => (a[sortKey] - b[sortKey]) * dir);
  }, [rows, search, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageSafe = Math.min(page, totalPages);
  const visible = filtered.slice((pageSafe - 1) * PAGE_SIZE, pageSafe * PAGE_SIZE);

  const toggleSort = (key) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('desc');
    }
    setPage(1);
  };

  const thR = {
    padding: '8px 10px',
    textAlign: 'right',
    fontSize: 11,
    fontWeight: 600,
    color: C.muted,
    borderBottom: `2px solid ${C.line}`,
    whiteSpace: 'nowrap',
  };
  const tdR = { padding: '8px 10px', textAlign: 'right', fontFamily: MONO, color: C.ink2, whiteSpace: 'nowrap' };

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          flexWrap: 'wrap',
          gap: 10,
        }}
 >
        <p style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>
          {filtered.length.toLocaleString()} SKUs{' '}
          <span style={{ fontWeight: 500, color: C.faint }}>· click a row to see every individual payment</span>
        </p>
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search SKU…"
 size="sm" style={{ width: 220 }}
 />
      </div>

        <Table minWidth={1180}>
          <thead>
            <tr>
              <th
 >
                SKU ID
              </th>
              <th>
                Pricing
              </th>
              <Th
 style={thR}
                onClick={() => toggleSort('order_count')}
 >
                Orders{sortKey === 'order_count' ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
              </Th>
              {PAYMENT_LIST_COLUMNS.map((c) => (
                <Th
                  key={c.key}
 style={thR}
                  onClick={c.key === 'sale_amount' ? () => toggleSort('sale_amount') : undefined}
 >
                  {c.label}
                  {sortKey === c.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                </Th>
              ))}
              <Th
 style={thR}
                onClick={() => toggleSort('settlement_value')}
 >
                Settlement Value{sortKey === 'settlement_value' ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
              </Th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <Td colSpan={15} muted style={{ textAlign: 'center' }}>
                  No SKUs match your search.
                </Td>
              </tr>
            )}
            {visible.map((r, i) => (
              <React.Fragment key={r.sku_id}>
                <tr
                  onClick={() => setExpanded((e) => ({ ...e, [r.sku_id]: !e[r.sku_id] }))}
 style={{ cursor: 'pointer' }}
 >
                  <td>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ fontSize: 11, color: C.faint, width: 10, display: 'inline-block' }}>
                        {<Icon name={expanded[r.sku_id] ? "down" : "right"} size={16} />}
                      </span>
                      <UiBadge
 tone="brand"
 >
                        {r.sku_id}
                      </UiBadge>
                    </span>
                  </td>
                  <td onClick={(e) => e.stopPropagation()}>
                    {r.parent_id ? (
                      <span style={{ fontSize: 11, color: C.muted, whiteSpace: 'nowrap' }}>
                        ↳ <span style={{ fontWeight: 600, color: C.ink2 }}>{r.parent_id}</span>
                      </span>
                    ) : (
                      <span style={{ fontSize: 11, color: C.faint, fontStyle: 'italic', whiteSpace: 'nowrap' }}>
                        standalone
                      </span>
                    )}
                    <div style={{ marginTop: 2 }}>
                      <ParentLinkInline sku={r.sku_id} currentParent={r.parent_id} onDone={() => onRelinked?.()} />
                    </div>
                    {/* No price yet: either add one here, or link it to a parent (above) to inherit that parent's. */}
                    {r.missing_price && (
                      <div style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: C.bad }}>no price</span>
                        <MissingPriceSkuRow sku={r.sku_id} showSku={false} onSaved={() => onRelinked?.()} />
                      </div>
                    )}
                  </td>
                  <td style={tdR}>{r.order_count}</td>
                  {PAYMENT_LIST_COLUMNS.map((c) => (
                    <Td key={c.key} tone={r[c.key] < 0 ? "bad" : undefined} style={tdR}>
                      {fmt(r[c.key])}
                    </Td>
                  ))}
                  <Td strong tone={r.settlement_value >= 0 ? "good" : "bad"} style={tdR}>
                    {fmt(r.settlement_value)}
                  </Td>
                </tr>
                {expanded[r.sku_id] && (
                  <SkuPaymentDetailRows sku={r.sku_id} dateQuery={dateQuery} colSpan={15} />
                )}
              </React.Fragment>
            ))}
          </tbody>
        </Table>

      {totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 12,
            padding: '10px 0 0',
            borderTop: `1px solid ${C.line}`,
          }}
 >
          <span style={{ fontSize: 12, color: C.faint }}>
            {Math.min((pageSafe - 1) * PAGE_SIZE + 1, filtered.length)}–
            {Math.min(pageSafe * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setPage((p) => p - 1)} disabled={pageSafe === 1} style={pagerBtn(pageSafe === 1)}>
              ← Prev
            </button>
            <span style={{ fontSize: 12, color: C.muted, alignSelf: 'center', padding: '0 4px' }}>
              Page {pageSafe} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={pageSafe >= totalPages}
              style={pagerBtn(pageSafe >= totalPages)}
 >
              Next →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SKU-wise table
// ─────────────────────────────────────────────────────────────────────────────
const SORT_OPTIONS = [
  { key: 'net_profit', label: 'Net P&L' },
  { key: 'order_count', label: 'Orders' },
  { key: 'gross_payout', label: 'Settlement' },
  { key: 'total_cost', label: 'Cost' },
];
const PAGE_SIZE = 25;

function SkuProfitTable({ rows, onRelinked }) {
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState('net_profit');
  const [sortDir, setSortDir] = useState('desc');
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const f = rows.filter((r) => !search || r.sku_id.toLowerCase().includes(search.toLowerCase()));
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...f].sort((a, b) => (a[sortKey] - b[sortKey]) * dir);
  }, [rows, search, sortKey, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageSafe = Math.min(page, totalPages);
  const visible = filtered.slice((pageSafe - 1) * PAGE_SIZE, pageSafe * PAGE_SIZE);

  const toggleSort = (key) => {
    if (key === sortKey) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('desc');
    }
    setPage(1);
  };

  const thR = {
    padding: '8px 10px',
    textAlign: 'right',
    fontSize: 11,
    fontWeight: 600,
    color: C.muted,
    borderBottom: `2px solid ${C.line}`,
    cursor: 'pointer',
    userSelect: 'none',
    whiteSpace: 'nowrap',
  };

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 10,
          flexWrap: 'wrap',
          gap: 10,
        }}
 >
        <p style={{ fontSize: 12, fontWeight: 600, color: C.ink2 }}>
          {filtered.length.toLocaleString()} SKUs · sorted by profit
        </p>
        <Input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search SKU…"
 size="sm" style={{ width: 220 }}
 />
      </div>

        <Table minWidth={980}>
          <thead>
            <tr>
              <th
 >
                SKU ID
              </th>
              <th>
                Pricing
              </th>
              <th style={{ ...thR, textAlign: 'center' }}>Outcomes</th>
              {SORT_OPTIONS.map((opt) => (
                <Th key={opt.key} style={thR} onClick={() => toggleSort(opt.key)}>
                  {opt.label}
                  {sortKey === opt.key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                </Th>
              ))}
              <th style={thR}>To Break Even</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <Td colSpan={8} muted style={{ textAlign: 'center' }}>
                  No SKUs match your search.
                </Td>
              </tr>
            )}
            {visible.map((r, i) => (
              <tr
                key={r.sku_id}
 >
                <td>
                  <UiBadge
 tone="brand"
 >
                    {r.sku_id}
                  </UiBadge>
                </td>
                <td>
                  {r.parent_id ? (
                    <span style={{ fontSize: 11, color: C.muted }}>
                      ↳ <span style={{ fontWeight: 600, color: C.ink2 }}>{r.parent_id}</span>
                    </span>
                  ) : (
                    <span style={{ fontSize: 11, color: C.faint, fontStyle: 'italic' }}>standalone price</span>
                  )}
                  <div style={{ marginTop: 2 }}>
                    <ParentLinkInline
                      sku={r.sku_id}
                      currentParent={r.parent_id}
                      onDone={() => onRelinked?.()}
 />
                  </div>
                </td>
                <td style={{ textAlign: 'center' }}>
                  <div style={{ display: 'flex', gap: 4, justifyContent: 'center', flexWrap: 'wrap' }}>
                    {r.delivered_count > 0 && <Badge icon="checkCircle" n={r.delivered_count} color={C.good} />}
                    {r.return_count > 0 && <Badge icon="returns" n={r.return_count} color={C.bad} />}
                  </div>
                </td>
                <Td
 num strong tone={r.net_profit >= 0 ? "good" : "bad"}
 >
                  {fmt(r.net_profit)}
                </Td>
                <Td num>
                  {r.order_count}
                </Td>
                <Td num>
                  {fmt(r.gross_payout)}
                </Td>
                <Td num tone="bad">
                  {r.total_cost ? fmt(r.total_cost) : '—'}
                </Td>
                <td>
                  {!r.is_loss_making ? (
                    <span style={{ fontSize: 11, color: C.good, fontWeight: 600 }}>already profitable</span>
                  ) : r.loss_all_from_returns ? (
                    <span style={{ fontSize: 11, color: C.bad }}>
                      no delivered orders — loss is entirely returns, not fixable by price/cost
                    </span>
                  ) : (
                    <span style={{ fontSize: 11, color: C.bad }}>
                      cut cost (or raise price) by{' '}
                      <strong >{fmt(r.required_adjustment_per_unit)}</strong>
                      /unit across {r.delivered_count} delivered order{r.delivered_count === 1 ? '' : 's'}
                      <span style={{ color: C.faint }}> ({fmt(r.required_total_adjustment)} total)</span>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </Table>

      {totalPages > 1 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginTop: 12,
            padding: '10px 0 0',
            borderTop: `1px solid ${C.line}`,
          }}
 >
          <span style={{ fontSize: 12, color: C.faint }}>
            {Math.min((pageSafe - 1) * PAGE_SIZE + 1, filtered.length)}–
            {Math.min(pageSafe * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button onClick={() => setPage((p) => p - 1)} disabled={pageSafe === 1} style={pagerBtn(pageSafe === 1)}>
              ← Prev
            </button>
            <span style={{ fontSize: 12, color: C.muted, alignSelf: 'center', padding: '0 4px' }}>
              Page {pageSafe} / {totalPages}
            </span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={pageSafe >= totalPages}
              style={pagerBtn(pageSafe >= totalPages)}
 >
              Next →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function pagerBtn(disabled) {
  return {
    padding: '5px 13px',
    fontSize: 12,
    borderRadius: R.md,
    cursor: disabled ? 'default' : 'pointer',
    background: 'transparent',
    color: C.ink2,
    border: `1px solid ${C.line}`,
    opacity: disabled ? 0.4 : 1,
    fontWeight: 500,
  };
}

function Badge({ icon, n, color }) {
  return (
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        color,
        background: `${color}14`,
        border: `1px solid ${color}33`,
        padding: '1px 5px',
        borderRadius: R.full,
      }}
 >
      {icon} {n}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Inline "add price" form for a SKU missing pricing.
// ─────────────────────────────────────────────────────────────────────────────
const inputStyle = {
  width: 90,
  padding: '5px 8px',
  borderRadius: R.sm,
  border: `1px solid ${C.line}`,
  fontSize: 12,
};

export function MissingPriceSkuRow({ sku, onSaved, showSku = true }) {
  const [open, setOpen] = useState(false);
  const [itemPrice, setItemPrice] = useState('');
  const [packagingCost, setPackagingCost] = useState('');
  const [taxPercent, setTaxPercent] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const save = async () => {
    if (!itemPrice) {
      setErr('Item price is required');
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`${API}/final-prices/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku_id: sku,
          item_price: Number(itemPrice),
          packaging_cost: Number(packagingCost || 0),
          tax_percent: Number(taxPercent || 0),
          final_price: Number(itemPrice) + Number(packagingCost || 0),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.detail || d.error || JSON.stringify(d) || 'Failed to save price');
      }
      setOpen(false);
      onSaved();
    } catch (e) {
      setErr(e.message || 'Failed to save price');
    }
    setSaving(false);
  };

  if (!open) {
    return (
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          background: C.surface,
          border: `1px solid ${C.badLine}`,
          padding: '2px 7px',
          borderRadius: R.sm,
        }}
 >
        {showSku && <span style={{ fontFamily: MONO, fontSize: 11, color: C.bad, fontWeight: 500 }}>{sku}</span>}
        {showSku && <ParentLinkInline sku={sku} currentParent={null} onDone={() => onSaved()} />}
        <button
          onClick={() => setOpen(true)}
          style={{
            fontFamily: MONO,
            fontSize: 11,
            color: C.brand,
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            fontWeight: 600,
            padding: 0,
          }}
 >
          Add Price
        </button>
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        background: C.surface,
        border: `1px solid ${C.brandLine}`,
        borderRadius: R.md,
        padding: '10px 12px',
      }}
 >
      <span style={{ fontFamily: MONO, fontSize: 11, fontWeight: 600, color: C.ink2 }}>{sku}</span>
      <p style={{ fontSize: 11, color: C.faint, margin: 0 }}>
        Setting a price here makes it standalone — use "link to parent" above instead if this SKU shares pricing
        with an existing product.
      </p>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
        <input
          type="number"
          placeholder="Item price*"
          value={itemPrice}
          onChange={(e) => setItemPrice(e.target.value)}
          style={inputStyle}
 />
        <input
          type="number"
          placeholder="Packaging"
          value={packagingCost}
          onChange={(e) => setPackagingCost(e.target.value)}
          style={inputStyle}
 />
        <input
          type="number"
          placeholder="Tax %"
          value={taxPercent}
          onChange={(e) => setTaxPercent(e.target.value)}
          style={inputStyle}
 />
        <button
          onClick={save}
          disabled={saving}
          style={{
            padding: '6px 12px',
            borderRadius: R.sm,
            border: 'none',
            cursor: saving ? 'default' : 'pointer',
            background: C.good,
            color: C.onBrand,
            fontWeight: 600,
            fontSize: 12,
            opacity: saving ? 0.6 : 1,
          }}
 >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          onClick={() => setOpen(false)}
          disabled={saving}
          style={{
            padding: '6px 10px',
            borderRadius: R.sm,
            border: `1px solid ${C.line}`,
            cursor: 'pointer',
            background: 'transparent',
            color: C.muted,
            fontWeight: 500,
            fontSize: 12,
          }}
 >
          Cancel
        </button>
      </div>
      {err && <span style={{ fontSize: 11, color: C.bad, fontWeight: 500 }}>{err}</span>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Main tab
// ─────────────────────────────────────────────────────────────────────────────
export function FlipkartProfitTab() {
  const { range, label: periodLabel } = useDateFilter();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [fileName, setFileName] = useState('Saved Data');

  const dateQuery = () => {
    const params = new URLSearchParams();
    if (range.date_from) params.set('date_from', range.date_from);
    if (range.date_to) params.set('date_to', range.date_to);
    return params.toString();
  };

  const loadSaved = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${API}/flipkart-profit/?${dateQuery()}`);
      const data = await res.json();
      if (res.ok) {
        setResult(data);
        setFileName('Saved Data');
      }
    } catch {
      // silent — an empty state is fine on first-ever load
    }
    setLoading(false);
  };
  useEffect(() => {
    loadSaved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.date_from, range.date_to]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`${API}/flipkart-profit/?${dateQuery()}`);
      const data = await res.json();
      if (res.ok) setResult((prev) => (prev ? { ...prev, ...data } : data));
    } catch {
      // keep showing the last known result
    }
    setRefreshing(false);
  };

  const handleFile = async (file) => {
    if (!file) return;
    setLoading(true);
    setError(null);
    setFileName(file.name);
    const fd = new FormData();
    fd.append('file', file);
    try {
      const res = await fetch(`${API}/flipkart-profit/upload/?${dateQuery()}`, { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Upload failed');
      } else {
        setResult(data);
      }
    } catch {
      setError('Network error — is the backend running?');
    }
    setLoading(false);
  };

  const totals = result?.totals;
  const netProfit = Number(totals?.net_profit ?? 0);
  const pos = netProfit >= 0;

  const statusRows = result?.status_breakdown?.filter((r) => r.count > 0) || [];
  const divergingChartData = statusRows.map((r) => ({ status: r.status, net: r.net }));

  const statusMeta = getStatusMeta();
  const pieData = statusRows.map((r, i) => ({
    id: i,
    value: r.count,
    label: r.status,
    color: (statusMeta[r.status] || {}).color || C.faint,
  }));

  const topProfit = result?.top_profit_skus || [];
  const topLoss = result?.top_loss_skus || [];
  const tornadoRows = [...topLoss].reverse().concat(topProfit);
  const tornadoData = tornadoRows.map((r) => ({ sku: r.sku_id, net: r.net_profit }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div>
        <h2 style={{ fontSize: 20, fontWeight: 600, color: C.ink, marginBottom: 4 }}>
          Flipkart Profit — Settlement Report Upload
        </h2>
        <p style={{ fontSize: 12, color: C.faint }}>
          Upload a Flipkart Settlement Report (.xlsx) and each order item's Bank Settlement Value is matched to its
          Seller SKU's cost (same SKU pricing used for Meesho) to compute profit or loss. A returned item deducts no
          cost, and only counts if the settlement itself was actually negative. Rows are saved — re-uploading the same
          or an updated report refreshes existing rows instead of duplicating them. Scoped to <strong>{periodLabel}</strong> —
          change the period at the top of the page to see a different date range (e.g. 1–30 Sep, 1–31 Oct).
        </p>
      </div>

      <UploadZone loading={loading} error={error} onFile={handleFile} hasResult={!!result?.has_any_rows} />

      {loading && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '50px 0', gap: 12 }}>
          <Spinner />
          <span style={{ fontSize: 13, color: C.faint }}>Matching SKUs and computing profit…</span>
        </div>
      )}

      {!loading && result?.saved_order_count > 0 && (
        <>
          <div
            style={{
              ...T.card,
              background: `linear-gradient(135deg, ${pos ? C.goodSoft : C.badSoft} 0%, #fff 65%)`,
              border: `1px solid ${pos ? C.goodLine : C.badLine}`,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              gap: 24,
              padding: '22px 26px',
            }}
 >
            <div>
              <p
                style={{
                  fontSize: 11,
                  fontWeight: 600,
                  color: C.faint,
                  marginBottom: 8,
                }}
 >
                Net P&L — {fileName}
              </p>
              <p
                style={{
                  fontSize: 42,
                  fontWeight: 700,

                  color: pos ? C.good : C.bad,
                  lineHeight: 1,
                }}
 >
                {pos ? '+' : ''}
                {fmt(netProfit)}
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <UiBadge
 tone={pos ? "good" : "bad"}
 >
                  {pos ? "Profitable" : "Loss"}
                </UiBadge>
                <UiBadge
 >
                  {(totals.order_count ?? 0).toLocaleString()} order items scored
                </UiBadge>
                {result.created != null && (
                  <UiBadge
 tone="info"
 >
                    saved — {result.created} new · {result.updated} updated
                  </UiBadge>
                )}
              </div>
              {totals.is_loss_making && (
                <p style={{ fontSize: 12, color: C.ink2, marginTop: 12, maxWidth: 520, lineHeight: 1.5 }}>
                  {totals.loss_all_from_returns ? (
                    <>
                      This loss has <strong>no delivered orders</strong> behind it — every scored order item was a
                      return, so there's no per-unit price or cost to adjust. The fix here is fewer/cheaper returns,
                      not pricing.
                    </>
                  ) : (
                    <>
                      To break even, cut cost (or raise selling price) by{' '}
                      <strong style={{ color: C.bad }}>{fmt(totals.required_adjustment_per_unit)}</strong> per
                      delivered unit, averaged across every delivered order this period — that closes the{' '}
                      <strong style={{ color: C.bad }}>{fmt(totals.required_total_adjustment)}</strong> gap. See the
                      "To Break Even" column in the SKU-wise table below for which SKUs need it most.
                    </>
                  )}
                </p>
              )}
            </div>
            <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
              {[
                { label: 'Settlement Value', value: fmt(totals.gross_payout), color: C.ink },
                { label: 'Cost Deducted', value: fmt(totals.total_cost), color: C.bad },
              ].map(({ label, value, color }) => (
                <div key={label} style={{ textAlign: 'right' }}>
                  <p
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: C.faint,
                      marginBottom: 5,
                    }}
 >
                    {label}
                  </p>
                  <p style={{ fontSize: 20, fontWeight: 600, color }}>{value}</p>
                </div>
              ))}
            </div>
          </div>

          <StatGrid>
            <Stat label="Order Items Saved" value={(result.saved_order_count ?? 0).toLocaleString()} sub="persisted across uploads" />
            <Stat label="Order Items Scored" value={(totals.order_count ?? 0).toLocaleString()} sub="Delivered / Returned" />
            {result.total_rows != null && (
              <Stat label="Rows in Last Upload" value={result.total_rows.toLocaleString()} />
            )}
            {result.invalid_rows != null && (
              <Stat label="Invalid Rows Skipped" value={result.invalid_rows.toLocaleString()} sub="missing Seller SKU" />
            )}
            <Stat label="SKUs Missing Pricing" value={result.missing_price_count.toLocaleString()} sub={
                result.missing_price_count > 0
                  ? `${fmt(result.missing_price_settlement_sum)} settlement excluded`
                  : 'all matched'
              } />
            {result.non_loss_excluded_count > 0 && (
              <Stat label="Non-Loss Returns Excluded" value={result.non_loss_excluded_count.toLocaleString()} sub={`${fmt(result.non_loss_excluded_sum)} — returned, settlement wasn't negative`} />
            )}
          </StatGrid>

          {result.missing_price_count > 0 && (
            <div
              style={{ ...T.card, background: C.badSoft, border: `1px solid ${C.badLine}`, padding: '14px 20px' }}
 >
              <p style={{ fontSize: 13, fontWeight: 600, color: C.bad, marginBottom: 6 }}>
                {result.missing_price_count} order item(s) excluded — SKU has no pricing set, so cost couldn't be
                computed
                {refreshing && <span style={{ fontWeight: 500, color: C.faint }}> · refreshing…</span>}
              </p>
              <p style={{ fontSize: 12, color: C.ink2, marginBottom: 10 }}>
                {fmt(result.missing_price_settlement_sum)} of settlement from these items is <strong>not</strong>{' '}
                included above. Add a price below and the profit updates immediately — no re-upload needed.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {result.missing_price_skus.map((sku) => (
                  <MissingPriceSkuRow key={sku} sku={sku} onSaved={refresh} />
                ))}
              </div>
            </div>
          )}

          <SectionCard title="Profit / Loss by Outcome">
            <StatusBreakdownTable rows={statusRows} />
          </SectionCard>

          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
            {divergingChartData.length > 0 && (
              <SectionCard title="Net P&L by Outcome" style={{ flex: '1 1 380px' }}>
                <AppBarChart
                  dataset={divergingChartData}
                  indexKey="status"
                  series={[{ dataKey: 'net', label: 'Net P&L' }]}
                  diverging
                  valueFormatter={fmt}
                  height={230}
 />
              </SectionCard>
            )}
            {pieData.length > 0 && (
              <SectionCard title="Order Items by Outcome" style={{ flex: '0 0 300px' }}>
                <AppPieChart data={pieData} height={200} showLegend />
              </SectionCard>
            )}
          </div>

          {tornadoData.length > 0 && (
            <SectionCard
              title="Biggest Winners & Losers"
              subtitle="Top loss-making and top profit-making SKUs across all saved order items"
 >
              <AppBarChart
                dataset={tornadoData}
                indexKey="sku"
                series={[{ dataKey: 'net', label: 'Net P&L' }]}
                diverging
                layout="horizontal"
                valueFormatter={fmt}
                height={Math.max(160, tornadoData.length * 28)}
 />
            </SectionCard>
          )}

          {result.monthly_trend?.length > 1 && (
            <SectionCard title="Net P&L Trend" subtitle="Month-wise settlement vs. net profit, across priced order items">
              <AppLineChart
                dataset={result.monthly_trend}
                indexKey="month"
                series={[
                  { dataKey: 'gross', label: 'Settlement', color: C.info },
                  { dataKey: 'net', label: 'Net P&L', color: C.good },
                ]}
                valueFormatter={fmt}
                height={240}
 />
            </SectionCard>
          )}

          {result.payment_breakdown && (
            <SectionCard
              title="Payment Reconciliation"
              subtitle="How the Bank Settlement Value was made up, straight from the settlement report — independent of SKU pricing"
 >
              <PaymentBreakdownTable breakdown={result.payment_breakdown} />
            </SectionCard>
          )}

          {result.sku_payment_list?.length > 0 && (
            <SectionCard
              title="Full Payment List — SKU-wise"
              subtitle="Every SKU that was settled, with the full breakdown of how its amount was settled and the final Bank Settlement Value — includes SKUs with no price set yet and return-only SKUs"
 >
              <SkuPaymentListTable rows={result.sku_payment_list} onRelinked={refresh} dateQuery={dateQuery()} />
            </SectionCard>
          )}

          <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
            {result.fulfilment_breakdown?.length > 0 && (
              <SectionCard title="P&L by Fulfilment Type" style={{ flex: '1 1 380px' }}>
                <SimpleBreakdownTable rows={result.fulfilment_breakdown} nameHeader="Fulfilment Type" />
              </SectionCard>
            )}
            {result.category_breakdown?.length > 0 && (
              <SectionCard title="P&L by Product Category" style={{ flex: '1 1 380px' }}>
                <SimpleBreakdownTable rows={result.category_breakdown} nameHeader="Category" />
              </SectionCard>
            )}
          </div>

          <SectionCard title="SKU-wise Profit / Loss">
            <SkuProfitTable rows={result.sku_wise} onRelinked={refresh} />
          </SectionCard>
        </>
      )}

      {!loading && !error && result?.saved_order_count === 0 && (
        <p style={{ fontSize: 12, color: C.faint, textAlign: 'center', padding: '20px 0' }}>
          {result.has_any_rows
            ? `No Flipkart order items fall within ${periodLabel} — try a different period above.`
            : `Upload a Flipkart Settlement Report to see the profit / loss breakdown for ${periodLabel}.`}
        </p>
      )}
    </div>
  );
}
