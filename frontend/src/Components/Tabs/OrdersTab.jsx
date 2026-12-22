import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Badge, BarList, Button, C, Card, Code, FilterChips, Grid, Icon, Meter, OrderStatus, Row, SearchInput, Segmented, Select, Stack, Stat,
  StatGrid, Toolbar, Tooltip, dayLabel, fmt, num, words,
} from "../../ui";
import { API } from "../../lib/apiBase";
// Seller Hub as it is now — loaded only when its tab opens.
const FlipkartLive = (name) => React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m[name] })));
import { withPlatformSplit } from "../shared/Platform";
import { FlipkartOrdersPanel } from '../Flipkart/FlipkartOrdersPanel';
import { useSearchParams } from "react-router-dom";


import { DataGrid } from "../../ui/DataGrid";
import { AppBarChart } from "../Charts/AppBarChart";

import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";
// Loaded only when its tab is opened: it brings every Meesho section with it.
const MeeshoHubTab = React.lazy(() => import("./MeeshoHubTab").then((m) => ({ default: m.MeeshoHubTab })));
import { BreachedOrdersTab } from "./BreachedOrdersTab";
import { PAGE_SIZE } from "../../lib/helper";
import { useDateFilter } from "../../contexts/DateFilterContext";

const pct = (n, t) => (t > 0 ? ((n / t) * 100).toFixed(1) : "0.0");
const STATUS_NAMES = { RTO_COMPLETE: "RTO", DOOR_STEP_EXCHANGED: "Exchanged" };
const statusName = (s) => STATUS_NAMES[s] || words(s);
const NONE = <span className="ui-faint">—</span>;

// `dupeCounts` maps sub_order_no → how many rows on the current page share it, so an
// order with more than one row (Shipped, then Delivered) says so instead of looking
// like a plain duplicate.
function buildColumns(dupeCounts) {
  return [
    {
      field: "sub_order_no", headerName: "Order", width: 190,
      renderCell: ({ value }) => {
        const count = dupeCounts[value] || 1;
        return (
          <Row gap={6} wrap={false}>
            <Code>{value}</Code>
            {count > 1 && (
              <Tooltip title={`This order has ${count} rows on this page (Shipped, then Delivered): each is a status it passed through, not a duplicate.`}>
                <span><Badge tone="warn">{`${count}×`}</Badge></span>
              </Tooltip>
            )}
          </Row>
        );
      },
    },
    { field: "order_date", headerName: "Date", width: 110, renderCell: ({ value }) => dayLabel(value) },
    {
      field: "reason_for_credit_entry", headerName: "Status", width: 150,
      // The order's current status; the earlier ones (Pending → Ready to ship → …) on hover.
      renderCell: ({ value, row }) => {
        const chip = <OrderStatus status={value} label={statusName(value)} />;
        return row.history?.length
          ? <Tooltip title={`Before: ${row.history.map(statusName).join(", then ")}`}><span className="ui-row" style={{ gap: 4 }}>{chip}<Icon name="history" size={15} style={{ color: C.faint }} /></span></Tooltip>
          : chip;
      },
    },
    { field: "sku", headerName: "SKU", width: 165, renderCell: ({ value }) => (value ? <Code>{value}</Code> : NONE) },
    {
      field: "product_name", headerName: "Product", flex: 1, minWidth: 200,
      renderCell: ({ value }) => <Tooltip title={value || ""}><span className="ui-ellipsis">{value || "—"}</span></Tooltip>,
    },
    { field: "quantity", headerName: "Qty", width: 56, type: "number", valueFormatter: (v) => v ?? 1 },
    { field: "size", headerName: "Size", width: 80, renderCell: ({ value }) => value || NONE },
    { field: "customer_state", headerName: "State", width: 115, renderCell: ({ value }) => value || NONE },
    {
      field: "supplier_discounted_price", headerName: "Sold for", width: 120, type: "number",
      renderCell: ({ value, row }) => <span className="ui-num ui-twoline"><b>{fmt(value)}</b>{row.supplier_listed_price != null && <small>Listed {fmt(row.supplier_listed_price)}</small>}</span>,
    },
  ];
}

