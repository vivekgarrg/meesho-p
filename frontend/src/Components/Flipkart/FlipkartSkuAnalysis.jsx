import React, { useMemo, useState } from 'react';
import { Alert, Button, Card, Code, Count, EmptyState, ErrorState, PageSkeleton, Row, Stack, fmt } from "../../ui";
import { useBusiness } from '../../contexts/BusinessContext';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { AppBarChart } from '../Charts/AppBarChart';
import { MissingPriceSkuRow } from "./FlipkartSkuPayments";
import { FlipkartSkuReport } from './FlipkartSkuReport';
import { useFlipkartApi } from "./FlipkartShared";
import { ImpactCard, SkuViews } from "../shared/SkuReport";

/*
 * Flipkart SKU analysis — the same page as Meesho's: the net profit, the
 * delivered / returned breakdown, the views (All · In profit · In loss · Low
 * margin), SKU or Parent-SKU grouping with drill-down, the top-impact chart, and
 * the SKU table. It is built from Meesho's own panels (handed in as `parts` by
 * SKUProfitTab) so the two cannot drift apart; only the data differs.
 */

const THRESHOLD_DEFAULT = 50;

export function FlipkartSkuAnalysis({ parts }) {
  const { SKUDataTable, MetricsPanel, LowMarginPanel } = parts;
  const { activeBusiness } = useBusiness();
  const { label } = useDateFilter();
  const { data, loading, error, reload } = useFlipkartApi('/flipkart-sku-analysis/');

  const [view, setView] = useState('all');
  const [groupBy, setGroupBy] = useState('sku');
  const [drillParent, setDrillParent] = useState(null);
  const [selSku, setSelSku] = useState(null);
  const [marginThreshold, setMarginThreshold] = useState(THRESHOLD_DEFAULT);

  // Priced SKUs with settled orders are the analysis; the rest are listed in the
  // panel above it (as Meesho does) until they have a price or a payment.
  const allData = useMemo(() => {
    if (!data) return [];
    return data.skus
      .filter((r) => !r.missing_price && r.payment_items > 0)
      .map((r) => {
        const dq = Number(r.delivered_quantity || 0);
        const dp = Number(r.delivered_profit || 0);
        return {
          ...r,
          id: r.sku_id,
          parent: r.parent_id || null,
          parent_item_id: r.parent_id || null,
          cancelled_count: r.report_cancelled || 0,
          rto_count: 0,
          claim_count: 0,
          net_profit: Number(r.net_profit || 0),
          delivered_profit: dp,
          delivered_quantity: dq,
          avg_profit_per_piece: dq > 0 ? dp / dq : null,
        };
      })
      .sort((a, b) => b.net_profit - a.net_profit);
  }, [data]);

  // One row per parent (or per un-parented SKU as a group of one); numbers are
  // summed, the per-unit average is recomputed from the sums.
  const groupedData = useMemo(() => {
    const groups = {};
    for (const row of allData) {
      const key = row.parent_item_id || row.sku_id;
      const g = (groups[key] ||= { id: key, sku_id: key, parent_item_id: row.parent_item_id, is_group: true, child_count: 0 });
      g.child_count += 1;
      for (const [f, v] of Object.entries(row)) {
        if (typeof v === 'number' && f !== 'avg_profit_per_piece' && f !== 'one_unit_price') g[f] = (g[f] || 0) + v;
      }
    }
    return Object.values(groups)
      .map((g) => ({ ...g, avg_profit_per_piece: g.delivered_quantity > 0 ? g.delivered_profit / g.delivered_quantity : null }))
      .sort((a, b) => b.net_profit - a.net_profit);
  }, [allData]);

  // What the shared MetricsPanel reads: Meesho's /profit/ shape, filled from Flipkart's numbers.
  const profitSummary = useMemo(() => {
    if (!data) return null;
    const by = Object.fromEntries((data.status_breakdown || []).map((b) => [b.status, b]));
    const sum = (b) => ({ order_count: b?.count || 0, net_profit_loss: b?.net || 0 });
    return {
      order_summary: { delivered_summary: sum(by.Delivered), return_summary: sum(by.Returned) },
      order_count: data.totals.order_count,
      gross_revenue: data.totals.gross_payout,
      net_revenue: data.totals.net_profit,
      net_profit_loss: data.totals.net_profit,
    };
  }, [data]);

  if (loading && !data) return <PageSkeleton />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  if (!data.has_data) {
    return (
      <Card><EmptyState icon="cart" title={`No Flipkart SKUs for ${activeBusiness?.name || 'this business'} in ${label}`}>
        Upload the Flipkart Settlement Report and Orders report from Upload data, or pick a different period, to analyse SKUs.
      </EmptyState></Card>
    );
  }

  const activeData = groupBy === 'parent' ? groupedData : allData;
  const drillRows = drillParent ? allData.filter((s) => (s.parent_item_id || s.sku_id) === drillParent) : null;
  const profitRows = activeData.filter((s) => s.net_profit > 0);
  const lossRows = activeData.filter((s) => s.net_profit < 0).reverse();
  const lowMarginRows = activeData
    .filter((s) => s.avg_profit_per_piece !== null && s.avg_profit_per_piece < marginThreshold && (s.delivered_quantity || 0) > 0)
    .sort((a, b) => a.avg_profit_per_piece - b.avg_profit_per_piece);
  const viewData = view === 'profit' ? profitRows : view === 'loss' ? lossRows : view === 'low-margin' ? lowMarginRows : activeData;
  const chartData = [...activeData].sort((a, b) => Math.abs(b.net_profit) - Math.abs(a.net_profit)).slice(0, 12);

  const open = (row) => (groupBy === 'parent' ? setDrillParent(row.sku_id) : setSelSku(row));

  const VIEWS = [
    { id: "all", label: "All", count: activeData.length },
    { id: "profit", label: "In profit", count: profitRows.length, tone: "good" },
    { id: "loss", label: "In loss", count: lossRows.length, tone: "bad" },
    { id: "low-margin", label: "Low margin", count: lowMarginRows.length, tone: "warn" },
  ];
  const listTitle = { all: "All", profit: "In profit", loss: "In loss" }[view];

  // SKUs that can't be in the numbers yet, and why.
  const unpriced = data.missing_price_skus || [];
  const unsettled = data.skus.filter((r) => !r.missing_price && r.payment_items === 0);

  return (
    <Stack gap={16}>
      {unpriced.length > 0 && (
        <Alert tone="warn" title={`${unpriced.length} SKU${unpriced.length === 1 ? "" : "s"} left out of profit for want of a price${data.missing_price_count ? ` (${data.missing_price_count} orders)` : ""}`}>
          Add a price, or link the SKU to a parent to use that parent's. The figures here change straight away.
          <Row style={{ marginTop: 10 }}>{unpriced.map((sku) => <MissingPriceSkuRow key={sku} sku={sku} onSaved={reload} />)}</Row>
        </Alert>
      )}
      {unsettled.length > 0 && (
        <p className="ui-muted" style={{ fontSize: 13 }}>
          {unsettled.length} SKU{unsettled.length === 1 ? " has" : "s have"} orders that haven't been paid yet, so {unsettled.length === 1 ? "it isn't" : "they aren't"} counted here: {unsettled.slice(0, 6).map((r) => r.sku_id).join(", ")}{unsettled.length > 6 ? "…" : ""}
        </p>
      )}

      {allData.length === 0 ? (
        <Card><EmptyState icon="chart" title={`No priced, settled orders for ${label}`}>Add prices above, or pick All time or another month at the top.</EmptyState></Card>
      ) : (
        <>
          <MetricsPanel data={allData} filterLabel={label} profitSummary={profitSummary} flipkart />

          {!drillParent && chartData.length > 0 && (
            <ImpactCard count={chartData.length} parent={groupBy === "parent"}>
              <AppBarChart
                dataset={chartData}
                indexKey="sku_id"
                series={[{ dataKey: 'net_profit', label: 'Net P&L' }]}
                diverging
                valueFormatter={fmt}
                height={230}
                onBarClick={(key, bar) => {
                  const row = bar?.data ?? activeData.find((s) => s.sku_id === key);
                  if (row) open(row);
                }}
 />
            </ImpactCard>
          )}

          <SkuViews views={VIEWS} view={view} onView={setView} groupBy={groupBy} groups={groupedData.length}
            onGroupBy={(g) => { setGroupBy(g); setDrillParent(null); setView("all"); }} />

          {!drillParent && view === 'low-margin' && (
            <LowMarginPanel rows={lowMarginRows} threshold={marginThreshold} setThreshold={setMarginThreshold} onRowClick={open} />
          )}

          {drillParent && (
            <Card pad={false} title={<>{drillRows.length} SKU{drillRows.length === 1 ? "" : "s"} under <Code>{drillParent}</Code></>} desc="Click a row to open its full report."
              actions={<Button size="sm" variant="quiet" icon="back" onClick={() => setDrillParent(null)}>All parents</Button>}>
              <SKUDataTable data={drillRows} onRowClick={setSelSku} />
            </Card>
          )}

          {!drillParent && view !== "low-margin" && (
            <Card pad={false} title={<>{listTitle} <Count>{viewData.length}</Count></>}
              desc={groupBy === "parent" ? "Click a row to see that parent's SKUs." : "Click a row to open its full report."}>
              <SKUDataTable data={viewData} mode={groupBy} onRowClick={open} />
            </Card>
          )}
        </>
      )}

      {/* One SKU: the full report — the same window Meesho opens */}
      {selSku && <FlipkartSkuReport sku={selSku} onClose={() => setSelSku(null)} />}
    </Stack>
  );
}
