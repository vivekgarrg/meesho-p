import React, { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Badge, C, MONO, R, SHADOW, Spinner, fmt, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { withPlatformSplit } from "../shared/Platform";
import { FlipkartSkuAnalysis } from '../Flipkart/FlipkartSkuAnalysis';
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import LinearProgress from "@mui/material/LinearProgress";
import TextField from "@mui/material/TextField";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import IconButton from "@mui/material/IconButton";
import InputAdornment from "@mui/material/InputAdornment";
import Tooltip from "@mui/material/Tooltip";
import Table from "@mui/material/Table";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TableCell from "@mui/material/TableCell";
import TableBody from "@mui/material/TableBody";
import Alert from "@mui/material/Alert";
import Collapse from "@mui/material/Collapse";
import { DataGrid } from "@mui/x-data-grid";
import { AppBarChart } from "../Charts/AppBarChart";
import { AppPieChart } from "../Charts/AppPieChart";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { useBusiness } from "../../contexts/BusinessContext";
import { useCombinedView } from "../../contexts/CombinedViewContext";
import { mergeProfitResponses } from "../../lib/combinedMerge";

// ── utils ─────────────────────────────────────────────────────────────────────
const fmtMonth = ym => new Date(...ym.split("-").map((v, i) => i === 1 ? v - 1 : +v), 1)
  .toLocaleString("en-IN", { month: "long", year: "numeric" });
const fmtShort = ym => new Date(...ym.split("-").map((v, i) => i === 1 ? v - 1 : +v), 1)
  .toLocaleString("en-IN", { month: "short", year: "2-digit" });
const toRange = ym => {
  const [y, m] = ym.split("-").map(Number);
  return { date_from: `${ym}-01`, date_to: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` };
};
const pct = (n, d) => d > 0 ? Math.round(n / d * 100) : 0;

// ── Design tokens ─────────────────────────────────────────────────────────────
const DS = {
  card: {
    background: C.surface,
    border: `1px solid ${C.line}`,
    borderRadius: R.lg,
  },
  label: {
    fontSize: 11, fontWeight: 600,
    color: C.faint,
  },
};

const STATUS = {
  delivered: { icon: "checkCircle", color: C.good, bg: C.goodSoft, border: C.goodLine, label: "Delivered" },
  return: { icon: "returns", color: C.bad, bg: C.badSoft, border: C.badLine, label: "Return" },
  rto: { icon: "refresh", color: C.warn, bg: C.warnSoft, border: C.warnLine, label: "RTO" },
  exchange: { icon: "refresh", color: C.info, bg: C.infoSoft, border: C.infoLine, label: "Exchange" },
  claim: { icon: "alert", color: C.brand, bg: C.brandSoft, border: C.brandLine, label: "Claim" },
  other: { icon: "⊘", color: C.muted, bg: C.subtle, border: C.line, label: "Other" },
  shipped: { icon: "truck", color: C.info, bg: C.infoSoft, border: C.infoLine, label: "Shipped (provisional)" },
};

// ── Reusable atoms ─────────────────────────────────────────────────────────────
function SectionLabel({ children, sx }) {
  return <Typography sx={{ ...DS.label, mb: 1.5, ...sx }}>{children}</Typography>;
}

function PLChip({ value, large }) {
  const pos = value >= 0;
  return (
    <Chip
      label={`${pos ? "+" : ""}${fmt(value)}`}
      size="small"
      sx={{
        fontFamily: MONO, fontWeight: 600, fontSize: large ? 14 : 12,
        bgcolor: pos ? C.goodSoft : C.badSoft,
        color: pos ? C.good : C.bad,
        border: `1px solid ${pos ? C.goodLine : C.badLine}`,
      }}
 />
  );
}

// ── Month filter ──────────────────────────────────────────────────────────────
function MonthFilter({ months, selMonth, onSelect }) {
  const [showCustom, setShowCustom] = useState(false);
  const [cf, setCf] = useState("");
  const [ct, setCt] = useState("");

  return (
    <Box sx={{ ...DS.card, p: 2 }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
        <Typography sx={{ ...DS.label, mr: 0.5 }}>Period</Typography>

        {/* All time */}
        <Chip label="All time" size="small" onClick={() => onSelect(null, {})}
          sx={{
            borderRadius: R.md, fontWeight: selMonth === null ? 600 : 500, fontSize: 12,
            bgcolor: selMonth === null ? C.info : "transparent",
            color: selMonth === null ? C.onBrand : C.muted,
            border: selMonth === null ? `1px solid ${C.info}` : `1px solid ${C.line}`,
          }} />

        <Box sx={{ width: 1, height: 18, bgcolor: C.line, mx: 0.5 }} />

        {/* Month chips */}
        {months.slice(0, 12).map(m => {
          const active = selMonth === m;
          return (
            <Chip key={m} label={fmtShort(m)} size="small" onClick={() => onSelect(m, toRange(m))}
              sx={{
                borderRadius: R.md, fontWeight: active ? 600 : 400, fontSize: 12,
                bgcolor: active ? C.info : "transparent",
                color: active ? C.onBrand : C.ink2,
                border: active ? `1px solid ${C.info}` : `1px solid ${C.line}`,
              }} />
          );
        })}

        <Chip label={`Custom${showCustom ? " ▲" : " ▼"}`} size="small"
          onClick={() => setShowCustom(s => !s)}
          sx={{
            borderRadius: R.md, fontSize: 12,
            bgcolor: showCustom ? C.infoSoft : "transparent",
            color: showCustom ? C.info : C.muted,
            border: `1px solid ${showCustom ? C.info : C.line}`,
          }} />
      </Box>

      {showCustom && (
        <Box sx={{ display: "flex", gap: 1.5, alignItems: "center", mt: 1.5, flexWrap: "wrap" }}>
          <Typography variant="caption" color="text.secondary">From</Typography>
          <TextField size="small" type="date" value={cf} onChange={e => setCf(e.target.value)}
            sx={{ width: 150, "& .MuiOutlinedInput-root": { borderRadius: R.md, fontSize: 13 } }} />
          <Typography variant="caption" color="text.secondary">→</Typography>
          <TextField size="small" type="date" value={ct} onChange={e => setCt(e.target.value)}
            sx={{ width: 150, "& .MuiOutlinedInput-root": { borderRadius: R.md, fontSize: 13 } }} />
          <Button size="small" variant="contained" disableElevation
            disabled={!cf || !ct}
            onClick={() => { if (cf && ct) { onSelect("custom", { date_from: cf, date_to: ct }); setShowCustom(false); } }}
            sx={{ borderRadius: R.md, textTransform: "none", fontWeight: 500 }}>
            Apply
          </Button>
        </Box>
      )}
    </Box>
  );
}

// ── Metrics Panel ─────────────────────────────────────────────────────────────
function MetricsPanel({ data, filterLabel, profitSummary, combinedCount, flipkart = false }) {
  const ps = profitSummary || {};
  const delSum = ps?.order_summary?.delivered_summary || {};
  const retSum = ps?.order_summary?.return_summary || {};
  const rtoSum = ps?.order_summary?.rto_summary || {};
  const exchSum = ps?.order_summary?.exchanged_summary || {};
  const claimSum = ps?.order_summary?.claim_summary || {};
  const otherSum = ps?.order_summary?.unknown_summary || {};

  const nDel = delSum.order_count ?? 0;
  const nRet = retSum.order_count ?? 0;
  const nRTO = rtoSum.order_count ?? 0;
  const nExchange = exchSum.order_count ?? 0;
  const nClaim = claimSum.order_count ?? 0;
  const nOther = otherSum.order_count ?? 0;
  const nTotal = ps.order_count ?? (nDel + nRet + nRTO + nExchange + nClaim + nOther);

  const delPft = Number(delSum.net_profit_loss ?? 0);
  const retLoss = Number(retSum.net_profit_loss ?? 0);
  const rtoLoss = Number(rtoSum.net_profit_loss ?? 0);
  const exchNet = Number(exchSum.net_profit_loss ?? 0);
  const claimLoss = Number(claimSum.net_profit_loss ?? 0);
  const otherNet = Number(otherSum.net_profit_loss ?? 0);
  const netPL = Number(ps.net_revenue ?? 0);
  const orderNetPL = Number(ps.net_profit_loss ?? 0);

  const nProfit = data.filter(s => s.net_profit > 0).length;
  const nLoss = data.filter(s => s.net_profit < 0).length;
  const pos = netPL >= 0;

  const statusCards = [
    { ...STATUS.delivered, count: nDel, rate: pct(nDel, nTotal), value: delPft },
    { ...STATUS.return, count: nRet, rate: pct(nRet, nTotal), value: retLoss, color: retLoss >= 0 ? C.muted : C.bad },
    { ...STATUS.rto, count: nRTO, rate: pct(nRTO, nTotal), value: rtoLoss, color: rtoLoss >= 0 ? C.muted : C.warn },
    ...(nExchange > 0 ? [{ ...STATUS.exchange, count: nExchange, rate: pct(nExchange, nTotal), value: exchNet, color: exchNet >= 0 ? C.muted : C.info }] : []),
    { ...STATUS.claim, count: nClaim, rate: pct(nClaim, nTotal), value: claimLoss, color: claimLoss >= 0 ? C.good : C.brand },
    ...(nOther > 0 ? [{ ...STATUS.other, count: nOther, rate: pct(nOther, nTotal), value: otherNet }] : []),
  ];

  // Flipkart has no RTO or claim outcomes — leave those cards and rates out.
  const shownCards = flipkart ? statusCards.filter((c) => c.label !== STATUS.rto.label && c.label !== STATUS.claim.label) : statusCards;

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>

      {/* ── Hero banner ─────────────────────────────────────────────────── */}
      <Box sx={{
        ...DS.card,
        background: pos
          ? "linear-gradient(135deg,#ECFDF5 0%,#F0FDF4 60%,#fff 100%)"
          : "linear-gradient(135deg,#FFF1F2 0%,#FFF5F5 60%,#fff 100%)",
        border: `1px solid ${pos ? C.goodLine : C.badLine}`,
        p: 3, display: "flex", flexWrap: "wrap", gap: 3, alignItems: "center",
      }}>
        <Box sx={{ minWidth: 200 }}>
          <Typography sx={{ ...DS.label, color: pos ? C.good : C.bad, mb: 1 }}>
            Net P&L · {filterLabel}
            {combinedCount > 0 && (
              <Chip size="small" label={`🧩 combined · ${combinedCount} businesses`} sx={{
                ml: 1, fontSize: 11, fontWeight: 600, height: 20,
                bgcolor: C.warnSoft, color: C.warn, border: `1px solid ${C.warnLine}`,
              }} />
            )}
          </Typography>
          <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 44, lineHeight: 1, color: pos ? C.good : C.bad }}>
            {pos ? "+" : ""}{fmt(netPL)}
          </Typography>
          <Box sx={{ display: "flex", gap: 1, mt: 1.5, flexWrap: "wrap" }}>
            <Chip size="small"
              label={pos ? "✅ Profitable period" : "❌ Loss period"}
              sx={{ bgcolor: pos ? C.goodLine : C.badSoft, color: pos ? C.good : C.bad, fontWeight: 600, border: "none" }} />
            {nProfit > 0 && <Chip size="small" label={`${nProfit} profitable SKUs`} color="success" variant="outlined" />}
            {nLoss > 0 && <Chip size="small" label={`${nLoss} in loss`} color="error" variant="outlined" />}
          </Box>
        </Box>

        <Box sx={{ width: 1, bgcolor: pos ? C.goodLine : C.badLine, alignSelf: "stretch", display: { xs: "none", sm: "block" } }} />

        <Box sx={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
          {[
            { label: "Settled Orders", value: nTotal.toLocaleString(), color: C.info },
            { label: "Gross Revenue", value: fmt(ps.gross_revenue ?? 0), color: C.ink2 },
            { label: "Order Net P&L", value: fmt(orderNetPL), color: orderNetPL >= 0 ? C.good : C.bad },
          ].map(({ label, value, color }) => (
            <Box key={label}>
              <Typography sx={DS.label}>{label}</Typography>
              <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color, mt: 0.5 }}>{value}</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      {/* ── Status breakdown cards ───────────────────────────────────────── */}
      <Box>
        <SectionLabel>Breakdown by Order Status</SectionLabel>
        <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
          {shownCards.map(({ icon, label, count, rate, value, color, bg, border }) => (
            <Box key={label} sx={{
              flex: "1 1 120px", bgcolor: bg,
              border: `1px solid ${border}`, borderRadius: R.lg, p: 1.75,
              "&:hover": { boxShadow: "0 4px 12px rgba(0,0,0,0.08)" },
            }}>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
                <Typography sx={{ fontSize: 20 }}>{icon}</Typography>
                <Chip label={`${rate}%`} size="small"
                  sx={{ fontSize: 11, fontWeight: 600, height: 18, bgcolor: "rgba(255,255,255,0.7)", color: C.ink2 }} />
              </Box>
              <Typography sx={{ ...DS.label, color: C.muted, mb: 0.5 }}>{label}</Typography>
              <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color, lineHeight: 1.1 }}>
                {value >= 0 ? "+" : ""}{fmt(value)}
              </Typography>
              <Typography sx={{ fontSize: 11, color: C.faint, mt: 0.5 }}>{count.toLocaleString()} orders</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      {/* ── Order outcome rates ──────────────────────────────────────────── */}
      <Box sx={{ ...DS.card, p: 2.5 }}>
        <SectionLabel>Order Outcome Rates · {nTotal.toLocaleString()} total settled</SectionLabel>
        <Box sx={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
          {[
            { label: "Delivered", p: pct(nDel, nTotal), count: nDel, color: C.good },
            { label: "Return", p: pct(nRet, nTotal), count: nRet, color: C.bad },
            ...(flipkart ? [] : [{ label: "Pure RTO", p: pct(nRTO, nTotal), count: nRTO, color: C.warn }]),
            ...(nExchange > 0 ? [{ label: "Exchange", p: pct(nExchange, nTotal), count: nExchange, color: C.info }] : []),
            ...(flipkart ? [] : [{ label: "Claims", p: pct(nClaim, nTotal), count: nClaim, color: C.brand }]),
          ].map(r => (
            <Box key={r.label} sx={{ flex: "1 1 160px" }}>
              <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", mb: 0.75 }}>
                <Typography sx={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}>{r.label}</Typography>
                <Box>
                  <Typography component="span" sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: r.color }}>{r.p}%</Typography>
                  <Typography component="span" sx={{ fontSize: 11, color: C.faint, ml: 0.5 }}>({r.count})</Typography>
                </Box>
              </Box>
              <LinearProgress variant="determinate" value={r.p}
                sx={{ height: 8, borderRadius: R.full, bgcolor: C.sunken, "& .MuiLinearProgress-bar": { bgcolor: r.color, borderRadius: R.full } }} />
            </Box>
          ))}
        </Box>
      </Box>

    </Box>
  );
}

// ── SKU DataGrid ──────────────────────────────────────────────────────────────
// `mode="parent"` renders one row per parent SKU (or per standalone SKU with
// no parent on file) instead of one row per child SKU — same columns work
// unchanged since grouped rows carry the same summed field names, except the
// identity column swaps to show the child count instead of a single parent
// tag, and per-unit cost is dropped (summing a per-unit cost across different
// SKUs isn't a meaningful number).
// ── Pausing one business's SKU (the Listing Hub's SKU pause) ────────────────
// A SKU making a loss can be paused for the business it's losing in — only that
// business's SKU, never the same SKU code elsewhere, nor its parent's other SKUs.
// Same API as Return Analysis: POST meesho-orders/return-analysis/pause/ {business, sku, paused}.

function useSkuPauses(ids, tick) {
  const [d, setD] = useState({ skus: new Map(), parents: new Map(), can: false, loaded: false });
  const [own, setOwn] = useState(0);
  const key = (ids || []).join(",");
  useEffect(() => {
    if (!key) return;
    const ctrl = new AbortController();
    fetch(`/api/business/${ids[0]}/meesho-orders/return-analysis/sku-pauses/?businesses=${key}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!j) { setD((x) => ({ ...x, loaded: true })); return; }
        setD({
          skus: new Map(j.skus.map((x) => [`${x.business}::${String(x.sku).toLowerCase()}`, x])),
          parents: new Map(j.parents.map((x) => [`${x.business}::${String(x.parent).toLowerCase()}`, x])),
          can: j.can_pause, loaded: true,
        });
      })
      .catch(() => {});
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick, own]);
  return { ...d, reload: () => setOwn((n) => n + 1) };
}

