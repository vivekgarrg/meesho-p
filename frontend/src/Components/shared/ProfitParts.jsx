import React, { useEffect, useState } from "react";
import {
  Alert, Badge, Button, C, Card, Headline, Icon, IconButton, Meter, Money, Stat, StatGrid, StatusDot, Table, Td, Th, fmt, num,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * The parts the Meesho and Flipkart overviews are both made of: the net profit
 * with its eye, what each outcome came to, and a period against the one before.
 */

const HIDDEN = <span style={{ color: C.lineStrong, letterSpacing: "0.08em" }}>₹ ••••••</span>;

/** Net profit for the period, covered until the eye is clicked. */
export function ProfitHeadline({ label, net, shown, onToggle, figures, combinedCount, children }) {
  return (
    <Headline
      label={`Net profit · ${label}`}
      aside={(
        <>
          <IconButton size="sm" icon={shown ? "viewOff" : "view"} label={shown ? "Hide profit and loss" : "Show profit and loss"} onClick={onToggle} />
          {combinedCount > 0 && <Badge tone="brand">{combinedCount} businesses together</Badge>}
        </>
      )}
      value={shown ? <Money value={net} style={{ fontWeight: 700 }} /> : HIDDEN}
      figures={figures.map(({ secret, ...f }) => (secret && !shown ? { ...f, value: HIDDEN, tone: undefined } : f))}>
      {children}
    </Headline>
  );
}

/**
 * One figure per way an order can end: its profit, how many, what share.
 *   rows [{ label, tone, count, pct, net, note?, onClick? }]
 */
export function OutcomeStrip({ title = "By outcome", desc, rows }) {
  return (
    <Card title={title} desc={desc} pad={false}>
      <StatGrid min={150} className="ui-stats--in">
        {rows.map((o) => (
          <Stat key={o.label} label={o.label} value={<Money value={o.net} />} sub={`${num(o.count)} orders · ${o.pct}%`} onClick={o.onClick} hint={o.onClick ? "See these payments" : undefined}>
            <Meter value={Number(o.pct)} tone={o.tone} height={4} label={o.label} style={{ marginTop: 8 }} />
          </Stat>
        ))}
      </StatGrid>
    </Card>
  );
}

/**
 * The same outcomes as a statement: paid, cost, net.
 *   split  also shows what the cost is made of   rows [{ label, tone, note, count, gross, cost, purchase, packaging, gst, net, apart }]
 *   apart  a row that is listed but not in the total
 */
export function OutcomeTable({ title = "Settlement by outcome", desc, rows, split = false }) {
  const inTotal = rows.filter((r) => !r.apart);
  const sum = (k) => inTotal.reduce((a, r) => a + Number(r[k] || 0), 0);
  const cost = (v) => (Number(v) ? fmt(Math.abs(Number(v))) : "—");
  return (
    <Card title={title} desc={desc} pad={false}>
      <Table minWidth={split ? 860 : 560}>
        <thead>
          <tr>
            <Th>Outcome</Th><Th num>Orders</Th><Th num>Settlement</Th>
            {split && <><Th num>Purchase</Th><Th num>Packaging</Th><Th num>GST</Th></>}
            <Th num>Cost</Th><Th num>Net profit</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <Td><StatusDot tone={r.tone}>{r.label}</StatusDot>{r.note && <div className="ui-muted ui-small">{r.note}</div>}</Td>
              <Td num>{num(r.count)}</Td>
              <Td num>{fmt(r.gross || 0)}</Td>
              {split && <><Td num muted>{cost(r.purchase)}</Td><Td num muted>{cost(r.packaging)}</Td><Td num muted>{cost(r.gst)}</Td></>}
              <Td num>{cost(r.cost)}</Td>
              <Td num><Money value={Number(r.net || 0)} /></Td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <Td strong>Total</Td>
            <Td num strong>{num(sum("count"))}</Td>
            <Td num strong>{fmt(sum("gross"))}</Td>
            {split && <><Td num strong>{cost(sum("purchase"))}</Td><Td num strong>{cost(sum("packaging"))}</Td><Td num strong>{cost(sum("gst"))}</Td></>}
            <Td num strong>{cost(sum("cost"))}</Td>
            <Td num strong><Money value={sum("net")} /></Td>
          </tr>
        </tfoot>
      </Table>
    </Card>
  );
}

/** One thing that needs someone, and where to go for it. */
export function Nudge({ tone = "warn", icon, title, children, action, onClick }) {
  return <Alert tone={tone} icon={icon} title={title} actions={<Button size="sm" iconRight="next" onClick={onClick}>{action}</Button>}>{children}</Alert>;
}

/**
 * Lifetime revenue and profit — every order to date, whatever period the page is
 * filtered to. Hidden until clicked (it is the number you don't want on show at a
 * glance) and only fetched on the first reveal. The server keeps the answer until
 * new data is uploaded or edited, so showing it again is instant.
 */
export function LifetimeTotals({ combinedIds, path = "profit/overall/" }) {
  const [shown, setShown] = useState(false);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const key = `${API}|${path}|${combinedIds?.join(",") || ""}`;

  // A different business (or combined selection) means different totals.
  useEffect(() => { setData(null); setFailed(false); setShown(false); }, [key]);

  useEffect(() => {
    if (!shown || data || loading) return undefined;
    const ctrl = new AbortController();
    setLoading(true);
    setFailed(false);
    const urls = combinedIds
      ? combinedIds.map((id) => `/api/business/${id}/${path}`)
      : [`${API}/${path}`];
    Promise.all(urls.map((u) => fetch(u, { signal: ctrl.signal }).then((r) => (r.ok ? r.json() : Promise.reject(r)))))
      .then((list) => {
        const sum = (k) => list.reduce((a, d) => a + Number(d[k] || 0), 0);
        setData({ gross: sum("gross_revenue"), settled: sum("total_settled"), profit: sum("net_profit"), orders: sum("order_count") });
      })
      .catch((e) => { if (e?.name !== "AbortError") setFailed(true); })
      .finally(() => setLoading(false));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, key]);

  const cell = (value) => (!shown ? HIDDEN : !data ? "…" : value);
  return (
    <Card style={{ padding: "12px 18px" }}>
      <div className="ui-sofar">
        <span className="ui-label"><Icon name="history" size={18} /> All time</span>
        <span>Revenue <b>{cell(fmt(data?.gross ?? 0))}</b></span>
        <span>Profit <b>{cell(<Money value={data?.profit ?? 0} />)}</b></span>
        {shown && data && <span className="ui-muted">{fmt(data.settled)} paid on {num(data.orders)} orders</span>}
        {shown && failed && <span style={{ color: C.bad }}>Couldn't load — hide and show again.</span>}
        <Button size="sm" variant="quiet" icon={shown ? "viewOff" : "view"} onClick={() => setShown((v) => !v)} style={{ marginLeft: "auto" }}>{shown ? "Hide" : "Show"}</Button>
      </div>
    </Card>
  );
}

// ── A period against the one before ──────────────────────────────────────────
const DAY_MS = 86400000;
export const parseYmd = (s) => {
  const [y, m, d] = String(s).split("-").map(Number);
  return new Date(y, m - 1, d);
};
const toYmd = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;

/** The period right before `range`: the previous calendar month when the range
 *  is a whole month, otherwise an equally long span ending the day before. */
export function previousRange(range) {
  if (!range?.date_from || !range?.date_to) return null;
  const from = parseYmd(range.date_from);
  const to = parseYmd(range.date_to);
  const wholeMonth =
    from.getDate() === 1 &&
    to.getFullYear() === from.getFullYear() &&
    to.getMonth() === from.getMonth() &&
    new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate() === to.getDate();
  if (wholeMonth) {
    const pf = new Date(from.getFullYear(), from.getMonth() - 1, 1);
    const pt = new Date(from.getFullYear(), from.getMonth(), 0);
    return { date_from: toYmd(pf), date_to: toYmd(pt) };
  }
  const len = Math.round((to - from) / DAY_MS) + 1;
  return { date_from: toYmd(new Date(from.getTime() - len * DAY_MS)), date_to: toYmd(new Date(from.getTime() - DAY_MS)) };
}

/** Days a period covers — capped at today, so a month in progress isn't averaged
 *  over days that haven't happened. All time: from the first order day to the last. */
export function daysCovered(range, orderDates) {
  let from;
  let to;
  if (range?.date_from && range?.date_to) {
    from = parseYmd(range.date_from);
    to = parseYmd(range.date_to);
  } else {
    const ds = [...(orderDates || [])].map(String).sort();
    if (!ds.length) return 1;
    from = parseYmd(ds[0]);
    to = parseYmd(ds[ds.length - 1]);
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (to > today && from <= today) to = today;
  return Math.max(1, Math.round((to - from) / DAY_MS) + 1);
}

export const ratio = (n, d) => (Number(d) > 0 ? (Number(n) / Number(d)) * 100 : null);
export const pctOf = (n, d) => (d > 0 ? ((Number(n) / Number(d)) * 100).toFixed(1) : "0.0");
export const fmtPct = (v) => (v == null || Number.isNaN(v) ? "—" : `${v.toFixed(1)}%`);
export const fmtNum = (v) => (v == null || Number.isNaN(v) ? "—" : v.toLocaleString("en-IN", { maximumFractionDigits: 1 }));

/** Change against the previous period. `mode` "pct": relative %, "pts": percentage points.
 *  `goodWhenDown` flips the colour where lower is better (returns, RTO). */
export function Delta({ cur, prev, mode = "pct", goodWhenDown }) {
  if (cur == null || prev == null || (mode === "pct" && prev === 0)) return <span className="ui-faint">—</span>;
  const diff = mode === "pct" ? ((cur - prev) / Math.abs(prev)) * 100 : cur - prev;
  if (Math.abs(diff) < 0.05) return <span className="ui-faint">no change</span>;
  const up = diff > 0;
  const good = goodWhenDown ? !up : up;
  return (
    <span className="ui-delta" style={{ color: good ? C.good : C.bad }}>
      <Icon name={up ? "up" : "down"} size={16} />{Math.abs(diff).toFixed(1)}{mode === "pct" ? "%" : " pts"}
    </span>
  );
}

/** Figures of this period, the last one, and the change. rows [{ label, cur, prev, f, mode, down }] */
export function CompareTable({ rows, prevLabel, hasPrev }) {
  return (
    <Table>
      <thead><tr><Th>Figure</Th><Th num>This period</Th>{hasPrev && <><Th num>{prevLabel || "Before"}</Th><Th num>Change</Th></>}</tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <Td>{r.label}</Td>
            <Td num strong>{r.f(r.cur)}</Td>
            {hasPrev && <Td num muted>{r.f(r.prev)}</Td>}
            {hasPrev && <Td num><Delta cur={r.cur} prev={r.prev} mode={r.mode} goodWhenDown={r.down} /></Td>}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export const NoChart = ({ children = "Nothing in this period." }) => <p className="ui-muted" style={{ padding: "48px 0", textAlign: "center", fontSize: 13 }}>{children}</p>;
