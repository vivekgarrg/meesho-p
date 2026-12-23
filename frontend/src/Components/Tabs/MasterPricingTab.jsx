import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Columns, Count, EmptyState, ErrorState, Field, FieldGrid, Icon, IconButton, Input, Loading, Modal, PageHeader,
  SearchInput, SectionTitle, Stack, Thumb, Toolbar, confirm, fmt,
} from "../../ui";
import { API } from "../../lib/apiBase";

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
 * current price, so the trail and the price can never disagree. The first
 * change also keeps the price it replaced, and profit costs each order at the
 * price on the day it was placed. Recording an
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

/** "3 days ago", "2 months ago" — how long this price has been the price. */
const fmtAgo = (d) => {
  if (!d) return null;
  const days = Math.floor((Date.now() - new Date(`${d}T00:00:00`).getTime()) / 86400000);
  if (days < 0) return `from ${fmtDate(d)}`;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  if (days < 365) return days < 60 ? "a month ago" : `${Math.floor(days / 30)} months ago`;
  return days < 730 ? "a year ago" : `${Math.floor(days / 365)} years ago`;
};

/** The entry that is currently in force — the latest by effective_from. */
const latestEntry = (history) => {
  if (!history || !history.length) return null;
  return [...history].sort((a, b) => a.effective_from.localeCompare(b.effective_from)).at(-1);
};

/** The one before it, so a row can show how far it moved. */
const previousEntry = (history) => {
  if (!history || history.length < 2) return null;
  return [...history].sort((a, b) => a.effective_from.localeCompare(b.effective_from)).at(-2);
};

/** How far a cost moved: up is bad news, down is good. */
const Delta = ({ by }) => (by ? <span className={`ui-delta ${by > 0 ? "ui-bad" : "ui-good"}`}><Icon name={by > 0 ? "up" : "down"} size={16} />{fmt(Math.abs(by))}</span> : "—");

