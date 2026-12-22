import React, { useEffect, useState } from "react";
import { Alert, Button, C, Code, Field, Input, Loading, Modal, Segmented, Select, Stack } from "../../ui";
import { API } from "../../lib/apiBase";
import { ParentImageInput, emptyImage, imageFields, imageProblem, uploadParentImage } from "../shared/ParentImagePicker";

/*
 * Shared by LabelsTab and BulkLabelsTab: the inline "link this SKU to a
 * parent" control that lives right in a labels table, so linking doesn't
 * mean leaving the tab to go find the SKU in Pricing.
 */

/**
 * The list of parents, fetched once and shared by every row's picker across
 * both labels tabs.
 *
 * A module-level promise rather than per-row state: the labels table renders
 * hundreds of rows, and each one opening its own request would hammer the API
 * with identical calls. Invalidated whenever a parent is created so a brand-new
 * parent is immediately pickable elsewhere in the table.
 */
let _parentCache = null;
function loadParents(force) {
  if (force) _parentCache = null;
  if (!_parentCache) {
    _parentCache = fetch(`${API}/parent-prices/`)
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((d) => {
        const items = d.items || d.results || d || [];
        return (Array.isArray(items) ? items : [])
          .map((p) => (typeof p === "string" ? p : p.item_id))
          .filter(Boolean)
          .sort((a, b) => a.localeCompare(b));
      })
      .catch(() => []);
  }
  return _parentCache;
}

/**
 * Link a SKU to a parent, from inside the table.
 *
 * Two things are possible and they are genuinely different operations: attaching
 * to a parent that already exists (`link-sku/`, so the SKU inherits that
 * parent's pricing) or inventing a new one (`parent-from-sku/`). The old control
 * only did the second, which meant every SKU got its own parent and the grouping
 * the parent level exists for never happened.
 */
export function ParentLinkInline({ sku, currentParent, onDone }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("link");      // "link" | "create"
  const [parents, setParents] = useState(null);
  const [choice, setChoice] = useState("");
  const [name, setName] = useState(sku || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  // A new parent needs a picture — link or upload.
  const [img, setImg] = useState(emptyImage);

  useEffect(() => {
    if (!open) return;
    let dead = false;
    loadParents().then((list) => {
      if (dead) return;
      setParents(list);
      // Nothing to link to yet — don't offer an empty dropdown, go straight to create.
      if (!list.length) setMode("create");
    });
    return () => { dead = true; };
  }, [open]);

  const save = async () => {
    const linking = mode === "link";
    const parent_id = (linking ? choice : name).trim();
    if (!parent_id) { setErr(linking ? "Pick a parent." : "Enter a name."); return; }
    if (!linking) {
      const ie = imageProblem(img);
      if (ie) { setErr(ie); return; }
    }
    setBusy(true); setErr("");
    try {
      const res = await fetch(`${API}/${linking ? "link-sku" : "parent-from-sku"}/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(linking ? { sku_id: sku, parent_id } : { sku_id: sku, parent_id, ...imageFields(img) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(d.error || `Could not ${linking ? "link" : "create"}.`); return; }
      if (!linking && img.file) {
        const up = await uploadParentImage(parent_id, img.file);
        if (!up.ok) { setErr(`Parent created, but its image didn't upload (${up.error}). Add a link under SKU Pricing.`); }
      }
      if (!linking) loadParents(true);   // new parent — everyone else can pick it now
      setOpen(false);
      onDone?.(sku, parent_id);
    } catch { setErr("Network error."); }
    finally { setBusy(false); }
  };

  return (
    <>
      <Button variant="quiet" size="sm" icon="link" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>{currentParent ? "Change parent" : "Link to a parent"}</Button>
      {open && (
        <Modal title={`Parent of ${sku}`} desc="A SKU takes its price from its parent." onClose={() => { setOpen(false); setErr(""); }} busy={busy}
          footer={<>
            <Button onClick={() => { setOpen(false); setErr(""); }} disabled={busy}>Cancel</Button>
            <Button variant="primary" onClick={save} loading={busy}>{mode === "link" ? "Link" : "Create and link"}</Button>
          </>}>
          <Stack>
            <Segmented label="Parent" value={mode} onChange={(m) => { setMode(m); setErr(""); }} options={[{ value: "link", label: "One I have" }, { value: "create", label: "A new one" }]} />
            {mode === "link" ? (parents === null ? <Loading /> : (
              <Field label="Parent">
                <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
                  <option value="">Pick a parent…</option>
                  {parents.map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
              </Field>
            )) : (
              <>
                <Field label="Name"><Input value={name} autoFocus onKeyDown={(e) => { if (e.key === "Enter") save(); }} onChange={(e) => setName(e.target.value)} /></Field>
                <ParentImageInput value={img} onChange={(v) => { setImg(v); setErr(""); }} />
              </>
            )}
            {err && <Alert tone="bad">{err}</Alert>}
          </Stack>
        </Modal>
      )}
    </>
  );
}

/** The parent, and the SKU under it, with the button that links them. */
export function ParentSkuCell({ sku, parentSku, onParentAdded }) {
  const linked = parentSku && parentSku !== sku;
  return (
    <div style={{ minWidth: 0 }}>
      {linked && <div style={{ fontWeight: 600, color: C.ink, overflowWrap: "anywhere" }}>{parentSku}</div>}
      <Code wrap muted={linked}>{sku || "—"}</Code>
      {sku && <div style={{ marginTop: 2, marginLeft: -8 }}><ParentLinkInline sku={sku} currentParent={linked ? parentSku : null} onDone={onParentAdded} /></div>}
    </div>
  );
}
