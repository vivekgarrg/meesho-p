import { useEffect, useState } from "react";
import { C, Card, Code, Columns, Money, Stack, Stat, StatGrid, fmt } from "../../ui";
import { API } from "../../lib/apiBase";
import { AppBarChart } from "../Charts/AppBarChart";


export function SKULossTab() {
    const [data, setData] = useState([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
      Promise.all([
        fetch(`${API}/profit/`).then(r => r.json()),
      ]).then(([skus]) => {
        const profitData = skus.sku_wise_profit;
        const prepareData  = Object.keys(profitData).map((key)=>({
          sku_id : key,
          net_profit: profitData[key]["profit"] + profitData[key]["loss"],
          ...profitData[key],
        }))

        setData(prepareData.sort((a,b) => a.net_profit - b.net_profit  ) ?? []);
        setLoading(false);
      });
    }, []);

    if (loading) return <div style={{ textAlign: "center", padding: 60, color: C.faint }}>Loading…</div>;

    const totalLoss = data.reduce((a, s) => a + s.loss, 0);
    const worstSKU = data[0];
    const chartData = data.slice(0, 10);

    return (
      <Stack gap={16}>
        <StatGrid>
          <Stat label="Total loss, mapped SKUs" value={fmt(totalLoss)} tone="bad" />
          <Stat label="SKUs at a loss" value={data.filter((s) => s.loss < 0).length} />
          {worstSKU && <Stat label="Worst SKU" value={fmt(worstSKU.net_profit)} tone="bad" sub={worstSKU.sku_id} />}
          <Stat label="Average loss a SKU" value={fmt(totalLoss / (data.filter((s) => s.loss < 0).length || 1))} />
        </StatGrid>

        {chartData.length > 0 && (
          <Card title="Ten worst SKUs">
            <AppBarChart
              dataset={chartData}
              indexKey="sku_id"
              series={[{ dataKey: "net_profit", label: "Net P&L", color: C.bad }]}
              height={220}
              valueFormatter={fmt}
 />
          </Card>
        )}

        <Card pad={false}><Columns rows={data} rowKey={(s) => s.sku_id} cols={[{ label: "SKU", render: (s) => <Code>{s.sku_id}</Code> }, { label: "Net profit", num: true, render: (s) => <Money value={s.net_profit} /> }]} /></Card>
      </Stack>
    );
  }