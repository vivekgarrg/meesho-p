import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Field, FieldGrid, FileDrop, Input, Modal, OptionCard, PageHeader, SectionTitle, Segmented, Select, Stack, StatusDot,
  Textarea,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { BulkListingBatchesPanel } from "./BulkListingBatchesPanel";
import { FlipkartFlow } from "./BulkListingFlipkart";
import {
  FoldStep, Message, NameDialog, PasteEach, Photo, TemplateFields, defaultDiscount, discountFits, emptyRow, isImageRole, isPerRowRole, nextSku, parseImageUrls, parseTitlesPaste, planGroupIds,
  planRowImages, randomPrices, shuffleArray, snapshotPriceMode, validateMoney,
} from "./bulkListingParts";
import { useSearchParams } from "react-router-dom";
import { SubmitToMeesho, allTargets, confirmListing, downloadFrom, saveBlob, sendSheet } from "../shared/MeeshoCatalog";
import { PlatformToggle } from "../shared/Platform";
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
 * Flipkart is a genuinely different flow (BulkListingFlipkart.jsx) —
 * Flipkart's template already has each row's SKU and
 * images filled in before it's ever uploaded here, attribute values can
 * differ row to row instead of being one shared form, and there's no image
 * shuffle at all — so it keeps its own state and UI rather than being
 * squeezed into this component's Meesho-shaped logic.
 */

const LISTING_TYPES = [
  { value: "unique", label: "Separate listings" },
  { value: "variation", label: "Variations of one" },
];

