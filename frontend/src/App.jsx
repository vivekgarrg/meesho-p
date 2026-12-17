import React from 'react';
import { useState, useEffect } from 'react';
import { Routes, Route, NavLink, useLocation, Navigate, useNavigate } from 'react-router-dom';

// ── Shared design tokens / formatters / API base ─────────────────────────────
// IMPORTANT: this import must come BEFORE the Tab imports below. The tabs
// import these tokens back from App (re-exported at the bottom), and some use
// them at module scope (e.g. TaxCheckTab's STATUS_META). Importing ./shared
// first guarantees it initializes before any tab module evaluates, avoiding a
// "Cannot access 'C' before initialization" (TDZ) crash in the production build.
import { API, fmt, C, CHART_COLORS, STATUS_COLORS, S, useIsMobile, useIsTablet } from './shared';

// Every page is its own download, fetched the first time it's opened — the app
// no longer downloads and parses all ~40 pages before showing the first one.
// A page whose file can't be fetched (a deploy replaced it while the tab was
// open) reloads the app once to pick up the new build instead of a blank screen.
function lazyPage(load, name) {
  return React.lazy(() => load()
    .then((m) => {
      try { sessionStorage.removeItem('page-reload'); } catch { /* storage blocked */ }
      return { default: name ? m[name] : m.default };
    })
    .catch((e) => {
      let tried = false;
      try { tried = sessionStorage.getItem('page-reload') === '1'; sessionStorage.setItem('page-reload', '1'); } catch { /* storage blocked */ }
      if (!tried) window.location.reload();
      throw e;
    }));
}

// ── Tab components ─────────────────────────────────────────────────────────────
const OverviewTab = lazyPage(() => import('./Components/Tabs/OverviewTab'), 'OverviewTab');
const OrdersTab = lazyPage(() => import('./Components/Tabs/OrdersTab'), 'OrdersTab');
const PaymentsTab = lazyPage(() => import('./Components/Tabs/PaymentsTab'), 'PaymentsTab');
const ExpensesTab = lazyPage(() => import('./Components/Tabs/ExpensesTab'), 'ExpensesTab');
const EmployeesTab = lazyPage(() => import('./Components/Tabs/EmployeesTab'), 'EmployeesTab');
const PricingTab = lazyPage(() => import('./Components/Tabs/PricingTab'), 'PricingTab');
const ListingHubTab = lazyPage(() => import('./Components/Tabs/ListingHubTab'), 'ListingHubTab');
const MasterPricingTab = lazyPage(() => import('./Components/Tabs/MasterPricingTab'), 'MasterPricingTab');
const TaxCheckTab = lazyPage(() => import('./Components/Tabs/TaxCheckTab'), 'TaxCheckTab');
const UploadTab = lazyPage(() => import('./Components/Tabs/UploadTab'), 'UploadTab');
const SKUAnalysisTab = lazyPage(() => import('./Components/Tabs/SKUProfitTab'), 'SKUAnalysisTab');
const DailyProfitTab = lazyPage(() => import('./Components/Tabs/DailyProfitTab'), 'DailyProfitTab');
const ReturnAnalysisTab = lazyPage(() => import('./Components/Tabs/ReturnAnalysisTab'), 'ReturnAnalysisTab');
const BulkLabelsTab = lazyPage(() => import('./Components/Tabs/BulkLabelsTab'), 'BulkLabelsTab');
const InventoryLabelsTab = lazyPage(() => import('./Components/Tabs/InventoryLabelsTab'), 'InventoryLabelsTab');
const FraudCustomersTab = lazyPage(() => import('./Components/Tabs/FraudCustomersTab'), 'FraudCustomersTab');
const QuadrantCropperTab = lazyPage(() => import('./Components/Tabs/QuadrantCropperTab'), 'QuadrantCropperTab');
const ReturnScanTab = lazyPage(() => import('./Components/Tabs/ReturnScanTab'), 'ReturnScanTab');
const OrderScanTab = lazyPage(() => import('./Components/Tabs/OrderScanTab'), 'OrderScanTab');
const ReturnDeskTab = lazyPage(() => import('./Components/Tabs/ReturnDeskTab'), 'ReturnDeskTab');
const MeeshoHubTab = lazyPage(() => import('./Components/Tabs/MeeshoHubTab'), 'MeeshoHubTab');
const MeeshoLegacyRedirect = lazyPage(() => import('./Components/Tabs/MeeshoHubTab'), 'MeeshoLegacyRedirect');
const ReturnClaimTab = lazyPage(() => import('./Components/Tabs/ReturnClaimTab'), 'ReturnClaimTab');
const LabelsDownloadedTab = lazyPage(() => import('./Components/Tabs/LabelsDownloadedTab'), 'LabelsDownloadedTab');
const OrdersPanelTab = lazyPage(() => import('./Components/Tabs/OrdersPanelTab'), 'OrdersPanelTab');
const FlipkartSellerTab = lazyPage(() => import('./Components/Tabs/FlipkartSellerTab'), 'FlipkartSellerTab');
const ScanLookupTab = lazyPage(() => import('./Components/Tabs/ScanLookupTab'), 'ScanLookupTab');
const ExtensionTab = lazyPage(() => import('./Components/Tabs/ExtensionTab'), 'ExtensionTab');
const BulkListingTab = lazyPage(() => import('./Components/Tabs/BulkListingTab'), 'BulkListingTab');
const GstTab = lazyPage(() => import('./Components/Tabs/GstTab'), 'GstTab');
import { SKU_PAGE_SIZE as skuPageSize } from './lib/helper';
import TableData from './Components/Table/TableData';
import LoginPage from './Components/Login/LoginPage';
import LandingPage from './Components/Landing/LandingPage';
const MeeshoInventoryPage = lazyPage(() => import('./Components/Tabs/MergedPages'), 'MeeshoInventoryPage');
const AdsPage = lazyPage(() => import('./Components/Tabs/MergedPages'), 'AdsPage');
const BusinessSettingsPage = lazyPage(() => import('./Components/Tabs/MergedPages'), 'BusinessSettingsPage');
import BusinessSwitcher from './Components/BusinessSwitcher';
import CombinedViewToggle from './Components/CombinedViewToggle';
import CombinedViewBanner from './Components/CombinedViewBanner';
import FlipkartLoginBanner from './Components/FlipkartLoginBanner';
import SettlementModeSwitch from './Components/SettlementModeSwitch';
import { useBusiness } from './contexts/BusinessContext';
import { DateFilterProvider } from './contexts/DateFilterContext';
import { useSettlementMode } from './contexts/SettlementModeContext';
import { GlobalDateFilterBar } from './Components/shared/GlobalDateFilterBar';
import ChangePasswordModal from './Components/ChangePasswordModal';
const AdminPanel = lazyPage(() => import('./Components/Admin/AdminPanel'));
import ErrorBoundary from './Components/shared/ErrorBoundary';
import { NAV_GROUPS, ALL_NAV, itemVisible } from './navConfig';
import { useAccess } from './contexts/AccessContext';
import { useAuth } from './contexts/AuthContext';

