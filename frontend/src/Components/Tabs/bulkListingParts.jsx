import React, { useState } from "react";
import { Alert, Button, Card, Field, FieldGrid, Icon, IconButton, Input, Modal, Select, Stack, Textarea, toast } from "../../ui";
import "./bulklisting.css";

/*
 * Bulk listing, the pieces its Meesho and Flipkart flows share: reading what was
 * pasted, price and discount rules, and the parts of the form.
 */

// Categories carry however many image columns they carry — four in some, well
// over a dozen in others — so image roles are matched by shape, not listed.
const FIXED_PER_ROW_ROLES = new Set(["title", "sku", "style", "group_id"]);
export const isPerRowRole = (role) => FIXED_PER_ROW_ROLES.has(role) || /^image_\d+$/.test(role || "");
export const isImageRole = (role) => /^image_\d+$/.test(role || "");

export function parseImageUrls(text) {
  return (text || "").split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Titles are wrapped in brackets — [Title one] [Title two] — instead of
 * comma-separated, because a real title routinely has its own commas
 * ("Cotton Kurti, Size M, Pack of 2") that would otherwise get sliced into
 * extra "titles". Bracket pairs are pulled out wherever they appear, so
 * titles can be on one line or several. Plain newline-separated text (no
 * brackets at all) still works as a fallback for anything pasted the old way.
 */
export function parseTitlesPaste(text) {
  const raw = text || "";
  const bracketed = [...raw.matchAll(/\[([^[\]]*)\]/g)].map((m) => m[1].trim()).filter(Boolean);
  if (bracketed.length) return bracketed;
  return raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
}

/** Meesho's default Wrong/Defective Return Discount: 30% of the Meesho Price, at most ₹20, whole rupees ("" at 0). */
export function defaultDiscount(price) {
  const p = Number(String(price ?? "").trim());
  if (!String(price ?? "").trim() || !Number.isFinite(p) || p <= 0) return "";
  const d = Math.floor(Math.min(p * 0.3, 20));
  return d > 0 ? d : "";
}

/** Meesho's rule: more than ₹0 and at most 30% of the Meesho Price. */
export function discountFits(discount, price) {
  return discount > 0 && discount <= price * 0.3 + 1e-9;
}

/** A batch reloaded: randomised when its rows carry their own Meesho Price. */
export function snapshotPriceMode(snap) {
  const rows = Array.isArray(snap?.rows) ? snap.rows : [];
  return rows.some((r) => r?.overrides && String(r.overrides.meesho_price ?? "").trim()) ? "random" : "fixed";
}

/**
 * `n` whole-rupee prices between min and max — all different while the range
 * has room for that many (so no two listings look like copies), repeating only
 * when it hasn't. `taken` are prices other rows already have.
 */
export function randomPrices(n, min, max, taken = new Set()) {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  const out = [];
  if (hi < lo) return out;
  const span = hi - lo + 1;
  const used = new Set(taken);
  for (let k = 0; k < n; k++) {
    let p = lo + Math.floor(Math.random() * span);
    if (used.size < span) {
      let tries = 0;
      while (used.has(p) && tries++ < 5000) p = lo + Math.floor(Math.random() * span);
    }
    used.add(p);
    out.push(p);
  }
  return out;
}

export function emptyRow() {
  // `images: null` means "not seeded yet" — distinct from `[]`/an all-blank
  // array, which means the seller deliberately cleared every slot and the
  // row-seeding effect (see BulkListingTab) must leave it alone.
  // `overrides`: field key -> this row's own replacement for the shared
  // Product Details value — untouched fields simply fall back to `shared`.
  return { title: "", sku: "", style: "", groupId: "", images: null, overrides: {} };
}

/** Mirrors bulk_listing.plan_group_ids server-side, for the live preview. */
export function planGroupIds(rowCount, listingType, base) {
  const b = (base || "Group").trim() || "Group";
  return Array.from({ length: rowCount }, (_, i) => (listingType === "variation" ? `${b} 1` : `${b} ${i + 1}`));
}

/**
 * Mirrors bulk_listing.validate_money server-side: a positive number, at
 * most 2 decimal places, strictly under moneyMax. Checked here too so a
 * value Meesho would reject (and that the server would also reject) gets
 * flagged the moment it's typed, not after a round trip.
 */
export function validateMoney(value, moneyMax) {
  const text = String(value ?? "").trim();
  if (!text) return true; // blank is a "required" concern, not a money-format one
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0 || n >= moneyMax) return false;
  const cents = Math.round(n * 100);
  return Math.abs(n * 100 - cents) < 1e-6;
}

