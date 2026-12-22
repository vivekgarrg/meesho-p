import React, { useEffect, useState } from "react";
import { EmptyState, Field, FieldGrid, Input, List, ListRow, Loading, SearchInput, Segmented, Select, Stack } from "../../ui";
import { API } from "../../lib/apiBase";

/**
 * "Which parent SKU is this for?" — choose an existing parent or create one.
 *
 * Shared by the Quadrant Cropper (photos are linked to the parent) and Bulk
 * Listing (generated SKUs are linked under it), so both ask the question the
 * same way and enforce the same rule: a NEW parent needs its price, tax and
 * packaging, because every SKU under it is costed at that price. The server
 * enforces the same rule (clean_new_parent_pricing); this just says so first.
 *
 * Controlled: `value` comes from emptyParentChoice() and goes back out through
 * onChange. parentChoicePayload(value) is what to send to the server.
 */

// India's GST slabs — a choice rather than free typing, so a typo like "180"
// can't create a mis-taxed parent. The server accepts any whole number 0–28.
export const GST_SLABS = ["0", "3", "5", "12", "18", "28"];

/** Same arithmetic as the server (master_pricing.compute_final_price). */
export const previewFinal = (ip, tax, pkg) => {
  const i = parseFloat(ip), t = parseFloat(tax), k = parseFloat(pkg);
  if (![i, t, k].every(Number.isFinite)) return null;
  return Math.round((i + (i * t) / 100 + k) * 100) / 100;
};

/** "Brass Pooja Plate 6 inch" -> "BRASS-POOJA-PLATE-6-INCH": the shape parent
 *  SKU ids already take everywhere else, offered as an editable default. */
export function suggestParentId(name) {
  return (name || "").toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

export const emptyParentChoice = (newId = "") => ({
  mode: "existing",
  picked: "",
  newId,
  pricing: { item_price: "", tax_percent: "", packaging_cost: "" },
});

/** Field-by-field validity of a "create new" choice. */
function newParentProblems(v) {
  const p = {};
  if (!v.newId.trim()) p.newId = true;
  const ip = Number(v.pricing.item_price);
  if (v.pricing.item_price.trim() === "" || !Number.isFinite(ip) || ip <= 0) p.item_price = true;
  if (v.pricing.tax_percent === "") p.tax_percent = true;
  const pk = Number(v.pricing.packaging_cost);
  if (v.pricing.packaging_cost.trim() === "" || !Number.isFinite(pk) || pk < 0) p.packaging_cost = true;
  return p;
}

/** Is the choice complete enough to send? */
export function parentChoiceReady(v) {
  if (!v) return false;
  if (v.mode === "existing") return !!v.picked;
  return Object.keys(newParentProblems(v)).length === 0;
}

/** The parent as the server expects it, or null if not ready. */
export function parentChoicePayload(v) {
  if (!parentChoiceReady(v)) return null;
  if (v.mode === "existing") return { parent_id: v.picked, create: false };
  return { parent_id: v.newId.trim(), create: true, ...v.pricing };
}

/** Short human label for summaries: "BRASS-DIYA" / "new: BRASS-DIYA". */
export function parentChoiceLabel(v) {
  if (!parentChoiceReady(v)) return "";
  return v.mode === "existing" ? v.picked : `new: ${v.newId.trim()}`;
}

export function ParentPicker({ value, onChange, autoFocus = true }) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const v = value;
  const set = (patch) => onChange({ ...v, ...patch });
  const setPrice = (k) => (e) => onChange({ ...v, pricing: { ...v.pricing, [k]: e.target.value } });

  useEffect(() => {
    if (v.mode !== "existing") return undefined;
    const t = setTimeout(() => {
      setLoading(true);
      fetch(`${API}/parent-lookup/?search=${encodeURIComponent(search.trim())}`)
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((d) => setResults(d.results || []))
        .catch(() => setResults([]))
        .finally(() => setLoading(false));
    }, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, v.mode]);

  const problems = v.mode === "new" ? newParentProblems(v) : {};
  const finalPreview = previewFinal(v.pricing.item_price, v.pricing.tax_percent, v.pricing.packaging_cost);
  // Only flag a field once something has been typed into it: a fresh form
  // that is all red reads as an error before anything happened.
  const bad = (k) => !!problems[k] && v.pricing[k] !== "";

  return (
    <Stack gap={12}>
      <Segmented label="Parent" value={v.mode} onChange={(mode) => set({ mode })} options={[{ value: "existing", label: "Choose existing" }, { value: "new", label: "Create new" }]} />
      {v.mode === "existing" ? (
        <>
          <SearchInput autoFocus={autoFocus} value={search} onChange={setSearch} placeholder="Search parent SKUs" />
          <div className="ui-frame">
            {loading && results.length === 0 ? <Loading /> : results.length === 0 ? <EmptyState compact icon="search" title="No parent matches">Press Create new to add one.</EmptyState> : (
              <List maxHeight={240}>
                {results.map((r) => (
                  <ListRow key={r.item_id} active={v.picked === r.item_id} onClick={() => set({ picked: r.item_id })} title={r.item_id}
                    sub={`${r.sku_count} ${r.sku_count === 1 ? "SKU" : "SKUs"}, ${r.image_count} ${r.image_count === 1 ? "photo" : "photos"}`} />
                ))}
              </List>
            )}
          </div>
        </>
      ) : (
        <>
          <Field label="New parent SKU id" required><Input autoFocus={autoFocus} value={v.newId} onChange={(e) => set({ newId: e.target.value })} mono /></Field>
          <FieldGrid min={110}>
            <Field label="Item price (₹)" required><Input inputMode="decimal" value={v.pricing.item_price} onChange={setPrice("item_price")} placeholder="e.g. 120" invalid={bad("item_price")} /></Field>
            <Field label="Tax" required>
              <Select value={v.pricing.tax_percent} onChange={setPrice("tax_percent")}><option value="">Choose</option>{GST_SLABS.map((t) => <option key={t} value={t}>{t}%</option>)}</Select>
            </Field>
            <Field label="Packaging (₹)" required><Input inputMode="decimal" value={v.pricing.packaging_cost} onChange={setPrice("packaging_cost")} placeholder="0 if none" invalid={bad("packaging_cost")} /></Field>
          </FieldGrid>
          <p className="ui-small ui-muted">
            {finalPreview != null && Object.keys(problems).length === 0 ? <>Final price <b>₹{finalPreview.toFixed(2)}</b>. Every SKU under this parent is costed at this.</> : "All fields are needed: every SKU under this parent is costed at its price."}
          </p>
        </>
      )}
    </Stack>
  );
}