// Re-export the shared tokens (imported at the top of this file) so existing
// `import { C, fmt, ... } from "../App"` statements across the app keep working.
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

// ── Navigation config ─────────────────────────────────────────────────────────
// Defined in navConfig.js (contexts need it too, and importing App from a
// context would be a cycle). Re-exported here for existing importers.
export { NAV_GROUPS, ALWAYS_VISIBLE_PATHS } from './navConfig';

// (NAV_GROUPS / ALL_NAV / ALWAYS_VISIBLE_PATHS all come from navConfig.)

// ── Sidebar nav item ──────────────────────────────────────────────────────────
/** Wraps the part of `text` matching `query` (case-insensitive) in a <mark>,
 * so a sidebar search result shows *why* it matched, not just that it did. */
function HighlightMatch({ text, query }) {
  if (!query) return text;
  const idx = text.toLowerCase().indexOf(query);
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark style={{ background: 'rgba(196,181,253,0.4)', color: '#F3E8FF', borderRadius: 3, padding: '0 1px' }}>
        {text.slice(idx, idx + query.length)}
      </mark>
      {text.slice(idx + query.length)}
    </>
  );
}

/** A collapsible sidebar group header (Analytics, Operations, …) — its own
 * component (rather than inline in Sidebar's .map()) so it can hold its own
 * hover state, the same way NavItem does. */
function GroupHeader({ group, open, isSearching, query, onToggle }) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      onClick={isSearching ? undefined : onToggle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex', alignItems: 'center', gap: 6, width: '100%',
        padding: '7px 14px 7px 18px', margin: '0 4px 0 0',
        background: !isSearching && hovered ? 'rgba(255,255,255,0.05)' : 'none',
        border: 'none', borderRadius: 8,
        cursor: isSearching ? 'default' : 'pointer', fontFamily: 'inherit',
        textAlign: 'left', transition: 'background 0.14s',
      }}
    >
      <div style={{ width: 6, height: 6, borderRadius: '50%', background: group.color, flexShrink: 0 }} />
      <span
        style={{
          flex: 1, fontSize: 9, fontWeight: 700, color: 'rgba(255,255,255,0.25)',
          letterSpacing: '0.12em', textTransform: 'uppercase',
        }}
      >
        <HighlightMatch text={group.label} query={query} />
      </span>
      {!isSearching && (
        <span
          style={{
            fontSize: 10, color: 'rgba(255,255,255,0.25)',
            transform: open ? 'rotate(0deg)' : 'rotate(-90deg)',
            transition: 'transform 0.15s',
          }}
        >
          ▾
        </span>
      )}
    </button>
  );
}

