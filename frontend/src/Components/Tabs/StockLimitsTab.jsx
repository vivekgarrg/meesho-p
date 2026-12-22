import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Button, C, Card, Input, Loading, R, Table, Td, confirm, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { S } from "../../legacy";

/*
 * Meesho Inventory → Stock limits: "I have 5 mufflers — stop selling when they're gone."
 * A parent's pieces are counted down by every order of its SKUs, in every business sharing its
 * pricing; when none are left every listing of it live on Meesho is paused, kept paused, and
 * brought back when stock is added. Server: stock_limits.py (checked after every orders pull).
 */

const STATUS = {
  ACTIVE: { label: "Selling", color: C.good, bg: C.goodSoft },
  STOPPING: { label: "Pausing on Meesho…", color: C.warn, bg: C.warnLine },
  STOPPED: { label: "Stopped — stock gone", color: C.bad, bg: C.badSoft },
  RESUMING: { label: "Bringing back…", color: C.warn, bg: C.warnLine },
  ENDED: { label: "Ended", color: C.ink2, bg: C.sunken },
};
const at = (iso) => (iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—");

async function call(path, method = "GET", body) {
  const r = await fetch(`${API}/stock-limits/${path}`, {
    method, headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}

function Chip({ status }) {
  const s = STATUS[status] || STATUS.ACTIVE;
  return <span style={{ fontSize: 12, fontWeight: 600, color: s.color, background: s.bg, borderRadius: R.full, padding: "3px 10px", whiteSpace: "nowrap" }}>{s.label}</span>;
}

function LimitCard({ l, image, admin, reload, setNote }) {
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const pct = l.quantity ? Math.min(100, Math.round((l.sold / l.quantity) * 100)) : 0;
  const out = l.left === 0;
  const color = out ? C.bad : l.left <= Math.max(1, Math.ceil(l.quantity * 0.2)) ? C.warn : C.good;

  const addStock = async () => {
    const n = parseInt(add, 10);
    if (!n || n < 1) return;
    setBusy(true);
    const r = await call(`${l.id}/`, "PATCH", { quantity: l.quantity + n });
    setBusy(false);
    setNote(r.ok ? { ok: true, text: `${l.parent}: ${n} piece${n === 1 ? "" : "s"} added${["STOPPED", "STOPPING"].includes(l.status) ? " — bringing its listings back on Meesho" : ""}.` }
      : { ok: false, text: r.data.error || "Couldn't add the stock." });
    setAdd("");
    reload();
  };
  const end = async () => {
    const paused = ["STOPPED", "STOPPING"].includes(l.status) && l.paused > 0;
    if (!(await confirm(`Stop counting ${l.parent}'s stock?${paused ? "\n\nIts paused listings stay paused — choose OK, then bring them back from Live stock, or add stock instead." : ""}`))) return;
    setBusy(true);
    const r = await call(`${l.id}/end/`, "POST", {});
    setBusy(false);
    setNote(r.ok ? { ok: true, text: `${l.parent}: no longer counted.` } : { ok: false, text: r.data.error || "Couldn't end it." });
    reload();
  };

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 10, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
        {image ? <img src={image} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: R.md, objectFit: "cover", flex: "none", background: C.sunken }} />
          : <div style={{ width: 44, height: 44, borderRadius: R.md, background: C.sunken, flex: "none" }} />}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 600, fontSize: 14, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={l.parent}>{l.parent}</div>
          <div style={{ fontSize: 12, color: C.muted }}>since {at(l.started_at)}</div>
        </div>
        <Chip status={l.status} />
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 30, fontWeight: 700, color, lineHeight: 1 }}>{l.left}</span>
        <span style={{ fontSize: 13, color: C.ink2 }}>left of {l.quantity} · {l.sold} sold</span>
      </div>
      <div style={{ height: 8, borderRadius: R.full, background: C.sunken, overflow: "hidden" }} aria-label={`${l.sold} of ${l.quantity} sold`}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: R.full }} />
      </div>
      {l.message && <div style={{ fontSize: 13, color: C.ink2 }}>{l.message}</div>}
      {admin && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <Input type="number" min={1} inputMode="numeric" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Pieces"
                 aria-label={`Pieces to add to ${l.parent}`} onKeyDown={(e) => e.key === "Enter" && addStock()}
 size="sm" style={{ width: 96 }} />
          <Button icon="add" onClick={addStock} disabled={busy || !(parseInt(add, 10) > 0)} variant={out ? "primary" : "soft"} size="sm">
            {out ? "Add stock — sell again" : "Add stock"}</Button>
          <Button onClick={end} disabled={busy} size="sm" style={{ marginLeft: "auto" }}>End</Button>
        </div>
      )}
    </Card>
  );
}

