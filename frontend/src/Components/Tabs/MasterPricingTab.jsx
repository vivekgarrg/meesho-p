import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, C, Card, Field, Icon, Input, R, Table, Td, Th, confirm, fmt, useIsMobile } from "../../ui";
import { API } from "../../lib/apiBase";
import { ImageUrlPreview, ImageUrlThumb } from "../shared/ImageUrlPreview";

/*
 * MASTER PRICING
 *
 * The raw-material price list ("Katori" ₹30, "Plate" ₹110, …) a parent SKU
 * can be built from instead of being priced by hand — see the "Bill of
 * Materials" panel on each parent in SKU Pricing, and the cascade logic in
 * backend meesho_app/master_pricing.py. Raising a master item's price here
 * recomputes every parent built from it automatically; that's the entire
 * point of keeping a master list instead of typing the same ₹30 into five
 * different combo parents and updating all five by hand later.
 *
 * PRICE UPDATES
 *
 * A master item's price is the thing that actually moves — the supplier put
 * Katori up. Each change is recorded as a dated entry
 * (MasterItemPriceHistory), and the latest entry by date IS the item's
 * current price, so the trail and the price can never disagree. Recording an
 * update cascades the same way a hand edit does: every parent built from the
 * item is repriced, and so is every child SKU under those parents.
 */

const emptyForm = { name: "", unit_price: "", notes: "", image_url: "" };

const today = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD, local

const fmtDate = (d) => {
  if (!d) return "";
  const [y, m, day] = d.split("-");
  return new Date(+y, +m - 1, +day).toLocaleDateString("en-IN", {
    day: "numeric", month: "short", year: "2-digit",
  });
};

/** "3d ago" / "2mo ago" — how long this price has been the price. */
const fmtAgo = (d) => {
  if (!d) return null;
  const days = Math.floor((Date.now() - new Date(`${d}T00:00:00`).getTime()) / 86400000);
  if (days < 0) return `from ${fmtDate(d)}`;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  if (days < 365) return `${Math.floor(days / 30)}mo ago`;
  return `${Math.floor(days / 365)}y ago`;
};

/** The entry that is currently in force — the latest by effective_from. */
const latestEntry = (history) => {
  if (!history || !history.length) return null;
  return [...history].sort((a, b) => a.effective_from.localeCompare(b.effective_from)).at(-1);
};

/** The one before it, so a row can show "↑ ₹5 from ₹30". */
const previousEntry = (history) => {
  if (!history || history.length < 2) return null;
  return [...history].sort((a, b) => a.effective_from.localeCompare(b.effective_from)).at(-2);
};

