import React, { useState } from 'react';
import {
  C, Card, Code, EmptyRow, EmptyState, ErrorState, FilterChips, Loading, OrderStatus, Pagination, SearchInput, Select, Stack, Stat,
  StatGrid, Table, Td, Th, Toolbar, dayLabel, words,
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
  { value: '', label: 'Paid or not' },
  { value: 'yes', label: 'Paid' },
  { value: 'no', label: 'Not paid yet' },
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
    <Stack gap={16}>

      <StatGrid>
        <Stat label="Order items" value={count(a.total_items)} sub={`${count(a.total_units)} units`} />
        <Stat label="Delivered" value={count(a.delivered)} />
        <Stat label="Returned" value={count(a.returned)} sub={`${a.return_rate_pct}% of shipped items`} />
        <Stat label="Cancelled" value={count(a.cancelled)} sub={`${a.cancel_rate_pct}% of orders`} />
        <Stat label="Paid" value={count(a.settled_items)} sub={`${count(a.total_items - a.settled_items)} not paid yet`} />
        <Stat label="Delivered, not paid" value={count(a.delivered_unsettled)} tone={a.delivered_unsettled ? "warn" : undefined} />
        <Stat label="Returned after payout" value={count(a.returned_after_settlement)} sub="Will be taken back" tone={a.returned_after_settlement ? "bad" : undefined} />
      </StatGrid>

      <Card pad={false} style={{ opacity: loading ? 0.6 : 1 }}>
        <Toolbar inCard>
          <SearchInput value={search} onChange={reset(setSearch)} placeholder="Order id, SKU or product" />
          <FilterChips options={STATUS_FILTERS} value={status} onChange={reset(setStatus)} />
          <Select value={settled} onChange={(e) => reset(setSettled)(e.target.value)} aria-label="Payment" style={{ width: 'auto' }}>
            {SETTLED_FILTERS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
        </Toolbar>

        <Table minWidth={980}>
          <thead>
            <tr><Th>Order</Th><Th>Status</Th><Th>Product</Th><Th num>Qty</Th><Th>Courier</Th><Th>Sent and delivered</Th><Th>Reason</Th><Th num>Payment</Th></tr>
          </thead>
          <tbody>
            {data.results.length === 0 && <EmptyRow cols={8}>No orders match these filters.</EmptyRow>}
            {data.results.map((o) => (
              <tr key={o.id}>
                <Td>
                  <Code>{o.order_id}</Code>
                  <div className="ui-muted ui-small">{dayLabel(o.order_date)}</div>
                  {String(o.order_item_id) !== String(o.order_id).replace(/^OD/, '') && <div className="ui-muted ui-small" style={{ whiteSpace: 'nowrap' }}>Item <Code>{o.order_item_id}</Code></div>}
                </Td>
                <Td>
                  <OrderStatus status={o.status} />
                  {(o.dispatch_sla_breached || o.delivery_sla_breached) && (
                    <div className="ui-small" style={{ color: C.warn, marginTop: 3 }}>{o.dispatch_sla_breached ? 'Sent late' : 'Delivered late'}</div>
                  )}
                </Td>
                <Td style={{ maxWidth: 240 }}>
                  {o.sku ? <Code>{o.sku}</Code> : '—'}
                  <div className="ui-muted ui-small ui-ellipsis" title={o.product_title}>{o.product_title}</div>
                </Td>
                <Td num>{o.quantity}</Td>
                <Td>
                  {o.logistics_partner || '—'}
                  {o.delivery_tracking_id && <div className="ui-small ui-muted"><Code>{o.delivery_tracking_id}</Code></div>}
                </Td>
                <Td nowrap>
                  {o.dispatched_date ? dayLabel(o.dispatched_date) : <span className="ui-faint">Not sent</span>}
                  {o.delivery_date && <div className="ui-small ui-muted">Delivered {dayLabel(o.delivery_date)}</div>}
                </Td>
                <Td muted style={{ maxWidth: 190 }}>
                  {words(o.return_reason || o.cancellation_reason) || '—'}
                  {o.return_sub_reason && o.return_sub_reason !== o.return_reason && <div className="ui-small">{words(o.return_sub_reason)}</div>}
                </Td>
                <Td num>
                  {o.settled ? <><Signed value={o.settlement_value} /><div className="ui-small ui-muted">Paid</div></>
                    : o.status === 'CANCELLED' ? <span className="ui-faint">—</span> : <span className="ui-muted">Not paid yet</span>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <Pagination page={page} pageSize={PAGE_SIZE} total={data.total} onChange={setPage} />
      </Card>
    </Stack>
  );
}