function NavItem({ item, collapsed, onNavigate, touch, query }) {
  const [hovered, setHovered] = useState(false);
  return (
    <NavLink
      to={item.path}
      end={item.end}
      title={collapsed ? item.label : undefined}
      onClick={onNavigate}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={({ isActive }) => ({
        display: 'flex',
        alignItems: 'center',
        gap: 11,
        textDecoration: 'none',
        // Roomier rows on touch, where a 30px target is a miss risk.
        padding: collapsed ? '10px 0' : touch ? '12px 14px' : '9px 12px',
        justifyContent: collapsed ? 'center' : 'flex-start',
        margin: '1px 8px',
        borderRadius: 10,
        transition: 'background 0.14s, color 0.14s',
        background: isActive
          ? 'linear-gradient(90deg, rgba(167,139,250,0.22), rgba(167,139,250,0.08))'
          : hovered
            ? 'rgba(255,255,255,0.07)'
            : 'transparent',
        color: isActive ? '#F3E8FF' : hovered ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.5)',
        position: 'relative',
      })}
    >
      {({ isActive }) => (
        <>
          {/* The active marker was hardcoded transparent, so the rail never
              actually showed which page you were on — only the row tint did,
              which is easy to miss on a long sidebar. */}
          {!collapsed && (
            <span
              style={{
                position: 'absolute',
                left: 0,
                top: '22%',
                bottom: '22%',
                width: 3,
                borderRadius: '0 3px 3px 0',
                background: isActive ? '#C4B5FD' : 'transparent',
                transition: 'background 0.14s',
              }}
            />
          )}
          <span
            style={{
              fontSize: 15,
              lineHeight: 1,
              flexShrink: 0,
              fontWeight: isActive ? 700 : 500,
              fontFamily: 'system-ui, sans-serif',
              opacity: isActive ? 1 : 0.9,
            }}
          >
            {item.icon}
          </span>
          {!collapsed && (
            <span
              style={{
                fontSize: touch ? 14 : 13,
                fontWeight: isActive ? 700 : 500,
                whiteSpace: 'nowrap',
                letterSpacing: '0.005em',
              }}
            >
              <HighlightMatch text={item.label} query={query} />
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

// ── Sidebar ───────────────────────────────────────────────────────────────────
const SIDEBAR_BG = '#13111C';
const SIDEBAR_BG2 = '#0E0C18';
const DIVIDER = 'rgba(255,255,255,0.07)';

// Which sidebar groups (Analytics, Operations, …) a user has manually
// collapsed, so a folded-away section stays folded across reloads instead of
// resetting to fully open every time. Groups default open — absence from
// this map, not an explicit `true`, is what "open" means — so adding a new
// group to navConfig.js never needs a matching entry here.
const GROUP_STATE_KEY = 'sidebar_group_state';
function readGroupState() {
  try {
    return JSON.parse(localStorage.getItem(GROUP_STATE_KEY) || '{}');
  } catch {
    return {};
  }
}

function Sidebar({ collapsed, setCollapsed, compact, mobileOpen, closeMobile }) {
  const [btnHovered, setBtnHovered] = useState(false);
  const { isSuperAdmin } = useAuth();
  // Resolved server-side: this user's own rule, else their business's, else the
  // global default, else everything.
  const { isPathVisible } = useAccess();
  const loc = useLocation();
  // Below desktop width (mobile + tablet) the sidebar is never collapsed-to-
  // icons — it's an off-canvas drawer, hidden by default and fully shown or
  // fully hidden, because a squeezed icon rail still eats space a phone or
  // tablet can't spare. Icon-only collapse is a big-screen-only affordance.
  const onMobile = compact;
  const iconsOnly = !onMobile && collapsed;

  const [search, setSearch] = useState('');
  const [groupState, setGroupState] = useState(readGroupState);
  useEffect(() => {
    localStorage.setItem(GROUP_STATE_KEY, JSON.stringify(groupState));
  }, [groupState]);
  const toggleGroup = (label) =>
    setGroupState((s) => ({ ...s, [label]: s[label] === false ? true : false }));

  const navGroups = NAV_GROUPS.filter((g) => !g.adminOnly || isSuperAdmin)
    .map((g) => ({ ...g, items: g.items.filter((item) => !item.hidden && itemVisible(item, isPathVisible)) }))
    .filter((g) => g.items.length > 0);

  // Search matches a group's own name (e.g. "Operations") as well as any of
  // its tabs — matching the group name surfaces every tab in it, matching a
  // tab surfaces just that one, both under their group so it's still clear
  // where each result lives.
  // Search is a no-op in the icon-only rail — the box itself is hidden there,
  // but a leftover query from before collapsing shouldn't silently keep
  // filtering icons the user can no longer see the reason for.
  const q = iconsOnly ? '' : search.trim().toLowerCase();
  const isSearching = q.length > 0;
  const visibleGroups = navGroups
    .map((group) => {
      const groupMatches = isSearching && group.label.toLowerCase().includes(q);
      const items = isSearching && !groupMatches
        ? group.items.filter((item) => item.label.toLowerCase().includes(q))
        : group.items;
      return { group, items };
    })
    .filter(({ items }) => !isSearching || items.length > 0);

  const W = onMobile ? 268 : collapsed ? 60 : 232;

  const shellStyle = onMobile
    ? {
        width: W,
        minWidth: W,
        position: 'fixed',
        top: 0,
        bottom: 0,
        left: 0,
        transform: mobileOpen ? 'translateX(0)' : 'translateX(-100%)',
        transition: 'transform 0.24s cubic-bezier(.4,0,.2,1)',
        boxShadow: mobileOpen ? '4px 0 28px rgba(0,0,0,0.4)' : 'none',
        // Above full-screen desks too (Order Scan sits at 3000), so the menu
        // can always be opened from them.
        zIndex: mobileOpen ? 3600 : 1200,
      }
    : {
        width: W,
        minWidth: W,
        height: '100vh',
        position: 'sticky',
        top: 0,
        transition: 'width 0.22s cubic-bezier(.4,0,.2,1), min-width 0.22s cubic-bezier(.4,0,.2,1)',
        zIndex: 100,
      };

  return (
    <div
      style={{
        background: `linear-gradient(180deg, ${SIDEBAR_BG} 0%, ${SIDEBAR_BG2} 100%)`,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        flexShrink: 0,
        borderRight: `1px solid ${DIVIDER}`,
        ...shellStyle,
      }}
    >
      {/* Brand */}
      <div
        style={{
          height: 64,
          display: 'flex',
          alignItems: 'center',
          flexShrink: 0,
          padding: iconsOnly ? '0' : '0 18px',
          justifyContent: iconsOnly ? 'center' : 'flex-start',
          gap: 12,
          borderBottom: `1px solid ${DIVIDER}`,
        }}
      >
        {/* Logo mark — "R" monogram */}
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            flexShrink: 0,
            background: 'linear-gradient(135deg, #7C3AED 0%, #4F46E5 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 16,
            fontWeight: 900,
            color: '#fff',
            fontFamily: 'system-ui, sans-serif',
            boxShadow: '0 4px 12px rgba(124,58,237,0.4)',
            letterSpacing: '-0.02em',
          }}
        >
          R
        </div>
        {!iconsOnly && (
          <div style={{ overflow: 'hidden', minWidth: 0 }}>
            <div
              style={{
                fontSize: 14,
                fontWeight: 800,
                color: '#F8F8FF',
                letterSpacing: '-0.02em',
                whiteSpace: 'nowrap',
              }}
            >
              Rudam
            </div>
            <div
              style={{
                fontSize: 10,
                color: 'rgba(255,255,255,0.35)',
                fontWeight: 500,
                whiteSpace: 'nowrap',
                letterSpacing: '0.02em',
              }}
            >
              Commerce OS
            </div>
          </div>
        )}
      </div>

      {/* Search — hidden in the icon-only rail, where there's no room for it */}
      {!iconsOnly && (
        <div style={{ padding: '12px 12px 4px', flexShrink: 0 }}>
          <div style={{ position: 'relative' }}>
            <span
              style={{
                position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
                fontSize: 12, color: 'rgba(255,255,255,0.3)', pointerEvents: 'none',
              }}
            >
              🔍
            </span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); }}
              placeholder="Search tabs…"
              style={{
                width: '100%', boxSizing: 'border-box',
                background: 'rgba(255,255,255,0.06)',
                border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: 9,
                padding: search ? '8px 28px 8px 30px' : '8px 10px 8px 30px',
                fontSize: 12.5,
                color: '#F3EEFF',
                fontFamily: 'inherit',
                outline: 'none',
              }}
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                aria-label="Clear search"
                style={{
                  position: 'absolute', right: 5, top: '50%', transform: 'translateY(-50%)',
                  background: 'none', border: 'none', color: 'rgba(255,255,255,0.4)',
                  cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: 5,
                }}
              >
                ×
              </button>
            )}
          </div>
        </div>
      )}

      {/* Nav */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0 8px', scrollbarWidth: 'none' }}>
        {isSearching && visibleGroups.length === 0 && (
          <div style={{ padding: '10px 18px', fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>
            No tabs match "{search.trim()}".
          </div>
        )}
        {visibleGroups.map(({ group, items }, gi) => {
          // A group stays visibly open while searching (so its matches show),
          // and while it holds the page you're currently on (so the sidebar
          // never hides where you are) — otherwise it's whatever the user
          // last chose, remembered in groupState.
          const isActiveGroup = group.items.some((item) =>
            item.end ? loc.pathname === item.path : loc.pathname.startsWith(item.path));
          const open = isSearching || isActiveGroup || groupState[group.label] !== false;
          return (
            <div key={group.label} style={{ marginBottom: iconsOnly ? 4 : 2 }}>
              {iconsOnly ? (
                <div style={{ height: 1, background: DIVIDER, margin: gi === 0 ? '0 10px 8px' : '8px 10px' }} />
              ) : (
                <GroupHeader
                  group={group}
                  open={open}
                  isSearching={isSearching}
                  query={q}
                  onToggle={() => toggleGroup(group.label)}
                />
              )}
              {(iconsOnly || open) && items.map((item) => (
                <NavItem
                  key={item.path}
                  item={item}
                  collapsed={iconsOnly}
                  query={q}
                  // Tapping a link on mobile should navigate *and* get the drawer
                  // out of the way, which is what every drawer nav does; either
                  // way, a search that led here has done its job.
                  onNavigate={() => { setSearch(''); if (onMobile) closeMobile(); }}
                  touch={onMobile}
                />
              ))}
            </div>
          );
        })}
      </div>

      {/* Collapse toggle (desktop) / close drawer (mobile) */}
      <div style={{ borderTop: `1px solid ${DIVIDER}`, padding: '10px 8px' }}>
        <button
          onClick={() => (onMobile ? closeMobile() : setCollapsed((c) => !c))}
          onMouseEnter={() => setBtnHovered(true)}
          onMouseLeave={() => setBtnHovered(false)}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: iconsOnly ? 'center' : 'space-between',
            padding: iconsOnly ? '8px 0' : '8px 12px',
            width: '100%',
            background: btnHovered ? 'rgba(255,255,255,0.06)' : 'transparent',
            border: 'none',
            borderRadius: 10,
            cursor: 'pointer',
            fontFamily: 'inherit',
            color: btnHovered ? 'rgba(255,255,255,0.65)' : 'rgba(255,255,255,0.3)',
            transition: 'background 0.15s, color 0.15s',
          }}
        >
          {!iconsOnly && (
            <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em' }}>
              {onMobile ? 'Close menu' : 'Collapse'}
            </span>
          )}
          <span style={{ fontSize: 13 }}>{onMobile ? '✕' : iconsOnly ? '›' : '‹'}</span>
        </button>
      </div>
    </div>
  );
}

