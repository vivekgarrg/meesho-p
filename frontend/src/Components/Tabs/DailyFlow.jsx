import React, { useEffect, useState } from "react";
import { Alert, Button, C, Card, Loading, Segmented, Stat, StatGrid, Table, Td, Th, inr, num, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { useNavigate } from "react-router-dom";
import { useBusiness } from "../../contexts/BusinessContext";
import { useCombinedView } from "../../contexts/CombinedViewContext";
import { useDateFilter } from "../../contexts/DateFilterContext";
import { AppBarChart } from "../Charts/AppBarChart";

/*
 * Day by day — orders coming in and returns coming back, Meesho and Flipkart, with the profit
 * the day's orders should make and what the day's returns cost (server: daily_flow.py).
 *   TodayFlowStrip   today at a glance — on Overview and Returns
 *   DailyFlowPanel   the last days, one row each, with a chart — on Daily Profit
 * Every business ticked in the combined view is added together, as Daily Profit does.
 */

const SUM_KEYS = ["orders", "meesho_orders", "flipkart_orders", "units", "cancelled", "payout", "cost", "profit", "priced", "unpriced",
  "estimated", "returns", "customer_returns", "rto", "flipkart_returns", "return_units", "return_loss", "loss_estimated", "loss_unknown", "net"];

const signTone = (v) => (v > 0 ? "good" : v < 0 ? "bad" : undefined);
const dayName = (iso, today) => {
  if (iso === today) return "Today";
  const d = new Date(`${iso}T00:00:00`);
  const t = new Date(`${today}T00:00:00`);
  if ((t - d) / 86400000 === 1) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" });
};

function merge(list) {
  if (list.length === 1) return list[0];
  const byDay = new Map();
  const add = (into, row) => { SUM_KEYS.forEach((k) => { into[k] = (into[k] || 0) + (row[k] || 0); }); };
  list.forEach((r) => r.days.forEach((d) => { if (!byDay.has(d.day)) byDay.set(d.day, { day: d.day }); add(byDay.get(d.day), d); }));
  const totals = {};
  list.forEach((r) => add(totals, r.totals));
  const back = { meesho: 0, flipkart: 0, total: 0, by_day: {} };
  list.forEach((r) => {
    ["meesho", "flipkart", "total"].forEach((k) => { back[k] += r.coming_back[k] || 0; });
    Object.entries(r.coming_back.by_day || {}).forEach(([d, n]) => { back.by_day[d] = (back.by_day[d] || 0) + n; });
  });
  return { ...list[0], days: [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)), totals, coming_back: back };
}