const ItemFields = ({ value, onChange }) => (
  <Stack gap={14}>
    <FieldGrid min={180}>
      <Field label="Name" required><Input value={value.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="e.g. Katori" autoFocus /></Field>
      <Field label="Unit price (₹)"><Input type="number" inputMode="decimal" step="0.01" value={value.unit_price} onChange={(e) => onChange({ unit_price: e.target.value })} /></Field>
    </FieldGrid>
    <Field label="Notes" optional><Input value={value.notes} onChange={(e) => onChange({ notes: e.target.value })} /></Field>
    <Field label="Photo" optional hint="The address of a catalog image"><Input value={value.image_url} onChange={(e) => onChange({ image_url: e.target.value })} placeholder="https://" mono /></Field>
    <Thumb src={(value.image_url || "").trim()} size={72} />
  </Stack>
);

// ── price-update trail for one master item ──────────────────────────────────
function PriceUpdatePanel({ item, onRecorded, onDeleted, notify }) {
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
        ? `${item.name} updated. ${parents.length} parent SKU${parents.length === 1 ? "" : "s"} repriced.`
        : `${item.name} updated.`);
      onRecorded();
    } catch {
      setErr("Couldn't record the update. Check your connection.");
    } finally { setBusy(false); }
  };

  const remove = async (entry) => {
    if (!(await confirm({ title: `Remove the ${fmtDate(entry.effective_from)} price of ${fmt(entry.unit_price)}?`, body: "The price before it comes back in force if this is the latest.", action: "Remove", danger: true }))) return;
    const r = await fetch(`${API}/master-items/${item.id}/price-history/${entry.id}/`, { method: "DELETE" });
    if (r.ok) {
      notify("ok", "Price removed. The one before it is back in force.");
      onDeleted();
    } else {
      const d = await r.json().catch(() => ({}));
      notify("err", d.error || "Could not remove that entry.");
    }
  };

  const newest = [...history].reverse();
  return (
    <div className="ui-halves">
      <Card title="Record a new price" desc="Orders placed from this date on are costed at the new price in profit; earlier orders keep the old one. A second price for the same date replaces the first.">
        <form onSubmit={(e) => { e.preventDefault(); record(); }}>
          <Stack gap={12}>
            <FieldGrid min={150}>
              <Field label="From" required><Input type="date" value={form.effective_from} onChange={(e) => setForm((f) => ({ ...f, effective_from: e.target.value }))} /></Field>
              <Field label="New unit price (₹)" required><Input type="number" inputMode="decimal" step="0.01" value={form.unit_price} placeholder={item.unit_price != null ? String(item.unit_price) : ""} onChange={(e) => setForm((f) => ({ ...f, unit_price: e.target.value }))} /></Field>
            </FieldGrid>
            <Field label="Why" optional><Input value={form.notes} placeholder="e.g. supplier raised the rate" onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} /></Field>
            {err && <Alert tone="bad">{err}</Alert>}
            <div><Button type="submit" variant="primary" loading={busy}>Update price</Button></div>
          </Stack>
        </form>
        <SectionTitle small count={parents.length || undefined} style={{ marginTop: 18 }}>Parents built from this</SectionTitle>
        {parents.length === 0 ? <p className="ui-small ui-muted">None yet. Add it to a parent's bill of materials in SKU pricing, and a new price here will reprice that parent and every SKU under it.</p> : (
          <dl className="ui-lines">{(impact.length ? impact : parents).map((p) => <div key={p.item_id}><dt>{p.item_id} × {parseFloat(p.quantity)}</dt>{"line" in p && <dd>will cost {fmt(p.line)}</dd>}</div>)}</dl>
        )}
      </Card>
      <Card pad={false} title={<>Price history {history.length > 0 && <Count>{history.length}</Count>}</>}>
        {history.length === 0 ? <EmptyState compact icon="history" title="No changes recorded">The price was set when the item was created. Every change from here on is dated and kept.</EmptyState> : (
          <Columns dense rows={newest} rowKey={(h) => h.id} maxHeight={360} cols={[
            { label: "From", nowrap: true, render: (h) => <>{fmtDate(h.effective_from)} {h === newest[0] && <Badge tone="good">In force</Badge>}</> },
            { label: "Price", num: true, strong: true, render: (h) => fmt(h.unit_price) },
            { label: "Change", num: true, render: (h) => { const before = newest[newest.indexOf(h) + 1]; return before ? <Delta by={Number(h.unit_price) - Number(before.unit_price)} /> : "—"; } },
            { label: "Why", muted: true, render: (h) => h.notes || "—" },
            { label: "", num: true, render: (h) => <IconButton size="sm" icon="trash" label="Remove this price" onClick={() => remove(h)} /> },
          ]} />
        )}
      </Card>
    </div>
  );
}

