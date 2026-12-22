import React from 'react';
import { useState, useEffect } from 'react';
import { API, fmt, C, CHART_COLORS, STATUS_COLORS, S, useIsMobile, useIsTablet } from './shared';
import { SKU_PAGE_SIZE as skuPageSize } from './lib/helper';
import TableData from './Components/Table/TableData';
export { API, fmt, C, CHART_COLORS, STATUS_COLORS, S, useIsMobile, useIsTablet, BP } from './shared';

export function btn(variant = 'primary', size = 'md') {
  const sizes = {
    sm: { padding: '5px 13px', fontSize: 12 },
    md: { padding: '9px 20px', fontSize: 13 },
    lg: { padding: '12px 28px', fontSize: 14 },
  };
  const variants = {
    primary: { background: C.orange, color: C.white, border: 'none', boxShadow: '0 2px 6px rgba(109,40,217,0.3)' },
    secondary: { background: C.blue, color: C.white, border: 'none', boxShadow: '0 2px 6px rgba(37,99,235,0.25)' },
    success: { background: C.green, color: C.white, border: 'none', boxShadow: '0 2px 6px rgba(5,150,105,0.25)' },
    danger: { background: C.red, color: C.white, border: 'none', boxShadow: '0 2px 6px rgba(225,29,72,0.25)' },
    ghost: { background: 'transparent', color: C.gray600, border: `1.5px solid ${C.gray200}`, boxShadow: 'none' },
    ghostOrange: {
      background: C.orangeLight,
      color: C.orange,
      border: `1.5px solid ${C.orangeBorder}`,
      boxShadow: 'none',
    },
  };
  return {
    ...variants[variant],
    ...sizes[size],
    borderRadius: 10,
    cursor: 'pointer',
    fontWeight: 600,
    fontFamily: 'inherit',
    transition: 'opacity 0.15s, box-shadow 0.15s',
  };
}

const set = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

