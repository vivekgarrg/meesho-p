import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Code, Columns, EmptyState, ErrorState, Field, FieldGrid, FilterChips, Input, Loading, Meter, Modal,
  SearchInput, Stack, Thumb, Toolbar, confirm, num, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * Meesho Inventory → Stock limits: "I have 5 mufflers — stop selling when they're gone."
 * A parent's pieces are counted down by every order of its SKUs, in every business sharing its
 * pricing; when none are left every listing of it live on Meesho is paused, kept paused, and
 * brought back when stock is added. Server: stock_limits.py (checked after every orders pull).
 */

const STATUS = { ACTIVE: ["good", "Selling"], STOPPING: ["warn", "Pausing on Meesho"], STOPPED: ["bad", "Stopped, none left"], RESUMING: ["warn", "Bringing back"], ENDED: ["neutral", "Ended"] };
const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");
const pieces = (n) => `${num(n)} ${n === 1 ? "piece" : "pieces"}`;
const isLow = (l) => l.left > 0 && l.left <= Math.max(1, Math.ceil(l.quantity * 0.2));

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/stock-limits/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

/** More pieces for one product. When none were left, its paused listings come back too. */
function AddStock({ l, reload }) {
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const n = parseInt(add, 10);
  const go = async () => {
    if (!n || n < 1) return;
    setBusy(true);
    const r = await call(`${l.id}/`, "PATCH", { quantity: l.quantity + n });
    setBusy(false);
    toast(r.ok ? `${l.parent}: ${pieces(n)} added${["STOPPED", "STOPPING"].includes(l.status) ? ". Its listings are coming back on Meesho" : ""}.` : r.data.error || "Couldn't add the stock.", r.ok ? "good" : "bad");
    setAdd("");
    reload();
  };
  return (
    <span className="ui-inline">
      <Input type="number" min={1} inputMode="numeric" size="sm" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Pieces" aria-label={`Pieces to add to ${l.parent}`} onKeyDown={(e) => e.key === "Enter" && go()} style={{ flex: "none", width: 84 }} />
      <Button size="sm" variant={l.left === 0 ? "primary" : "secondary"} onClick={go} loading={busy} disabled={!(n > 0)}>{l.left === 0 ? "Add and sell again" : "Add"}</Button>
    </span>
  );
}

/** Start counting a product's pieces down. */
function NewLimit({ d, onClose, onDone }) {
  const [parent, setParent] = useState("");
  const [qty, setQty] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const limited = new Set(d.limits.map((l) => l.parent.toLowerCase()));
  const known = d.parents.find((p) => p.item_id.toLowerCase() === parent.trim().toLowerCase());
  const taken = known && limited.has(known.item_id.toLowerCase());
  const ready = known && !taken && parseInt(qty, 10) > 0;
  const go = async () => {
    if (!ready) return;
    setBusy(true); setErr(null);
    const r = await call("", "POST", { parent: known.item_id, quantity: parseInt(qty, 10) });
    setBusy(false);
    if (!r.ok) { setErr(r.data.error || "Couldn't set the limit."); return; }
    toast(`${r.data.parent}: ${pieces(r.data.quantity)}. Every order from now on counts.`, "good");
    onDone();
  };
  return (
    <Modal open onClose={onClose} busy={busy} title="Set a stock limit" desc="Every order of the product's SKUs counts its pieces down. When none are left, its listings are paused on Meesho."
      footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={go} loading={busy} disabled={!ready}>Set limit</Button></>}>
      <Stack gap={14}>
        <FieldGrid min={180}>
          <Field label="Product (parent)" required error={taken ? "It has a limit already. Add stock to it instead." : undefined} hint={parent && !known ? "Choose a parent from the list." : undefined}>
            <Input list="stock-limit-parents" value={parent} onChange={(e) => setParent(e.target.value)} placeholder="Type to find it" autoFocus />
          </Field>
          <Field label="Pieces you have" required><Input type="number" min={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 5" onKeyDown={(e) => e.key === "Enter" && go()} /></Field>
        </FieldGrid>
        <datalist id="stock-limit-parents">
          {d.parents.filter((p) => !limited.has(p.item_id.toLowerCase())).map((p) => <option key={p.item_id} value={p.item_id}>{p.skus} {p.skus === 1 ? "SKU" : "SKUs"}</option>)}
        </datalist>
        {err && <Alert tone="bad">{err}</Alert>}
      </Stack>
    </Modal>
  );
}