/** Fisher-Yates — the randomness behind planRowImages/shuffleRowImages
 * below. Everything that used to be an invisible, non-reproducible
 * server-side shuffle at download time now happens here instead, so a
 * seller can actually see and control it before generating. */
export function shuffleArray(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Mirrors bulk_listing.plan_images server-side, for one row: `urls[ownIndex]`
 * stays fixed as that row's own front image; the rest of the slots get a
 * random sample of every *other* row's photo. Always returns exactly
 * `slotCount` entries — padded with "" (an empty slot) when there aren't
 * enough other photos to fill every slot.
 */
export function planRowImages(urls, ownIndex, slotCount) {
  const own = urls[ownIndex] || "";
  const others = shuffleArray(urls.filter((_, j) => j !== ownIndex));
  const picked = [own, ...others].slice(0, slotCount);
  while (picked.length < slotCount) picked.push("");
  return picked;
}

/**
 * The obvious "next" SKU after an existing one: bump a trailing number,
 * or add one where there isn't any. "KALASH-001" -> "KALASH-002",
 * "DIYA" -> "DIYA-2".
 *
 * Used when duplicating a generated sheet. Only ever a *suggestion* — the
 * server rejects a SKU already in the catalogue (_existing_sku_clash), which
 * is the real guard; this just means the seller usually has one character to
 * change rather than a whole id to retype.
 */
export function nextSku(sku) {
  const text = String(sku || "").trim();
  if (!text) return "";
  const m = text.match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return `${text}-2`;
  const [, head, digits, tail] = m;
  const bumped = String(Number(digits) + 1).padStart(digits.length, "0");
  return `${head}${bumped}${tail}`;
}

/** What a click led to. msg: { type: "success" | "info" | "error", text }. */
export const Message = ({ msg, onClose }) => (msg ? <Alert tone={msg.type === "success" ? "good" : msg.type === "info" ? "warn" : "bad"} onClose={onClose}>{msg.text}</Alert> : null);

/**
 * One numbered step that folds. `status` says where it stands, so a folded step
 * still does; nothing stops working on them out of order.
 */
export function FoldStep({ n, title, status, done, open, onToggle, children }) {
  return (
    <Card pad={false} className={done ? "bl-step is-done" : "bl-step"}>
      <button type="button" className="bl-step__head" aria-expanded={open} onClick={onToggle}>
        <span className="bl-step__n">{done ? <Icon name="check" size={15} /> : n}</span>
        <span className="bl-step__text"><b>{title}</b>{status && <span>{status}</span>}</span>
        <Icon name={open ? "up" : "down"} size={18} />
      </button>
      {open && <div className="bl-step__body">{children}</div>}
    </Card>
  );
}

/** One of the template's own fields, as its sheet describes it: a list, a long text, a number or a text. */
export function TemplateField({ def, value, onChange }) {
  const text = String(value ?? "").trim();
  const badMoney = def.money_max != null && !validateMoney(value, def.money_max);
  const p = { value: value ?? "", onChange: (e) => onChange(e.target.value), invalid: (def.required && !text) || badMoney };
  return (
    <Field label={def.label} required={def.required} style={def.type === "textarea" ? { gridColumn: "1 / -1" } : undefined}
      error={badMoney ? `A positive number under ${def.money_max.toLocaleString("en-IN")}, with at most 2 decimals.` : undefined}>
      {def.type === "select" ? (
        <Select {...p}><option value="">Choose</option>{(def.options || []).map((o) => <option key={o} value={o}>{o}</option>)}</Select>
      ) : def.type === "textarea" ? <Textarea rows={2} {...p} />
        // Text with a number keyboard: a number input gives back nothing for text it can't read yet ("1.", "-"),
        // so what was typed could vanish without an error. The server turns it into a number.
        : <Input {...p} inputMode={def.type === "number" ? "decimal" : undefined} />}
    </Field>
  );
}
export const TemplateFields = ({ fields, valueOf, onChange }) => (
  <FieldGrid min={200}>{fields.map((f) => <TemplateField key={f.key} def={f} value={valueOf(f)} onChange={onChange(f)} />)}</FieldGrid>
);

/** A photo at its place in a listing. The first is the main one; drag to reorder. */
export function Photo({ url, index, label, onRemove, drag }) {
  return (
    <span className={index === 0 && drag ? "bl-photo is-main" : "bl-photo"} draggable={!!(drag && url)} style={drag && url ? { cursor: "grab" } : undefined}
      onDragStart={drag ? () => drag.start(index) : undefined} onDragOver={drag ? (e) => e.preventDefault() : undefined} onDrop={drag ? (e) => { e.preventDefault(); drag.drop(index); } : undefined}>
      {url ? <img src={url} alt={`Photo ${index + 1}`} loading="lazy" onError={(e) => { e.target.style.opacity = 0.15; }} /> : <i>Empty</i>}
      <em>{label ?? (index === 0 ? "Main" : index + 1)}</em>
      {url && onRemove && <IconButton icon="close" size="sm" label={`Remove photo ${index + 1}`} onClick={onRemove} />}
    </span>
  );
}

/** Asks for a name, in place of the browser's prompt. ask: { title, desc, label, value, action, onSave } or null. */
export function NameDialog({ ask, onClose }) {
  const [name, setName] = useState(null);
  const value = name ?? ask?.value ?? "";
  const close = () => { setName(null); onClose(); };
  return (
    <Modal open={!!ask} size="sm" onClose={close} title={ask?.title} desc={ask?.desc}
      footer={<><Button onClick={close}>Cancel</Button><Button type="submit" form="bulk-name" variant="primary" disabled={!value.trim()}>Save</Button></>}>
      <form id="bulk-name" onSubmit={(e) => { e.preventDefault(); ask.onSave(value.trim()); close(); }}>
        <Field label="Name" required><Input autoFocus value={value} onChange={(e) => setName(e.target.value)} /></Field>
      </form>
    </Modal>
  );
}

/** For an AI tool: asks it to answer in the [title] [title] form the box below reads. */
const TITLE_PROMPT_EXAMPLE =
  "Write 15 SEO-friendly Meesho product titles for [describe your product — material, style, use]. " +
  "Reply with ONLY the titles, each one wrapped in square brackets right after the last, like this: " +
  "[Title one] [Title two] [Title three]. No numbering, no extra text before or after.";

/**
 * Many titles (or descriptions) pasted at once, each in square brackets, filled into
 * the listings in order. Brackets, because a title has commas of its own.
 */
export function PasteEach({ what, value, onChange, onApply, listings, example, rows = 2, ai = false, note }) {
  const [showPrompt, setShowPrompt] = useState(false);
  const n = value.trim() ? parseTitlesPaste(value).length : 0;
  const copy = async () => {
    try { await navigator.clipboard.writeText(TITLE_PROMPT_EXAMPLE); toast("Prompt copied.", "good"); }
    catch { toast("Couldn't copy it. Select the text and copy it by hand.", "bad"); }
  };
  return (
    <Stack gap={8}>
      <Field label={`Paste all ${what}s`} hint={`Each in square brackets, in the order of the photos: [First ${what}] [Second ${what}]. Commas inside are fine.`}>
        <Textarea value={value} onChange={(e) => onChange(e.target.value)} rows={rows} placeholder={example} />
      </Field>
      <div className="ui-actions">
        <Button size="sm" icon="sparkle" onClick={onApply} disabled={!value.trim()}>Fill {what}s</Button>
        {ai && <Button size="sm" variant="quiet" onClick={() => setShowPrompt((v) => !v)}>{showPrompt ? "Hide the AI prompt" : "Get them from an AI tool"}</Button>}
        {n > 0 && <span className={n === listings ? "ui-small ui-muted" : "ui-small ui-warn"}>{n} pasted{n !== listings ? `, for ${listings} ${listings === 1 ? "listing" : "listings"}. They are filled in order.` : "."}</span>}
      </div>
      {showPrompt && <Alert tone="info" icon="sparkle" title="Give this to the AI tool, then paste its answer above" actions={<Button size="sm" icon="copy" onClick={copy}>Copy</Button>}>{TITLE_PROMPT_EXAMPLE}</Alert>}
      {note && <p className="ui-small ui-warn">{note}</p>}
    </Stack>
  );
}
