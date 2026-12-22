import { C, CHART_COLORS, Card, R, Table, Td, Th, fmt } from "../../ui";
export function AdsTab() {
    const [data, setData] = useState(null);
    useEffect(() => { fetch(`${API}/ads/summary/`).then(r => r.json()).then(setData); }, []);
    if (!data) return <div style={{ textAlign: "center", padding: 60, color: C.faint }}>Loading…</div>;

    const items = [
      { label: "Ads Cost (total)", value: data.ads_total, color: C.brand, icon: "campaign" },
      { label: "Ads GST", value: data.ads_gst, color: C.warn, icon: "bank" },
      { label: "TCS Deducted", value: data.tcs_total, color: C.info, icon: "copy" },
      { label: "TDS Deducted", value: data.tds_total, color: C.info, icon: "copy" },
      { label: "Commission (incl. GST)", value: data.commission_total, color: C.bad, icon: "%" },
      { label: "Gold Platform Fee", value: data.gold_fee_total, color: C.warn, icon: "star" },
      { label: "Mall Platform Fee", value: data.mall_fee_total, color: C.warn, icon: "business" },
      { label: "Shipping Charges", value: data.shipping_total, color: C.brand, icon: "truck" },
      { label: "Return Shipping", value: data.return_shipping_total, color: C.bad, icon: "returns" },
      { label: "Warehousing", value: data.warehousing_total, color: C.muted, icon: "business" },
      { label: "Comp / Recovery", value: data.compensation_recovery_total, color: C.info, icon: "business" },
    ];

    const totalDeducted = items.reduce((a, i) => a + Math.abs(Number(i.value || 0)), 0);
    const pieData = items.filter(i => Math.abs(Number(i.value || 0)) > 0.01).map(i => ({ name: i.label, value: Math.abs(Number(i.value || 0)) }));

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        {/* Hero */}
        <div style={{
          background: `linear-gradient(135deg, ${C.badSoft} 0%, ${C.surface} 70%)`,
          border: `1px solid ${C.badLine}`, borderRadius: R.lg,
          padding: "24px 28px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 16,
        }}>
          <div>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 8 }}>TOTAL DEDUCTIONS THIS PERIOD</p>
            <p style={{ fontSize: 40, fontWeight: 600, color: C.bad }}>{fmt(totalDeducted)}</p>
          </div>
          <div style={{ textAlign: "right" }}>
            <p style={{ fontSize: 11, fontWeight: 600, color: C.faint, marginBottom: 6 }}>Referral Income (credit)</p>
            <p style={{ fontSize: 24, fontWeight: 600, color: C.good }}>{fmt(data.referral_income)}</p>
          </div>
        </div>

        {/* Cards grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12 }}>
          {items.map(item => (
            <div key={item.label} style={{
              background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md,
              padding: "14px 16px",
            }}>
              <p style={{ fontSize: 11, color: C.faint, marginBottom: 5 }}>{item.icon} {item.label}</p>
              <p style={{ fontSize: 20, fontWeight: 600, color: C.ink }}>{fmt(item.value)}</p>
            </div>
          ))}
        </div>

        {/* Charts */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
          <Card title="Deduction Distribution">
            <ResponsiveContainer width="100%" height={260}>
              <PieChart>
                <Pie data={pieData} cx="50%" cy="48%" outerRadius={92} dataKey="value" paddingAngle={2}
                  label={({ percent }) => `${(percent * 100).toFixed(0)}%`} labelLine={{ stroke: C.lineStrong }}>
                  {pieData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                </Pie>
                <Legend iconSize={10} formatter={(v) => <span style={{ fontSize: 11, color: C.ink2 }}>{v}</span>} />
                <Tooltip contentStyle={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md }} formatter={fmt} />
              </PieChart>
            </ResponsiveContainer>
          </Card>

          <Card title="Ads Campaigns">

              <Table>
                <thead>
                  <tr>
                    <th>Campaign ID</th>
                    <th>Date</th>
                    <Th num>Total Cost</Th>
                  </tr>
                </thead>
                <tbody>
                  {(data.ads_by_campaign || []).map((r, i) => (
                    <tr key={i}>
                      <td>{r.campaign_id || "—"}</td>
                      <Td muted>{r.deduction_date || "—"}</Td>
                      <Td num tone="bad">{fmt(r.cost)}</Td>
                    </tr>
                  ))}
                  {(data.ads_by_campaign || []).length === 0 && (
                    <tr><Td colSpan={3} muted style={{ textAlign: "center" }}>No ad campaigns</Td></tr>
                  )}
                </tbody>
              </Table>

          </Card>
        </div>
      </div>
    );
  }