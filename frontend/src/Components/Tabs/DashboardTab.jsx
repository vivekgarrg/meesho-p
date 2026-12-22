import { useCallback, useEffect, useState } from "react";
import { Badge, Card, R, Stat, StatGrid, Table, Td, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { DateRangePicker } from "../shared/DateRangePicker";
import { AppBarChart } from "../Charts/AppBarChart";
import { AppLineChart } from "../Charts/AppLineChart";
import { AppPieChart } from "../Charts/AppPieChart";

export const C = {
  orange: C.warn,
  orangeLight: C.warnSoft,
  orangeBorder: C.warnLine,
  green: C.good,
  greenLight: C.goodSoft,
  greenBorder: C.goodLine,
  red: C.bad,
  redLight: C.badSoft,
  redBorder: C.badLine,
  blue: C.info,
  blueLight: C.infoSoft,
  amber: C.warn,
  amberLight: C.warnSoft,
  gray50: C.subtle,
  gray100: C.sunken,
  gray200: C.line,
  gray300: C.lineStrong,
  gray400: C.faint,
  gray500: C.muted,
  gray600: C.ink2,
  gray700: C.ink2,
  gray800: C.ink,
  gray900: C.ink,
  white: C.surface,
  border: C.line,
  bg: C.subtle,
  surface: C.surface,
};

const STATUS_COLOR = {
  DELIVERED: C.good,
  RTO_COMPLETE: C.bad,
  CANCELLED: C.faint,
};

function SectionTitle({ children }) {
  return (
    <p style={{ fontSize: 11, fontWeight: 600, color: C.muted, marginBottom: 14 }}>
      {children}
    </p>
  );
}

export function DashboardTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [dateRange, setDateRange] = useState({ from: "", to: "" });

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams({
      ...(dateRange.from && { date_from: dateRange.from }),
      ...(dateRange.to && { date_to: dateRange.to }),
    });
    const r = await fetch(`${API}/dashboard/?${params}`);
    if (r.ok) setData(await r.json());
    setLoading(false);
  }, [dateRange]);

  useEffect(() => { load(); }, [load]);

  const handleDateChange = (range) => setDateRange(range);

  // ── Merge daily trends by date for the timeline chart ──────────────
  const timelineData = (() => {
    if (!data) return [];
    const map = {};
    (data.order_stats?.daily || []).forEach(({ order_date, count }) => {
      const d = String(order_date);
      if (!map[d]) map[d] = { date: d, orders: 0, settlements: 0, settlement_amount: 0 };
      map[d].orders = count;
    });
    (data.payment_stats?.daily || []).forEach(({ payment_date, count, total }) => {
      const d = String(payment_date);
      if (!map[d]) map[d] = { date: d, orders: 0, settlements: 0, settlement_amount: 0 };
      map[d].settlements = count;
      map[d].settlement_amount = Number(total || 0);
    });
    return Object.values(map).sort((a, b) => (a.date > b.date ? 1 : -1));
  })();

  if (loading)
    return <div style={{ textAlign: "center", padding: 80, color: C.faint, fontSize: 16 }}>Loading dashboard…</div>;

  if (!data)
    return (
      <div style={{ textAlign: "center", padding: 80, color: C.faint }}>
        <p style={{ fontSize: 16 }}>No data available</p>
        <p style={{ fontSize: 12, marginTop: 6 }}>Upload Orders CSV and Meesho Payment Excel first.</p>
      </div>
    );

  const { order_stats, payment_stats, join_stats, status_settlement } = data;
  const matchRate = join_stats?.match_rate ?? 0;
  const netSettlement = payment_stats?.total_settlement ?? 0;
  const totalSale = payment_stats?.total_sale ?? 0;
  const settlementEfficiency = totalSale > 0 ? ((netSettlement / totalSale) * 100).toFixed(1) : "—";

  // Pie data: matched vs unmatched orders
  const matchPieData = [
    { name: "Matched (has settlement)", value: join_stats?.matched_count ?? 0 },
    { name: "No settlement yet", value: join_stats?.unmatched_count ?? 0 },
  ].filter((d) => d.value > 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>

      {/* Date filter bar */}
      <Card tone="info" style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.info }}>Dashboard Filter</span>
        <DateRangePicker from={dateRange.from} to={dateRange.to} onChange={handleDateChange} />
        {(dateRange.from || dateRange.to) && (
          <Badge tone="info">
            {dateRange.from || "…"} → {dateRange.to || "…"}
          </Badge>
        )}
      </Card>

      {/* KPI row */}
      <StatGrid>
        <Stat label="Total Orders" value={order_stats.total.toLocaleString()} sub="from Orders data" />
        <Stat label="Settled Payments" value={payment_stats.total.toLocaleString()} sub="from Payment data" tone="good" />
        <Stat label="Match Rate" value={`${matchRate}%`} sub={`${join_stats.matched_count} orders linked`} tone={matchRate >= 80 ? "good" : "warn"} />
        <Stat label="Net Settlement" value={fmt(netSettlement)} tone={netSettlement >= 0 ? "good" : "bad"} />
        <Stat label="Settlement Efficiency" value={`${settlementEfficiency}%`} sub="settlement ÷ sale amount" />
        <Stat label="Unmatched Orders" value={join_stats.unmatched_count.toLocaleString()} sub="no payment record yet" tone="warn" />
      </StatGrid>

      {/* Status-Settlement Crosswalk — the core analytics */}
      <Card>
        <SectionTitle>Order Status → Settlement Crosswalk</SectionTitle>
        <p style={{ fontSize: 12, color: C.faint, marginBottom: 16 }}>
          For each order lifecycle status, how many got settled and what amount was received.
        </p>

          <Table>
            <thead>
              <tr>
                {["Order Status", "Orders Placed", "Settled Count", "Settlement Rate", "Net Settlement", "Order Value (Discounted)", "Settlement vs Value"].map((h) => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {status_settlement.map((row, i) => {
                const settleRate = row.order_count > 0 ? ((row.settled_count / row.order_count) * 100).toFixed(1) : "0.0";
                const vsValue = row.order_value > 0 ? ((row.settlement_amount / row.order_value) * 100).toFixed(1) : "—";
                const isPositive = row.settlement_amount >= 0;
                return (
                  <tr key={row.status}>
                    <td>
                      <Badge tone={row.status === "DELIVERED" ? "good" : row.status === "RTO_COMPLETE" ? "bad" : "neutral"}>
                        {row.status}
                      </Badge>
                    </td>
                    <td style={{ textAlign: "center" }}>{row.order_count.toLocaleString()}</td>
                    <td style={{ textAlign: "center" }}>
                      <Badge tone={row.settled_count > 0 ? "good" : "neutral"}>{row.settled_count.toLocaleString()}</Badge>
                    </td>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <div style={{ flex: 1, height: 6, background: C.sunken, borderRadius: 3, overflow: "hidden" }}>
                          <div style={{ width: `${settleRate}%`, height: "100%", background: STATUS_COLOR[row.status] || C.info, borderRadius: 3 }} />
                        </div>
                        <span style={{ fontSize: 12, color: C.ink2, minWidth: 40 }}>{settleRate}%</span>
                      </div>
                    </td>
                    <Td num strong tone={isPositive ? "good" : "bad"}>
                      {fmt(row.settlement_amount)}
                    </Td>
                    <Td num>
                      {fmt(row.order_value)}
                    </Td>
                    <Td muted>
                      {vsValue !== "—" ? (
                        <span style={{ color: Number(vsValue) > 0 ? C.good : C.bad }}>
                          {vsValue}%
                        </span>
                      ) : "—"}
                    </Td>
                  </tr>
                );
              })}
              {status_settlement.length === 0 && (
                <tr><Td colSpan={7} muted style={{ textAlign: "center" }}>No data</Td></tr>
              )}
            </tbody>
          </Table>

      </Card>

      {/* Charts row 1 — Orders by status + Payments by status */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }}>
        <Card>
          <SectionTitle>Orders by Lifecycle Status</SectionTitle>
          <AppBarChart
            dataset={order_stats.by_status}
            indexKey="reason_for_credit_entry"
            series={[{ dataKey: "count", label: "Orders" }]}
            colorByIndex={STATUS_COLOR}
            height={210}
 />
        </Card>

        <Card>
          <SectionTitle>Payments by Settlement Status</SectionTitle>
          <AppBarChart
            dataset={payment_stats.by_status}
            indexKey="live_order_status"
            series={[{ dataKey: "count", label: "Count", color: C.info }]}
            height={210}
 />
        </Card>
      </div>

      {/* Charts row 2 — Match pie + deductions */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 18 }}>
        <Card>
          <SectionTitle>Order–Payment Match Rate</SectionTitle>
          <AppPieChart
            data={matchPieData.map((d, i) => ({ ...d, color: i === 0 ? C.good : C.warn }))}
            height={200}
            showLegend
 />
          <div style={{ textAlign: "center", marginTop: 4 }}>
            <span style={{ fontSize: 20, fontWeight: 600, color: matchRate >= 80 ? C.good : C.warn }}>
              {matchRate}%
            </span>
            <p style={{ fontSize: 11, color: C.faint }}>of orders have a payment record</p>
          </div>
        </Card>

        <Card>
          <SectionTitle>Payment Deductions Breakdown</SectionTitle>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {[
              { label: "Total Sale Amount", value: payment_stats.total_sale, color: C.good },
              { label: "Net Settlement", value: payment_stats.total_settlement, color: netSettlement >= 0 ? C.good : C.bad },
              { label: "Commission (incl. GST)", value: payment_stats.total_commission, color: C.brand },
              { label: "TCS Deducted", value: payment_stats.total_tcs, color: C.muted },
              { label: "TDS Deducted", value: payment_stats.total_tds, color: C.muted },
            ].map((item) => (
              <div key={item.label} style={{
                background: C.subtle, border: `1px solid ${C.line}`,
                borderRadius: R.md, padding: "12px 14px",
              }}>
                <p style={{ fontSize: 11, color: C.faint, marginBottom: 4 }}>{item.label}</p>
                <p style={{ fontSize: 16, fontWeight: 600, color: item.color }}>{fmt(item.value)}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      {/* Timeline chart */}
      {timelineData.length > 0 && (
        <Card>
          <SectionTitle>Daily Orders vs Settlements Timeline</SectionTitle>
          <p style={{ fontSize: 12, color: C.faint, marginBottom: 12 }}>
            Orders placed each day vs settlements received — gap shows pending settlements.
          </p>
          <AppLineChart
            dataset={timelineData}
            indexKey="date"
            series={[
              { dataKey: "orders", label: "Orders Placed", color: C.info },
              { dataKey: "settlements", label: "Settlements", color: C.good },
            ]}
            height={250}
 />
        </Card>
      )}
    </div>
  );
}
