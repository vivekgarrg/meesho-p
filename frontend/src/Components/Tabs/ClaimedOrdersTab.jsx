import React, { useState, useEffect, useCallback } from "react";
import { Badge, C, Icon, Loading, MONO, R, Stat, StatGrid, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { Box, Chip, Collapse, Paper, Table, TableBody, TableCell, TableHead, TableRow, Typography, Button } from "@mui/material";
import { FilterBar, fmtMonth, monthToRange } from "../shared/FilterBar";

// ── Status badge ──────────────────────────────────────────────────────────────
const STATUS_COLORS = {
  RETURN:       { bg: C.badSoft, fg: C.bad },
  RTO:          { bg: C.warnLine, fg: C.warn },
  RTO_COMPLETE: { bg: C.warnLine, fg: C.warn },
  DELIVERED:    { bg: C.goodLine, fg: C.good },
  EXCHANGE:     { bg: C.infoSoft, fg: C.info },
  CLAIM:        { bg: C.brandSoft, fg: C.brand },
  CANCELLED:    { bg: C.sunken, fg: C.muted },
};

function StatusBadge({ status }) {
  const key = (status || "").toUpperCase();
  const { bg = "#F3F4F6", fg = "#6B7280" } = STATUS_COLORS[key] || {};
  return (
    <span style={{ background: bg, color: fg, fontWeight: 600, fontSize: 11, padding: "2px 8px", borderRadius: R.md, whiteSpace: "nowrap" }}>
      {status || "ADJ"}
    </span>
  );
}

// ── Summary card ──────────────────────────────────────────────────────────────
// ── Sub payment row (expanded) ─────────────────────────────────────────────────
function SubRow({ row, idx }) {
  const bg = idx % 2 === 0 ? C.subtle : C.subtle;
  const settlement = Number(row.final_settlement_amount || 0);
  return (
    <TableRow sx={{ background: bg }}>
      <TableCell sx={{ width: 40 }} />
      <TableCell sx={{ fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
        {row.payment_date || (row.order_date || "").slice(0, 10)}
      </TableCell>
      <TableCell><StatusBadge status={row.live_order_status || "ADJ"} /></TableCell>
      <TableCell align="right" sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: settlement < 0 ? C.bad : settlement > 0 ? C.good : C.faint }}>
        {fmt(settlement)}
      </TableCell>
      <TableCell align="right" sx={{ fontFamily: MONO, fontSize: 12, color: Number(row.claims || 0) > 0 ? C.warn : C.lineStrong, fontWeight: Number(row.claims || 0) > 0 ? 600 : 400 }}>
        {Number(row.claims || 0) > 0 ? fmt(row.claims) : "—"}
      </TableCell>
      <TableCell
        sx={{ fontSize: 11, color: C.faint, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        title={row.claims_reason || row.compensation_reason || ""}
 >
        {row.claims_reason || row.compensation_reason || "—"}
      </TableCell>
    </TableRow>
  );
}

// ── Collapsible order row ─────────────────────────────────────────────────────
function OrderRow({ item }) {
  const [open, setOpen] = useState(false);
  const net = item.net_settlement;

  return (
    <>
      <TableRow
        onClick={() => setOpen((x) => !x)}
        sx={{
          cursor: "pointer",
          background: open ? C.warnSoft : C.surface,
          "&:hover": { background: open ? C.warnSoft : C.warnSoft },
          borderBottom: open ? "none" : undefined,
        }}
 >
        <TableCell sx={{ width: 40, textAlign: "center", color: C.faint }}>
          {open ? <Icon name="down" size={18} /> : <Icon name="right" size={18} />}
        </TableCell>
        <TableCell sx={{ fontSize: 12, color: C.muted, whiteSpace: "nowrap" }}>{item.order_date || "—"}</TableCell>
        <TableCell>
          <Badge tone="info">
            {item.sub_order_no}
          </Badge>
        </TableCell>
        <TableCell>
          {item.sku
            ? <Badge tone="brand">{item.sku}</Badge>
            : <span style={{ color: C.lineStrong }}>—</span>}
        </TableCell>
        <TableCell
          sx={{ fontSize: 12, color: C.ink2, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          title={item.product_name || ""}
 >
          {item.product_name || "—"}
        </TableCell>
        <TableCell><StatusBadge status={item.primary_status} /></TableCell>
        <TableCell align="right" sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.warn }}>
          +{fmt(item.total_claims)}
        </TableCell>
        <TableCell align="right" sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: net >= 0 ? C.good : C.bad }}>
          {fmt(net)}
        </TableCell>
      </TableRow>

      <TableRow>
        <TableCell colSpan={8} sx={{ p: 0, border: 0 }}>
          <Collapse in={open} unmountOnExit>
            <Box sx={{ background: C.warnSoft, px: 2, py: 1.5, borderBottom: `1px solid ${C.line}` }}>
              <Table size="small">
                <TableHead>
                  <TableRow sx={{ background: C.warnLine }}>
                    <TableCell sx={{ width: 40 }} />
                    {["Date", "Status", "Settlement", "Claim ₹", "Reason"].map((h) => (
                      <TableCell key={h} sx={{ fontSize: 11, fontWeight: 600, color: C.muted }}>{h}</TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(item.rows || []).map((r, i) => <SubRow key={i} row={r} idx={i} />)}
                </TableBody>
              </Table>
            </Box>
          </Collapse>
        </TableCell>
      </TableRow>
    </>
  );
}

// ── SKU-wise table ─────────────────────────────────────────────────────────────
function SKUTable({ rows }) {
  if (!rows.length) return <Typography color="text.secondary" sx={{ p: 3, textAlign: "center" }}>No data</Typography>;
  return (
    <Table size="small">
      <TableHead>
        <TableRow sx={{ background: C.subtle }}>
          {["SKU", "Product", "Orders", "Return Claims", "RTO Claims", "Other", "Total Claim ₹"].map((h) => (
            <TableCell key={h} sx={{ fontWeight: 600, fontSize: 11 }}>{h}</TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.sku} sx={{ "&:hover": { background: C.warnSoft } }}>
            <TableCell>
              <Badge tone="brand">
                {r.sku || "—"}
              </Badge>
            </TableCell>
            <TableCell sx={{ fontSize: 12, color: C.ink2, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              title={r.product_name || ""}>{r.product_name || "—"}</TableCell>
            <TableCell sx={{ fontFamily: MONO, fontWeight: 600 }}>{r.order_count}</TableCell>
            <TableCell sx={{ fontFamily: MONO, color: C.bad }}>{r.return_count || "—"}</TableCell>
            <TableCell sx={{ fontFamily: MONO, color: C.warn }}>{r.rto_count || "—"}</TableCell>
            <TableCell sx={{ fontFamily: MONO, color: C.muted }}>{r.other_count || "—"}</TableCell>
            <TableCell align="right" sx={{ fontFamily: MONO, fontWeight: 600, color: C.warn, fontSize: 14 }}>
              +{fmt(r.total_claims)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────
export function ClaimedOrdersTab() {
  const [months,      setMonths]     = useState([]);
  const [mode,        setMode]       = useState("all");
  const [selMonth,    setSelMonth]   = useState(null);
  const [custFrom,    setCustFrom]   = useState("");
  const [custTo,      setCustTo]     = useState("");
  const [range,       setRange]      = useState(null);
  const [statusFilter, setStatus]    = useState("");   // "" / "return" / "rto"
  const [viewMode,    setViewMode]   = useState("orders"); // "orders" / "sku"
  const [data,        setData]       = useState(null);
  const [loading,     setLoading]    = useState(false);
  const [page,        setPage]       = useState(1);

  // Load available months
  useEffect(() => {
    fetch(`${API}/profit/available-months/`).then((r) => r.json()).then((ms) => {
      setMonths(ms);
      if (ms.length) {
        setMode("month");
        setSelMonth(ms[0]);
        setRange(monthToRange(ms[0]));
      } else {
        setRange({});
      }
    }).catch(() => setRange({}));
  }, []);

  const fetchData = useCallback(() => {
    if (range === null) return;
    setLoading(true);
    const params = new URLSearchParams({ page, page_size: 30, status: statusFilter, view: viewMode });
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to)   params.set("date_to",   range.date_to);
    fetch(`${API}/orders/claimed/?${params}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [range, page, statusFilter, viewMode]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const handleApply = (r) => { setRange(r); setPage(1); };
  const handleStatus = (s) => { setStatus(s); setPage(1); };
  const handleView   = (v) => { setViewMode(v); setPage(1); };

  const STATUS_TABS = [
    { id: "",       label: "All Claims" },
    { id: "return", label: "Return Claims" },
    { id: "rto",    label: "RTO Claims" },
  ];
  const VIEW_TABS = [
    { id: "orders", label: "Orders" },
    { id: "sku",    label: "SKU-wise" },
  ];

  const totalOrders = data?.total ?? 0;
  const claimAmt    = data?.total_claim_amount ?? 0;
  const retCnt      = data?.return_count ?? 0;
  const rtoCnt      = data?.rto_count ?? 0;
  const otherCnt    = totalOrders - retCnt - rtoCnt;
  const totalPages  = Math.ceil(totalOrders / 30);

  const filterLabel =
    mode === "month"  ? fmtMonth(selMonth || "") :
    mode === "custom" ? `${custFrom} → ${custTo}` : "All Time";

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      {/* Header */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
        <Box>
          <Typography variant="h5" sx={{ fontWeight: 600 }}>Claimed Orders</Typography>
          <Typography variant="body2" color="text.secondary">Orders where Meesho paid a claim to you</Typography>
        </Box>
        {data && (
          <Chip
            label={`+${fmt(claimAmt)} total claimed`}
            color="warning"
            sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 14 }}
 />
        )}
      </Box>

      {/* Shared filter bar */}
      <FilterBar
        months={months}
        mode={mode}           setMode={setMode}
        selectedMonth={selMonth || ""}  setSelectedMonth={setSelMonth}
        customFrom={custFrom}  setCustomFrom={setCustFrom}
        customTo={custTo}      setCustomTo={setCustTo}
        onApply={handleApply}
 />

      {/* Summary cards */}
      <StatGrid>
        <Stat label="Total Claimed Orders" value={totalOrders.toLocaleString()} sub="with claim payment" tone="warn" />
        <Stat label="Total Claim Amount" value={`+${fmt(claimAmt)}`} sub="Meesho credit to you" tone="good" />
        <Stat label="Return Claims" value={retCnt.toLocaleString()} sub="return + claim" tone="bad" />
        <Stat label="RTO Claims" value={rtoCnt.toLocaleString()} sub="RTO + claim" tone="warn" />
        <Stat label="Other Claims" value={otherCnt > 0 ? otherCnt.toLocaleString() : "—"} sub="delivered / pure claim" />
      </StatGrid>

      {/* Filter bar */}
      <Box sx={{ display: "flex", gap: 2, alignItems: "center", flexWrap: "wrap" }}>
        {/* Status filter */}
        <Box sx={{ display: "flex", gap: 1 }}>
          {STATUS_TABS.map((t) => (
            <Chip key={t.id} label={t.label} size="small"
              color={statusFilter === t.id ? "warning" : "default"}
              variant={statusFilter === t.id ? "filled" : "outlined"}
              onClick={() => handleStatus(t.id)} />
          ))}
        </Box>
        <Box sx={{ flexGrow: 1 }} />
        {/* View toggle */}
        <Box sx={{ display: "flex", gap: 1 }}>
          {VIEW_TABS.map((t) => (
            <Chip key={t.id} label={t.label} size="small"
              color={viewMode === t.id ? "primary" : "default"}
              variant={viewMode === t.id ? "filled" : "outlined"}
              onClick={() => handleView(t.id)} />
          ))}
        </Box>
      </Box>

      {/* Table */}
      <Paper variant="outlined" sx={{ borderRadius: 3, overflow: "hidden" }}>
        {loading ? (
          <Loading />
        ) : !data || !data.results?.length ? (
          <Box sx={{ py: 8, textAlign: "center" }}>
            <Typography color="text.secondary">No claimed orders found for this period</Typography>
          </Box>
        ) : viewMode === "sku" ? (
          <SKUTable rows={data.results} />
        ) : (
          <Table size="small">
            <TableHead>
              <TableRow sx={{ background: C.warnSoft }}>
                <TableCell sx={{ width: 40 }} />
                {["Date", "Sub-Order", "SKU", "Product", "Status", "Claim ₹", "Net Settlement"].map((h) => (
                  <TableCell key={h} sx={{ fontWeight: 600, fontSize: 11 }}>{h}</TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {data.results.map((item) => <OrderRow key={item.sub_order_no} item={item} />)}
            </TableBody>
          </Table>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <Box sx={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 1.5, p: 2, borderTop: `1px solid ${C.line}` }}>
            <Button size="small" variant="outlined" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>← Prev</Button>
            <Typography variant="body2" color="text.secondary">Page {page} / {totalPages}</Typography>
            <Button size="small" variant="outlined" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>Next →</Button>
          </Box>
        )}
      </Paper>
    </Box>
  );
}