// ── price-update trail for one master item ──────────────────────────────────
function PriceUpdatePanel({ item, onRecorded, onDeleted, notify }) {
  const isMobile = useIsMobile();
  const [form, setForm] = useState({ effective_from: today(), unit_price: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const history = useMemo(
    () => [...(item.price_history || [])].sort((a, b) => a.effective_from.localeCompare(b.effective_from)),
    [item.price_history],
  );
  const parents = item.used_in_parents || [];

  // What this update would do to each parent built from the item, before it is
  // committed — the number that actually matters is downstream, not here.
  const nextPrice = parseFloat(form.unit_price);
  const impact = Number.isFinite(nextPrice)
    ? parents.map((p) => ({ ...p, line: nextPrice * parseFloat(p.quantity || 1) }))
    : [];

  const record = async () => {
    if (!String(form.unit_price).trim()) { setErr("Enter the new price."); return; }
    if (!form.effective_from) { setErr("Pick the date this price took effect."); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch(`${API}/master-items/${item.id}/price-history/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          effective_from: form.effective_from,
          unit_price: form.unit_price,
          notes: form.notes,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setErr(d.unit_price?.[0] || d.effective_from?.[0] || d.detail || d.error
          || `Could not record the update (${r.status}).`);
        return;
      }
      setForm({ effective_from: today(), unit_price: "", notes: "" });
      notify("ok", parents.length
        ? `${item.name} updated — ${parents.length} parent SKU${parents.length === 1 ? "" : "s"} repriced.`
        : `${item.name} updated.`);
      onRecorded();
    } catch {
      setErr("Could not record the update — network error.");
    } finally { setBusy(false); }
  };

  const remove = async (entry) => {
    if (!(await confirm(`Remove the ${fmtDate(entry.effective_from)} price of ${fmt(entry.unit_price)}?`))) return;
    const r = await fetch(`${API}/master-items/${item.id}/price-history/${entry.id}/`, { method: "DELETE" });
    if (r.ok) {
      notify("ok", "Price entry removed — the previous price is back in force.");
      onDeleted();
    } else {
      const d = await r.json().catch(() => ({}));
      notify("err", d.error || "Could not remove that entry.");
    }
  };

  return (
    <div style={{ background: C.subtle, borderTop: `1px solid ${C.line}`, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 14 }}>
      {/* ── the trail ── */}
      <div>
        <h3 className="ui-card__title" style={{ marginBottom: 8 }}>Price Updates</h3>
        {history.length === 0 ? (
          <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic", margin: 0 }}>
            No recorded updates yet — the current price was set when the item was created.
            Record one below and every change from here on is dated and kept.
          </p>
        ) : (
          <div style={{ overflowX: "auto", paddingBottom: 4 }}>
            <div style={{ display: "flex", alignItems: "flex-start", minWidth: "max-content" }}>
              {history.map((h, i) => {
                const isLast = i === history.length - 1;
                const next = history[i + 1];
                const delta = next ? Number(next.unit_price) - Number(h.unit_price) : 0;
                return (
                  <div key={h.id} style={{ display: "flex", alignItems: "flex-start" }}>
                    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", width: 108 }}>
                      <div style={{
                        width: isLast ? 13 : 9, height: isLast ? 13 : 9, borderRadius: "50%",
                        background: isLast ? C.brand : C.lineStrong,
                        border: `2px solid ${isLast ? C.brand : C.line}`,
                        boxShadow: isLast ? `0 0 0 4px ${C.brandSoft}` : "none",
                        marginBottom: 6,
                      }} />
                      <span style={{ fontWeight: isLast ? 600 : 500, fontSize: isLast ? 14 : 12, color: isLast ? C.brand : C.ink2 }}>
                        {fmt(h.unit_price)}
                      </span>
                      {isLast && (
                        <Badge tone="brand" style={{ marginTop: 2 }}>
                          IN FORCE
                        </Badge>
                      )}
                      <span style={{ fontSize: 11, color: C.faint, marginTop: 4 }}>{fmtDate(h.effective_from)}</span>
                      {h.notes && (
                        <span style={{ fontSize: 11, color: C.faint, fontStyle: "italic", maxWidth: 100, textAlign: "center", marginTop: 2 }}>
                          {h.notes}
                        </span>
                      )}
                      <button onClick={() => remove(h)} title="Remove entry"
                        style={{ marginTop: 4, background: "none", border: "none", cursor: "pointer", color: C.lineStrong, fontSize: 12, padding: "2px 4px" }}
                        onMouseEnter={(e) => { e.currentTarget.style.color = C.bad; }}
                        onMouseLeave={(e) => { e.currentTarget.style.color = C.lineStrong; }}>
                        </button>
                    </div>
                    {!isLast && (
                      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginTop: 6, minWidth: 54 }}>
                        <div style={{ height: 2, width: "100%", background: C.line, borderRadius: 1, marginBottom: 4 }} />
                        {delta !== 0 && (
                          <span style={{ fontSize: 11, fontWeight: 600, color: delta > 0 ? C.bad : C.good }}>
                            {delta > 0 ? "" : ""}{fmt(Math.abs(delta))}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── record a new one ── */}
      <div style={{ background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md, padding: "12px 14px" }}>
        <p style={{ fontSize: 11, fontWeight: 600, color: C.brand, margin: "0 0 10px", display: "flex", alignItems: "center", gap: 6 }}>
          <Icon name="trendUp" size={18} />Record a price update
        </p>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr 2fr auto", gap: 10, alignItems: "end" }}>
          <Field label="Effective from" required>
            <Input type="date" value={form.effective_from}
              onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))}
 size="sm" />
          </Field>
          <Field label="New unit price (₹)" required>
            <Input type="number" step="0.01" value={form.unit_price}
              placeholder={item.unit_price != null ? String(item.unit_price) : ""}
              onChange={(e) => setForm((f) => ({ ...f, unit_price: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") record(); }}
 size="sm" />
          </Field>
          <Field label="Why">
            <Input value={form.notes} placeholder="e.g. supplier raised the rate"
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
 size="sm" />
          </Field>
          <Button onClick={record} disabled={busy} variant="primary" size="sm">
            {busy ? "Saving…" : "Update price"}
          </Button>
        </div>
        {err && <p style={{ color: C.bad, fontSize: 12, marginTop: 8, marginBottom: 0 }}>{err}</p>}
        <p style={{ fontSize: 11, color: C.muted, marginTop: 8, marginBottom: 0 }}>
          The latest date wins — recording a second price for a date already on the trail replaces
          that day's entry rather than stacking beside it.
        </p>
      </div>

      {/* ── what it moves ── */}
      <div>
        <h3 className="ui-card__title" style={{ marginBottom: 8 }}>
          Parents built from this {parents.length ? `(${parents.length})` : ""}
        </h3>
        {parents.length === 0 ? (
          <p style={{ fontSize: 12, color: C.faint, fontStyle: "italic", margin: 0 }}>
            Nothing uses this item yet — add it to a parent's Bill of Materials in SKU Pricing and a
            price update here will reprice that parent, and every SKU under it, on its own.
          </p>
        ) : (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {(impact.length ? impact : parents).map((p) => (
              <span key={p.item_id} style={{
                background: C.surface, border: `1px solid ${C.line}`, borderRadius: R.md,
                padding: "6px 10px", fontSize: 12, color: C.ink2,
                display: "inline-flex", alignItems: "center", gap: 7,
              }}>
                <strong style={{ fontWeight: 600 }}>{p.item_id}</strong>
                <span style={{ color: C.faint }}>×{parseFloat(p.quantity)}</span>
                {"line" in p && (
                  <span style={{ fontWeight: 600, color: C.brand }}>
                    → {fmt(p.line)}
                  </span>
                )}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function MasterPricingTab() {
  const isMobile = useIsMobile();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState(null);
  const [showAdd, setShowAdd] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [openId, setOpenId] = useState(null); // which row's price-update panel is open

  const notify = useCallback((type, text) => {
    setMsg({ type, text });
    setTimeout(() => setMsg(null), 4000);
  }, []);

  // A failed load used to leave `items` empty and say "No master items yet",
  // which reads identically to an empty list — so a 500 or a permission
  // denial looked like "saving doesn't work". Surface the failure instead.
  const load = useCallback(async (term = "") => {
    const q = term.trim() ? `?search=${encodeURIComponent(term.trim())}` : "";
    try {
      const r = await fetch(`${API}/master-items/${q}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setLoadErr(d.detail || d.error || `Could not load the master list (${r.status}).`);
        return;
      }
      setLoadErr("");
      setItems(d.results || []);
    } catch {
      setLoadErr("Could not load the master list — network error.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(search), search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, load]);

  const createItem = async () => {
    if (!form.name.trim()) return setFormErr("Name is required.");
    setSaving(true);
    setFormErr("");
    try {
      const r = await fetch(`${API}/master-items/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(), unit_price: form.unit_price || null,
          notes: form.notes, image_url: form.image_url.trim(),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        notify("ok", `"${form.name.trim()}" added.`);
        setForm(emptyForm);
        setShowAdd(false);
        load(search);
      } else {
        setFormErr(d.name?.[0] || d.unit_price?.[0] || d.image_url?.[0] || d.detail || d.error
          || `Could not save (${r.status}).`);
      }
    } catch {
      setFormErr("Could not save — network error.");
    } finally { setSaving(false); }
  };

  const startEdit = (item) => {
    setEditingId(item.id);
    setEditDraft({
      name: item.name,
      unit_price: item.unit_price != null ? String(item.unit_price) : "",
      notes: item.notes || "",
      image_url: item.image_url || "",
    });
  };

  const saveEdit = async (id) => {
    if (savingEdit) return;
    setSavingEdit(true);
    try {
      const r = await fetch(`${API}/master-items/${id}/`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editDraft.name.trim(), unit_price: editDraft.unit_price || null,
          notes: editDraft.notes, image_url: (editDraft.image_url || "").trim(),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        notify("ok", "Updated — every parent built from this recomputes automatically, and the change is on the price trail.");
        setEditingId(null);
        load(search);
      } else {
        notify("err", d.name?.[0] || d.unit_price?.[0] || d.image_url?.[0] || d.detail || d.error
          || `Update failed (${r.status}).`);
      }
    } catch {
      notify("err", "Update failed — network error.");
    } finally { setSavingEdit(false); }
  };

  const deleteItem = async (item) => {
    if (!(await confirm(`Delete "${item.name}" from the master list?`))) return;
    const r = await fetch(`${API}/master-items/${item.id}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", `"${item.name}" deleted.`); load(search); }
    else { const d = await r.json().catch(() => ({})); notify("err", d.error || "Delete failed."); }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <Icon name="inventory" size={24} />
          <h1 style={{ fontSize: isMobile ? 16 : 20, fontWeight: 600, color: C.ink }}>Master Pricing</h1>
        </div>
        <p style={{ fontSize: 12, color: C.faint, marginTop: 3, maxWidth: 680 }}>
          A price list of unique raw items — Katori ₹30, Plate ₹110 — that parent SKUs can be built
          from instead of being priced by hand. Raise a price here and every parent that uses it
          recomputes on its own, in SKU Pricing's "Bill of Materials" panel. Open a row to see when
          its price last moved, and to record the next change.
        </p>
      </div>

      {msg && (
        <Alert tone={msg.type === "ok" ? "good" : "bad"}>
          {msg.text}
        </Alert>
      )}

      {loadErr && (
        <div style={{
          padding: "10px 14px", borderRadius: R.md, fontSize: 13, fontWeight: 500,
          background: C.badSoft, color: C.bad, border: `1px solid ${C.badLine}`,
          display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
        }}>
          <span>{loadErr}</span>
          <Button onClick={() => load(search)} size="sm">Retry</Button>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search master items…"
 style={{ flex: "1 1 220px", maxWidth: 320 }} />
        <Button icon="add" onClick={() => setShowAdd((s) => !s)} variant={showAdd ? "secondary" : "primary"}>
          {showAdd ? "Cancel" : "New Master Item"}
        </Button>
      </div>

      {showAdd && (
        <Card style={{ border: `2px solid ${C.brand}` }}>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "2fr 1fr 2fr", gap: 10 }}>
            <Field label="Name" required>
              <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="e.g. Katori" onKeyDown={(e) => { if (e.key === "Enter") createItem(); }} />
            </Field>
            <Field label="Unit Price (₹)">
              <Input type="number" step="0.01" value={form.unit_price}
                onChange={(e) => setForm((f) => ({ ...f, unit_price: e.target.value }))} />
            </Field>
            <Field label="Notes">
              <Input value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="optional" />
            </Field>
          </div>
          <div style={{ display: "flex", gap: 10, alignItems: "flex-end", marginTop: 10 }}>
            <Field label="Photo — catalog image URL" style={{ flex: 1 }}>
              <Input value={form.image_url} onChange={(e) => setForm((f) => ({ ...f, image_url: e.target.value }))}
                placeholder="https://... (optional)" mono />
            </Field>
            <ImageUrlPreview url={form.image_url} />
          </div>
          {formErr && <p style={{ color: C.bad, fontSize: 12, marginTop: 8 }}>{formErr}</p>}
          <div style={{ marginTop: 10 }}>
            <Button onClick={createItem} disabled={saving} variant="primary" size="sm">
              {saving ? "Saving…" : "Add to master list"}
            </Button>
          </div>
        </Card>
      )}

      <Card>
        {loading ? (
          <div style={{ textAlign: "center", padding: 40, color: C.faint }}>Loading…</div>
        ) : items.length === 0 ? (
          <div style={{ textAlign: "center", padding: 40, color: C.faint, fontSize: 13 }}>
            {loadErr ? "Nothing to show while the list can't be loaded."
              : search ? "No matches." : "No master items yet — add your first raw item above."}
          </div>
        ) : (

            <Table>
              <thead>
                <tr>
                  <th></th>
                  <th></th>
                  <th>Name</th>
                  <Th num>Unit Price</Th>
                  <th>Last Change</th>
                  <th>Notes</th>
                  <Th num>Used In</Th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, i) => {
                  const editing = editingId === item.id;
                  const expanded = openId === item.id;
                  const current = latestEntry(item.price_history);
                  const prev = previousEntry(item.price_history);
                  const delta = current && prev ? Number(current.unit_price) - Number(prev.unit_price) : 0;
                  const zebra = i % 2 ? C.subtle : C.surface;
                  return (
                    <React.Fragment key={item.id}>
                      <tr style={{ background: expanded ? C.brandSoft : zebra }}>
                        <td style={{ width: 1 }}>
                          <button
                            onClick={() => setOpenId((id) => (id === item.id ? null : item.id))}
                            title={expanded ? "Hide price updates" : "Show price updates"}
                            style={{
                              background: "none", border: "none", cursor: "pointer",
                              color: expanded ? C.brand : C.faint, fontSize: 11, fontWeight: 600,
                              padding: "4px 6px",
                            }}>
                            {<Icon name={expanded ? "down" : "right"} size={16} />}
                          </button>
                        </td>
                        <td style={{ width: 1 }}>
                          <ImageUrlThumb url={editing ? editDraft.image_url : item.image_url} />
                        </td>
                        <Td strong>
                          {editing
                            ? <Input value={editDraft.name} onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
 size="sm" />
                            : item.name}
                        </Td>
                        <Td num>
                          {editing
                            ? <Input type="number" step="0.01" value={editDraft.unit_price}
                                onChange={(e) => setEditDraft((d) => ({ ...d, unit_price: e.target.value }))}
 size="sm" style={{ width: 100, textAlign: "right" }} />
                            : (item.unit_price != null ? fmt(item.unit_price) : <span style={{ color: C.lineStrong }}>not set</span>)}
                        </Td>
                        <Td nowrap>
                          {current ? (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                              <span style={{ fontSize: 12, color: C.muted }}>{fmtAgo(current.effective_from)}</span>
                              {delta !== 0 && (
                                <span style={{ fontSize: 11, fontWeight: 600, color: delta > 0 ? C.bad : C.good }}>
                                  {delta > 0 ? "" : ""}{fmt(Math.abs(delta))}
                                </span>
                              )}
                            </span>
                          ) : (
                            <button onClick={() => setOpenId(item.id)} style={{
                              background: "none", border: "none", padding: 0, cursor: "pointer",
                              fontSize: 11, color: C.faint, textDecoration: "underline",
                            }}>
                              no updates yet
                            </button>
                          )}
                        </Td>
                        <Td muted>
                          {editing ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <Input value={editDraft.notes} onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))}
                                placeholder="Notes" size="sm" />
                              <Input value={editDraft.image_url} onChange={(e) => setEditDraft((d) => ({ ...d, image_url: e.target.value }))}
                                placeholder="Image URL" size="sm" mono />
                            </div>
                          ) : (item.notes || "—")}
                        </Td>
                        <Td num>
                          {item.used_in_count > 0 ? (
                            <Badge tone="brand">
                              {item.used_in_count} parent{item.used_in_count !== 1 ? "s" : ""}
                            </Badge>
                          ) : (
                            <span style={{ color: C.lineStrong, fontSize: 11 }}>unused</span>
                          )}
                        </Td>
                        <Td num>
                          {editing ? (
                            <>
                              <Button onClick={() => saveEdit(item.id)} disabled={savingEdit}
 variant="primary" size="sm" style={{ marginRight: 6 }}>
                                {savingEdit ? "Saving…" : "Save"}
                              </Button>
                              <Button onClick={() => setEditingId(null)} size="sm">Cancel</Button>
                            </>
                          ) : (
                            <>
                              <Button icon="trendUp" onClick={() => setOpenId((id) => (id === item.id ? null : item.id))}
 size="sm" style={{ marginRight: 6 }}>
                                Price
                              </Button>
                              <Button onClick={() => startEdit(item)} size="sm" style={{ marginRight: 6 }}>Edit</Button>
                              <Button onClick={() => deleteItem(item)} variant="danger" size="sm">Delete</Button>
                            </>
                          )}
                        </Td>
                      </tr>
                      {expanded && (
                        <tr>
                          <td colSpan={8}>
                            <PriceUpdatePanel
                              item={item}
                              notify={notify}
                              onRecorded={() => load(search)}
                              onDeleted={() => load(search)}
 />
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </Table>

        )}
      </Card>
    </div>
  );
}