// ── User menu (top-right) ─────────────────────────────────────────────────────
function UserMenu({ onChangePassword, compact }) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);

  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };

  const initial = (user?.username || '?').charAt(0).toUpperCase();

  return (
    <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
      <button
        onClick={() => setOpen((o) => !o)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          cursor: 'pointer',
          background: 'transparent',
          border: 'none',
          fontFamily: 'inherit',
        }}
      >
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: 'linear-gradient(135deg, #7C3AED 0%, #4F46E5 100%)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 13,
            fontWeight: 800,
            color: '#fff',
          }}
        >
          {initial}
        </div>
        {/* On mobile only the avatar shows — the name/role block is what pushed
            this row off the right edge of the screen. */}
        {!compact && (
          <>
            <div style={{ textAlign: 'left', lineHeight: 1.2 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: C.gray800 }}>{user?.username}</div>
              <div style={{ fontSize: 10, color: C.gray400 }}>
                {user?.role === 'super_admin' ? 'Super Admin' : 'Business User'}
              </div>
            </div>
            <span style={{ fontSize: 10, color: C.gray400 }}>▾</span>
          </>
        )}
      </button>

      {open && (
        <div
          style={{
            position: 'absolute',
            top: 'calc(100% + 8px)',
            right: 0,
            minWidth: 180,
            background: C.white,
            border: `1px solid ${C.border}`,
            borderRadius: 12,
            boxShadow: '0 8px 28px rgba(0,0,0,0.14)',
            padding: 6,
            zIndex: 500,
          }}
        >
          <button
            onClick={() => {
              setOpen(false);
              onChangePassword();
            }}
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '9px 12px',
              borderRadius: 8,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 13,
              color: C.gray700,
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = C.gray100)}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            🔑 Change password
          </button>
          <button
            onClick={handleLogout}
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '9px 12px',
              borderRadius: 8,
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              fontFamily: 'inherit',
              fontSize: 13,
              color: C.red,
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = C.redLight)}
            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
          >
            ⎋ Logout
          </button>
        </div>
      )}
    </div>
  );
}

