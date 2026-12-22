import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Badge, BarList, Button, C, CHART_COLORS, Card, Code, Columns, Count, EmptyState, ErrorState, FilterChips, Grid, Icon, List,
  ListRow, Loading, PageHeader, Pagination, ProductCell, Row, SearchInput, Segmented, SplitBar, Stack, Stat, StatGrid, StatusDot, Switch,
  Toolbar, ago, at, dayLabel, num, useIsMobile,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useAccess } from "../../contexts/AccessContext";
import { withPlatformSplit } from "../shared/Platform";
import { DayColumns } from "../Charts/DayColumns";
import { ParentLinkButton } from "./ParentLink";
// Loaded only when its tab opens.
const FlipkartLiveOrders = React.lazy(() => import("./FlipkartSellerTab").then((m) => ({ default: m.FlipkartLiveOrders })));

/*
 * Orders Panel — every Meesho order across the businesses on this desk, as the
 * worker last pulled them, in tabs like the Meesho supplier panel:
 *
 *   Pending        not accepted yet (auto-accept takes them) + accepted, label not made
 *   Ready to ship  label downloaded, waiting for pickup
 *   Shipped        last 7 days
 *   Cancelled      last 7 days
 *
 * Each tab lists orders one by one, or grouped by parent SKU (SKU Pricing) —
 * a SKU with no parent stands on its own, with a button to link it.
 *
 * Everything is planned by Meesho's own dispatch-by date: "To ship today"
 * is every order due today plus every overdue one still with us, and how far
 * along it is; the dispatch plan lists each day behind and ahead. Meesho's own
 * SLA flags aren't shown — it marks nearly every open order "breaching soon".
 */

const ORDER = ["to_accept", "on_hold", "to_download", "downloaded", "shipped", "cancelled"];