export function MasterPricingTab() {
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
      setLoadErr("Couldn't load the master list. Check your connection.");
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
      setFormErr("Couldn't save. Check your connection.");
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
        notify("ok", "Updated. Every parent built from it is repriced, and the change is in its price history.");
        setEditingId(null);
        load(search);
      } else {
        notify("err", d.name?.[0] || d.unit_price?.[0] || d.image_url?.[0] || d.detail || d.error
          || `Update failed (${r.status}).`);
      }
    } catch {
      notify("err", "Update failed. Check your connection.");
    } finally { setSavingEdit(false); }
  };

  const deleteItem = async (item) => {
    if (!(await confirm({ title: `Delete "${item.name}" from the master list?`, action: "Delete", danger: true }))) return;
    const r = await fetch(`${API}/master-items/${item.id}/`, { method: "DELETE" });
    if (r.ok) { notify("ok", `"${item.name}" deleted.`); load(search); }
    else { const d = await r.json().catch(() => ({})); notify("err", d.error || "Delete failed."); }
  };

  return (
    <Stack>
      <PageHeader title="Master pricing" desc="The raw items your parent SKUs are built from, with what each costs. Change a price here and every parent that uses it is repriced."
        actions={<Button variant="primary" icon="add" onClick={() => { setFormErr(""); setShowAdd(true); }}>New item</Button>} />
      {msg && <Alert tone={msg.type === "ok" ? "good" : "bad"}>{msg.text}</Alert>}

      <Card pad={false}>
        <Toolbar inCard><SearchInput value={search} onChange={setSearch} placeholder="Search items" /></Toolbar>
        {loading ? <Loading /> : loadErr ? <ErrorState title="Couldn't load the list" message={loadErr} onRetry={() => load(search)} /> : items.length === 0 ? (
          search ? <EmptyState compact icon="search" title="No items match" /> : <EmptyState icon="layers" title="No master items yet" action={<Button icon="add" onClick={() => setShowAdd(true)}>Add your first item</Button>}>For example Katori at ₹30 or Plate at ₹110.</EmptyState>
        ) : (
          <Columns rows={items} rowKey={(it) => it.id} minWidth={820} open={openId} onOpen={setOpenId}
            detail={(it) => <PriceUpdatePanel item={it} notify={notify} onRecorded={() => load(search)} onDeleted={() => load(search)} />} cols={[
              { label: "Item", render: (it) => <span className="ui-product"><Thumb src={(it.image_url || "").trim()} size={36} /><strong>{it.name}</strong></span> },
              { label: "Unit price", num: true, strong: true, render: (it) => (it.unit_price != null ? fmt(it.unit_price) : <span className="ui-muted">Not set</span>) },
              { label: "Last change", nowrap: true, render: (it) => {
                const now = latestEntry(it.price_history), before = previousEntry(it.price_history);
                if (!now) return <span className="ui-muted">None yet</span>;
                return <span className="ui-tags">{fmtAgo(now.effective_from)}{before && Number(now.unit_price) !== Number(before.unit_price) && <Delta by={Number(now.unit_price) - Number(before.unit_price)} />}</span>;
              } },
              { label: "Notes", muted: true, render: (it) => it.notes || "—" },
              { label: "Used in", num: true, nowrap: true, render: (it) => (it.used_in_count > 0 ? `${it.used_in_count} ${it.used_in_count === 1 ? "parent" : "parents"}` : <span className="ui-muted">Not used</span>) },
              { label: "", num: true, nowrap: true, render: (it) => (
                <span className="ui-actions" style={{ justifyContent: "flex-end", flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()} role="presentation">
                  <Button size="sm" onClick={() => setOpenId((id) => (id === it.id ? null : it.id))}>Update price</Button>
                  <IconButton size="sm" icon="edit" label={`Edit ${it.name}`} onClick={() => startEdit(it)} />
                  <IconButton size="sm" icon="trash" label={`Delete ${it.name}`} onClick={() => deleteItem(it)} />
                </span>
              ) },
            ]} />
        )}
      </Card>

      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="New master item" footer={<><Button onClick={() => setShowAdd(false)}>Cancel</Button><Button variant="primary" loading={saving} onClick={createItem}>Add item</Button></>}>
        <Stack gap={14}><ItemFields value={form} onChange={(v) => setForm((f) => ({ ...f, ...v }))} />{formErr && <Alert tone="bad">{formErr}</Alert>}</Stack>
      </Modal>
      <Modal open={editingId !== null} onClose={() => setEditingId(null)} title="Edit item" footer={<><Button onClick={() => setEditingId(null)}>Cancel</Button><Button variant="primary" loading={savingEdit} onClick={() => saveEdit(editingId)}>Save</Button></>}>
        {editingId !== null && <Stack gap={14}><ItemFields value={editDraft} onChange={(v) => setEditDraft((d) => ({ ...d, ...v }))} />{msg?.type === "err" && <Alert tone="bad">{msg.text}</Alert>}</Stack>}
      </Modal>
    </Stack>
  );
}
