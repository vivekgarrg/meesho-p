import React, { useEffect, useMemo, useState } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Chip, Columns, Count, EmptyState, Field, FileDrop, Input, SectionTitle, Select, Stack, Thumb,
  confirm,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useAuth } from "../../contexts/AuthContext";
import { Message, NameDialog, Photo, TemplateFields, isImageRole } from "./bulkListingParts";

// Mirrors bulk_listing_flipkart.FORCED_ATTRIBUTE_VALUES — always filled in
// server-side regardless of what's sent, so there's nothing for the seller
// to do with it here; hidden rather than shown disabled, to keep the
// per-row field grid to what actually needs filling. Procurement type is
// NOT in this set — it's a normal, visible, editable field that just
// starts out prefilled with "express" (see DEFAULT_ATTRIBUTE_VALUES
// server-side, applied in extract_prefilled_rows).
// Fields the server pins on every row (bulk_listing_flipkart.
// FORCED_ATTRIBUTE_VALUES) — kept out of the editable form, and shown instead
// as a read-only "fixed on every row" strip built from the parse response's
// `forced_attributes`, so the seller can see what they are rather than just
// not finding the column. "Fullfilment by" is Flipkart's own (mis)spelling;
// the correct spellings are matched too since exports have used them.
const FORCED_ATTRIBUTE_LABELS = new Set([
  "shipping provider",
  "fullfilment by",
  "fulfilment by",
  "fulfillment by",
  "fulfilled by",
]);

/**
 * Flipkart's bulk listing — deliberately its own component with its
 * own state rather than another branch through the Meesho
 * logic, because the shape of the problem is different in every way that
 * matters:
 *
 * - Rows aren't synthesised from pasted photo links; they're read straight
 *   off the uploaded sheet (Flipkart's own bulk image-upload tool already
 *   drops a SKU and its images into each row before a seller downloads the
 *   file) — see backend's extract_prefilled_rows.
 * - A row's images stay its own — no cross-row shuffle — but can be
 *   manually dragged into a different order within that row.
 * - Attribute values are per-row, not one shared form for every row, with a
 *   "copy to all other rows" convenience that only fills blanks.
 * - Templates can be saved to the database and reused without re-uploading
 *   (Flipkart-only — see FlipkartBulkTemplate on the backend).
 */
const REVIEW = { APPROVED: ["good", "Approved"], REJECTED: ["bad", "Rejected"], PENDING: ["warn", "Waiting for approval"] };

