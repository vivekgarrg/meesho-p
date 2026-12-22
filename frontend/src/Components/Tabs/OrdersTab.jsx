import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, C, Chip, Code, MONO, Meter, R, Row, SearchInput, Spinner, Stack, Tooltip, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
// Seller Hub as it is now — loaded only when its tab opens.
const FlipkartLive = (name) => React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m[name] })));
import { withPlatformSplit } from "../shared/Platform";
import { FlipkartOrdersPanel } from '../Flipkart/FlipkartOrdersPanel';
import { useSearchParams } from "react-router-dom";

import Box from "@mui/material/Box";
import Select from "@mui/material/Select";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";


import { DataGrid } from "@mui/x-data-grid";
import { AppBarChart } from "../Charts/AppBarChart";

import { TabbedPage } from "../shared/TabbedPage";
import { useAccess } from "../../contexts/AccessContext";
// Loaded only when its tab is opened: it brings every Meesho section with it.
const MeeshoHubTab = React.lazy(() => import("./MeeshoHubTab").then((m) => ({ default: m.MeeshoHubTab })));
import { BreachedOrdersTab } from "./BreachedOrdersTab";
import { PAGE_SIZE } from "../../lib/helper";
import SkuWiseChart from "../Charts/SkuWiseChart";
import { useDateFilter } from "../../contexts/DateFilterContext";

// ── Constants ─────────────────────────────────────────────────────────────────
const STATUS = {
  DELIVERED: { label: "Delivered", icon: "checkCircle", color: C.good, bg: C.goodSoft, border: C.goodLine },
  RTO_COMPLETE: { label: "RTO", icon: "refresh", color: C.bad, bg: C.badSoft, border: C.badLine },
  CANCELLED: { label: "Cancelled", icon: "close", color: C.faint, bg: C.subtle, border: C.line },
};

// ── Helpers ───────────────────────────────────────────────────────────────────
const pct = (n, t) => (t > 0 ? ((n / t) * 100).toFixed(1) : "0.0");
const card = { bgcolor: C.surface, border: `1px solid ${C.line}`, borderRadius: 3 };

function fmtDate(v) {
  if (!v) return "—";
  const [y, m, d] = v.split("-");
  return `${d}/${m}/${y?.slice(2)}`;
}