const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const timeOf = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const store = {
  get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
function dayName(iso, today) {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  if (iso === addDays(today, -1)) return "Yesterday";
  return dayLabel(iso);
}
const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;

// ── States ───────────────────────────────────────────────────────────────────
// Colour follows the order's state, the same on every chart and bar here. The open work
// is coloured, what has shipped is grey, so what's left stands out.
const STATE = {
  to_accept: { label: "Not accepted", color: CHART_COLORS[0] },
  on_hold: { label: "On hold", color: CHART_COLORS[0] },
  to_download: { label: "Label to make", color: CHART_COLORS[2] },
  downloaded: { label: "Ready to ship", color: CHART_COLORS[1] },
  shipped: { label: "Shipped", color: C.lineStrong },
  cancelled: { label: "Cancelled", color: C.faint },
};
// Bottom of a stack to the top: what's done sits on the baseline, what still needs doing on top.
const STACK = ["shipped", "downloaded", "to_download", "to_accept"].map((k) => ({ k, ...STATE[k] }));
const OPEN_ST = ["to_accept", "on_hold", "to_download", "downloaded"];
// Pending: still needs something from us before it can ship — not accepted yet, or accepted with no label.
const PENDING_ST = ["to_accept", "on_hold", "to_download"];
const VIEWS = [
  { k: "pending", label: "Pending", st: PENDING_ST },
  { k: "open", label: "All open", st: OPEN_ST },
  { k: "accept", label: "Not accepted", st: ["to_accept", "on_hold"] },
  { k: "label", label: "Label to make", st: ["to_download"] },
  { k: "ready", label: "Ready to ship", st: ["downloaded"] },
  { k: "shipped", label: "Shipped", st: ["shipped"] },
  { k: "cancelled", label: "Cancelled", st: ["cancelled"] },
];
const DUES = [
  { value: "any", label: "Any date" }, { value: "overdue", label: "Overdue" }, { value: "today", label: "Today" },
  { value: "tomorrow", label: "Tomorrow" }, { value: "later", label: "Later" },
];
const TABLE_PAGE = 50;
const PHONE_MAX = 120;
const keyOf = (r) => `${r.business_id}-${r.sub_order_num}`;

/** What an order is waiting on, in words — "Auto-accept 4:15 pm" for one not accepted yet. */
function State({ r, automation }) {
  const auto = r.status === "to_accept" && automation?.enabled && automation.accept_every_minutes;
  return (
    <span className="ui-state"><i style={{ background: STATE[r.status]?.color || C.faint }} aria-hidden />
      {auto ? `Auto-accept ${automation.next_accept_at ? timeOf(automation.next_accept_at) : "soon"}` : STATE[r.status]?.label || r.status}</span>
  );
}

function Due({ r }) {
  if (r.due === "overdue") return <Badge tone="bad">Overdue, {shortDay(r.dispatch_by)}</Badge>;
  if (r.due === "today") return <Badge tone="warn">Today</Badge>;
  if (r.due === "tomorrow") return <Badge>Tomorrow</Badge>;
  return r.dispatch_by ? shortDay(r.dispatch_by) : <span className="ui-faint">—</span>;
}
const ordered = (r) => (r.created_at ? `${shortDay(r.created_at.slice(0, 10))}, ${timeOf(r.created_at)}` : "—");
const parentOf = (r) => (r.parent && r.parent.toLowerCase() !== String(r.sku).toLowerCase() ? r.parent : "");

// ── The orders ───────────────────────────────────────────────────────────────

/** One by one, on a phone. */
function OrderRows({ rows, automation }) {
  return (
    <List>
      {rows.map((r) => (
        <ListRow key={keyOf(r)} image={r.image || true} size={52}
          title={<><Code wrap>{r.sku}</Code> × {r.quantity}</>}
          sub={<>{r.product_name}<br />{[r.business_name, r.courier, r.awb].filter(Boolean).join(" · ")}<br /><Code muted wrap>{r.sub_order_num}</Code></>}>
          <Row gap={8} style={{ marginTop: 6, fontSize: 13 }}><State r={r} automation={automation} /><Due r={r} />{r.express && <Badge tone="info">Express</Badge>}</Row>
        </ListRow>
      ))}
    </List>
  );
}

const SORTS = {
  product: (r) => (r.sku || "").toLowerCase(),
  qty: (r) => r.quantity,
  status: (r) => ORDER.indexOf(r.status),
  due: (r) => r.dispatch_by || "9999",
  ordered: (r) => r.created_at || "",
  business: (r) => r.business_name || "",
  courier: (r) => r.courier || "~",
};

function OrdersTable({ rows, multi, automation, all = false }) {
  const [sort, setSort] = useState({ by: "due", dir: "asc" });
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [rows]);
  const sorted = useMemo(() => {
    const f = SORTS[sort.by], dir = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const x = f(a); const y = f(b);
      return (x < y ? -1 : x > y ? 1 : 0) * dir || (a.created_at || "").localeCompare(b.created_at || "");
    });
  }, [rows, sort]);
  const shown = all ? sorted : sorted.slice((page - 1) * TABLE_PAGE, page * TABLE_PAGE);
  return (
    <>
      <Columns rows={shown} rowKey={keyOf} maxHeight={all ? 420 : 640} sort={sort}
        onSort={(by) => setSort((s) => ({ by, dir: s.by === by && s.dir === "asc" ? "desc" : "asc" }))} cols={[
          { label: "Product", sort: "product", render: (r) => <ProductCell zoom src={r.image} sku={r.sku} name={r.product_name} meta={parentOf(r) && `Parent ${parentOf(r)}`} /> },
          { label: "Qty", sort: "qty", num: true, strong: true, tone: (r) => (r.quantity > 1 ? "bad" : undefined), render: (r) => r.quantity },
          { label: "Order", sort: "ordered", nowrap: true, render: (r) => <><Code>{r.sub_order_num}</Code><div className="ui-muted ui-small">{ordered(r)}</div></> },
          { label: "Status", sort: "status", nowrap: true, render: (r) => <State r={r} automation={automation} /> },
          { label: "Ship by", sort: "due", nowrap: true, render: (r) => <Due r={r} /> },
          multi && { label: "Business", sort: "business", nowrap: true, render: (r) => r.business_name },
          { label: "Courier", sort: "courier", nowrap: true, render: (r) => <>{r.courier || "—"}{r.express && <> <Badge tone="info">Express</Badge></>}{r.awb && <div><Code muted>{r.awb}</Code></div>}</> },
        ].filter(Boolean)} />
      {!all && <Pagination page={page} pageSize={TABLE_PAGE} total={sorted.length} onChange={setPage} />}
    </>
  );
}