// ── Main Tab ──────────────────────────────────────────────────────────────────
function MeeshoOrdersTab() {
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") || "all";
  const { range: dateRange, label: periodLabel } = useDateFilter();

  const setView = v => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (v === "all") next.delete("view");
      else next.set("view", v);
      return next;
    }, { replace: true });
  };

  // ── State ────────────────────────────────────────────────────────────────────
  const [statusFilter, setStatusFilter] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [search, setSearch] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [analytics, setAnalytics] = useState(null);
  const [listLoading, setListLoading] = useState(true);

  // How many lifecycle rows each sub_order_no has on the current page — an order
  // that was uploaded once as SHIPPED and again later as DELIVERED shows up twice
  // by design (see Order.update_or_create key in upload_orders_csv); this flags it
  // clearly instead of it reading as an accidental duplicate.
  const dupeCounts = useMemo(() => {
    const counts = {};
    for (const r of rows) counts[r.sub_order_no] = (counts[r.sub_order_no] || 0) + 1;
    return counts;
  }, [rows]);
  const columns = useMemo(() => buildColumns(dupeCounts), [dupeCounts]);

  const resetPage = () => setPage(1);

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => { setSearchQ(search); resetPage(); }, 380);
    return () => clearTimeout(t);
  }, [search]); // eslint-disable-line

  // ── Loaders ──────────────────────────────────────────────────────────────────
  const loadAnalytics = useCallback(async () => {
    const p = new URLSearchParams({
      ...(dateRange.date_from && { date_from: dateRange.date_from }),
      ...(dateRange.date_to && { date_to: dateRange.date_to }),
      ...(statusFilter && { status: statusFilter }),
    });
    const r = await fetch(`${API}/full-orders/analytics/?${p}`);
    if (!r.ok) return;
    const d = await r.json();
    setAnalytics(d);
  }, [JSON.stringify(dateRange), statusFilter]); // eslint-disable-line

  const loadList = useCallback(async () => {
    setListLoading(true);
    const p = new URLSearchParams({
      page, page_size: PAGE_SIZE,
      ...(dateRange.date_from && { date_from: dateRange.date_from }),
      ...(dateRange.date_to && { date_to: dateRange.date_to }),
      ...(statusFilter && { status: statusFilter }),
      ...(stateFilter && { state: stateFilter }),
      ...(searchQ && { search: searchQ }),
    });
    const r = await fetch(`${API}/full-orders/?${p}`);
    if (r.ok) { const d = await r.json(); setRows(d.results); setTotal(d.total); }
    setListLoading(false);
  }, [page, JSON.stringify(dateRange), statusFilter, stateFilter, searchQ]); // eslint-disable-line

  useEffect(() => { if (view === "all") loadList(); }, [loadList, view]);
  useEffect(() => { if (view === "all") loadAnalytics(); }, [loadAnalytics, view]);
  useEffect(() => { resetPage(); }, [JSON.stringify(dateRange)]); // eslint-disable-line

  // ── Derived ──────────────────────────────────────────────────────────────────
  const getCount = s => analytics?.by_status?.find(x => x.reason_for_credit_entry === s)?.count ?? 0;
  const totalOrders = analytics?.total ?? 0;
  const delCount = getCount("DELIVERED");
  const rtoCount = getCount("RTO_COMPLETE");
  const canCount = getCount("CANCELLED");
  const rate = Number(pct(delCount, totalOrders));
  const settledYet = delCount + rtoCount > 0;

  const topStates = analytics?.by_state?.slice(0, 6) || [];
  const topSkus = analytics?.by_sku?.slice(0, 10) || [];
  const dailyData = (analytics?.daily || []).map((d) => ({ day: d.order_date, count: d.count }));
  const hasFilters = !!(statusFilter || stateFilter || searchQ);

  const clearAll = () => { setStatusFilter(""); setStateFilter(""); setSearch(""); setSearchQ(""); resetPage(); };
  const pickStatus = (v) => { setStatusFilter(v); resetPage(); };
  const pickState = (v) => { setStateFilter(v); resetPage(); };

  const viewSwitch = (
    <Segmented label="Show" value={view} onChange={setView} options={[{ value: "all", label: "Every order" }, { value: "breached", label: "Not picked up in time" }]} />
  );

  if (view === "breached") return <Stack>{viewSwitch}<BreachedOrdersTab /></Stack>;

  const outcome = (key, label, n, tone) => (
    <Stat label={label} value={num(n)} sub={`${pct(n, totalOrders)}% of orders`} tone={tone} active={statusFilter === key} onClick={() => pickStatus(statusFilter === key ? "" : key)} />
  );
  return (
    <Stack>
      {viewSwitch}

      <StatGrid>
        <Stat label="Orders" value={num(totalOrders)} sub={periodLabel} loading={!analytics} />
        {outcome("DELIVERED", "Delivered", delCount)}
        {outcome("RTO_COMPLETE", "RTO", rtoCount)}
        {outcome("CANCELLED", "Cancelled", canCount)}
        <Stat label="Delivery rate" value={`${rate}%`} tone={!settledYet ? undefined : rate >= 70 ? "good" : rate >= 45 ? "warn" : "bad"}
          sub={!settledYet ? "Nothing delivered or back yet" : rate >= 70 ? "Healthy" : rate >= 45 ? "Could be better" : "A lot is coming back"}>
          <Meter value={rate} tone={!settledYet ? "neutral" : rate >= 70 ? "good" : rate >= 45 ? "warn" : "bad"} height={4} label="Delivery rate" style={{ marginTop: 8 }} />
        </Stat>
      </StatGrid>

      {dailyData.length > 0 && (
        <Card title="Orders by day" desc={`${dailyData.length} days with orders`}>
          <AppBarChart dataset={dailyData} indexKey="day" series={[{ dataKey: "count", label: "Orders", color: C.info }]} valueFormatter={num} maxTicks={16} height={210} />
        </Card>
      )}

      {(topStates.length > 0 || topSkus.length > 0) && (
        <Grid min={380}>
          {topSkus.length > 0 && (
            <Card title="Most ordered SKUs" desc={`The top ${topSkus.length} by orders`}>
              <BarList rows={topSkus.map((s, i) => ({ key: `${s.sku}${i}`, label: s.sku || "No SKU", value: s.count, tooltip: `${s.sku || "No SKU"}: ${num(s.count)} orders, ${num(s.total_qty ?? s.count)} pieces` }))} />
            </Card>
          )}
          {topStates.length > 0 && (
            <Card title="Where they go" desc="Click a state to see only its orders">
              <BarList rows={topStates.map((s) => ({ label: s.customer_state || "Unknown", value: s.count, tone: stateFilter === s.customer_state ? "brand" : "info", state: s.customer_state }))}
                onRow={(r) => pickState(stateFilter === r.state ? "" : r.state)} />
            </Card>
          )}
        </Grid>
      )}

      <Card pad={false}>
        <Toolbar inCard>
          <SearchInput value={search} onChange={setSearch} placeholder="Order, product or SKU" />
          <FilterChips value={statusFilter} onChange={pickStatus} options={[
            { value: "", label: "All" }, { value: "DELIVERED", label: "Delivered" }, { value: "RTO_COMPLETE", label: "RTO" }, { value: "CANCELLED", label: "Cancelled" },
          ]} />
          {topStates.length > 0 && (
            <Select value={stateFilter} onChange={(e) => pickState(e.target.value)} aria-label="State" style={{ width: "auto" }}>
              <option value="">Every state</option>
              {topStates.map((s) => <option key={s.customer_state} value={s.customer_state}>{s.customer_state || "Unknown"} ({num(s.count)})</option>)}
            </Select>
          )}
          {hasFilters && <Button size="sm" variant="quiet" icon="close" onClick={clearAll}>Clear filters</Button>}
          <span className="ui-muted" style={{ marginLeft: "auto", fontSize: 13 }}>{num(total)} order{total === 1 ? "" : "s"}</span>
        </Toolbar>
        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={(r) => r.id ?? r.sub_order_no}
          rowCount={total}
          paginationMode="server"
          paginationModel={{ page: page - 1, pageSize: PAGE_SIZE }}
          onPaginationModelChange={({ page: p }) => setPage(p + 1)}
          pageSizeOptions={[PAGE_SIZE]}
          autoHeight
          loading={listLoading}
          localeText={{ noRowsLabel: hasFilters ? "No order matches these filters" : "No orders yet. Upload the Orders file to see them here" }}
 />
      </Card>
    </Stack>
  );
}