/** The flow for the businesses on screen (every ticked one when combining). */
function useFlow(days, period = null) {
  const { businesses } = useBusiness();
  const combined = useCombinedView();
  const ids = businesses.length > 1 ? combined.selectedIds.filter((id) => businesses.some((b) => b.id === id)) : [];
  const combining = ids.length >= 2;
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const key = `${combining ? ids.join(",") : "one"}|${period ? `${period.from}~${period.to}` : days}|${API}`;
  useEffect(() => {
    let cancelled = false;
    const to = new Date();
    const from = new Date(to.getTime() - (days - 1) * 86400000);
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const q = period ? `date_from=${period.from}&date_to=${period.to}` : `date_from=${iso(from)}&date_to=${iso(to)}`;
    const urls = combining ? ids.map((id) => `/api/business/${id}/profit/daily-flow/?${q}`) : [`${API}/profit/daily-flow/?${q}`];
    const load = () => Promise.all(urls.map((u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))))
      .then((list) => { if (!cancelled) setState({ data: merge(list), error: null, loading: false }); })
      .catch(() => { if (!cancelled) setState((s) => ({ ...s, error: "Couldn't load the day's orders and returns.", loading: false })); });
    load();
    const t = setInterval(load, 5 * 60 * 1000);                     // orders arrive every 5 minutes
    return () => { cancelled = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { ...state, combining, count: combining ? ids.length : 1 };
}

function flowStats(d, back) {
  const est = d.estimated + d.loss_estimated > 0;
  return [
    { label: "Orders in", value: num(d.orders),
      sub: `${d.units} unit${d.units === 1 ? "" : "s"}${d.flipkart_orders ? ` · ${d.flipkart_orders} Flipkart` : ""}${d.cancelled ? ` · ${d.cancelled} cancelled` : ""}` },
    { label: "Profit from orders", value: inr(d.profit), tone: signTone(d.profit),
      sub: d.unpriced ? `${d.unpriced} not priced yet` : est ? "Estimated until paid" : "As paid" },
    { label: "Returns back", value: num(d.returns),
      sub: `${d.customer_returns} customer · ${d.rto} RTO${d.flipkart_returns ? ` · ${d.flipkart_returns} Flipkart` : ""}` },
    { label: "Loss from returns", value: inr(d.return_loss ? -d.return_loss : 0), tone: d.return_loss > 0 ? "bad" : undefined,
      sub: d.loss_unknown ? `${d.loss_unknown} not known yet` : d.loss_estimated ? "Estimated until paid" : "As paid" },
    { label: "Net", value: inr(d.net), tone: signTone(d.net), sub: "Profit less returns" },
    ...(back ? [{ label: "Returns coming", value: num(back.total),
      sub: back.flipkart ? `${back.meesho} Meesho · ${back.flipkart} Flipkart` : "On their way back" }] : []),
  ];
}

const FlowStats = ({ d, back }) => (
  <StatGrid min={140} className="ui-stats--in">{flowStats(d, back).map((t) => <Stat key={t.label} {...t} />)}</StatGrid>
);

/** Today at a glance. */
export function TodayFlowStrip({ style }) {
  const { data, error, combining, count } = useFlow(2);
  const navigate = useNavigate();
  if (error && !data) return null;
  const today = data?.days?.[0];
  return (
    <Card pad={false} style={style} title="Today"
      desc={`Orders in and returns back on Meesho and Flipkart${combining ? `, ${count} businesses together` : ""}. Updates every 5 minutes.`}
      actions={<Button size="sm" iconRight="next" onClick={() => navigate("/daily-profit")}>Day by day</Button>}>
      {!today ? <Loading /> : <FlowStats d={today} back={data.coming_back} />}
    </Card>
  );
}

/** The last days, one row each. */
export function DailyFlowPanel() {
  const mobile = useIsMobile();
  const { range, label: periodLabel } = useDateFilter();
  const hasPeriod = Boolean(range.date_from && range.date_to);
  const [days, setDays] = useState(14);                            // 0: the period chosen at the top of the page
  const usePeriod = days === 0 && hasPeriod;
  const { data, error, loading, combining, count } = useFlow(days || 14, usePeriod ? { from: range.date_from, to: range.date_to } : null);
  const rows = data?.days || [];
  const chart = [...rows].reverse().map((d) => ({ day: dayName(d.day, data.today), profit: Math.round(d.profit), loss: Math.round(d.return_loss) }));
  const coming = data?.coming_back.total || 0;
  return (
    <Card pad={false} title={`Orders in, returns back${combining ? ` · ${count} businesses` : ""}`}
      desc="Each day's orders with the profit they should make, and what the returns delivered back that day cost. Until payments come in, profit uses each SKU's price on Meesho now, and returns the average of the last 90 days."
      actions={<Segmented label="Days" size="sm" value={days} onChange={setDays}
        options={[[7, "7 days"], [14, "14 days"], [30, "30 days"], ...(hasPeriod ? [[0, periodLabel]] : [])].map(([value, label]) => ({ value, label }))} />}>
      {error && <div className="ui-pad"><Alert tone="bad">{error}</Alert></div>}
      {!data ? (loading && <Loading />) : (
        <>
          <FlowStats d={data.totals} />
          {chart.length > 1 && chart.some((d) => d.profit || d.loss) && (
            <div className="ui-pad">
              <AppBarChart dataset={chart} indexKey="day" layout="vertical" height={mobile ? 200 : 240} maxTicks={mobile ? 5 : 10}
                series={[{ dataKey: "profit", label: "Profit from orders", color: C.good }, { dataKey: "loss", label: "Loss from returns", color: C.bad }]}
                valueFormatter={(v) => inr(v)} showLegend />
            </div>
          )}
          <Table minWidth={720}>
            <thead>
              <tr><Th>Day</Th><Th num>Orders</Th><Th num>Units</Th><Th num>Profit</Th><Th num>Returns</Th><Th num>Customer / RTO</Th><Th num>Return loss</Th><Th num>Net</Th></tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.day}>
                  <Td strong nowrap>{dayName(d.day, data.today)}</Td>
                  <Td num>{d.orders}{d.flipkart_orders ? <span className="ui-muted ui-small"> ({d.flipkart_orders} Flipkart)</span> : null}</Td>
                  <Td num>{d.units}</Td>
                  <Td num tone={signTone(d.profit)}
                    title={d.unpriced ? `${d.unpriced} order(s) not priced yet` : undefined}>{inr(d.profit)}{d.estimated ? "*" : ""}</Td>
                  <Td num>{d.returns}</Td>
                  <Td num muted>{d.customer_returns} / {d.rto}</Td>
                  <Td num tone={d.return_loss > 0 ? "bad" : undefined}>{inr(d.return_loss ? -d.return_loss : 0)}{d.loss_estimated ? "*" : ""}</Td>
                  <Td num strong tone={signTone(d.net)}>{inr(d.net)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
          <p className="ui-foot">* Estimated until Meesho or Flipkart pays it.{coming ? ` ${num(coming)} return${coming === 1 ? " is" : "s are"} on the way back.` : ""}</p>
        </>
      )}
    </Card>
  );
}
