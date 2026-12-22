import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { API, C, S, btn, Tag, useIsMobile } from "../../App";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import DownloadIcon from "@mui/icons-material/Download";
import CheckCircleIcon from "@mui/icons-material/CheckCircle";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutlineOutlined";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import SaveIcon from "@mui/icons-material/Save";
import ChangeCircleIcon from "@mui/icons-material/ChangeCircle";
import TipsAndUpdatesIcon from "@mui/icons-material/TipsAndUpdates";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import { CircularProgress } from "@mui/material";
import { BulkListingBatchesPanel } from "./BulkListingBatchesPanel";
import { useSearchParams } from "react-router-dom";
import { SubmitToMeesho, allTargets, confirmListing, downloadFrom, saveBlob, sendSheet } from "../shared/MeeshoCatalog";
import {
  ParentPicker, emptyParentChoice, parentChoiceLabel, parentChoicePayload, parentChoiceReady, suggestParentId,
} from "../shared/ParentPicker";
import { useAuth } from "../../contexts/AuthContext";

/**
 * Turns any Meesho category bulk-listing template (uploaded fresh, or one of
 * the bundled quick-starts) + a set of photos into a ready-to-upload `.xlsx`
 * — one listing per photo given, unique title/SKU each, sharing every other
 * detail. Each listing's own photo stays its front image; the rest of its
 * gallery is a random pick of every *other* listing's photo, so the listings
 * aren't identical copies of one gallery. The server parses whatever
 * template it's given and derives the form's fields from it — nothing about
 * a category is hardcoded here. See backend/meesho_app/bulk_listing.py.
 *
 * Two ways to supply the photos (SOURCE_MODES — a blank template you paste
 * links into, or a sheet that already has one photo per row). Both end up
 * going through the exact same generation pipeline; they only differ in
 * where the photo list comes from, which is why that choice lives inside the
 * Template step rather than beside the platform switch. PLATFORMS is the
 * genuinely separate decision: those two used to share one row of three
 * buttons, which read as three equivalent choices when only two are.
 *
 * The Meesho flow is laid out as four numbered steps (Template, Photos,
 * Product details, The N listings) over a sticky action bar. Every step
 * carries its own readiness line, so a folded step still says where it
 * stands and Generate is reachable from anywhere instead of living at the
 * bottom of a very long scroll. The steps are presentation only — all the
 * state and validation below is unchanged, and nothing gates moving between
 * them, since these legitimately get worked out of order.
 *
 * Fully stateless re: the template: the File the user picked (or the
 * built-in key) is kept in this component's state and resent on Generate,
 * same as it was sent for Parse — nothing about it is stored server-side.
 *
 * Flipkart is a genuinely different flow (see FlipkartFlow below) —
 * Flipkart's template already has each row's SKU and
 * images filled in before it's ever uploaded here, attribute values can
 * differ row to row instead of being one shared form, and there's no image
 * shuffle at all — so it keeps its own state and UI rather than being
 * squeezed into this component's Meesho-shaped logic.
 */

// Which marketplace's template and flow. A separate decision from where the
// photos come from below — the two used to share one row of buttons, which
// read as three equivalent choices when only two of them are.
const PLATFORMS = [
  { id: "meesho", label: "Meesho", hint: "Meesho category template" },
  { id: "flipkart", label: "Flipkart", hint: "Your Flipkart category template" },
];

// Meesho only: where this batch's photos come from.
const SOURCE_MODES = [
  { id: "new", label: "Blank template", hint: "Paste your own photo links" },
  { id: "prefilled", label: "Sheet with photos in it", hint: "Upload a Meesho sheet that already has one photo per row" },
];

// Categories carry however many image columns they carry — four in some, well
// over a dozen in others — so image roles are matched by shape, not listed.
const FIXED_PER_ROW_ROLES = new Set(["title", "sku", "style", "group_id"]);
const isPerRowRole = (role) => FIXED_PER_ROW_ROLES.has(role) || /^image_\d+$/.test(role || "");
const isImageRole = (role) => /^image_\d+$/.test(role || "");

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

const LISTING_TYPES = [
  { id: "unique", label: "Unique Listing", hint: "Every row is its own catalog — a different Group ID per row" },
  { id: "variation", label: "Variation Listing", hint: "Every row is a variant of the same product — one Group ID for all" },
];

function parseImageUrls(text) {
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
function parseTitlesPaste(text) {
  const raw = text || "";
  const bracketed = [...raw.matchAll(/\[([^[\]]*)\]/g)].map((m) => m[1].trim()).filter(Boolean);
  if (bracketed.length) return bracketed;
  return raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * `n` whole-rupee prices between min and max — all different while the range
 * has room for that many (so no two listings look like copies), repeating only
 * when it hasn't. `taken` are prices other rows already have.
 */
/** Meesho's default Wrong/Defective Return Discount: 30% of the Meesho Price, at most ₹20, whole rupees ("" at 0). */
function defaultDiscount(price) {
  const p = Number(String(price ?? "").trim());
  if (!String(price ?? "").trim() || !Number.isFinite(p) || p <= 0) return "";
  const d = Math.floor(Math.min(p * 0.3, 20));
  return d > 0 ? d : "";
}

/** Meesho's rule: more than ₹0 and at most 30% of the Meesho Price. */
function discountFits(discount, price) {
  return discount > 0 && discount <= price * 0.3 + 1e-9;
}

/** A batch reloaded: randomised when its rows carry their own Meesho Price. */
function snapshotPriceMode(snap) {
  const rows = Array.isArray(snap?.rows) ? snap.rows : [];
  return rows.some((r) => r?.overrides && String(r.overrides.meesho_price ?? "").trim()) ? "random" : "fixed";
}

/** Asked before any detail: a random Meesho Price per listing, or one price for every listing. */
function PriceModeQuestion({ label, mode, onChange }) {
  const opts = [
    { k: "random", title: `Randomise ${label}`, sub: "Each listing gets its own price from a Min–Max range." },
    { k: "fixed", title: `One ${label} for all`, sub: "Enter the price once; every listing uses it." },
  ];
  return (
    <div role="radiogroup" aria-label={`How is the ${label} set?`}
      style={{ marginBottom: 16, padding: 14, borderRadius: 10, background: mode ? C.gray50 : "#FFFBEB",
        border: `1px solid ${mode ? C.border : "#FDE68A"}` }}>
      <div style={{ fontSize: 13.5, fontWeight: 800, color: C.gray900, marginBottom: 2 }}>Randomise the {label}? *</div>
      <div style={{ fontSize: 11.5, color: C.gray500, marginBottom: 10 }}>
        {mode ? "Change it any time." : "Choose first — the product details follow."}
      </div>
      <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))" }}>
        {opts.map((o) => {
          const on = mode === o.k;
          return (
            <button key={o.k} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.k)}
              style={{ textAlign: "left", padding: "10px 12px", borderRadius: 10, cursor: "pointer", fontFamily: "inherit",
                background: on ? "#fff" : "transparent", border: `2px solid ${on ? C.orange : C.border}` }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: on ? C.orange : C.gray800 }}>{on ? "● " : "○ "}{o.title}</div>
              <div style={{ fontSize: 11.5, color: C.gray500, marginTop: 2 }}>{o.sub}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function randomPrices(n, min, max, taken = new Set()) {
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

function emptyRow() {
  // `images: null` means "not seeded yet" — distinct from `[]`/an all-blank
  // array, which means the seller deliberately cleared every slot and the
  // row-seeding effect (see BulkListingTab) must leave it alone.
  // `overrides`: field key -> this row's own replacement for the shared
  // Product Details value — untouched fields simply fall back to `shared`.
  return { title: "", sku: "", style: "", groupId: "", images: null, overrides: {} };
}

/** Mirrors bulk_listing.plan_group_ids server-side, for the live preview. */
function planGroupIds(rowCount, listingType, base) {
  const b = (base || "Group").trim() || "Group";
  return Array.from({ length: rowCount }, (_, i) => (listingType === "variation" ? `${b} 1` : `${b} ${i + 1}`));
}

/**
 * Mirrors bulk_listing.validate_money server-side: a positive number, at
 * most 2 decimal places, strictly under moneyMax. Checked here too so a
 * value Meesho would reject (and that the server would also reject) gets
 * flagged the moment it's typed, not after a round trip.
 */
function validateMoney(value, moneyMax) {
  const text = String(value ?? "").trim();
  if (!text) return true; // blank is a "required" concern, not a money-format one
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0 || n >= moneyMax) return false;
  const cents = Math.round(n * 100);
  return Math.abs(n * 100 - cents) < 1e-6;
}

// `flat` drops the card chrome, for a Section nested inside a Step — two
// stacked cards read as two unrelated things when they are one step.
function Section({ title, right, children, flat }) {
  return (
    <div style={flat ? undefined : S.card}>
      {(title || right) && (
        <div style={{ display: "flex", alignItems: "center", marginBottom: 15 }}>
          <div style={{ ...S.cardTitle, marginBottom: 0 }}>{title}</div>
          {right && <div style={{ marginLeft: "auto" }}>{right}</div>}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * One numbered step. The page was a single long scroll of equal-looking
 * cards, so "where do I put the SKUs" meant scrolling and reading — the
 * number, the status line and being able to fold a finished step away are
 * the whole point.
 *
 * `status` is a short readiness string ("5 photos", "8 of 12 filled"), shown
 * next to the title so a folded step still says where it stands. `done`
 * only tints the number — nothing here blocks moving on, since the seller
 * legitimately works these out of order.
 */
function Step({ n, title, status, done, open, onToggle, right, children, disabled }) {
  return (
    <div style={{ ...S.card, opacity: disabled ? 0.55 : 1, padding: 0, overflow: "hidden" }}>
      <div
        onClick={disabled ? undefined : onToggle}
        style={{ display: "flex", alignItems: "center", gap: 11, padding: "13px 18px",
          cursor: disabled ? "default" : "pointer", userSelect: "none" }}
      >
        <span style={{
          flexShrink: 0, width: 23, height: 23, borderRadius: "50%",
          background: done ? C.green : C.gray200,
          color: done ? C.white : C.gray600,
          fontSize: 11.5, fontWeight: 800,
          display: "flex", alignItems: "center", justifyContent: "center",
        }}>
          {done ? "✓" : n}
        </span>
        <span style={{ fontSize: 13.5, fontWeight: 800, color: C.gray800 }}>{title}</span>
        {status && (
          <span style={{ fontSize: 11.5, color: C.gray400, fontWeight: 600 }}>{status}</span>
        )}
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 10 }}>
          {right && <div onClick={(e) => e.stopPropagation()}>{right}</div>}
          {!disabled && (
            <span style={{ fontSize: 11, color: C.gray400, fontWeight: 700 }}>{open ? "▾" : "▸"}</span>
          )}
        </div>
      </div>
      {open && !disabled && (
        <div style={{ padding: "0 18px 18px", borderTop: `1px solid ${C.gray100}`, paddingTop: 16 }}>
          {children}
        </div>
      )}
    </div>
  );
}

function FieldGrid({ children }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
      {children}
    </div>
  );
}

function Field({ def, value, onChange }) {
  const options = def.options || [];
  const wide = def.type === "textarea";
  const empty = def.required && !String(value ?? "").trim();
  const moneyInvalid = def.money_max != null && !validateMoney(value, def.money_max);
  const invalid = empty || moneyInvalid;
  const inpStyle = invalid ? { ...S.inp, borderColor: C.red } : S.inp;
  return (
    <div style={wide ? { gridColumn: "1 / -1" } : undefined}>
      <label style={S.label}>{def.label}{def.required ? " *" : ""}</label>
      {def.type === "select" ? (
        <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} style={inpStyle}>
          <option value="">—</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : def.type === "textarea" ? (
        <textarea value={value ?? ""} onChange={(e) => onChange(e.target.value)} rows={2}
          style={{ ...inpStyle, resize: "vertical" }} />
      ) : def.type === "number" ? (
        // A native <input type="number"> silently reports an empty .value for
        // perfectly normal in-progress text — a bare "-", a trailing ".", a
        // comma typed as a decimal separator — so a real number the user
        // typed can vanish from state without any error ever firing. Plain
        // text with a numeric keyboard hint avoids that whole class of bug;
        // the actual numeric coercion happens server-side (see
        // bulk_listing.coerce_cell) regardless of what's typed here.
        <input value={value ?? ""} onChange={(e) => onChange(e.target.value)}
          type="text" inputMode="decimal" style={inpStyle} />
      ) : (
        <input value={value ?? ""} onChange={(e) => onChange(e.target.value)}
          type="text" style={inpStyle} />
      )}
      {moneyInvalid && (
        <div style={{ fontSize: 10.5, color: C.red, marginTop: 3, fontWeight: 600 }}>
          Must be a positive number under {def.money_max.toLocaleString("en-IN")}, with at most 2 decimal places.
        </div>
      )}
    </div>
  );
}

function ImageThumb({ url, index, isOwn }) {
  return (
    <div style={{ position: "relative", width: 64, height: 64 }}>
      <img src={url} alt={`photo ${index + 1}`} onError={(e) => { e.target.style.opacity = 0.15; }}
        style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8, border: `1px solid ${C.border}` }} />
      <span style={{ position: "absolute", top: -6, left: -6, height: 18, borderRadius: 9,
        padding: isOwn ? "0 6px" : 0, width: isOwn ? "auto" : 18,
        background: isOwn ? C.green : C.orange, color: C.white, fontSize: 10.5, fontWeight: 800,
        display: "flex", alignItems: "center", justifyContent: "center" }}>
        {isOwn ? `row ${index + 1}` : index + 1}
      </span>
    </div>
  );
}

/** Fisher-Yates — the randomness behind planRowImages/shuffleRowImages
 * below. Everything that used to be an invisible, non-reproducible
 * server-side shuffle at download time now happens here instead, so a
 * seller can actually see and control it before generating. */
function shuffleArray(arr) {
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
function planRowImages(urls, ownIndex, slotCount) {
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

function MsgBanner({ msg, onClose }) {
  if (!msg) return null;
  // "info" exists because not every non-success outcome is a failure — e.g.
  // reusing saved fields that only partly match this template is worth saying
  // out loud, but painting it red would read as "something went wrong".
  const tone = msg.type === "success"
    ? { bg: C.greenLight, fg: C.green, border: C.greenBorder }
    : msg.type === "info"
      ? { bg: C.amberLight, fg: C.amber, border: C.amberBorder }
      : { bg: C.redLight, fg: C.red, border: C.redBorder };
  return (
    <div style={{ padding: "11px 16px", borderRadius: 10, fontSize: 13, fontWeight: 600,
      background: tone.bg, color: tone.fg, border: `1px solid ${tone.border}`,
      display: "flex", alignItems: "center", gap: 8 }}>
      {msg.type === "success" ? <CheckCircleIcon style={{ fontSize: 17 }} /> : <ErrorOutlineIcon style={{ fontSize: 17 }} />}
      <span style={{ flex: 1 }}>{msg.text}</span>
      <button onClick={onClose} style={{ background: "none", border: "none", cursor: "pointer", color: "inherit", fontSize: 16 }}>×</button>
    </div>
  );
}

/**
 * A ready-to-copy prompt for whatever AI tool a seller generates titles
 * with (ChatGPT, etc.) — asks it to reply in the same [title] [title]
 * format the paste box parses, so the reply can be pasted in as-is instead
 * of needing to be cleaned up first.
 */
const TITLE_PROMPT_EXAMPLE =
  "Write 15 SEO-friendly Meesho product titles for [describe your product — material, style, use]. " +
  "Reply with ONLY the titles, each one wrapped in square brackets right after the last, like this: " +
  "[Title one] [Title two] [Title three]. No numbering, no extra text before or after.";

function TitleFormatHint() {
  const [copied, setCopied] = useState(false);

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(TITLE_PROMPT_EXAMPLE);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard access can be blocked (permissions, non-HTTPS) — the
      // prompt text is still right there to select and copy by hand.
    }
  };

  return (
    <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 10,
      background: C.amberLight, border: "1px solid #FDE68A" }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
        <TipsAndUpdatesIcon style={{ fontSize: 16, color: C.amber, marginTop: 1, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: C.amber, marginBottom: 4 }}>
            Titles go in brackets — one after another: [Title one] [Title two] [Title three]
          </div>
          <div style={{ fontSize: 11, color: C.gray600, lineHeight: 1.5 }}>
            That way a title can have its own commas or sizes without breaking the split. Generating
            titles with an AI tool? Ask it to reply in this exact format and paste its answer straight in:
          </div>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 6 }}>
            <div style={{ flex: 1, fontSize: 11, fontFamily: "monospace", color: C.gray700,
              background: C.white, border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 9px" }}>
              {TITLE_PROMPT_EXAMPLE}
            </div>
            <button onClick={copyPrompt} title="Copy this prompt"
              style={{ ...btn("ghost", "sm"), flexShrink: 0, padding: "6px 9px" }}>
              <ContentCopyIcon style={{ fontSize: 14, verticalAlign: "-2px" }} />&nbsp;{copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** One image slot inside a Flipkart row's own gallery — draggable so a
 * seller can reorder which photo is the Main Image vs. Other 1-4, since
 * (unlike Meesho) there's no cross-row shuffle to fall back on here; the
 * order a row's own images end up in is entirely down to this. */
function DraggableThumb({ url, index, isMain, onDragStart, onDrop }) {
  return (
    <div draggable={!!url}
      onDragStart={() => onDragStart(index)}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); onDrop(index); }}
      style={{ position: "relative", width: 64, height: 64, cursor: url ? "grab" : "default" }}>
      {url ? (
        <img src={url} alt={`slot ${index + 1}`} onError={(e) => { e.target.style.opacity = 0.15; }}
          style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8,
            border: `2px solid ${isMain ? C.green : C.border}` }} />
      ) : (
        <div style={{ width: 64, height: 64, borderRadius: 8, border: `2px dashed ${C.border}`,
          display: "flex", alignItems: "center", justifyContent: "center", fontSize: 9.5, color: C.gray400 }}>
          empty
        </div>
      )}
      <span style={{ position: "absolute", top: -6, left: -6, height: 18, minWidth: 18, borderRadius: 9,
        padding: "0 5px", background: isMain ? C.green : C.gray400, color: C.white, fontSize: 10, fontWeight: 800,
        display: "flex", alignItems: "center", justifyContent: "center" }}>
        {isMain ? "Main" : index + 1}
      </span>
    </div>
  );
}