// Meesho by default; the Flipkart view sits beside it under ?platform=flipkart.
// What's on the Meesho panel right now — to accept, ready to ship, shipped,
// cancelled, with its actions (?status=<slug>).
function LiveMeeshoOrders() {
  const [params] = useSearchParams();
  return <MeeshoHubTab forceSection="orders" forceStatus={params.get("status") || "pending"} />;
}

// Meesho's orders in one page: live on the panel (the default — the day's work),
// and every order ever uploaded with its outcome. Each shows to whoever may see it.
function MeeshoOrdersHub() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage tabs={[
      { key: "live", label: "Live on Meesho", icon: "inventory", Component: LiveMeeshoOrders, hidden: !isPathVisible("/meesho-orders") },
      { key: "history", label: "All orders", icon: "list", Component: MeeshoOrdersTab, hidden: !isPathVisible("/orders") },
    ]} />
  );
}

// Flipkart's orders, as Meesho's: live on Seller Hub (to accept, to print, to dispatch — with the actions), the default,
// and every order read or uploaded with its outcome.
const FlipkartLiveOrders = FlipkartLive("FlipkartLiveOrders");
function FlipkartOrdersHub() {
  const { isPathVisible } = useAccess();
  return (
    <TabbedPage tabs={[
      { key: "live", label: "Live on Flipkart", icon: "inventory", Component: FlipkartLiveOrders, hidden: !isPathVisible("/flipkart-seller") },
      { key: "history", label: "All orders", icon: "list", Component: FlipkartOrdersPanel },
    ]} />
  );
}

export const OrdersTab = withPlatformSplit(MeeshoOrdersHub, FlipkartOrdersHub, {
  title: "Orders",
  desc: "What to accept, print and send out now, and every order so far, with how it ended.",
});