export function StockLimitsTab() {
  const mobile = useIsMobile();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [note, setNote] = useState(null);
  const [parent, setParent] = useState("");
  const [qty, setQty] = useState("");
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [showEnded, setShowEnded] = useState(false);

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
  if (!d) return err ? <Card role="alert" style={{ color: C.bad, fontWeight: 600 }}>{err}</Card>
    : <Loading />;

  const limited = new Set(d.limits.map((l) => l.parent.toLowerCase()));
  const known = d.parents.find((p) => p.item_id.toLowerCase() === parent.trim().toLowerCase());
  const shown = d.limits.filter((l) => !q || l.parent.toLowerCase().includes(q.toLowerCase()));
  const counts = { out: d.limits.filter((l) => l.left === 0).length, low: d.limits.filter((l) => l.left > 0 && l.left <= Math.max(1, Math.ceil(l.quantity * 0.2))).length };

  const set = async () => {
    setBusy(true); setNote(null);
    const r = await call("", "POST", { parent: known?.item_id || parent, quantity: parseInt(qty, 10) });
    setBusy(false);
    if (r.ok) { setNote({ ok: true, text: `${r.data.parent}: ${r.data.quantity} pieces — every order from now on counts.` }); setParent(""); setQty(""); }
    else setNote({ ok: false, text: r.data.error || "Couldn't set the limit." });
    load();
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <p style={{ fontSize: 13, color: C.muted, margin: 0, maxWidth: 900 }}>
        Set how many pieces you have of a product. Every order of its SKUs — in {d.businesses.join(" and ")}{d.businesses.length > 1 ? ", the same parent name" : ""} — counts
        them down (a cancelled order gives its pieces back). When none are left, every listing of it live on Meesho is paused at once and
        kept paused; add stock to bring it back. Flipkart orders count, but Flipkart listings are stopped on Seller Hub.
      </p>
      {note && <div role="status" style={{ fontSize: 13, fontWeight: 600, color: note.ok ? C.good : C.bad }}>{note.ok ? "" : ""}{note.text}</div>}

      {d.can_edit && (
        <Card style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label style={{ flex: mobile ? "1 1 100%" : "1 1 320px", minWidth: 0 }}>
            <span style={S.label}>Product (parent)</span>
            <Input list="stock-limit-parents" value={parent} onChange={(e) => setParent(e.target.value)} placeholder="Type to find a parent…" />
            <datalist id="stock-limit-parents">
              {d.parents.filter((p) => !limited.has(p.item_id.toLowerCase())).map((p) => (
                <option key={p.item_id} value={p.item_id}>{p.skus} SKU{p.skus === 1 ? "" : "s"}</option>
              ))}
            </datalist>
          </label>
          <label style={{ flex: mobile ? "1 1 40%" : "0 0 140px" }}>
            <span style={S.label}>Pieces in hand</span>
            <Input type="number" min={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 5"
                   onKeyDown={(e) => e.key === "Enter" && known && qty && set()} />
          </label>
          <Button onClick={set} disabled={busy || !known || !(parseInt(qty, 10) > 0) || limited.has(known.item_id.toLowerCase())}
 variant="primary" style={{ flex: mobile ? "1 1 40%" : "none" }}>Set limit</Button>
          {parent && !known && <div style={{ flexBasis: "100%", fontSize: 12, color: C.muted }}>Choose a parent from the list.</div>}
          {known && limited.has(known.item_id.toLowerCase()) && <div style={{ flexBasis: "100%", fontSize: 12, color: C.warn }}>{known.item_id} has a limit already — add stock on its card.</div>}
        </Card>
      )}

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <b style={{ fontSize: 14 }}>{d.limits.length} product{d.limits.length === 1 ? "" : "s"} counted</b>
        {counts.out > 0 && <span style={{ fontSize: 13, fontWeight: 600, color: C.bad }}>● {counts.out} out of stock</span>}
        {counts.low > 0 && <span style={{ fontSize: 13, fontWeight: 600, color: C.warn }}>● {counts.low} running low</span>}
        {d.limits.length > 6 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find…" size="sm" style={{ width: mobile ? "100%" : 220, marginLeft: mobile ? 0 : "auto" }} />}
      </div>
      {d.limits.length === 0 ? (
        <Card style={{ textAlign: "center", color: C.muted, fontSize: 13 }}>No stock limits yet — set one above for a product you have only a few of.</Card>
      ) : (
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: `repeat(auto-fill, minmax(${mobile ? 240 : 280}px, 1fr))` }}>
          {shown.map((l) => <LimitCard key={l.id} l={l} image={images[l.parent.toLowerCase()]} admin={d.can_edit} reload={load} setNote={setNote} />)}
        </div>
      )}

      {d.ended.length > 0 && (
        <div>
          <Button onClick={() => setShowEnded(!showEnded)} size="sm">{showEnded ? "Hide" : "Show"} ended ({d.ended.length})</Button>
          {showEnded && (
            <Card className="scroll-x" pad={false} style={{ marginTop: 8 }}>
              <Table>
                <thead><tr>{["Product", "Pieces", "Sold", "Started", "Ended", ""].map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>
                  {d.ended.map((l) => (
                    <tr key={l.id}>
                      <Td strong>{l.parent}</Td>
                      <td>{l.quantity}</td>
                      <td>{l.sold}</td>
                      <td>{at(l.started_at)}</td>
                      <td>{at(l.ended_at)}</td>
                      <Td muted>{l.message}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
