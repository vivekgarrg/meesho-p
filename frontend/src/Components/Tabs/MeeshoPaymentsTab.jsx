import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Button, Card, Code, Columns, Count, EmptyState, Grid, List, ListRow, OrderStatus, ProductCell, SearchInput, Select, Stack, Stat,
  StatGrid, StatusDot, Toolbar, Waiting, at, dayLabel, fmt, inr, num,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho Payments — the panel's Payments page as the sync worker last read it
 * (every two hours): money paid in the last 30 days and due in the next 7, day
 * by day, and every order payment still outstanding. Completed payments are
 * imported into the Payments tables by the same worker; outstanding ones are
 * kept apart, because they haven't been paid yet.
 */

const BUSY = ["QUEUED", "RUNNING"];
const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);

/** Payouts by date, merged across businesses. */
function Payouts({ title, rows, upcoming, multi }) {
  const byDate = useMemo(() => {
    const m = new Map();
    rows.forEach((r) => {
      const d = m.get(r.date) || { date: r.date, net: 0, orders: 0, ads: 0, parts: [] };
      d.net += r.net || 0; d.orders += r.orders || 0; d.ads += r.ads || 0;
      d.parts.push(r);
      m.set(r.date, d);
    });
    return [...m.values()].sort((a, b) => (upcoming ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
  }, [rows, upcoming]);
  const utr = (p) => (!upcoming && p.transfer_id ? <>UTR <Code muted copy>{p.transfer_id}</Code></> : null);
  return (
    <Card pad={false} title={title}>
      <List maxHeight={380} empty={upcoming ? "No payout is due yet." : "No payout read yet."}>
        {byDate.map((d) => (
          <ListRow key={d.date} title={dayLabel(d.date)}
            sub={multi ? d.parts.map((p) => <div key={p.business_name}>{p.business_name} {fmt(p.net)} {utr(p)}</div>)
              : <>Orders {inr(d.orders)}{d.ads ? `, ads ${inr(d.ads)}` : ""} {utr(d.parts[0] || {})}</>}
            right={<b>{fmt(d.net)}</b>} />
        ))}
      </List>
    </Card>
  );
}

export function MeeshoPaymentsTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [due, setDue] = useState("all");
  const [biz, setBiz] = useState("all");
  const [shown, setShown] = useState(100);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-orders/payments/`);
      setFailed(!res.ok);
      if (res.ok) setData(await res.json());
    } catch { setFailed(true); /* the last state stays */ }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, data?.syncing ? 5000 : 60000);
    return () => clearInterval(t);
  }, [load, data?.syncing]);
  useEffect(() => { setShown(100); }, [q, due, biz]);

  const refresh = async () => {
    setError(null);
    const res = await fetch(`${API}/meesho-orders/payments/refresh/`, { method: "POST" }).catch(() => null);
    if (!res || !res.ok) {
      const d = res ? await res.json().catch(() => ({})) : {};
      setError(d.error || "Couldn't start a refresh.");
    }
    load();
  };

  const accounts = (data?.accounts || []).filter((a) => biz === "all" || String(a.business_id) === biz);
  const multi = (data?.accounts.length || 0) > 1;
  const outstanding = useMemo(() => (data?.outstanding || []).filter((o) => (biz === "all" || String(o.business_id) === biz)), [data, biz]);
  const dueDates = useMemo(() => [...new Set(outstanding.map((o) => o.expected).filter(Boolean))].sort(), [outstanding]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return outstanding.filter((o) => (due === "all" || o.expected === due)
      && (!needle || `${o.sub_order_no} ${o.sku} ${o.product} ${o.status}`.toLowerCase().includes(needle)));
  }, [outstanding, q, due]);

  if (!data) return <Waiting failed={failed} onRetry={load} skeleton />;
  if (!data.connected) {
    return <Card><EmptyState icon="link" title="No Meesho account is connected here yet" action={<Button to="/business-profile?section=meesho" size="sm">Open Meesho setup</Button>}>Connect one and its payments are read by themselves.</EmptyState></Card>;
  }

  // Each payout carries when its business's payments were last read from Meesho.
  const paid = accounts.flatMap((a) => a.paid.map((p) => ({ ...p, business_name: a.business_name, updated_at: a.fetched_at })));
  const upcoming = accounts.flatMap((a) => a.upcoming.map((p) => ({ ...p, business_name: a.business_name, updated_at: a.fetched_at })));
  const outTotal = sum(outstanding, (o) => o.amount);
  const each = multi && biz === "all";

  return (
    <Stack>
      <Toolbar right={<Button icon="refresh" onClick={refresh} loading={data.syncing}>{data.syncing ? "Reading payments…" : "Refresh"}</Button>}>
        {multi && (
          <Select value={biz} onChange={(e) => setBiz(e.target.value)} aria-label="Business">
            <option value="all">All businesses</option>
            {data.accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
          </Select>
        )}
        <span className="ui-muted ui-small">Read from Meesho every two hours. What was settled in the last {data.paid_days || 15} days goes into Payments by itself.</span>
      </Toolbar>
      {error && <Alert tone="bad">{error}</Alert>}

      <StatGrid min={190}>
        <Stat label="Paid lately" value={inr(sum(accounts, (a) => a.paid_total))} sub={`${paid.length} payout${paid.length === 1 ? "" : "s"}`} />
        <Stat label="On its way" value={inr(sum(accounts, (a) => a.upcoming_total))} sub="Meesho's estimate" />
        <Stat label="Orders not paid yet" value={num(outstanding.length)} sub={`${inr(outTotal)} to settle`} tone={outstanding.length ? "warn" : undefined} />
        <Stat label="Ads taken off lately" value={inr(Math.abs(sum(paid, (p) => p.ads)))} sub="From the payouts paid" />
      </StatGrid>

      <Grid min={320}>
        <Payouts title="Upcoming payouts" rows={upcoming} upcoming multi={each} />
        <Payouts title="Recent payouts" rows={paid} multi={each} />
      </Grid>

      <Card pad={false} title={<>Orders not paid yet <Count>{num(rows.length)}</Count></>} desc="Kept apart from Payments until Meesho pays them.">
        <Toolbar inCard>
          <SearchInput value={q} onChange={setQ} placeholder="Sub-order, SKU or status" aria-label="Search orders not paid yet" />
          <Select value={due} onChange={(e) => setDue(e.target.value)} aria-label="Expected on">
            <option value="all">Every date ({outstanding.length})</option>
            {dueDates.map((d) => <option key={d} value={d}>{dayLabel(d)} ({outstanding.filter((o) => o.expected === d).length})</option>)}
          </Select>
        </Toolbar>
        <Columns rows={rows.slice(0, shown)} rowKey={(o) => `${o.business_id}-${o.sub_order_no}-${o.expected}`} empty={outstanding.length ? "Nothing matches." : "Nothing outstanding, or not read yet."} cols={[
          { label: "Expected", nowrap: true, render: (o) => dayLabel(o.expected) },
          each && { label: "Business", render: (o) => o.business_name },
          { label: "Sub-order", render: (o) => <Code>{o.sub_order_no}</Code> },
          { label: "Product", render: (o) => <ProductCell noImage sku={o.sku} name={o.product} /> },
          { label: "Status", render: (o) => <OrderStatus status={o.status} /> },
          { label: "Units", num: true, render: (o) => o.quantity ?? "—" },
          { label: "Sale", num: true, render: (o) => fmt(o.sale) },
          { label: "Payment", num: true, strong: true, tone: (o) => ((o.amount || 0) < 0 ? "bad" : undefined), render: (o) => fmt(o.amount) },
          { label: "Updated", nowrap: true, muted: true, render: (o) => (o.updated_at ? at(o.updated_at) : "Never") },
        ].filter(Boolean)} />
        {rows.length > shown && <div className="ui-foot"><Button onClick={() => setShown((n) => n + 200)} size="sm">Show {Math.min(200, rows.length - shown)} more of {num(rows.length - shown)}</Button></div>}
      </Card>

      <Card pad={false} title="Last read from Meesho">
        <Columns rows={accounts} rowKey={(a) => a.business_id} cols={[
          { label: "Business", strong: true, render: (a) => a.business_name },
          { label: "Read", render: (a) => (!a.last_run ? <StatusDot>Not read yet. Press Refresh</StatusDot> : BUSY.includes(a.last_run.status) ? <StatusDot tone="info">Reading now…</StatusDot>
            : <StatusDot tone={a.last_run.status === "FAILED" ? "bad" : "good"}>{at(a.last_run.finished_at || a.last_run.queued_at)}. {a.last_run.message}</StatusDot>) },
          { label: "Newest payment saved", nowrap: true, render: (a) => dayLabel(a.table_last_payment_date) },
        ]} />
      </Card>
    </Stack>
  );
}
