import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  Alert, Badge, BarList, Button, C, Card, Code, EmptyRow, ErrorState, FilterChips, Icon, List, ListRow, Modal, PageSkeleton, Row,
  SearchInput, Segmented, SplitBar, Stack, Stat, StatGrid, Switch, Table, Td, Th, Thumb, Toolbar, confirm, num, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { ParentLinkButton } from "./ParentLink";

/*
 * Meesho → Return Analysis, kept simple:
 *
 *   1. how many orders reached customers, how many customers sent back, how many were RTO
 *   2. every product (open one for its SKUs): returned of delivered, its return %, a status
 *      flag — and beside the flag, Pause / Resume (or Link to parent for a SKU without one).
 *      A product with several SKUs gets "Pause…": pause just the SKUs that are bad (the
 *      product and its other SKUs stay on the Listing Hub), or the whole product.
 *   3. why customers send things back
 *   4. the Auto-pause switch — off unless an admin turns it on
 *
 * Counted per order (server: return_guard.simple_view): of the orders placed in the window,
 * each counts once by how it ended. Return % = returned by customers ÷ delivered to customers.
 * RTOs (never reached a customer) and parcels still on the way are not in it. The window
 * ends 10 days ago so its customers have had time to return.
 */

const STATUS = {
  over: { label: "Over limit", tone: "bad" },
  high: { label: "High", tone: "warn" },
  ok: { label: "Fine", tone: "good" },
  few: { label: "Too few orders", tone: "neutral" },
  paused: { label: "Paused", tone: "neutral", icon: "pause" },
};
const FILTERS = [["all", "All"], ["over", "Over limit"], ["high", "High"], ["paused", "Paused"]];
const fmtDay = (iso) => new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

async function post(path, body) {
  const r = await fetch(`${API}/meesho-orders/return-analysis/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Failed (${r.status})`);
  return j;
}

function Flag({ status }) {
  const s = STATUS[status] || STATUS.ok;
  return <Badge tone={s.tone} icon={s.icon}>{s.label}</Badge>;
}

/** Kept and returned, of everything delivered, as one bar. */
const Kept = ({ e }) => <SplitBar parts={[{ label: "Kept", value: e.delivered, color: C.lineStrong }, { label: "Returned", value: e.returns, color: C.bad }]} />;

/** What can be done beside a row's flag: Pause / Resume, or Link to parent. */
function Action({ e, d, onDone, parentPaused, onChoose }) {
  const [busy, setBusy] = useState(false);
  if (e.level === "unlinked") {
    return d.can_link.includes(e.business)
      ? <ParentLinkButton compact businessId={e.business} businessName={e.business_name} sku={e.key} onLinked={onDone} />
      : <span className="ui-muted ui-small">No parent</span>;
  }
  if (!d.can_pause) return null;
  if (e.level === "sku" && parentPaused) return <span className="ui-muted ui-small">Paused with product</span>;
  // Several SKUs: choose which — one SKU, some, or the whole product.
  if (e.level === "parent" && !e.paused && onChoose && (e.skus?.length > 1 || e.paused_skus > 0)) {
    return (
      <Button icon="pause" onClick={(ev) => { ev.stopPropagation(); onChoose(e); }} size="sm">Pause…</Button>
    );
  }
  const what = e.level === "sku" ? `SKU ${e.key}` : `${e.key}${e.skus?.length > 1 ? ` and its ${e.skus.length} SKUs` : ""}`;
  const act = async (ev) => {
    ev.stopPropagation();
    if (!(await confirm(e.paused ? `Make ${what} active again?` : `Pause ${what}? It disappears from the Listing Hub (not from Meesho).`))) return;
    setBusy(true);
    try {
      await post("pause/", { business: e.business, ...(e.level === "sku" ? { sku: e.key } : { parent: e.key }), paused: !e.paused,
        note: e.rate != null ? `${e.rate}% returned (${e.returns} of ${e.orders} delivered)` : "" });
      onDone();
    } catch (err) { toast(err.message, "bad"); } finally { setBusy(false); }
  };
  return (
    <Button icon={e.paused ? "play" : "pause"} onClick={act} loading={busy} size="sm">{e.paused ? "Resume" : "Pause"}</Button>
  );
}

