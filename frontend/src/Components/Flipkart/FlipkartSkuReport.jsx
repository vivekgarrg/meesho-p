import React, { useEffect, useMemo, useState } from 'react';
import { C, MONO, R, Select, Spinner, Table, Td, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import IconButton from '@mui/material/IconButton';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import Chip from '@mui/material/Chip';
import LinearProgress from '@mui/material/LinearProgress';
import { useDateFilter } from '../../contexts/DateFilterContext';
import { AppBarChart } from '../Charts/AppBarChart';
import { AppLineChart } from '../Charts/AppLineChart';
import { AppPieChart } from '../Charts/AppPieChart';
import { SkuPaymentDetailRows } from '../Tabs/FlipkartProfitTab';

/*
 * Full report for one Flipkart SKU — the same window Meesho's SKU analysis opens:
 * a gradient header with the net P&L, then Overview · Settlement · Payments ·
 * Charts · Monthly History tabs, a period filter, and a full-screen toggle. Plus a
 * Returns & SLA tab for what Flipkart's Orders report adds.
 */

const label10 = { fontSize: 11, fontWeight: 600, color: C.faint };
const card = { background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.lg };
const pct = (n, d) => (d > 0 ? Math.round((n / d) * 100) : 0);
const monthName = (ym) => new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const monthShort = (ym) => (ym && ym !== 'Unknown' ? new Date(`${ym}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) : ym);
const monthRange = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return { date_from: `${ym}-01`, date_to: `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
};

const COMPONENTS = [
  ['sale_amount', 'Sale amount', 1],
  ['total_offer_amount', 'Offers (Flipkart / seller funded)', 0],
  ['my_share', 'My share of offers', 0],
  ['marketplace_fee', 'Marketplace fee', 0],
  ['gst_on_mp_fees', 'GST on marketplace fee', 0],
  ['taxes', 'Taxes', 0],
  ['tcs', 'TCS', 0],
  ['tds', 'TDS', 0],
  ['offer_adjustments', 'Offer adjustments', 0],
  ['protection_fund', 'Protection fund', 0],
  ['refund', 'Refunds', 0],
];

export function FlipkartSkuReport({ sku, onClose }) {
  const { range: globalRange, label: globalLabel, months } = useDateFilter();
  const [period, setPeriod] = useState('selected');           // selected | all | YYYY-MM
  const [tab, setTab] = useState('overview');
  const [full, setFull] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const range = period === 'all' ? {} : period === 'selected' ? globalRange : monthRange(period);
  const label = period === 'all' ? 'All time' : period === 'selected' ? globalLabel : monthName(period);
  const query = new URLSearchParams(range).toString();

  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    fetch(`${API}/flipkart-sku-report/?${new URLSearchParams({ sku: sku.sku_id })}&${query}`, { signal: ctrl.signal })
      .then((r) => r.json())
      .then((d) => { setData(d); setLoading(false); })
      .catch((e) => { if (e.name !== 'AbortError') setLoading(false); });
    return () => ctrl.abort();
  }, [sku.sku_id, query]);

  const row = data?.row;
  const bucket = useMemo(() => Object.fromEntries((data?.status_breakdown || []).map((b) => [b.status, b])), [data]);
  const delivered = bucket.Delivered || { count: 0, gross: 0, cost: 0, net: 0 };
  const returned = bucket.Returned || { count: 0, gross: 0, cost: 0, net: 0 };
  const nTotal = delivered.count + returned.count;
  const net = Number(row?.net_profit ?? data?.totals?.net_profit ?? 0);
  const pos = net >= 0;
  const accent = pos ? C.good : C.bad;
  const delQty = Number(row?.delivered_quantity || 0);
  const avg = delQty > 0 ? Number(row.delivered_profit || 0) / delQty : null;
  const o = data?.orders;

  const TABS = [
    { id: 'overview', label: 'Overview' },
    { id: 'settlement', label: 'Settlement' },
    { id: 'payments', label: nTotal > 0 ? `Payments (${nTotal})` : 'Payments' },
    { id: 'charts', label: 'Charts' },
    { id: 'history', label: 'Monthly History' },
    { id: 'orders', label: 'Returns & SLA' },
  ];

  const pie = [
    { id: 0, value: delivered.count, label: 'Delivered', color: C.good },
    { id: 1, value: returned.count, label: 'Returned', color: C.bad },
  ].filter((x) => x.value > 0);
  const monthly = (data?.monthly || []).filter((m) => m.month !== 'Unknown');
  const monthlyBars = monthly.map((m) => ({ month: m.month, Profit: m.net }));

  const Kpi = ({ k, v, c, big }) => (
    <Box sx={{ flex: big ? '1 1 160px' : '1 1 110px', bgcolor: C.surface, border: `1px solid ${C.line}`, borderRadius: R.lg, p: 1.75 }}>
      <Typography sx={label10}>{k}</Typography>
      <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: big ? 24 : 20, color: c, mt: 0.75, lineHeight: 1 }}>{v}</Typography>
    </Box>
  );

  return (
    <Dialog open maxWidth="lg" fullWidth fullScreen={full} onClose={onClose}
      PaperProps={{ sx: { borderRadius: full ? 0 : R.full, maxHeight: full ? 'none' : '94vh', overflow: 'hidden', display: 'flex', flexDirection: 'column' } }}>
      {/* Header */}
      <Box sx={{
        background: pos ? 'linear-gradient(135deg,#ECFDF5 0%,#D1FAE5 100%)' : 'linear-gradient(135deg,#FFF1F2 0%,#FFE4E6 100%)',
        px: 3, pt: 2.5, pb: 0, borderBottom: `2px solid ${pos ? C.goodLine : C.badLine}`, flexShrink: 0,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 2, mb: 1.5, flexWrap: 'wrap' }}>
          <Box sx={{ flex: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap', mb: 1 }}>
              <Chip label={sku.sku_id} sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 16, bgcolor: C.warnSoft, color: C.warn, border: `1px solid ${C.warnLine}`, height: 32 }} />
              {(row?.one_unit_price || sku.one_unit_price) > 0 && (
                <Typography sx={{ fontSize: 12, color: C.muted }}>
                  Unit cost: <strong style={{ color: C.ink2 }}>{fmt(row?.one_unit_price ?? sku.one_unit_price)}</strong>
                </Typography>
              )}
              {data?.parent_id && <Typography sx={{ fontSize: 12, color: C.faint }}>Parent: {data.parent_id}</Typography>}
            </Box>
            {!loading && (
              <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }}>
                <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 38, color: accent, lineHeight: 1 }}>{pos ? '+' : ''}{fmt(net)}</Typography>
                <Typography sx={{ fontSize: 13, color: C.faint }}>net P&L · {label}</Typography>
              </Box>
            )}
          </Box>
          <Tooltip title={full ? 'Exit full view' : 'Full view'}>
            <IconButton onClick={() => setFull((v) => !v)} sx={{ color: C.muted }}>{full ? "" : ""}</IconButton>
          </Tooltip>
          <IconButton onClick={onClose} sx={{ color: C.muted }}></IconButton>
        </Box>
        <Box sx={{ display: 'flex', overflowX: 'auto' }}>
          {TABS.map((t) => (
            <Box key={t.id} onClick={() => setTab(t.id)} sx={{ px: 2.5, py: 1.25, cursor: 'pointer', whiteSpace: 'nowrap', borderBottom: tab === t.id ? `3px solid ${accent}` : '3px solid transparent' }}>
              <Typography sx={{ fontSize: 13, fontWeight: tab === t.id ? 600 : 500, color: tab === t.id ? accent : C.muted }}>{t.label}</Typography>
            </Box>
          ))}
        </Box>
      </Box>

      {/* Period */}
      <Box sx={{ px: 3, py: 1.25, bgcolor: C.subtle, borderBottom: `1px solid ${C.line}`, display: 'flex', alignItems: 'center', gap: 1.5, flexShrink: 0 }}>
        <Typography sx={{ fontSize: 12, fontWeight: 600, color: C.faint }}>Period</Typography>
        <Select value={period} onChange={(e) => setPeriod(e.target.value)}
 size="sm">
          <option value="selected">{globalLabel} (page filter)</option>
          <option value="all">All time</option>
          {(months || []).map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
        </Select>
      </Box>

      <DialogContent sx={{ p: 0, overflowY: 'auto', flex: 1 }}>
        {loading ? (
          <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', py: 10, gap: 2 }}>
            <Spinner />
            <Typography sx={{ color: C.faint, fontSize: 14 }}>Loading {label}…</Typography>
          </Box>
        ) : !data || (nTotal === 0 && tab !== 'orders' && tab !== 'history') ? (
          <Box sx={{ textAlign: 'center', py: 10 }}>
            <Typography sx={{ fontSize: 44, mb: 1.5 }}></Typography>
            <Typography sx={{ fontWeight: 600, fontSize: 20, mb: 0.5 }}>No settled orders for {label}</Typography>
            <Typography sx={{ color: C.faint }}>Select a different period above.</Typography>
          </Box>
        ) : (
          <Box sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 3 }}>
            {tab === 'overview' && (
              <>
                {data.missing_price && (
                  <Box sx={{ p: 1.5, borderRadius: R.md, bgcolor: C.warnSoft, border: `1px solid ${C.warnLine}`, fontSize: 13, color: C.warn }}>
                    This SKU has no price, so its orders are left out of profit. Add a price or link it to a parent from the SKU Analysis list.
                  </Box>
                )}
                <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
                  <Kpi big k="Net P&L" v={fmt(net)} c={accent} />
                  <Kpi k="Settled items" v={nTotal.toLocaleString()} c={C.info} />
                  <Kpi k="Delivery rate" v={`${pct(delivered.count, nTotal)}%`} c={pct(delivered.count, nTotal) >= 70 ? C.good : pct(delivered.count, nTotal) >= 45 ? C.warn : C.bad} />
                  <Kpi k="Units delivered" v={delQty.toLocaleString()} c={C.good} />
                  {avg != null && <Kpi k="Avg profit / pc" v={fmt(avg)} c={avg >= 0 ? C.good : C.bad} />}
                  <Kpi k="Margin" v={row?.margin_pct != null ? `${row.margin_pct}%` : '—'} c={C.ink2} />
                </Box>
                <Box sx={{ ...card, p: 2.5 }}>
                  <Typography sx={{ ...label10, mb: 1.5 }}>Outcome rates · {nTotal} settled</Typography>
                  <Box sx={{ display: 'flex', gap: 3, flexWrap: 'wrap' }}>
                    {[
                      { label: "Delivered", p: pct(delivered.count, nTotal), count: delivered.count, color: C.good },
                      { label: "Returned", p: pct(returned.count, nTotal), count: returned.count, color: C.bad },
                    ].map((r) => (
                      <Box key={r.label} sx={{ flex: '1 1 200px' }}>
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', mb: 0.5 }}>
                          <Typography sx={{ fontSize: 12, fontWeight: 500, color: C.ink2 }}>{r.label}</Typography>
                          <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 14, color: r.color }}>{r.p}% <span style={{ fontSize: 11, fontWeight: 400, color: C.faint }}>({r.count})</span></Typography>
                        </Box>
                        <LinearProgress variant="determinate" value={r.p} sx={{ height: 8, borderRadius: R.full, bgcolor: C.sunken, '& .MuiLinearProgress-bar': { bgcolor: r.color, borderRadius: R.full } }} />
                      </Box>
                    ))}
                  </Box>
                </Box>
                {row?.is_loss_making && (
                  <Box sx={{ p: 1.5, borderRadius: R.md, bgcolor: C.badSoft, border: `1px solid ${C.badLine}`, fontSize: 13, color: C.bad }}>
                    {row.loss_all_from_returns
                      ? 'This SKU loses money only through returns — fewer returns is the fix, not price or cost.'
                      : `To break even, cut cost or raise the price by ${fmt(row.required_adjustment_per_unit)} per unit.`}
                  </Box>
                )}
              </>
            )}

            {tab === 'settlement' && (
              <>
                <Box sx={{ ...card, overflow: 'hidden' }}>
                  <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${C.line}` }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 16 }}>Settlement breakdown</Typography>
                    <Typography sx={{ fontSize: 12, color: C.faint }}>What Flipkart paid on each outcome, and what it cost to make</Typography>
                  </Box>
                  <Table>
                    <thead>
                      <tr>
                        {['Outcome', 'Items', 'Gross settlement', 'Item cost', 'Net P&L'].map((h, i) => (
                          <th key={h} style={label10}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[['✅ Delivered', delivered, '#059669'], ['↩ Returned', returned, returned.net >= 0 ? C.muted : C.bad]].filter(([, b]) => b.count > 0).map(([n, b, c]) => (
                        <tr key={n}>
                          <Td strong>{n}</Td>
                          <td>{b.count}</td>
                          <Td num>{fmt(b.gross)}</Td>
                          <Td num tone="bad">{b.cost ? `−${fmt(b.cost)}` : '—'}</Td>
                          <Td num strong style={{ color: c }}>{fmt(b.net)}</Td>
                        </tr>
                      ))}
                      <tr>
                        <Td strong>Total</Td>
                        <Td strong>{nTotal}</Td>
                        <Td num strong>{fmt(delivered.gross + returned.gross)}</Td>
                        <Td num strong tone="bad">−{fmt(delivered.cost + returned.cost)}</Td>
                        <Td num strong style={{ color: accent }}>{fmt(net)}</Td>
                      </tr>
                    </tbody>
                  </Table>
                </Box>

                <Box sx={{ ...card, p: 2.5 }}>
                  <Typography sx={{ fontWeight: 600, fontSize: 16, mb: 0.25 }}>From sale to bank</Typography>
                  <Typography sx={{ fontSize: 12, color: C.faint, mb: 1.5 }}>Every settlement component for this SKU, summed over {label}</Typography>
                  {COMPONENTS.filter(([k, , always]) => always || Math.abs(Number(data.payment_breakdown?.[k] || 0)) > 0.005).map(([k, name]) => {
                    const v = Number(data.payment_breakdown?.[k] || 0);
                    const sale = Number(data.payment_breakdown?.sale_amount || 0);
                    return (
                      <Box key={k} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', py: 1, borderBottom: `1px solid ${C.line}` }}>
                        <Typography sx={{ fontSize: 13, color: C.ink2 }}>{name}</Typography>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
                          <Typography sx={{ fontFamily: MONO, fontWeight: 600, fontSize: 13, color: v < 0 ? C.bad : C.ink2 }}>{fmt(v)}</Typography>
                          {k !== 'sale_amount' && sale > 0 && (
                            <Typography sx={{ fontSize: 11, color: C.faint, minWidth: 52, textAlign: 'right' }}>{((Math.abs(v) / sale) * 100).toFixed(1)}% of sale</Typography>
                          )}
                        </Box>
                      </Box>
                    );
                  })}
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', pt: 1.25 }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 14 }}>= Bank settlement</Typography>
                    <Typography sx={{ fontFamily: MONO, fontWeight: 700, fontSize: 16, color: C.good }}>{fmt(data.payment_breakdown?.settlement_value)}</Typography>
                  </Box>
                </Box>
              </>
            )}

            {tab === 'payments' && (
              <Box sx={{ ...card, overflow: 'auto' }}>
                <Table>
                  <tbody><SkuPaymentDetailRows sku={sku.sku_id} dateQuery={query} colSpan={12} /></tbody>
                </Table>
              </Box>
            )}

            {tab === 'charts' && (
              <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                <Box sx={{ ...card, p: 2.5, flex: '1 1 300px' }}>
                  <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Order distribution</Typography>
                  <AppPieChart data={pie} height={220} showLegend />
                </Box>
                <Box sx={{ ...card, p: 2.5, flex: '1 1 340px' }}>
                  <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Net P&L by outcome</Typography>
                  <AppBarChart
                    dataset={[{ s: 'Delivered', v: delivered.net }, { s: 'Returned', v: returned.net }]}
                    indexKey="s" series={[{ dataKey: 'v', label: 'Net P&L' }]} diverging valueFormatter={fmt} height={220}
 />
                </Box>
              </Box>
            )}

            {tab === 'history' && (
              monthly.length === 0 ? (
                <Typography sx={{ color: C.faint, textAlign: 'center', py: 6 }}>No monthly history yet.</Typography>
              ) : (
                <>
                  <Box sx={{ ...card, p: 2.5 }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Monthly trend — all time</Typography>
                    <AppLineChart dataset={monthly.map((m) => ({ month: m.month, Settlement: m.gross, 'Net P&L': m.net }))} indexKey="month"
                      series={[{ dataKey: 'Settlement', label: 'Settlement', color: C.info }, { dataKey: 'Net P&L', label: 'Net P&L', color: C.good }]}
                      valueFormatter={fmt} indexFormatter={monthShort} height={240} />
                  </Box>
                  <Box sx={{ ...card, p: 2.5 }}>
                    <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 0.5 }}>Profit by month</Typography>
                    <AppBarChart dataset={monthlyBars} indexKey="month" series={[{ dataKey: 'Profit', label: 'Net P&L' }]} diverging valueFormatter={fmt} indexFormatter={monthShort} height={220} />
                  </Box>
                  <Box sx={{ ...card, overflow: 'hidden' }}>
                    <Box sx={{ px: 2.5, py: 1.75, borderBottom: `1px solid ${C.line}` }}><Typography sx={{ fontWeight: 600, fontSize: 14 }}>Month-by-month detail</Typography></Box>
                    <Table>
                      <thead><tr>
                        {['Month', 'Items', 'Settlement', 'Cost', 'Net P&L'].map((h, i) => <th key={h} style={label10}>{h}</th>)}
                      </tr></thead>
                      <tbody>
                        {[...monthly].reverse().map((m) => (
                          <tr key={m.month}>
                            <Td strong>{monthName(m.month)}</Td>
                            <Td num>{m.count}</Td>
                            <Td num>{fmt(m.gross)}</Td>
                            <Td num tone="bad">{m.cost ? `−${fmt(m.cost)}` : '—'}</Td>
                            <Td num strong tone={m.net >= 0 ? "good" : "bad"}>{fmt(m.net)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </Box>
                </>
              )
            )}

            {tab === 'orders' && o && (
              <>
                <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
                  <Kpi k="Order items" v={o.total.toLocaleString()} c={C.info} />
                  <Kpi k="Delivered" v={o.delivered} c={C.good} />
                  <Kpi k="Returned" v={o.returned} c={C.bad} />
                  <Kpi k="Cancelled" v={o.cancelled} c={C.muted} />
                  <Kpi k="Late dispatch" v={o.dispatch_sla_breached} c={o.dispatch_sla_breached ? C.warn : C.good} />
                  <Kpi k="Late delivery" v={o.delivery_sla_breached} c={o.delivery_sla_breached ? C.bad : C.good} />
                </Box>
                <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap' }}>
                  {[['Why items come back', o.return_reasons, 'No returns for this SKU.'], ['Why orders are cancelled', o.cancel_reasons, 'No cancellations for this SKU.']].map(([title, list, empty]) => (
                    <Box key={title} sx={{ ...card, p: 2.5, flex: '1 1 320px' }}>
                      <Typography sx={{ fontWeight: 600, fontSize: 14, mb: 1.5 }}>{title}</Typography>
                      {list.length === 0 ? <Typography sx={{ fontSize: 12, color: C.faint }}>{empty}</Typography> : list.map((r) => (
                        <Box key={r.reason} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, py: 0.75, borderBottom: `1px solid ${C.line}`, fontSize: 13 }}>
                          <span style={{ color: C.ink2, overflowWrap: 'anywhere' }}>{r.reason}</span>
                          <span style={{ fontWeight: 600 }}>{r.count}</span>
                        </Box>
                      ))}
                    </Box>
                  ))}
                </Box>
              </>
            )}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
}
