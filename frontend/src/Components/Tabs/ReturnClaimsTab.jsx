import React, { useState, useEffect, useMemo } from "react";
import { Badge, C, Icon, MONO, R, Table, Th, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import {
  Box, Button, Card, CardContent, Chip, Paper,
  TextField, Typography, InputAdornment,
} from "@mui/material";
import { FilterBar, fmtMonth, monthToRange } from "../shared/FilterBar";

const PAGE_SIZE = 30;

const STATUS_FILTERS = [
  { id: "", label: "All" },
  { id: "return", label: "Returns" },
  { id: "rto", label: "RTO" },
  { id: "claim", label: "Claims" },
];

const STATUS_COLOR = {
  RETURN: { bg: C.badSoft, fg: C.bad },
  RTO: { bg: C.warnLine, fg: C.warn },
  RTO_COMPLETE: { bg: C.warnLine, fg: C.warn },
  DELIVERED: { bg: C.goodLine, fg: C.good },
  SHIPPED: { bg: C.infoSoft, fg: C.info },
  CANCELLED: { bg: C.sunken, fg: C.muted },
};

function StatusBadge({ status }) {
  const s = (status || "").toUpperCase();
  const { bg = "#F3F4F6", fg = "#6B7280" } = STATUS_COLOR[s] || {};
  return (
    <span style={{ background: bg, color: fg, fontWeight: 600, fontSize: 11, padding: "2px 8px", borderRadius: R.md, whiteSpace: "nowrap" }}>
      {status || "—"}
    </span>
  );
}

// ── Sub-row (individual payment row) ─────────────────────────────────────────
function SubRow({ row, idx }) {
  const bg = idx % 2 === 0 ? C.subtle : C.subtle;
  const settlement = Number(row.final_settlement_amount || 0);
  return (
    <tr style={{ background: bg, borderBottom: `1px solid ${C.sunken}` }}>
      <td style={{ width: 40 }} />
      <td style={{ padding: "8px 12px", fontSize: 11, color: C.faint, whiteSpace: "nowrap" }}>
        {row.payment_date || (row.order_date || "").slice(0, 10)}
      </td>
      <td style={{ padding: "8px 12px" }}>
        <StatusBadge status={row.live_order_status || "ADJ"} />
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 13, fontWeight: 600, color: settlement < 0 ? C.bad : settlement > 0 ? C.good : C.faint }}>
        {fmt(settlement)}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.muted }}>
        {fmt(row.total_sale_amount)}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.bad }}>
        {fmt(row.meesho_commission_incl_gst)}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.muted }}>
        {fmt(row.tcs)}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.muted }}>
        {fmt(row.tds)}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.warn }}>
        {Number(row.claims || 0) > 0 ? fmt(row.claims) : "—"}
      </td>
      <td style={{ padding: "8px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.faint }}>
        {fmt(row.shipping_charge_incl_gst)}
      </td>
      <td style={{ padding: "8px 12px", fontSize: 11, color: C.faint, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        title={row.claims_reason || row.compensation_reason || ""}>
        {row.claims_reason || row.compensation_reason || "—"}
      </td>
    </tr>
  );
}

const ORDER_TYPE_STYLE = {
  CLAIM:     { bg: C.warnLine, fg: C.warn, label: "CLAIM" },
  RETURN:    { bg: C.badSoft, fg: C.bad, label: "RETURN" },
  RTO:       { bg: C.warnLine, fg: C.warn, label: "RTO" },
  DELIVERED: { bg: C.goodLine, fg: C.good, label: "DELIVERED" },
};

function OrderTypeBadge({ orderType }) {
  const s = ORDER_TYPE_STYLE[orderType] || ORDER_TYPE_STYLE.DELIVERED;
  return (
    <span style={{ background: s.bg, color: s.fg, fontWeight: 600, fontSize: 11, padding: "2px 8px", borderRadius: R.md, whiteSpace: "nowrap" }}>
      {s.label}
    </span>
  );
}

// ── Main summary row (collapsible) ────────────────────────────────────────────
function OrderRow({ item }) {
  const [expanded, setExpanded] = useState(false);
  const net = item.net_settlement;
  const orderType = item.order_type || (item.total_claims > 0 ? "CLAIM" : null);

  return (
    <>
      <tr
        onClick={() => setExpanded((x) => !x)}
        style={{
          cursor: "pointer",
          background: expanded ? C.infoSoft : C.surface,
          borderBottom: expanded ? "none" : `1px solid ${C.sunken}`,
        }}
        onMouseEnter={(e) => { if (!expanded) e.currentTarget.style.background = "#F8FAFF"; }}
        onMouseLeave={(e) => { if (!expanded) e.currentTarget.style.background = "#fff"; }}
 >
        <td style={{ width: 40, textAlign: "center", color: C.faint }}>
          {expanded ? <Icon name="down" size={18} /> : <Icon name="right" size={18} />}
        </td>
        <td style={{ padding: "12px 12px", fontSize: 12, color: C.muted, whiteSpace: "nowrap" }}>
          {item.order_date || "—"}
        </td>
        <td style={{ padding: "12px 8px" }}>
          <Badge tone="info">
            {item.sub_order_no}
          </Badge>
        </td>
        <td style={{ padding: "12px 8px" }}>
          {item.sku ? (
            <Badge tone="brand">
              {item.sku}
            </Badge>
          ) : <span style={{ color: C.lineStrong }}>—</span>}
        </td>
        <td style={{ padding: "12px 8px", fontSize: 12, color: C.ink2, maxWidth: 200, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          title={item.product_name || ""}>
          {item.product_name || "—"}
        </td>
        <td style={{ padding: "12px 8px" }}>
          <OrderTypeBadge orderType={orderType} />
          {orderType !== "CLAIM" && item.latest_status && (
            <span style={{ marginLeft: 4 }}><StatusBadge status={item.latest_status} /></span>
          )}
        </td>
        <td style={{ padding: "12px 8px", textAlign: "center" }}>
          <Badge>
            {item.payment_count} rows
          </Badge>
        </td>
        <td style={{ padding: "12px 12px", textAlign: "right", fontFamily: MONO, fontWeight: 600, fontSize: 14, color: net < 0 ? C.bad : net > 0 ? C.good : C.faint }}>
          {fmt(net)}
        </td>
        <td style={{ padding: "12px 12px", textAlign: "right", fontFamily: MONO, fontSize: 13, color: orderType === "CLAIM" ? C.warn : C.lineStrong, fontWeight: orderType === "CLAIM" ? 600 : 400 }}>
          {orderType === "CLAIM" ? fmt(item.total_claims) : "—"}
        </td>
        <td style={{ padding: "12px 12px", textAlign: "right", fontFamily: MONO, fontSize: 12, color: C.bad }}>
          {fmt(item.total_commission)}
        </td>
      </tr>

      {/* Sub-rows */}
      {expanded && (
        <>
          <tr style={{ background: C.infoSoft }}>
            <td colSpan={10}>
              <Table>
                <thead>
                  <tr>
                    <Th style={{ width: 40 }} />
                    {["Date", "Status", "Settlement", "Sale Amount", "Commission", "TCS", "TDS", "Claims", "Shipping", "Reason"].map((h) => (
                      <Th key={h}>{h}</Th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(item.rows || []).map((row, i) => <SubRow key={i} row={row} idx={i} />)}
                </tbody>
              </Table>
            </td>
          </tr>
          <tr style={{ background: C.infoSoft, borderBottom: `2px solid ${C.line}` }}>
            <td colSpan={10} style={{ padding: "6px 16px" }}>
              <span style={{ fontSize: 11, color: C.info, fontWeight: 500 }}>
                Net Settlement: {fmt(item.net_settlement)} &nbsp;|&nbsp;
                Claims: {fmt(item.total_claims)} &nbsp;|&nbsp;
                Commission: {fmt(item.total_commission)} &nbsp;|&nbsp;
                TCS: {fmt(item.total_tcs)} &nbsp;|&nbsp;
                TDS: {fmt(item.total_tds)}
              </span>
            </td>
          </tr>
        </>
      )}
    </>
  );
}

// ── Pagination ────────────────────────────────────────────────────────────────
function Pagination({ page, total, pageSize, onChange }) {
  const totalPages = Math.ceil(total / pageSize);
  if (totalPages <= 1) return null;
  return (
    <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", pt: 1.5, mt: 1.5, borderTop: `1px solid ${C.sunken}` }}>
      <Typography variant="caption" sx={{ color: C.faint }}>
        {Math.min((page - 1) * pageSize + 1, total)}–{Math.min(page * pageSize, total)} of {total}
      </Typography>
      <Box sx={{ display: "flex", gap: 0.75 }}>
        <Button size="small" variant="outlined" disabled={page === 1} onClick={() => onChange(page - 1)}>← Prev</Button>
        <Typography variant="caption" sx={{ alignSelf: "center", color: C.muted, px: 1 }}>
          {page} / {totalPages}
        </Typography>
        <Button size="small" variant="outlined" disabled={page >= totalPages} onClick={() => onChange(page + 1)}>Next →</Button>
      </Box>
    </Box>
  );
}

// ── Main Tab ──────────────────────────────────────────────────────────────────
export function ReturnClaimsTab() {
  const [months, setMonths] = useState([]);
  const [mode, setMode] = useState("all");
  const [selMonth, setSelMonth] = useState("");
  const [custFrom, setCustFrom] = useState("");
  const [custTo, setCustTo] = useState("");
  const [activeRange, setActiveRange] = useState(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`${API}/profit/available-months/`)
      .then((r) => r.json())
      .then((ms) => {
        setMonths(ms);
        const target = ms[0] || null;
        if (target) { setMode("month"); setSelMonth(target); setActiveRange(monthToRange(target)); }
        else setActiveRange({});
      })
      .catch(() => setActiveRange({}));
  }, []);

  useEffect(() => { setPage(1); }, [activeRange, search, statusFilter]);

  const queryKey = useMemo(
    () => activeRange === null ? null : JSON.stringify({ activeRange, page, search, statusFilter }),
    [activeRange, page, search, statusFilter],
  );

  useEffect(() => {
    if (queryKey === null) return;
    setLoading(true);
    const params = { ...activeRange, page, page_size: PAGE_SIZE };
    if (search) params.search = search;
    if (statusFilter) params.status = statusFilter;
    fetch(`${API}/orders/return-claims/?${new URLSearchParams(params)}`)
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [queryKey]);

  const filterLabel =
    mode === "month" ? fmtMonth(selMonth) :
      mode === "custom" ? `${custFrom} → ${custTo}` : "All Time";

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      {/* Header */}
      <Box>
        <Typography variant="h6" sx={{ fontWeight: 600, color: C.ink, mb: 0.5 }}>
          Returns &amp; Claims
        </Typography>
        <Typography variant="body2" sx={{ color: C.faint }}>
          Full payment history for returned, RTO, and claimed orders. Click any row to expand.
        </Typography>
      </Box>

      {/* Shared filter bar */}
      <FilterBar
        months={months}
        mode={mode} setMode={setMode}
        selectedMonth={selMonth} setSelectedMonth={setSelMonth}
        customFrom={custFrom} setCustomFrom={setCustFrom}
        customTo={custTo} setCustomTo={setCustTo}
        onApply={(range) => setActiveRange(range)}
 />

      {/* Status filter + search */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
        {STATUS_FILTERS.map(({ id, label }) => (
          <Button
            key={id}
            size="small"
            variant={statusFilter === id ? "contained" : "outlined"}
            color={id === "return" ? "error" : id === "rto" ? "warning" : id === "claim" ? "success" : "primary"}
            onClick={() => setStatusFilter(id)}
            sx={{ textTransform: "none", fontWeight: statusFilter === id ? 600 : 400 }}
 >
            {label}
          </Button>
        ))}
        <Box sx={{ flexGrow: 1 }} />
        <TextField
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search order no, SKU, product…"
          size="small"
          sx={{ width: 280 }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <Icon name="search" size={18} style={{ color: "text.disabled" }} />
              </InputAdornment>
            ),
          }}
 />
      </Box>

      {/* Summary mini-cards */}
      {data && !loading && (
        <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
          <Card variant="outlined" sx={{ flex: "1 1 180px" }}>
            <CardContent sx={{ py: 1.5, "&:last-child": { pb: 1.5 } }}>
              <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary", display: "block", mb: 0.5 }}>
                Total Orders
              </Typography>
              <Typography sx={{ fontSize: 32, fontWeight: 600, fontFamily: MONO, color: C.bad, lineHeight: 1 }}>
                {data.total.toLocaleString()}
              </Typography>
              <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{filterLabel}</Typography>
            </CardContent>
          </Card>

          {data.total_net_settlement !== undefined && (
            <Card variant="outlined" sx={{ flex: "1 1 180px" }}>
              <CardContent sx={{ py: 1.5, "&:last-child": { pb: 1.5 } }}>
                <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary", display: "block", mb: 0.5 }}>
                  Net Settlement
                </Typography>
                <Typography sx={{ fontSize: 24, fontWeight: 600, fontFamily: MONO, color: Number(data.total_net_settlement) >= 0 ? C.good : C.bad, lineHeight: 1 }}>
                  {fmt(data.total_net_settlement)}
                </Typography>
                <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{filterLabel}</Typography>
              </CardContent>
            </Card>
          )}

          {data.total_claims !== undefined && (
            <Card variant="outlined" sx={{ flex: "1 1 180px" }}>
              <CardContent sx={{ py: 1.5, "&:last-child": { pb: 1.5 } }}>
                <Typography variant="caption" sx={{ fontWeight: 600, color: "text.secondary", display: "block", mb: 0.5 }}>
                  Total Claims
                </Typography>
                <Typography sx={{ fontSize: 24, fontWeight: 600, fontFamily: MONO, color: C.warn, lineHeight: 1 }}>
                  {fmt(data.total_claims)}
                </Typography>
                <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>{filterLabel}</Typography>
              </CardContent>
            </Card>
          )}
        </Box>
      )}

      {/* Expandable table */}
      <Paper variant="outlined" sx={{ borderRadius: 2, overflow: "hidden" }}>
        <Box sx={{ p: "10px 20px 8px", borderBottom: `1px solid ${C.line}`, display: "flex", alignItems: "center", gap: 1.5 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600, color: C.ink }}>
            Return &amp; Claim Orders — {filterLabel}
          </Typography>
          {data && (
            <Chip
              label={`${data.total.toLocaleString()} orders`}
              size="small"
              sx={{ fontWeight: 500, fontSize: 11, bgcolor: C.sunken, color: C.muted }}
 />
          )}
          <Typography variant="caption" sx={{ color: C.faint, ml: "auto" }}>
            Click any row to expand payment details
          </Typography>
        </Box>

        {loading ? (
          <Box sx={{ p: 4, textAlign: "center" }}>
            <Typography sx={{ color: C.faint }}>Loading…</Typography>
          </Box>
        ) : !data?.results?.length ? (
          <Box sx={{ p: 4, textAlign: "center" }}>
            <Typography sx={{ color: C.faint }}>No return / claim orders for this period.</Typography>
          </Box>
        ) : (
          <Box sx={{ overflowX: "auto" }}>
            <Table>
              <thead>
                <tr>
                  <Th style={{ width: 40 }} />
                  {[
                    ["Date", "left"], ["Sub Order No", "left"], ["SKU", "left"],
                    ["Product", "left"], ["Status", "left"], ["Rows", "center"],
                    ["Net Settlement", "right"], ["Claims", "right"], ["Commission", "right"],
                  ].map(([h, align]) => (
                    <Th key={h} style={{ textAlign: align }}>
                      {h}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.results.map((item) => (
                  <OrderRow key={item.sub_order_no} item={item} />
                ))}
              </tbody>
            </Table>
          </Box>
        )}

        <Box sx={{ px: 2, pb: 2 }}>
          <Pagination page={page} total={data?.total ?? 0} pageSize={PAGE_SIZE} onChange={setPage} />
        </Box>
      </Paper>
    </Box>
  );
}
