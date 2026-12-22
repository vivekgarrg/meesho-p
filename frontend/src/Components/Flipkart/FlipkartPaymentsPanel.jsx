import React, { useState } from 'react';
import {
  Badge, C, Card, EmptyState, ErrorState, FilterChips, Icon, Loading, MONO, OrderStatus, Pagination, SearchInput, Stat, StatGrid, Table, Td,
  fmt,
} from "../../ui";
import { useBusiness } from '../../contexts/BusinessContext';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { GROUP_STATUS_META, Signed, useDebounced, useFlipkartApi } from "./FlipkartShared";

const PAGE_SIZE = 50;
const CHARGES_PAGE_SIZE = 20;

const STATUS_FILTERS = [
  { value: '', label: 'All' },
  ...Object.entries(GROUP_STATUS_META).map(([value, m]) => ({ value, label: m.label})),
];

const EXCLUDED_NOTE = {
  missing_price: 'no price set — left out of profit',
  non_loss_return: 'returned, not a loss — left out of profit',
  cancelled: 'cancelled before delivery — no cost, nothing settled',
};


function ItemBlock({ item }) {
  return (
    <div style={{ padding: '10px 20px 14px 52px', borderBottom: `1px solid ${C.sunken}` }}>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'baseline', marginBottom: 8 }}>
        <span style={{ fontFamily: MONO, fontSize: 12, fontWeight: 600, color: C.ink }}>{item.sku || '(no SKU)'}</span>
        <span style={{ fontSize: 11, color: C.faint }}>item {item.order_item_id}</span>
        <span style={{ fontSize: 11, color: C.muted }}>qty {item.quantity}</span>
        {item.order_report_status && <OrderStatus status={item.order_report_status} />}
        {item.is_return && <span style={{ fontSize: 11, color: C.bad }}>{item.return_type}</span>}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 18, fontSize: 12 }}>
          <span>settled <Signed value={item.settlement} /></span>
          <span style={{ color: C.muted }}>cost <span style={{ color: item.cost ? C.bad : C.lineStrong }}>{item.cost ? `−${fmt(item.cost)}` : '—'}</span></span>
          <span>profit <Signed value={item.net_profit} /></span>
        </span>
      </div>
      {item.excluded_reason && (
        <p style={{ fontSize: 11, color: C.faint, fontStyle: 'italic', marginBottom: 6 }}>{EXCLUDED_NOTE[item.excluded_reason]}</p>
      )}

        <Table minWidth={900}>
          <thead>
            <tr>
              {['Payment date', 'NEFT', 'Type', 'Sale', 'Offer', 'Mkt fee', 'Taxes', 'Refund', 'TCS', 'TDS', 'Settlement'].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {item.rows.map((r, i) => (
              <tr key={`${r.neft_id}-${i}`} style={{ background: C.infoSoft }}>
                <Td muted>{r.payment_date || '—'}</Td>
                <Td muted title={r.neft_id}>{(r.neft_id || '').slice(-10)}</Td>
                <Td tone={r.return_type && r.return_type !== 'NA' ? "bad" : undefined}>
                  {r.return_type && r.return_type !== 'NA' ? r.return_type : 'Sale'}
                </Td>
                <td>{fmt(r.sale_amount)}</td>
                <td>{fmt(r.total_offer_amount)}</td>
                <Td tone="warn">{fmt(r.marketplace_fee)}</Td>
                <td>{fmt(r.taxes)}</td>
                <Td tone={r.refund < 0 ? "bad" : undefined}>{fmt(r.refund)}</Td>
                <Td muted>{fmt(r.tcs)}</Td>
                <Td muted>{fmt(r.tds)}</Td>
                <td><Signed value={r.settlement_value} /></td>
              </tr>
            ))}
          </tbody>
        </Table>

    </div>
  );
}