export function BulkListingTab() {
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
  const [busy, setBusy] = useState(null);         // "sheet" or "all", while one is made
  const [msg, setMsg] = useState(null);
  const [ask, setAsk] = useState(null);           // the name being asked for, to save the details
  const [editing, setEditing] = useState(null);   // the listing whose own details are open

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
      setMsg({ type: "error", text: `Couldn't try again: ${e.message}` });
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
        setMsg({ type: "error", text: "Couldn't open Meesho's sheet. Reload the page to try again." });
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
            text: "This sheet has no photos in its Image 1 (Front) column. Choose one with a photo in each row, or start from a blank template.",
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
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
      return null;
    } finally {
      setParsing(false);
    }
  };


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
      setMsg({ type: "error", text: "A Flipkart sheet can't be opened in the form yet. Download it instead." });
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
    setMsg({ type: "success", text: `${batch.filename} is open to edit.` });
  };

  const fetchBatchDetail = async (batch) => {
    try {
      const res = await fetch(`${API}/bulk-listing/batches/${batch.id}/`);
      const detail = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMsg({ type: "error", text: detail.error || "Couldn't open that sheet." });
        return null;
      }
      return detail;
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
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
      setMsg({ type: "error", text: "A Flipkart sheet can't be copied yet. Download it instead." });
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
        text: `Copied ${Object.keys(incoming).length} details from ${batch.filename}. Your photos and SKU ids were left as they are.`,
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
      text: `Copied the details and photos of ${batch.filename}. Check the ${loadedRows.length} SKU ${loadedRows.length === 1 ? "id" : "ids"} below, then generate.`,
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
      setMsg({ type: "info", text: `“${parent}” is already chosen as the parent SKU. Choose a template to start.` });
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
    if (!validateMoney(priceMin, cap) || !validateMoney(priceMax, cap)) return "Enter both prices, with at most 2 decimals.";
    if (Math.floor(hi) < Math.ceil(lo)) return "The highest price must be at least the lowest, in whole rupees.";
    const mrp = mrpField ? Number(shared[mrpField.key]) : NaN;
    if (Number.isFinite(mrp) && mrp > 0 && hi > mrp) return `The highest price is above the ${mrpField.label} of ₹${mrp}, which Meesho refuses.`;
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
      if (f.money_max != null && !validateMoney(v, f.money_max)) errs.push(`${f.label} (not a valid amount)`);
      else if (f.options?.length && !f.options.includes(value)) errs.push(`${f.label} (not one of the choices)`);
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
      setMsg({ type: "error", text: "Couldn't find those saved details. Choose the template again." });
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
      text: `Filled ${Object.keys(usable).length} details from ${src.name}.${skipped ? ` ${skipped} aren't in this template and were left out.` : ""}`,
    });
  };

  const savePreset = async (name) => {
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
      setMsg({ type: "error", text: "Fill in some details first." });
      return;
    }
    setSavingPreset(true);
    try {
      const res = await fetch(`${API}/bulk-listing/presets/`, {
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
      setMsg({ type: "error", text: `Fix ${invalidMoney.map((f) => f.label).join(", ")}: a positive number with at most 2 decimals.` });
      return;
    }
    if (frontImageField?.required && rows.some((r) => !(r.images && r.images[0]))) {
      setMsg({ type: "error", text: `Every listing needs a ${frontImageField.label}. The ones without it say so below.` });
      return;
    }
    if (descMissingRows.length) {
      setMsg({ type: "error", text: `Every listing needs its own ${descField.label}. Missing on ${descMissingRows.length === 1 ? "listing" : "listings"} ${descMissingRows.slice(0, 8).map((i) => i + 1).join(", ")}${descMissingRows.length > 8 ? "…" : ""}.` });
      return;
    }
    if (meeshoPriceField && !priceMode) {
      setMsg({ type: "error", text: `Choose how the ${meeshoPriceField.label} is set, in step 3.` });
      return;
    }
    if (priceMode === "random" && meeshoPriceField && !allRowsHave(meeshoPriceField.key)) {
      setMsg({ type: "error", text: `Enter the lowest and highest ${meeshoPriceField.label} and set the prices, in step 3.` });
      return;
    }
    if (discCheck.sharedRows.length) {
      setMsg({ type: "error", text: `${discField.label} (₹${discCheck.disc}) must be more than ₹0 and at most 30% of the ${meeshoPriceField.label} (₹${discCheck.price}). Lower it, or leave it empty for Meesho's default.` });
      return;
    }
    if (rowOverrideErrors.some((e) => e.length)) {
      setMsg({ type: "error", text: "Some listings' own details need fixing. Each says what." });
      return;
    }
    if (!parentChoiceReady(parentChoice)) {
      setOpenSteps((prev) => new Set([...prev, 4]));
      setMsg({
        type: "error",
        text: parentChoice.mode === "new"
          ? "Fill in the new parent SKU's name, price, tax and packaging, in step 4."
          : "Choose the parent SKU these listings belong to, or create one, in step 4.",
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

    setBusy(toAll ? "all" : "sheet");
    try {
      let targets = [];
      if (toAll) {
        // Asked before anything is made: generating adds these SKUs to the catalogue.
        let t;
        try {
          t = await allTargets();
        } catch (e) {
          setMsg({ type: "error", text: `Couldn't read the businesses: ${e.message}. Nothing was generated.` });
          return;
        }
        if (!t.ready.length) {
          setMsg({ type: "error", text: "No business is logged in to Meesho. Connect one under Business settings, Meesho setup. Nothing was generated." });
          return;
        }
        if (!(await confirmListing(t.ready, rows.length, catalog?.category_label, t.out))) return;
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
      if (sendError) setMsg({ type: "error", text: `The sheet was made and saved, but not sent to Meesho: ${sendError}. Send it with “Upload to all” at the top.` });
      else setMsg({
        type: "success",
        text: `${toAll ? `The sheet is going to ${targets.length} ${targets.length === 1 ? "business" : "businesses"} on Meesho. Follow it at the top.` : "Sheet downloaded. Upload it on Meesho."} ${rows.length} ${rows.length === 1 ? "SKU is" : "SKUs are"} linked to ${parentNew ? "the new parent " : ""}${parentId} and priced like it. The sheet is kept under Meesho sheets.`,
      });
      // The parent now exists either way — a second generation for the same
      // product should pick it, not try to create it again.
      if (parentId) setParentChoice({ ...emptyParentChoice(), picked: parentId });
    } catch {
      setMsg({ type: "error", text: "Couldn't reach the server. Check your connection." });
    } finally {
      setBusy(null);
    }
  };

  const rowCount = rows.length;
  const parentReady = parentChoiceReady(parentChoice);
  const several = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const savedDetails = presets.filter((p) => p.kind !== "batch");
  const pastSheets = presets.filter((p) => p.kind === "batch");
  const presetName = presets.find((p) => String(p.key ?? p.id) === String(presetId))?.name;
  const pasteTitles = titleField && <PasteEach what="title" value={titlesPaste} onChange={setTitlesPaste} onApply={applyTitles} listings={rowCount} ai example="[Red Cotton Kurti, Size M] [Blue Cotton Kurti, Pack of 2]" />;
  const pasteDescriptions = descField && (
    <PasteEach what="description" value={descPaste} onChange={setDescPaste} onApply={applyDescriptions} listings={rowCount} rows={3} example="[Handmade brass diya, 4 inch, for puja and gifting.] [Pure copper lota with lid, 500 ml.]"
      note={descRepeats > 0 ? `${several(descRepeats, "listing repeats", "listings repeat")} another's description. Each reads better with its own.` : undefined} />
  );

  const template = (
    <FoldStep n={1} title="Template" status={spec ? spec.category_label : "Not chosen yet"} done={!!spec} open={openSteps.has(1)} onToggle={() => toggleStep(1)}>
      {spec ? (
        <div className="ui-actions ui-actions--between">
          <span className="ui-small">
            {source?.type === "file" ? `From ${source.file.name}` : source?.type === "batch" ? "From a sheet made before" : "A template that comes with the app"}, with {spec.fields.length} details for each listing
            {mode === "prefilled" ? ` and ${several(prefilledImages.length, "photo")}` : ""}.
          </span>
          <Button size="sm" icon="refresh" onClick={resetFlow}>Change template</Button>
        </div>
      ) : (
        <Stack gap={16}>
          <div className="ui-options" role="radiogroup" aria-label="Start from">
            <OptionCard name="bulk-start" checked={mode === "new"} onChange={() => switchMode("new")} title="A blank template" hint="You paste links to your photos." />
            <OptionCard name="bulk-start" checked={mode === "prefilled"} onChange={() => switchMode("prefilled")} title="A sheet with photos in it" hint="A Meesho sheet that already has one photo in each row." />
          </div>
          <FileDrop accept=".xlsx" icon="doc" title="Drop the sheet here, or choose it" busy={parsing} busyText="Reading the sheet" onFiles={([file]) => parseSource({ type: "file", file })}
            hint={mode === "new" ? "The category template from Meesho's supplier panel, under Bulk upload." : "With a photo in each row's Image 1 (Front) column, as Meesho's image link generator leaves it."} />
          {mode === "new" && builtIns.length > 0 && (
            <div className="ui-actions"><span className="ui-small ui-muted">Or use one that comes with the app:</span>{builtIns.map((b) => <Button key={b.id} size="sm" disabled={parsing} onClick={() => parseSource({ type: "built_in", key: b.id })}>{b.label}</Button>)}</div>
          )}
        </Stack>
      )}
    </FoldStep>
  );

  const photos = spec && (
    <FoldStep n={2} title="Photos" status={imageUrls.length ? several(imageUrls.length, "photo") : "None yet"} done={imageUrls.length > 0} open={openSteps.has(2)} onToggle={() => toggleStep(2)}>
      <Stack gap={14}>
        {mode === "new" ? (
          <Field label="Links to your photos, one on each line"
            hint={`Each photo becomes one listing, with that photo first and others from this list after it.${imageSlotCount > 0 ? ` This category takes ${several(imageSlotCount, "photo")} a listing.` : ""}`}>
            <Textarea mono rows={5} value={imageText} onChange={(e) => setImageText(e.target.value)} placeholder={"https://…/photo1.jpg\nhttps://…/photo2.jpg"} />
          </Field>
        ) : <p className="ui-small ui-muted">Each photo becomes one listing, with that photo first and others from this sheet after it. They can be changed for each listing in step 4.</p>}
        {imageUrls.length > 0 && <div className="bl-photos">{imageUrls.map((u, i) => <Photo key={i} url={u} index={i} label={i + 1} />)}</div>}
      </Stack>
    </FoldStep>
  );

  const priceRangeForm = meeshoPriceField && priceMode === "random" && (
    <section>
      <SectionTitle small desc="In whole rupees, all different while the range allows. Each can be changed in step 4.">{`${meeshoPriceField.label} of each listing`}</SectionTitle>
      <div className="ui-actions" style={{ marginTop: 10, alignItems: "flex-end" }}>
        <Field label="Lowest" style={{ width: 120 }}><Input value={priceMin} onChange={(e) => setPriceMin(e.target.value)} inputMode="decimal" placeholder="199" /></Field>
        <Field label="Highest" style={{ width: 120 }}><Input value={priceMax} onChange={(e) => setPriceMax(e.target.value)} inputMode="decimal" placeholder="249" /></Field>
        <Button icon="sparkle" onClick={applyPriceRange} disabled={!rows.length || !!priceRangeError || !String(priceMin).trim() || !String(priceMax).trim()}>{priceRange ? "Set new prices" : "Set prices"}</Button>
      </div>
      {priceRangeError ? <p className="ui-small ui-bad" style={{ marginTop: 6 }}>{priceRangeError}</p>
        : priceRange ? <p className="ui-small ui-good" style={{ marginTop: 6 }}>Each listing has its own price from ₹{Math.ceil(priceRange.min)} to ₹{Math.floor(priceRange.max)}. Listings added later get one too.</p>
          : !rows.length && <p className="ui-small ui-muted" style={{ marginTop: 6 }}>Add the photos first.</p>}
      {discCheck.disc != null && String(priceMin).trim() && !discountFits(discCheck.disc, Number(priceMin)) && (
        <p className="ui-small ui-warn" style={{ marginTop: 6 }}>A return discount of ₹{discCheck.disc} is more than 30% of ₹{priceMin}, so listings priced that low get Meesho's own discount. Start at ₹{Math.ceil(discCheck.disc / 0.3)} to use ₹{discCheck.disc} on all of them.</p>
      )}
    </section>
  );

  const details = spec && (
    <FoldStep n={3} title="Product details" open={openSteps.has(3)} onToggle={() => toggleStep(3)}
      status={meeshoPriceField && !priceMode ? `Choose how the ${meeshoPriceField.label} is set` : countableFields.length ? `${fieldsFilled} of ${countableFields.length} filled${missingRequired.length ? `, ${missingRequired.length} still required` : ""}` : ""}
      done={countableFields.length > 0 && missingRequired.length === 0 && invalidMoney.length === 0 && (!meeshoPriceField || !!priceMode)}>
      {meeshoPriceField && (
        <section>
          <SectionTitle small desc={priceMode ? undefined : "Choose this first. The rest follows."}>{`How is the ${meeshoPriceField.label} set?`}</SectionTitle>
          <div className="ui-options" role="radiogroup" aria-label={`How is the ${meeshoPriceField.label} set?`} style={{ marginTop: 10 }}>
            <OptionCard name="bulk-price" checked={priceMode === "random"} onChange={() => setPriceMode("random")} title="A different price for each" hint="Picked from a range you give." />
            <OptionCard name="bulk-price" checked={priceMode === "fixed"} onChange={() => { clearPriceRange(); setPriceMode("fixed"); }} title="One price for all" hint="Entered once below." />
          </div>
        </section>
      )}
      {(priceMode || !meeshoPriceField) && (
        <>
          <section>
            <SectionTitle small actions={<Button size="sm" icon="save" loading={savingPreset} onClick={() => setAsk({ title: "Save these details", desc: `To fill in another product of ${spec.category_label} later.`, onSave: savePreset })}>Save these details</Button>}>Fill from an earlier product</SectionTitle>
            <Stack gap={8} style={{ marginTop: 10 }}>
              {presets.length > 0 && (
                <Select aria-label="Fill from" value={presetId} onChange={(e) => loadPreset(e.target.value)} style={{ maxWidth: 420 }}>
                  <option value="">Choose saved details or an earlier sheet</option>
                  {savedDetails.length > 0 && <optgroup label="Saved details">{savedDetails.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.field_count} details)</option>)}</optgroup>}
                  {pastSheets.length > 0 && (
                    <optgroup label="Earlier sheets">
                      {pastSheets.map((p) => <option key={p.key} value={p.key}>{p.name} ({p.field_count} details{p.created_at ? `, ${new Date(p.created_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""})</option>)}
                    </optgroup>
                  )}
                </Select>
              )}
              {(presets.length === 0 || sourcesOther > 0) && (
                <p className="ui-small ui-muted">
                  {presets.length === 0 && `Nothing saved for ${spec.category_label} yet. Every sheet you generate can be used here next time. `}
                  {sourcesOther > 0 && `${sourcesOther} from other categories ${sourcesOther === 1 ? "isn't" : "aren't"} listed, since their details don't fit this template.`}
                </p>
              )}
              {hiddenByPreset.length > 0 && <Alert tone="good" actions={<Button size="sm" onClick={() => setCoveredKeys(new Set())}>Show them</Button>}>{several(hiddenByPreset.length, "detail")} filled from {presetName} and hidden below.</Alert>}
            </Stack>
          </section>
          <section>
            <SectionTitle small desc="The same for every listing. Any of them can be changed for one listing in step 4.">Details</SectionTitle>
            <Stack gap={12} style={{ marginTop: 10 }}>
              <TemplateFields fields={visibleFields} valueOf={(f) => shared[f.key]} onChange={(f) => setField(f.key)} />
              {discCheck.sharedRows.length > 0 && <Alert tone="bad">{discField.label} of ₹{discCheck.disc} is more than 30% of the {meeshoPriceField.label} of ₹{discCheck.price}. Meesho allows at most ₹{Math.floor(discCheck.price * 0.3 * 100) / 100}.</Alert>}
              {discCheck.adjusted.length > 0 && <Alert tone="warn">₹{discCheck.disc} is more than 30% of the price of {discCheck.adjusted.length === 1 ? "listing" : "listings"} {rowList(discCheck.adjusted)}, so Meesho's own discount is used there.</Alert>}
              {discField && !shared[discField.key] && <p className="ui-small ui-muted">Leave {discField.label} empty for Meesho's default, 30% of the price and at most ₹20{priceMode !== "random" && discPlaceholder ? `: here ₹${discPlaceholder}` : ""}.</p>}
            </Stack>
          </section>
          {priceRangeForm}
          {importerFields.length > 0 && (
            <section>
              <SectionTitle small desc={needsImporter ? undefined : `Not needed, since ${countryField ? countryField.label : "the country of origin"} is India.`}>Importer</SectionTitle>
              {needsImporter && <div style={{ marginTop: 10 }}><TemplateFields fields={importerFields} valueOf={(f) => shared[f.key]} onChange={(f) => setField(f.key)} /></div>}
            </section>
          )}
        </>
      )}
    </FoldStep>
  );

  const copied = duplicatedFrom && (duplicatedFrom.fieldsOnly ? (
    <Alert tone="info" title={`Details copied from ${duplicatedFrom.filename}`}>
      {several(duplicatedFrom.fieldCount, "detail")} replaced, and your {several(duplicatedFrom.photoCount, "photo")} kept.{duplicatedFrom.skipped > 0 ? ` ${duplicatedFrom.skipped} aren't in this template and were left out.` : ""} The SKU ids are the ones in your own sheet.
    </Alert>
  ) : (
    <Alert tone="info" title={`Copied from ${duplicatedFrom.filename}. Check the SKU ids.`}>
      A SKU id can be used only once, so each below is the next one after the original{duplicatedFrom.skus.length > 0 ? ` (${duplicatedFrom.skus.slice(0, 4).join(", ")}${duplicatedFrom.skus.length > 4 ? ` and ${duplicatedFrom.skus.length - 4} more` : ""})` : ""}. Change them to what you want.
    </Alert>
  ));

  const listing = (row, i) => {
    const imgs = row.images || [];
    const frontMissing = frontImageField?.required && !imgs[0];
    const own = Object.keys(row.overrides || {}).length;
    const errs = rowOverrideErrors[i] || [];
    return (
      <div key={i} className="bl-row">
        <div className="bl-row__head">
          <h4>Listing {i + 1}</h4>
          {sharedFields.length > 0 && <div className="ui-actions"><Button size="sm" icon="edit" onClick={() => setEditing(i)}>{own ? `Own details (${own})` : "Change its details"}</Button></div>}
        </div>
        <FieldGrid min={150}>
          {titleField && <Field label="Title" required style={{ gridColumn: "1 / -1" }}><Input value={row.title} onChange={(e) => setRow(i, "title")(e.target.value)} /></Field>}
          <Field label="SKU id" required><Input mono value={row.sku} onChange={(e) => setRow(i, "sku")(e.target.value)} /></Field>
          <Field label="Style id"><Input mono value={row.style} onChange={(e) => setRow(i, "style")(e.target.value)} placeholder="Same as the SKU id" /></Field>
          {meeshoPriceField && (priceRange || row.overrides?.[meeshoPriceField.key] !== undefined) && (
            <Field label={meeshoPriceField.label}><Input value={row.overrides?.[meeshoPriceField.key] ?? ""} inputMode="decimal" onChange={(e) => setRowOverride(i, meeshoPriceField.key)(e.target.value)} placeholder={String(shared[meeshoPriceField.key] ?? "")} /></Field>
          )}
          {groupIdField && <Field label="Group id"><Input mono value={row.groupId} onChange={(e) => setRow(i, "groupId")(e.target.value)} placeholder="Group 1" /></Field>}
          {descField && <Field label={descField.label} required={descField.required} style={{ gridColumn: "1 / -1" }}><Textarea rows={2} value={rowDesc(row)} invalid={descMissingRows.includes(i)} onChange={(e) => setRowOverride(i, descField.key)(e.target.value)} /></Field>}
        </FieldGrid>
        <div>
          <SectionTitle small desc="Drag to change the order. The first is the main photo." actions={(
            <>
              <Button size="sm" icon="refresh" onClick={() => shuffleRowImages(i)} disabled={imageUrls.length < 2}>Shuffle</Button>
              <Button size="sm" icon="add" onClick={() => setAddPickerFor(i)} disabled={!imgs.some((u) => !u)}>Add photo</Button>
            </>
          )}>Photos</SectionTitle>
          <div className="bl-photos" style={{ marginTop: 10 }}>
            {imgs.map((u, k) => <Photo key={k} url={u} index={k} onRemove={() => deleteRowImage(i, k)} drag={{ start: (from) => setImageDragging({ row: i, from }), drop: (to) => handleRowImageDrop(i, to) }} />)}
          </div>
        </div>
        {(frontMissing || errs.length > 0) && <p className="ui-small ui-bad">Still needed: {[frontMissing && frontImageField.label, ...errs].filter(Boolean).join(", ")}</p>}
      </div>
    );
  };

  const listings = spec && (
    <FoldStep n={4} title="Listings" open={openSteps.has(4)} onToggle={() => toggleStep(4)}
      status={rowCount ? [`${skusSet} of ${rowCount} SKU ids set`, rowProblemCount && `${rowProblemCount} to fix`, parentReady ? `under ${parentChoiceLabel(parentChoice)}` : "parent SKU not chosen"].filter(Boolean).join(", ") : "Waiting for the photos"}
      done={rowCount > 0 && skusSet === rowCount && rowProblemCount === 0 && parentReady}>
      <section>
        <SectionTitle small desc="Every SKU below is linked to it, and priced like it.">Parent SKU</SectionTitle>
        <div style={{ marginTop: 10 }}>
          <ParentPicker value={parentChoice} autoFocus={false} onChange={(next) => setParentChoice(
            // Switching to "Create new" with nothing typed yet: offer a name built from the SKU prefix or the first title.
            next.mode === "new" && !next.newId ? { ...next, newId: suggestParentId(prefix || rows[0]?.title || "") } : next)} />
        </div>
      </section>
      {rowCount === 0 ? <p className="ui-small ui-muted">{mode === "new" ? "Paste the links to your photos in step 2 to make the listings." : "There are no photos to make listings from."}</p> : (
        <>
          <section>
            <SectionTitle small>Fill all {rowCount} at once</SectionTitle>
            <Stack gap={18} style={{ marginTop: 10 }}>
              {copied}
              {pasteTitles}
              {pasteDescriptions}
              <div className="ui-actions" style={{ alignItems: "flex-end" }}>
                <Field label="SKU ids starting with" style={{ width: 200 }}><Input mono value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="BRS" /></Field>
                <Button icon="sparkle" onClick={applyPrefix} disabled={!prefix.trim()}>Fill SKU ids</Button>
              </div>
              {groupIdField && (
                <div>
                  <div className="ui-actions" style={{ alignItems: "flex-end" }}>
                    <div className="ui-field"><span className="ui-field__label">On Meesho they are</span><Segmented label="On Meesho they are" value={listingType} onChange={setListingType} options={LISTING_TYPES} /></div>
                    <Field label="Group id starting with" style={{ width: 170 }}><Input value={groupIdBase} onChange={(e) => setGroupIdBase(e.target.value)} placeholder="Group" /></Field>
                    <Button icon="sparkle" onClick={applyGroupIds}>Fill group ids</Button>
                  </div>
                  <p className="ui-small ui-muted" style={{ marginTop: 6 }}>
                    {listingType === "unique" ? `Each gets its own group (${planGroupIds(Math.min(rowCount, 3), "unique", groupIdBase).join(", ")}${rowCount > 3 ? " and so on" : ""}), so each is its own catalog.` : `All share one group (${planGroupIds(1, "variation", groupIdBase)[0]}), so Meesho shows them as variations of one product.`}
                  </p>
                </div>
              )}
            </Stack>
          </section>
          <section>{rows.map(listing)}</section>
        </>
      )}
    </FoldStep>
  );

  const facts = [
    [imageUrls.length > 0, several(imageUrls.length, "photo")],
    [missingRequired.length === 0 && invalidMoney.length === 0, missingRequired.length ? `${missingRequired.length} required ${missingRequired.length === 1 ? "detail" : "details"} missing` : `${fieldsFilled} of ${countableFields.length} details`],
    [rowCount > 0 && skusSet === rowCount, `${skusSet} of ${rowCount} SKU ids`],
    [parentReady, parentReady ? `Under ${parentChoiceLabel(parentChoice)}` : "No parent SKU"],
  ];

  const catalogStatus = catalog && (
    <Alert tone={catalog.status === "FAILED" ? "bad" : catalog.status === "READY" ? "good" : "info"} title={`Meesho catalog upload in ${catalog.category_label || `category ${catalog.sscat_id}`}`}
      actions={catalog.status === "FAILED" ? <Button size="sm" onClick={retryCatalog} loading={catalogRetrying}>Try again</Button>
        : catalog.status === "READY" && <Button size="sm" icon="download" onClick={() => downloadFrom(`/meesho-catalog/${catalog.id}/sheet/`, "meesho-sheet.xlsx").catch((e) => setMsg({ type: "error", text: e.message }))}>Download Meesho's sheet</Button>}>
      {catalog.status === "READY" ? `Meesho's sheet with your ${several(catalog.photos, "photo")} is open below, made on ${catalog.account}'s account. Fill in the details and generate.` : catalog.message || "Working on it."}
      {catalog.status === "PREFILLING" && catalog.photos > 0 && catalog.uploaded < catalog.photos && ` ${Math.round((100 * catalog.uploaded) / catalog.photos)}% of the photos sent.`}
    </Alert>
  );

  const sharedNow = editing != null ? rows[editing] : null;
  return (
    <Stack>
      <PageHeader title="Bulk listing" desc={platform === "flipkart" ? "Fill in a Flipkart sheet here and download it ready to upload." : "Fill in one product, add photos, and get a sheet with one listing for each photo."} actions={<PlatformToggle platform={platform} onChange={switchPlatform} />} />
      {catalogStatus}
      {generatedBatch && catalog && <SubmitToMeesho batchId={generatedBatch.id} sscatId={catalog.sscat_id} categoryLabel={catalog.category_label} listings={generatedBatch.listings} canSubmit={isSuperAdmin} />}

      <div className="bl">
        {platform === "flipkart" ? <FlipkartFlow /> : (
          <Stack>
            {!spec && <Message msg={msg} onClose={() => setMsg(null)} />}
            {template}
            {spec && (
              <>
                {photos}
                {details}
                {listings}
                <div className="bl-bar">
                  <Message msg={msg} onClose={() => setMsg(null)} />
                  <div className="bl-bar__line">
                    <span className="bl-bar__facts">{facts.map(([ok, text]) => <StatusDot key={text} tone={ok ? "good" : "warn"}>{text}</StatusDot>)}</span>
                    <div className="ui-actions">
                      <Button variant={catalog && isSuperAdmin ? "secondary" : "primary"} icon="download" onClick={() => generate()} disabled={!!busy || rowCount === 0} loading={busy === "sheet"}>Generate and download sheet</Button>
                      {catalog && isSuperAdmin && <Button variant="primary" icon="upload" onClick={() => generate({ toAll: true })} disabled={!!busy || rowCount === 0} loading={busy === "all"}>Generate and upload to all businesses</Button>}
                    </div>
                  </div>
                </div>
              </>
            )}
          </Stack>
        )}
        <BulkListingBatchesPanel refreshKey={batchesRefreshKey} onLoadToEdit={loadBatchToEdit} onDuplicate={duplicateBatch} platform={platform} />
      </div>

      <NameDialog ask={ask} onClose={() => setAsk(null)} />
      <Modal open={!!sharedNow} size="lg" onClose={() => setEditing(null)} title={`Details of listing ${editing + 1}`} desc="Starts from the details in step 3. What you change here is changed for this listing only."
        footer={<>{Object.keys(sharedNow?.overrides || {}).length > 0 && <Button onClick={() => resetRowOverrides(editing)}>Use the shared details</Button>}<Button variant="primary" onClick={() => setEditing(null)}>Done</Button></>}>
        {sharedNow && (
          <Stack gap={14}>
            {(rowOverrideErrors[editing] || []).length > 0 && <Alert tone="bad">Still needed: {rowOverrideErrors[editing].join(", ")}</Alert>}
            <TemplateFields fields={sharedFields} valueOf={(f) => sharedNow.overrides?.[f.key] ?? shared[f.key]} onChange={(f) => setRowOverride(editing, f.key)} />
          </Stack>
        )}
      </Modal>
      <Modal open={addPickerFor != null} onClose={() => setAddPickerFor(null)} title={`Add a photo to listing ${addPickerFor + 1}`}>
        <div className="bl-pick">{imageUrls.map((u, k) => <button key={k} type="button" aria-label={`Photo ${k + 1}`} onClick={() => addRowImage(addPickerFor, u)}><Photo url={u} index={k} label={k + 1} /></button>)}</div>
      </Modal>
    </Stack>
  );
}
