import React, { useCallback, useEffect, useMemo, useState } from "react";
import { API, C, S, btn, useIsMobile } from "../../App";

/*
 * Meesho Inventory → Stock limits: "I have 5 mufflers — stop selling when they're gone."
 * A parent's pieces are counted down by every order of its SKUs, in every business sharing its
 * pricing; when none are left every listing of it live on Meesho is paused, kept paused, and
 * brought back when stock is added. Server: stock_limits.py (checked after every orders pull).
 */

const STATUS = {
  ACTIVE: { label: "Selling", color: "#15803D", bg: "#DCFCE7" },
  STOPPING: { label: "Pausing on Meesho…", color: "#B45309", bg: "#FEF3C7" },
  STOPPED: { label: "Stopped — stock gone", color: "#B91C1C", bg: "#FEE2E2" },
  RESUMING: { label: "Bringing back…", color: "#B45309", bg: "#FEF3C7" },
  ENDED: { label: "Ended", color: C.gray600, bg: C.gray100 },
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
  return <span style={{ fontSize: 12, fontWeight: 800, color: s.color, background: s.bg, borderRadius: 999, padding: "3px 10px", whiteSpace: "nowrap" }}>{s.label}</span>;
}

function LimitCard({ l, image, admin, reload, setNote }) {
  const [add, setAdd] = useState("");
  const [busy, setBusy] = useState(false);
  const pct = l.quantity ? Math.min(100, Math.round((l.sold / l.quantity) * 100)) : 0;
  const out = l.left === 0;
  const color = out ? C.red : l.left <= Math.max(1, Math.ceil(l.quantity * 0.2)) ? C.amber : C.green;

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
    if (!window.confirm(`Stop counting ${l.parent}'s stock?${paused ? "\n\nIts paused listings stay paused — choose OK, then bring them back from Live stock, or add stock instead." : ""}`)) return;
    setBusy(true);
    const r = await call(`${l.id}/end/`, "POST", {});
    setBusy(false);
    setNote(r.ok ? { ok: true, text: `${l.parent}: no longer counted.` } : { ok: false, text: r.data.error || "Couldn't end it." });
    reload();
  };

  return (
    <div style={{ ...S.card, padding: 14, display: "flex", flexDirection: "column", gap: 10, borderTop: `4px solid ${color}`, minWidth: 0 }}>
      <div style={{ display: "flex", gap: 10, alignItems: "center", minWidth: 0 }}>
        {image ? <img src={image} alt="" loading="lazy" style={{ width: 44, height: 44, borderRadius: 8, objectFit: "cover", flex: "none", background: C.gray100 }} />
          : <div style={{ width: 44, height: 44, borderRadius: 8, background: C.gray100, flex: "none" }} />}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 800, fontSize: 14.5, color: C.gray900, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={l.parent}>{l.parent}</div>
          <div style={{ fontSize: 11.5, color: C.gray500 }}>since {at(l.started_at)}</div>
        </div>
        <Chip status={l.status} />
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 30, fontWeight: 900, color, lineHeight: 1 }}>{l.left}</span>
        <span style={{ fontSize: 13, color: C.gray600 }}>left of {l.quantity} · {l.sold} sold</span>
      </div>
      <div style={{ height: 8, borderRadius: 999, background: C.gray100, overflow: "hidden" }} aria-label={`${l.sold} of ${l.quantity} sold`}>
        <div style={{ width: `${pct}%`, height: "100%", background: color, borderRadius: 999 }} />
      </div>
      {l.message && <div style={{ fontSize: 12.5, color: C.gray700 }}>{l.message}</div>}
      {admin && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input type="number" min={1} inputMode="numeric" value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Pieces"
                 aria-label={`Pieces to add to ${l.parent}`} onKeyDown={(e) => e.key === "Enter" && addStock()}
                 style={{ ...S.inp, width: 96, padding: "6px 9px" }} />
          <button onClick={addStock} disabled={busy || !(parseInt(add, 10) > 0)} style={btn(out ? "success" : "ghostOrange", "sm")}>
            {out ? "＋ Add stock — sell again" : "＋ Add stock"}</button>
          <button onClick={end} disabled={busy} style={{ ...btn("ghost", "sm"), marginLeft: "auto" }}>End</button>
        </div>
      )}
    </div>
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
  if (!d) return err ? <div role="alert" style={{ ...S.card, color: C.red, fontWeight: 700 }}>✕ {err}</div>
    : <div style={{ padding: 40, textAlign: "center", color: C.gray400 }}>Loading…</div>;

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
      <p style={{ fontSize: 13, color: C.gray500, margin: 0, maxWidth: 900 }}>
        Set how many pieces you have of a product. Every order of its SKUs — in {d.businesses.join(" and ")}{d.businesses.length > 1 ? ", the same parent name" : ""} — counts
        them down (a cancelled order gives its pieces back). When none are left, every listing of it live on Meesho is paused at once and
        kept paused; add stock to bring it back. Flipkart orders count, but Flipkart listings are stopped on Seller Hub.
      </p>
      {note && <div role="status" style={{ fontSize: 13, fontWeight: 700, color: note.ok ? "#15803D" : C.red }}>{note.ok ? "✓ " : "✕ "}{note.text}</div>}

      {d.can_edit && (
        <div style={{ ...S.card, padding: 14, display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
          <label style={{ flex: mobile ? "1 1 100%" : "1 1 320px", minWidth: 0 }}>
            <span style={S.label}>Product (parent)</span>
            <input list="stock-limit-parents" value={parent} onChange={(e) => setParent(e.target.value)} placeholder="Type to find a parent…" style={S.inp} />
            <datalist id="stock-limit-parents">
              {d.parents.filter((p) => !limited.has(p.item_id.toLowerCase())).map((p) => (
                <option key={p.item_id} value={p.item_id}>{p.skus} SKU{p.skus === 1 ? "" : "s"}</option>
              ))}
            </datalist>
          </label>
          <label style={{ flex: mobile ? "1 1 40%" : "0 0 140px" }}>
            <span style={S.label}>Pieces in hand</span>
            <input type="number" min={1} inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="e.g. 5"
                   onKeyDown={(e) => e.key === "Enter" && known && qty && set()} style={S.inp} />
          </label>
          <button onClick={set} disabled={busy || !known || !(parseInt(qty, 10) > 0) || limited.has(known.item_id.toLowerCase())}
                  style={{ ...btn("primary"), flex: mobile ? "1 1 40%" : "none" }}>Set limit</button>
          {parent && !known && <div style={{ flexBasis: "100%", fontSize: 12, color: C.gray500 }}>Choose a parent from the list.</div>}
          {known && limited.has(known.item_id.toLowerCase()) && <div style={{ flexBasis: "100%", fontSize: 12, color: C.amber }}>{known.item_id} has a limit already — add stock on its card.</div>}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <b style={{ fontSize: 14 }}>{d.limits.length} product{d.limits.length === 1 ? "" : "s"} counted</b>
        {counts.out > 0 && <span style={{ fontSize: 12.5, fontWeight: 700, color: C.red }}>● {counts.out} out of stock</span>}
        {counts.low > 0 && <span style={{ fontSize: 12.5, fontWeight: 700, color: C.amber }}>● {counts.low} running low</span>}
        {d.limits.length > 6 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find…" style={{ ...S.inp, width: mobile ? "100%" : 220, padding: "6px 10px", marginLeft: mobile ? 0 : "auto" }} />}
      </div>
      {d.limits.length === 0 ? (
        <div style={{ ...S.card, padding: 24, textAlign: "center", color: C.gray500, fontSize: 13 }}>No stock limits yet — set one above for a product you have only a few of.</div>
      ) : (
        <div style={{ display: "grid", gap: 12, gridTemplateColumns: `repeat(auto-fill, minmax(${mobile ? 240 : 280}px, 1fr))` }}>
          {shown.map((l) => <LimitCard key={l.id} l={l} image={images[l.parent.toLowerCase()]} admin={d.can_edit} reload={load} setNote={setNote} />)}
        </div>
      )}

      {d.ended.length > 0 && (
        <div>
          <button onClick={() => setShowEnded(!showEnded)} style={btn("ghost", "sm")}>{showEnded ? "Hide" : "Show"} ended ({d.ended.length})</button>
          {showEnded && (
            <div className="scroll-x" style={{ ...S.card, padding: 0, marginTop: 8 }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                <thead><tr>{["Product", "Pieces", "Sold", "Started", "Ended", ""].map((h) => <th key={h} style={S.th}>{h}</th>)}</tr></thead>
                <tbody>
                  {d.ended.map((l) => (
                    <tr key={l.id}>
                      <td style={{ ...S.td, fontWeight: 700 }}>{l.parent}</td>
                      <td style={S.td}>{l.quantity}</td>
                      <td style={S.td}>{l.sold}</td>
                      <td style={S.td}>{at(l.started_at)}</td>
                      <td style={S.td}>{at(l.ended_at)}</td>
                      <td style={{ ...S.td, color: C.gray500 }}>{l.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