function SkuPauseCell({ row, pauses }) {
  const st = pauses.state(row);
  if (st.paused) {
    return (
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.4, alignItems: "flex-start" }}>
        <Tooltip title={st.byParent ? `Paused with its product ${row.parent_item_id || ""}` : (st.info?.note || "Paused")}>
          <Chip label={st.byParent ? "⏸ Product paused" : "⏸ Paused"} size="small" sx={{ bgcolor: C.ink2, color: C.onBrand, fontWeight: 600, fontSize: 11 }} />
        </Tooltip>
        {pauses.can && !st.byParent && (
          <Button size="small" onClick={(e) => { e.stopPropagation(); pauses.ask(row, false); }}
            sx={{ fontSize: 11, fontWeight: 600, p: "0 6px", minWidth: 0, textTransform: "none", color: C.good }}>Resume</Button>
        )}
      </Box>
    );
  }
  if (!pauses.can) return <Typography sx={{ fontSize: 12, color: C.good, fontWeight: 600 }}>● Live</Typography>;
  if (!row.parent_item_id) {
    return <Tooltip title="Not on the Listing Hub: link this SKU to a parent on SKU Pricing first">
      <Typography sx={{ fontSize: 12, color: C.faint }}>No parent</Typography></Tooltip>;
  }
  const loss = Number(row.net_profit) < 0;
  return (
    <Button size="small" variant={loss ? "contained" : "outlined"} onClick={(e) => { e.stopPropagation(); pauses.ask(row, true); }}
      sx={{ fontSize: 12, fontWeight: 600, textTransform: "none", py: 0.25, px: 1, minWidth: 0,
        ...(loss ? { bgcolor: "#DC2626", "&:hover": { bgcolor: "#B91C1C", boxShadow: "none" } } : { color: C.ink2, borderColor: C.line }) }}>
      Pause SKU
    </Button>
  );
}

