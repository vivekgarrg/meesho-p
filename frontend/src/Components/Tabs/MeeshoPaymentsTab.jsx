import React, { useState, useEffect, useCallback, useMemo } from "react";
import { Badge, Button, C, Card, Input, Loading, MONO, Select, Spinner, StatGrid, Table, Td, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { Link } from "react-router-dom";

/*
 * Meesho Payments — the panel's Payments page as the sync worker last read it
 * (every two hours): money paid in the last 30 days and due in the next 7, day
 * by day, and every order payment still outstanding. Completed payments are
 * imported into the Payments tables by the same worker; outstanding ones are
 * kept apart, because they haven't been paid yet.
 */

const BUSY = ["QUEUED", "RUNNING"];
const inr = (v) => (v === null || v === undefined ? "—" : `₹${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`);
const inr2 = (v) => (v === null || v === undefined ? "—" : `₹${Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short" }) : "—");
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never");
const sum = (xs, f) => xs.reduce((n, x) => n + (f(x) || 0), 0);

function Stat({ label, value, sub, tone }) {
  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 3, minWidth: 0 }}>
      <span style={{ fontSize: 13, fontWeight: 600, color: tone }}>{label}</span>
      <span style={{ fontSize: 24, fontWeight: 700, lineHeight: 1.1 }}>{value}</span>
      {sub && <span style={{ fontSize: 12, color: C.muted }}>{sub}</span>}
    </Card>
  );
}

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
  return (
    <Card pad={false} style={{ minWidth: 0 }}>
      <div style={{ padding: "12px 14px", fontWeight: 600, fontSize: 14, borderBottom: `1px solid ${C.sunken}` }}>{title}</div>
      <div style={{ maxHeight: 360, overflowY: "auto" }}>
        {byDate.length === 0 && <div style={{ padding: 18, color: C.faint, fontSize: 13, textAlign: "center" }}>Nothing here yet.</div>}
        {byDate.map((d) => (
          <div key={d.date} style={{ padding: "9px 14px", borderBottom: `1px solid ${C.sunken}`, display: "flex", flexDirection: "column", gap: 2 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
              <span style={{ fontWeight: 600, fontSize: 13 }}>{day(d.date)}</span>
              <span style={{ fontWeight: 700, fontSize: 16, color: upcoming ? C.info : C.good }}>{inr2(d.net)}</span>
            </div>
            <span style={{ fontSize: 12, color: C.muted }}>
              orders {inr(d.orders)}{d.ads ? ` · ads ${inr(d.ads)}` : ""}
              {d.parts[0]?.updated_at ? ` · updated ${when(d.parts.map((p) => p.updated_at).sort()[0])}` : ""}
              {!upcoming && !multi && d.parts[0]?.transfer_id ? ` · UTR ${d.parts[0].transfer_id}` : ""}
            </span>
            {multi && d.parts.map((p) => (
              <span key={p.business_name} style={{ fontSize: 12, color: C.muted }}>
                {p.business_name}: {inr2(p.net)}{!upcoming && p.transfer_id ? ` · UTR ${p.transfer_id}` : ""}
              </span>
            ))}
          </div>
        ))}
      </div>
    </Card>
  );
}

export function MeeshoPaymentsTab() {
  const isMobile = useIsMobile();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState("");
  const [due, setDue] = useState("all");
  const [biz, setBiz] = useState("all");
  const [shown, setShown] = useState(100);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/meesho-orders/payments/`);
      if (res.ok) setData(await res.json());
    } catch { /* keep the last state */ }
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

  if (!data) return <Loading />;
  if (!data.connected) {
    return <Card style={{ fontSize: 13, color: C.ink2 }}>No Meesho account is connected here yet. <Link to="/meesho/settings" style={{ color: C.brand, fontWeight: 600 }}>Connect one under Settings</Link>.</Card>;
  }

  // Each payout carries when its business's payments were last read from Meesho.
  const paid = accounts.flatMap((a) => a.paid.map((p) => ({ ...p, business_name: a.business_name, updated_at: a.fetched_at })));
  const upcoming = accounts.flatMap((a) => a.upcoming.map((p) => ({ ...p, business_name: a.business_name, updated_at: a.fetched_at })));
  const outTotal = sum(outstanding, (o) => o.amount);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
        <p style={{ fontSize: 13, color: C.muted, margin: 0, maxWidth: 760 }}>
          Read from the Meesho panel every two hours. Payments settled in the last {data.paid_days || 15} days go straight into the{" "}
          <Link to="/payments" style={{ color: C.brand, fontWeight: 600 }}>Payments</Link> tables — no file to upload. Outstanding payments
          (every upcoming payout date Meesho has data for) are listed here and kept apart, since they haven't been paid yet.
        </p>
        <Button icon="refresh" onClick={refresh} disabled={data.syncing} variant="primary" style={{ minWidth: 170 }}>
          {data.syncing ? <><Spinner size={14} />Reading payments…</> : "Refresh payments"}
        </Button>
      </div>
      {error && <div style={{ color: C.bad, fontWeight: 600, fontSize: 13 }}>{error}</div>}

      <div style={{ display: "flex", flexDirection: "column", gap: 3, fontSize: 13, color: C.muted }}>
        {accounts.map((a) => (
          <span key={a.business_id}>
            {multi && <b style={{ color: C.ink2 }}>{a.business_name}: </b>}
            {a.last_run ? (BUSY.includes(a.last_run.status) ? "reading now…"
              : <>last read {when(a.last_run.finished_at || a.last_run.queued_at)} — <span style={{ color: a.last_run.status === "FAILED" ? C.bad : C.ink2 }}>{a.last_run.message}</span></>)
              : "not read yet — press Refresh payments"}
            {a.table_last_payment_date && <> · latest payment in the table: <b>{day(a.table_last_payment_date)}</b></>}
          </span>
        ))}
      </div>

      <StatGrid>
        <Stat label="Paid · recent payouts" value={inr(sum(accounts, (a) => a.paid_total))} sub={`${plural(paid.length, "payout")}`} tone="good" />
        <Stat label="Upcoming payouts" value={inr(sum(accounts, (a) => a.upcoming_total))} sub="Meesho's estimate" tone="info" />
        <Stat label="Outstanding orders" value={outstanding.length.toLocaleString("en-IN")} sub={`${inr(outTotal)} to settle`} tone="warn" />
        <Stat label="Ads deducted · recent" value={inr(Math.abs(sum(paid, (p) => p.ads)))} sub="from paid payouts" tone="bad" />
      </StatGrid>

      {multi && (
        <Select value={biz} onChange={(e) => setBiz(e.target.value)} size="sm" style={{ alignSelf: "flex-start" }}>
          <option value="all">All businesses</option>
          {data.accounts.map((a) => <option key={a.business_id} value={String(a.business_id)}>{a.business_name}</option>)}
        </Select>
      )}

      <div style={{ display: "grid", gap: 12, gridTemplateColumns: isMobile ? "minmax(0, 1fr)" : "repeat(2, minmax(0, 1fr))" }}>
        <Payouts title="Upcoming payouts" rows={upcoming} upcoming multi={multi && biz === "all"} />
        <Payouts title="Recent payouts" rows={paid} multi={multi && biz === "all"} />
      </div>

      <Card pad={false}>
        <div style={{ padding: "12px 14px", display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", borderBottom: `1px solid ${C.sunken}` }}>
          <span style={{ fontWeight: 600, fontSize: 14, flex: 1, minWidth: 160 }}>Outstanding order payments</span>
          <Select value={due} onChange={(e) => setDue(e.target.value)} size="sm">
            <option value="all">Every date ({outstanding.length})</option>
            {dueDates.map((d) => <option key={d} value={d}>{day(d)} ({outstanding.filter((o) => o.expected === d).length})</option>)}
          </Select>
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search sub-order, SKU, status…" style={{ width: isMobile ? "100%" : 260 }} />
        </div>

          <Table>
            <thead><tr>{["Expected", ...(multi && biz === "all" ? ["Business"] : []), "Sub-order", "SKU", "Status", "Qty", "Sale", "Settlement", "Updated at"].map((h) => (
              <th key={h}>{h}</th>
            ))}</tr></thead>
            <tbody>
              {rows.length === 0 && <tr><Td colSpan={10} muted style={{ textAlign: "center" }}>{outstanding.length ? "Nothing matches." : "Nothing outstanding — or not read yet."}</Td></tr>}
              {rows.slice(0, shown).map((o) => (
                <tr key={`${o.business_id}-${o.sub_order_no}-${o.expected}`}>
                  <Td nowrap>{day(o.expected)}</Td>
                  {multi && biz === "all" && <td>{o.business_name}</td>}
                  <td style={{ fontFamily: MONO }}>{o.sub_order_no}</td>
                  <Td nowrap style={{ fontFamily: MONO, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis" }} title={o.product}>{o.sku}</Td>
                  <td><Badge tone={/rto|return/i.test(o.status) ? "bad" : /deliver/i.test(o.status) ? "good" : "info"}>{o.status || "—"}</Badge></td>
                  <Td num>{o.quantity ?? "—"}</Td>
                  <Td num>{inr2(o.sale)}</Td>
                  <Td num strong tone={(o.amount || 0) < 0 ? "bad" : undefined}>{inr2(o.amount)}</Td>
                  <Td nowrap title={o.updated_at ? new Date(o.updated_at).toLocaleString("en-IN") : ""}>{when(o.updated_at)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>

        {rows.length > shown && (
          <div style={{ padding: 10, textAlign: "center" }}>
            <Button onClick={() => setShown((n) => n + 200)} size="sm">Show more ({rows.length - shown} more)</Button>
          </div>
        )}
      </Card>
    </div>
  );
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
