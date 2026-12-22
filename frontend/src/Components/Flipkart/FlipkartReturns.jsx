import React, { useMemo, useState } from "react";
import {
  Badge, BarList, Button, C, CHART_COLORS, Card, Code, Columns, EmptyState, ErrorState, FilterChips, PageSkeleton, ProductCell, SearchInput,
  SplitBar, Stack, Stat, StatGrid, StatusDot, Toolbar, dayLabel, fmt, num, words,
} from "../../ui";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useFlipkartApi } from "./FlipkartShared";

/*
 * Returns → Flipkart, for the orders placed in the period picked above:
 *   how many came back and who sent them (the customer, or the courier — never
 *   delivered), the SKUs that come back most, why, and every returned item.
 * Server: flipkart_views.flipkart_returns.
 */

const KIND = {
  customer: { label: "Customer", tone: "bad", color: C.bad },
  courier: { label: "Courier", tone: "brand", color: CHART_COLORS[3] },
  unknown: { label: "Not known yet", tone: "neutral", color: C.faint },
};
const KEPT = C.lineStrong;
const nice = (r) => words(r);
const rateTone = (r) => (r == null ? undefined : r >= 30 ? "bad" : r >= 15 ? "warn" : undefined);

export function FlipkartReturns() {
  const { label } = useDateFilter();
  const { data: d, loading, error, reload } = useFlipkartApi("/flipkart-returns/");
  const [kind, setKind] = useState("all");
  const [q, setQ] = useState("");
  const [showAllSkus, setShowAllSkus] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (d?.returns || []).filter((r) =>
      (kind === "all" || (kind === "coming" ? r.status === "RETURN_REQUESTED" : r.kind === kind))
      && (!needle || [r.sku, r.title, r.order_id, r.order_item_id, r.return_id, r.tracking_id, r.reason].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [d, kind, q]);

  if (error) return <Card><ErrorState title="Flipkart returns didn't load" message={error} onRetry={reload} /></Card>;
  if (!d) return <PageSkeleton />;

  const t = d.totals;
  const skus = d.by_sku.filter((s) => s.returns > 0);
  const shownSkus = showAllSkus ? skus : skus.slice(0, 10);
  const kinds = [
    { value: "all", label: "All", count: t.returns }, { value: "customer", label: "Customer", count: t.customer },
    { value: "courier", label: "Courier", count: t.courier }, { value: "coming", label: "On the way back", count: t.return_requested },
  ];

  if (!t.items) {
    return <Card><EmptyState icon="returns" title={`No Flipkart orders for ${label}`} action={<Button to="/upload" size="sm">Upload data</Button>}>They're read from Seller Hub, or uploaded on Upload data.</EmptyState></Card>;
  }

  return (
    <Stack style={{ opacity: loading ? 0.6 : 1 }}>
      <p className="ui-muted ui-small">{num(t.items)} Flipkart items ordered in {label}. A return counts in the month its order was placed.</p>

      <StatGrid min={170}>
        <Stat label="Returned by customers" value={t.customer_rate == null ? "—" : `${t.customer_rate}%`} sub={`${num(t.customer)} of ${num(t.delivered + t.customer)} that reached one`} tone={rateTone(t.customer_rate)} />
        <Stat label="All returns" value={num(t.returns)} sub={`${t.return_rate ?? "—"}% of ${num(t.delivered + t.returns)} finished`} />
        <Stat label="Never delivered (RTO)" value={num(t.courier)} sub="Brought back by the courier" />
        <Stat label="On the way back" value={num(t.return_requested)} sub={`${num(t.return_cancelled)} return${t.return_cancelled === 1 ? "" : "s"} cancelled`} />
        <Stat label="Paid on returns" value={fmt(t.returns_net)} sub="Flipkart's payments on them, net" tone={t.returns_net < 0 ? "bad" : undefined} />
      </StatGrid>

      <div className="ui-split-2">
        <Card pad={false} title="SKUs that come back most" desc={`Highest return rate first. SKUs with fewer than ${d.min_ended} finished items come last.`}>
          <Columns rows={shownSkus} rowKey={(s) => s.sku} empty={`No returns in ${label}.`} cols={[
            { label: "SKU", render: (s) => <ProductCell noImage sku={s.sku} name={s.title} /> },
            { label: "What happened", width: 220, render: (s) => <>
              <SplitBar parts={[{ label: "Kept", value: s.delivered, color: KEPT }, { label: "Customer", value: s.customer, color: KIND.customer.color }, { label: "Courier", value: s.returns - s.customer, color: KIND.courier.color }]} />
              <div className="ui-muted ui-small" style={{ marginTop: 4 }}>{s.delivered} kept, {s.customer} customer, {s.returns - s.customer} courier</div></> },
            { label: "Returned", num: true, strong: true, tone: (s) => (s.enough ? rateTone(s.return_rate) : undefined), render: (s) => (s.return_rate == null ? "—" : `${s.return_rate}%`) },
            { label: "Payments", num: true, tone: (s) => (s.returns_net < 0 ? "bad" : undefined), render: (s) => fmt(s.returns_net) },
          ]} />
          {skus.length > 10 && <div className="ui-foot"><Button size="sm" onClick={() => setShowAllSkus(!showAllSkus)}>{showAllSkus ? "Show the worst 10" : `Show all ${skus.length} SKUs`}</Button></div>}
        </Card>

        <Card title="Why they come back" desc="Flipkart's reason, and its detail.">
          {d.reasons.length === 0 ? <EmptyState compact icon="returns" title={`No returns in ${label}`} />
            : <BarList rows={d.reasons.slice(0, 12).map((r) => ({ key: r.reason, label: nice(r.reason), value: r.count, tone: r.reason === "Not given" ? "neutral" : undefined,
              sub: r.subs.map((x) => `${nice(x.sub)} ${x.count}`).join(", ") }))} />}
        </Card>
      </div>

      <Card pad={false} title="Returned items">
        <Toolbar inCard>
          <SearchInput value={q} onChange={setQ} placeholder="SKU, order, return id or tracking" aria-label="Search returns" />
          <FilterChips label="Who sent it back" value={kind} onChange={setKind} options={kinds} />
        </Toolbar>
        <Columns rows={rows} rowKey={(r) => r.order_item_id} empty="Nothing matches." maxHeight={680} cols={[
          { label: "Item", render: (r) => <><Code>{r.sku}</Code>{r.quantity > 1 ? ` × ${r.quantity}` : ""}<div><Code muted>{r.order_id}</Code></div></> },
          { label: "Sent back by", nowrap: true, render: (r) => { const k = KIND[r.kind] || KIND.unknown; return <Stack gap={4} style={{ alignItems: "flex-start" }}><Badge tone={k.tone}>{k.label}</Badge>{r.status === "RETURN_REQUESTED" && <StatusDot tone="warn">On the way back</StatusDot>}</Stack>; } },
          { label: "Reason", render: (r) => <>{r.reason ? nice(r.reason) : <span className="ui-faint">Not given</span>}{r.sub_reason && r.sub_reason !== r.reason && <div className="ui-muted ui-small">{nice(r.sub_reason)}</div>}</> },
          { label: "Ordered", nowrap: true, render: (r) => dayLabel(r.order_date) },
          { label: "Delivered", nowrap: true, render: (r) => (r.delivery_date ? dayLabel(r.delivery_date) : <span className="ui-faint">Never</span>) },
          { label: "Returned", nowrap: true, render: (r) => dayLabel(r.return_date) },
          { label: "Courier", nowrap: true, render: (r) => <>{r.courier || "—"}{r.tracking_id && <div><Code muted>{r.tracking_id}</Code></div>}</> },
          { label: "Payments", num: true, tone: (r) => (r.net < 0 ? "bad" : undefined), render: (r) => (r.net == null ? <span className="ui-faint">Not paid yet</span> : fmt(r.net)) },
        ]} />
        {d.listed < t.returns && <div className="ui-foot">The newest {num(d.listed)} of {num(t.returns)}. Pick a shorter period above to see the rest.</div>}
      </Card>
    </Stack>
  );
}
