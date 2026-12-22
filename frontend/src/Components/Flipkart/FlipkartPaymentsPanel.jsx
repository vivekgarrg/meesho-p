import React, { useState } from 'react';
import {
  Badge, Button, Card, Code, Columns, Count, EmptyRow, EmptyState, ErrorState, FilterChips, Icon, OrderStatus, PageSkeleton, Pagination,
  ProductCell, Row, SearchInput, Stack, Stat, StatGrid, StatusDot, Table, Td, Th, Toolbar, dayLabel, fmt, num, words,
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
  missing_price: "No price set, so it's left out of profit.",
  non_loss_return: "Returned and not a loss, so it's left out of profit.",
  cancelled: "Cancelled before delivery. No cost, and nothing settled.",
};
const neft = (r) => <Code muted title={r.neft_id}>{(r.neft_id || "").slice(-10) || "—"}</Code>;

/** One item of an order, and every payment line Flipkart settled for it. */
function ItemBlock({ item }) {
  const back = (r) => r.return_type && r.return_type !== "NA";
  return (
    <Stack gap={8}>
      <Row gap={10}>
        <Code>{item.sku || "(no SKU)"}</Code>
        {item.order_report_status && <OrderStatus status={item.order_report_status} />}
        {item.is_return && <StatusDot tone="bad">{words(item.return_type)}</StatusDot>}
        <span className="ui-muted ui-small">{item.quantity} unit{item.quantity === 1 ? "" : "s"}, item {item.order_item_id}</span>
        <span className="ui-small" style={{ marginLeft: "auto" }}>Paid <Signed value={item.settlement} />, cost {item.cost ? fmt(item.cost) : "—"}, profit <Signed value={item.net_profit} /></span>
      </Row>
      {item.excluded_reason && <span className="ui-muted ui-small">{EXCLUDED_NOTE[item.excluded_reason]}</span>}
      <Columns dense minWidth={900} rows={item.rows} rowKey={(r, i) => `${r.neft_id}-${i}`} cols={[
        { label: "Paid on", nowrap: true, render: (r) => dayLabel(r.payment_date) },
        { label: "NEFT", render: neft },
        { label: "Type", tone: (r) => (back(r) ? "bad" : undefined), render: (r) => (back(r) ? words(r.return_type) : "Sale") },
        { label: "Sale", num: true, render: (r) => fmt(r.sale_amount) },
        { label: "Offer", num: true, render: (r) => fmt(r.total_offer_amount) },
        { label: "Flipkart's fee", num: true, render: (r) => fmt(r.marketplace_fee) },
        { label: "Taxes", num: true, render: (r) => fmt(r.taxes) },
        { label: "Refund", num: true, tone: (r) => (r.refund < 0 ? "bad" : undefined), render: (r) => fmt(r.refund) },
        { label: "TCS", num: true, muted: true, render: (r) => fmt(r.tcs) },
        { label: "TDS", num: true, muted: true, render: (r) => fmt(r.tds) },
        { label: "Payment", num: true, render: (r) => <Signed value={r.settlement_value} /> },
      ]} />
    </Stack>
  );
}