// ── Top bar ───────────────────────────────────────────────────────────────────
function TopBar({ isMobile, showMenuButton, onOpenMenu }) {
  const loc = useLocation();
  const [showChangePassword, setShowChangePassword] = useState(false);
  const isTablet = useIsTablet();
  const current = ALL_NAV.find((item) => (item.end ? loc.pathname === item.path : loc.pathname.startsWith(item.path)));
  const dateStr = new Date().toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div
      style={{
        background: C.white,
        borderBottom: `1px solid ${C.border}`,
        padding: isMobile ? '0 12px' : '0 28px',
        height: 56,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        boxShadow: '0 1px 0 rgba(0,0,0,0.06)',
      }}
    >
      {/* Left section — hamburger (mobile) + business selector + breadcrumb */}
      <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? 8 : 16, minWidth: 0 }}>
        {showMenuButton && (
          <button
            onClick={onOpenMenu}
            aria-label="Open menu"
            style={{
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: 4,
              width: 38,
              height: 38,
              flexShrink: 0,
              padding: 9,
              background: C.gray100,
              border: `1px solid ${C.border}`,
              borderRadius: 10,
              cursor: 'pointer',
            }}
          >
            {[0, 1, 2].map((i) => (
              <span key={i} style={{ display: 'block', height: 2, borderRadius: 2, background: C.gray700 }} />
            ))}
          </button>
        )}
        <BusinessSwitcher />
        <SettlementModeSwitch compact={isMobile} />
        <CombinedViewToggle compact={isMobile} />
        {/* The breadcrumb duplicates the page's own <h1> — drop it on mobile
            where the row has no room to spare. */}
        {!isMobile && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{ fontSize: 12, color: C.gray300 }}>/</span>
            <span style={{ fontSize: 14, fontWeight: 700, color: C.gray800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {current?.label ?? 'Dashboard'}</span>
          </div>
        )}
      </div>

      {/* Right section */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexShrink: 0 }}>
        {/* The date only where the row has room for it (a tablet's row is full with the switches). */}
        {!isTablet && <span style={{ fontSize: 12, color: C.gray400, fontWeight: 500, whiteSpace: 'nowrap' }}>{dateStr}</span>}
        <UserMenu onChangePassword={() => setShowChangePassword(true)} compact={isMobile} />
      </div>

      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}
    </div>
  );
}