/** Orders grouped by parent SKU: one row per parent (a SKU with no parent on its own), its orders underneath. */
function ParentGroups({ rows, phone, canLink, businesses, onLinked, automation }) {
  const [open, setOpen] = useState({});
  const groups = useMemo(() => {
    const acc = {};
    for (const r of rows) {
      const name = r.parent || r.sku || "—";
      const k = `${r.parent ? "p" : "s"}|${name.toLowerCase()}`;
      const g = acc[k] || (acc[k] = { key: k, parent: r.parent, name, orders: [], qty: 0, skus: {}, biz: {}, states: {}, image: r.image, product: r.product_name });
      g.orders.push(r); g.qty += r.quantity;
      g.skus[r.sku] = (g.skus[r.sku] || 0) + r.quantity;
      g.biz[r.business_id] = (g.biz[r.business_id] || 0) + 1;
      g.states[r.status] = (g.states[r.status] || 0) + 1;
      g.image = g.image || r.image;
    }
    return Object.values(acc).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
  }, [rows]);
  const nameOf = (id) => businesses.find((b) => String(b.id) === String(id))?.name || "";
  const loose = groups.filter((g) => !g.parent).length;
  const anyOpen = Object.values(open).some(Boolean);

  return (
    <>
      <div className="ui-bar">
        <span>{plural(groups.length - loose, "parent")}{loose ? `, ${plural(loose, "SKU")} with no parent` : ""}</span>
        {groups.length > 1 && <Button size="sm" variant="ghost" onClick={() => setOpen(anyOpen ? {} : Object.fromEntries(groups.map((g) => [g.key, true])))}>{anyOpen ? "Collapse all" : "Expand all"}</Button>}
      </div>
      <List>
        {groups.map((g) => {
          const isOpen = !!open[g.key];
          const skus = Object.entries(g.skus).sort((a, b) => b[1] - a[1]);
          const linkable = !g.parent ? Object.keys(g.biz).filter((id) => canLink.has(Number(id))) : [];
          const states = ORDER.filter((s) => g.states[s]);
          const biz = Object.entries(g.biz);
          return (
            <div key={g.key} className="ui-group">
              <ListRow image={g.image || true} size={48} active={isOpen} onClick={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))}
                lead={!phone && <Icon name={isOpen ? "down" : "right"} size={18} />}
                title={<>{g.name} {!g.parent && <Badge tone="warn">No parent</Badge>}</>}
                sub={g.parent ? skus.map(([k, n]) => `${k} × ${n}`).join(", ") : g.product}
                right={<><div><b>{plural(g.qty, "piece")}</b></div>{plural(g.orders.length, "order")}</>}
                actions={linkable.length > 0 && linkable.map((id) => (
                  <span key={id}><ParentLinkButton compact businessId={Number(id)} businessName={nameOf(id)} sku={g.name} onLinked={onLinked} />{linkable.length > 1 ? ` ${nameOf(id)}` : ""}</span>
                ))}>
                {(states.length > 1 || biz.length > 1) && (
                  <div className="ui-states">
                    {states.length > 1 && states.map((s) => <span key={s} className="ui-state"><i style={{ background: STATE[s].color }} aria-hidden />{g.states[s]} {STATE[s].label.toLowerCase()}</span>)}
                    {biz.length > 1 && biz.map(([id, n]) => <span key={id} className="ui-muted">{nameOf(id)} {n}</span>)}
                  </div>
                )}
              </ListRow>
              {isOpen && <div className="ui-inset">{phone ? <OrderRows rows={g.orders} automation={automation} /> : <OrdersTable all rows={g.orders} multi={businesses.length > 1} automation={automation} />}</div>}
            </div>
          );
        })}
      </List>
    </>
  );
}

// ── The page ──────────────────────────────────────────────────────────────────

const ViewToggle = ({ v, set }) => <Segmented size="sm" label="Show as" value={v} onChange={set} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />;