/** One product (or SKU): picture, name, returned of delivered, return rate, flag, and what can be done about it. */
function SkuRow({ e, d, onDone, open, onToggle, sub = false, parentPaused = false, onChoose }) {
  const canOpen = !sub && e.skus?.length > 0;
  return (
    <tr onClick={canOpen ? onToggle : undefined} aria-expanded={canOpen ? open : undefined} className={[canOpen && "is-click", open && "is-open", sub && "is-sub"].filter(Boolean).join(" ")}>
      <Td>
        <Row gap={10} wrap={false}>
          {canOpen ? <Icon name={open ? "down" : "right"} size={18} /> : <span style={{ width: 18, flexShrink: 0 }} />}
          {!sub && <Thumb src={e.image} size={40} />}
          <div style={{ minWidth: 0 }}>
            <div style={{ overflowWrap: "anywhere", fontWeight: sub ? 400 : 500 }}>{sub ? <Code wrap>{e.key}</Code> : e.key}</div>
            {!sub && (
              <div className="ui-muted ui-small">
                {e.level === "unlinked" ? "SKU without a parent" : `${e.skus.length} SKU${e.skus.length === 1 ? "" : "s"}`}
                {e.paused_skus > 0 && `, ${e.paused_skus} paused`}{d.businesses.length > 1 ? ` · ${e.business_name}` : ""}
              </div>
            )}
          </div>
        </Row>
      </Td>
      <Td style={{ minWidth: 200 }}>
        <Kept e={e} />
        <div className="ui-muted ui-small" style={{ marginTop: 4 }}>{num(e.returns)} of {num(e.orders)} delivered{e.rto ? `, ${num(e.rto)} RTO` : ""}</div>
      </Td>
      <Td num strong tone={e.status === "over" ? "bad" : e.status === "high" ? "warn" : undefined}>{e.rate == null ? "—" : `${e.rate}%`}</Td>
      <Td nowrap><Flag status={e.status} /></Td>
      <Td nowrap num><Action e={e} d={d} onDone={onDone} parentPaused={parentPaused} onChoose={onChoose} /></Td>
    </tr>
  );
}

/**
 * Pause a product's SKUs one by one — or the whole product. Each SKU's button
 * acts at once; a paused SKU leaves the Listing Hub while the product and its
 * other SKUs stay on it.
 */
function PauseChooser({ e, d, onDone, onClose }) {
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const why = (x) => (x.rate != null ? `${x.rate}% returned (${x.returns} of ${x.orders} delivered)` : "");
  const send = async (id, body) => {
    setBusy(id); setErr(null);
    try { await post("pause/", { business: e.business, ...body }); await onDone(); }
    catch (ex) { setErr(ex.message); } finally { setBusy(null); }
  };
  const whole = async () => {
    if (!(await confirm(`Pause the whole product ${e.key} — all ${e.skus.length} SKUs? It disappears from the Listing Hub (not from Meesho).`))) return;
    await send("whole", { parent: e.key, paused: true, note: why(e) });
    onClose();
  };
  return (
    <Modal title={`Pause ${e.key}`} desc="Pause only the SKUs that come back too often. The product and its other SKUs stay on the Listing Hub, and nothing changes on Meesho."
      onClose={onClose} pad={false}
      footer={<>
        <Button icon="pause" onClick={whole} disabled={!!busy} variant="danger">{busy === "whole" ? "Pausing…" : `Pause all ${e.skus.length} SKUs`}</Button>
        <Button onClick={onClose} variant="primary">Done</Button>
      </>}>
      {err && <div className="ui-pad"><Alert tone="bad">{err}</Alert></div>}
      <List>
        {e.skus.map((x) => (
          <ListRow key={x.key} title={<><Code wrap>{x.key}</Code> <Flag status={x.status} /></>}
            sub={x.orders ? `${x.rate}% returned, ${num(x.returns)} of ${num(x.orders)} delivered` : "No orders in this period"}
            actions={<Button icon={x.paused ? "play" : "pause"} disabled={!!busy} loading={busy === x.key} size="sm" onClick={() => send(x.key, { sku: x.key, paused: !x.paused, note: why(x) })}>
              {x.paused ? "Resume" : "Pause"}</Button>} />
        ))}
      </List>
    </Modal>
  );
}

function AutoPause({ d, onChange }) {
  const [busy, setBusy] = useState(false);
  const on = d.auto_pause;
  const r = d.rules;
  const flip = async () => {
    if (!on && !(await confirm(`Turn on auto-pause?\n\nEvery morning at 7 am, any product (or SKU) whose customers return more than ${r.return_pct}% of what was delivered — with at least ${r.min_orders} delivered — is paused by itself.`))) return;
    setBusy(true);
    try { await post("auto/", { on: !on }); onChange(); } catch (e) { toast(e.message, "bad"); } finally { setBusy(false); }
  };
  return (
    <Card title="Pause by itself" desc={on ? `Every morning at 7 am, products over ${r.return_pct}% returned (with ${r.min_orders} or more delivered) are paused.`
      : "Off. Nothing is paused unless someone presses Pause below."}
      actions={d.can_pause ? <Switch checked={on} onChange={flip} disabled={busy} label={busy ? "Saving…" : on ? "On" : "Off"} /> : <Badge tone={on ? "good" : "neutral"}>{on ? "On" : "Off"}</Badge>} />
  );
}