// ── Authenticated app shell ───────────────────────────────────────────────────
function AppShell() {
  const { activeBusinessId } = useBusiness();
  const { mode: settlementMode } = useSettlementMode();
  const isMobile = useIsMobile();
  // Below 1024px (phones and tablets alike) the sidebar collapses to a fully
  // hidden off-canvas drawer instead of a big-screen icon rail — see Sidebar's
  // `compact` prop. useIsTablet() is already true for the whole mobile range
  // too, so this one flag covers "medium and below".
  const isTablet = useIsTablet();
  const sidebarCompact = isTablet;
  const loc = useLocation();
  // Tabs that show Meesho as it is now, not a period: the date filter doesn't apply to them.
  const sp = new URLSearchParams(loc.search);
  // Live on Meesho / Flipkart — the date filter doesn't apply. A tab's first key is its default (no ?section).
  const fk = sp.get('platform') === 'flipkart';
  const section = sp.get('section');
  const liveView = (loc.pathname === '/' && (section === 'panel' || (fk && section === 'labels')))
    || (loc.pathname === '/orders' && (section || 'live') === 'live')
    || (loc.pathname === '/payments' && section === 'panel')
    || (!fk && loc.pathname === '/return-analysis' && ['returns', 'act', null].includes(section));
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar_collapsed') === 'true');
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    localStorage.setItem('sidebar_collapsed', String(collapsed));
  }, [collapsed]);

  // Close the drawer on navigation, and whenever the viewport grows back to
  // desktop — otherwise a stale open drawer overlays the restored sidebar.
  useEffect(() => {
    setDrawerOpen(false);
  }, [loc.pathname]);
  useEffect(() => {
    if (!sidebarCompact) setDrawerOpen(false);
  }, [sidebarCompact]);
  // Full-screen pages that hide the top bar (the phone Order Scan desk) open
  // the menu with this event, so every other tab stays one tap away.
  useEffect(() => {
    const open = () => setDrawerOpen(true);
    window.addEventListener('app:open-menu', open);
    return () => window.removeEventListener('app:open-menu', open);
  }, []);

  // Don't let the page behind the drawer scroll under your finger.
  useEffect(() => {
    if (!drawerOpen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [drawerOpen]);

  return (
    <div
      style={{
        display: 'flex',
        // 100dvh tracks the shrinking/growing mobile browser chrome; 100vh alone
        // leaves the bottom of the app hidden under Safari's toolbar.
        height: '100dvh',
        minHeight: '100vh',
        background: C.bg,
        color: C.gray800,
        fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
        overflow: 'hidden',
      }}
    >
      <Sidebar
        collapsed={collapsed}
        setCollapsed={setCollapsed}
        compact={sidebarCompact}
        mobileOpen={drawerOpen}
        closeMobile={() => setDrawerOpen(false)}
      />

      {/* Backdrop — tap anywhere to dismiss the drawer */}
      {sidebarCompact && drawerOpen && (
        <div
          onClick={() => setDrawerOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 3500,
            background: 'rgba(0,0,0,0.5)',
          }}
        />
      )}

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <TopBar isMobile={isMobile} showMenuButton={sidebarCompact} onOpenMenu={() => setDrawerOpen(true)} />
        {/* Global period filter — stays mounted across route changes and
            business switches so it's never remounted, only its context value
            changes. Every tab reads the active range from useDateFilter(). */}
        {/* Order Scan is a live packing desk (its own noon-to-noon day), not a report — a period filter means nothing there. */}
        {!['/order-scan', '/return-scan', '/scan-lookup', '/meesho-sync', '/meesho-orders', '/meesho-live-inventory', '/meesho', '/meesho-linking', '/return-claim', '/orders-panel', '/business-profile'].includes(loc.pathname)
          && !loc.pathname.startsWith('/meesho/') && !liveView && <GlobalDateFilterBar />}
        {/* key by active business + settlement mode so switching either remounts
            the routed view, forcing every tab (dashboard included) to refetch
            fresh data against the newly-set business-scoped API base / the
            newly-flipped Settled/On-the-way switch (see SettlementModeContext). */}
        <main
          key={`${activeBusinessId ?? 'none'}-${settlementMode}`}
          style={{
            flex: 1,
            minWidth: 0,
            overflowY: 'auto',
            overflowX: 'hidden',
            padding: isMobile ? '16px 12px 40px' : '28px 32px',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          <FlipkartLoginBanner />
          <CombinedViewBanner />
          <ErrorBoundary resetKey={loc.pathname} label={loc.pathname}>
            <RouteGuard>
              <React.Suspense fallback={<PageLoading />}>
              <Routes>
                <Route path="/" element={<OverviewTab />} />
                <Route path="/orders" element={<OrdersTab />} />
                <Route path="/order-scan" element={<OrderScanTab />} />
                <Route path="/return-scan" element={<ReturnDeskTab />} />
                <Route path="/return-claim" element={<ReturnClaimTab />} />
                <Route path="/label-items" element={<LabelsDownloadedTab />} />
                <Route path="/orders-panel" element={<OrdersPanelTab />} />
                <Route path="/flipkart-seller" element={<FlipkartSellerTab />} />
                {/* Sync and Inventory are tabs of Meesho Orders now; old links land on the right tab. */}
                {/* Meesho: one page per section, each in the sidebar's Meesho group. */}
                <Route path="/meesho-linking" element={<Navigate to="/order-scan" replace />} />
                <Route path="/meesho/linking" element={<Navigate to="/order-scan" replace />} />
                <Route path="/meesho" element={<MeeshoHubTab />} />
                <Route path="/meesho/inventory" element={<MeeshoInventoryPage />} />
                <Route path="/meesho/ads" element={<AdsPage />} />
                <Route path="/meesho/payments" element={<Navigate to="/payments?section=panel" replace />} />
                <Route path="/meesho/settings" element={<Navigate to="/business-profile?section=meesho" replace />} />
                <Route path="/ads-analysis" element={<Navigate to="/meesho/ads?section=skus" replace />} />
                <Route path="/meesho/:section" element={<MeeshoHubTab />} />
                <Route path="/meesho/:section/:status" element={<MeeshoHubTab />} />
                <Route path="/meesho-orders" element={<MeeshoLegacyRedirect />} />
                <Route path="/meesho-sync" element={<Navigate to="/meesho/settings" replace />} />
                <Route path="/meesho-live-inventory" element={<Navigate to="/meesho/inventory" replace />} />
                <Route path="/scan-lookup" element={<ScanLookupTab />} />
                <Route path="/unsettled" element={<Navigate to="/payments?section=unsettled" replace />} />
                <Route path="/payments" element={<PaymentsTab />} />
                <Route path="/unscheduled" element={<Navigate to="/payments?section=unscheduled" replace />} />
                <Route path="/mismatch" element={<Navigate to="/payments?section=mismatch" replace />} />
                <Route path="/sku-analysis" element={<SKUAnalysisTab />} />
                <Route path="/daily-profit" element={<DailyProfitTab />} />
                <Route path="/return-analysis" element={<ReturnAnalysisTab />} />
                <Route path="/listing-hub" element={<ListingHubTab />} />
                <Route path="/pricing" element={<PricingTab />} />
                <Route path="/master-pricing" element={<MasterPricingTab />} />
                <Route path="/tax-check" element={<TaxCheckTab />} />
                <Route path="/gst" element={<GstTab />} />
                <Route path="/upload" element={<UploadTab />} />
                <Route path="/bulk-labels" element={<BulkLabelsTab />} />
                <Route path="/returns" element={<ReturnScanTab />} />
                <Route path="/claims" element={<Navigate to="/upload?section=claims" replace />} />
                <Route path="/employees" element={<EmployeesTab />} />
                <Route path="/expenses" element={<ExpensesTab />} />
                <Route path="/inventory-labels" element={<InventoryLabelsTab />} />
                <Route path="/meesho-inventory" element={<Navigate to="/meesho/inventory?section=stock" replace />} />
                <Route path="/fraud" element={<FraudCustomersTab />} />
                <Route path="/quadrant-cropper" element={<QuadrantCropperTab />} />
                <Route path="/extension" element={<ExtensionTab />} />
                <Route path="/bulk-listing" element={<BulkListingTab />} />
                <Route path="/business-profile" element={<BusinessSettingsPage />} />
                <Route path="/admin" element={<AdminPanel />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
              </React.Suspense>
            </RouteGuard>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}

// ── Route guard ───────────────────────────────────────────────────────────────
/**
 * Keeps the URL bar honest: hiding a sidebar link doesn't stop someone typing
 * the path, so a restricted area redirects to the first area they can reach.
 * The server enforces the same rules on the API, so this is about not showing a
 * broken page rather than about secrecy.
 */
function RouteGuard({ children }) {
  const loc = useLocation();
  const { loading, isPathVisible, landingPath, hasAnyAccess } = useAccess();

  // Don't decide anything until the rules are known, otherwise a page refresh
  // would briefly render a tab the user isn't allowed to see.
  if (loading) return <LoadingScreen />;

  if (!hasAnyAccess) {
    return (
      <div style={{ ...S.card, maxWidth: 520, margin: '40px auto', textAlign: 'center' }}>
        <div style={{ fontSize: 32, marginBottom: 10 }}>🔒</div>
        <h2 style={{ fontSize: 16, fontWeight: 800, color: C.gray800, marginBottom: 8 }}>No areas enabled</h2>
        <p style={{ fontSize: 13, color: C.gray500, lineHeight: 1.6 }}>
          Your account doesn't have access to any part of the app yet. Ask an administrator to enable the areas you
          need.
        </p>
      </div>
    );
  }

  const match = ALL_NAV.find((item) => (item.end ? loc.pathname === item.path : loc.pathname.startsWith(item.path)));
  // An unknown path falls through to the existing catch-all route.
  if (match && !itemVisible(match, isPathVisible) && landingPath) {
    return <Navigate to={landingPath} replace />;
  }

  return children;
}

// While a page's code is on its way: a thin bar, not a blank screen.
function PageLoading() {
  return (
    <div style={{ padding: '60px 0', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: 160, height: 4, borderRadius: 99, background: C.gray100, overflow: 'hidden' }}>
        <div style={{ width: '40%', height: '100%', background: C.orange, borderRadius: 99, animation: 'page-load 0.9s ease-in-out infinite' }} />
      </div>
      <style>{'@keyframes page-load{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}'}</style>
    </div>
  );
}

function LoadingScreen() {
  return (
    <div
      style={{
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: C.bg,
        color: C.gray400,
        fontFamily: "'Inter', 'Segoe UI', system-ui, sans-serif",
        fontSize: 13,
        fontWeight: 600,
      }}
    >
      Loading…
    </div>
  );
}

// ── App root ──────────────────────────────────────────────────────────────────
export default function App() {
  const { user, loading } = useAuth();
  const loc = useLocation();

  if (loading) return <LoadingScreen />;

  if (loc.pathname === '/login') {
    return user ? <Navigate to="/" replace /> : <LoginPage />;
  }

  // Signed out: the marketing site, not a login wall. A prospect arriving at
  // rudam.in should see what the product does before being asked for
  // credentials they don't have yet.
  if (!user) {
    return <LandingPage />;
  }

  return (
    <ErrorBoundary label="app-shell">
      <DateFilterProvider>
        <AppShell />
      </DateFilterProvider>
    </ErrorBoundary>
  );
}