// ── Shared components ─────────────────────────────────────────────────────────
export function Tag({ children, variant = 'gray', fontSize }) {
  const vars = {
    green: { bg: C.greenLight, color: C.green, border: C.greenBorder },
    red: { bg: C.redLight, color: C.red, border: C.redBorder },
    orange: { bg: C.orangeLight, color: C.orange, border: C.orangeBorder },
    blue: { bg: C.blueLight, color: C.blue, border: '#BFDBFE' },
    gray: { bg: C.gray100, color: C.gray600, border: C.gray200 },
    amber: { bg: C.amberLight, color: C.amber, border: '#FDE68A' },
  };
  C.colorsSet.map((color, index) => {
    vars[set[index]] = { bg: color, color: C.white, border: color };
  });
  const v = vars[variant] || vars.gray;
  return (
    <span
      style={{
        padding: '2px 8px',
        borderRadius: 20,
        fontSize: fontSize ?? 11,
        fontWeight: 600,
        background: v.bg,
        color: v.color,
        border: `1px solid ${v.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

export function StatusTag({ status }) {
  const s = (status || '').toUpperCase();
  const map = {
    DELIVERED: 'green',
    RTO: 'red',
    RETURN: 'orange',
    PREMIUM_RETURN: 'orange',
    PENDING: 'blue',
    CANCELLED: 'gray',
  };
  return <Tag variant={map[s] || 'gray'}>{status || '—'}</Tag>;
}

export function StatCard({ label, value, sub, accent = C.orange, icon }) {
  const num = Number(value);
  const isNeg = !isNaN(num) && num < 0;
  const valColor = isNeg ? C.red : num > 0 ? C.green : C.gray800;
  return (
    <div
      style={{
        ...S.card,
        position: 'relative',
        overflow: 'hidden',
        borderTop: `3px solid ${accent}`,
        minWidth: 'max-content',
      }}
    >
      {/* Corner accent glow */}
      <div
        style={{
          position: 'absolute',
          top: -10,
          right: -10,
          width: 72,
          height: 72,
          borderRadius: '50%',
          background: accent,
          opacity: 0.08,
          pointerEvents: 'none',
        }}
      />
      <p
        style={{
          fontSize: 11,
          fontWeight: 700,
          color: C.gray400,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          marginBottom: 10,
          whiteSpace: 'nowrap',
          display: 'flex',
          alignItems: 'center',
          gap: 5,
        }}
      >
        {icon && <span>{icon}</span>}
        {label}
      </p>
      <p
        style={{
          fontSize: 26,
          fontWeight: 800,
          color: valColor,
          fontFamily: 'monospace',
          lineHeight: 1.1,
          whiteSpace: 'nowrap',
          letterSpacing: '-0.02em',
        }}
      >
        {value !== null && value !== undefined ? fmt(value) : sub || '—'}
      </p>
      {sub && value !== null && value !== undefined && (
        <p style={{ fontSize: 11, color: C.gray400, marginTop: 6, whiteSpace: 'nowrap' }}>{sub}</p>
      )}
    </div>
  );
}

export function SectionHeader({ title, count, actions }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 16,
        flexWrap: 'wrap',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <h2 style={{ fontSize: 15, fontWeight: 700, color: C.gray800 }}>{title}</h2>
        {count !== undefined && (
          <span
            style={{
              background: C.gray100,
              color: C.gray500,
              fontSize: 11,
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: 20,
              border: `1px solid ${C.gray200}`,
            }}
          >
            {count}
          </span>
        )}
      </div>
      {actions && <div style={{ display: 'flex', gap: 8 }}>{actions}</div>}
    </div>
  );
}

export function Pagination({ page, total, pageSize, onChange }) {
  const totalPages = Math.ceil(total / pageSize);
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: 14,
        padding: '10px 0 0',
        borderTop: `1px solid ${C.gray100}`,
      }}
    >
      <span style={{ fontSize: 12, color: C.gray400 }}>
        {Math.min((page - 1) * pageSize + 1, total)}–{Math.min(page * pageSize, total)} of {total}
      </span>
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          onClick={() => onChange(page - 1)}
          disabled={page === 1}
          style={{ ...btn('ghost', 'sm'), opacity: page === 1 ? 0.4 : 1 }}
        >
          ← Prev
        </button>
        <span style={{ fontSize: 12, color: C.gray500, alignSelf: 'center', padding: '0 4px' }}>
          Page {page} / {totalPages}
        </span>
        <button
          onClick={() => onChange(page + 1)}
          disabled={page >= totalPages}
          style={{ ...btn('ghost', 'sm'), opacity: page >= totalPages ? 0.4 : 1 }}
        >
          Next →
        </button>
      </div>
    </div>
  );
}

// ── SKU Table (shared by SKU Analysis tab) ────────────────────────────────────
const SKU_PAGE_SIZE = skuPageSize;

export function SKUTable({ data, mode, onRowClick }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [showTotalData, setShowTotalData] = useState(false);

  const filtered = data.filter((s) => !search || s.sku_id.toLowerCase().includes(search.toLowerCase()));

  useEffect(() => {
    setPage(1);
  }, [search, data]);

  const visible = filtered.slice((page - 1) * SKU_PAGE_SIZE, page * SKU_PAGE_SIZE);

  const modeLabel = mode === 'profit' ? '✅ Profitable SKUs' : mode === 'loss' ? '⚠️ Loss-making SKUs' : '📊 All SKUs';

  const thR = { ...S.th, textAlign: 'right' };

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 6,
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <p style={{ ...S.cardTitle, marginBottom: 0 }}>
          {modeLabel} — {filtered.length} items
        </p>

        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search SKU…"
          style={{ ...S.inp, width: 220, fontSize: 12 }}
        />
      </div>
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <input checked={showTotalData} onClick={() => setShowTotalData((prev) => !prev)} type="checkbox" /> &nbsp;
        <span style={{ ...S.cardTitle, marginBottom: 0 }}>Show Total Data on Mouse Hover</span>
      </div>
      {onRowClick && (
        <p style={{ fontSize: 11, color: C.gray400, marginBottom: 12 }}>💡 Click any row to see monthly breakdown</p>
      )}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr>
              <th style={S.th}>#</th>
              <th style={S.th}>SKU ID</th>
              <th style={thR}>Unit Price</th>
              <th style={thR}>Avg Profit/pc</th>
              <th style={thR}>Deliveries</th>
              <th style={thR}>Returns</th>
              <th style={thR}>RTO</th>
              <th style={thR}>Cancelled</th>
              <th style={thR}>Claims</th>
              <th style={thR}>Net P&L</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((s, i) => {
              const globalIdx = (page - 1) * SKU_PAGE_SIZE + i;
              const rowBg = globalIdx % 2 === 0 ? C.white : C.gray100;
              const delCount = s.delivered_count ?? 0;
              const retCount = s.return_count ?? 0;
              const rtoCount = s.rto_count ?? 0;
              const claimCount = s.claims_count ?? 0;
              return (
                <tr
                  key={s.sku_id}
                  style={{ background: rowBg, cursor: onRowClick ? 'pointer' : 'default' }}
                  onClick={() => onRowClick?.(s)}
                  onMouseEnter={(e) => (e.currentTarget.style.background = '#F0F7FF')}
                  onMouseLeave={(e) => (e.currentTarget.style.background = rowBg)}
                >
                  <td style={{ ...S.td, color: C.gray400, fontSize: 11 }}>{globalIdx + 1}</td>

                  {/* SKU ID */}
                  <td style={S.td}>
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontSize: 12,
                        color: C.orange,
                        fontWeight: 600,
                        background: C.orangeLight,
                        padding: '2px 6px',
                        borderRadius: 4,
                      }}
                    >
                      {s.sku_id}
                    </span>
                  </td>

                  {/* Unit Price */}
                  <td style={{ ...S.td, textAlign: 'right', fontFamily: 'monospace', fontWeight: 600 }}>
                    {fmt(s.one_unit_price)}
                  </td>

                  {/* Avg Profit per piece */}
                  <td style={{ ...S.td, textAlign: 'right' }}>
                    {s.avg_profit_per_piece != null ? (
                      <span
                        style={{
                          fontFamily: 'monospace',
                          fontWeight: 700,
                          fontSize: 12,
                          color: s.avg_profit_per_piece >= 0 ? C.green : C.red,
                        }}
                      >
                        {s.avg_profit_per_piece >= 0 ? '+' : ''}
                        {fmt(s.avg_profit_per_piece)}
                      </span>
                    ) : (
                      <span style={{ color: C.gray300 }}>—</span>
                    )}
                  </td>

                  <TableData
                    showTotalData={showTotalData}
                    mainKey={delCount}
                    data={s}
                    dataKey="delivered"
                    color="green"
                    profit
                  />
                  <TableData showTotalData={showTotalData} mainKey={retCount} data={s} dataKey="return" color="red" />
                  <TableData showTotalData={showTotalData} mainKey={rtoCount} data={s} dataKey="rto" />

                  {/* Cancelled: count only (settlement is always 0) */}
                  <td style={{ ...S.td, textAlign: 'right' }}>
                    {(s.cancelled_count || 0) > 0 ? (
                      <Tag variant="gray">{s.cancelled_count} cancelled</Tag>
                    ) : (
                      <span style={{ color: C.gray300 }}>—</span>
                    )}
                  </td>

                  <TableData
                    showTotalData={showTotalData}
                    mainKey={claimCount}
                    data={s}
                    dataKey="claims"
                    color="blue"
                    profit
                    claims
                  />

                  {/* Net P&L */}
                  <td style={{ ...S.td, textAlign: 'right' }}>
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontWeight: 700,
                        fontSize: 13,
                        background: s.net_profit >= 0 ? C.greenLight : C.redLight,
                        color: s.net_profit >= 0 ? C.green : C.red,
                        border: `1px solid ${s.net_profit >= 0 ? C.greenBorder : C.redBorder}`,
                        padding: '3px 10px',
                        borderRadius: 6,
                        display: 'inline-block',
                      }}
                    >
                      {fmt(s.net_profit)}
                    </span>
                  </td>
                </tr>
              );
            })}
            {visible.length === 0 && (
              <tr>
                <td colSpan={10} style={{ ...S.td, textAlign: 'center', padding: 40, color: C.gray400 }}>
                  {data.length === 0
                    ? 'No data — upload Meesho report and add SKU pricing first'
                    : 'No results matching search'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {filtered.length > SKU_PAGE_SIZE && (
        <Pagination page={page} total={filtered.length} pageSize={SKU_PAGE_SIZE} onChange={setPage} />
      )}
    </div>
  );
}