function OtherCharges() {
  const [page, setPage] = useState(1);
  const { data, loading } = useFlipkartApi('/flipkart-other-charges/', { page, page_size: CHARGES_PAGE_SIZE });
  if (!data || (data.total === 0 && !loading)) return null;
  return (
    <Card
      title="Ads, fines & other settlement charges"
      desc={`${data.summary.count} line(s) in the settlement reports · total ${fmt(data.summary.total)} — taken off profit in the overview`}
      style={{ padding: 0, overflow: 'hidden' }}
 >

        <Table>
          <thead>
            <tr>
              {['Payment date', 'Type', 'Reference', 'Details', 'NEFT', 'Amount'].map((h) => (
                <th key={h}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.results.map((r) => (
              <tr key={r.id}>
                <Td muted>{r.payment_date || '—'}</Td>
                <td>{r.category_label}</td>
                <Td muted style={{ fontFamily: MONO }}>{r.reference_id || '—'}</Td>
                <Td muted>{r.description || '—'}</Td>
                <Td muted title={r.neft_id}>{(r.neft_id || '').slice(-10)}</Td>
                <Td num><Signed value={r.amount} /></Td>
              </tr>
            ))}
          </tbody>
        </Table>

      <Pagination page={page} pageSize={CHARGES_PAGE_SIZE} total={data.total} onChange={setPage} />
    </Card>
  );
}

export function FlipkartPaymentsPanel() {
  const { activeBusiness } = useBusiness();
  const { label: periodLabel, range } = useDateFilter();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(new Set());
  const q = useDebounced(search);

  const { data, loading, error } = useFlipkartApi('/flipkart-payments/grouped/', {
    status, search: q, page, page_size: PAGE_SIZE,
  });

  const toggle = (id) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const reset = (fn) => (v) => { fn(v); setPage(1); setOpen(new Set()); };

  if (error) return <ErrorState message={error} />;
  if (!data) {
    return (
      <Loading />
    );
  }

  const { kpi, groups, total } = data;
  const noData = kpi.total_groups === 0 && !status && !q;
  if (noData) {
    return (
      <Card><EmptyState icon="cart" title={`No Flipkart payments for ${activeBusiness?.name || 'this business'} in ${periodLabel}`}>
        Upload the Flipkart Settlement Report from Upload Data{range.date_from ? ', or pick a different period' : ''}.
      </EmptyState></Card>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

      <StatGrid>
        <Stat label="Orders" value={kpi.total_groups.toLocaleString('en-IN')} sub={periodLabel} />
        <Stat label="Net settlement" value={fmt(kpi.total_settlement)} sub="after fees, taxes & refunds" tone={kpi.total_settlement >= 0 ? "good" : "bad"} />
        <Stat label="Cost of goods" value={fmt(kpi.total_cost)} tone="bad" />
        <Stat label="Profit" value={fmt(kpi.total_profit)} sub={kpi.missing_price_orders ? `${kpi.missing_price_orders} order(s) have no SKU price` : 'before ads & fines'} tone={kpi.total_profit >= 0 ? "good" : "bad"} />
        {kpi.by_status.map((s) => {
          const m = GROUP_STATUS_META[s.status] || { label: s.status };
          return <Stat key={s.status} label={m.label} value={s.count} sub={`${fmt(s.settlement)} settled`} tone={m.tone === "neutral" ? undefined : m.tone} />;
        })}
      </StatGrid>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <FilterChips options={STATUS_FILTERS} value={status} onChange={reset(setStatus)} />
        <div style={{ marginLeft: 'auto' }}>
          <SearchInput value={search} onChange={reset(setSearch)} placeholder="Order id / SKU / product…" />
        </div>
      </div>

      <Card pad={false} style={{ opacity: loading ? 0.6 : 1 }}>

          <Table>
            <thead>
              <tr>
                {['', 'Order ID', 'Status', 'SKU / product', 'Order date', 'Settlement', 'Cost', 'Profit', 'Items'].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.length === 0 && (
                <tr>
                  <Td colSpan={9} muted style={{ textAlign: 'center' }}>
                    No payments match these filters.
                  </Td>
                </tr>
              )}
              {groups.map((g, idx) => {
                const isOpen = open.has(g.order_id);
                return (
                  <React.Fragment key={g.order_id}>
                    <tr
                      onClick={() => toggle(g.order_id)}
 style={{ cursor: 'pointer' }}
 >
                      <td style={{ width: 36, color: C.brand, textAlign: 'center' }}>{<Icon name={isOpen ? "down" : "right"} size={16} />}</td>
                      <td>
                        <Badge tone="info">
                          {g.order_id}
                        </Badge>
                      </td>
                      <td><Badge tone={GROUP_STATUS_META[g.status]?.tone}>{GROUP_STATUS_META[g.status]?.label || g.status}</Badge></td>
                      <td style={{ maxWidth: 240 }}>
                        <Badge tone="brand">
                          {g.sku || '—'}
                        </Badge>
                        {g.item_count > 1 && <span style={{ marginLeft: 6, fontSize: 11, color: C.faint }}>+{g.item_count - 1} more</span>}
                        <div style={{ fontSize: 11, color: C.ink2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 3 }} title={g.product_title}>
                          {g.product_title || ''}
                        </div>
                      </td>
                      <Td nowrap muted>{g.order_date || '—'}</Td>
                      <Td num><Signed value={g.settlement} /></Td>
                      <Td num tone={g.cost ? "bad" : undefined}>{g.cost ? `−${fmt(g.cost)}` : '—'}</Td>
                      <Td num>
                        {g.net_profit === null ? <span style={{ fontSize: 11, color: C.warn }}>no price</span> : <Signed value={g.net_profit} />}
                      </Td>
                      <Td muted>{g.item_count}</Td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={9} style={{ background: C.infoSoft }}>
                          {g.items.map((item) => <ItemBlock key={item.order_item_id} item={item} />)}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </Table>

        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={(p) => { setPage(p); setOpen(new Set()); }} />
      </Card>

      <OtherCharges />
    </div>
  );
}