function OtherCharges() {
  const [page, setPage] = useState(1);
  const { data, loading } = useFlipkartApi('/flipkart-other-charges/', { page, page_size: CHARGES_PAGE_SIZE });
  if (!data || (data.total === 0 && !loading)) return null;
  return (
    <Card pad={false} title={<>Ads, fines and other charges <Count>{num(data.summary.count)}</Count></>} desc={`${fmt(data.summary.total)} in all, taken off profit on the Overview.`}>
      <Columns rows={data.results} rowKey={(r) => r.id} cols={[
        { label: "Date", nowrap: true, render: (r) => dayLabel(r.payment_date) },
        { label: "Type", render: (r) => r.category_label },
        { label: "Reference", render: (r) => <Code muted>{r.reference_id || "—"}</Code> },
        { label: "Details", muted: true, render: (r) => r.description || "—" },
        { label: "NEFT", render: neft },
        { label: "Amount", num: true, render: (r) => <Signed value={r.amount} /> },
      ]} />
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

  const { data, loading, error, reload } = useFlipkartApi('/flipkart-payments/grouped/', {
    status, search: q, page, page_size: PAGE_SIZE,
  });

  const toggle = (id) =>
    setOpen((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const reset = (fn) => (v) => { fn(v); setPage(1); setOpen(new Set()); };

  if (error) return <Card><ErrorState title="Flipkart payments didn't load" message={error} onRetry={reload} /></Card>;
  if (!data) return <PageSkeleton />;

  const { kpi, groups, total } = data;
  if (kpi.total_groups === 0 && !status && !q) {
    return (
      <Card><EmptyState icon="payments" title={`No Flipkart payments for ${activeBusiness?.name || "this business"} in ${periodLabel}`} action={<Button to="/upload" size="sm">Upload data</Button>}>
        Upload Flipkart's settlement report{range.date_from ? ", or pick another period" : ""}.
      </EmptyState></Card>
    );
  }
  const count = Object.fromEntries(kpi.by_status.map((s) => [s.status, s.count]));
  const pick = reset(setStatus);

  return (
    <Stack>
      <StatGrid min={165}>
        <Stat label="Orders" value={num(kpi.total_groups)} sub={periodLabel} />
        <Stat label="Net payment" value={fmt(kpi.total_settlement)} sub="After fees, taxes and refunds" tone={kpi.total_settlement >= 0 ? undefined : "bad"} />
        <Stat label="Cost of goods" value={fmt(kpi.total_cost)} />
        <Stat label="Profit" value={fmt(kpi.total_profit)} sub={kpi.missing_price_orders ? `${kpi.missing_price_orders} orders have no SKU price` : "Before ads and fines"} tone={kpi.total_profit >= 0 ? "good" : "bad"} />
        {kpi.by_status.map((s) => (
          <Stat key={s.status} label={GROUP_STATUS_META[s.status]?.label || words(s.status)} value={num(s.count)} sub={`${fmt(s.settlement)} paid`}
            active={status === s.status} onClick={() => pick(status === s.status ? "" : s.status)} />
        ))}
      </StatGrid>

      <Card pad={false} style={{ opacity: loading ? 0.6 : 1 }} title={<>Payments by order <Count>{num(total)}</Count></>} desc="Open an order for its items and each payment line.">
        <Toolbar inCard>
          <SearchInput value={search} onChange={reset(setSearch)} placeholder="Order, SKU or product" aria-label="Search payments" />
          <FilterChips label="Status" options={STATUS_FILTERS.map((o) => ({ ...o, count: count[o.value] }))} value={status} onChange={pick} />
        </Toolbar>
        <Table>
          <thead><tr><Th>Order</Th><Th>Status</Th><Th>Product</Th><Th>Ordered</Th><Th num>Items</Th><Th num>Payment</Th><Th num>Cost</Th><Th num>Profit</Th></tr></thead>
          <tbody>
            {groups.length === 0 && <EmptyRow cols={8}>No payment matches these filters.</EmptyRow>}
            {groups.map((g) => {
              const isOpen = open.has(g.order_id);
              return (
                <React.Fragment key={g.order_id}>
                  <tr onClick={() => toggle(g.order_id)} aria-expanded={isOpen} className={isOpen ? "is-click is-open" : "is-click"}>
                    <Td nowrap><Row gap={8} wrap={false}><Icon name={isOpen ? "down" : "right"} size={18} /><Code>{g.order_id}</Code></Row></Td>
                    <Td nowrap><Badge tone={GROUP_STATUS_META[g.status]?.tone}>{GROUP_STATUS_META[g.status]?.label || words(g.status)}</Badge></Td>
                    <Td><ProductCell noImage sku={<>{g.sku || "—"}{g.item_count > 1 ? ` and ${g.item_count - 1} more` : ""}</>} name={g.product_title} /></Td>
                    <Td nowrap>{dayLabel(g.order_date)}</Td>
                    <Td num>{g.item_count}</Td>
                    <Td num><Signed value={g.settlement} /></Td>
                    <Td num>{g.cost ? fmt(g.cost) : "—"}</Td>
                    <Td num>{g.net_profit === null ? <StatusDot tone="warn">No price</StatusDot> : <Signed value={g.net_profit} />}</Td>
                  </tr>
                  {isOpen && <tr className="is-sub"><Td colSpan={8}><Stack>{g.items.map((item) => <ItemBlock key={item.order_item_id} item={item} />)}</Stack></Td></tr>}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} onChange={(p) => { setPage(p); setOpen(new Set()); }} />
      </Card>

      <OtherCharges />
    </Stack>
  );
}