export function MeeshoReturnAnalysis() {
  const [days, setDays] = useState(30);
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState({});
  const [choosing, setChoosing] = useState(null);      // the product whose SKUs are being paused

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`${API}/meesho-orders/return-analysis/simple/?days=${days}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || j.detail || "Couldn't read the returns.");
      setD(j); setErr(null);
    } catch (e) { setErr(e.message === "Failed to fetch" ? "Couldn't reach the server." : e.message); }
    finally { setLoading(false); }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => {
    const c = { all: 0, over: 0, high: 0, paused: 0 };
    for (const e of d?.products || []) {
      c.all += 1;
      if (e.status === "paused" || e.paused_skus > 0) c.paused += 1;
      if (e.status !== "paused" && c[e.status] !== undefined) c[e.status] += 1;
    }
    return c;
  }, [d]);
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const shows = (e) => filter === "all" || e.status === filter || (filter === "paused" && e.paused_skus > 0);
    return (d?.products || []).filter((e) => shows(e)
      && (!needle || e.key.toLowerCase().includes(needle) || e.skus.some((s) => s.key.toLowerCase().includes(needle))));
  }, [d, filter, q]);

  if (!d) return err ? <Card><ErrorState title="The returns didn't load" message={err} onRetry={load} /></Card> : <PageSkeleton />;
  const t = d.totals;
  const r = d.rules;
  const choice = choosing && d.products.find((x) => x.level === "parent" && x.business === choosing.business && x.key === choosing.key);

  return (
    <Stack style={{ opacity: loading ? 0.6 : 1 }}>
      <Toolbar>
        <Segmented label="Period" value={days} onChange={setDays} options={[30, 60, 90].map((x) => ({ value: x, label: `${x} days` }))} />
        <span className="ui-muted ui-small">
          Orders placed {fmtDay(d.from)} to {fmtDay(d.to)}{d.businesses.length > 1 ? `, ${d.businesses.length} businesses` : ""}. The last {d.settle_days} days are left out, as customers can still return those.
        </span>
      </Toolbar>
      {err && <Alert tone="bad">{err}</Alert>}

      <StatGrid min={170}>
        <Stat label="Delivered to customers" value={num(t.orders)} sub={`of ${num(t.shipped)} shipped`} />
        <Stat label="Returned by customers" value={t.rate == null ? "—" : `${t.rate}%`} sub={`${num(t.returns)} of ${num(t.orders)} delivered`} tone={t.rate > r.return_pct ? "bad" : t.rate >= r.watch_pct ? "warn" : undefined} />
        <Stat label="Never delivered (RTO)" value={num(t.rto)} sub={t.rto_rate == null ? "" : `${t.rto_rate}% of shipped, not in the return rate`} />
        <Stat label="Still on the way" value={num(t.open)} sub="No result yet, not counted" />
      </StatGrid>

      <AutoPause d={d} onChange={load} />
      {choice && <PauseChooser e={choice} d={d} onDone={load} onClose={() => setChoosing(null)} />}

      <Card pad={false} title="Products" desc={`Returned by customers, of what was delivered. Over limit is above ${r.return_pct}% with ${r.min_orders} or more delivered; high is ${r.watch_pct}% and up.`}>
        <Toolbar inCard>
          <SearchInput value={q} onChange={setQ} placeholder="Product or SKU" aria-label="Search products" />
          <FilterChips label="Show" value={filter} onChange={setFilter} options={FILTERS.map(([value, label]) => ({ value, label, count: counts[value] }))} />
        </Toolbar>
        <Table>
          <thead><tr><Th>Product</Th><Th>Kept and returned</Th><Th num>Returned</Th><Th>Status</Th><Th /></tr></thead>
          <tbody>
            {list.length === 0 && <EmptyRow cols={5}>{q ? "No product matches that search." : filter === "all" ? "No orders in this period." : "Nothing here, which is good."}</EmptyRow>}
            {list.map((e) => {
              const k = `${e.level}|${e.business}|${e.key}`;
              return (
                <React.Fragment key={k}>
                  <SkuRow e={e} d={d} onDone={load} open={!!open[k]} onToggle={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}
                    onChoose={(p) => setChoosing({ business: p.business, key: p.key })} />
                  {open[k] && e.skus.map((s) => <SkuRow key={s.key} e={s} d={d} onDone={load} sub parentPaused={e.paused} />)}
                </React.Fragment>
              );
            })}
          </tbody>
        </Table>
      </Card>

      {d.reasons.length > 0 && (
        <Card title="Why customers send things back">
          <BarList rows={d.reasons.map((x) => ({ key: x.reason, label: x.reason, value: x.count }))} />
        </Card>
      )}
    </Stack>
  );
}