// ── DataGrid columns ──────────────────────────────────────────────────────────
// `dupeCounts` maps sub_order_no → how many rows on the current page share it,
// so an order with more than one lifecycle row (e.g. SHIPPED then DELIVERED)
// gets a visible "stage" badge instead of looking like a plain duplicate.
function buildColumns(dupeCounts) {
  return [
  {
    field: "sub_order_no", headerName: "Order No", width: 168,
    renderCell: ({ value, row }) => {
      const count = dupeCounts[value] || 1;
      return (
        <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
          <div style={{ fontFamily: MONO, fontSize: 11, fontWeight: 600, color: C.info, background: C.infoSoft, paddingInline: 8, paddingBlock: 2.4, borderRadius: R.md, border: `1px solid ${C.infoLine}` }}>
            {value}
          </div>
          {count > 1 && (
            <Tooltip title={`This order has ${count} lifecycle rows on this page (e.g. Shipped → Delivered) — not a duplicate, each row is a status the order passed through.`}>
              <Badge tone="warn">{`${count}×`}</Badge>
            </Tooltip>
          )}
        </div>
      );
    },
  },
  {
    field: "order_date", headerName: "Date", width: 90,
    renderCell: ({ value }) => (
      <div style={{ fontSize: 12, color: C.muted, fontFamily: MONO }}>{fmtDate(value)}</div>
    ),
  },
  {
    field: "reason_for_credit_entry", headerName: "Status", width: 128,
    // The order's current status; earlier ones (Pending → Ready to ship → …) on hover.
    renderCell: ({ value, row }) => {
      const s = STATUS[value] || {};
      const chip = (
        <Badge>{`${s.icon || ""} ${s.label || value || "—"}${row.history?.length ? " ↺" : ""}`}</Badge>
      );
      return row.history?.length
        ? <Tooltip title={row.history.map((h) => STATUS[h]?.label || h).join(" → ")}><span>{chip}</span></Tooltip>
        : chip;
    },
  },
  {
    field: "sku", headerName: "SKU", width: 145,
    renderCell: ({ value }) => value
      ? <Code>{value}</Code>
      : <div style={{ color: C.lineStrong, fontSize: 12 }}>—</div>,
  },
  {
    field: "product_name", headerName: "Product", flex: 1, minWidth: 180,
    renderCell: ({ value }) => (
      <Tooltip title={value || ""}>
        <div style={{ fontSize: 12, color: C.ink2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {value || "—"}
        </div>
      </Tooltip>
    ),
  },
  {
    field: "quantity", headerName: "Qty", width: 58, type: "number",
    renderCell: ({ value }) => (
      <div style={{ width: 26, height: 26, borderRadius: "50%", background: C.sunken, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: MONO, fontWeight: 600, fontSize: 12, color: C.ink2 }}>
        {value ?? 1}
      </div>
    ),
  },
  {
    field: "size", headerName: "Size", width: 65,
    renderCell: ({ value }) => <div style={{ fontSize: 12, color: C.muted }}>{value || "—"}</div>,
  },
  {
    field: "customer_state", headerName: "State", width: 115,
    renderCell: ({ value }) => <div style={{ fontSize: 12, color: C.ink2 }}>{value || "—"}</div>,
  },
  {
    field: "supplier_listed_price", headerName: "MRP ₹", width: 90, type: "number",
    renderCell: ({ value }) => <div style={{ fontFamily: MONO, fontSize: 12, color: C.faint }}>{value != null ? fmt(value) : "—"}</div>,
  },
  {
    field: "supplier_discounted_price", headerName: "Sell ₹", width: 88, type: "number",
    renderCell: ({ value }) => <div style={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink }}>{value != null ? fmt(value) : "—"}</div>,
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
  const drNum = Number(pct(delCount, totalOrders));
  const drColor = drNum >= 70 ? C.good : drNum >= 45 ? C.warn : C.bad;

  const topStates = analytics?.by_state?.slice(0, 6) || [];
  const topSkus = analytics?.by_sku?.slice(0, 10) || [];
  const dailyData = (analytics?.daily || []).map(d => ({ label: fmtDate(d.order_date), count: d.count }));
  const hasFilters = !!(statusFilter || stateFilter || searchQ);

  const clearAll = () => {
    setStatusFilter(""); setStateFilter(""); setSearch(""); setSearchQ(""); resetPage();
  };

  // ── View toggle ──────────────────────────────────────────────────────────────
  const ViewToggle = (
    <ToggleButtonGroup value={view} exclusive onChange={(_, v) => v && setView(v)} size="small"
      sx={{ "& .MuiToggleButton-root": { textTransform: "none", fontWeight: 500, fontSize: 12, px: 2, borderRadius: "8px !important" } }}>
      <ToggleButton value="all">All Orders</ToggleButton>
      <ToggleButton value="breached" sx={{ color: view === "breached" ? "warning.main" : undefined }}>
        Breached
      </ToggleButton>
    </ToggleButtonGroup>
  );


  if (view === "breached") {
    return (
      <Stack gap={20}>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>{ViewToggle}</div>
        <BreachedOrdersTab />
      </Stack>
    );
  }

  return (
    <Stack gap={16}>

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <Row gap={8} style={{ justifyContent: "space-between" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
            <div style={{ fontSize: 20, fontWeight: 700, color: C.ink }}>Orders</div>
            {totalOrders > 0 && (
              <Badge>{totalOrders?.toLocaleString("en-IN")}</Badge>
            )}
            {listLoading && <Spinner size={13} />}
          </div>
          <div style={{ fontSize: 12, color: C.faint }}>
            {periodLabel} · order lifecycle
          </div>
        </div>
        {ViewToggle}
      </Row>

      {/* ── Controls card ────────────────────────────────────────────────────── */}
      <div style={{ ...card, overflow: "hidden" }}>

        {/* Filter row */}
        <Row gap={12} style={{ paddingInline: 20, paddingBlock: 12 }}>

          {/* Search */}
          <SearchInput value={search} onChange={setSearch} placeholder="Search order, product, SKU…" style={{ width: 230 }} />

          {/* Status chips */}
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {[
              { value: "", label: "All", color: C.ink2, bg: C.ink },
              { value: "DELIVERED", label: "Delivered", color: C.good, bg: C.good },
              { value: "RTO_COMPLETE", label: "RTO", color: C.bad, bg: C.bad },
              { value: "CANCELLED", label: "Cancelled", color: C.muted, bg: C.ink2 },
            ].map(opt => {
              const active = statusFilter === opt.value;
              return (
                <Chip key={opt.value} active={active} onClick={() => { setStatusFilter(active ? "" : opt.value); resetPage(); }}>{opt.label}</Chip>
              );
            })}
          </div>

          {/* State picker */}
          {topStates.length > 0 && (
            <Select size="small" value={stateFilter} displayEmpty
              onChange={e => { setStateFilter(e.target.value); resetPage(); }}
              sx={{ minWidth: 148, fontSize: 12, color: stateFilter ? C.ink : C.faint }}
              renderValue={v => v || "All States"}
 >
              <option value=""><em style={{ fontSize: 12 }}>All States</em></option>
              {topStates.map(s => (
                <option key={s.customer_state} value={s.customer_state}>
                  {s.customer_state || "Unknown"}
                  <span style={{ fontSize: 11, color: C.faint, marginLeft: 16 }}>{s.count}</span>
                </option>
              ))}
            </Select>
          )}

          {/* Clear all */}
          {hasFilters && (
            <Chip onRemove={clearAll} onClick={clearAll} style={{ marginLeft: "auto" }}>Clear</Chip>
          )}
        </Row>
      </div>

      {/* ── Metric band ──────────────────────────────────────────────────────── */}
      <Box sx={{ ...card, p: 0, display: "flex", flexWrap: { xs: "wrap", md: "nowrap" }, overflow: "hidden" }}>
        {[
          { label: "Total", value: totalOrders, icon: "inventory", color: C.info, sub: periodLabel, clickKey: null },
          { label: "Delivered", value: delCount, icon: "checkCircle", color: C.good, sub: `${pct(delCount, totalOrders)}% of total`, clickKey: "DELIVERED" },
          { label: "RTO", value: rtoCount, icon: "refresh", color: C.bad, sub: `${pct(rtoCount, totalOrders)}% RTO rate`, clickKey: "RTO_COMPLETE" },
          { label: "Cancelled", value: canCount, icon: "close", color: C.muted, sub: `${pct(canCount, totalOrders)}% cancelled`, clickKey: "CANCELLED" },
        ].map((m, i) => {
          const active = m.clickKey && statusFilter === m.clickKey;
          return (
            <Box key={m.label}
              onClick={() => m.clickKey && (setStatusFilter(active ? "" : m.clickKey), resetPage())}
              sx={{
                flex: { xs: "1 1 33%", md: 1 }, minWidth: { xs: 104, md: 0 }, p: { xs: "14px 12px", md: "18px 20px" },
                borderRight: i < 3 ? `1px solid ${C.sunken}` : "none",
                cursor: m.clickKey ? "pointer" : "default",
                bgcolor: active ? m.color : C.surface,
                "&:hover": m.clickKey ? { bgcolor: active ? m.color : `${m.color}0D` } : {},
              }}
 >
              <div style={{ fontSize: 11, fontWeight: 600, color: active ? "rgba(255,255,255,0.75)" : C.faint, marginBottom: 4 }}>
                {m.icon} {m.label}
              </div>
              <div style={{ fontSize: 24, fontWeight: 700, fontFamily: MONO, lineHeight: 1, color: active ? C.onBrand : m.color }}>
                {typeof m.value === "number" ? m.value?.toLocaleString("en-IN") : m.value}
              </div>
              <div style={{ fontSize: 11, color: active ? "rgba(255,255,255,0.65)" : C.faint, marginTop: 4 }}>
                {m.sub}
              </div>
            </Box>
          );
        })}

        {/* Delivery rate — visual panel */}
        <Box sx={{ flex: { xs: "1 1 100%", md: 1 }, p: { xs: "14px 12px", md: "18px 20px" }, borderLeft: { md: `1px solid ${C.sunken}` }, borderTop: { xs: `1px solid ${C.sunken}`, md: "none" }, display: "flex", flexDirection: "column", justifyContent: "center" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 8 }}>
            <div style={{ fontSize: 11, fontWeight: 600, color: C.faint }}>
              Delivery Rate
            </div>
            <div style={{ fontSize: 24, fontWeight: 700, fontFamily: MONO, color: drColor }}>
              {drNum}%
            </div>
          </div>
          <Meter value={Math.min(drNum, 100)} />
          <div style={{ fontSize: 11, color: C.faint, marginTop: 6 }}>
            {drNum >= 70 ? "🟢 Healthy" : drNum >= 45 ? "🟡 Moderate" : "🔴 High RTO risk"}
          </div>
        </Box>
      </Box>

      {/* ── Analytics: daily chart full-width ───────────────────────────────── */}
      {analytics && dailyData.length > 0 && (
        <div style={{ ...card, padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>Daily Order Volume</div>
            <div style={{ fontSize: 11, color: C.faint }}>{dailyData.length} active days · {periodLabel}</div>
          </div>
          <AppBarChart
            dataset={dailyData}
            indexKey="label"
            series={[{ dataKey: "count", label: "Orders", color: C.brand }]}
            valueFormatter={(v) => v?.toLocaleString("en-IN")}
            maxTicks={20}
            height={200}
 />
        </div>
      )}

      {/* ── Analytics: states + SKU breakdown ───────────────────────────────── */}
      {analytics && (
        <div style={{ display: "flex", gap: 16, alignItems: "stretch" }}>

          {/* Top states */}
          {topStates.length > 0 && (
            <div style={{ ...card, flex: "1 1 0", padding: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.ink, marginBottom: 12 }}>Top States</div>
              <Stack gap={8}>
                {topStates.map(s => {
                  const p = Number(pct(s.count, totalOrders));
                  const active = stateFilter === s.customer_state;
                  return (
                    <div key={s.customer_state} onClick={() => { setStateFilter(active ? "" : s.customer_state); resetPage(); }} style={{ cursor: "pointer", paddingInline: 8, paddingBlock: 6, borderRadius: R.lg, background: active ? `${C.brand}0D` : "transparent" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <div style={{ fontSize: 12, fontWeight: active ? 600 : 500, color: active ? C.brand : C.ink2 }}>
                          {s.customer_state || "Unknown"}
                        </div>
                        <div style={{ fontSize: 11, fontFamily: MONO, fontWeight: 600, color: C.muted }}>
                          {s.count?.toLocaleString()} · {p}%
                        </div>
                      </div>
                      <Meter value={p} tone={active ? "brand" : "neutral"} />
                    </div>
                  );
                })}
              </Stack>
            </div>
          )}

          {/* SKU-wise order breakdown */}
          {topSkus.length > 0 && (
            <div style={{ ...card, flex: "2 1 0", padding: 20 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: C.ink }}>SKU-wise Orders</div>
                <div style={{ fontSize: 11, color: C.faint }}>top {topSkus.length} SKUs</div>
              </div>
              <SkuWiseChart topSkus={topSkus} />

            </div>
          )}
        </div>
      )}

      {/* ── DataGrid ─────────────────────────────────────────────────────────── */}
      <div style={{ ...card, overflow: "hidden" }}>
        <div style={{ paddingInline: 20, paddingBlock: 12, borderBottom: `1px solid ${C.sunken}`, display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.ink }}>
            {hasFilters ? "Filtered Results" : "All Orders"}
          </div>
          <Badge>{total?.toLocaleString("en-IN")}</Badge>
          {hasFilters && (
            <div style={{ fontSize: 11, color: C.warn, fontWeight: 500 }}>· filtered</div>
          )}
        </div>

        <DataGrid
          rows={rows}
          columns={columns}
          getRowId={r => r.id ?? r.sub_order_no}
          rowCount={total}
          paginationMode="server"
          paginationModel={{ page: page - 1, pageSize: PAGE_SIZE }}
          onPaginationModelChange={({ page: p }) => setPage(p + 1)}
          pageSizeOptions={[PAGE_SIZE]}
          rowHeight={48}
          disableRowSelectionOnClick
          autoHeight
          loading={listLoading}
          getRowClassName={({ row }) => {
            if (row.reason_for_credit_entry === "DELIVERED") return "row-del";
            if (row.reason_for_credit_entry === "RTO_COMPLETE") return "row-rto";
            return "row-can";
          }}
          sx={{
            border: "none",
            "& .MuiDataGrid-columnHeaders": {
              bgcolor: C.subtle, borderBottom: `1px solid ${C.line}`,
              "& .MuiDataGrid-columnHeaderTitle": { fontSize: 11, fontWeight: 600, color: C.muted },
            },
            "& .MuiDataGrid-cell": { borderBottom: `1px solid ${C.sunken}`, alignItems: "center" },
            "& .MuiDataGrid-footerContainer": { borderTop: `1px solid ${C.sunken}` },
            "& .row-del": { "&:hover": { bgcolor: "#F0FDF4 !important" } },
            "& .row-rto": { "&:hover": { bgcolor: "#FFF1F2 !important" } },
            "& .row-can": { "&:hover": { bgcolor: `${C.subtle} !important` } },
          }}
          localeText={{ noRowsLabel: "No orders — upload Orders CSV or change filters" }}
 />
      </div>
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
  desc: "What to accept, print and send out now — and every order so far, with how it ended.",
});
