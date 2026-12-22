import React, { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Code, Columns, ErrorState, Field, FieldGrid, Input, Loading, Modal, SearchInput, Segmented, Stack,
  Stat, StatGrid, Toolbar, confirm, num, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho Inventory → Leave: put a business on leave — every catalog live on Meesho
 * paused, kept paused (checked every hour: anything live again is paused again),
 * and brought back at the end, or when you end it. Server: meesho_leave.py; the
 * work is the sync worker's (MeeshoLeaveJob).
 */

const STATUS = {
  SCHEDULED: ["info", "Scheduled"], PAUSING: ["warn", "Pausing"], ON_LEAVE: ["warn", "On leave"], RESUMING: ["warn", "Bringing back"],
  ENDED: ["good", "Ended"], CANCELLED: ["neutral", "Cancelled"], FAILED: ["bad", "Failed"],
};
const ITEM = {
  PAUSED: ["warn", "Paused"], PAUSE_FAILED: ["bad", "Not paused"], RESUMED: ["good", "Back"], RESUME_FAILED: ["bad", "Not back yet"], KEPT_PAUSED: ["neutral", "Stays paused, no stock"],
};
const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
// <input type="datetime-local"> value ↔ ISO.
const toLocal = (iso) => { if (!iso) return ""; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocal = (v) => (v ? new Date(v).toISOString() : "");

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/meesho-leave/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

const State = ({ of, value }) => { const [tone, label] = of[value] || ["neutral", value]; return <Badge tone={tone}>{label}</Badge>; };

/** Every SKU a leave paused, with the stock it had. */
function Items({ leave }) {
  const [d, setD] = useState(null);
  const [q, setQ] = useState("");
  useEffect(() => { call(`${leave.id}/items/`).then((r) => setD(r.ok ? r.data : { items: [], error: r.data.error })); }, [leave.id]);
  const rows = (d?.items || []).filter((x) => !q || `${x.sku_id} ${x.catalog_id}`.toLowerCase().includes(q.toLowerCase()));
  if (!d) return <Loading />;
  if (d.error) return <Alert tone="bad">{d.error}</Alert>;
  return (
    <Stack gap={10}>
      <SearchInput value={q} onChange={setQ} placeholder="Search SKU or catalog" />
      <div className="ui-frame">
        <Columns dense rows={rows} rowKey={(x) => `${x.product_id}-${x.variation_id}`} maxHeight={360} minWidth={560} empty="No SKU matches." cols={[
          { label: "SKU id", render: (x) => <><Code wrap>{x.sku_id || x.product_id}</Code>{x.variation && x.variation !== "Free Size" && <div className="ui-small ui-muted">{x.variation}</div>}</> },
          { label: "Catalog", render: (x) => <Code muted>{x.catalog_id}</Code> },
          { label: "Stock before", num: true, render: (x) => x.stock ?? "—" },
          { label: "Now", render: (x) => <><State of={ITEM} value={x.state} />{x.message && <div className="ui-small ui-muted">{x.message}</div>}</> },
          { label: "Went live again", num: true, render: (x) => (x.times_repaused ? `${x.times_repaused} ${x.times_repaused === 1 ? "time" : "times"}` : "—") },
        ]} />
      </div>
    </Stack>
  );
}

function LeaveCard({ b, admin, reload }) {
  const l = b.leave;
  const [ends, setEnds] = useState(toLocal(l?.ends_at));
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  useEffect(() => { setEnds(toLocal(l?.ends_at)); }, [l?.ends_at]);
  if (!l) return <Card title={b.business_name} desc={b.connected ? "Selling as usual." : "Meesho account not connected."} />;
  const scheduled = l.status === "SCHEDULED";
  const end = async () => {
    if (!(await confirm(scheduled ? { title: `Cancel ${b.business_name}'s leave?`, body: "Nothing has been paused yet.", action: "Cancel leave" }
      : { title: `End ${b.business_name}'s leave now?`, body: "Every catalog it paused is brought back on Meesho.", action: "End leave" }))) return;
    setBusy(true);
    const r = await call(`${l.id}/end/`, "POST", {});
    setBusy(false);
    toast(r.ok ? `${b.business_name}: ${scheduled ? "leave cancelled" : "bringing every catalog back now"}.` : r.data.error || "Couldn't end it.", r.ok ? "good" : "bad");
    reload();
  };
  const saveEnd = async () => {
    setBusy(true);
    const r = await call(`${l.id}/`, "PATCH", { ends_at: fromLocal(ends) });
    setBusy(false);
    toast(r.ok ? `${b.business_name}: the leave ends ${ends ? at(fromLocal(ends)) : "when you end it"}.` : r.data.error || "Couldn't change it.", r.ok ? "good" : "bad");
    reload();
  };
  const c = l.counts || {};
  return (
    <Card pad={false} title={<>{b.business_name} <State of={STATUS} value={l.status} /></>} desc={`From ${at(l.starts_at)} ${l.ends_at ? `to ${at(l.ends_at)}` : "until you end it"}${l.note ? `. ${l.note}` : ""}`}
      actions={(
        <>
          {l.skus > 0 && <Button size="sm" onClick={() => setShow(true)}>See {num(l.skus)} SKUs</Button>}
          {admin && ["SCHEDULED", "ON_LEAVE"].includes(l.status) && <Button size="sm" icon={scheduled ? undefined : "play"} variant={scheduled ? "secondary" : "primary"} onClick={end} loading={busy}>{scheduled ? "Cancel leave" : "End leave and sell again"}</Button>}
        </>
      )}>
      <StatGrid className="ui-stats--in">
        <Stat label="SKUs paused" value={num(c.PAUSED || 0)} />
        <Stat label="Catalogs" value={num(l.catalogs)} />
        <Stat label="Went live, paused again" value={num(l.repaused)} />
        <Stat label="Last hourly check" value={l.last_guard_at ? new Date(l.last_guard_at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "—"} />
        {c.PAUSE_FAILED > 0 && <Stat label="Not paused yet" value={num(c.PAUSE_FAILED)} tone="bad" sub="Tried again every hour" />}
      </StatGrid>
      {(l.message || (admin && ["SCHEDULED", "PAUSING", "ON_LEAVE"].includes(l.status))) && (
        <div className="ui-card__body">
          {l.message && <p className="ui-small">{l.message}</p>}
          {admin && ["SCHEDULED", "PAUSING", "ON_LEAVE"].includes(l.status) && (
            <div className="ui-actions" style={{ marginTop: l.message ? 12 : 0 }}>
              <label className="ui-inline ui-small">Ends <Input type="datetime-local" size="sm" value={ends} onChange={(e) => setEnds(e.target.value)} style={{ width: "auto" }} /></label>
              <Button size="sm" onClick={saveEnd} disabled={busy || ends === toLocal(l.ends_at)}>Save</Button>
              {ends && <Button size="sm" variant="quiet" onClick={() => setEnds("")}>No end date</Button>}
            </div>
          )}
        </div>
      )}
      <Modal open={show} onClose={() => setShow(false)} size="lg" title="SKUs this leave paused" desc={b.business_name}>{show && <Items leave={l} />}</Modal>
    </Card>
  );
}

function NewLeave({ free, onClose, onDone }) {
  const [pick, setPick] = useState({});
  const [startNow, setStartNow] = useState(true);
  const [starts, setStarts] = useState("");
  const [ends, setEnds] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const chosen = free.filter((b) => pick[b.business]);

  const go = async () => {
    const names = chosen.map((b) => b.business_name).join(", ");
    const when = startNow ? "now" : at(fromLocal(starts));
    if (!(await confirm({ title: `Put ${names} on leave?`, action: "Go on leave", body: `From ${when} ${ends ? `until ${at(fromLocal(ends))}` : "until you end it"}. `
      + "Every catalog live on Meesho is paused, with each SKU's stock recorded first, and kept paused. They all come back at the end." }))) return;
    setBusy(true); setErr(null);
    const r = await call("", "POST", { businesses: chosen.map((b) => b.business), starts_at: startNow ? "" : fromLocal(starts), ends_at: fromLocal(ends), note: why });
    setBusy(false);
    if (!r.ok) { setErr(r.data.error || "Couldn't start the leave."); return; }
    toast(`${names}: ${startNow ? "pausing every live catalog now" : `on leave from ${when}`}.`, "good");
    onDone();
  };
  return (
    <Modal open onClose={onClose} busy={busy} title="Go on leave" desc="Every catalog live on Meesho is paused and kept paused, then brought back at the end."
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={go} loading={busy} disabled={!chosen.length || (!startNow && !starts)}>{chosen.length > 1 ? `Go on leave for ${chosen.length} businesses` : "Go on leave"}</Button></>}>
      <Stack gap={14}>
        <Field label="Businesses" required><Stack gap={8}>{free.map((b) => <Checkbox key={b.business} label={b.business_name} checked={!!pick[b.business]} onChange={(on) => setPick({ ...pick, [b.business]: on })} />)}</Stack></Field>
        <Field label="Starts"><div className="ui-actions"><Segmented label="Starts" value={startNow ? "now" : "at"} onChange={(v) => setStartNow(v === "now")} options={[{ value: "now", label: "Now" }, { value: "at", label: "At a set time" }]} />
          {!startNow && <Input type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} aria-label="Start time" style={{ width: "auto" }} />}</div></Field>
        <FieldGrid min={200}>
          <Field label="Ends" optional hint="Empty means until you end it."><Input type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
          <Field label="Note" optional><Input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Diwali holidays" maxLength={200} /></Field>
        </FieldGrid>
        {err && <Alert tone="bad">{err}</Alert>}
      </Stack>
    </Modal>
  );
}

export function MeeshoLeaveTab() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok) { setD(r.data); setErr(null); } else setErr(r.data.error || "Couldn't read the leaves.");
  }, []);
  const moving = (d?.businesses || []).some((b) => ["PAUSING", "RESUMING"].includes(b.leave?.status));
  useEffect(() => {
    load();
    const t = setInterval(load, moving ? 15000 : 60000);
    return () => clearInterval(t);
  }, [load, moving]);

  if (!d) return err ? <ErrorState title="Couldn't load the leaves" message={err} onRetry={load} /> : <Loading />;
  const free = d.businesses.filter((b) => b.connected && !b.leave);
  const retry = async (l) => {
    const r = await call(`${l.id}/end/`, "POST", {});
    toast(r.ok ? `${l.business_name}: bringing the rest back.` : r.data.error || "Couldn't bring them back.", r.ok ? "good" : "bad");
    load();
  };

  return (
    <Stack>
      {err && <Alert tone="bad">{err}</Alert>}
      <Toolbar right={d.is_admin && free.length > 0 && <Button variant="primary" icon="leave" onClick={() => setAdding(true)}>Go on leave</Button>}>
        <p className="ui-small ui-muted" style={{ flex: "1 1 320px", maxWidth: 760 }}>Away for a while? A business on leave has every live catalog paused on Meesho, checked every hour so nothing comes back early, and all of them brought back at the end.</p>
      </Toolbar>
      {d.businesses.map((b) => <LeaveCard key={b.business} b={b} admin={d.is_admin} reload={load} />)}
      {d.past.length > 0 && (
        <Card pad={false} title="Past leaves">
          <Columns rows={d.past} rowKey={(l) => l.id} minWidth={720} detail={(l) => (l.skus > 0 ? <Items leave={l} /> : <p className="ui-small ui-muted">Nothing was paused.</p>)} cols={[
            { label: "Business", strong: true, render: (l) => l.business_name },
            { label: "Status", nowrap: true, render: (l) => <State of={STATUS} value={l.status} /> },
            { label: "From", nowrap: true, render: (l) => at(l.starts_at) },
            { label: "To", render: (l) => <>{at(l.resumed_at || l.ends_at)}{l.ended_how && <div className="ui-small ui-muted">{l.ended_how === "manual" ? `Ended by ${l.ended_by || "hand"}` : l.ended_how === "auto" ? "Ended at its time" : ""}</div>}</> },
            { label: "SKUs back", render: (l) => <>{num(l.counts.RESUMED || 0)}{l.counts.RESUME_FAILED > 0 && <span className="ui-bad">, {num(l.counts.RESUME_FAILED)} not yet</span>}{l.counts.KEPT_PAUSED > 0 && <span className="ui-muted">, {num(l.counts.KEPT_PAUSED)} stay paused</span>}{l.message && <div className="ui-small ui-muted">{l.message}</div>}</> },
            { label: "", num: true, render: (l) => d.is_admin && l.can_retry && <Button size="sm" variant="soft" onClick={(e) => { e.stopPropagation(); retry(l); }}>Bring the rest back</Button> },
          ]} />
        </Card>
      )}
      {adding && <NewLeave free={free} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
    </Stack>
  );
}