/**
 * The Flipkart Listing sub-tab — deliberately its own component with its
 * own state rather than another branch through BulkListingTab's Meesho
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
function FlipkartFlow() {
  const fileInputRef = useRef(null);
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
      else if (skuCounts[k] > 1) errs.push("SKU id (duplicate)");
      if (mainRequired && !row.images[0]) errs.push(slotFields[0]?.label || "Main image");
      attributeFields.forEach((f) => {
        const value = String(row.attributes[f.key] ?? "").trim();
        if (f.required && !value) { errs.push(f.label); return; }
        // Caught here as well as server-side, because the alternative is
        // finding out from Flipkart's own rejection a day later — which is
        // exactly how the procurement_type "Instock"/"Express" bug surfaced.
        if (value && f.options?.length && !f.options.includes(value)) {
          errs.push(`${f.label} (invalid value)`);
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
    if (fileInputRef.current) fileInputRef.current.value = "";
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
          text: `This looks like a Flipkart error sheet — ${errorCount} of ${newRows.length} row(s) were `
            + `rejected. Details are shown on each affected row below; fix what's needed and generate again.`,
        });
      }
    } catch {
      setMsg({ type: "error", text: "Network error while reading the template." });
    } finally {
      setParsing(false);
    }
  };

  const onFilePicked = (e) => {
    const file = e.target.files?.[0];
    if (file) parseSource({ type: "file", file });
  };

  const changeTemplate = () => resetFlow();

  const saveTemplate = async () => {
    if (!source || source.type !== "file") return;
    const name = window.prompt("Save this Flipkart template for reuse, named:", spec?.category_label || "");
    if (!name || !name.trim()) return;
    setSavingTemplate(true);
    setMsg(null);
    try {
      const fd = new FormData();
      fd.append("name", name.trim());
      fd.append("file", source.file);
      const res = await fetch(`${API}/bulk-listing/flipkart-templates/`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Could not save the template." }); return; }
      setMsg({ type: "success", text: `Saved "${name.trim()}" — pick it from "Use a saved template" next time.` });
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteTemplate = async (id, name) => {
    if (!window.confirm(`Delete the saved template "${name}"?`)) return;
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-templates/${id}/`, { method: "DELETE" });
      if (!res.ok) { setMsg({ type: "error", text: "Could not delete that template." }); return; }
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Network error." });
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
      setMsg({ type: "success", text: decision === "APPROVE" ? "Template approved — it's now usable." : "Template rejected." });
      refreshTemplates();
    } catch {
      setMsg({ type: "error", text: "Network error." });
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

  const savePreset = async () => {
    if (rows.length === 0) return;
    const name = window.prompt("Save Row 1's attribute values as a preset named:");
    if (!name || !name.trim()) return;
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
      setMsg({ type: "error", text: "Fill in some fields on Row 1 before saving a preset." });
      return;
    }
    setSavingPreset(true);
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-presets/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), fields, labels, source_label: spec?.category_label || "" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Could not save the preset." }); return; }
      setMsg({ type: "success", text: `Saved "${name.trim()}" — ${Object.keys(fields).length} field(s).` });
      refreshPresets();
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setSavingPreset(false);
    }
  };

  const deletePreset = async (id, name) => {
    if (!window.confirm(`Delete the saved preset "${name}"?`)) return;
    try {
      const res = await fetch(`${API}/bulk-listing/flipkart-presets/${id}/`, { method: "DELETE" });
      if (!res.ok) { setMsg({ type: "error", text: "Could not delete that preset." }); return; }
      if (String(presetId) === String(id)) setPresetId("");
      refreshPresets();
    } catch {
      setMsg({ type: "error", text: "Network error." });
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
    setMsg({ type: "success", text: `Copied to ${rows.length - 1} other row(s) — only filled in blanks, existing edits were kept.` });
  };

  const generate = async () => {
    setMsg(null);
    if (!spec || !source) {
      setMsg({ type: "error", text: "Pick a template first." });
      return;
    }
    if (rows.length === 0) {
      setMsg({ type: "error", text: "No rows to generate — upload a template with at least one row." });
      return;
    }
    if (rowErrors.some((e) => e.length)) {
      setMsg({ type: "error", text: "Fix the highlighted row(s) before generating." });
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
      setMsg({ type: "success", text: "Sheet downloaded — ready to upload on Flipkart." });
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <MsgBanner msg={msg} onClose={() => setMsg(null)} />

      <Section title="Template">
        {spec ? (
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <Tag variant="green" fontSize={12}>{spec.category_label}</Tag>
            <span style={{ fontSize: 11.5, color: C.gray400 }}>
              {source?.type === "file" ? `from ${source.file.name}` : `saved template "${source.name}"`}
              {" "}· {spec.fields.length} fields detected · {rows.length} row{rows.length === 1 ? "" : "s"} found
            </span>
            {source?.type === "file" && (
              <button onClick={saveTemplate} disabled={savingTemplate} style={btn("ghost", "sm")}>
                <SaveIcon style={{ fontSize: 14, verticalAlign: "-3px" }} />&nbsp;Save this template for reuse
              </button>
            )}
            <button onClick={changeTemplate} style={{ ...btn("ghost", "sm"), marginLeft: source?.type === "file" ? 0 : "auto" }}>
              <ChangeCircleIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Change template
            </button>
            {/* The columns this seller never picks. Shown rather than just
                missing from the form — "where is Fullfilment by?" is a fair
                question otherwise. */}
            {Object.keys(spec.forced_attributes || {}).length > 0 && (
              <div style={{ flexBasis: "100%", display: "flex", alignItems: "center", gap: 7,
                flexWrap: "wrap", fontSize: 11, color: C.gray500, marginTop: 2 }}>
                <span style={{ fontWeight: 700, color: C.gray400 }}>Fixed on every row:</span>
                {Object.entries(spec.forced_attributes).map(([label, value]) => (
                  <span key={label} style={{ background: C.gray50, border: `1px solid ${C.border}`,
                    borderRadius: 7, padding: "2px 8px" }}>
                    {label} = <strong style={{ color: C.gray700 }}>{value}</strong>
                  </span>
                ))}
                <span style={{ color: C.gray400 }}>
                  — Flipkart locks procurement type, SLA and stock on Flipkart-fulfilled listings,
                  so these stay pinned.
                </span>
              </div>
            )}
          </div>
        ) : (
          <>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <input ref={fileInputRef} type="file" accept=".xls,.xlsx" onChange={onFilePicked}
                disabled={parsing} style={{ fontSize: 12.5 }} />
              {approvedTemplates.length > 0 && (
                <>
                  <span style={{ fontSize: 11.5, color: C.gray400 }}>or</span>
                  <select disabled={parsing} defaultValue="" style={{ ...S.inp, maxWidth: 260, width: "auto" }}
                    onChange={(e) => {
                      const t = approvedTemplates.find((x) => String(x.id) === e.target.value);
                      if (t) parseSource({ type: "template", id: t.id, name: t.name, originalFilename: t.original_filename });
                      e.target.value = "";
                    }}>
                    <option value="" disabled>Use a saved template…</option>
                    {approvedTemplates.map((t) => (
                      <option key={t.id} value={t.id}>{t.name} ({t.category_label})</option>
                    ))}
                  </select>
                </>
              )}
              {parsing && <CircularProgress size={18} style={{ color: C.orange }} />}
            </div>
            <div style={{ fontSize: 11, color: C.gray400, marginTop: 8 }}>
              Upload the category template you download from Flipkart's seller panel — one that
              already has each row's Seller SKU ID and images filled in (e.g. straight after using
              Flipkart's own bulk image upload tool). Its own fields, dropdowns, and required
              markers drive everything below — nothing here is hardcoded to one category.
            </div>
            {templates.length > 0 && (
              <div style={{ marginTop: 10, display: "flex", gap: 6, flexWrap: "wrap" }}>
                {templates.map((t) => {
                  const badge = t.status === "APPROVED" ? "green" : t.status === "REJECTED" ? "red" : "amber";
                  const label = t.status === "APPROVED" ? "Approved" : t.status === "REJECTED" ? "Rejected" : "Pending";
                  return (
                    <span key={t.id} style={{ display: "inline-flex", alignItems: "center", gap: 6,
                      fontSize: 11, color: C.gray500, background: C.gray50, border: `1px solid ${C.border}`,
                      borderRadius: 8, padding: "3px 5px 3px 9px" }}>
                      {t.name}
                      <Tag variant={badge} fontSize={10}>{label}</Tag>
                      {isSuperAdmin && t.status === "PENDING" && (
                        <>
                          <button onClick={() => reviewTemplate(t.id, "APPROVE")} disabled={reviewingId === t.id}
                            title="Approve this template" style={{ background: "none", border: "none",
                            cursor: "pointer", color: C.green, fontSize: 11, fontWeight: 700, padding: "0 3px" }}>
                            ✓ Approve
                          </button>
                          <button onClick={() => reviewTemplate(t.id, "REJECT")} disabled={reviewingId === t.id}
                            title="Reject this template" style={{ background: "none", border: "none",
                            cursor: "pointer", color: C.red, fontSize: 11, fontWeight: 700, padding: "0 3px" }}>
                            ✕ Reject
                          </button>
                        </>
                      )}
                      <button onClick={() => deleteTemplate(t.id, t.name)} title="Delete this saved template"
                        style={{ background: "none", border: "none", cursor: "pointer", color: C.gray400, fontSize: 14, padding: "0 3px" }}>
                        ×
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
          </>
        )}
      </Section>

      {spec && (
        <>
          <Section title="Saved presets" right={
            <button onClick={savePreset} disabled={savingPreset || rows.length === 0} style={btn("ghost", "sm")}>
              <SaveIcon style={{ fontSize: 14, verticalAlign: "-3px" }} />&nbsp;Save Row 1 as preset
            </button>
          }>
            {presets.length === 0 ? (
              <div style={{ fontSize: 12.5, color: C.gray400 }}>
                No presets for <strong>{spec?.category_label || "this category"}</strong> yet — fill in
                Row 1's attribute values below, then "Save Row 1 as preset" to reuse them on a future
                product in this category.
                {presetsOther > 0 && (
                  <> {presetsOther} preset{presetsOther === 1 ? " exists" : "s exist"} for other
                  categories; they aren't offered here because a Flipkart field only means something
                  against its own template.</>
                )}
              </div>
            ) : (
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <select value={presetId} onChange={(e) => loadPreset(e.target.value)} style={{ ...S.inp, maxWidth: 360 }}>
                  <option value="">— pick a saved preset to apply to Row 1 —</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} ({p.field_count} fields{p.source_label ? ` · ${p.source_label}` : ""})</option>
                  ))}
                </select>
                {presetsOther > 0 && (
                  <span style={{ fontSize: 11, color: C.gray400 }}>
                    {presetsOther} from other categories hidden
                  </span>
                )}
                {presets.map((p) => (
                  <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 5,
                    fontSize: 11, color: C.gray500, background: C.gray50, border: `1px solid ${C.border}`,
                    borderRadius: 8, padding: "3px 5px 3px 9px" }}>
                    {p.name}
                    <button onClick={() => deletePreset(p.id, p.name)} title="Delete this preset"
                      style={{ background: "none", border: "none", cursor: "pointer", color: C.gray400, fontSize: 14, padding: "0 3px" }}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </Section>

          <Section title={`The ${rows.length} listing${rows.length === 1 ? "" : "s"}`.trim()}>
            {rows.length === 0 ? (
              // "None found" and "you removed them all" are different problems
              // with different fixes, so don't report the first for the second.
              <div style={{ fontSize: 12.5, color: C.gray400 }}>
                {(spec?.prefilled_rows?.length || 0) > 0 ? (
                  <>
                    Every row has been removed, so there is nothing to generate.{" "}
                    <button onClick={() => source && parseSource(source)}
                      style={{ background: "none", border: "none", padding: 0, color: C.orange,
                        fontWeight: 700, cursor: "pointer", fontSize: 12.5, textDecoration: "underline" }}>
                      Reload the template
                    </button>{" "}to start over.
                  </>
                ) : "No rows found in this template."}
              </div>
            ) : (
              <>
                {rows.length > 1 && (
                  <div style={{ marginBottom: 14, padding: 12, borderRadius: 10,
                    background: C.gray50, border: `1px solid ${C.border}`,
                    display: "flex", alignItems: "flex-start", gap: 9 }}>
                    <input type="checkbox" id="fk-sync-row1" checked={syncFromRow1}
                      onChange={(e) => setSyncFromRow1(e.target.checked)}
                      style={{ marginTop: 2, cursor: "pointer" }} />
                    <label htmlFor="fk-sync-row1" style={{ fontSize: 12, color: C.gray600, fontWeight: 600, cursor: "pointer" }}>
                      Copy Row 1's attributes to every other row (SKU id and images stay their own)
                      <div style={{ fontSize: 11, color: C.gray400, fontWeight: 500, marginTop: 2 }}>
                        Fill in Row 1 while this is checked — the rest mirror it live. Uncheck it
                        when you're ready to edit only what's different, row by row.
                      </div>
                    </label>
                  </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {rows.map((row, i) => {
                  const isOpen = expanded.has(i);
                  const errs = rowErrors[i] || [];
                  const filledCount = attributeFields.filter((f) => String(row.attributes[f.key] ?? "").trim()).length;
                  return (
                    <div key={i} style={{ border: `1px solid ${errs.length ? C.redBorder : row.error ? C.orangeBorder : C.border}`, borderRadius: 10, padding: 12 }}>
                      <div style={{ display: "flex", alignItems: "flex-end", gap: 10, flexWrap: "wrap" }}>
                        <Tag variant="blue" fontSize={11}>Row {i + 1}</Tag>
                        {row.error && <Tag variant="orange" fontSize={11}>Rejected by Flipkart</Tag>}
                        <div style={{ display: "flex", gap: 4 }}>
                          {row.images.map((u, idx) => (
                            u ? (
                              <img key={idx} src={u} alt="" onError={(e) => { e.target.style.opacity = 0.15; }}
                                style={{ width: 30, height: 30, objectFit: "cover", borderRadius: 6,
                                  border: `2px solid ${idx === 0 ? C.green : C.border}` }}
                                title={idx === 0 ? "Main image" : `Other image ${idx}`} />
                            ) : (
                              <div key={idx} style={{ width: 30, height: 30, borderRadius: 6, background: C.gray100 }} />
                            )
                          ))}
                        </div>
                        <div style={{ flex: 1, minWidth: 160 }}>
                          <label style={S.label}>SKU id *</label>
                          <input value={row.sku} onChange={(e) => setRowSku(i)(e.target.value)}
                            style={{ ...S.inp, fontFamily: "monospace" }} />
                        </div>
                        <button onClick={() => toggleExpanded(i)} style={btn("secondary", "sm")}>
                          {isOpen ? "Done editing" : `Edit attributes (${filledCount}/${attributeFields.length})`}
                        </button>
                        <button
                          onClick={() => {
                            if (window.confirm(`Remove row ${i + 1}${row.sku ? ` (${row.sku})` : ""} from this batch? It won't be listed.`)) removeRow(i);
                          }}
                          title="Leave this product out of the generated sheet"
                          style={{ ...btn("ghost", "sm"), color: C.red, borderColor: C.redBorder }}>
                          Remove
                        </button>
                      </div>

                      {row.error && (
                        <div style={{ marginTop: 10, padding: "9px 12px", borderRadius: 8,
                          background: C.orangeLight, border: `1px solid ${C.orangeBorder}` }}>
                          <div style={{ fontSize: 11.5, color: C.orange, fontWeight: 700 }}>
                            Flipkart rejected this row{row.error.status ? ` — ${row.error.status}` : ""}:
                          </div>
                          {row.error.message && (
                            <div style={{ fontSize: 11, color: C.gray600, marginTop: 4, whiteSpace: "pre-line", lineHeight: 1.5 }}>
                              {row.error.message}
                            </div>
                          )}
                        </div>
                      )}

                      {errs.length > 0 && (
                        <div style={{ fontSize: 11, color: C.red, marginTop: 8, fontWeight: 600 }}>
                          Missing: {errs.join(", ")}
                        </div>
                      )}

                      {isOpen && (
                        <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
                          <label style={S.label}>Images — drag to reorder (first is the Main Image)</label>
                          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
                            {row.images.map((u, idx) => (
                              <DraggableThumb key={idx} url={u} index={idx} isMain={idx === 0}
                                onDragStart={(from) => setDragging({ row: i, from })}
                                onDrop={(to) => handleImageDrop(i, to)} />
                            ))}
                          </div>

                          <div style={{ display: "flex", alignItems: "center", marginBottom: 10, gap: 10, flexWrap: "wrap" }}>
                            <label style={{ ...S.label, marginBottom: 0 }}>Product attributes</label>
                            <button onClick={() => copyRowToOthers(i)} disabled={rows.length < 2}
                              style={{ ...btn("ghost", "sm"), marginLeft: "auto" }}>
                              Copy to all other rows (fills blanks only)
                            </button>
                          </div>
                          <FieldGrid>
                            {attributeFields.map((f) => (
                              <Field key={f.key} def={f} value={row.attributes[f.key]} onChange={setRowAttr(i, f.key)} />
                            ))}
                          </FieldGrid>
                        </div>
                      )}
                    </div>
                  );
                })}
                </div>
              </>
            )}
          </Section>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button onClick={generate} disabled={busy || rows.length === 0} style={btn("primary", "lg")}>
              {busy
                ? "Generating…"
                : <><DownloadIcon style={{ fontSize: 17, verticalAlign: "-3px" }} />&nbsp;Generate &amp; download sheet</>}
            </button>
          </div>
        </>
      )}
    </>
  );
}

export function BulkListingTab() {
  const isMobile = useIsMobile();
  const fileInputRef = useRef(null);

  // Which marketplace. `mode` below is Meesho's own "where do the photos come
  // from" choice and nothing to do with this.
  const [platform, setPlatform] = useState("meesho");
  const [mode, setMode] = useState("new");
  const [builtIns, setBuiltIns] = useState([]);
  const [spec, setSpec] = useState(null);           // { category_label, fields }
  const [source, setSource] = useState(null);        // { type: "file", file } | { type: "built_in", key }
  const [parsing, setParsing] = useState(false);

  const [presets, setPresets] = useState([]);
  const [sourcesOther, setSourcesOther] = useState(0);
  const [presetId, setPresetId] = useState("");
  const [coveredKeys, setCoveredKeys] = useState(new Set());
  const [savingPreset, setSavingPreset] = useState(false);
  // The parent SKU every generated listing goes under — required. Generated
  // SKUs used to land in the catalogue with no parent and no price, costed at
  // zero until someone linked them by hand.
  const [parentChoice, setParentChoice] = useState(() => emptyParentChoice());

  const [shared, setShared] = useState({});
  const [imageText, setImageText] = useState("");     // "New Sheet" mode input
  const [prefilledImages, setPrefilledImages] = useState([]); // "Prefilled Sheet" mode input
  const [prefix, setPrefix] = useState("");
  const [titlesPaste, setTitlesPaste] = useState("");
  const [descPaste, setDescPaste] = useState("");
  // Random Meesho Price per listing: the range typed, and the one applied (rows
  // added later get a price from it too).
  const [priceMin, setPriceMin] = useState("");
  const [priceMax, setPriceMax] = useState("");
  const [priceRange, setPriceRange] = useState(null);
  // Asked first in Product details: randomise the Meesho Price per listing ("random"), or one price for
  // every listing ("fixed"). null until chosen — the rest of the step waits for it.
  const [priceMode, setPriceMode] = useState(null);
  const [listingType, setListingType] = useState("unique");
  const [groupIdBase, setGroupIdBase] = useState("Group");
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  // Photos from the Quadrant Cropper put through Meesho's bulk catalog upload (?meesho_catalog=id): Meesho's
  // prefilled sheet for the chosen category opens here as "Sheet with photos in it" once Meesho has made it.
  // After generating, the sheet can be submitted to every business ticked.
  const [searchParams] = useSearchParams();
  const catalogId = searchParams.get("meesho_catalog");
  const [catalog, setCatalog] = useState(null);
  const catalogOpened = useRef(null);
  const [generatedBatch, setGeneratedBatch] = useState(null);
  const [catalogLook, setCatalogLook] = useState(0);      // bumped to start following it again (Try again)
  const [catalogRetrying, setCatalogRetrying] = useState(false);
  const { isSuperAdmin } = useAuth();                     // listing on Meesho is an admin's

  useEffect(() => {
    if (!catalogId) return undefined;
    let stop = false;
    let timer = null;
    const look = () => fetch(`${API}/meesho-catalog/${catalogId}/`).then((r) => r.json()).then((d) => {
      if (stop || !d?.id) return;
      setCatalog(d);
      if (d.status === "PREFILLING") timer = setTimeout(look, 1500);
    }).catch(() => { if (!stop) timer = setTimeout(look, 8000); });
    setPlatform("meesho");
    setMode("prefilled");
    look();
    return () => { stop = true; clearTimeout(timer); };
  }, [catalogId, catalogLook]);

  const retryCatalog = async () => {
    setCatalogRetrying(true);
    try {
      const r = await fetch(`${API}/meesho-catalog/${catalog.id}/retry/`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
      setCatalog(d);
      setCatalogLook((n) => n + 1);
    } catch (e) {
      setMsg({ type: "error", text: `Couldn't try again — ${e.message}` });
    } finally {
      setCatalogRetrying(false);
    }
  };

  useEffect(() => {
    if (catalog?.status !== "READY" || mode !== "prefilled" || catalogOpened.current === catalog.id) return;
    catalogOpened.current = catalog.id;
    (async () => {
      try {
        const r = await fetch(`${API}/meesho-catalog/${catalog.id}/sheet/`);
        if (!r.ok) throw new Error();
        const blob = await r.blob();
        const name = (r.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1] || "meesho-sheet.xlsx";
        await parseSource({ type: "file", file: new File([blob], name, { type: blob.type }) });
        if (catalog.parent) setParentChoice({ ...emptyParentChoice(), picked: catalog.parent });
      } catch {
        catalogOpened.current = null;
        setMsg({ type: "error", text: "Couldn't open Meesho's sheet — reload the page to try again." });
      }
    })();
  }, [catalog, mode]);

  useEffect(() => {
    fetch(`${API}/bulk-listing/built-ins/`).then((r) => r.json())
      .then((d) => setBuiltIns(d.results || [])).catch(() => {});
    refreshPresets();
  }, []);

  // Presets AND previously generated sheets, scoped to the uploaded
  // template's own category — a field key only means something against the
  // template it came from, so anything saved under another category would
  // silently prefill nothing. `sourcesOther` is how many were filtered out,
  // so an empty picker can say why instead of looking broken.
  //
  // Every entry is given a `key` here even if the server did not send one:
  // the picker's <option value> is that key, and an entry without one
  // rendered value="undefined", so choosing it looked up nothing and the
  // form simply never filled in.
  const refreshPresets = (label) => {
    const cat = label !== undefined ? label : spec?.category_label;
    const params = new URLSearchParams({ platform: "meesho" });
    if (cat) params.set("source_label", cat);
    fetch(`${API}/bulk-listing/field-sources/?${params}`)
      .then((r) => r.json())
      .then((d) => {
        const results = (d.results || []).map((x) => ({
          ...x,
          kind: x.kind || "preset",
          key: x.key ?? `${x.kind || "preset"}-${x.id}`,
        }));
        setPresets(results);
        setSourcesOther(d.other_count || 0);
      })
      .catch(() => {});
  };

  const resetFlow = () => {
    setParentChoice(emptyParentChoice());
    setOpenSteps(new Set([1]));
    setDuplicatedFrom(null);
    setSpec(null);
    setSource(null);
    setShared({});
    setPriceMode(null);
    setPriceMin(""); setPriceMax(""); setPriceRange(null);
    setPresetId("");
    setCoveredKeys(new Set());
    setImageText("");
    setPrefilledImages([]);
    setRows([]);
    setImageDragging(null);
    setAddPickerFor(null);
    setExpandedOverrides(new Set());
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const switchPlatform = (id) => {
    if (id === platform) return;
    setPlatform(id);
    setMsg(null);
    resetFlow();
  };

  const switchMode = (id) => {
    if (id === mode) return;
    setMode(id);
    setMsg(null);
    resetFlow();
  };

  const parseSource = async (src) => {
    setParsing(true);
    setMsg(null);
    try {
      const fd = new FormData();
      if (src.type === "file") fd.append("file", src.file);
      else if (src.type === "batch") fd.append("batch_id", src.id);
      else fd.append("built_in", src.key);
      fd.append("platform", "meesho");
      const res = await fetch(`${API}/bulk-listing/parse/`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ type: "error", text: d.error || "Could not read that template." });
        return null;
      }
      if (mode === "prefilled") {
        const found = d.prefilled_images || [];
        if (!found.length) {
          setMsg({
            type: "error",
            text: "No photos found in this sheet's own Image 1 (Front) column — make sure "
              + "you're uploading a sheet where photos are already dropped in row by row "
              + "(e.g. via Meesho's Image Link Generator), or switch to New Sheet.",
          });
          return;
        }
        setPrefilledImages(found);
      }
      setSpec(d);
      setSource(src);
      setShared({});
      setPresetId("");
      setCoveredKeys(new Set());
      // The template says which category this is, and that decides which
      // saved fields are even applicable.
      refreshPresets(d.category_label || "");
      // Template settled — the next thing to do is photos.
      setOpenSteps(new Set([2]));
      return d;
    } catch {
      setMsg({ type: "error", text: "Network error while reading the template." });
      return null;
    } finally {
      setParsing(false);
    }
  };

  const onFilePicked = (e) => {
    const file = e.target.files?.[0];
    if (file) parseSource({ type: "file", file });
  };

  const changeTemplate = () => resetFlow();

  const [batchesRefreshKey, setBatchesRefreshKey] = useState(0);
  // Set while the form holds a copy of a previous sheet, so the SKU step can
  // say what it came from and what the original ids were.
  const [duplicatedFrom, setDuplicatedFrom] = useState(null);

  // "Load to edit" from the batches panel — rebuild the form from a
  // previously generated batch's own template + row data (payload_snapshot),
  // so re-generating it is a tweak rather than starting over.
  const loadBatchToEdit = async (batch) => {
    setMsg(null);
    if (batch.platform === "flipkart") {
      setMsg({ type: "error", text: "Loading a Flipkart batch back into the form isn't supported yet — download it instead." });
      return;
    }
    const detail = await fetchBatchDetail(batch);
    if (!detail) return;
    const snap = detail.payload_snapshot || {};
    const snapMode = snap.mode === "prefilled" ? "prefilled" : "new";
    setMode(snapMode);
    const parsed = await parseSource({ type: "batch", id: batch.id });
    if (!parsed) return;
    setShared(snap.shared || {});
    applySnapshotPhotos(snap, snapMode);
    setRows(snapshotRows(snap));
    setPriceMode(snapshotPriceMode(snap));
    restoreParent(snap);
    setMsg({ type: "success", text: `Loaded "${batch.filename}" for editing.` });
  };

  const fetchBatchDetail = async (batch) => {
    try {
      const res = await fetch(`${API}/bulk-listing/batches/${batch.id}/`);
      const detail = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ type: "error", text: detail.error || "Could not load that batch." });
        return null;
      }
      return detail;
    } catch {
      setMsg({ type: "error", text: "Network error while loading that batch." });
      return null;
    }
  };

  // A batch generated after parents became required remembers its parent;
  // older ones don't, and leave the choice empty for the seller to make.
  const restoreParent = (snap) => {
    setParentChoice(snap.parent ? { ...emptyParentChoice(), picked: snap.parent } : emptyParentChoice());
  };

  const snapshotRows = (snap) => (snap.rows || []).map((r) => ({
    title: r.product_name || "", sku: r.sku_id || "", style: r.style_id || "",
    groupId: r.group_id || "", images: r.images || [], overrides: r.overrides || {},
  }));

  const applySnapshotPhotos = (snap, snapMode) => {
    if (snapMode === "prefilled") {
      setPrefilledImages((snap.rows || []).map((r) => (r.images || [])[0]).filter(Boolean));
    } else {
      setImageText((snap.image_urls || []).join("\n"));
    }
  };

  /**
   * Duplicate a previous sheet — "make another product like that one".
   *
   * Photos are the one thing never copied when there are already photos in
   * play. The workflow this exists for is: upload this week's sheet (its
   * photos *are* its rows — see the rows effect below), then pull last
   * week's product details onto them. Overwriting those photos with the old
   * batch's would destroy the only thing the new sheet contributed.
   *
   * So:
   *   photos already loaded -> replace every field value, keep the photos,
   *                            keep the rows (and therefore their SKUs) as
   *                            the uploaded sheet set them.
   *   no photos loaded      -> nothing to preserve, so bring the whole batch
   *                            across, photos included, and suggest fresh
   *                            SKU ids since the old ones are already in the
   *                            catalogue and would be refused.
   */
  const duplicateBatch = async (batch) => {
    setMsg(null);
    if (batch.platform === "flipkart") {
      setMsg({ type: "error", text: "Duplicating a Flipkart batch isn't supported yet — download it instead." });
      return;
    }
    const detail = await fetchBatchDetail(batch);
    if (!detail) return;
    const snap = detail.payload_snapshot || {};

    const havePhotos = !!spec && imageUrls.length > 0;

    if (havePhotos) {
      // Fields only. Restricted to keys this template actually has: a value
      // under a key the current category doesn't define would sit in `shared`
      // and be written nowhere.
      const templateKeys = new Set((spec.fields || []).map((f) => f.key));
      const incoming = Object.fromEntries(
        Object.entries(snap.shared || {}).filter(([k, v]) => templateKeys.has(k) && v !== "")
      );
      setShared(incoming);          // replace outright, not merge — "all the fields"
      // Same product, so same parent — but an older batch that predates
      // parents must not wipe one the seller has already chosen here.
      if (snap.parent) restoreParent(snap);
      setCoveredKeys(new Set());    // these are the point; don't tuck them away
      setPresetId("");
      setDuplicatedFrom({
        filename: batch.filename,
        fieldsOnly: true,
        fieldCount: Object.keys(incoming).length,
        photoCount: imageUrls.length,
        skipped: Object.keys(snap.shared || {}).length - Object.keys(incoming).length,
        skus: [],
      });
      setMsg({
        type: "info",
        text: `Copied ${Object.keys(incoming).length} field(s) from "${batch.filename}" onto the `
          + `${imageUrls.length} photo(s) already loaded. Photos and SKU ids were left as they are.`,
      });
      return;
    }

    // Nothing loaded to protect — take the whole thing, photos included.
    const snapMode = snap.mode === "prefilled" ? "prefilled" : "new";
    setMode(snapMode);
    const parsed = await parseSource({ type: "batch", id: batch.id });
    if (!parsed) return;
    setShared(snap.shared || {});
    applySnapshotPhotos(snap, snapMode);
    restoreParent(snap);
    setPriceMode(snapshotPriceMode(snap));

    const loadedRows = snapshotRows(snap);
    // Suggest the next id per row, and make sure the suggestions don't
    // collide with each other — two rows bumping to the same id would only
    // be caught by the server, after the seller thought they were done.
    const taken = new Set();
    setRows(loadedRows.map((r) => {
      let candidate = nextSku(r.sku);
      while (candidate && taken.has(candidate.toLowerCase())) candidate = nextSku(candidate);
      if (candidate) taken.add(candidate.toLowerCase());
      return { ...r, sku: candidate, style: candidate || r.style };
    }));
    setDuplicatedFrom({
      filename: batch.filename,
      fieldsOnly: false,
      skus: loadedRows.map((r) => r.sku).filter(Boolean),
    });
    setMsg({
      type: "info",
      text: `Copied "${batch.filename}" — fields and photos, since nothing was loaded. `
        + `Check the ${loadedRows.length} SKU id${loadedRows.length === 1 ? "" : "s"} below, then generate.`,
    });
  };

  // Arriving from the Listing Hub: ?parent=<id> picks the product,
  // ?platform=flipkart opens Flipkart, ?duplicate=<batch id> starts from a
  // previous Meesho sheet of it. Read once, then cleared from the address bar
  // so a refresh doesn't apply it again.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (![...q.keys()].some((k) => ["parent", "platform", "duplicate"].includes(k))) return;
    if (q.get("platform") === "flipkart") setPlatform("flipkart");
    const parent = q.get("parent");
    // Keep the product chosen even if loading the old sheet resets the form.
    const pick = () => parent && setParentChoice((cur) => (cur?.picked ? cur : { ...emptyParentChoice(), picked: parent }));
    pick();
    if (parent && !q.get("duplicate")) {
      setMsg({ type: "info", text: `Listing “${parent}” from the Listing Hub — the product is already picked. Choose a template to start.` });
    }
    if (q.get("duplicate")) {
      Promise.resolve(duplicateBatch({ id: Number(q.get("duplicate")), platform: "meesho",
        filename: q.get("filename") || "the previous listing" })).finally(pick);
    }
    window.history.replaceState(null, "", window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setField = (key) => (value) => setShared((s) => ({ ...s, [key]: value }));

  const imageUrls = useMemo(
    () => (mode === "prefilled" ? prefilledImages : parseImageUrls(imageText)),
    [mode, prefilledImages, imageText]
  );

  // How many photo columns this category actually has.
  const imageSlotCount = useMemo(
    () => (spec ? spec.fields.filter((f) => isImageRole(f.role)).length : 0),
    [spec]
  );

  // The row inputs always track however many photos are in play — the
  // photos given *are* the rows. Any row whose gallery hasn't been seeded
  // yet (images === null, see emptyRow) gets one via planRowImages; a row
  // the seller has already customized (or deliberately cleared to []) is
  // left alone, same principle as Flipkart's per-row `attributes`.
  useEffect(() => {
    setRows((rs) => {
      const n = imageUrls.length;
      let next = rs;
      if (n !== rs.length) {
        next = n < rs.length ? rs.slice(0, n) : [...rs, ...Array.from({ length: n - rs.length }, emptyRow)];
      }
      if (!imageSlotCount) return next;
      let changed = next !== rs;
      const seeded = next.map((r, i) => {
        if (r.images) return r;
        changed = true;
        return { ...r, images: planRowImages(imageUrls, i, imageSlotCount) };
      });
      return changed ? seeded : next;
    });
  }, [imageUrls, imageSlotCount]);

  const setRowImages = (i, updater) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, images: updater(r.images || []) } : r)));

  const [imageDragging, setImageDragging] = useState(null); // { row, from }
  const [addPickerFor, setAddPickerFor] = useState(null);   // row index, or null
  const [expandedOverrides, setExpandedOverrides] = useState(new Set()); // row indices

  const shuffleRowImages = (i) => setRowImages(i, (imgs) => {
    const front = imgs[0] || imageUrls[i] || "";
    const others = shuffleArray(imageUrls.filter((u) => u && u !== front)).slice(0, Math.max(imageSlotCount - 1, 0));
    const next = [front, ...others];
    while (next.length < imageSlotCount) next.push("");
    return next;
  });

  const deleteRowImage = (i, idx) => setRowImages(i, (imgs) => {
    const next = [...imgs];
    next[idx] = "";
    return next;
  });

  const addRowImage = (i, url) => {
    setRowImages(i, (imgs) => {
      const next = [...imgs];
      const emptyIdx = next.findIndex((u) => !u);
      if (emptyIdx === -1) return imgs;
      next[emptyIdx] = url;
      return next;
    });
    setAddPickerFor(null);
  };

  const handleRowImageDrop = (rowIndex, to) => {
    setImageDragging((d) => {
      if (!d || d.row !== rowIndex || d.from === to) return null;
      const from = d.from;
      setRowImages(rowIndex, (imgs) => {
        const next = [...imgs];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
      return null;
    });
  };

  const applyTitles = () => {
    const titles = parseTitlesPaste(titlesPaste);
    if (!titles.length) return;
    setRows((rs) => rs.map((r, i) => (titles[i] ? { ...r, title: titles[i] } : r)));
  };

  const applyPrefix = () => {
    const p = prefix.trim();
    if (!p) return;
    setRows((rs) => rs.map((r, i) => {
      const auto = `${p}-${String(i + 1).padStart(3, "0")}`;
      return { ...r, sku: auto, style: auto };
    }));
  };

  const applyGroupIds = () => {
    const planned = planGroupIds(rows.length, listingType, groupIdBase);
    setRows((rs) => rs.map((r, i) => ({ ...r, groupId: planned[i] })));
  };

  const setRow = (i, key) => (value) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [key]: value } : r)));

  // Every row starts from the one shared Product Details form; overriding
  // a specific field on a specific row only changes that row — everything
  // else about it still tracks the shared value, including live edits made
  // to the shared form afterward (see the effective-value read in the row
  // override grid below, which only stores what's actually been changed).
  const setRowOverride = (i, key) => (value) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, overrides: { ...r.overrides, [key]: value } } : r)));

  const resetRowOverrides = (i) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, overrides: {} } : r)));

  const sharedFields = useMemo(
    () => (spec ? spec.fields.filter((f) => !isPerRowRole(f.role)) : []),
    [spec]
  );
  const groupIdField = useMemo(() => spec?.fields.find((f) => f.role === "group_id") || null, [spec]);
  const titleField = useMemo(() => spec?.fields.find((f) => f.role === "title") || null, [spec]);
  const frontImageField = useMemo(() => spec?.fields.find((f) => f.role === "image_1") || null, [spec]);
  const importerFields = useMemo(
    () => sharedFields.filter((f) => f.role && f.role.startsWith("importer_")),
    [sharedFields]
  );
  const countryField = useMemo(() => sharedFields.find((f) => f.role === "country_of_origin"), [sharedFields]);
  const discField = useMemo(() => sharedFields.find((f) => f.role === "wrong_defective_discount"), [sharedFields]);
  const meeshoPriceField = useMemo(
    () => sharedFields.find((f) => /meesho price/i.test(f.label)),
    [sharedFields]
  );
  // Each listing (each catalog, in a unique listing) has its own description —
  // set per row below, not once in Product Details.
  const descField = useMemo(
    () => sharedFields.find((f) => /description/i.test(f.label) && !f.role) || null,
    [sharedFields]
  );
  const mrpField = useMemo(() => sharedFields.find((f) => /\bmrp\b/i.test(f.label)) || null, [sharedFields]);
  // Every row gives its own non-blank value for this field.
  const allRowsHave = useCallback(
    (key) => rows.length > 0 && rows.every((r) => String(r.overrides?.[key] ?? "").trim() !== ""),
    [rows]
  );
  const rowDesc = (r) => (descField ? String(r.overrides?.[descField.key] ?? shared[descField.key] ?? "") : "");
  const descMissingRows = useMemo(
    () => (descField?.required ? rows.map((r, i) => (rowDesc(r).trim() ? -1 : i)).filter((i) => i >= 0) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, descField, shared]
  );
  const descRepeats = useMemo(() => {
    if (!descField || rows.length < 2) return 0;
    const seen = new Set();
    let n = 0;
    rows.forEach((r) => { const d = rowDesc(r).trim().toLowerCase(); if (!d) return; if (seen.has(d)) n++; seen.add(d); });
    return n;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, descField, shared]);

  const applyDescriptions = () => {
    const descs = parseTitlesPaste(descPaste);
    if (!descs.length || !descField) return;
    setRows((rs) => rs.map((r, i) => (descs[i] ? { ...r, overrides: { ...r.overrides, [descField.key]: descs[i] } } : r)));
  };

  const priceRangeError = useMemo(() => {
    if (!meeshoPriceField || (!String(priceMin).trim() && !String(priceMax).trim())) return null;
    const lo = Number(priceMin), hi = Number(priceMax);
    const cap = meeshoPriceField.money_max ?? Infinity;
    if (!validateMoney(priceMin, cap) || !validateMoney(priceMax, cap)) return "Enter both prices — positive numbers, at most 2 decimals.";
    if (Math.floor(hi) < Math.ceil(lo)) return "Max must be at least Min (whole rupees).";
    const mrp = mrpField ? Number(shared[mrpField.key]) : NaN;
    if (Number.isFinite(mrp) && mrp > 0 && hi > mrp) return `Max is above the ${mrpField.label} (₹${mrp}) — Meesho refuses a price over MRP.`;
    return null;
  }, [priceMin, priceMax, meeshoPriceField, mrpField, shared]);

  // Every row a new random price from the range.
  const applyPriceRange = () => {
    if (!meeshoPriceField || priceRangeError || !String(priceMin).trim()) return;
    const range = { min: Number(priceMin), max: Number(priceMax) };
    const prices = randomPrices(rows.length, range.min, range.max);
    const k = meeshoPriceField.key;
    setRows((rs) => rs.map((r, i) => ({ ...r, overrides: { ...r.overrides, [k]: String(prices[i]) } })));
    setPriceRange(range);
  };
  const clearPriceRange = () => {
    if (!meeshoPriceField) return;
    const k = meeshoPriceField.key;
    setRows((rs) => rs.map((r) => { const o = { ...r.overrides }; delete o[k]; return { ...r, overrides: o }; }));
    setPriceRange(null);
  };
  // Rows added after the range was applied get a price from it too (never one a row was given by hand).
  useEffect(() => {
    if (!priceRange || !meeshoPriceField) return;
    const k = meeshoPriceField.key;
    const need = rows.map((r, i) => (r.overrides?.[k] === undefined ? i : -1)).filter((i) => i >= 0);
    if (!need.length) return;
    const taken = new Set(rows.map((r) => Number(r.overrides?.[k])).filter(Number.isFinite));
    const fresh = randomPrices(need.length, priceRange.min, priceRange.max, taken);
    setRows((rs) => rs.map((r, i) => {
      const at = need.indexOf(i);
      return at >= 0 && r.overrides?.[k] === undefined ? { ...r, overrides: { ...r.overrides, [k]: String(fresh[at]) } } : r;
    }));
  }, [rows, priceRange, meeshoPriceField]);


  const country = String(countryField ? shared[countryField.key] ?? "" : "")
    .trim()
    .toLowerCase();
  const needsImporter = importerFields.length > 0 && country && country !== "india";

  // Meesho's Wrong/Defective Return Discount: more than ₹0 and at most 30% of the Meesho Price. Left blank,
  // Meesho's own default — 30% of the price, at most ₹20.
  const discPlaceholder = useMemo(() => {
    if (!meeshoPriceField) return "";
    return String(defaultDiscount(shared[meeshoPriceField.key]));
  }, [shared, meeshoPriceField]);

  // The same rule the server applies: one typed for every listing that doesn't fit a listing's own (random)
  // price is replaced there by Meesho's default (`adjusted`); one given on the row itself (`rowErrors`), or
  // with one Meesho Price for all (`sharedRows`), has to be fixed.
  const discCheck = useMemo(() => {
    const out = { adjusted: [], rowErrors: [], sharedRows: [], price: null, disc: null };
    if (!discField || !meeshoPriceField) return out;
    const pk = meeshoPriceField.key, dk = discField.key;
    const money = (v) => { const t = String(v ?? "").trim(); const n = Number(t); return t && Number.isFinite(n) ? n : null; };
    out.price = money(shared[pk]);
    out.disc = money(shared[dk]);
    const check = (i, op, od) => {
      const price = op ?? out.price, d = od ?? out.disc;
      if (price == null || d == null || discountFits(d, price)) return;
      if (op != null && od == null) out.adjusted.push(i);
      else if (od != null) out.rowErrors.push(i);
      else out.sharedRows.push(i);
    };
    if (rows.length) rows.forEach((r, i) => check(i, money(r.overrides?.[pk]), money(r.overrides?.[dk])));
    else check(0, null, null);
    return out;
  }, [rows, shared, discField, meeshoPriceField]);
  const rowList = (ix) => `${ix.slice(0, 8).map((i) => i + 1).join(", ")}${ix.length > 8 ? "…" : ""}`;

  // Ordinary fields shown in the main grid: not per-row, not importer (its
  // own conditional block below), and not tucked away by a loaded preset.
  const excludedFromGrid = useMemo(() => new Set(importerFields.map((f) => f.key)), [importerFields]);

  const visibleFields = sharedFields.filter((f) => !excludedFromGrid.has(f.key) && !coveredKeys.has(f.key)
    && !(descField && f.key === descField.key)
    && !(priceMode === "random" && meeshoPriceField && f.key === meeshoPriceField.key));
  const hiddenByPreset = sharedFields.filter((f) => coveredKeys.has(f.key));

  // Caught here, before the network call, so a required field that's empty
  // (Meesho Price included) can never silently produce a blank cell — the
  // server would reject it too, but a clear message beats a round trip.
  // Importer fields are exempt exactly when the template itself would mark
  // them "Not Required" (country of origin is India).
  const missingRequired = useMemo(
    () => sharedFields.filter((f) => {
      if (!f.required) return false;
      if (importerFields.some((imp) => imp.key === f.key) && !needsImporter) return false;
      if (descField && f.key === descField.key) return false;          // per row: descMissingRows
      if (allRowsHave(f.key)) return false;                             // every row has its own
      return !String(shared[f.key] ?? "").trim();
    }),
    [sharedFields, importerFields, needsImporter, shared, descField, allRowsHave]
  );

  // Money-shaped fields (Meesho Price, MRP, …) get checked whenever they
  // have a value, required or not — same rule the server enforces, just
  // surfaced before the round trip.
  const invalidMoney = useMemo(
    () => sharedFields.filter((f) => {
      if (f.money_max == null) return false;
      const v = String(shared[f.key] ?? "").trim();
      return v !== "" && !validateMoney(v, f.money_max);
    }),
    [sharedFields, shared]
  );

  // Only checks keys a row actually overrides — an untouched field falls
  // back to the shared value, which missingRequired/invalidMoney above
  // already cover, so re-checking it here per row would just be noise.
  const rowOverrideErrors = useMemo(() => rows.map((row) => {
    const errs = [];
    Object.entries(row.overrides || {}).forEach(([key, value]) => {
      const f = sharedFields.find((sf) => sf.key === key);
      if (!f) return;
      if (f.required && !String(value ?? "").trim()) { errs.push(f.label); return; }
      const v = String(value ?? "").trim();
      if (!v) return;
      if (f.money_max != null && !validateMoney(v, f.money_max)) errs.push(`${f.label} (invalid amount)`);
      else if (f.options?.length && !f.options.includes(value)) errs.push(`${f.label} (invalid value)`);
    });
    return errs;
  }).map((errs, i) => (discCheck.rowErrors.includes(i) && discField && meeshoPriceField
    ? [...errs, `${discField.label} must be more than ₹0 and at most 30% of this listing's ${meeshoPriceField.label}`] : errs)),
  [rows, sharedFields, discCheck, discField, meeshoPriceField]);

  // ── Step readiness ──────────────────────────────────────────────────────
  // Shown on each step header and in the sticky bar, so a folded step still
  // says where it stands and the seller never has to scroll to find out what
  // is left. Importer fields only count when the template would actually
  // require them (country of origin not India) — same exemption
  // missingRequired already applies.
  const countableFields = useMemo(
    () => sharedFields.filter((f) => !(excludedFromGrid.has(f.key) && !needsImporter)),
    [sharedFields, excludedFromGrid, needsImporter]
  );
  const fieldsFilled = useMemo(
    () => countableFields.filter((f) => String(shared[f.key] ?? "").trim() !== "" || allRowsHave(f.key)
      || (descField && f.key === descField.key && rows.length > 0 && descMissingRows.length === 0)).length,
    [countableFields, shared, allRowsHave, descField, rows.length, descMissingRows]
  );
  const skusSet = useMemo(
    () => rows.filter((r) => String(r.sku ?? "").trim() !== "").length,
    [rows]
  );
  const rowProblemCount = useMemo(
    () => rowOverrideErrors.filter((e) => e.length > 0).length,
    [rowOverrideErrors]
  );

  // Which steps are expanded. A Set rather than one index because these get
  // worked out of order — coming back to tweak one field should not fold the
  // rows away.
  const [openSteps, setOpenSteps] = useState(() => new Set([1]));
  const toggleStep = (n) => setOpenSteps((prev) => {
    const next = new Set(prev);
    if (next.has(n)) next.delete(n); else next.add(n);
    return next;
  });

  // `key` is "preset-<id>" or "batch-<id>" — presets and previously generated
  // sheets share one picker, since to the seller they are the same thing.
  // Only keys the current template actually has are applied: a saved field
  // that this category doesn't have would otherwise sit in `shared` and be
  // written nowhere, while counting toward "N fields set and hidden".
  const loadPreset = (key) => {
    setPresetId(key);
    if (!key) { setCoveredKeys(new Set()); return; }
    const src = presets.find((p) => String(p.key ?? p.id) === String(key));
    if (!src) {
      setMsg({ type: "error", text: "Could not find those saved fields — reload the template and try again." });
      return;
    }
    const templateKeys = new Set((spec?.fields || []).map((f) => f.key));
    const usable = Object.fromEntries(
      Object.entries(src.fields || {}).filter(([k, v]) => templateKeys.has(k) && v !== "")
    );
    setShared((s) => ({ ...s, ...usable }));
    setCoveredKeys(new Set(Object.keys(usable)));
    const skipped = Object.keys(src.fields || {}).length - Object.keys(usable).length;
    setMsg({
      type: skipped ? "info" : "success",
      text: `Filled ${Object.keys(usable).length} field(s) from "${src.name}"`
        + (skipped ? ` — ${skipped} didn't match this template's fields and were left out.` : "."),
    });
  };

  const savePreset = async () => {
    const name = window.prompt("Save these field values as a preset named:");
    if (!name || !name.trim()) return;
    const fields = {};
    const labels = {};
    sharedFields.forEach((f) => {
      const v = shared[f.key];
      if (v !== undefined && v !== null && v !== "") {
        fields[f.key] = v;
        labels[f.key] = f.label;
      }
    });
    if (!Object.keys(fields).length) {
      setMsg({ type: "error", text: "Fill in some fields before saving a preset." });
      return;
    }
    setSavingPreset(true);
    try {
      const res = await fetch(`${API}/bulk-listing/presets/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), fields, labels, source_label: spec?.category_label || "" }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setMsg({ type: "error", text: d.error || "Could not save the preset." }); return; }
      setMsg({ type: "success", text: `Saved "${name.trim()}" — ${Object.keys(fields).length} field(s).` });
      refreshPresets();
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setSavingPreset(false);
    }
  };

  // toAll: the sheet goes straight to every business's Meesho instead of being downloaded (it can be, after).
  const generate = async ({ toAll = false } = {}) => {
    setMsg(null);
    if (!spec || !source) {
      setMsg({ type: "error", text: "Pick a template first." });
      return;
    }
    if (imageUrls.length === 0) {
      setMsg({
        type: "error",
        text: mode === "prefilled" ? "No photos found to build listings from." : "Paste at least one image link.",
      });
      return;
    }
    if (missingRequired.length) {
      setMsg({ type: "error", text: `Fill in: ${missingRequired.map((f) => f.label).join(", ")}.` });
      return;
    }
    if (invalidMoney.length) {
      setMsg({ type: "error", text: `Fix: ${invalidMoney.map((f) => f.label).join(", ")} — positive number, at most 2 decimal places.` });
      return;
    }
    if (frontImageField?.required && rows.some((r) => !(r.images && r.images[0]))) {
      setMsg({ type: "error", text: `Every row needs a ${frontImageField.label} — check the highlighted row(s) below.` });
      return;
    }
    if (descMissingRows.length) {
      setMsg({ type: "error", text: `Every listing needs its own ${descField.label} — missing on row${descMissingRows.length === 1 ? "" : "s"} ${descMissingRows.slice(0, 8).map((i) => i + 1).join(", ")}${descMissingRows.length > 8 ? "…" : ""}.` });
      return;
    }
    if (meeshoPriceField && !priceMode) {
      setMsg({ type: "error", text: `Choose how the ${meeshoPriceField.label} is set — randomised per listing, or one price for all.` });
      return;
    }
    if (priceMode === "random" && meeshoPriceField && !allRowsHave(meeshoPriceField.key)) {
      setMsg({ type: "error", text: `Enter the Min and Max ${meeshoPriceField.label} and set the random prices.` });
      return;
    }
    if (discCheck.sharedRows.length) {
      setMsg({ type: "error", text: `${discField.label} (₹${discCheck.disc}) must be more than ₹0 and at most 30% of the ${meeshoPriceField.label} (₹${discCheck.price}) — lower it, or leave it blank for Meesho's default.` });
      return;
    }
    if (rowOverrideErrors.some((e) => e.length)) {
      setMsg({ type: "error", text: "Fix the row-specific overrides highlighted below." });
      return;
    }
    if (!parentChoiceReady(parentChoice)) {
      setOpenSteps((prev) => new Set([...prev, 4]));
      setMsg({
        type: "error",
        text: parentChoice.mode === "new"
          ? "Fill in the new parent SKU's name, price, tax and packaging (step 4)."
          : "Choose the parent SKU these listings belong to, or create a new one (step 4).",
      });
      return;
    }
    const payload = {
      mode,
      parent: parentChoicePayload(parentChoice),
      shared,
      rows: rows.map((r) => ({
        product_name: r.title, sku_id: r.sku, style_id: r.style, group_id: r.groupId,
        images: r.images || [], overrides: r.overrides || {},
      })),
      image_urls: imageUrls,
    };
    const fd = new FormData();
    if (source.type === "file") fd.append("file", source.file);
    else if (source.type === "batch") fd.append("batch_id", source.id);
    else fd.append("built_in", source.key);
    fd.append("platform", "meesho");
    fd.append("payload", JSON.stringify(payload));

    setBusy(true);
    try {
      let targets = [];
      if (toAll) {
        // Asked before anything is made: generating adds these SKUs to the catalogue.
        let t;
        try {
          t = await allTargets();
        } catch (e) {
          setMsg({ type: "error", text: `Couldn't read the businesses — ${e.message}. Nothing was generated.` });
          return;
        }
        if (!t.ready.length) {
          setMsg({ type: "error", text: "No business is logged in to Meesho — connect one on Meesho → Sync first. Nothing was generated." });
          return;
        }
        if (!confirmListing(t.ready, rows.length, catalog?.category_label, t.out)) return;
        targets = t.ready;
      }
      const res = await fetch(`${API}/bulk-listing/generate/`, { method: "POST", body: fd });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setMsg({ type: "error", text: d.error || "Could not generate the sheet." });
        return;
      }
      // The server names this after the batch's first SKU (see X-Filename /
      // Content-Disposition) — never a hardcoded name, so re-downloads and
      // fresh generations are named consistently with what's in the panel.
      const filename = res.headers.get("X-Filename") || "bulk-listing.xlsx";
      if (!toAll) saveBlob(await res.blob(), filename);
      setBatchesRefreshKey((k) => k + 1);
      const batchId = res.headers.get("X-Batch-Id");
      let sendError = "";
      if (toAll) {
        try {
          await sendSheet(Number(batchId), targets.map((t) => t.account_id), catalog.sscat_id);
        } catch (e) {
          sendError = e.message;
        }
      }
      if (batchId && catalog?.id) {
        fetch(`${API}/meesho-catalog/${catalog.id}/batch/`, {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batch_id: batchId }),
        }).catch(() => {});
        setGeneratedBatch({ id: Number(batchId), listings: rows.length });
      }
      const parentId = res.headers.get("X-Parent-Id");
      const parentNew = res.headers.get("X-Parent-Created") === "1";
      if (sendError) setMsg({ type: "error", text: `The sheet was made and saved, but not sent to Meesho — ${sendError}. Use “Upload to all” at the top to send it.` });
      else setMsg({
        type: "success",
        text: `${toAll ? `Sheet going to ${targets.length} business${targets.length === 1 ? "" : "es"} on Meesho — follow it at the top.` : "Sheet downloaded — ready to upload on Meesho."} ${rows.length} SKU${rows.length === 1 ? "" : "s"} linked to `
          + `${parentNew ? "new parent " : ""}"${parentId}" and priced like it. It's also saved in the panel on the right.`,
      });
      // The parent now exists either way — a second generation for the same
      // product should pick it, not try to create it again.
      if (parentId) setParentChoice({ ...emptyParentChoice(), picked: parentId });
    } catch {
      setMsg({ type: "error", text: "Network error." });
    } finally {
      setBusy(false);
    }
  };

  const rowCount = rows.length;

  return (
    <div style={{ display: "flex", gap: 16, alignItems: isMobile ? "stretch" : "flex-start", flexDirection: isMobile ? "column" : "row" }}>
    <div style={{ display: "flex", flexDirection: "column", gap: 14, flex: 1, minWidth: 0 }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
          <UploadFileIcon style={{ color: C.orange, fontSize: 21 }} />
          <h1 style={{ fontSize: 19, fontWeight: 800, color: C.gray800 }}>Bulk Listing</h1>
        </div>
        <p style={{ fontSize: 12, color: C.gray400, marginTop: 3 }}>
          Fill one product's details once, give a set of photos, and get back a
          ready-to-upload sheet with one unique listing per photo.
        </p>
      </div>
      {catalog && (
        <div style={{ ...S.card, padding: 14, borderLeft: `4px solid ${catalog.status === "FAILED" ? C.red : catalog.status === "READY" ? C.green : C.amber}` }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: C.gray800 }}>
            Meesho catalog upload — {catalog.category_label || `category ${catalog.sscat_id}`}
          </div>
          <div style={{ fontSize: 12.5, color: catalog.status === "FAILED" ? C.red : C.gray600, marginTop: 3, display: "flex", gap: 8, alignItems: "center" }}>
            {catalog.status === "PREFILLING" && <CircularProgress size={13} />}
            {catalog.status === "READY"
              ? `✓ Meesho's sheet with your ${catalog.photos} photo${catalog.photos === 1 ? "" : "s"} is open below (on ${catalog.account}'s account) — fill in the details and generate.`
              : catalog.message || "Working…"}
            {catalog.status === "PREFILLING" && catalog.photos > 0 && catalog.uploaded < catalog.photos && (
              <span style={{ color: C.gray500 }}>({Math.round((100 * catalog.uploaded) / catalog.photos)}%)</span>
            )}
            {catalog.status === "FAILED" && (
              <button onClick={retryCatalog} disabled={catalogRetrying} style={{ ...btn("secondary", "sm"), marginLeft: "auto" }}>
                {catalogRetrying ? "Asking…" : "Try again"}
              </button>
            )}
            {catalog.status === "READY" && (
              <button style={{ ...btn("secondary", "sm"), marginLeft: "auto", flexShrink: 0 }}
                onClick={() => downloadFrom(`/meesho-catalog/${catalog.id}/sheet/`, "meesho-sheet.xlsx")
                  .catch((e) => setMsg({ type: "error", text: e.message }))}>
                Download Meesho's sheet
              </button>
            )}
          </div>
        </div>
      )}
      {generatedBatch && catalog && (
        <SubmitToMeesho batchId={generatedBatch.id} sscatId={catalog.sscat_id}
          categoryLabel={catalog.category_label} listings={generatedBatch.listings} canSubmit={isSuperAdmin} />
      )}

      {/* Platform only. Where the photos come from is Meesho's own choice and
          now lives inside its Template step, not alongside this. */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: C.gray400 }}>Platform</span>
        <div style={{ display: "inline-flex", background: C.gray100, borderRadius: 10, padding: 3,
          border: `1px solid ${C.border}`, width: "fit-content" }}>
          {PLATFORMS.map((pl) => (
            <button key={pl.id} onClick={() => switchPlatform(pl.id)} title={pl.hint}
              style={{ border: "none", cursor: "pointer", fontFamily: "inherit",
                background: platform === pl.id ? C.white : "transparent",
                color: platform === pl.id ? C.gray800 : C.gray500,
                fontWeight: platform === pl.id ? 800 : 600, fontSize: 12.5,
                padding: "7px 18px", borderRadius: 8,
                boxShadow: platform === pl.id ? "0 1px 3px rgba(0,0,0,0.10)" : "none" }}>
              {pl.label}
            </button>
          ))}
        </div>
      </div>

      {platform === "flipkart" ? (
        <FlipkartFlow />
      ) : (
        <>
          <MsgBanner msg={msg} onClose={() => setMsg(null)} />

          <Step
            n={1} title="Template"
            status={spec ? spec.category_label : "not chosen yet"}
            done={!!spec}
            open={openSteps.has(1)} onToggle={() => toggleStep(1)}
          >
            {/* Where the photos come from — a Meesho decision about this
                template, which is why it lives here now rather than next to
                the platform switch. */}
            {!spec && (
              <div style={{ marginBottom: 14 }}>
                <label style={S.label}>Start from</label>
                <div style={{ display: "inline-flex", background: C.gray100, borderRadius: 10, padding: 3,
                  border: `1px solid ${C.border}`, width: "fit-content" }}>
                  {SOURCE_MODES.map((m) => (
                    <button key={m.id} onClick={() => switchMode(m.id)} title={m.hint}
                      style={{ border: "none", cursor: "pointer", fontFamily: "inherit",
                        background: mode === m.id ? C.white : "transparent",
                        color: mode === m.id ? C.gray800 : C.gray500,
                        fontWeight: mode === m.id ? 800 : 600, fontSize: 12.5,
                        padding: "7px 14px", borderRadius: 8,
                        boxShadow: mode === m.id ? "0 1px 3px rgba(0,0,0,0.10)" : "none" }}>
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {spec ? (
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <Tag variant="green" fontSize={12}>{spec.category_label}</Tag>
                <span style={{ fontSize: 11.5, color: C.gray400 }}>
                  {source?.type === "file" ? `from ${source.file.name}`
                    : source?.type === "batch" ? "loaded from a previous batch" : "bundled quick-start"} · {spec.fields.length} fields detected
                  {mode === "prefilled" && ` · ${prefilledImages.length} photo(s) found`}
                </span>
                <button onClick={changeTemplate} style={{ ...btn("ghost", "sm"), marginLeft: "auto" }}>
                  <ChangeCircleIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Change template
                </button>
              </div>
            ) : (
              <>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                  <input ref={fileInputRef} type="file" accept=".xlsx" onChange={onFilePicked}
                    disabled={parsing} style={{ fontSize: 12.5 }} />
                  {mode === "new" && builtIns.length > 0 && (
                    <>
                      <span style={{ fontSize: 11.5, color: C.gray400 }}>or</span>
                      {builtIns.map((b) => (
                        <button key={b.id} onClick={() => parseSource({ type: "built_in", key: b.id })}
                          disabled={parsing} style={btn("secondary", "sm")}>
                          Use {b.label}
                        </button>
                      ))}
                    </>
                  )}
                  {parsing && <CircularProgress size={18} style={{ color: C.orange }} />}
                </div>
                <div style={{ fontSize: 11, color: C.gray400, marginTop: 8 }}>
                  {mode === "new"
                    ? 'Upload the category template you download from Meesho’s supplier panel (Bulk Upload → download template), or start from a bundled one. Its own fields, dropdowns, and required markers drive everything below — nothing here is hardcoded to one category.'
                    : "Upload a sheet where you've already dropped one photo per row into its Image 1 (Front) column — e.g. straight after using Meesho's Image Link Generator. We'll read those photos out and build fresh listings from them, keeping each row's own photo as that listing's front image."}
                </div>
              </>
            )}
          </Step>

          {spec && (
            <>
              <Step
                n={2} title="Photos"
                status={imageUrls.length ? `${imageUrls.length} photo${imageUrls.length === 1 ? "" : "s"}` : "none yet"}
                done={imageUrls.length > 0}
                open={openSteps.has(2)} onToggle={() => toggleStep(2)}
              >
              {mode === "new" ? (
                <Section flat title="Paste photo links">
                  <label style={S.label}>Paste your image links (one per line)</label>
                  <textarea value={imageText} onChange={(e) => setImageText(e.target.value)} rows={5}
                    placeholder={"https://…/photo1.jpg\nhttps://…/photo2.jpg\nhttps://…/photo3.jpg\n…"}
                    style={{ ...S.inp, resize: "vertical", fontFamily: "monospace", fontSize: 12.5 }} />
                  <div style={{ fontSize: 11.5, color: C.gray500, marginTop: 6, lineHeight: 1.6 }}>
                    <b style={{ color: imageUrls.length ? C.green : C.gray400 }}>
                      {imageUrls.length} link{imageUrls.length === 1 ? "" : "s"} pasted
                    </b>
                    {imageSlotCount > 0 && <> · this category has {imageSlotCount} photo slot{imageSlotCount === 1 ? "" : "s"}</>}
                    <br />
                    One listing per link — each link is that listing's own front image; the rest
                    of its gallery is a random pick from every other link — shuffle, delete, or
                    add a different photo per row below.
                  </div>
                  {imageUrls.length > 0 && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                      {imageUrls.map((u, i) => <ImageThumb key={i} url={u} index={i} isOwn />)}
                    </div>
                  )}
                </Section>
              ) : (
                <Section flat title="Photos found in this sheet">
                  <div style={{ fontSize: 11.5, color: C.gray500, lineHeight: 1.6 }}>
                    <b style={{ color: C.green }}>{imageUrls.length} photo{imageUrls.length === 1 ? "" : "s"} found</b>,
                    {" "}one per row from the uploaded sheet. Each stays that row's own front
                    image; the rest of its gallery is a random pick from the others — shuffle,
                    delete, or add a different photo per row below.
                  </div>
                  {imageUrls.length > 0 && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                      {imageUrls.map((u, i) => <ImageThumb key={i} url={u} index={i} isOwn />)}
                    </div>
                  )}
                </Section>
              )}
              </Step>

              <Step
                n={3} title="Product details"
                status={meeshoPriceField && !priceMode ? `Choose: randomise the ${meeshoPriceField.label}?` : countableFields.length
                  ? `${fieldsFilled} of ${countableFields.length} filled`
                  + (missingRequired.length ? ` · ${missingRequired.length} required missing` : "")
                  : ""}
                done={countableFields.length > 0 && missingRequired.length === 0 && invalidMoney.length === 0
                  && (!meeshoPriceField || !!priceMode)}
                open={openSteps.has(3)} onToggle={() => toggleStep(3)}
              >
              {meeshoPriceField && (
                <PriceModeQuestion label={meeshoPriceField.label} mode={priceMode}
                  onChange={(m) => { if (m === "fixed") clearPriceRange(); setPriceMode(m); }} />
              )}
              {(priceMode || !meeshoPriceField) && (<>
              <Section flat title={`Saved fields for ${spec.category_label}`} right={
                <button onClick={savePreset} disabled={savingPreset} style={btn("ghost", "sm")}>
                  <SaveIcon style={{ fontSize: 14, verticalAlign: "-3px" }} />&nbsp;Save current fields as preset
                </button>
              }>
                {(() => {
                  // Two kinds in one picker: presets saved by hand, and sheets
                  // actually generated before — which hold the same field
                  // values and needed nobody to remember to save them.
                  const savedPresets = presets.filter((p) => p.kind !== "batch");
                  const pastListings = presets.filter((p) => p.kind === "batch");
                  if (presets.length === 0) {
                    return (
                      <div style={{ fontSize: 12.5, color: C.gray400 }}>
                        Nothing saved for <strong>{spec.category_label}</strong> yet — fill in the
                        product details below, then "Save current fields as preset". Every sheet you
                        generate for this category also becomes reusable here on its own.
                        {sourcesOther > 0 && (
                          <> {sourcesOther} saved under other categories {sourcesOther === 1 ? "is" : "are"} not
                          offered, because a field only means something against the template it came from.</>
                        )}
                      </div>
                    );
                  }
                  return (
                    <>
                      <label style={S.label}>Reuse fields from</label>
                      <select value={presetId} onChange={(e) => loadPreset(e.target.value)}
                        style={{ ...S.inp, maxWidth: 420 }}>
                        <option value="">— pick saved fields to fill the form —</option>
                        {savedPresets.length > 0 && (
                          <optgroup label="Saved presets">
                            {savedPresets.map((p) => (
                              <option key={p.key} value={p.key}>
                                {p.name} ({p.field_count} fields)
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {pastListings.length > 0 && (
                          <optgroup label="Previous listings">
                            {pastListings.map((p) => (
                              <option key={p.key} value={p.key}>
                                {p.name} — {p.field_count} fields
                                {p.created_at ? ` · ${new Date(p.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" })}` : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                      <div style={{ fontSize: 11, color: C.gray400, marginTop: 6 }}>
                        {savedPresets.length} preset{savedPresets.length === 1 ? "" : "s"} ·
                        {" "}{pastListings.length} previous listing{pastListings.length === 1 ? "" : "s"} for this category
                        {sourcesOther > 0 && ` · ${sourcesOther} from other categories hidden`}
                      </div>
                    </>
                  );
                })()}
                {hiddenByPreset.length > 0 && (
                  <div style={{ marginTop: 10, padding: "9px 12px", borderRadius: 8,
                    background: C.greenLight, border: `1px solid ${C.greenBorder}`,
                    display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12.5, color: C.green, fontWeight: 700 }}>
                      Prefilled from "{presets.find((p) => String(p.key ?? p.id) === String(presetId))?.name}" —
                      {" "}{hiddenByPreset.length} field(s) set and hidden below.
                    </span>
                    <button onClick={() => setCoveredKeys(new Set())} style={{ ...btn("ghost", "sm"), marginLeft: "auto" }}>
                      Edit these fields
                    </button>
                  </div>
                )}
              </Section>

              <Section flat title="Product Details">
                <FieldGrid>
                  {visibleFields.map((f) => (
                    <Field key={f.key} def={f} value={shared[f.key]} onChange={setField(f.key)} />
                  ))}
                </FieldGrid>
                {discCheck.sharedRows.length > 0 && (
                  <div role="alert" style={{ fontSize: 11.5, color: C.red, marginTop: 8, fontWeight: 700 }}>
                    {discField.label} ₹{discCheck.disc} is more than 30% of the {meeshoPriceField.label} ₹{discCheck.price} — Meesho allows at most ₹{Math.floor(discCheck.price * 0.3 * 100) / 100}.
                  </div>
                )}
                {discCheck.adjusted.length > 0 && (
                  <div role="status" style={{ fontSize: 11.5, color: "#92400E", background: "#FFFBEB", border: "1px solid #FDE68A", borderRadius: 8, padding: "6px 10px", marginTop: 8 }}>
                    Row{discCheck.adjusted.length === 1 ? "" : "s"} {rowList(discCheck.adjusted)}: ₹{discCheck.disc} is more than 30% of the random {meeshoPriceField.label},
                    so {discCheck.adjusted.length === 1 ? "it gets" : "each gets"} Meesho's default discount for its price instead.
                  </div>
                )}
                {discField && !shared[discField.key] && (
                  <div style={{ fontSize: 11, color: C.gray400, marginTop: 8 }}>
                    {priceMode === "random" || !discPlaceholder
                      ? `Leave "${discField.label}" blank for Meesho's default — 30% of each listing's price, at most ₹20.`
                      : `Leave "${discField.label}" blank for Meesho's default: ₹${discPlaceholder} (30% of the price, at most ₹20).`}
                  </div>
                )}
                {meeshoPriceField && priceMode === "random" && (
                  <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: C.gray50, border: `1px solid ${C.border}` }}>
                    <div style={{ fontSize: 13, fontWeight: 700, color: C.gray800 }}>Random {meeshoPriceField.label} per listing</div>
                    <div style={{ fontSize: 11, color: C.gray500, margin: "4px 0 8px" }}>Each listing gets its own price between these.</div>
                    <div style={{ display: "flex", alignItems: "flex-end", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ width: 120 }}>
                        <label style={{ ...S.label, fontSize: 11 }}>Min ₹</label>
                        <input value={priceMin} onChange={(e) => setPriceMin(e.target.value)} inputMode="decimal" placeholder="e.g. 199" style={S.inp} />
                      </div>
                      <div style={{ width: 120 }}>
                        <label style={{ ...S.label, fontSize: 11 }}>Max ₹</label>
                        <input value={priceMax} onChange={(e) => setPriceMax(e.target.value)} inputMode="decimal" placeholder="e.g. 249" style={S.inp} />
                      </div>
                      <button onClick={applyPriceRange} disabled={!rows.length || !!priceRangeError || !String(priceMin).trim() || !String(priceMax).trim()}
                        style={btn("secondary", "sm")}>
                        <AutoAwesomeIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;{priceRange ? "Shuffle prices again" : `Set random prices for all ${rows.length}`}
                      </button>
                    </div>
                    {priceRangeError ? <div style={{ fontSize: 11, color: C.red, marginTop: 6, fontWeight: 600 }}>{priceRangeError}</div>
                      : priceRange ? <div style={{ fontSize: 11, color: C.gray500, marginTop: 6 }}>
                        Every listing has its own price from ₹{Math.ceil(priceRange.min)} to ₹{Math.floor(priceRange.max)} (shown on each row in step 4, where it can be changed).
                        {" "}Listings added later get one too.
                      </div>
                      : <div style={{ fontSize: 11, color: C.gray400, marginTop: 6 }}>
                        {rows.length ? "Whole rupees; all different while the range allows." : "Add the photos first — every listing then gets its own price."}
                      </div>}
                    {discCheck.disc != null && String(priceMin).trim() && !discountFits(discCheck.disc, Number(priceMin)) && (
                      <div style={{ fontSize: 11, color: "#92400E", marginTop: 6, fontWeight: 600 }}>
                        ₹{discCheck.disc} is more than 30% of Min ₹{priceMin} — a listing priced that low gets Meesho's default discount instead.
                        Keep Min at ₹{Math.ceil(discCheck.disc / 0.3)} or more to use ₹{discCheck.disc} on every listing.
                      </div>
                    )}
                  </div>
                )}
              </Section>

              {importerFields.length > 0 && (
                <Section flat title="Importer">
                  {needsImporter ? (
                    <FieldGrid>
                      {importerFields.map((f) => (
                        <Field key={f.key} def={f} value={shared[f.key]} onChange={setField(f.key)} />
                      ))}
                    </FieldGrid>
                  ) : (
                    <div style={{ fontSize: 11, color: C.gray400 }}>
                      "Not Required" — {countryField ? countryField.label : "Country of Origin"} is India.
                    </div>
                  )}
                </Section>
              )}
              </>)}
              </Step>

              <Step
                n={4} title={`The ${rowCount || ""} listing${rowCount === 1 ? "" : "s"}`.trim()}
                status={rowCount
                  ? `SKU ids ${skusSet} of ${rowCount} set`
                    + (rowProblemCount ? ` · ${rowProblemCount} row${rowProblemCount === 1 ? "" : "s"} to fix` : "")
                    + (parentChoiceReady(parentChoice) ? ` · parent ${parentChoiceLabel(parentChoice)}` : " · parent not chosen")
                  : "waiting on photos"}
                done={rowCount > 0 && skusSet === rowCount && rowProblemCount === 0 && parentChoiceReady(parentChoice)}
                open={openSteps.has(4)} onToggle={() => toggleStep(4)}
              >
              {/* Every listing generated here goes under one parent SKU, and is
                  priced like it — chosen here, next to the SKU ids it applies to. */}
              <div style={{ marginBottom: 18, padding: 14, borderRadius: 10,
                background: C.gray50, border: `1px solid ${parentChoiceReady(parentChoice) ? C.border : C.amberBorder}` }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 800, color: C.gray800 }}>Parent SKU *</span>
                  <span style={{ fontSize: 11.5, color: C.gray500 }}>
                    Every SKU below is linked under it and priced like it.
                  </span>
                </div>
                <ParentPicker
                  value={parentChoice}
                  autoFocus={false}
                  onChange={(next) => setParentChoice(
                    // Switching to "Create new" with nothing typed yet: offer a
                    // name built from the SKU prefix or the first title.
                    next.mode === "new" && !next.newId
                      ? { ...next, newId: suggestParentId(prefix || rows[0]?.title || "") }
                      : next
                  )}
                />
              </div>

              <Section flat>
                {rowCount === 0 ? (
                  <div style={{ fontSize: 12.5, color: C.gray400 }}>
                    {mode === "new" ? "Paste some photo links above to create listings." : "No photos to build listings from."}
                  </div>
                ) : (
                  <>
                    {titleField && (
                      <div style={{ marginBottom: 14 }}>
                        <label style={S.label}>Paste titles ([title] [title] format) — fills the Title column for every row</label>
                        <div style={{ display: "flex", alignItems: "flex-end", gap: 8, flexWrap: "wrap" }}>
                          <textarea value={titlesPaste} onChange={(e) => setTitlesPaste(e.target.value)} rows={2}
                            placeholder="[Red Cotton Kurti, Size M] [Blue Cotton Kurti, Pack of 2] [Green Cotton Kurti] …"
                            style={{ ...S.inp, resize: "vertical", flex: "1 1 260px", minWidth: 220 }} />
                          <button onClick={applyTitles} disabled={!titlesPaste.trim()} style={btn("secondary", "sm")}>
                            <AutoAwesomeIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Fill titles for all {rowCount}
                          </button>
                        </div>
                        <TitleFormatHint />
                        {titlesPaste.trim() && (() => {
                          const n = parseTitlesPaste(titlesPaste).length;
                          return (
                            <div style={{ fontSize: 11, color: n === rowCount ? C.gray400 : C.amber, marginTop: 6 }}>
                              {n} title{n === 1 ? "" : "s"} pasted
                              {n !== rowCount && ` — ${rowCount} row${rowCount === 1 ? "" : "s"} to fill, applied in order`}
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    {descField && (
                      <div style={{ marginBottom: 14 }}>
                        <label style={S.label}>Paste descriptions ([description] [description] format) — every listing gets its own {descField.label}</label>
                        <div style={{ display: "flex", alignItems: "flex-end", gap: 8, flexWrap: "wrap" }}>
                          <textarea value={descPaste} onChange={(e) => setDescPaste(e.target.value)} rows={3}
                            placeholder="[Handmade brass diya, 4 inch, for puja and gifting…] [Pure copper lota with lid, 500 ml…] …"
                            style={{ ...S.inp, resize: "vertical", flex: "1 1 260px", minWidth: 220 }} />
                          <button onClick={applyDescriptions} disabled={!descPaste.trim()} style={btn("secondary", "sm")}>
                            <AutoAwesomeIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Fill descriptions for all {rowCount}
                          </button>
                        </div>
                        <div style={{ fontSize: 11, color: C.gray400, marginTop: 6 }}>
                          Same as titles: each description in square brackets, one after another, in the order of the rows below.
                          A description can have its own commas and full stops.
                        </div>
                        {descPaste.trim() && (() => {
                          const n = parseTitlesPaste(descPaste).length;
                          return (
                            <div style={{ fontSize: 11, color: n === rowCount ? C.gray400 : C.amber, marginTop: 4 }}>
                              {n} description{n === 1 ? "" : "s"} pasted
                              {n !== rowCount && ` — ${rowCount} row${rowCount === 1 ? "" : "s"} to fill, applied in order`}
                            </div>
                          );
                        })()}
                        {descRepeats > 0 && (
                          <div style={{ fontSize: 11, color: C.amber, marginTop: 4 }}>
                            {descRepeats} listing{descRepeats === 1 ? " repeats" : "s repeat"} another's description — each catalog reads better with its own.
                          </div>
                        )}
                      </div>
                    )}

                    {duplicatedFrom && (
                      <div style={{ marginBottom: 14, padding: "10px 13px", borderRadius: 10,
                        background: C.amberLight, border: `1px solid ${C.amberBorder}` }}>
                        {duplicatedFrom.fieldsOnly ? (
                          <>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: C.amber }}>
                              Fields copied from "{duplicatedFrom.filename}" — your {duplicatedFrom.photoCount} uploaded
                              photo{duplicatedFrom.photoCount === 1 ? "" : "s"} were kept.
                            </div>
                            <div style={{ fontSize: 11.5, color: C.gray600, marginTop: 5, lineHeight: 1.6 }}>
                              {duplicatedFrom.fieldCount} product detail{duplicatedFrom.fieldCount === 1 ? "" : "s"} replaced.
                              {duplicatedFrom.skipped > 0 && (
                                <> {duplicatedFrom.skipped} didn't match this template's fields and were left out.</>
                              )}
                              {" "}The SKU ids below are the ones from the sheet you uploaded — set them however
                              you like; one already in your catalogue is refused when you generate.
                            </div>
                          </>
                        ) : (
                          <>
                            <div style={{ fontSize: 12.5, fontWeight: 700, color: C.amber }}>
                              Copied from "{duplicatedFrom.filename}" — the SKU ids are the only thing that
                              can't be reused.
                            </div>
                            <div style={{ fontSize: 11.5, color: C.gray600, marginTop: 5, lineHeight: 1.6 }}>
                              Fields and photos both came across, because nothing was loaded at the time.
                              Each SKU below is a suggestion bumped from the original
                              {duplicatedFrom.skus.length > 0 && (
                                <>
                                  {" "}(
                                  <span style={{ fontFamily: "monospace" }}>
                                    {duplicatedFrom.skus.slice(0, 4).join(", ")}
                                    {duplicatedFrom.skus.length > 4 ? `, +${duplicatedFrom.skus.length - 4} more` : ""}
                                  </span>
                                  )
                                </>
                              )}
                              . Change them to whatever you actually want — a SKU already in your catalogue
                              is refused when you generate, so nothing can quietly overwrite an existing listing.
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    <div style={{ display: "flex", alignItems: "flex-end", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                      <div style={{ maxWidth: 260 }}>
                        <label style={S.label}>SKU / Style prefix</label>
                        <input value={prefix} onChange={(e) => setPrefix(e.target.value)}
                          placeholder="e.g. BRS" style={{ ...S.inp, fontFamily: "monospace" }} />
                      </div>
                      <button onClick={applyPrefix} disabled={!prefix.trim()} style={btn("secondary", "sm")}>
                        <AutoAwesomeIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Suggest SKU ids for all {rowCount}
                      </button>
                    </div>

                    {groupIdField && (
                      <div style={{ marginBottom: 14, padding: 12, borderRadius: 10,
                        background: C.gray50, border: `1px solid ${C.border}` }}>
                        <label style={S.label}>Listing type</label>
                        <div style={{ display: "flex", alignItems: "flex-end", gap: 8, flexWrap: "wrap" }}>
                          <div style={{ display: "inline-flex", background: C.white, borderRadius: 10, padding: 3,
                            border: `1px solid ${C.border}` }}>
                            {LISTING_TYPES.map((t) => (
                              <button key={t.id} onClick={() => setListingType(t.id)} title={t.hint}
                                style={{ border: "none", cursor: "pointer", fontFamily: "inherit",
                                  background: listingType === t.id ? C.orange : "transparent",
                                  color: listingType === t.id ? C.white : C.gray600,
                                  fontWeight: listingType === t.id ? 800 : 600, fontSize: 12.5,
                                  padding: "6px 13px", borderRadius: 8 }}>
                                {t.label}
                              </button>
                            ))}
                          </div>
                          <div style={{ maxWidth: 180 }}>
                            <label style={S.label}>Group ID base</label>
                            <input value={groupIdBase} onChange={(e) => setGroupIdBase(e.target.value)}
                              placeholder="Group" style={S.inp} />
                          </div>
                          <button onClick={applyGroupIds} style={btn("secondary", "sm")}>
                            <AutoAwesomeIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Apply group ids
                          </button>
                        </div>
                        <div style={{ fontSize: 11, color: C.gray400, marginTop: 8 }}>
                          {listingType === "unique"
                            ? `Unique Listing — every row gets its own group (${planGroupIds(Math.min(rowCount, 3), "unique", groupIdBase).join(", ")}${rowCount > 3 ? ", …" : ""}), so each becomes its own catalog.`
                            : `Variation Listing — every row shares one group (${planGroupIds(1, "variation", groupIdBase)[0]}), so Meesho treats them as variants of the same product.`}
                        </div>
                      </div>
                    )}

                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      {rows.map((row, i) => {
                        const rowImages = row.images || [];
                        const frontMissing = frontImageField?.required && !rowImages[0];
                        const hasEmptySlot = rowImages.some((u) => !u);
                        return (
                          <div key={i} style={{ border: `1px solid ${frontMissing ? C.redBorder : C.border}`, borderRadius: 10, padding: 12 }}>
                            <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", gap: 10, alignItems: isMobile ? "stretch" : "flex-end" }}>
                              <Tag variant="blue" fontSize={11}>Row {i + 1}</Tag>
                              {titleField && (
                                <div style={{ flex: 2, minWidth: 160 }}>
                                  <label style={S.label}>Title *</label>
                                  <input value={row.title} onChange={(e) => setRow(i, "title")(e.target.value)}
                                    style={S.inp} placeholder={`Unique product name for listing ${i + 1}`} />
                                </div>
                              )}
                              <div style={{ flex: 1, minWidth: 120 }}>
                                <label style={S.label}>SKU id *</label>
                                <input value={row.sku} onChange={(e) => setRow(i, "sku")(e.target.value)}
                                  style={{ ...S.inp, fontFamily: "monospace" }} />
                              </div>
                              <div style={{ flex: 1, minWidth: 120 }}>
                                <label style={S.label}>Style ID</label>
                                <input value={row.style} onChange={(e) => setRow(i, "style")(e.target.value)}
                                  style={{ ...S.inp, fontFamily: "monospace" }} placeholder="defaults to SKU id" />
                              </div>
                              {meeshoPriceField && (priceRange || row.overrides?.[meeshoPriceField.key] !== undefined) && (
                                <div style={{ width: 110 }}>
                                  <label style={S.label}>{meeshoPriceField.label}</label>
                                  <input value={row.overrides?.[meeshoPriceField.key] ?? ""} inputMode="decimal"
                                    onChange={(e) => setRowOverride(i, meeshoPriceField.key)(e.target.value)}
                                    placeholder={String(shared[meeshoPriceField.key] ?? "")} style={S.inp} />
                                </div>
                              )}
                              {groupIdField && (
                                <div style={{ flex: 1, minWidth: 120 }}>
                                  <label style={S.label}>Group ID</label>
                                  <input value={row.groupId} onChange={(e) => setRow(i, "groupId")(e.target.value)}
                                    style={{ ...S.inp, fontFamily: "monospace" }} placeholder="e.g. Group 1" />
                                </div>
                              )}
                            </div>

                            {descField && (
                              <div style={{ marginTop: 10 }}>
                                <label style={S.label}>{descField.label}{descField.required ? " *" : ""} — this listing's own</label>
                                <textarea value={rowDesc(row)} rows={2}
                                  onChange={(e) => setRowOverride(i, descField.key)(e.target.value)}
                                  placeholder={`Description for listing ${i + 1}`}
                                  style={{ ...S.inp, resize: "vertical", ...(descMissingRows.includes(i) ? { borderColor: C.red } : {}) }} />
                              </div>
                            )}

                            <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.border}` }}>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
                                <label style={{ ...S.label, marginBottom: 0 }}>Photos for this row — drag to reorder</label>
                                <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
                                  <button onClick={() => shuffleRowImages(i)} disabled={imageUrls.length < 2} style={btn("ghost", "sm")}>
                                    <ChangeCircleIcon style={{ fontSize: 15, verticalAlign: "-3px" }} />&nbsp;Shuffle
                                  </button>
                                  <button onClick={() => setAddPickerFor(addPickerFor === i ? null : i)}
                                    disabled={!hasEmptySlot} style={btn("ghost", "sm")}>
                                    + Add photo
                                  </button>
                                </div>
                              </div>
                              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                {rowImages.map((u, idx) => (
                                  <div key={idx} style={{ position: "relative" }}>
                                    <DraggableThumb url={u} index={idx} isMain={idx === 0}
                                      onDragStart={(from) => setImageDragging({ row: i, from })}
                                      onDrop={(to) => handleRowImageDrop(i, to)} />
                                    {u && (
                                      <button onClick={() => deleteRowImage(i, idx)} title="Remove this photo"
                                        style={{ position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: 9,
                                          background: C.red, color: C.white, border: `1.5px solid ${C.white}`, cursor: "pointer",
                                          fontSize: 11, fontWeight: 800, lineHeight: 1, padding: 0,
                                          display: "flex", alignItems: "center", justifyContent: "center" }}>
                                        ×
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                              {frontMissing && (
                                <div style={{ fontSize: 11, color: C.red, marginTop: 8, fontWeight: 600 }}>
                                  Missing: {frontImageField.label}
                                </div>
                              )}
                              {addPickerFor === i && (
                                <div style={{ marginTop: 10, padding: 10, borderRadius: 8,
                                  background: C.gray50, border: `1px solid ${C.border}` }}>
                                  <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
                                    <span style={{ fontSize: 11, color: C.gray500, fontWeight: 600 }}>
                                      Pick a photo to add to this row
                                    </span>
                                    <button onClick={() => setAddPickerFor(null)}
                                      style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: C.gray400, fontSize: 14 }}>
                                      ×
                                    </button>
                                  </div>
                                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                                    {imageUrls.map((u, pi) => (
                                      <img key={pi} src={u} alt="" onClick={() => addRowImage(i, u)}
                                        onError={(e) => { e.target.style.opacity = 0.15; }}
                                        style={{ width: 48, height: 48, objectFit: "cover", borderRadius: 6,
                                          border: `1px solid ${C.border}`, cursor: "pointer" }} />
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>

                            {sharedFields.length > 0 && (() => {
                              const overrideCount = Object.keys(row.overrides || {}).length;
                              const overrideErrs = rowOverrideErrors[i] || [];
                              const isOverrideOpen = expandedOverrides.has(i);
                              return (
                                <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.border}` }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                                    <button onClick={() => setExpandedOverrides((prev) => {
                                      const next = new Set(prev);
                                      next.has(i) ? next.delete(i) : next.add(i);
                                      return next;
                                    })} style={btn("secondary", "sm")}>
                                      {isOverrideOpen ? "Done editing" : `Edit this row's details${overrideCount ? ` (${overrideCount} overridden)` : ""}`}
                                    </button>
                                    {overrideCount > 0 && (
                                      <button onClick={() => resetRowOverrides(i)} style={btn("ghost", "sm")}>
                                        Reset to shared defaults
                                      </button>
                                    )}
                                  </div>
                                  {overrideErrs.length > 0 && (
                                    <div style={{ fontSize: 11, color: C.red, marginTop: 8, fontWeight: 600 }}>
                                      Missing/invalid: {overrideErrs.join(", ")}
                                    </div>
                                  )}
                                  {isOverrideOpen && (
                                    <div style={{ marginTop: 10 }}>
                                      <div style={{ fontSize: 11, color: C.gray400, marginBottom: 8 }}>
                                        Starts from the shared Product Details values above — change
                                        anything here to override it just for this row.
                                      </div>
                                      <FieldGrid>
                                        {sharedFields.map((f) => (
                                          <Field key={f.key} def={f}
                                            value={row.overrides?.[f.key] ?? shared[f.key]}
                                            onChange={setRowOverride(i, f.key)} />
                                        ))}
                                      </FieldGrid>
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </Section>
              </Step>

              {/* Sticky action bar. Generate used to sit at the bottom of a
                  very long scroll, so the one thing the page exists to do was
                  the hardest thing to reach — and whether it was even ready
                  took scrolling back up to work out. */}
              <div style={{
                position: "sticky", bottom: 0, zIndex: 5,
                background: C.white, border: `1px solid ${C.border}`,
                borderRadius: 12, padding: "11px 16px",
                boxShadow: "0 -2px 14px rgba(19,17,28,0.08)",
                display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", fontSize: 11.5 }}>
                  {[
                    { label: "photos", value: imageUrls.length, ok: imageUrls.length > 0 },
                    { label: "fields", value: `${fieldsFilled}/${countableFields.length}`, ok: missingRequired.length === 0 && invalidMoney.length === 0 },
                    { label: "SKU ids", value: `${skusSet}/${rowCount}`, ok: rowCount > 0 && skusSet === rowCount },
                    { label: "", value: parentChoiceReady(parentChoice) ? `parent ${parentChoiceLabel(parentChoice)}` : "no parent",
                      ok: parentChoiceReady(parentChoice) },
                  ].map((bit) => (
                    <span key={bit.label} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <span style={{
                        width: 7, height: 7, borderRadius: "50%",
                        background: bit.ok ? C.green : C.amber,
                      }} />
                      <strong style={{ color: C.gray700, fontWeight: 800 }}>{bit.value}</strong>
                      <span style={{ color: C.gray400 }}>{bit.label}</span>
                    </span>
                  ))}
                  {missingRequired.length > 0 && (
                    <span style={{ color: C.amber, fontWeight: 700 }}>
                      {missingRequired.length} required field{missingRequired.length === 1 ? "" : "s"} empty
                    </span>
                  )}
                </div>
                <div style={{ marginLeft: "auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button onClick={() => generate()} disabled={busy || rowCount === 0}
                    style={catalog && isSuperAdmin ? btn("secondary", "md") : btn("primary", "lg")}>
                    {busy
                      ? "Generating…"
                      : <><DownloadIcon style={{ fontSize: 17, verticalAlign: "-3px" }} />&nbsp;Generate &amp; download sheet</>}
                  </button>
                  {catalog && isSuperAdmin && (
                    <button onClick={() => generate({ toAll: true })} disabled={busy || rowCount === 0} style={btn("primary", "md")}>
                      <UploadFileIcon style={{ fontSize: 17, verticalAlign: "-3px" }} />&nbsp;Generate &amp; upload to all businesses
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </>
      )}
    </div>
    <BulkListingBatchesPanel
      isMobile={isMobile}
      refreshKey={batchesRefreshKey}
      onLoadToEdit={loadBatchToEdit}
      onDuplicate={duplicateBatch}
      platform={platform}
    />
    </div>
  );
}
