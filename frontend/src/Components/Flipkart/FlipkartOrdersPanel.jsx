import React, { useState } from 'react';
import {
  Badge, C, Card, EmptyState, ErrorState, FilterChips, Loading, MONO, OrderStatus, Pagination, SearchInput, Stat, StatGrid, Table, Td,
} from "../../ui";
import { useSearchParams } from 'react-router-dom';
import { useBusiness } from '../../contexts/BusinessContext';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { ORDER_STATUS_META, Signed, useDebounced, useFlipkartApi } from "./FlipkartShared";

const PAGE_SIZE = 50;

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  ...Object.entries(ORDER_STATUS_META).map(([value, m]) => ({ value, label: m.label})),
];
const SETTLED_FILTERS = [
  { value: '', label: 'Any payment state' },
  { value: 'yes', label: 'Settled' },
  { value: 'no', label: 'Not settled yet' },
];

const count = (n) => Number(n || 0).toLocaleString('en-IN');

export function FlipkartOrdersPanel() {
  const { activeBusiness } = useBusiness();
  const { label: periodLabel } = useDateFilter();
  // Overview's "delivered, not paid yet" card links here pre-filtered.
  const [params] = useSearchParams();
  const [status, setStatus] = useState(ORDER_STATUS_META[params.get('status')] ? params.get('status') : '');
  const [settled, setSettled] = useState(['yes', 'no'].includes(params.get('settled')) ? params.get('settled') : '');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const q = useDebounced(search);

  const { data, loading, error } = useFlipkartApi('/flipkart-orders/', { status, settled, search: q, page, page_size: PAGE_SIZE });
  const reset = (fn) => (v) => { fn(v); setPage(1); };

  if (error) return <ErrorState message={error} />;
  if (!data) {
    return (
      <Loading />
    );
  }

  const a = data.analytics;
  if (a.total_items === 0 && !status && !settled && !q) {
    return (
      <Card><EmptyState icon="cart" title={`No Flipkart orders for ${activeBusiness?.name || 'this business'} in ${periodLabel}`}>
        Upload Flipkart's Orders report from Upload Data to see every order and its status here. Orders show whether
        they've been settled once the Settlement Report is uploaded too.
      </EmptyState></Card>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

      <StatGrid>
        <Stat label="Order items" value={count(a.total_items)} sub={`${count(a.total_units)} units`} />
        <Stat label="Delivered" value={count(a.delivered)} tone="good" />
        <Stat label="Returned" value={count(a.returned)} sub={`${a.return_rate_pct}% of shipped items`} tone="bad" />
        <Stat label="Cancelled" value={count(a.cancelled)} sub={`${a.cancel_rate_pct}% of orders`} />
        <Stat label="Settled" value={count(a.settled_items)} sub={`${count(a.total_items - a.settled_items)} not paid yet`} />
        <Stat label="Delivered, not paid" value={count(a.delivered_unsettled)} tone={a.delivered_unsettled ? "warn" : undefined} />
        <Stat label="Returned after payout" value={count(a.returned_after_settlement)} sub="clawback expected" tone={a.returned_after_settlement ? "bad" : undefined} />
      </StatGrid>

      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <FilterChips options={STATUS_FILTERS} value={status} onChange={reset(setStatus)} />
        <FilterChips options={SETTLED_FILTERS} value={settled} onChange={reset(setSettled)} />
        <div style={{ marginLeft: 'auto' }}>
          <SearchInput value={search} onChange={reset(setSearch)} placeholder="Order id / SKU / product…" />
        </div>
      </div>

      <Card pad={false} style={{ opacity: loading ? 0.6 : 1 }}>

          <Table minWidth={1100}>
            <thead>
              <tr>
                {['Order', 'Date', 'Status', 'SKU / product', 'Qty', 'Courier', 'Dispatched', 'Delivered', 'Reason', 'Payment'].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.results.length === 0 && (
                <tr>
                  <Td colSpan={10} muted style={{ textAlign: 'center' }}>
                    No orders match these filters.
                  </Td>
                </tr>
              )}
              {data.results.map((o, idx) => (
                <tr key={o.id}>
                  <td>
                    <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 12, color: C.info }}>{o.order_id}</div>
                    <div style={{ fontSize: 11, color: C.faint }}>item {o.order_item_id}</div>
                  </td>
                  <Td nowrap muted>{o.order_date || '—'}</Td>
                  <td>
                    <OrderStatus status={o.status} />
                    {(o.dispatch_sla_breached || o.delivery_sla_breached) && (
                      <div style={{ fontSize: 11, color: C.warn, marginTop: 3 }}>
                        {o.dispatch_sla_breached ? 'dispatch' : 'delivery'} SLA missed
                      </div>
                    )}
                  </td>
                  <td style={{ maxWidth: 240 }}>
                    <Badge tone="brand">{o.sku || '—'}</Badge>
                    <div style={{ fontSize: 11, color: C.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 3 }} title={o.product_title}>
                      {o.product_title}
                    </div>
                  </td>
                  <td style={{ textAlign: 'center' }}>{o.quantity}</td>
                  <Td muted>
                    {o.logistics_partner || '—'}
                    {o.delivery_tracking_id && <div style={{ fontFamily: MONO, fontSize: 11, color: C.faint }}>{o.delivery_tracking_id}</div>}
                  </Td>
                  <Td nowrap muted>{o.dispatched_date || '—'}</Td>
                  <Td nowrap muted>{o.delivery_date || '—'}</Td>
                  <Td muted style={{ maxWidth: 180 }}>
                    {o.return_reason || o.cancellation_reason || '—'}
                    {o.return_sub_reason && o.return_sub_reason !== o.return_reason && (
                      <div style={{ fontSize: 11, color: C.faint }}>{o.return_sub_reason}</div>
                    )}
                  </Td>
                  <Td nowrap>
                    {o.settled ? (
                      <><span style={{ fontSize: 11, fontWeight: 600 }}>Settled </span><Signed value={o.settlement_value} /></>
                    ) : o.status === 'CANCELLED' ? (
                      <span style={{ fontSize: 11, color: C.lineStrong }}>—</span>
                    ) : (
                      <span style={{ fontSize: 11, fontWeight: 500 }}>Not paid yet</span>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>

        <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onChange={setPage} />
      </Card>
    </div>
  );
}