export function FlipkartFlow() {
  const { isSuperAdmin } = useAuth();

  const [templates, setTemplates] = useState([]);
  const [spec, setSpec] = useState(null);
  const [source, setSource] = useState(null); // { type: "file", file } | { type: "template", id, name }
  const [parsing, setParsing] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [reviewingId, setReviewingId] = useState(null);

  const [presets, setPresets] = useState([]);
  const [presetsOther, setPresetsOther] = useState(0);
  const [presetId, setPresetId] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  const [rows, setRows] = useState([]); // { sku, images: [...], attributes: {} }
  const [expanded, setExpanded] = useState(new Set());
  const [dragging, setDragging] = useState(null); // { row, from }
  const [syncFromRow1, setSyncFromRow1] = useState(false);

  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [ask, setAsk] = useState(null);           // the name being asked for a template or a preset

  useEffect(() => { refreshTemplates(); refreshPresets(); }, []);

  const approvedTemplates = useMemo(() => templates.filter((t) => t.status === "APPROVED"), [templates]);

  // Only presets saved against THIS category. A preset is {field_key: value}
  // and a Flipkart field key only means something against its own template's
  // field list, so a preset from another category would silently prefill
  // nothing — see bulk_listing_flipkart_presets. `presetsOther` is how many
  // were filtered out, so an empty list can say why.
  const refreshPresets = (label) => {
    const cat = label !== undefined ? label : spec?.category_label;
    const q = cat ? `?source_label=${encodeURIComponent(cat)}` : "";
    fetch(`${API}/bulk-listing/flipkart-presets/${q}`).then((r) => r.json())
      .then((d) => { setPresets(d.results || []); setPresetsOther(d.other_count || 0); })
      .catch(() => {});
  };

  const refreshTemplates = () => {
    fetch(`${API}/bulk-listing/flipkart-templates/`).then((r) => r.json())
      .then((d) => setTemplates(d.results || [])).catch(() => {});
  };

  const attributeFields = useMemo(
    () => (spec
      ? spec.fields.filter((f) => f.role !== "sku" && !isImageRole(f.role)
        && !FORCED_ATTRIBUTE_LABELS.has(f.label.trim().toLowerCase()))
      : []),
    [spec]
  );

  // While checked, Row 1's own attribute values (never its SKU id or
  // images — those stay per-row) are mirrored onto every other row,
  // overwriting whatever was there, so a seller can fill Row 1 once and
  // watch the rest fill in live. Unchecking stops the mirroring — that's
  // the point at which "I will edit the required info only" per row
  // starts making sense, since further Row 1 edits would otherwise keep
  // clobbering any row-specific tweaks made afterward.
  useEffect(() => {
    if (!syncFromRow1 || rows.length < 2) return;
    const src = rows[0]?.attributes || {};
    setRows((rs) => rs.map((r, i) => (i === 0 ? r : { ...r, attributes: { ...src } })));
  }, [syncFromRow1, rows[0]?.attributes]);

  const slotFields = useMemo(
    () => (spec ? spec.fields.filter((f) => isImageRole(f.role)) : []),
    [spec]
  );
  const mainRequired = !!slotFields[0]?.required;

  const rowErrors = useMemo(() => {
    const skuCounts = {};
    rows.forEach((r) => {
      const k = r.sku.trim().toLowerCase();
      if (k) skuCounts[k] = (skuCounts[k] || 0) + 1;
    });
    return rows.map((row) => {
      const errs = [];
      const k = row.sku.trim().toLowerCase();
      if (!k) errs.push("SKU id");
      else if (skuCounts[k] > 1) errs.push("SKU id (used twice)");
      if (mainRequired && !row.images[0]) errs.push(slotFields[0]?.label || "Main image");
      attributeFields.forEach((f) => {
        const value = String(row.attributes[f.key] ?? "").trim();
        if (f.required && !value) { errs.push(f.label); return; }
        // Caught here as well as server-side, because the alternative is
        // finding out from Flipkart's own rejection a day later — which is
        // exactly how the procurement_type "Instock"/"Express" bug surfaced.
        if (value && f.options?.length && !f.options.includes(value)) {
          errs.push(`${f.label} (not one of the choices)`);
        }
      });
      return errs;
    });
  }, [rows, attributeFields, mainRequired, slotFields]);

  const resetFlow = () => {
    setSpec(null);
    setSource(null);
    setRows([]);
    setExpanded(new Set());
    setDragging(null);
    setSyncFromRow1(false);
  };

  const parseSource = async (src) => {
    setParsing(true);
    setMsg(null);
    try {
      const fd = new FormData();
      if (src.type === "file") fd.append("file", src.file);
      else fd.append("template_id", src.id);
      fd.append("platform", "flipkart");
      const res = await fetch(`${API}/bulk-listing/parse/`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ type: "error", text: d.error || "Could not read that template." });
        return;
      }
      setSpec(d);
      setSource(src);
      // This template's category decides which presets are even applicable.
      setPresetId("");
      refreshPresets(d.category_label || "");
      const newRows = (d.prefilled_rows || []).map((r) => ({
        sku: r.sku_id, images: [...r.images], attributes: { ...(r.attributes || {}) }, error: r.error || null,
      }));
      setRows(newRows);
      // Rows Flipkart already rejected open by default — that's exactly
      // what needs fixing, so there's nothing to gain from making the
      // seller click into each one to discover that.
      setExpanded(new Set(newRows.map((r, i) => (r.error ? i : null)).filter((i) => i !== null)));
      setSyncFromRow1(false);
      const errorCount = newRows.filter((r) => r.error).length;
      if (errorCount > 0) {
        setMsg({
          type: "error",
          text: `Flipkart rejected ${errorCount} of the ${newRows.length} listings in this sheet. Each says why below. Fix them and generate it again.`,
        });
      }
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setParsing(false);
    }
  };


  const saveTemplate = async (name) => {
    if (!source || source.type !== "file") return;
    setSavingTemplate(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("name", name);
      fd.append("file", source.file);
      const res = await fetch(`${API}/bulk-listing/flipkart-templates/`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Could not save the template." }); return; }
      setMsg({ type: "success", text: `Saved “${name}”. Choose it from the saved templates next time.` });
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteTemplate = async (id, name) => {
    if (!(await confirm({ title: `Delete the saved template “${name}”?`, action: "Delete", danger: true }))) return;
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-templates/${id}/`, { method: "DELETE" });
      if (!res.ok) { setMsg({ type: "error", text: "Could not delete that template." }); return; }
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    }
  };

  const reviewTemplate = async (id, decision) => {
    setReviewingId(id);
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-templates/${id}/review/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Could not review that template." }); return; }
      setMsg({ type: "success", text: decision === "APPROVE" ? "Template approved. It can be used now." : "Template rejected." });
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setReviewingId(null);
    }
  };

  // Row 1 is this flow's equivalent of Meesho's single `shared` object — a
  // preset applies onto it, and syncFromRow1 (if checked) carries it to the
  // rest, same as any other Row 1 edit.
  const loadPreset = (id) => {
    setPresetId(id);
    if (!id) return;
    const preset = presets.find((p) => String(p.id) === String(id));
    if (!preset || rows.length === 0) return;
    setRows((rs) => rs.map((r, i) => (
      i === 0 ? { ...r, attributes: { ...r.attributes, ...preset.fields } } : r
    )));
  };

  const savePreset = async (name) => {
    if (rows.length === 0) return;
    const fields = {};
    const labels = {};
    attributeFields.forEach((f) => {
      const v = rows[0].attributes[f.key];
      if (v !== undefined && v !== null && v !== "") {
        fields[f.key] = v;
        labels[f.key] = f.label;
      }
    });
    if (!Object.keys(fields).length) {
      setMsg({ type: "error", text: "Fill in some of listing 1's details first." });
      return;
    }
    setSavingPreset(true);
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-presets/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name, fields, labels, source_label: spec?.category_label || "" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Couldn't save it." }); return; }
      setMsg({ type: "success", text: `Saved “${name}” with ${Object.keys(fields).length} details.` });
      refreshPresets();
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setSavingPreset(false);
    }
  };

  const deletePreset = async (id, name) => {
    if (!(await confirm({ title: `Delete the saved details “${name}”?`, action: "Delete", danger: true }))) return;
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-presets/${id}/`, { method: "DELETE" });
      if (!res.ok) { setMsg({ type: "error", text: "Couldn't delete it." }); return; }
      if (String(presetId) === String(id)) setPresetId("");
      refreshPresets();
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    }
  };

  /** Drop a row from this batch.
   *
   * Flipkart's bulk image tool seeds the sheet with every photo set it
   * generated, which is routinely more products than the seller is actually
   * listing now. Safe to offer only because build_workbook blanks the
   * template's leftover data rows — before that, a removed row stayed in the
   * generated file and Flipkart created it anyway, under the template's own
   * stale SKU.
   *
   * `expanded` is keyed by index, so it has to be re-indexed rather than just
   * carried over, or closing row 2 would appear to close row 3 instead.
   */
  const removeRow = (i) => {
    setRows((rs) => rs.filter((_r, j) => j !== i));
    setExpanded((prev) => {
      const next = new Set();
      prev.forEach((j) => {
        if (j < i) next.add(j);
        else if (j > i) next.add(j - 1);
      });
      return next;
    });
    // Row 1 driving every other row no longer means what it did if row 1 is
    // the one that just went.
    if (i === 0) setSyncFromRow1(false);
  };

  const setRowSku = (i) => (value) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, sku: value } : r)));

  const setRowAttr = (i, key) => (value) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, attributes: { ...r.attributes, [key]: value } } : r)));

  const toggleExpanded = (i) => setExpanded((prev) => {
    const next = new Set(prev);
    if (next.has(i)) next.delete(i); else next.add(i);
    return next;
  });

  const handleImageDrop = (rowIndex, to) => {
    setDragging((d) => {
      if (!d || d.row !== rowIndex || d.from === to) return null;
      const from = d.from;
      setRows((rs) => rs.map((r, j) => {
        if (j !== rowIndex) return r;
        const imgs = [...r.images];
        const [moved] = imgs.splice(from, 1);
        imgs.splice(to, 0, moved);
        return { ...r, images: imgs };
      }));
      return null;
    });
  };

  /** Fills blanks on every other row from this row's own attribute values —
   * never overwrites a value another row already has, so hand-edits already
   * made elsewhere are never clobbered by a later copy. */
  const copyRowToOthers = (i) => {
    setRows((rs) => {
      const src = rs[i].attributes;
      const keys = Object.keys(src).filter((k) => String(src[k] ?? "").trim() !== "");
      if (!keys.length || rs.length < 2) return rs;
      return rs.map((r, j) => {
        if (j === i) return r;
        const merged = { ...r.attributes };
        keys.forEach((k) => {
          if (String(merged[k] ?? "").trim() === "") merged[k] = src[k];
        });
        return { ...r, attributes: merged };
      });
    });
    setMsg({ type: "success", text: `Copied to the other ${rows.length - 1}. Only empty details were filled.` });
  };

  const generate = async () => {
    setMsg(null);
    if (!spec || !source) {
      setMsg({ type: "error", text: "Pick a template first." });
      return;
    }
    if (rows.length === 0) {
      setMsg({ type: "error", text: "There are no listings to generate. Choose a template with at least one." });
      return;
    }
    if (rowErrors.some((e) => e.length)) {
      setMsg({ type: "error", text: "Some listings still miss something. Each says what." });
      return;
    }
    const payload = { rows: rows.map((r) => ({ sku_id: r.sku, images: r.images, attributes: r.attributes })) };
    const fd = new FormData();
    if (source.type === "file") fd.append("file", source.file);
    else fd.append("template_id", source.id);
    fd.append("platform", "flipkart");
    fd.append("payload", JSON.stringify(payload));

    setBusy(true);
    try {
      const res = await fetch(`${API}/bulk-listing/generate/`, { method: "POST", body: fd });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setMsg({ type: "error", text: d.error || "Could not generate the sheet." });
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      // Same filename it was uploaded (or saved) under — matches what the
      // server names it (_download_filename in bulk_listing_views.py); the
      // `download` attribute is what actually wins for a blob: URL like
      // this, so the response's own Content-Disposition header is moot here.
      a.download = source.type === "file" ? source.file.name : (source.originalFilename || "bulk-listing.xls");
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setMsg({ type: "success", text: "Sheet downloaded. Upload it on Flipkart." });
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setBusy(false);
    }
  };

  const saved = (t) => { if (t) parseSource({ type: "template", id: t.id, name: t.name, originalFilename: t.original_filename }); };
  const fixed = Object.entries(spec?.forced_attributes || {});

  if (!spec) {
    return (
      <Stack>
        <Message msg={msg} onClose={() => setMsg(null)} />
        <Card title="Start with a Flipkart sheet" desc="The category sheet from Flipkart's seller panel, with each row's SKU id and photos already in it, as it is after Flipkart's own bulk photo upload. An error sheet from Flipkart works too.">
          <FileDrop accept=".xls,.xlsx" icon="doc" title="Drop the sheet here, or choose it" hint=".xls or .xlsx" busy={parsing} busyText="Reading the sheet" onFiles={([file]) => parseSource({ type: "file", file })} />
        </Card>
        {templates.length > 0 && (
          <Card pad={false} title={<>Saved templates <Count>{templates.length}</Count></>} desc="Sheets kept to start from again. An admin approves each before it can be used.">
            <Columns rows={templates} rowKey={(t) => t.id} minWidth={560} cols={[
              { label: "Name", strong: true, render: (t) => t.name }, { label: "Category", render: (t) => t.category_label },
              { label: "Status", nowrap: true, render: (t) => <Badge tone={(REVIEW[t.status] || REVIEW.PENDING)[0]}>{(REVIEW[t.status] || REVIEW.PENDING)[1]}</Badge> },
              { label: "", num: true, render: (t) => (
                <span className="ui-actions ui-actions--end" style={{ flexWrap: "nowrap" }}>
                  {t.status === "APPROVED" && <Button size="sm" onClick={() => saved(t)} disabled={parsing}>Use</Button>}
                  {isSuperAdmin && t.status === "PENDING" && (
                    <>
                      <Button size="sm" onClick={() => reviewTemplate(t.id, "APPROVE")} disabled={reviewingId === t.id}>Approve</Button>
                      <Button size="sm" onClick={() => reviewTemplate(t.id, "REJECT")} disabled={reviewingId === t.id}>Reject</Button>
                    </>
                  )}
                  <Button size="sm" variant="danger" onClick={() => deleteTemplate(t.id, t.name)}>Delete</Button>
                </span>
              ) },
            ]} />
          </Card>
        )}
      </Stack>
    );
  }

  return (
    <Stack>
      <Card title={spec.category_label} desc={`${source?.type === "file" ? `From ${source.file.name}` : `From the saved template “${source.name}”`}, with ${rows.length} ${rows.length === 1 ? "listing" : "listings"} and ${spec.fields.length} details each.`}
        actions={(
          <>
            {source?.type === "file" && <Button size="sm" icon="save" loading={savingTemplate} onClick={() => setAsk({ title: "Save this template", desc: "It can be used again once an admin approves it.", value: spec.category_label || "", onSave: saveTemplate })}>Save template</Button>}
            <Button size="sm" icon="refresh" onClick={resetFlow}>Change sheet</Button>
          </>
        )}>
        {fixed.length > 0 && <p className="ui-small ui-muted">The same on every listing: {fixed.map(([label, value]) => `${label} is ${value}`).join(" and ")}. Flipkart locks the procurement type, SLA and stock of listings it fulfils itself, so these stay fixed.</p>}
      </Card>

      <Card title={`Saved details for ${spec.category_label}`} desc="Fill listing 1 with details saved from another product of this category."
        actions={<Button size="sm" icon="save" loading={savingPreset} disabled={rows.length === 0} onClick={() => setAsk({ title: "Save listing 1's details", desc: "To fill in another product of this category later.", onSave: savePreset })}>Save listing 1's details</Button>}>
        <Stack gap={12}>
          {presets.length > 0 && (
            <Select aria-label="Saved details" value={presetId} onChange={(e) => loadPreset(e.target.value)} style={{ maxWidth: 420 }}>
              <option value="">Choose saved details for listing 1</option>
              {presets.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.field_count} details)</option>)}
            </Select>
          )}
          {presets.length > 0 && <div className="ui-tags">{presets.map((p) => <Chip key={p.id} title={`Delete ${p.name}`} onRemove={() => deletePreset(p.id, p.name)}>{p.name}</Chip>)}</div>}
          {(presets.length === 0 || presetsOther > 0) && (
            <p className="ui-small ui-muted">{presets.length === 0 && "None saved for this category yet. "}{presetsOther > 0 && `${presetsOther} saved for other categories ${presetsOther === 1 ? "isn't" : "aren't"} listed, since their details don't fit this sheet.`}</p>
          )}
        </Stack>
      </Card>

      <Card title={<>Listings <Count>{rows.length}</Count></>}>
        {rows.length === 0 ? (
          (spec.prefilled_rows?.length || 0) > 0
            ? <EmptyState compact icon="list" title="Every listing was removed" action={<Button size="sm" onClick={() => source && parseSource(source)}>Reload the sheet</Button>}>There is nothing left to generate.</EmptyState>
            : <EmptyState compact icon="list" title="No listings in this sheet">Choose one with a SKU id and photos in each row.</EmptyState>
        ) : (
          <Stack>
            {rows.length > 1 && <Checkbox checked={syncFromRow1} onChange={setSyncFromRow1} label="Copy listing 1's details to every other one as I type" hint="SKU ids and photos stay their own. Untick it before you change what's different in each." />}
            <div>
              {rows.map((row, i) => {
                const isOpen = expanded.has(i);
                const errs = rowErrors[i] || [];
                const filled = attributeFields.filter((f) => String(row.attributes[f.key] ?? "").trim()).length;
                return (
                  <div key={i} className="bl-row">
                    <div className="bl-row__head">
                      <h4>Listing {i + 1}</h4>
                      {row.error && <Badge tone="bad">Rejected by Flipkart</Badge>}
                      <span className="ui-inline" style={{ gap: 4 }}>{row.images.map((u, k) => u && <Thumb key={k} src={u} size={30} />)}</span>
                      <div className="ui-actions">
                        <Button size="sm" icon={isOpen ? "up" : "down"} onClick={() => toggleExpanded(i)}>{isOpen ? "Close" : `Details (${filled} of ${attributeFields.length})`}</Button>
                        <Button size="sm" variant="danger" onClick={async () => { if (await confirm({ title: `Leave out listing ${i + 1}${row.sku ? ` (${row.sku})` : ""}?`, body: "It won't be in the sheet, so it won't be listed.", action: "Leave out", danger: true })) removeRow(i); }}>Remove</Button>
                      </div>
                    </div>
                    <Field label="SKU id" required style={{ maxWidth: 380 }}><Input mono value={row.sku} onChange={(e) => setRowSku(i)(e.target.value)} /></Field>
                    {row.error && <Alert tone="bad" title={`Flipkart rejected this listing${row.error.status ? `: ${row.error.status}` : ""}`}>{row.error.message && <span style={{ whiteSpace: "pre-line" }}>{row.error.message}</span>}</Alert>}
                    {errs.length > 0 && <p className="ui-small ui-bad">Still needed: {errs.join(", ")}</p>}
                    {isOpen && (
                      <>
                        <div>
                          <SectionTitle small desc="Drag to change the order. The first is the main photo.">Photos</SectionTitle>
                          <div className="bl-photos" style={{ marginTop: 10 }}>
                            {row.images.map((u, k) => <Photo key={k} url={u} index={k} drag={{ start: (from) => setDragging({ row: i, from }), drop: (to) => handleImageDrop(i, to) }} />)}
                          </div>
                        </div>
                        <div>
                          <SectionTitle small actions={rows.length > 1 && <Button size="sm" onClick={() => copyRowToOthers(i)} title="Only details that are empty there are filled">Copy to the others</Button>}>Details</SectionTitle>
                          <div style={{ marginTop: 10 }}><TemplateFields fields={attributeFields} valueOf={(x) => row.attributes[x.key]} onChange={(x) => setRowAttr(i, x.key)} /></div>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </Stack>
        )}
      </Card>

      <div className="bl-bar">
        <Message msg={msg} onClose={() => setMsg(null)} />
        <div className="bl-bar__line">
          <span className="bl-bar__facts">{rows.length} {rows.length === 1 ? "listing" : "listings"}{rowErrors.some((e) => e.length) ? `, ${rowErrors.filter((e) => e.length).length} still to finish` : rows.length ? ", all ready" : ""}</span>
          <div className="ui-actions"><Button variant="primary" icon="download" onClick={generate} disabled={rows.length === 0} loading={busy}>Generate and download sheet</Button></div>
        </div>
      </div>
      <NameDialog ask={ask} onClose={() => setAsk(null)} />
    </Stack>
  );
}