/** Confirm before pausing / resuming: which SKU, in which business, and what it made in the period. */
function SkuPauseDialog({ ask, label, onClose, onDone }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  if (!ask) return null;
  const { row, pause, bizId, bizName } = ask;
  const net = Number(row.net_profit || 0);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/business/${bizId}/meesho-orders/return-analysis/pause/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ business: bizId, sku: row.sku_id, paused: pause,
          note: pause ? (note.trim() || `Net P&L ${fmt(net)} in SKU Analysis (${label})`) : "" }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Failed (${r.status})`);
      onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const line = (k, v, color) => (
    <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, py: 0.5, borderBottom: `1px solid ${C.line}` }}>
      <Typography sx={{ fontSize: 13, color: C.muted }}>{k}</Typography>
      <Typography sx={{ fontSize: 13, fontWeight: 600, color: color || C.ink, fontFamily: MONO, textAlign: "right" }}>{v}</Typography>
    </Box>
  );
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="xs" fullWidth onClick={(e) => e.stopPropagation()}>
      <DialogTitle sx={{ fontWeight: 700, fontSize: 16 }}>{pause ? "Pause this SKU?" : "Make this SKU live again?"}</DialogTitle>
      <DialogContent>
        {line("SKU", row.sku_id)}
        {line("Business", bizName || "—")}
        {row.parent_item_id && line("Parent", row.parent_item_id)}
        {line(`Net P&L · ${label}`, `${net >= 0 ? "+" : ""}${fmt(net)}`, net < 0 ? C.bad : C.good)}
        {row.avg_profit_per_piece != null && line("Profit / piece delivered", fmt(row.avg_profit_per_piece), row.avg_profit_per_piece < 0 ? C.bad : undefined)}
        {line("Delivered · returned · RTO", `${row.delivered_count || 0} · ${row.return_count || 0} · ${row.rto_count || 0}`)}
        <Typography sx={{ fontSize: 13, color: C.muted, mt: 1.5 }}>
          {pause
            ? <>Only <b>{row.sku_id}</b> of <b>{bizName}</b> leaves the Listing Hub — its product's other SKUs, and this SKU in other businesses, stay live. Nothing changes on Meesho.</>
            : <>{row.sku_id} of {bizName} goes back on the Listing Hub.</>}
        </Typography>
        {pause && <TextField size="small" fullWidth sx={{ mt: 1.5 }} label="Why (optional)" value={note} onChange={(e) => setNote(e.target.value)}
          placeholder={`Net P&L ${fmt(net)} in SKU Analysis`} />}
        {err && <Alert severity="error" sx={{ mt: 1.5 }}>{err}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy} sx={{ textTransform: "none" }}>Cancel</Button>
        <Button onClick={go} disabled={busy} variant="contained" sx={{ textTransform: "none", fontWeight: 600,
          bgcolor: pause ? C.bad : C.good, "&:hover": { bgcolor: pause ? C.bad : C.good } }}>
          {busy ? "…" : pause ? "⏸ Pause SKU" : "▶ Resume SKU"}</Button>
      </DialogActions>
    </Dialog>
  );
}

function SKUDataTable({ data, onRowClick, mode = "sku", onStockClick, pauses }) {
  const columns = [
    {
      field: "sku_id", headerName: mode === "parent" ? "Parent SKU" : "SKU", minWidth: 190, flex: 1.2,
      renderCell: p => (
        <Box sx={{ py: 0.5 }}>
          <Chip label={p.value} size="small" sx={{
            fontFamily: MONO, fontWeight: 600, fontSize: 12,
            bgcolor: C.warnSoft, color: C.warn, border: `1px solid ${C.warnLine}`,
            maxWidth: 170, "& .MuiChip-label": { overflow: "hidden", textOverflow: "ellipsis" },
          }} />
          {mode === "parent" ? (
            <Typography sx={{ fontSize: 11, color: C.faint, mt: 0.3, pl: 0.5 }}>
              {p.row.child_count} SKU{p.row.child_count === 1 ? "" : "s"}
              {p.row.business && ` · ${p.row.business}`}
            </Typography>
          ) : p.row.parent && (
            <Typography sx={{ fontSize: 11, color: C.faint, mt: 0.3, pl: 0.5 }}>
              ↳ {p.row.parent}{p.row.business && ` · ${p.row.business}`}
            </Typography>
          )}
        </Box>
      ),
    },
    {
      field: "health", headerName: "Orders & Health", width: 210, sortable: false,
      renderCell: p => {
        const s = p.row;
        const del = s.delivered_count || 0, ret = s.return_count || 0;
        const rto = s.rto_count || 0, claim = s.claim_count || 0;
        const shippedCnt = s.shipped_count || 0;
        const total = del + ret + rto + (s.cancelled_count || 0) + claim;
        const dr = pct(del, total);
        const drColor = dr >= 70 ? C.good : dr >= 45 ? C.warn : C.bad;
        return (
          <Box sx={{ py: 0.75, width: "100%" }}>
            <Box sx={{ display: "flex", gap: 0.5, mb: 0.75, flexWrap: "wrap" }}>
              {del > 0 && <Badge tone="good">{del}</Badge>}
              {ret > 0 && <Badge tone="bad">{ret}</Badge>}
              {rto > 0 && <Badge tone="warn">{rto}</Badge>}
              {claim > 0 && <Badge tone="brand">{claim}</Badge>}
              {shippedCnt > 0 && <Badge title="Shipped, not yet settled (provisional)" tone="info">{shippedCnt}</Badge>}
            </Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
              <LinearProgress variant="determinate" value={dr} sx={{
                flex: 1, height: 5, borderRadius: R.full, bgcolor: C.sunken,
                "& .MuiLinearProgress-bar": { bgcolor: drColor, borderRadius: R.full },
              }} />
              <Typography sx={{ fontSize: 11, fontWeight: 600, color: drColor, minWidth: 28 }}>{dr}%</Typography>
            </Box>
          </Box>
        );
      },
    },
    // Summing a per-unit cost across different SKUs isn't a meaningful
    // number, so this column only makes sense per individual SKU.
    mode !== "parent" && {
      field: "one_unit_price", headerName: "Unit Cost", width: 100, type: "number",
      valueFormatter: value => fmt(value),
      renderCell: p => <Typography sx={{ fontFamily: MONO, fontSize: 13, color: C.ink2 }}>{fmt(p.value)}</Typography>,
    },
    {
      field: "avg_profit_per_piece", headerName: "Avg Profit / pc", width: 140, type: "number",
      valueFormatter: value => value != null ? fmt(value) : "—",
      renderCell: p => {
        if (p.value == null) return <Typography sx={{ color: C.lineStrong, fontFamily: MONO }}>—</Typography>;
        const pos = p.value >= 0;
        return (
          <Box sx={{ textAlign: "right" }}>
            <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: pos ? C.good : C.bad }}>
              {pos ? "+" : ""}{fmt(p.value)}
            </Typography>
            <Typography sx={{ fontSize: 11, color: C.faint }}>per unit delivered</Typography>
          </Box>
        );
      },
    },
    {
      field: "delivered_profit", headerName: "Delivered P&L", width: 130, type: "number",
      valueFormatter: value => fmt(value),
      renderCell: p => p.value
        ? <Typography sx={{ fontFamily: MONO, fontSize: 13, fontWeight: 500, color: C.good }}>+{fmt(p.value)}</Typography>
        : <Typography sx={{ color: C.lineStrong, fontFamily: MONO }}>—</Typography>,
    },
    {
      field: "net_profit", headerName: "Net P&L", width: 150, type: "number",
      valueFormatter: value => fmt(value),
      renderCell: p => <PLChip value={p.value} large />,
    },
    // Listing: is this business's SKU live on the Listing Hub, or paused — and Pause / Resume it there.
    mode !== "parent" && pauses && {
      field: "listing", headerName: "Listing", width: 128, sortable: false,
      valueGetter: (_v, row) => (pauses.state(row).paused ? "Paused" : "Live"),
      renderCell: p => <SkuPauseCell row={p.row} pauses={pauses} />,
    },
    {
      field: "actions", headerName: "", width: mode === "parent" && onStockClick ? 92 : 52, sortable: false,
      renderCell: p => (
        <Box sx={{ display: "flex", alignItems: "center" }}>
          {mode === "parent" && onStockClick && (
            <Tooltip title="Set Meesho stock for every SKU under this parent" placement="left">
              <IconButton size="small"
                onClick={e => { e.stopPropagation(); onStockClick(p.row); }}
                sx={{ color: C.lineStrong, fontSize: 16, "&:hover": { color: C.bad, bgcolor: "#FFF1F2" } }}>
                </IconButton>
            </Tooltip>
          )}
          <Tooltip title={mode === "parent" ? "See this parent's SKUs" : "View full analysis"} placement="left">
            <IconButton size="small"
              onClick={e => { e.stopPropagation(); onRowClick(p.row); }}
              sx={{ color: C.lineStrong, fontSize: 20, "&:hover": { color: C.info, bgcolor: "#EFF6FF" } }}>
              </IconButton>
          </Tooltip>
        </Box>
      ),
    },
  ].filter(Boolean);

  return (
    <DataGrid
      rows={data}
      columns={columns}
      // Not sku_id: in combined mode two businesses can share a SKU/parent
      // display name (same product line, different seller) — r.id carries
      // the business-qualified key so DataGrid never collides two distinct
      // rows into one (it silently drops/duplicates on an id clash).
      getRowId={r => r.id ?? r.sku_id}
      initialState={{ pagination: { paginationModel: { pageSize: 25 } } }}
      pageSizeOptions={[25, 50, 100]}
      onRowClick={p => onRowClick(p.row)}
      rowHeight={68}
      disableRowSelectionOnClick
      sx={{
        border: "none",
        "& .MuiDataGrid-columnHeaders": { bgcolor: C.subtle, borderBottom: `2px solid ${C.line}` },
        "& .MuiDataGrid-columnHeaderTitle": { fontWeight: 600, fontSize: 11, color: C.muted },
        "& .MuiDataGrid-row": { borderBottom: `1px solid ${C.line}`, cursor: "pointer" },
        "& .MuiDataGrid-row:hover": { bgcolor: "#FAFBFF" },
        "& .MuiDataGrid-cell": { borderBottom: "none" },
        "& .MuiDataGrid-footerContainer": { borderTop: `1px solid ${C.line}` },
      }}
 />
  );
}

// ── SKU Payments panel ────────────────────────────────────────────────────────
// Every order of the SKU with all of its Meesho payment rows. One order can
// carry several rows (e.g. Shipped then Delivered, or a Return plus a claim),
// so each order gets its own table rather than being flattened into a list.

// Money columns shown in the per-order payment tables. A column is hidden when
// it is zero on every row of this SKU, so the tables stay readable.
const PAYMENT_COLS = [
  { key: "total_sale_amount", label: "Sale Amount" },
  { key: "total_sale_return_amount", label: "Sale Return" },
  { key: "meesho_commission_incl_gst", label: "Commission" },
  { key: "fixed_fee_deduction", label: "Fixed Fee" },
  { key: "meesho_gold_platform_fee", label: "Gold Fee" },
  { key: "meesho_mall_platform_fee", label: "Mall Fee" },
  { key: "warehousing_fee_deduction", label: "Warehousing" },
  { key: "shipping_charge_incl_gst", label: "Shipping" },
  { key: "return_shipping_charge", label: "Return Ship." },
  { key: "gst_compensation_prp_shipping", label: "GST Comp." },
  { key: "net_other_support_service_charges", label: "Support Svc" },
  { key: "gst_on_net_other_support_service_charges", label: "GST on Svc" },
  { key: "tcs", label: "TCS" },
  { key: "tds", label: "TDS" },
  { key: "compensation", label: "Compensation" },
  { key: "claims", label: "Claims" },
  { key: "recovery", label: "Recovery" },
];

const statusStyle = (s) => {
  const k = (s || "").toLowerCase();
  if (k === "delivered") return STATUS.delivered;
  if (k === "return") return STATUS.return;
  if (k === "rto") return STATUS.rto;
  if (k === "exchange") return STATUS.exchange;
  if (k === "claim") return STATUS.claim;
  if (k === "shipped") return STATUS.shipped;
  return STATUS.other;
};

const num = (v) => Number(v || 0);
const moneyCell = (v) => (num(v) === 0 ? "—" : fmt(num(v)));

const PAYMENTS_PAGE = 100;

function SKUPaymentsPanel({ subject, range, label, base, cache, showSku }) {
  const key = `${range.date_from || ""}|${range.date_to || ""}`;
  const [data, setData] = useState(() => cache.get(key) || null);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [skuFilter, setSkuFilter] = useState("");
  const [limit, setLimit] = useState(PAYMENTS_PAGE);   // a parent can have thousands of orders: drawn a page at a time

  useEffect(() => {
    if (cache.has(key)) { setData(cache.get(key)); setError(""); return; }
    const ctrl = new AbortController();
    setData(null); setError("");
    const params = new URLSearchParams(subject);
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    fetch(`${base}/profit/sku-orders/?${params}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { cache.set(key, d); setData(d); })
      .catch(e => { if (e.name !== "AbortError") setError(e.message || "Failed to load payments"); });
    return () => ctrl.abort();
  }, [JSON.stringify(subject), JSON.stringify(range)]); // eslint-disable-line
  useEffect(() => { setLimit(PAYMENTS_PAGE); }, [statusFilter, skuFilter, key]);

  const allOrders = data?.orders || [];
  const skuCounts = useMemo(() => {
    const c = {};
    for (const o of allOrders) c[o.sku] = (c[o.sku] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [allOrders]);
  const orders = skuFilter ? allOrders.filter(o => o.sku === skuFilter) : allOrders;
  const statusCounts = useMemo(() => {
    const c = {};
    for (const o of orders) c[o.status] = (c[o.status] || 0) + 1;
    return c;
  }, [orders]);
  const shown = statusFilter === "all" ? orders : orders.filter(o => o.status === statusFilter);
  const visibleCols = useMemo(
    () => PAYMENT_COLS.filter(c => orders.some(o => o.payments.some(p => num(p[c.key]) !== 0))),
    [orders]
  );

  if (error) return <Alert severity="error">Couldn't load payments: {error}</Alert>;
  if (!data) {
    return (
      <Box sx={{ textAlign: "center", py: 6 }}>
        <Spinner size={28} />
        <Typography sx={{ color: C.faint, fontSize: 13, mt: 1.5 }}>Loading payments for {label}…</Typography>
      </Box>
    );
  }
  if (allOrders.length === 0) {
    return <Typography sx={{ color: C.faint, textAlign: "center", py: 6 }}>No settled orders for {label}.</Typography>;
  }

  const totSettle = shown.reduce((s, o) => s + num(o.total_settlement), 0);
  const totCost = shown.reduce((s, o) => s + num(o.final_purchase_cost), 0);
  const totNet = shown.reduce((s, o) => s + num(o.net), 0);
  const headCell = { fontWeight: 600, fontSize: 11, color: C.faint, whiteSpace: "nowrap", py: 1 };
  const bodyCell = { fontFamily: MONO, fontSize: 12, whiteSpace: "nowrap", py: 0.75 };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {/* Status filter + totals for what's shown */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
        {[["all", orders.length], ...Object.entries(statusCounts)].map(([s, n]) => {
          const active = statusFilter === s;
          const st = s === "all" ? { color: C.info, bg: C.infoSoft, border: C.infoLine, label: "All" } : statusStyle(s);
          return (
            <Chip key={s} label={`${s === "all" ? "All" : s} · ${n}`} size="small" onClick={() => setStatusFilter(s)}
              sx={{
                fontWeight: 600, cursor: "pointer",
                bgcolor: active ? st.color : st.bg, color: active ? C.onBrand : st.color,
                border: `1px solid ${active ? st.color : st.border}`,
                "&:hover": { bgcolor: active ? st.color : st.bg },
              }} />
          );
        })}
        <Box sx={{ flex: 1 }} />
        <Typography sx={{ fontSize: 12, color: C.muted }}>
          Settlement <b style={{ color: C.ink2 }}>{fmt(totSettle)}</b>
          {" · "}Cost <b style={{ color: C.bad }}>{fmt(-totCost)}</b>
          {" · "}Net <b style={{ color: totNet >= 0 ? C.good : C.bad }}>{fmt(totNet)}</b>
        </Typography>
      </Box>

      {showSku && skuCounts.length > 1 && (
        <TextField select size="small" label="SKU" value={skuFilter} onChange={e => setSkuFilter(e.target.value)}
          sx={{ maxWidth: 360 }} SelectProps={{ native: true }} InputLabelProps={{ shrink: true }}>
          <option value="">All {skuCounts.length} SKUs · {allOrders.length} orders</option>
          {skuCounts.map(([k, n]) => <option key={k} value={k}>{k} · {n}</option>)}
        </TextField>
      )}

      {shown.slice(0, limit).map(o => {
        const st = statusStyle(o.status);
        return (
          <Box key={o.sub_order_no} sx={{ ...DS.card, overflow: "hidden" }}>
            {/* Order header */}
            <Box sx={{ px: 2, py: 1.25, display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap", bgcolor: C.subtle, borderBottom: `1px solid ${C.line}` }}>
              <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink }}>{o.sub_order_no}</Typography>
              {showSku && o.sku && (
                <Chip label={o.sku} size="small" onClick={() => setSkuFilter(o.sku)}
                  sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 11, bgcolor: C.warnSoft, color: C.warn, border: `1px solid ${C.warnLine}`, cursor: "pointer" }} />
              )}
              <Chip label={`${st.icon} ${o.status}`} size="small"
                sx={{ fontWeight: 600, fontSize: 11, bgcolor: st.bg, color: st.color, border: `1px solid ${st.border}` }} />
              <Typography sx={{ fontSize: 12, color: C.muted }}>
                Ordered {o.order_date || "—"} · Qty {o.quantity}{o.size ? ` · Size ${o.size}` : ""} · {o.payments.length} payment row{o.payments.length === 1 ? "" : "s"}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <Typography sx={{ fontSize: 12, color: C.muted }}>
                Settled <b style={{ color: C.ink2 }}>{fmt(num(o.total_settlement))}</b>
                {num(o.final_purchase_cost) !== 0 && (
                  <Tooltip title={`Item ${fmt(num(o.purchase_cost))} + packaging ${fmt(num(o.packaging_cost))} + GST ${fmt(num(o.tax_cost))}`}>
                    <span> · Cost <b style={{ color: C.bad }}>{fmt(-num(o.final_purchase_cost))}</b></span>
                  </Tooltip>
                )}
              </Typography>
              <PLChip value={num(o.net)} />
            </Box>
            {/* Every payment row for this order */}
            <Box sx={{ overflowX: "auto" }}>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {["Payment Date", "Status", "Transaction ID", ...visibleCols.map(c => c.label), "Final Settlement", "Note"].map((h, i) => (
                      <TableCell key={h} sx={{ ...headCell, textAlign: i >= 3 && h !== "Note" ? "right" : "left" }}>{h}</TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {o.payments.map(p => {
                    const note = [p.recovery_reason, p.claims_reason, p.compensation_reason].filter(Boolean).join(" · ");
                    const settle = num(p.final_settlement_amount);
                    return (
                      <TableRow key={p.id} sx={{ "&:hover": { bgcolor: "#FAFBFF" } }}>
                        <TableCell sx={bodyCell}>{p.payment_date || "—"}</TableCell>
                        <TableCell sx={{ ...bodyCell, fontWeight: 500, color: p.live_order_status ? statusStyle(p.live_order_status).color : C.faint }}>
                          {p.live_order_status || "Adjustment"}
                        </TableCell>
                        <TableCell sx={{ ...bodyCell, color: C.muted }}>{p.transaction_id || "—"}</TableCell>
                        {visibleCols.map(c => (
                          <TableCell key={c.key} sx={{ ...bodyCell, textAlign: "right", color: num(p[c.key]) < 0 ? C.bad : C.ink2 }}>
                            {moneyCell(p[c.key])}
                          </TableCell>
                        ))}
                        <TableCell sx={{ ...bodyCell, textAlign: "right", fontWeight: 600, color: settle >= 0 ? C.good : C.bad }}>
                          {fmt(settle)}
                        </TableCell>
                        <TableCell sx={{ fontSize: 11, color: C.muted, py: 0.75, minWidth: 120 }}>{note || "—"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Box>
          </Box>
        );
      })}
      {shown.length > limit && (
        <Button variant="outlined" onClick={() => setLimit(l => l + PAYMENTS_PAGE)} sx={{ alignSelf: "center", textTransform: "none", fontWeight: 600 }}>
          Show {Math.min(PAYMENTS_PAGE, shown.length - limit)} more · {limit} of {shown.length} shown
        </Button>
      )}
    </Box>
  );
}

// ── SKU Detail Modal ──────────────────────────────────────────────────────────
// sku: the SKU's row (null when a parent group is opened by itself); parent: {key, row}
// — every SKU under the same parent, merged — when it has one. The dialog shows either,
// and switches between the two.
function SKUDetailModal({ sku, parent, bizId, months, initialRange, initialMonth, initialScope, onOpenSku, onClose }) {
  const isMobile = useIsMobile();
  // The SKU's own business (combined view: the row's), and only its figures —
  // /profit/sku/ works out one SKU (or one parent) instead of every SKU like /profit/ does.
  const base = bizId ? `/api/business/${bizId}` : API;
  const [scope, setScope] = useState(sku ? (initialScope || "sku") : "parent");
  const isParent = scope === "parent";
  const subject = isParent ? { parent: parent.key } : { sku: sku.sku_id };
  const title = isParent ? parent.key : sku.sku_id;
  const rangeKey = (r) => `${r?.date_from || ""}|${r?.date_to || ""}`;
  const cacheKey = (sc, r) => `${sc}#${rangeKey(r)}`;
  // Figures already read, per SKU-or-parent and period: the page's own rows need no
  // call at all, and anything looked at once isn't read again while the dialog is open.
  const periodCache = useRef(new Map([
    ...(sku ? [[cacheKey("sku", initialRange), sku]] : []),
    ...(parent ? [[cacheKey("parent", initialRange), parent.row]] : []),
  ]));
  const paymentsCache = useRef({ sku: new Map(), parent: new Map() });
  const [selMonth, setSelMonth] = useState(initialMonth);
  const [range, setRange] = useState(initialRange || {});
  const [label, setLabel] = useState(
    initialMonth == null ? "All time"
      : initialMonth === "custom" ? `${initialRange?.date_from} → ${initialRange?.date_to}`
        : fmtMonth(initialMonth)
  );
  const [activeTab, setActiveTab] = useState("overview");
  const [fullView, setFullView] = useState(false);
  const [periodData, setPeriodData] = useState(() => periodCache.current.get(cacheKey(scope, initialRange)) || null);
  const [periodLoading, setPeriodLoading] = useState(false);
  const [periodError, setPeriodError] = useState("");
  const [monthlyBy, setMonthlyBy] = useState({ sku: null, parent: null });   // null: not read yet — read the first time Monthly History opens
  const monthly = monthlyBy[scope];
  const setMonthly = (v) => setMonthlyBy(m => ({ ...m, [scope]: v }));
  const [monthlyError, setMonthlyError] = useState("");

  useEffect(() => {
    const h = e => e.key === "Escape" && onClose();
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [onClose]);

  useEffect(() => {
    const k = cacheKey(scope, range);
    setPeriodError("");
    if (periodCache.current.has(k)) { setPeriodData(periodCache.current.get(k)); setPeriodLoading(false); return; }
    // A month picked from history that's already been read: its row is there.
    const ym = range.date_from?.slice(0, 7);
    const fromHistory = monthly && ym && rangeKey(toRange(ym)) === rangeKey(range) ? monthly.find(m => m.month === ym) : null;
    if (fromHistory) { periodCache.current.set(k, fromHistory.raw); setPeriodData(fromHistory.raw); setPeriodLoading(false); return; }
    const ctrl = new AbortController();
    setPeriodLoading(true); setPeriodData(null);
    const params = new URLSearchParams(subject);
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    fetch(`${base}/profit/sku/?${params}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { const row = d.row || {}; periodCache.current.set(k, row); setPeriodData(row); setPeriodLoading(false); })
      .catch(e => { if (e.name !== "AbortError") { setPeriodData({}); setPeriodError(e.message || "Failed"); setPeriodLoading(false); } });
    return () => ctrl.abort();
  }, [scope, rangeKey(range)]); // eslint-disable-line

  // Monthly History: read once, in one call, and only when that tab is opened.
  useEffect(() => {
    if (activeTab !== "history" || monthly) return;
    const ctrl = new AbortController();
    setMonthlyError("");
    fetch(`${base}/profit/sku/?${new URLSearchParams({ ...subject, months: 1 })}`, { signal: ctrl.signal })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => {
        const got = new Map((d.months || []).map(m => [m.month, m.row]));
        // Every month on file, as before — a month this SKU sold nothing in shows as empty.
        const all = [...new Set([...months, ...got.keys()])].sort();
        setMonthly(all.map(m => ({ month: m, raw: got.get(m) || {} })));
      })
      .catch(e => { if (e.name !== "AbortError") setMonthlyError(e.message || "Failed"); });
    return () => ctrl.abort();
  }, [activeTab, scope, monthly]); // eslint-disable-line
  const monthlyLoading = activeTab === "history" && !monthly && !monthlyError;

  // ── Derived ───────────────────────────────────────────────────────────────
  const d = periodData || {};
  const nDel = Number(d.delivered_count || 0);
  const nRet = Number(d.return_count || 0);
  const nRTO = Number(d.rto_count || 0);
  const nExchange = Number(d.exchange_count || 0);
  const nClaim = Number(d.claim_count || 0);
  const nOther = Number(d.other_count || 0);
  const nTotal = Number(d.order_count || 0) || (nDel + nRet + nRTO + nExchange + nClaim + nOther);
  const delQty = Number(d.delivered_quantity || 0);
  // Cost shown must be the ALL-IN cost the backend actually deducted
  // (item + packaging + GST). Using the raw item cost understated both this
  // column and the gross by exactly the packaging + GST.
  const delItemCost = Number(d.delivered_purchase_cost || 0);              // item × qty, ex-tax, ex-packaging
  const delCost = Number(d.delivered_final_purchase_cost ?? delItemCost);  // item + packaging + GST
  const delNet = Number(d.delivered_profit || 0);
  // Prefer the settlement the backend summed; fall back to profit + cost.
  const delGross = Number(d.delivered_total_settlement ?? (delNet + delCost));
  const retNet = Number(d.return_loss || 0);
  const rtoNet = Number(d.rto_loss || 0);
  const exchNet = Number(d.exchange_loss || 0); // fix: was exchange_net (always 0)
  const claimNet = Number(d.claim_loss || 0);
  const claimsRcv = Number(d.claims_total || 0);
  const otherNet = Number(d.other_net || 0);
  const nShipped = Number(d.shipped_count || 0);
  const shippedGross = Number(d.shipped_total_settlement || 0);
  const shippedCost = Number(d.shipped_final_purchase_cost ?? 0);
  const shippedProfit = Number(d.shipped_profit || 0);
  const pkgCost = Number(d.total_packaging_cost || 0);
  const taxCost = Number(d.total_tax_cost || 0);
  const totalNet = Number(d.net_profit || 0) || (delNet + retNet + rtoNet + exchNet + claimNet + otherNet);
  const unitCost = isParent ? 0 : Number(sku.one_unit_price || 0);
  const children = isParent ? (d.children || []) : [];
  const avgProfit = delQty > 0 ? delNet / delQty : null;

  const pos = totalNet >= 0;
  const drPct = pct(nDel, nTotal);
  const retPct = pct(nRet, nTotal);
  const rtoPct = pct(nRTO, nTotal);
  const excPct = pct(nExchange, nTotal);
  const clmPct = pct(nClaim, nTotal);

  const statusPieData = [
    { id: 0, value: nDel, label: "Delivered", color: C.good },
    { id: 1, value: nRet, label: "Return", color: C.bad },
    { id: 2, value: nRTO, label: "RTO", color: C.warn },
    { id: 3, value: nExchange, label: "Exchange", color: C.info },
    { id: 4, value: nClaim, label: "Claim", color: C.brand },
    { id: 5, value: nOther, label: "Other", color: C.faint },
  ].filter(x => x.value > 0);

  const plBarData = [
    { s: "Delivered", v: delNet },
    { s: "Return", v: retNet },
    { s: "RTO", v: rtoNet },
    ...(nExchange > 0 ? [{ s: "Exchange", v: exchNet }] : []),
    ...(nClaim > 0 ? [{ s: "Claim", v: claimNet }] : []),
    ...(nOther > 0 ? [{ s: "Other", v: otherNet }] : []),
  ];

  const monthlyChartData = (monthly || []).map(({ month, raw }) => ({
    month: fmtShort(month),
    Delivered: Number(raw.delivered_profit || 0),
    Return: Math.abs(Number(raw.return_loss || 0)),
    RTO: Math.abs(Number(raw.rto_loss || 0)),
  }));

  const settlementRows = [
    { ...STATUS.delivered, count: nDel, qty: delQty, gross: delGross, cost: delCost > 0 ? -delCost : null, net: delNet, note: `${delQty} units · cost incl. pkg + GST`, show: nDel > 0, netColor: "#059669" },
    { ...STATUS.return, count: nRet, qty: null, gross: null, cost: null, net: retNet, note: "pkg already deducted", show: nRet > 0, netColor: retNet >= 0 ? C.muted : C.bad },
    { ...STATUS.rto, count: nRTO, qty: null, gross: null, cost: null, net: rtoNet, note: "pkg already deducted", show: nRTO > 0, netColor: rtoNet >= 0 ? C.muted : C.warn },
    { ...STATUS.exchange, count: nExchange, qty: null, gross: null, cost: null, net: exchNet, note: "2×pkg deducted", show: nExchange > 0, netColor: exchNet >= 0 ? C.muted : C.info },
    { ...STATUS.claim, count: nClaim, qty: null, gross: claimsRcv || null, cost: claimsRcv ? -(claimsRcv - claimNet) : null, net: claimNet, note: claimsRcv > 0 ? `${fmt(claimsRcv)} received` : "item cost deducted", show: nClaim > 0, netColor: claimNet >= 0 ? C.good : C.brand },
    { ...STATUS.other, count: nOther, qty: null, gross: null, cost: null, net: otherNet, note: "cancelled / adj", show: nOther > 0, netColor: "#64748B" },
    { ...STATUS.shipped, count: nShipped, qty: null, gross: shippedGross || null, cost: shippedCost ? -shippedCost : null, net: shippedProfit, note: "in-transit — excluded from Total below", show: nShipped > 0, netColor: "#2563EB" },
  ].filter(r => r.show);

  const handleMonthSelect = (m, r) => {
    setSelMonth(m); setRange(r || {});
    setLabel(m == null ? "All time" : m === "custom" ? `${r.date_from} → ${r.date_to}` : fmtMonth(m));
  };

  const TABS = [
    { id: "overview", label: "Overview" },
    { id: "settlement", label: "Settlement" },
    { id: "payments", label: nTotal > 0 ? `Payments (${nTotal})` : "Payments" },
    { id: "charts", label: "Charts" },
    { id: "history", label: "Monthly History" },
  ];

  const accentColor = pos ? C.good : C.bad;

  return (
    <Dialog open maxWidth="lg" fullWidth fullScreen={fullView || isMobile} onClose={onClose}
      PaperProps={{ sx: { borderRadius: fullView || isMobile ? 0 : R.full, maxHeight: fullView || isMobile ? "none" : "94vh", overflow: "hidden", display: "flex", flexDirection: "column" } }}>

      {/* ── Gradient header ────────────────────────────────────────────────── */}
      <Box sx={{
        background: pos
          ? "linear-gradient(135deg,#ECFDF5 0%,#D1FAE5 100%)"
          : "linear-gradient(135deg,#FFF1F2 0%,#FFE4E6 100%)",
        px: 3, pt: 2.5, pb: 0,
        borderBottom: `2px solid ${pos ? C.goodLine : C.badLine}`,
        flexShrink: 0,
      }}>
        <Box sx={{ display: "flex", alignItems: "flex-start", gap: 2, mb: 1.5, flexWrap: "wrap" }}>
          <Box sx={{ flex: 1 }}>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap", mb: 1 }}>
              <Chip label={isParent ? `▦ ${title}` : title} sx={{
                fontFamily: MONO, fontWeight: 600, fontSize: 16,
                bgcolor: isParent ? C.infoSoft : C.warnSoft, color: isParent ? C.brand : C.warn,
                border: `1px solid ${isParent ? C.infoLine : C.warnLine}`,
                height: 32,
              }} />
              {isParent ? (
                <Typography sx={{ fontSize: 12, color: C.muted }}>
                  Parent · every SKU under it merged{children.length ? <> · <strong style={{ color: C.ink2 }}>{children.length} SKU{children.length === 1 ? "" : "s"}</strong> with orders in {label}</> : null}
                </Typography>
              ) : (
                <Typography sx={{ fontSize: 12, color: C.muted }}>
                  Unit cost: <strong style={{ color: C.ink2 }}>{fmt(unitCost)}</strong>
                </Typography>
              )}
              {/* One SKU, or its whole parent: the same tabs either way. */}
              {sku && parent && (
                <Box sx={{ display: "inline-flex", bgcolor: "rgba(255,255,255,0.7)", borderRadius: R.md, p: "3px", border: `1px solid ${C.line}`, maxWidth: "100%", minWidth: 0 }}>
                  {[{ id: "sku", label: "This SKU" }, { id: "parent", label: `Whole parent · ${parent.key}` }].map(o => (
                    <Box key={o.id} onClick={() => setScope(o.id)} sx={{
                      px: 1.5, py: 0.5, borderRadius: R.md, cursor: "pointer", maxWidth: 280, minWidth: 0, flexShrink: o.id === "sku" ? 0 : 1,
                      bgcolor: scope === o.id ? C.surface : "transparent",
                    }}>
                      <Typography noWrap sx={{ fontSize: 12, fontWeight: 600, color: scope === o.id ? C.ink : C.muted }}>{o.label}</Typography>
                    </Box>
                  ))}
                </Box>
              )}
            </Box>
            {!periodLoading && (
              <Box sx={{ display: "flex", alignItems: "baseline", gap: 1.5, flexWrap: "wrap" }}>
                <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 38, color: accentColor, lineHeight: 1 }}>
                  {pos ? "+" : ""}{fmt(totalNet)}
                </Typography>
                <Typography sx={{ fontSize: 13, color: C.faint }}>net P&L · {label}</Typography>
              </Box>
            )}
          </Box>
          <Tooltip title={fullView ? "Exit full view" : "Full view"}>
            <IconButton onClick={() => setFullView(v => !v)} sx={{ color: C.muted, fontSize: 20, "&:hover": { bgcolor: "rgba(0,0,0,0.06)" } }}>
              {fullView ? "" : ""}
            </IconButton>
          </Tooltip>
          <IconButton onClick={onClose} sx={{ color: C.muted, "&:hover": { bgcolor: "rgba(0,0,0,0.06)" } }}></IconButton>
        </Box>

        {/* Tab navigation — scrolls sideways on a phone */}
        <Box sx={{ display: "flex", overflowX: "auto", mx: { xs: -1, sm: 0 }, "& > *": { flexShrink: 0 } }}>
          {TABS.map(t => (
            <Box key={t.id} onClick={() => setActiveTab(t.id)} sx={{
              px: 2.5, py: 1.25, cursor: "pointer",
              borderBottom: activeTab === t.id ? `3px solid ${accentColor}` : "3px solid transparent",
            }}>
              <Typography sx={{
                fontSize: 13, fontWeight: activeTab === t.id ? 600 : 500,
                color: activeTab === t.id ? accentColor : C.muted,
              }}>{t.label}</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      {/* ── Period filter ──────────────────────────────────────────────────── */}
      <Box sx={{ px: 3, py: 1.5, bgcolor: C.subtle, borderBottom: `1px solid ${C.line}`, flexShrink: 0 }}>
        <MonthFilter months={months} selMonth={selMonth} onSelect={handleMonthSelect} />
      </Box>

      <DialogContent sx={{ p: 0, overflowY: "auto", flex: 1 }}>
        {periodError ? (
          <Box sx={{ p: 3 }}><Alert severity="error">Couldn't load {label}: {periodError}</Alert></Box>
        ) : periodLoading ? (
          <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", py: 10, gap: 2 }}>
            <Spinner />
            <Typography sx={{ color: C.faint, fontSize: 14 }}>Loading data for {label}…</Typography>
          </Box>
        ) : nTotal === 0 ? (
          <Box sx={{ textAlign: "center", py: 10 }}>
            <Typography sx={{ fontSize: 44, mb: 1.5 }}></Typography>
            <Typography sx={{ fontWeight: 600, fontSize: 20, mb: 0.5 }}>No orders for {label}</Typography>
            <Typography sx={{ color: C.faint }}>Select a different period above.</Typography>
          </Box>
        ) : (
          <Box sx={{ p: 3, display: "flex", flexDirection: "column", gap: 3 }}>

            {/* ── OVERVIEW ───────────────────────────────────────────────── */}
            {activeTab === "overview" && (
              <>
                {/* KPI strip */}
                <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
                  {[
                    { label: "Net P&L", value: fmt(totalNet), color: accentColor, accent: accentColor, big: true },
                    { label: "Total Orders", value: nTotal.toLocaleString(), color: C.info, accent: C.info },
                    { label: "Delivery Rate", value: `${drPct}%`, color: drPct >= 70 ? C.good : drPct >= 45 ? C.warn : C.bad, accent: drPct >= 70 ? C.good : drPct >= 45 ? C.warn : C.bad },
                    { label: "Units Delivered", value: delQty.toLocaleString(), color: C.good, accent: C.good },
                    ...(avgProfit != null ? [{ label: "Avg Profit / pc", value: fmt(avgProfit), color: avgProfit >= 0 ? C.good : C.bad, accent: avgProfit >= 0 ? C.good : C.bad }] : []),
                    { label: "Packaging Cost", value: fmt(pkgCost), color: C.warn, accent: C.warn },
                    { label: "GST on Items", value: fmt(taxCost), color: C.warn, accent: C.warn },
                  ].map(({ label: lbl, value, color, accent, big }) => (
                    <Box key={lbl} sx={{
                      flex: big ? "1 1 160px" : "1 1 100px",
                      bgcolor: C.surface, border: `1px solid ${C.line}`,
                      borderRadius: R.lg,
                      p: 1.75,
                    }}>
                      <Typography sx={DS.label}>{lbl}</Typography>
                      <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: big ? 24 : 20, color, mt: 0.75, lineHeight: 1 }}>
                        {value}
                      </Typography>
                    </Box>
                  ))}
                </Box>

                {/* Rate bars */}
                <Box sx={{ ...DS.card, p: 2.5 }}>
                  <SectionLabel>Order Outcome Rates · {nTotal} settled</SectionLabel>
                  <Box sx={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
                    {[
                      { label: "Delivered", p: drPct, count: nDel, color: C.good },
                      { label: "Return", p: retPct, count: nRet, color: C.bad },
                      { label: "RTO", p: rtoPct, count: nRTO, color: C.warn },
                      ...(nExchange > 0 ? [{ label: "Exchange", p: excPct, count: nExchange, color: C.info }] : []),
                      ...(nClaim > 0 ? [{ label: "Claim", p: clmPct, count: nClaim, color: C.brand }] : []),
                    ].map(r => (
                      <Box key={r.label} sx={{ flex: "1 1 160px" }}>
                        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", mb: 0.5 }}>
                          <Typography sx={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}>{r.label}</Typography>
                          <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: r.color }}>
                            {r.p}% <span style={{ fontSize: 11, fontWeight: 400, color: C.faint }}>({r.count})</span>
                          </Typography>
                        </Box>
                        <LinearProgress variant="determinate" value={r.p}
                          sx={{ height: 8, borderRadius: R.full, bgcolor: C.sunken, "& .MuiLinearProgress-bar": { bgcolor: r.color, borderRadius: R.full } }} />
                      </Box>
                    ))}
                  </Box>
                </Box>
                {isParent && children.length > 0 && (
                  <Box sx={{ ...DS.card, overflow: "hidden" }}>
                    <Box sx={{ px: 2.5, py: 1.5, borderBottom: `1px solid ${C.line}` }}>
                      <Typography sx={{ fontWeight: 600, fontSize: 14 }}>SKUs in this parent · {label}</Typography>
                      <Typography sx={{ fontSize: 12, color: C.faint }}>
                        What each SKU adds to the figures above{onOpenSku ? " · click a SKU to open it on its own" : ""}
                      </Typography>
                    </Box>
                    <Box sx={{ overflowX: "auto" }}>
                      <Table size="small">
                        <TableHead>
                          <TableRow sx={{ bgcolor: "#F8FAFC" }}>
                            {["SKU", "Orders", "✅ Del", "↩ Ret", "🔄 RTO", "Delivery %", "Units", "Avg / pc", "Share of P&L", "Net P&L"].map((h, i) => (
                              <TableCell key={h} sx={{ fontWeight: 600, fontSize: 11, color: C.faint, whiteSpace: "nowrap", py: 1.25, textAlign: i ? "right" : "left" }}>{h}</TableCell>
                            ))}
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {children.map(c => {
                            const net = Number(c.net_profit || 0);
                            const orders = Number(c.order_count || 0);
                            const units = Number(c.delivered_quantity || 0);
                            const share = totalNet ? (net / Math.abs(totalNet)) * 100 : 0;
                            const cell = { fontFamily: MONO, fontSize: 12, textAlign: "right", whiteSpace: "nowrap" };
                            return (
                              <TableRow key={c.sku_id} hover onClick={onOpenSku ? () => onOpenSku(c.sku_id) : undefined}
                                sx={{ cursor: onOpenSku ? "pointer" : "default" }}>
                                <TableCell sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 12, color: C.warn }}>{c.sku_id}</TableCell>
                                <TableCell sx={cell}>{orders}</TableCell>
                                <TableCell sx={{ ...cell, color: C.good }}>{c.delivered_count || "—"}</TableCell>
                                <TableCell sx={{ ...cell, color: C.bad }}>{c.return_count || "—"}</TableCell>
                                <TableCell sx={{ ...cell, color: C.warn }}>{c.rto_count || "—"}</TableCell>
                                <TableCell sx={cell}>{pct(Number(c.delivered_count || 0), orders)}%</TableCell>
                                <TableCell sx={cell}>{units || "—"}</TableCell>
                                <TableCell sx={cell}>{units ? fmt(Number(c.delivered_profit || 0) / units) : "—"}</TableCell>
                                <TableCell sx={{ ...cell, color: share < 0 ? C.bad : C.muted }}>{totalNet ? `${share.toFixed(0)}%` : "—"}</TableCell>
                                <TableCell sx={{ textAlign: "right" }}><PLChip value={net} /></TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </Box>
                  </Box>
                )}
              </>
            )}

            {/* ── SETTLEMENT ─────────────────────────────────────────────── */}
            {activeTab === "settlement" && (
              <Box sx={{ ...DS.card, overflow: "hidden" }}>
                <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${C.line}` }}>
                  <Typography sx={{ fontWeight: 600, fontSize: 16 }}>Settlement Breakdown</Typography>
                  <Typography sx={{ fontSize: 12, color: C.faint, mt: 0.25 }}>Period: {label}</Typography>
                </Box>
                <Box sx={{ overflowX: "auto" }}>
                  <Table>
                    <TableHead>
                      <TableRow sx={{ bgcolor: "#F8FAFC" }}>
                        {["Status", "Orders", "Qty", "Gross Settlement", "Purchase Cost", "Net P&L"].map((h, i) => (
                          <TableCell key={h} sx={{
                            fontWeight: 600, fontSize: 11,
                            color: C.faint,
                            borderBottom: `2px solid ${C.line}`,
                            textAlign: i >= 3 ? "right" : "left", py: 1.5,
                          }}>{h}</TableCell>
                        ))}
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {settlementRows.map(row => (
                        <TableRow key={row.label}
                          sx={{ "&:hover": { bgcolor: "#F8FAFC" } }}>
                          <TableCell sx={{ py: 1.5, pl: 2 }}>
                            <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
                              <Box sx={{
                                width: 32, height: 32, borderRadius: R.md,
                                bgcolor: row.bg, border: `1px solid ${row.border}`,
                                display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16,
                              }}>{row.icon}</Box>
                              <Box>
                                <Typography sx={{ fontWeight: 600, fontSize: 13 }}>{row.label}</Typography>
                                {row.note && <Typography sx={{ fontSize: 11, color: C.faint }}>{row.note}</Typography>}
                              </Box>
                            </Box>
                          </TableCell>
                          <TableCell sx={{ fontFamily: MONO, color: C.ink2 }}>{row.count.toLocaleString()}</TableCell>
                          <TableCell sx={{ fontFamily: MONO, color: C.faint }}>{row.qty != null ? row.qty : "—"}</TableCell>
                          <TableCell sx={{ textAlign: "right", fontFamily: MONO, color: C.ink2 }}>
                            {row.gross != null && row.gross !== 0 ? fmt(row.gross) : "—"}
                          </TableCell>
                          <TableCell sx={{ textAlign: "right", fontFamily: MONO, color: C.bad }}>
                            {row.cost != null && row.cost !== 0 ? fmt(row.cost) : "—"}
                          </TableCell>
                          <TableCell sx={{ textAlign: "right", pr: 2 }}>
                            <PLChip value={row.net} />
                          </TableCell>
                        </TableRow>
                      ))}
                      <TableRow sx={{ bgcolor: "#F8FAFC" }}>
                        <TableCell sx={{ fontWeight: 600, fontSize: 14, pl: 2, py: 1.75 }}>Total</TableCell>
                        <TableCell sx={{ fontFamily: MONO, fontWeight: 600 }}>{nTotal.toLocaleString()}</TableCell>
                        <TableCell sx={{ fontFamily: MONO, fontWeight: 600 }}>{delQty > 0 ? delQty : "—"}</TableCell>
                        <TableCell sx={{ textAlign: "right", fontFamily: MONO, fontWeight: 600 }}>{delGross > 0 ? fmt(delGross) : "—"}</TableCell>
                        <TableCell sx={{ textAlign: "right", fontFamily: MONO, fontWeight: 600, color: C.bad }}>{delCost > 0 ? fmt(-delCost) : "—"}</TableCell>
                        <TableCell sx={{ textAlign: "right", pr: 2 }}><PLChip value={totalNet} large /></TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </Box>
              </Box>
            )}

            {/* ── PAYMENTS ───────────────────────────────────────────────── */}
            {activeTab === "payments" && (
              <SKUPaymentsPanel key={scope} subject={subject} range={range} label={label} base={base}
                cache={paymentsCache.current[scope]} showSku={isParent} />
            )}

            {/* ── CHARTS ─────────────────────────────────────────────────── */}
            {activeTab === "charts" && (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <Box sx={{ display: "flex", gap: 2, flexWrap: "wrap" }}>
                  <Box sx={{ ...DS.card, p: 2.5, flex: "0 0 300px" }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Order Distribution</Typography>
                    <Typography sx={{ fontSize: 12, color: C.faint, mb: 1 }}>{nTotal} total orders</Typography>
                    <AppPieChart data={statusPieData} height={200} valueFormatter={(v) => v} />
                    <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", mt: 1 }}>
                      {statusPieData.map(s => (
                        <Chip key={s.label} label={`${s.label} ${pct(s.value, nTotal)}%`} size="small"
                          sx={{ bgcolor: "transparent", border: `1px solid ${s.color}`, color: s.color, fontWeight: 500, fontSize: 11 }} />
                      ))}
                    </Box>
                  </Box>
                  <Box sx={{ ...DS.card, p: 2.5, flex: "1 1 300px" }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Net P&L by Status</Typography>
                    <Typography sx={{ fontSize: 12, color: C.faint, mb: 1 }}>Green = profit · Red = loss</Typography>
                    <AppBarChart
                      dataset={plBarData}
                      indexKey="s"
                      series={[{ dataKey: "v", label: "Net P&L" }]}
                      diverging
                      valueFormatter={fmt}
                      height={230}
 />
                  </Box>
                </Box>
              </Box>
            )}

            {/* ── HISTORY ────────────────────────────────────────────────── */}
            {activeTab === "history" && (
              <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
                {monthlyError ? (
                  <Alert severity="error" action={<Button size="small" onClick={() => { setMonthlyError(""); setMonthly(null); }}>Retry</Button>}>
                    Couldn't load the monthly history: {monthlyError}
                  </Alert>
                ) : monthlyLoading ? (
                  <Box sx={{ textAlign: "center", py: 6 }}><Spinner size={28} /></Box>
                ) : (
                  <>
                    <Box sx={{ ...DS.card, p: 2.5 }}>
                      <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Monthly Trend — All Time</Typography>
                      <Typography sx={{ fontSize: 12, color: C.faint, mb: 1.5 }}>Delivered profit vs return & RTO losses</Typography>
                      <AppBarChart
                        dataset={monthlyChartData}
                        indexKey="month"
                        series={[
                          { dataKey: "Delivered", label: "Delivered +", color: C.good },
                          { dataKey: "Return", label: "Return −", color: C.bad },
                          { dataKey: "RTO", label: "RTO −", color: C.warn },
                        ]}
                        valueFormatter={fmt}
                        height={240}
 />
                    </Box>
                    <Box sx={{ ...DS.card, overflow: "hidden" }}>
                      <Box sx={{ px: 2.5, py: 1.5, borderBottom: `1px solid ${C.line}` }}>
                        <Typography sx={{ fontWeight: 600, fontSize: 14 }}>Month-by-Month Detail</Typography>
                      </Box>
                      <Box sx={{ overflowX: "auto" }}>
                        <Table size="small">
                          <TableHead>
                            <TableRow sx={{ bgcolor: "#F8FAFC" }}>
                              {["Month", "✅ Del", "↩ Ret", "🔄 RTO", "⚠ Claims", "Del. Profit", "Ret. Loss", "RTO Loss", "Exchange", "Claim Net", "Pkg Cost", "Net P&L"].map(h => (
                                <TableCell key={h} sx={{ fontWeight: 600, fontSize: 11, color: C.faint, whiteSpace: "nowrap", py: 1.25 }}>{h}</TableCell>
                              ))}
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            {(monthly || []).map(({ month, raw }) => {
                              const mNet = Number(raw.net_profit || 0);
                              const mDel = Number(raw.delivered_profit || 0);
                              const mRet = Number(raw.return_loss || 0);
                              const mRTO = Number(raw.rto_loss || 0);
                              const mExch = Number(raw.exchange_loss || 0); // fix: was exchange_net (always 0)
                              const mClm = Number(raw.claim_loss || 0);
                              const mPkg = Number(raw.total_packaging_cost || 0);
                              // Verify: mDel + mRet + mRTO + mExch + mClm === mNet (pkg already inside mDel)
                              const computedNet = mDel + mRet + mRTO + mExch + mClm;
                              return (
                                <TableRow key={month} sx={{ "&:hover": { bgcolor: "#F8FAFC" } }}>
                                  <TableCell sx={{ fontWeight: 600, whiteSpace: "nowrap", fontSize: 13 }}>{fmtShort(month)}</TableCell>
                                  <TableCell sx={{ color: C.good, fontFamily: MONO, fontSize: 12 }}>{raw.delivered_count || "—"}</TableCell>
                                  <TableCell sx={{ color: C.bad, fontFamily: MONO, fontSize: 12 }}>{raw.return_count || "—"}</TableCell>
                                  <TableCell sx={{ color: C.warn, fontFamily: MONO, fontSize: 12 }}>{raw.rto_count || "—"}</TableCell>
                                  <TableCell sx={{ color: C.brand, fontFamily: MONO, fontSize: 12 }}>{raw.claim_count || "—"}</TableCell>
                                  <TableCell sx={{ color: C.good, fontFamily: MONO, fontSize: 12 }}>{mDel !== 0 ? `+${fmt(mDel)}` : "—"}</TableCell>
                                  <TableCell sx={{ color: C.bad, fontFamily: MONO, fontSize: 12 }}>{mRet !== 0 ? fmt(mRet) : "—"}</TableCell>
                                  <TableCell sx={{ color: C.warn, fontFamily: MONO, fontSize: 12 }}>{mRTO !== 0 ? fmt(mRTO) : "—"}</TableCell>
                                  <TableCell sx={{ color: C.info, fontFamily: MONO, fontSize: 12 }}>{mExch !== 0 ? `${mExch >= 0 ? "+" : ""}${fmt(mExch)}` : "—"}</TableCell>
                                  <TableCell sx={{ color: C.brand, fontFamily: MONO, fontSize: 12 }}>{mClm !== 0 ? `${mClm >= 0 ? "+" : ""}${fmt(mClm)}` : "—"}</TableCell>
                                  <TableCell sx={{ color: C.warn, fontFamily: MONO, fontSize: 12 }}>{mPkg > 0 ? `−${fmt(mPkg)}` : "—"}</TableCell>
                                  <TableCell>
                                    <PLChip value={mNet} />
                                    {Math.abs(computedNet - mNet) > 0.5 && (
                                      <Tooltip title={`Computed: ${fmt(computedNet)} vs Backend: ${fmt(mNet)}`}>
                                        <Typography sx={{ fontSize: 11, color: C.bad, mt: 0.3 }}>mismatch</Typography>
                                      </Tooltip>
                                    )}
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </Box>
                    </Box>
                  </>
                )}
              </Box>
            )}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ── Low Margin Panel ──────────────────────────────────────────────────────────
const THRESHOLDS = [20, 30, 40, 50, 100];

function LowMarginPanel({ rows, threshold, setThreshold, onRowClick }) {
  const totalProfit = rows.reduce((a, s) => a + (s.delivered_profit || 0), 0);
  const totalQty = rows.reduce((a, s) => a + (s.delivered_quantity || 0), 0);
  const totalNetPL = rows.reduce((a, s) => a + s.net_profit, 0);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {/* Threshold selector */}
      <Box sx={{ ...DS.card, p: 2.5 }}>
        <Typography sx={{ fontWeight: 600, fontSize: 16, mb: 0.5 }}>Low Margin SKU Detector</Typography>
        <Typography sx={{ fontSize: 12, color: C.faint, mb: 1.5 }}>
          Flag SKUs where avg profit per delivered unit is below the threshold.
        </Typography>
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>
          <Typography sx={DS.label}>Threshold:</Typography>
          {THRESHOLDS.map(t => (
            <Button key={t} size="small" disableElevation
              variant={threshold === t ? "contained" : "outlined"} color="warning"
              onClick={() => setThreshold(t)}
              sx={{ borderRadius: R.md, fontFamily: MONO, fontWeight: 600, minWidth: 60, textTransform: "none" }}>
              &lt;₹{t}
            </Button>
          ))}
        </Box>
      </Box>

      {/* Summary strip */}
      <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap" }}>
        {[
          { label: `SKUs below ₹${threshold}/pc`, value: rows.length, color: C.warn, accent: C.warn },
          { label: "Units delivered", value: totalQty.toLocaleString(), color: C.info, accent: C.info },
          { label: "Delivered profit", value: fmt(totalProfit), color: totalProfit >= 0 ? C.good : C.bad, accent: totalProfit >= 0 ? C.good : C.bad },
          { label: "Net P&L incl. returns", value: fmt(totalNetPL), color: totalNetPL >= 0 ? C.good : C.bad, accent: totalNetPL >= 0 ? C.good : C.bad },
        ].map(item => (
          <Box key={item.label} sx={{ ...DS.card, p: 2, flex: "1 1 150px" }}>
            <Typography sx={DS.label}>{item.label}</Typography>
            <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 24, color: item.color, mt: 0.75 }}>{item.value}</Typography>
          </Box>
        ))}
      </Box>

      {rows.length === 0 ? (
        <Box sx={{ ...DS.card, textAlign: "center", py: 8 }}>
          <Typography sx={{ fontSize: 36, mb: 1 }}></Typography>
          <Typography sx={{ fontWeight: 600, fontSize: 20, mb: 0.5 }}>All Clear!</Typography>
          <Typography sx={{ color: C.faint }}>No SKUs earning below ₹{threshold}/piece.</Typography>
        </Box>
      ) : (
        <Box sx={{ ...DS.card, overflow: "hidden" }}>
          {/* Header row */}
          <Box sx={{ display: "flex", bgcolor: C.subtle, borderBottom: `2px solid ${C.line}`, px: 2.5, py: 1.25, gap: 1 }}>
            {["SKU", "Unit Cost", "Avg Settle/pc", "Avg Profit/pc", "Units", "Del. Profit", "Return Rate", "Net P&L"].map((h, i) => (
              <Typography key={h} sx={{
                ...DS.label,
                flex: i === 0 ? "1 1 150px" : i === 3 ? "0 0 130px" : "1 1 90px",
                textAlign: i >= 1 ? "right" : "left",
              }}>{h}</Typography>
            ))}
            <Box sx={{ width: 44 }} />
          </Box>

          {rows.map(s => {
            const avg = s.avg_profit_per_piece;
            const avgSettle = s.avg_settlement_per_piece;
            const cost = Number(s.one_unit_price || 0);
            const qty = Number(s.delivered_quantity || 0);
            const dPft = Number(s.delivered_profit || 0);
            const nDel = Number(s.delivered_count || 0);
            const nRet = Number(s.return_count || 0);
            const nRTO = Number(s.rto_count || 0);
            const tot = nDel + nRet + nRTO;
            const retRt = tot > 0 ? Math.round((nRet + nRTO) / tot * 100) : 0;
            const pctT = avg / threshold;
            const sev = pctT < 0.4 ? "crit" : pctT < 0.7 ? "warn" : "ok";
            const rowBg = { crit: "#FFF1F2", warn: "#FFFBEB", ok: "#F0FDF4" }[sev];
            const leftBorder = { crit: "#E11D48", warn: "#D97706", ok: "#059669" }[sev];

            return (
              <Box key={s.sku_id} onClick={() => onRowClick(s)} sx={{
                display: "flex", alignItems: "center", px: 2.5, py: 1.5, gap: 1,
                bgcolor: rowBg, borderBottom: `1px solid ${C.line}`,
                cursor: "pointer",
                "&:hover": { filter: "brightness(0.97)" },
              }}>
                <Box sx={{ flex: "1 1 150px" }}>
                  <Chip label={s.sku_id} size="small" sx={{
                    fontFamily: MONO, fontWeight: 600, fontSize: 11,
                    bgcolor: C.brandSoft, color: C.brand, border: `1px solid ${C.brandLine}`, maxWidth: "100%",
                  }} />
                  <Typography sx={{ fontSize: 11, color: C.faint, mt: 0.3 }}>{nDel} delivered</Typography>
                </Box>
                <Typography sx={{ fontFamily: MONO, flex: "1 1 90px", textAlign: "right", color: C.ink2, fontSize: 13 }}>{fmt(cost)}</Typography>
                <Typography sx={{ fontFamily: MONO, flex: "1 1 90px", textAlign: "right", color: C.info, fontSize: 13 }}>{avgSettle != null ? fmt(avgSettle) : "—"}</Typography>
                <Box sx={{ flex: "0 0 130px", textAlign: "right" }}>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 16, color: leftBorder }}>
                    {avg < 0 ? "" : "+"}{fmt(avg)}
                  </Typography>
                  <Typography sx={{ fontSize: 11, color: C.faint }}>₹{(threshold - avg).toFixed(0)} below limit</Typography>
                </Box>
                <Typography sx={{ fontFamily: MONO, flex: "1 1 90px", textAlign: "right", fontSize: 13 }}>{qty}</Typography>
                <Typography sx={{ fontFamily: MONO, flex: "1 1 90px", textAlign: "right", fontSize: 13, color: dPft >= 0 ? C.good : C.bad }}>{fmt(dPft)}</Typography>
                <Box sx={{ flex: "1 1 90px", textAlign: "right" }}>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: retRt > 30 ? C.bad : retRt > 15 ? C.warn : C.muted }}>{retRt}%</Typography>
                  <Typography sx={{ fontSize: 11, color: C.faint }}>{nRet + nRTO} back</Typography>
                </Box>
                <PLChip value={s.net_profit} />
                <Tooltip title="View full analysis">
                  <IconButton size="small" sx={{ color: C.lineStrong, width: 44, "&:hover": { color: C.info, bgcolor: "#EFF6FF" } }}></IconButton>
                </Tooltip>
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}

// ── Missing SKUs panel ───────────────────────────────────────────────────────
function AddPriceDialog({ skuId, onClose, onSaved }) {
  const [form, setForm] = useState({ item_price: "", packaging_cost: "", tax_percent: "", final_price: "" });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  const computedFinal = (() => {
    const ip = parseFloat(form.item_price) || 0;
    const pc = parseFloat(form.packaging_cost) || 0;
    const tax = parseFloat(form.tax_percent) || 0;
    if (!ip) return "";
    return (ip * (1 + tax / 100) + pc).toFixed(2);
  })();

  const field = (k, label, required, type = "number", adornment = "₹") => (
    <TextField
      key={k} label={label} size="small" type={type} fullWidth required={required}
      value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))}
      InputProps={adornment ? { startAdornment: <InputAdornment position="start">{adornment}</InputAdornment> } : undefined}
      sx={{ "& .MuiOutlinedInput-root": { borderRadius: R.md } }}
 />
  );

  const handleSave = async () => {
    if (!form.item_price) { setErr("Item price is required."); return; }
    setSaving(true); setErr("");
    const payload = {
      sku_id: skuId,
      item_price: form.item_price || null,
      packaging_cost: form.packaging_cost || null,
      tax_percent: form.tax_percent || null,
      final_price: form.final_price || computedFinal || null,
    };
    const r = await fetch(`${API}/final-prices/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (r.ok) { onSaved(skuId); }
    else { const d = await r.json(); setErr(d.detail || d.sku_id?.[0] || "Save failed"); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ fontWeight: 600, fontSize: 16, pb: 1 }}>
        Add Pricing — <span style={{ fontFamily: MONO, color: C.warn }}>{skuId}</span>
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: "14px", pt: "12px !important" }}>
        {err && <Alert severity="error" sx={{ fontSize: 12 }}>{err}</Alert>}
        {field("item_price", "Item / Purchase Price", true)}
        {field("packaging_cost", "Packaging Cost", false)}
        {field("tax_percent", "Tax %", false, "number", "%")}
        <Box sx={{ display: "flex", alignItems: "center", gap: "8px" }}>
          {field("final_price", "Final / Listed Price (MSP)", false)}
          {computedFinal && (
            <Tooltip title="Auto-calculated from item price + tax + packaging">
              <Button size="small" variant="outlined" sx={{ whiteSpace: "nowrap", fontSize: 11, textTransform: "none", borderRadius: R.md }}
                onClick={() => setForm(f => ({ ...f, final_price: computedFinal }))}>
                Use {computedFinal}
              </Button>
            </Tooltip>
          )}
        </Box>
        <Typography sx={{ fontSize: 11, color: C.faint }}>
          Final price = item × (1 + tax%) + packaging · Can be overridden manually
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: "24px", pb: "16px", gap: "8px" }}>
        <Button onClick={onClose} variant="outlined" color="inherit">Cancel</Button>
        <Button onClick={handleSave} disabled={saving} variant="contained"
          sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md }}>
          {saving ? "Saving…" : "Save Price"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function LinkToParentDialog({ skuId, onClose, onSaved }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [selected, setSelected] = useState(null);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const timerRef = useRef(null);

  const doSearch = useCallback(async (q) => {
    if (!q || q.length < 1) { setResults([]); return; }
    setSearching(true);
    const r = await fetch(`${API}/parent-prices/?search=${encodeURIComponent(q)}`);
    if (r.ok) {
      const d = await r.json();
      setResults(d.results || []);
    }
    setSearching(false);
  }, []);

  useEffect(() => {
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => doSearch(search), 300);
    return () => clearTimeout(timerRef.current);
  }, [search, doSearch]);

  const handleSave = async () => {
    if (!selected) { setErr("Please select a parent."); return; }
    setSaving(true); setErr("");
    const payload = {
      sku_id: skuId,
      parent: selected.item_id,
      item_price: selected.item_price,
      packaging_cost: selected.packaging_cost,
      tax_percent: selected.tax_percent,
      final_price: selected.final_price,
    };
    const r = await fetch(`${API}/final-prices/`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    setSaving(false);
    if (r.ok) { onSaved(skuId); }
    else { const d = await r.json(); setErr(d.detail || d.sku_id?.[0] || "Link failed"); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontWeight: 600, fontSize: 16, pb: 1 }}>
        Link to Parent — <span style={{ fontFamily: MONO, color: C.warn }}>{skuId}</span>
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: "14px", pt: "12px !important" }}>
        {err && <Alert severity="error" sx={{ fontSize: 12 }}>{err}</Alert>}
        <Typography sx={{ fontSize: 12, color: C.muted }}>
          The SKU will inherit all pricing from the selected parent (item price, tax, packaging, final price). Future parent price changes will update this SKU automatically.
        </Typography>
        <TextField
          label="Search parent ID" size="small" fullWidth
          value={search} onChange={e => setSearch(e.target.value)}
          placeholder="e.g. PARENT-123"
          InputProps={{ startAdornment: <InputAdornment position="start"></InputAdornment> }}
          sx={{ "& .MuiOutlinedInput-root": { borderRadius: R.md } }}
 />
        {searching && <LinearProgress sx={{ borderRadius: 2 }} />}

        {/* Results list */}
        {results.length > 0 && (
          <Box sx={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden" }}>
            {results.map(p => (
              <Box key={p.item_id}
                onClick={() => setSelected(p)}
                sx={{
                  px: "14px", py: "10px", cursor: "pointer",
                  background: selected?.item_id === p.item_id ? C.infoSoft : C.surface,
                  borderLeft: `3px solid ${selected?.item_id === p.item_id ? C.info : "transparent"}`,
                  borderBottom: `1px solid ${C.line}`,
                  "&:hover": { background: C.subtle },
                  "&:last-child": { borderBottom: 0 },
                }}
 >
                <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: C.ink }}>
                    {p.item_id}
                  </Typography>
                  <Box sx={{ display: "flex", gap: "10px", fontSize: 12, color: C.muted }}>
                    {p.item_price != null && <span>Cost: <strong>₹{p.item_price}</strong></span>}
                    {p.final_price != null && <span>MSP: <strong>₹{p.final_price}</strong></span>}
                    {p.tax_percent != null && <span>Tax: <strong>{p.tax_percent}%</strong></span>}
                    {p.packaging_cost != null && <span>Pkg: <strong>₹{p.packaging_cost}</strong></span>}
                  </Box>
                </Box>
                {p.sku_ids?.length > 0 && (
                  <Typography sx={{ fontSize: 11, color: C.faint, mt: "3px" }}>
                    {p.sku_ids.length} SKU{p.sku_ids.length > 1 ? "s" : ""} linked: {p.sku_ids.slice(0, 3).join(", ")}{p.sku_ids.length > 3 ? ` +${p.sku_ids.length - 3} more` : ""}
                  </Typography>
                )}
              </Box>
            ))}
          </Box>
        )}
        {search.length > 0 && !searching && results.length === 0 && (
          <Typography sx={{ fontSize: 12, color: C.faint, textAlign: "center", py: "10px" }}>No parents found for "{search}"</Typography>
        )}

        {selected && (
          <Alert severity="success" sx={{ fontSize: 12 }}>
            Selected: <strong>{selected.item_id}</strong> — pricing will be copied automatically
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: "24px", pb: "16px", gap: "8px" }}>
        <Button onClick={onClose} variant="outlined" color="inherit">Cancel</Button>
        <Button onClick={handleSave} disabled={saving || !selected} variant="contained" color="primary"
          sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md }}>
          {saving ? "Linking…" : "Link to Parent"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ── Parent-level Meesho stock update ─────────────────────────────────────────
// "Stop selling this whole product, now." A parent SKU is listed on Meesho as
// several catalogs/variations, each its own line in Meesho's bulk inventory
// template keyed by catalog + product + variation id — identifiers nobody can
// retype without error. This builds that sheet for every SKU under one parent,
// with one stock number applied across all of them: 0 to take it off sale, or a
// real quantity to put it back.
//
// The SKU list comes from the server (every child on file), NOT from the rows on
// screen — the analysis table is date-filtered, and a SKU with no sales in the
// chosen window is exactly the one you still need in the sheet when pulling a
// product.
function StockUpdateDialog({ parentId, onClose, notify }) {
  const [plan, setPlan] = useState(null);
  const [loadErr, setLoadErr] = useState("");
  const [mode, setMode] = useState("zero"); // "zero" | "qty"
  const [qty, setQty] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setPlan(null); setLoadErr("");
    fetch(`${API}/meesho-inventory/stock-sheet/preview/?parent_id=${encodeURIComponent(parentId)}`,
      { signal: ctrl.signal })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.detail || d.error || `Could not load (${r.status}).`);
        return d;
      })
      .then(setPlan)
      .catch((e) => { if (e.name !== "AbortError") setLoadErr(e.message); });
    return () => ctrl.abort();
  }, [parentId]);

  const stockCount = mode === "zero" ? 0 : qty;
  const ready = plan ? plan.rows_ready > 0 : false;

  const download = async () => {
    if (mode === "qty" && !String(qty).trim()) { setErr("Enter a quantity."); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch(`${API}/meesho-inventory/stock-sheet/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_id: parentId, stock_count: stockCount }),
      });
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        setErr(d.error || d.detail || `Could not build the sheet (${r.status}).`);
        return;
      }
      const written = r.headers.get("X-Rows-Written");
      const skus = r.headers.get("X-Skus-Written");
      const missing = Number(r.headers.get("X-Skus-Missing") || 0);
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${Number(stockCount) === 0 ? "stop" : `stock${stockCount}`}_${parentId.replace(/[^A-Za-z0-9._-]+/g, "_")}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      notify?.(
        `Sheet ready — ${written} line(s) across ${skus} SKU(s)` +
        (missing ? `, ${missing} SKU(s) left out (not in the Meesho inventory on file).` : ".")
      );
      onClose();
    } catch {
      setErr("Could not build the sheet — network error.");
    } finally { setBusy(false); }
  };

  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle sx={{ fontWeight: 600, fontSize: 16, pb: 1 }}>
        Meesho stock update — <span style={{ color: C.warn }}>{parentId}</span>
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: "14px", pt: "12px !important" }}>
        {loadErr && <Alert severity="error" sx={{ fontSize: 12 }}>{loadErr}</Alert>}
        {err && <Alert severity="error" sx={{ fontSize: 12 }}>{err}</Alert>}

        {!plan && !loadErr && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 2 }}>
            <Spinner size={18} />
            <Typography sx={{ fontSize: 13, color: C.faint }}>Looking up this parent's SKUs…</Typography>
          </Box>
        )}

        {plan && (
          <>
            <Box sx={{ display: "flex", gap: 3, flexWrap: "wrap" }}>
              <Box>
                <Typography sx={DS.label}>SKUs under parent</Typography>
                <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 20 }}>{plan.sku_count}</Typography>
              </Box>
              <Box>
                <Typography sx={DS.label}>Sheet lines</Typography>
                <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color: C.good }}>
                  {plan.rows_ready}
                </Typography>
              </Box>
              {plan.missing?.length > 0 && (
                <Box>
                  <Typography sx={DS.label}>Not on Meesho file</Typography>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 20, color: C.warn }}>
                    {plan.missing.length}
                  </Typography>
                </Box>
              )}
            </Box>

            {plan.rows_ready > plan.sku_count && (
              <Typography sx={{ fontSize: 12, color: C.faint }}>
                More lines than SKUs because Meesho lists some of these under more than one
                variation — each variation is its own line in the template.
              </Typography>
            )}

            {!ready && (
              <Alert severity="warning" sx={{ fontSize: 12 }}>
                None of this parent's SKUs are in the Meesho inventory on file. Upload the
                inventory sheet on the <b>Meesho Stock</b> tab first, then come back.
              </Alert>
            )}

            {plan.missing?.length > 0 && ready && (
              <Alert severity="warning" sx={{ fontSize: 12 }}>
                Left out of the sheet (no Meesho catalog row on file):{" "}
                <Box component="span" sx={{ fontFamily: MONO }}>{plan.missing.join(", ")}</Box>
              </Alert>
            )}

            {/* What to set */}
            <Box>
              <Typography sx={{ ...DS.label, mb: 1 }}>Set stock to</Typography>
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", alignItems: "center" }}>
                <Button
                  onClick={() => setMode("zero")}
                  variant={mode === "zero" ? "contained" : "outlined"}
                  color={mode === "zero" ? "error" : "inherit"}
                  sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md }}
 >
                  0 — stop selling
                </Button>
                <Button
                  onClick={() => setMode("qty")}
                  variant={mode === "qty" ? "contained" : "outlined"}
                  color={mode === "qty" ? "primary" : "inherit"}
                  sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md }}
 >
                  A quantity
                </Button>
                {mode === "qty" && (
                  <TextField
                    size="small" type="number" autoFocus value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && ready) download(); }}
                    placeholder="e.g. 50"
                    inputProps={{ min: 0, step: 1 }}
                    sx={{ width: 130, "& .MuiOutlinedInput-root": { borderRadius: R.md } }}
 />
                )}
              </Box>
            </Box>

            <Typography sx={{ fontSize: 12, color: C.faint }}>
              {mode === "zero"
                ? "Every line gets YOUR STOCK COUNT = 0, which is how Meesho takes a product off sale."
                : "Every line gets the same quantity. This is the stock each variation is set to, not an amount added."}
              {" "}Download, then upload the file on Meesho's bulk inventory page — nothing is sent to Meesho from here.
            </Typography>

            {/* What is in the sheet */}
            {ready && (
              <Box sx={{ border: `1px solid ${C.line}`, borderRadius: R.md, overflow: "hidden", maxHeight: 220, overflowY: "auto" }}>
                <Table size="small" stickyHeader>
                  <TableHead>
                    <TableRow>
                      <TableCell sx={{ fontWeight: 600, fontSize: 11 }}>SKU</TableCell>
                      <TableCell sx={{ fontWeight: 600, fontSize: 11 }}>Catalog ID</TableCell>
                      <TableCell sx={{ fontWeight: 600, fontSize: 11 }}>Variation</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 600, fontSize: 11 }}>Now</TableCell>
                      <TableCell align="right" sx={{ fontWeight: 600, fontSize: 11 }}>After</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {plan.matched.flatMap((m) =>
                      m.variations.map((v, i) => (
                        <TableRow key={`${m.sku_id}-${v.catalog_id}-${v.variation_id}-${i}`}>
                          <TableCell sx={{ fontFamily: MONO, fontSize: 12 }}>
                            {i === 0 ? m.sku_id : ""}
                          </TableCell>
                          <TableCell sx={{ fontFamily: MONO, fontSize: 12 }}>{v.catalog_id}</TableCell>
                          <TableCell sx={{ fontSize: 12 }}>{v.variation}</TableCell>
                          <TableCell align="right" sx={{ fontFamily: MONO, fontSize: 12, color: C.faint }}>
                            {v.system_stock_count}
                          </TableCell>
                          <TableCell align="right" sx={{
                            fontFamily: MONO, fontSize: 12, fontWeight: 600,
                            color: Number(stockCount) === 0 ? C.bad : C.good,
                          }}>
                            {mode === "qty" && !String(qty).trim() ? "—" : Number(stockCount)}
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </Box>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: "24px", pb: "16px", gap: "8px" }}>
        <Button onClick={onClose} variant="outlined" color="inherit">Cancel</Button>
        <Button
          onClick={download} disabled={busy || !ready}
          variant="contained" color={mode === "zero" ? "error" : "primary"}
          sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md }}
 >
          {busy ? "Building…" : Number(stockCount) === 0 ? "Download stop-sale sheet" : "Download stock sheet"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function MissingSkuPanel({ missingSkus, ordersCount, onResolved }) {
  const [open, setOpen] = useState(true);
  const [resolved, setResolved] = useState(new Set());
  const [addDialog, setAddDialog] = useState(null); // skuId
  const [linkDialog, setLinkDialog] = useState(null); // skuId

  if (!missingSkus?.length) return null;
  const pending = missingSkus.filter(s => !resolved.has(s));
  if (pending.length === 0) return null;

  const handleSaved = (skuId) => {
    setResolved(prev => new Set([...prev, skuId]));
    setAddDialog(null);
    setLinkDialog(null);
    onResolved?.();
  };

  return (
    <>
      {addDialog && <AddPriceDialog skuId={addDialog} onClose={() => setAddDialog(null)} onSaved={handleSaved} />}
      {linkDialog && <LinkToParentDialog skuId={linkDialog} onClose={() => setLinkDialog(null)} onSaved={handleSaved} />}

      <Box sx={{ border: `1px solid ${C.warnLine}`, borderRadius: R.lg, overflow: "hidden", mb: 0 }}>
        {/* Header */}
        <Box
          onClick={() => setOpen(o => !o)}
          sx={{
            display: "flex", alignItems: "center", gap: "10px", cursor: "pointer",
            background: C.warnSoft, px: "16px", py: "12px", userSelect: "none"
          }}
 >
          <Typography sx={{ fontSize: 16, lineHeight: 1 }}></Typography>
          <Box sx={{ flex: 1 }}>
            <Typography sx={{ fontWeight: 600, fontSize: 14, color: C.warn }}>
              {pending.length} SKU{pending.length > 1 ? "s" : ""} with no unit price (missing or ₹0)
            </Typography>
            <Typography sx={{ fontSize: 12, color: C.warn }}>
              {ordersCount} order{ordersCount !== 1 ? "s" : ""} excluded from profit calculations · Add a price or link to a parent SKU to fix
            </Typography>
          </Box>
          <Typography sx={{ fontSize: 12, color: C.warn, fontWeight: 500 }}>{open ? "Hide ▲" : "Show ▼"}</Typography>
        </Box>

        {/* Table */}
        <Collapse in={open}>
          <Box sx={{ background: C.surface, borderTop: `1px solid ${C.warnLine}`, overflowX: "auto" }}>
            <Table size="small" sx={{ borderCollapse: "collapse" }}>
              <TableHead>
                <TableRow sx={{ background: C.warnSoft }}>
                  <TableCell sx={{ py: "8px", px: "16px", fontSize: 11, fontWeight: 600, color: C.warn, width: "50%" }}>
                    SKU ID
                  </TableCell>
                  <TableCell sx={{ py: "8px", px: "16px", fontSize: 11, fontWeight: 600, color: C.warn }}>
                    Actions
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {pending.map(sku => (
                  <TableRow key={sku} sx={{ borderTop: `1px solid ${C.warnLine}`, "&:hover": { background: C.warnSoft } }}>
                    <TableCell sx={{ py: "10px", px: "16px" }}>
                      <Badge tone="warn">
                        {sku}
                      </Badge>
                    </TableCell>
                    <TableCell sx={{ py: "8px", px: "16px" }}>
                      <Box sx={{ display: "flex", gap: "8px" }}>
                        <Button size="small" variant="contained" disableElevation
                          onClick={() => setAddDialog(sku)}
                          sx={{
                            textTransform: "none", fontWeight: 600, fontSize: 12, borderRadius: R.sm,
                            background: C.good, "&:hover": { background: C.good }
                          }}>
                          + Add Price
                        </Button>
                        <Button size="small" variant="outlined"
                          onClick={() => setLinkDialog(sku)}
                          sx={{
                            textTransform: "none", fontWeight: 600, fontSize: 12, borderRadius: R.sm,
                            borderColor: C.info, color: C.info, "&:hover": { background: C.infoSoft }
                          }}>
                          Link to Parent
                        </Button>
                      </Box>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        </Collapse>
      </Box>
    </>
  );
}

// ── Main tab ──────────────────────────────────────────────────────────────────
function MeeshoSKUAnalysisTab() {
  const { range, label, months, mode: globalMode, selectedMonth: globalMonth } = useDateFilter();
  const { businesses, activeBusinessId } = useBusiness();
  const combined = useCombinedView();
  const combinedIds = combined.active ? combined.selectedIds : null;
  const [allData, setAllData] = useState([]);
  const [pauseAsk, setPauseAsk] = useState(null);      // {row, pause, bizId, bizName} — the confirm dialog
  const [profitSummary, setProfitSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState("all");
  const [sel, setSel] = useState(null);                 // {sku, parent, scope} — the detail dialog
  const [marginThreshold, setMarginThreshold] = useState(50);
  const [reloadTick, setReloadTick] = useState(0);
  const [groupBy, setGroupBy] = useState("sku"); // "sku" | "parent"
  const [drillParent, setDrillParent] = useState(null); // parent key while looking at one group's children
  const [stockParent, setStockParent] = useState(null); // parent whose Meesho stock sheet is being built
  const [stockMsg, setStockMsg] = useState("");

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true); setProfitSummary(null); setAllData([]);
    const params = new URLSearchParams();
    if (range.date_from) params.set("date_from", range.date_from);
    if (range.date_to) params.set("date_to", range.date_to);
    // Combined mode: fan out to every ticked business and merge (see
    // lib/combinedMerge.js) — sku_wise_profit is merged as "identity-keyed",
    // so the same SKU code in two different businesses stays two rows, each
    // tagged with which business it's from, never summed into one.
    const urls = combinedIds
      ? combinedIds.map((id) => `/api/business/${id}/profit/?${params}`)
      : [`${API}/profit/?${params}`];
    Promise.all(urls.map((u) => fetch(u, { signal: ctrl.signal }).then((r) => r.json())))
      .then(profits => {
        const bizList = combinedIds ? combinedIds.map((id) => businesses.find((b) => b.id === id)) : null;
        const d = combinedIds ? mergeProfitResponses(profits, bizList) : profits[0];
        setProfitSummary(d);
        const raw = d.sku_wise_profit || {};
        const prepared = Object.keys(raw)
          .filter(key => (raw[key]._sku_id ?? key) !== "__unattributed__")
          .map(key => {
            const skuRaw = raw[key];
            const delPft = Number(skuRaw.delivered_profit || 0);
            const delQty = Number(skuRaw.delivered_quantity || 0);
            // Same reasoning as the detail view: settlement = profit + the
            // all-in cost that was deducted, not just the raw item cost.
            const delCost = Number(skuRaw.delivered_final_purchase_cost ?? skuRaw.delivered_purchase_cost ?? 0);
            const avg_profit_per_piece = delQty > 0 ? delPft / delQty : null;
            const avg_settlement_per_piece = delQty > 0 ? (delPft + delCost) / delQty : null;
            return {
              // id stays unique even when two businesses share a SKU code —
              // `key` is already business-qualified for combined mode (see
              // mergeBusinessJson's identity-keyed merge); sku_id is just the
              // clean value shown on screen.
              id: key, sku_id: skuRaw._sku_id ?? key, ...skuRaw,
              business: skuRaw._business,
              net_profit: Number(skuRaw.net_profit ?? (delPft + Number(skuRaw.return_loss || 0) + Number(skuRaw.rto_loss || 0) + Number(skuRaw.exchange_loss || 0) + Number(skuRaw.claim_loss || 0))),
              avg_profit_per_piece,
              avg_settlement_per_piece,
            };
          }).sort((a, b) => b.net_profit - a.net_profit);
        setAllData(prepared); setLoading(false);
      })
      .catch(e => { if (e.name !== "AbortError") setLoading(false); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(range), reloadTick, combinedIds?.join(",")]);

  // Rolls every child SKU under its parent's item_id (or, for a SKU with no
  // parent on file, under itself — a "group of one" rather than a special
  // ungrouped bucket, so every row still shows up somewhere). Numeric fields
  // are summed generically — the backend's per-status buckets (delivered/
  // return/rto/claim/exchange × count/quantity/cost/…) are too numerous and
  // too likely to change to hand-list here — the two per-unit averages are
  // recomputed from the summed totals afterward instead of being summed
  // themselves, since averaging averages would be meaningless.
  const groupedData = useMemo(() => {
    const groups = {};
    for (const row of allData) {
      // Combined mode: two businesses can legitimately name a parent the
      // same thing, so the grouping key (not the displayed name) carries the
      // business too — otherwise their SKUs would wrongly merge into one group.
      const displayKey = row.parent_item_id || row.sku_id;
      const key = row.business ? `${row.business}::${displayKey}` : displayKey;
      if (!groups[key]) {
        groups[key] = { id: key, sku_id: displayKey, parent_item_id: row.parent_item_id || null, business: row.business,
                        _business_id: row._business_id, is_group: true, child_count: 0, _children: [] };
      }
      const g = groups[key];
      g.child_count += 1;
      g._children.push(row.sku_id);
      for (const [field, value] of Object.entries(row)) {
        if (typeof value === "number" && field !== "avg_profit_per_piece" && field !== "avg_settlement_per_piece" && field !== "_business_id") {
          g[field] = (g[field] || 0) + value;
        }
      }
    }
    return Object.values(groups).map((g) => {
      const qty = Number(g.delivered_quantity || 0);
      const pft = Number(g.delivered_profit || 0);
      const cost = Number(g.delivered_final_purchase_cost ?? g.delivered_purchase_cost ?? 0);
      return {
        ...g,
        avg_profit_per_piece: qty > 0 ? pft / qty : null,
        avg_settlement_per_piece: qty > 0 ? (pft + cost) / qty : null,
      };
    }).sort((a, b) => b.net_profit - a.net_profit);
  }, [allData]);

  // Which business each row is from (combined view tags it; otherwise the one on screen), and whether it's paused there.
  const pauseIds = combinedIds || (activeBusinessId ? [activeBusinessId] : []);
  const skuPauses = useSkuPauses(pauseIds, reloadTick);
  const bizOf = (row) => row._business_id || activeBusinessId;
  const pauses = {
    can: skuPauses.can,
    state: (row) => {
      const b = bizOf(row);
      const info = skuPauses.skus.get(`${b}::${String(row.sku_id).toLowerCase()}`);
      const byParent = !info && row.parent_item_id ? skuPauses.parents.has(`${b}::${String(row.parent_item_id).toLowerCase()}`) : false;
      return { paused: !!info || byParent, byParent: byParent && !info, info };
    },
    ask: (row, pause) => setPauseAsk({ row, pause, bizId: bizOf(row),
      bizName: row.business || businesses.find((b) => b.id === bizOf(row))?.name || "" }),
  };

  // A parent's merged row (as the page shows it), with each SKU's own figures in it.
  const sameGroup = (r, key, business) => (r.parent_item_id || r.sku_id) === key && (r.business || null) === (business || null);
  const parentOf = (key, business) => {
    const row = groupedData.find(g => sameGroup(g, key, business));
    if (!row?.parent_item_id) return null;
    const children = allData.filter(r => sameGroup(r, key, business)).sort((a, b) => b.net_profit - a.net_profit);
    return { key, row: { ...row, children } };
  };
  const setSelSKU = (row) => setSel(row ? { sku: row, parent: row.parent_item_id ? parentOf(row.parent_item_id, row.business) : null, scope: "sku" } : null);
  const openParent = (key, business) => {
    const parent = parentOf(key, business);
    if (parent) { setSel({ sku: null, parent, scope: "parent" }); return; }
    const one = allData.find(r => sameGroup(r, key, business));     // a SKU with no parent: a group of one
    if (one) setSelSKU(one);
  };
  const openSkuOf = (business) => (skuId) => {
    const row = allData.find(r => String(r.sku_id).toLowerCase() === String(skuId).toLowerCase() && (r.business || null) === (business || null));
    if (row) setSelSKU(row);
  };

  const activeData = groupBy === "parent" ? groupedData : allData;
  // Matched on business too (when set) — in combined mode two businesses can
  // name a parent the same thing, and drilling into one must not pull in the
  // other's children.
  const drillRows = drillParent
    ? allData.filter(s => (s.parent_item_id || s.sku_id) === drillParent.key && (s.business || null) === (drillParent.business || null))
    : null;

  const profitRows = activeData.filter(s => s.net_profit > 0);
  const lossRows = activeData.filter(s => s.net_profit < 0).reverse();
  const lowMarginRows = activeData
    .filter(s => s.avg_profit_per_piece !== null && s.avg_profit_per_piece < marginThreshold && (s.delivered_quantity || 0) > 0)
    .sort((a, b) => a.avg_profit_per_piece - b.avg_profit_per_piece);

  const pausedRows = groupBy === "parent" ? [] : allData.filter((s) => pauses.state(s).paused);
  const viewData = view === "profit" ? profitRows : view === "loss" ? lossRows : view === "low-margin" ? lowMarginRows : view === "paused" ? pausedRows : activeData;
  const chartData = [...activeData].sort((a, b) => Math.abs(b.net_profit) - Math.abs(a.net_profit)).slice(0, 12);

  const VIEWS = [
    { id: "all", label: "All SKUs", count: activeData.length, activeBg: "#1E3A5F", activeText: "#fff", idleBg: "#EFF6FF", idleText: "#1E3A5F", idleBorder: "#BFDBFE" },
    { id: "profit", label: "Profitable", count: profitRows.length, activeBg: "#059669", activeText: "#fff", idleBg: "#ECFDF5", idleText: "#059669", idleBorder: "#A7F3D0" },
    { id: "loss", label: "In Loss", count: lossRows.length, activeBg: "#DC2626", activeText: "#fff", idleBg: "#FFF1F2", idleText: "#DC2626", idleBorder: "#FECDD3" },
    { id: "low-margin", label: "Low Margin", count: lowMarginRows.length, activeBg: "#D97706", activeText: "#fff", idleBg: "#FFFBEB", idleText: "#D97706", idleBorder: "#FDE68A" },
    groupBy !== "parent" && skuPauses.loaded && { id: "paused", label: "Paused", count: pausedRows.length, activeBg: "#475569", activeText: "#fff", idleBg: "#F1F5F9", idleText: "#475569", idleBorder: "#CBD5E1" },
  ].filter(Boolean);

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.5 }}>
      <SkuPauseDialog ask={pauseAsk} label={label} onClose={() => setPauseAsk(null)}
        onDone={() => { setPauseAsk(null); skuPauses.reload(); }} />

      {/* ── Page header ──────────────────────────────────────────────────── */}
      <Box sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 2 }}>
        <Box>
          <Typography sx={{ fontWeight: 700, fontSize: 24, color: C.ink, lineHeight: 1.1 }}>SKU P&L Analysis</Typography>
          <Typography sx={{ fontSize: 13, color: C.faint, mt: 0.5 }}>
            Settled orders · <strong style={{ color: C.ink2 }}>{label}</strong>
          </Typography>
        </Box>

        {/* View switcher */}
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          {VIEWS.map(v => {
            const active = view === v.id;
            return (
              <Box key={v.id} onClick={() => setView(v.id)} sx={{
                display: "flex", alignItems: "center", gap: 0.75,
                px: 1.75, py: 0.875,
                bgcolor: active ? v.activeBg : v.idleBg,
                border: `1px solid ${active ? v.activeBg : v.idleBorder}`,
                borderRadius: R.md, cursor: "pointer",
                "&:hover": { boxShadow: "0 2px 8px rgba(0,0,0,0.1)" },
              }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600, color: active ? v.activeText : v.idleText }}>
                  {v.label}
                </Typography>
                <Box sx={{
                  minWidth: 22, height: 22, borderRadius: R.sm,
                  bgcolor: active ? "rgba(255,255,255,0.22)" : "rgba(0,0,0,0.06)",
                  display: "flex", alignItems: "center", justifyContent: "center",
                }}>
                  <Typography sx={{ fontSize: 11, fontWeight: 600, color: active ? v.activeText : v.idleText }}>{v.count}</Typography>
                </Box>
              </Box>
            );
          })}
        </Box>
      </Box>

      {/* ── Group-by toggle ──────────────────────────────────────────────── */}
      <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <Typography sx={{ fontSize: 12, fontWeight: 600, color: C.faint }}>Group by:</Typography>
        <Box sx={{ display: "inline-flex", bgcolor: C.sunken, borderRadius: R.md, p: "3px", border: `1px solid ${C.line}` }}>
          {[{ id: "sku", label: "SKU" }, { id: "parent", label: "Parent SKU" }].map(g => {
            const active = groupBy === g.id;
            return (
              <Box key={g.id} onClick={() => { setGroupBy(g.id); setDrillParent(null); setView("all"); }} sx={{
                px: 1.75, py: 0.625, borderRadius: R.md, cursor: "pointer",
                bgcolor: active ? C.surface : "transparent",
              }}>
                <Typography sx={{ fontSize: 13, fontWeight: 600, color: active ? C.ink : C.muted }}>
                  {g.label}
                </Typography>
              </Box>
            );
          })}
        </Box>
        {groupBy === "parent" && (
          <Typography sx={{ fontSize: 12, color: C.faint }}>
            {groupedData.length} parent group{groupedData.length === 1 ? "" : "s"} · SKUs with no parent on file show as their own group
          </Typography>
        )}
      </Box>

      {/* ── Missing SKUs panel ───────────────────────────────────────────── */}
      {!loading && (
        <MissingSkuPanel
          missingSkus={profitSummary?.missing_sku}
          ordersCount={profitSummary?.orders_missing_sku ?? 0}
          onResolved={() => setReloadTick(t => t + 1)}
 />
      )}

      {/* ── Unattributed orders panel ─────────────────────────────────────── */}
      {!loading && (profitSummary?.orders_missing_price ?? 0) > 0 && (() => {
        const uAmt = Number(profitSummary?.excluded_no_unit_price?.settlement ?? 0);
        const uCount = profitSummary.orders_missing_price;
        const orderNetPL = Number(profitSummary?.net_profit_loss ?? 0);
        return (
          <Box sx={{
            ...DS.card, p: 2, display: "flex", gap: 2, alignItems: "flex-start",
            border: `1px solid ${C.warnLine}`, bgcolor: C.warnSoft,
          }}>
            <Typography sx={{ fontSize: 24, lineHeight: 1, mt: 0.25 }}></Typography>
            <Box sx={{ flex: 1 }}>
              <Typography sx={{ fontSize: 14, fontWeight: 600, color: C.warn, mb: 0.5 }}>
                Left out of profit — {uCount} orders with no unit price
              </Typography>
              <Typography sx={{ fontSize: 12, color: C.warn, mb: 1.5 }}>
                Their item has no unit price (missing, or ₹0) on the order date. Costed at ₹0 their whole payout would read
                as profit, so these orders are left out of <b>Order Net P&L</b> ({fmt(orderNetPL)}) and every SKU row until a price is added.
                {(profitSummary?.excluded_no_unit_price?.zero_price_skus?.length ?? 0) > 0 && (
                  <> Priced at ₹0: <b>{profitSummary.excluded_no_unit_price.zero_price_skus.join(", ")}</b>.</>
                )}
              </Typography>
              <Box sx={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <Box>
                  <Typography sx={{ fontSize: 11, color: C.warn, fontWeight: 600 }}>ORDERS</Typography>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 24, color: C.warn, lineHeight: 1.2 }}>
                    {uCount}
                  </Typography>
                </Box>
                <Box>
                  <Typography sx={{ fontSize: 11, color: C.warn, fontWeight: 600 }}>PAYOUT LEFT OUT</Typography>
                  <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 24, lineHeight: 1.2, color: uAmt >= 0 ? C.good : C.bad }}>
                    {uAmt >= 0 ? "+" : ""}{fmt(uAmt)}
                  </Typography>
                </Box>
                <Box sx={{ alignSelf: "center" }}>
                  <Chip
                    label="Add pricing → Pricing tab"
                    size="small"
                    sx={{ bgcolor: C.warnLine, color: C.warn, fontWeight: 600, border: `1px solid ${C.warn}`, cursor: "pointer" }}
 />
                </Box>
              </Box>
            </Box>
          </Box>
        );
      })()}

      {/* ── Loading ──────────────────────────────────────────────────────── */}
      {loading && (
        <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", py: 10, gap: 2 }}>
          <Spinner />
          <Typography sx={{ color: C.faint, fontSize: 14 }}>Crunching numbers for {label}…</Typography>
        </Box>
      )}

      {!loading && allData.length === 0 && (
        <Box sx={{ ...DS.card, textAlign: "center", py: 10 }}>
          <Typography sx={{ fontSize: 44, mb: 1.5 }}></Typography>
          <Typography sx={{ fontWeight: 600, fontSize: 20, mb: 0.5, color: C.ink }}>No data for {label}</Typography>
          <Typography sx={{ color: C.faint }}>No settled orders with pricing found. Try All time or another month.</Typography>
        </Box>
      )}

      {!loading && allData.length > 0 && (
        <>
          <MetricsPanel data={allData} filterLabel={label} profitSummary={profitSummary} combinedCount={combinedIds?.length} />

          {/* ── Top SKUs / parent groups chart ─────────────────────────── */}
          {!drillParent && chartData.length > 0 && (
            <Box sx={{ ...DS.card, p: 2.5 }}>
              <Typography sx={{ fontWeight: 600, fontSize: 16, mb: 0.25 }}>
                Top {chartData.length} {groupBy === "parent" ? "Parent Groups" : "SKUs"} by Absolute Impact
              </Typography>
              <Typography sx={{ fontSize: 12, color: C.faint, mb: 1.5 }}>
                Click a bar to {groupBy === "parent" ? "see that group's SKUs" : "open that SKU's full analysis"} · Green = profit, Red = loss
              </Typography>
              <AppBarChart
                dataset={chartData}
                indexKey="sku_id"
                series={[{ dataKey: "net_profit", label: "Net P&L" }]}
                diverging
                valueFormatter={fmt}
                height={230}
                onBarClick={(key, bar) => {
                  // bar.data is the exact row object that was clicked — not a
                  // lookup by sku_id, which in combined mode can be the same
                  // display name for two different businesses' products.
                  const row = bar?.data ?? activeData.find(s => s.sku_id === key);
                  if (!row) return;
                  if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row);
                }}
 />
            </Box>
          )}

          {/* ── Low Margin Panel ──────────────────────────────────────── */}
          {!drillParent && view === "low-margin" && (
            <LowMarginPanel rows={lowMarginRows} threshold={marginThreshold} setThreshold={setMarginThreshold}
              onRowClick={(row) => { if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row); }} />
          )}

          {/* ── Drilled into one parent group's child SKUs ──────────────── */}
          {drillParent && (
            <Box sx={{ ...DS.card, overflow: "hidden" }}>
              <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${C.line}`, display: "flex", alignItems: "center", gap: 1.5 }}>
                <Button size="small" onClick={() => setDrillParent(null)} sx={{ textTransform: "none", fontWeight: 600, minWidth: 0, px: 1 }}>
                  ← Back
                </Button>
                <Box>
                  <Typography sx={{ fontWeight: 600, fontSize: 16 }}>
                    {drillRows.length} SKU{drillRows.length === 1 ? "" : "s"}
                    <Typography component="span" sx={{ fontSize: 13, fontWeight: 400, color: C.faint, ml: 1 }}>
                      under <Box component="span" sx={{ fontFamily: MONO, fontWeight: 600, color: C.ink }}>{drillParent.key}</Box>
                      {drillParent.business && <> · {drillParent.business}</>}
                    </Typography>
                  </Typography>
                  <Typography sx={{ fontSize: 12, color: C.faint, mt: 0.25 }}>Click any row to open full P&L analysis</Typography>
                </Box>
                <Button
                  size="small" variant="contained" disableElevation
                  onClick={() => openParent(drillParent.key, drillParent.business)}
                  sx={{ ml: "auto", textTransform: "none", fontWeight: 600, borderRadius: R.md, whiteSpace: "nowrap" }}
 >
                  Parent P&L — all SKUs merged
                </Button>
                {/* Acting on the parent you are already looking at — the whole
                    point is not having to go find it on another tab. */}
                <Button
                  size="small" variant="outlined" color="error"
                  onClick={() => setStockParent(drillParent.key)}
                  sx={{ textTransform: "none", fontWeight: 600, borderRadius: R.md, whiteSpace: "nowrap" }}
 >
                  Meesho stock
                </Button>
              </Box>
              <SKUDataTable data={drillRows} onRowClick={setSelSKU} pauses={pauses} />
            </Box>
          )}

          {/* ── SKU / Parent-group DataGrid ──────────────────────────────── */}
          {!drillParent && view !== "low-margin" && (
            <Box sx={{ ...DS.card, overflow: "hidden" }}>
              <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${C.line}` }}>
                <Typography sx={{ fontWeight: 600, fontSize: 16 }}>
                  {viewData.length} {groupBy === "parent" ? "parent group" + (viewData.length === 1 ? "" : "s") : "SKUs"}
                  <Typography component="span" sx={{ fontSize: 13, fontWeight: 400, color: C.faint, ml: 1 }}>
                    {view === "profit" ? "— profitable" : view === "loss" ? "— in loss" : "— all"}
                  </Typography>
                </Typography>
                <Typography sx={{ fontSize: 12, color: C.faint, mt: 0.25 }}>
                  {groupBy === "parent"
                    ? "Click any row to see that parent's SKUs, or use 📦 to set its Meesho stock"
                    : "Click any row to open full P&L analysis"}
                </Typography>
              </Box>
              <SKUDataTable data={viewData} mode={groupBy} pauses={pauses}
                onStockClick={(row) => setStockParent(row.sku_id)}
                onRowClick={(row) => { if (groupBy === "parent") setDrillParent({ key: row.sku_id, business: row.business }); else setSelSKU(row); }} />
            </Box>
          )}
        </>
      )}

      {sel && (
        <SKUDetailModal
          key={`${sel.scope}:${sel.sku?.id || sel.parent?.key}`}
          sku={sel.sku}
          parent={sel.parent}
          initialScope={sel.scope}
          onOpenSku={openSkuOf((sel.sku || sel.parent?.row)?.business)}
          bizId={bizOf(sel.sku || sel.parent.row)}
          months={months}
          initialRange={range}
          initialMonth={globalMode === "month" ? globalMonth : null}
          onClose={() => setSel(null)}
 />
      )}

      {stockParent && (
        <StockUpdateDialog
          parentId={stockParent}
          onClose={() => setStockParent(null)}
          notify={(text) => { setStockMsg(text); setTimeout(() => setStockMsg(""), 8000); }}
 />
      )}

      {stockMsg && (
        <Alert severity="success" onClose={() => setStockMsg("")}
          sx={{ position: "fixed", bottom: 24, right: 24, zIndex: 1400, fontSize: 13, maxWidth: 440, boxShadow: SHADOW.pop }}>
          {stockMsg}
        </Alert>
      )}
    </Box>
  );
}

// Meesho by default; the Flipkart view sits beside it under ?platform=flipkart.
// The Flipkart analysis is built from the very same panels and table, handed over
// here rather than imported back (that would make the two files import each other).
const FlipkartSkuView = () => (
  <FlipkartSkuAnalysis parts={{ SKUDataTable, MetricsPanel, LowMarginPanel, SectionLabel }} />
);
export const SKUAnalysisTab = withPlatformSplit(MeeshoSKUAnalysisTab, FlipkartSkuView, {
  title: "SKU analysis",
  desc: "Which products make money and which lose it, from settled orders.",
});
