import React, { useCallback, useState } from "react";
import { Alert, Button, Card, Field, Input, R, SectionTitle } from "../../ui";
import { API } from "../../lib/apiBase";
import ItemList from "../List/ItemList";

export function FormCard({ setForm, editId, C, S, SectionHeader, form, fmt, previewFinal, handleSave, btn, msg, isParentInput, notify }) {
  const [priceForm,  setPriceForm]  = useState({});
  const [priceEditId, setEditId]    = useState(null);

  if (isParentInput) {
    editId = priceEditId;
    form   = priceForm;
  }

  const previewPriceFinal = useCallback(() => {
    const ip  = parseFloat(form.item_price)     || 0;
    const tax = parseFloat(form.tax_percent)    || 0;
    const pkg = parseFloat(form.packaging_cost) || 0;
    return ip + (ip * tax / 100) + pkg;
  }, [form.item_price, form.packaging_cost, form.tax_percent]);

  if (isParentInput) previewFinal = previewPriceFinal;

  const handlePriceSave = async () => {
    if (!form.item_id?.trim()) return notify("err", "Item ID is required.");
    if (!form.item_price || Number(form.item_price) <= 0) return notify("err", "Item price must be > 0.");
    const url    = `${API}/parent-linking/`;
    const method = priceEditId ? "PUT" : "POST";
    const res    = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...form, final_price: previewPriceFinal() }) });
    if (res.ok) {
      notify("ok", `Item "${form.item_id}" ${priceEditId ? "updated" : "added"}.`);
      setPriceForm({});
      setEditId(null);
    } else {
      const e = await res.json();
      notify("err", Object.values(e).flat().join(" "));
    }
  };

  const handleItemUpdate = (item) => {
    setPriceForm({ ...item, sku_ids: item?.sku_ids?.length > 0 ? item.sku_ids.join(",") : "" });
    setEditId(item.item_id);
  };

  if (isParentInput) {
    setForm    = setPriceForm;
    handleSave = handlePriceSave;
  }

  const accent = isParentInput ? C.info : (editId ? C.warn : C.good);

  return (
    <Card>
      <SectionTitle>{
        isParentInput
          ? (editId ? `✏️ Editing parent: ${editId}` : "📦 Parent Item Pricing")
          : (editId ? `✏️ Editing SKU: ${editId}` : "➕ Add / Edit SKU")
      }</SectionTitle>

      {/* Inputs row */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, marginBottom: 12 }}>
        <Field label={isParentInput ? "Item ID *" : "SKU ID *"}>
          <Input
            value={form.item_id ?? form.sku_id ?? ""}
            onChange={e => setForm({ ...form, [isParentInput ? "item_id" : "sku_id"]: e.target.value })}
            placeholder={isParentInput ? "e.g. copper_bottle_01" : "e.g. BOTTLE-RED-S"}
            disabled={!!editId}
 />
        </Field>
        <Field label="Item Price (₹)" required>
          <Input type="number" step="0.01" min="0" value={form.item_price ?? ""}
            onChange={e => setForm({ ...form, item_price: e.target.value })}
            placeholder="0.00" />
        </Field>
        <Field label="Tax % (GST)">
          <Input type="number" step="0.5" min="0" value={form.tax_percent ?? "0"}
            onChange={e => setForm({ ...form, tax_percent: e.target.value })}
            placeholder="0" />
        </Field>
        <Field label="Packaging Cost (₹)">
          <Input type="number" step="0.01" min="0" value={form.packaging_cost ?? "0"}
            onChange={e => setForm({ ...form, packaging_cost: e.target.value })}
            placeholder="0.00" />
        </Field>
      </div>

      {/* Child SKUs input — only shown when editing a parent */}
      {isParentInput && editId && (
        <Field label={<>Child SKU IDs <span style={{ color: C.faint, fontWeight: 400 }}>(comma separated)</span></>} style={{ marginBottom: 12 }}>
          <Input
            value={form.sku_ids ?? ""}
            onChange={e => setForm({ ...form, sku_ids: e.target.value })}
            placeholder="sku_a, sku_b, sku_c"
 />
        </Field>
      )}

      {/* Final price preview — compact inline row */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", background: C.subtle, border: `1px solid ${C.line}`, borderRadius: R.md, padding: "10px 14px", marginBottom: 14, fontSize: 12 }}>
        <span style={{ color: C.faint }}>Preview:</span>
        <span style={{ color: C.ink2 }}>{fmt(parseFloat(form.item_price) || 0)}</span>
        <span style={{ color: C.lineStrong }}>+</span>
        <span style={{ color: C.ink2 }}>
          tax {fmt((parseFloat(form.item_price) || 0) * (parseFloat(form.tax_percent) || 0) / 100)}
        </span>
        <span style={{ color: C.lineStrong }}>+</span>
        <span style={{ color: C.ink2 }}>pkg {fmt(parseFloat(form.packaging_cost) || 0)}</span>
        <span style={{ color: C.lineStrong }}>=</span>
        <span style={{ fontWeight: 600, fontSize: 16, color: C.brand, background: C.brandSoft, padding: "3px 12px", borderRadius: R.sm, border: `1px solid ${C.brandLine}` }}>
          {fmt(previewFinal())}
        </span>
      </div>

      {/* Action buttons */}
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Button icon="check" onClick={handleSave} variant={editId ? "primary" : "primary"}>
          {isParentInput ? (editId ? "Update Item" : "Add Item") : (editId ? "Update SKU" : "Add SKU")}
        </Button>
        {editId && (
          <Button
            onClick={() => {
              setEditId(null);
              setForm(isParentInput ? {} : { sku_id: "", item_price: "", tax_percent: "0", packaging_cost: "0" });
            }}

 >
            Cancel
          </Button>
        )}
      </div>

      {/* Toast message */}
      {msg && (
        <Alert tone={msg.type === "ok" ? "good" : "bad"} style={{ marginTop: 10 }}>
          {msg.text}
        </Alert>
      )}

      {/* Parent items table (only for parent form) */}
      {isParentInput && <ItemList handleEdit={handleItemUpdate} />}
    </Card>
  );
}