function MeeshoOrdersPanel() {
  const phone = useIsMobile();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const [view, setViewState] = useState(() => store.get("op_list", "pending"));
  const [due, setDue] = useState("any");
  const [day, setDay] = useState(null);           // a dispatch date picked on the chart
  const [biz, setBiz] = useState("all");
  const [q, setQ] = useState("");
  const [grouped, setGroupedState] = useState(() => store.get("op_grouped", "0") === "1");
  const [planAs, setPlanAs] = useState("chart");
  const [intakeAs, setIntakeAs] = useState("chart");
  const setView = (v) => { setViewState(v); store.set("op_list", v); };
  const setGrouped = (g) => { setGroupedState(g); store.set("op_grouped", g ? "1" : "0"); };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/meesho-orders/panel/`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || j.detail || "Couldn't read the orders.");
      setD(j); setErr(null);
    } catch (e) { setErr(e.message === "Failed to fetch" ? "Couldn't reach the server." : e.message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  // Everything on the page follows the business picked at the top.
  const all = useMemo(() => (d ? d.orders.filter((r) => biz === "all" || String(r.business_id) === biz) : []), [d, biz]);
  const today = d?.today;

  // Today's dispatch, the dispatch plan and the intake — worked out here so the business filter moves them all.
  const stats = useMemo(() => {
    if (!d) return null;
    const first = addDays(today, -7);
    const last = addDays(today, 7);
    const days = {};
    for (let x = first; x <= last; x = addDays(x, 1)) days[x] = { date: x, to_accept: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0, total: 0, overdue: 0, older: false };
    const plan = { to_accept: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0, overdue: 0 };
    const intake = {};
    for (let x = addDays(today, -6); x <= today; x = addDays(x, 1)) intake[x] = { date: x, orders: 0, pieces: 0, cancelled: 0, open: 0 };
    let overdue = 0;
    const counts = { to_accept: 0, on_hold: 0, to_download: 0, downloaded: 0, shipped: 0, cancelled: 0 };
    for (const r of all) {
      counts[r.status] = (counts[r.status] || 0) + 1;
      const st = r.status === "on_hold" ? "to_accept" : r.status;
      const open = OPEN_ST.includes(r.status);
      if (r.due === "overdue") overdue += 1;
      const db = r.dispatch_by;
      if (db && (open || db >= first)) {
        const key = db < first ? first : db > last ? last : db;
        const x = days[key];
        if (db < first) x.older = true;
        x[st] += 1; x.total += 1;
        if (open && db < today) x.overdue += 1;
        if (db === today || (open && db < today)) { plan[st] += 1; if (open && db < today) plan.overdue += 1; }
      }
      const c = (r.created_at || "").slice(0, 10);
      if (intake[c]) {
        intake[c].orders += 1; intake[c].pieces += r.quantity;
        if (r.status === "cancelled") intake[c].cancelled += 1;
        if (open) intake[c].open += 1;
      }
    }
    // Couriers (accepted, open) and the products with most pieces still to ship — for the business on screen.
    const couriers = {};
    const skus = {};
    for (const r of all) {
      if (r.status === "to_download" || r.status === "downloaded") {
        const name = r.courier || "Courier not assigned yet";
        const x = couriers[name] || (couriers[name] = { key: name, label: name, to_download: 0, downloaded: 0 });
        x[r.status] += 1;
      }
      if (OPEN_ST.includes(r.status)) {
        const k = r.sku || "—";
        const x = skus[k] || (skus[k] = { key: k, label: k, pieces: 0, orders: 0 });
        x.pieces += r.quantity; x.orders += 1;
      }
    }
    return { days: Object.values(days), plan, overdue, counts, intake: Object.values(intake),
      couriers: Object.values(couriers).sort((x, y) => (y.to_download + y.downloaded) - (x.to_download + x.downloaded)),
      skus: Object.values(skus).sort((x, y) => y.pieces - x.pieces).slice(0, 8) };
  }, [d, all, today]);

  const rows = useMemo(() => {
    const want = (VIEWS.find((v) => v.k === view) || VIEWS[0]).st;
    const needle = q.trim().toLowerCase();
    return all.filter((r) => want.includes(r.status)
      && (due === "any" || r.due === due)
      && (!day || (day.older ? r.dispatch_by && r.dispatch_by <= day.date : r.dispatch_by === day.date))
      && (!needle || [r.sku, r.parent, r.product_name, r.sub_order_num, r.awb, r.courier, r.order_num].some((v) => String(v || "").toLowerCase().includes(needle))));
  }, [all, view, due, day, q]);

  if (!d || !stats) return err ? <Card><ErrorState title="The orders didn't load" message={err} onRetry={load} /></Card> : <Loading />;

  const a = d.automation;
  const p = stats.plan;
  const c = stats.counts;
  const dueTotal = p.shipped + p.downloaded + p.to_download + p.to_accept;
  const shippedPct = dueTotal ? Math.round((100 * p.shipped) / dueTotal) : 0;
  const stale = (d.fetched || []).filter((f) => f.stale);
  const multi = d.businesses.length > 1 && biz === "all";
  const canLink = new Set(d.can_link || []);
  const listRef = () => document.getElementById("op-orders")?.scrollIntoView({ behavior: "smooth", block: "start" });
  // A tile lists exactly the orders it counts: any search or day left on is cleared.
  const go = (v, dueK = "any") => { setView(v); setDue(dueK); setDay(null); setQ(""); listRef(); };
  const find = (text) => { setQ(text); setView("open"); setDue("any"); setDay(null); listRef(); };
  const pickDay = (x) => { setDay(day?.date === x.date ? null : x); setDue("any"); if (!["shipped", "cancelled"].includes(view)) setView("open"); listRef(); };
  const viewCount = (v) => all.filter((r) => v.st.includes(r.status) && (due === "any" || r.due === due)
    && (!day || (day.older ? r.dispatch_by && r.dispatch_by <= day.date : r.dispatch_by === day.date))).length;
  const upTo = (x) => (x.older ? `${shortDay(x.date)} and earlier` : dayLabel(x.date));
  const bizRows = d.by_business.map((b) => ({ ...b, pending: b.to_accept + b.on_hold + b.to_download, open: b.to_accept + b.on_hold + b.to_download + b.downloaded }));
  const intakeTotal = stats.intake.reduce((n, x) => n + x.orders, 0);
  const intakeCxl = stats.intake.reduce((n, x) => n + x.cancelled, 0);
  const pending = PENDING_ST.reduce((n, k) => n + c[k], 0);
  const notAccepted = c.to_accept + c.on_hold;
  const isOn = (k) => view === k && due === "any" && !day;
  const narrowed = due !== "any" || day || q;
  const clear = () => { setDue("any"); setDay(null); setQ(""); };

  return (
    <Stack>
      <Toolbar right={<Button icon="refresh" onClick={load} loading={loading}>Refresh</Button>}>
        {d.businesses.length > 1 && (
          <FilterChips label="Business" value={biz} onChange={(v) => { setBiz(v); setDay(null); }}
            options={[{ value: "all", label: "All businesses" }, ...d.businesses.map((b) => ({ value: String(b.id), label: b.name }))]} />
        )}
        {(d.fetched || []).map((f) => (
          <StatusDot key={f.business} tone={f.stale ? "warn" : "good"} title={f.read_at ? `Orders read ${at(f.read_at)}` : ""}>{f.business} read {ago(f.read_at)}</StatusDot>
        ))}
      </Toolbar>
      {err && <Alert tone="bad">{err}</Alert>}
      {stale.length > 0 && (
        <Alert tone="warn" title="These numbers may be behind" actions={<Button size="sm" to="/business-profile?section=meesho">Meesho setup</Button>}>
          {stale.map((f) => f.business).join(", ")}: orders last read {ago(stale[0].read_at)}. Check the sync.
        </Alert>
      )}

      <Card title={<>To ship today <Count>{num(dueTotal)}</Count></>} desc={dueTotal ? `${shippedPct}% shipped. Everything due today, and anything overdue still here.` : "Nothing is due today."}
        actions={p.overdue > 0 && <Button size="sm" onClick={() => go("open", "overdue")} iconRight="next">{num(p.overdue)} overdue</Button>}>
        <SplitBar height={10} legend parts={STACK.map((s) => ({ label: s.label, value: p[s.k], color: s.color }))} />
      </Card>

      <StatGrid min={150}>
        <Stat label="Pending" value={num(pending)} active={isOn("pending")} onClick={() => go("pending")}
          sub={pending ? `${num(notAccepted)} to accept, ${num(c.to_download)} without a label` : "All accepted and labelled"} />
        <Stat label="Not accepted" value={num(notAccepted)} active={isOn("accept")} onClick={() => go("accept")}
          sub={a.enabled && a.accept_every_minutes ? `Accepted by itself ${timeOf(a.next_accept_at)}` : "Auto-accept is off"} />
        <Stat label="Label to make" value={num(c.to_download)} active={isOn("label")} onClick={() => go("label")}
          sub={a.next_labels_at ? `Next labels ${at(a.next_labels_at)}` : "Accepted, no label yet"} />
        <Stat label="Ready to ship" value={num(c.downloaded)} active={isOn("ready")} onClick={() => go("ready")} sub="Waiting for pickup" />
        <Stat label="Overdue" value={num(stats.overdue)} tone={stats.overdue ? "bad" : undefined} active={due === "overdue"} onClick={() => go("open", "overdue")}
          sub={stats.overdue ? "Ship-by date passed" : "Nothing late"} />
      </StatGrid>

      <div className="ui-split-2">
        <Card title="When orders must ship" desc="A week back to a week ahead. Pick a day to list its orders." actions={<ViewToggle v={planAs} set={setPlanAs} />} pad={planAs === "chart"}>
          {planAs === "chart" ? (
            <DayColumns data={stats.days} series={STACK} today={today} picked={day?.date} ariaLabel="Orders by ship-by date, split by state"
              onPick={(x) => { if (x.total) pickDay(x); }}
              labelOf={(x, isToday, tight) => (isToday ? "Today" : tight ? `${x.older ? "≤" : ""}${Number(x.date.slice(8))}` : `${x.older ? "≤" : ""}${shortDay(x.date)}`)}
              tip={(x, total) => (
                <>
                  <div><b>{upTo(x)}</b>{x.date === today ? ", today" : ""}</div>
                  {[...STACK].reverse().map((s) => <div key={s.k}><i style={{ background: s.color }} />{s.label} <b>{num(x[s.k])}</b></div>)}
                  <div>{num(total)} in all{x.cancelled > 0 ? `, ${num(x.cancelled)} cancelled` : ""}</div>
                  {x.overdue > 0 && <div style={{ color: C.bad }}>{num(x.overdue)} overdue</div>}
                </>
              )} />
          ) : (
            <Columns rows={[...stats.days].reverse().filter((x) => x.total)} rowKey={(x) => x.date} onRow={pickDay} empty="Nothing to ship in these two weeks." cols={[
              { label: "Ship by", nowrap: true, strong: true, render: (x) => <>{x.older ? upTo(x) : dayName(x.date, today)}{x.overdue ? <> <Badge tone="bad">{x.overdue} overdue</Badge></> : null}</> },
              { label: "Not accepted", num: true, render: (x) => num(x.to_accept) }, { label: "Label to make", num: true, render: (x) => num(x.to_download) },
              { label: "Ready", num: true, render: (x) => num(x.downloaded) }, { label: "Shipped", num: true, render: (x) => num(x.shipped) },
              { label: "Cancelled", num: true, muted: true, render: (x) => num(x.cancelled) }, { label: "Total", num: true, strong: true, render: (x) => num(x.total) },
            ]} />
          )}
        </Card>
        <Card title="Orders coming in" desc={`${num(intakeTotal)} in the last 7 days, ${intakeTotal ? Math.round((100 * intakeCxl) / intakeTotal) : 0}% cancelled since`} actions={<ViewToggle v={intakeAs} set={setIntakeAs} />} pad={intakeAs === "chart"}>
          {intakeAs === "chart" ? (
            <DayColumns data={stats.intake} series={[{ k: "orders", label: "Orders", color: CHART_COLORS[0] }]} today={today} ariaLabel="Orders placed per day" height={252}
              labelOf={(x, isToday) => (isToday ? "Today" : new Date(`${x.date}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short" }))}
              tip={(x) => (
                <>
                  <div><b>{dayLabel(x.date)}</b></div>
                  <div><b>{num(x.orders)}</b> orders, {num(x.pieces)} pieces</div>
                  <div>{num(x.open)} still open, {num(x.cancelled)} cancelled</div>
                </>
              )} />
          ) : (
            <Columns rows={[...stats.intake].reverse()} rowKey={(x) => x.date} cols={[
              { label: "Placed", nowrap: true, strong: true, render: (x) => dayName(x.date, today) }, { label: "Orders", num: true, render: (x) => num(x.orders) },
              { label: "Pieces", num: true, render: (x) => num(x.pieces) }, { label: "Open", num: true, render: (x) => num(x.open) }, { label: "Cancelled", num: true, muted: true, render: (x) => num(x.cancelled) },
            ]} />
          )}
        </Card>
      </div>

      <div id="op-orders" style={{ scrollMarginTop: 12 }}>
        <Card pad={false} title={<>Orders <Count>{num(rows.length)}</Count></>} desc={plural(rows.reduce((n, r) => n + r.quantity, 0), "piece")}
          actions={<Switch checked={grouped} onChange={setGrouped} label="Group by parent SKU" />}>
          <Toolbar inCard>
            <FilterChips label="Order state" value={view} onChange={setView} options={VIEWS.map((v) => ({ value: v.k, label: v.label, count: viewCount(v) }))} />
          </Toolbar>
          <Toolbar inCard>
            <SearchInput value={q} onChange={setQ} placeholder="SKU, product, order, AWB or courier" aria-label="Search orders" />
            <Segmented label="Ship by" options={DUES} value={day ? null : due} onChange={(x) => { setDue(x); setDay(null); }} />
            {day && <Button icon="close" onClick={() => setDay(null)}>Due {day.older ? upTo(day) : dayName(day.date, today).toLowerCase()}</Button>}
          </Toolbar>
          {!rows.length ? (
            view === "pending" && !narrowed ? <EmptyState icon="checkCircle" title="No pending orders">Every order is accepted and has its label.</EmptyState>
              : <EmptyState icon="search" title={q ? `Nothing matches “${q}”` : "No orders here"} action={narrowed && <Button size="sm" onClick={clear}>Clear filters</Button>} />
          ) : grouped ? <ParentGroups rows={rows} phone={phone} canLink={canLink} businesses={d.businesses} onLinked={load} automation={a} />
            : phone ? <><OrderRows rows={rows.slice(0, PHONE_MAX)} automation={a} />
              {rows.length > PHONE_MAX && <div className="ui-foot">Showing {PHONE_MAX} of {num(rows.length)}. Search or filter to narrow the list.</div>}</>
              : <OrdersTable rows={rows} multi={multi} automation={a} />}
        </Card>
      </div>

      <Grid min={300}>
        <Card pad={false} title="By business" desc="Open orders.">
          <Columns rows={bizRows} rowKey={(b) => b.business} empty="No open orders."
            onRow={d.businesses.length > 1 ? (r) => { const b = d.businesses.find((x) => x.name === r.business); if (b) setBiz(String(b.id)); } : undefined} cols={[
              { label: "Business", render: (b) => (
                <div style={{ minWidth: 110 }}>{b.business}<div style={{ marginTop: 5 }}><SplitBar height={6} parts={[
                  { label: "Not accepted", value: b.to_accept + b.on_hold, color: STATE.to_accept.color },
                  { label: "Label to make", value: b.to_download, color: STATE.to_download.color },
                  { label: "Ready to ship", value: b.downloaded, color: STATE.downloaded.color }]} /></div></div>) },
              { label: "Pending", num: true, render: (b) => num(b.pending) }, { label: "Open", num: true, strong: true, render: (b) => num(b.open) },
              { label: "Late", num: true, tone: (b) => (b.overdue ? "bad" : undefined), render: (b) => num(b.overdue) },
            ]} />
        </Card>
        <Card title="By courier" desc="Accepted and waiting to ship.">
          {stats.couriers.length ? (
            <BarList onRow={(r) => find(r.label === "Courier not assigned yet" ? "" : r.label)} rows={stats.couriers.map((x) => ({
              key: x.key, label: x.label, value: x.downloaded + x.to_download, tooltip: `${x.label}: ${x.downloaded} ready to ship, ${x.to_download} without a label`,
              parts: [{ label: "Ready to ship", value: x.downloaded, color: STATE.downloaded.color }, { label: "Label to make", value: x.to_download, color: STATE.to_download.color }] }))} />
          ) : <EmptyState compact icon="truck" title="Nothing accepted is waiting to ship" />}
        </Card>
        <Card title="Most pieces to ship" desc="By SKU, across open orders.">
          {stats.skus.length ? <BarList onRow={(r) => find(r.label)} rows={stats.skus.map((x) => ({ key: x.key, label: x.label, value: x.pieces, tooltip: `${x.label}: ${x.pieces} pieces in ${x.orders} orders` }))} />
            : <EmptyState compact icon="inventory" title="Nothing open" />}
        </Card>
      </Grid>
    </Stack>
  );
}

// Every marketplace's orders on one desk: Meesho by default, Flipkart under
// ?platform=flipkart — the same address the other pages use.
const DESC = "Every open order and where it stands, by the day it must be dispatched.";
const BothPanels = withPlatformSplit(MeeshoOrdersPanel, () => (
  <React.Suspense fallback={<Loading />}><FlipkartLiveOrders /></React.Suspense>
), { title: "Orders panel", desc: DESC });

export function OrdersPanelTab() {
  const { isPathVisible } = useAccess();
  if (isPathVisible("/flipkart-seller")) return <BothPanels />;
  return <Stack><PageHeader title="Orders panel" desc={DESC} /><MeeshoOrdersPanel /></Stack>;
}