export function StockLimitsTab() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [q, setQ] = useState("");
  const [show, setShow] = useState("all");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const r = await call("");
    if (r.ok) { setD(r.data); setErr(null); } else setErr(r.data.error || "Couldn't read the stock limits.");
  }, []);
  const moving = (d?.limits || []).some((l) => ["STOPPING", "RESUMING"].includes(l.status));
  useEffect(() => {
    load();
    const t = setInterval(load, moving ? 15000 : 60000);
    return () => clearInterval(t);
  }, [load, moving]);

  const images = useMemo(() => Object.fromEntries((d?.parents || []).map((p) => [p.item_id.toLowerCase(), p.image_url])), [d]);
  if (!d) return err ? <ErrorState title="Couldn't load the stock limits" message={err} onRetry={load} /> : <Loading />;

  const end = async (l) => {
    const paused = ["STOPPED", "STOPPING"].includes(l.status) && l.paused > 0;
    if (!(await confirm({ title: `Stop counting ${l.parent}'s stock?`, action: "Stop counting", danger: paused,
      body: paused ? "Its paused listings stay paused. Bring them back from Live stock, or add stock instead." : undefined }))) return;
    const r = await call(`${l.id}/end/`, "POST", {});
    toast(r.ok ? `${l.parent} is no longer counted.` : r.data.error || "Couldn't end it.", r.ok ? "good" : "bad");
    load();
  };

  const out = d.limits.filter((l) => l.left === 0), low = d.limits.filter(isLow);
  const ended = show === "ended";
  const rows = (ended ? d.ended : show === "out" ? out : show === "low" ? low : d.limits).filter((l) => !q || l.parent.toLowerCase().includes(q.toLowerCase()));
  const product = { label: "Product", render: (l) => <span className="ui-product"><Thumb src={images[l.parent.toLowerCase()]} size={36} /><span className="ui-product__text"><Code wrap>{l.parent}</Code><span className="ui-product__meta">Since {at(l.started_at)}</span>{l.message && <span className="ui-product__meta">{l.message}</span>}</span></span> };

  return (
    <Stack>
      {err && <Alert tone="bad">{err}</Alert>}
      <Card pad={false} title="Stock limits" desc={`Say how many pieces of a product you have. Orders in ${d.businesses.join(" and ")} count them down, and a cancelled order gives its pieces back. When none are left its Meesho listings are paused until you add stock. Flipkart orders count too, but Flipkart listings are stopped on Seller Hub.`}
        actions={d.can_edit && <Button variant="primary" size="sm" icon="add" onClick={() => setAdding(true)}>Set a limit</Button>}>
        {d.limits.length + d.ended.length === 0 ? <EmptyState icon="block" title="No stock limits yet" action={d.can_edit && <Button icon="add" onClick={() => setAdding(true)}>Set a limit</Button>}>Use one for a product you have only a few of.</EmptyState> : (
          <>
            <Toolbar inCard>
              <SearchInput value={q} onChange={setQ} placeholder="Search products" />
              <FilterChips value={show} onChange={setShow} options={[{ value: "all", label: "Counting", count: d.limits.length }, { value: "out", label: "None left", count: out.length }, { value: "low", label: "Running low", count: low.length }, { value: "ended", label: "Ended", count: d.ended.length }].filter((o) => o.value === "all" || o.count > 0)} />
            </Toolbar>
            {ended ? (
              <Columns rows={rows} rowKey={(l) => l.id} minWidth={640} empty="No product matches." cols={[product, { label: "Pieces", num: true, render: (l) => num(l.quantity) }, { label: "Sold", num: true, render: (l) => num(l.sold) }, { label: "Ended", nowrap: true, muted: true, render: (l) => at(l.ended_at) }]} />
            ) : (
              <Columns rows={rows} rowKey={(l) => l.id} minWidth={d.can_edit ? 860 : 620} empty="No product matches." cols={[
                product,
                { label: "Status", nowrap: true, render: (l) => { const [tone, label] = STATUS[l.status] || STATUS.ACTIVE; return <Badge tone={tone}>{label}</Badge>; } },
                { label: "Left", num: true, strong: true, tone: (l) => (l.left === 0 ? "bad" : isLow(l) ? "warn" : undefined), render: (l) => num(l.left) },
                { label: "Sold", width: 160, render: (l) => <><span className="ui-small">{num(l.sold)} of {num(l.quantity)}</span><Meter label={`${l.sold} of ${l.quantity} sold`} value={l.quantity ? (l.sold / l.quantity) * 100 : 0} tone={l.left === 0 ? "bad" : isLow(l) ? "warn" : "good"} /></> },
                ...(d.can_edit ? [{ label: "Add stock", nowrap: true, render: (l) => <AddStock l={l} reload={load} /> }, { label: "", num: true, render: (l) => <Button size="sm" variant="quiet" onClick={() => end(l)}>End</Button> }] : []),
              ]} />
            )}
          </>
        )}
      </Card>
      {adding && <NewLimit d={d} onClose={() => setAdding(false)} onDone={() => { setAdding(false); load(); }} />}
    </Stack>
  );
}
