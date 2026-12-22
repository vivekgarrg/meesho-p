import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Alert, Badge, Button, Card, Checkbox, Code, Columns, Field, FieldGrid, Grid, Icon, Input, Loading, Meter, PageHeader, Select, Stack,
  StatusDot, Textarea, toast,
} from "../../ui";
import { API } from "../../lib/apiBase";
import { useSearchParams } from "react-router-dom";
import { Parcel, fmtTime } from "../shared/ScanDesk";
import { readCodes } from "../../lib/readCodes";

/*
 * Raise Return Claim — a Meesho return claim (Support → Returns → e.g. "Items
 * missing") raised from the portal, on the return's own business's account.
 *
 *   1. Photograph the reverse waybill: its AWB is read off the photo and finds
 *      the return — the business, sub-order, product — every field filled in,
 *      each one still editable.
 *   2. Photograph the packet's barcode (its id is read off it), and the product.
 *   3. Add the unpacking video: it is compressed under Meesho's 22 MB cap here,
 *      in the browser, before it's sent.
 *   4. Choose what the claim is for and describe it; Meesho checks each field as
 *      it's filled, as its own form does. Raise it — the ticket comes back here.
 *
 * Photos and the video start going to the server as soon as they're picked (in
 * small pieces) and keep going while the next return is filled in. "Raise
 * claim" only queues it: the background worker compresses a big video, sends
 * every file and the return's POD to Meesho, and raises the ticket — retrying
 * if Meesho is busy, and saying so (here, and on Telegram) if it fails.
 */

const REMEMBER = "meesho-return-claim";
const remembered = () => { try { return JSON.parse(localStorage.getItem(REMEMBER) || "{}"); } catch { return {}; } };
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

// The form's fields this page fills itself; any other field the claim type asks for is shown as Meesho describes it.
const SLOTS = {
  waybill: { key: "product_reverse_way_bill_link", label: "Reverse waybill", hint: "The return label. Its AWB is read off the photo", accept: "image/*" },
  packet: { key: "barcode_image_link", label: "Packet barcode", hint: "The packet's barcode. Its id is read off the photo", accept: "image/*" },
  product: { key: "product_image_link", label: "Product received", hint: "What came back in the packet", accept: "image/*" },
  video: { key: "product_openingvideo_link", label: "Unpacking video", hint: "Any size. Over 24 MB it's compressed first", accept: "video/*" },
};
const SLOT_BY_KEY = Object.fromEntries(Object.entries(SLOTS).map(([slot, s]) => [s.key, slot]));
const AUTO_KEYS = new Set(["sub_order_number", "awb_number", "barcode_id", "ticket_desc", "callback_number", ...Object.keys(SLOT_BY_KEY)]);
const FILE_TYPES = ["img_file", "action_img_file", "video_file", "file"];

async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(`${API}/return-claim/${path}`, opts);
  } catch {
    return { ok: false, status: 0, data: { error: navigator.onLine === false
      ? "This phone is offline. Reconnect and try again."
      : "The connection dropped before the server answered. Try again." } };
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.error && !data.detail) {
    data.error = res.status === 413 ? "The server refused a file that big."
      : res.status === 524 || res.status === 504 ? "The server took too long to answer. Try again."
        : `The server answered HTTP ${res.status}. Try again.`;
  }
  return { ok: res.ok, status: res.status, data: { ...data, error: data.error || data.detail } };
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// ── Uploads that carry on in the background ─────────────────────────────────
// Each file goes to the server in small pieces (each retried on its own) and
// keeps going after the claim is queued and the form is cleared for the next
// return; the claim's worker picks the files up once they're all there.
const uploads = new Map();                 // upload id → {id, name, size, progress, state: "sending" | "done" | "error", error}
const watchers = new Set();
const told = () => watchers.forEach((f) => f());
const pendingUploads = () => [...uploads.values()].filter((u) => u.state === "sending");
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (pendingUploads().length) { e.preventDefault(); e.returnValue = ""; }
  });
}
function useUploads() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); watchers.add(f); return () => { watchers.delete(f); }; }, []);
  return uploads;
}

/** Start sending a file. Resolves with its upload id once the server has said yes; the pieces follow in the background. */
async function beginUpload(business, file) {
  const start = await postJson("upload/start/", { business_id: business, name: file.name, size: file.size,
    content_type: file.type || "application/octet-stream" });
  if (!start.ok) throw new Error(start.data.error || "Couldn't start sending the file.");
  const { upload_id: id, chunk_size: size } = start.data;
  const u = { id, name: file.name, size: file.size, progress: 0, state: "sending", error: null };
  uploads.set(id, u);
  told();
  (async () => {
    const parts = Math.max(1, Math.ceil(file.size / size));
    try {
      for (let i = 0; i < parts; i++) {
        let r;
        for (let attempt = 0; attempt < 6; attempt++) {
          const fd = new FormData();
          fd.append("index", String(i));
          fd.append("file", file.slice(i * size, (i + 1) * size), "blob");
          // eslint-disable-next-line no-await-in-loop
          r = await api(`upload/${id}/chunk/`, { method: "POST", body: fd });
          if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429)) break;
          // eslint-disable-next-line no-await-in-loop
          await sleep(Math.min(30000, 1000 * 2 ** attempt));
        }
        if (!r.ok) throw new Error(r.data.error || "Part of the file didn't get through.");
        u.progress = (i + 1) / parts;
        told();
      }
      let fin;
      for (let attempt = 0; attempt < 5; attempt++) {
        // eslint-disable-next-line no-await-in-loop
        fin = await postJson(`upload/${id}/finish/`, { parts, send: false });
        if (fin.ok || fin.status === 400) break;
        // eslint-disable-next-line no-await-in-loop
        await sleep(2000 * (attempt + 1));
      }
      if (!fin.ok) throw new Error(fin.data.error || "Couldn't finish sending the file.");
      u.state = "done";
    } catch (e) {
      u.state = "error";
      u.error = e.message;
    }
    told();
  })();
  return id;
}

const postJson = (path, body) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** A field, with what Meesho says about it as it's filled. */
function Checked({ check, hint, children, ...field }) {
  const said = check?.busy ? "Checking with Meesho…" : check?.ok ? <StatusDot tone="good">Meesho accepts it</StatusDot> : null;
  return (
    <Field {...field} hint={said || hint} error={check && !check.busy && !check.ok ? check.message || "Meesho didn't accept it" : undefined}>{children}</Field>
  );
}

/** One photo / the video: pick or take it, see it, and where its upload stands. */
function Slot({ slot, state, onPick, onRetry, up }) {
  const s = SLOTS[slot];
  const input = useRef(null);
  const st = state || {};
  const failed = st.status === "error" || up?.state === "error";
  return (
    <div className={`ui-slot${failed ? " is-bad" : ""}`}>
      <button type="button" className={`ui-slot__pick${st.file ? " has-file" : ""}`} onClick={() => input.current?.click()} aria-label={`${st.file ? "Change" : "Add"} ${s.label}`}>
        {st.preview && slot !== "video" ? <img src={st.preview} alt="" /> : <Icon name={slot === "video" ? "video" : "camera"} size={26} />}
      </button>
      <div className="ui-slot__text">
        <b>{s.label}</b>
        <span>{st.file ? `${st.file.name}, ${mb(st.file.size)}` : s.hint}</span>
        {st.stage && <span>{st.stage}</span>}
        {up?.state === "sending" && <><span>Sending, {Math.round(up.progress * 100)}%. You can fill in the rest.</span><Meter value={up.progress * 100} label={`Sending ${s.label}`} style={{ alignSelf: "stretch" }} /></>}
        {up?.state === "done" && <StatusDot tone="good">Sent. It goes to Meesho with the claim</StatusDot>}
        {failed && <><span className="ui-field__error" role="alert">{st.error || up?.error}</span><Button size="sm" icon="refresh" onClick={onRetry}>Try again</Button></>}
      </div>
      <input ref={input} type="file" accept={s.accept} capture={slot === "video" ? undefined : "environment"} hidden
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) onPick(f); }} />
    </div>
  );
}

const CLAIM_STATE = { OK: ["good", (c) => (c.ticket ? `Ticket ${c.ticket}` : "Raised")], FAILED: ["bad", () => "Failed"], QUEUED: ["info", () => "Queued"], WORKING: ["info", () => "Raising"],
  RETRYING: ["warn", (c) => `Retrying, try ${c.attempts + 1}`], SENDING: ["info", () => "Sending"] };

export function ReturnClaimTab() {
  const live = useUploads();
  const [params] = useSearchParams();
  const mem = remembered();

  const [code, setCode] = useState(params.get("code") || "");
  const [ret, setRet] = useState(null);
  const [finding, setFinding] = useState(false);
  const [findMsg, setFindMsg] = useState(null);
  const [info, setInfo] = useState({ sub_order_number: "", awb_number: "" });
  const [packet, setPacket] = useState("");
  const [slots, setSlots] = useState({});
  const [opts, setOpts] = useState(null);
  const [optsErr, setOptsErr] = useState(null);
  const [sub, setSub] = useState("");
  const [fields, setFields] = useState(null);
  const [values, setValues] = useState({});
  const [labels, setLabels] = useState({});
  const [desc, setDesc] = useState("");
  const [checks, setChecks] = useState({});
  const [contact, setContact] = useState({ email: mem.email || "", callback: mem.callback || "" });
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [claims, setClaims] = useState([]);
  const [extraFiles, setExtraFiles] = useState({});      // {field key: [upload ids]} — further photos a claim type asks for
  const [queuedNote, setQueuedNote] = useState(null);
  const [force, setForce] = useState({ on: false, reason: "" });   // raise although a claim already exists
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const business = ret?.business_id;

  const loadClaims = useCallback(() => { api("").then((r) => r.ok && setClaims(r.data.claims || [])); }, []);
  useEffect(() => { loadClaims(); }, [loadClaims]);
  const inFlight = claims.some((c) => ["QUEUED", "WORKING", "RETRYING", "SENDING"].includes(c.status));
  useEffect(() => {
    if (!inFlight) return undefined;
    const t = setInterval(loadClaims, 8000);
    return () => clearInterval(t);
  }, [inFlight, loadClaims]);
  const retry = async (c) => {
    const r = await postJson(`${c.id}/retry/`, {});
    if (!r.ok) toast(r.data.error || "Couldn't queue it again.", "bad");
    loadClaims();
  };

  const setSlot = (slot, patch) => setSlots((s) => ({ ...s, [slot]: { ...(s[slot] || {}), ...patch } }));

  // ── The return ──────────────────────────────────────────────────────────
  const find = useCallback(async (codes) => {
    const list = (Array.isArray(codes) ? codes : [codes]).map((c) => String(c || "").trim()).filter(Boolean);
    if (!list.length) return;
    setFinding(true); setFindMsg(null);
    const r = await api(`lookup/?${list.map((c) => `code=${encodeURIComponent(c)}`).join("&")}`);
    setFinding(false);
    if (!r.ok) {
      setFindMsg({ ok: false, text: r.data.error || r.data.detail
        || `The search didn't answer (HTTP ${r.status || "—"}). Reload the page; if it stays, the server may still be updating.` });
      return;
    }
    const x = r.data.return;
    setRet(x);
    setCode(x.awb || r.data.matched_code);
    setInfo({ sub_order_number: x.sub_order_no || "", awb_number: x.awb || r.data.matched_code });
    setPacket((p) => p || x.packet_id || "");
    if (x.damaged && x.damage_note) setDesc((d) => d || `Packet received damaged / tampered: ${x.damage_note}`);
    setFindMsg({ ok: true, text: `Found: ${x.business_name}'s return.` });
  }, []);
  useEffect(() => { if (params.get("code")) find(params.get("code")); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // The business's claim types, once the return (and so the business) is known.
  useEffect(() => {
    if (!business) return;
    setOpts(null); setOptsErr(null);
    api(`options/?business_id=${business}`).then((r) => (r.ok ? setOpts(r.data) : setOptsErr(r.data.error || "Couldn't read Meesho's claim types.")));
  }, [business]);
  useEffect(() => {
    if (!business || !sub) { setFields(null); return; }
    setFields(null);
    api(`options/?business_id=${business}&sub=${encodeURIComponent(sub)}`).then((r) => {
      if (!r.ok) { setOptsErr(r.data.error || "Couldn't read the claim form."); return; }
      setFields(r.data.fields);
      // Nothing is pre-chosen — except a packet Return Scan already flagged damaged, which starts as tampered.
      const tampered = r.data.fields.find((f) => f.key === "packet_state")?.options?.find((o) => /tamper/i.test(o.value));
      if (ret?.damaged && tampered) {
        setValues((v) => ({ packet_state: tampered.value, ...v }));
        setLabels((l) => ({ packet_state: tampered.label, ...l }));
      }
    });
  }, [business, sub]);

  // ── Photos and the video ────────────────────────────────────────────────
  // Each starts going to the server as soon as the business is known; the claim's worker sends it on to Meesho.
  const upload = useCallback(async (slot, file) => {
    setSlot(slot, { status: "uploading", error: null, uploadId: null });
    try {
      const id = await beginUpload(business, file);
      setSlot(slot, { uploadId: id });
    } catch (e) {
      setSlot(slot, { status: "error", error: e.message });
    }
  }, [business]);

  useEffect(() => {
    if (!business) return;
    Object.entries(slots).forEach(([slot, st]) => { if (st.status === "ready" && st.ready) upload(slot, st.ready); });
  }, [business, slots, upload]);

  const pick = async (slot, file) => {
    const preview = slot === "video" ? null : URL.createObjectURL(file);
    setSlot(slot, { file, preview, error: null, ready: null, uploadId: null, status: slot === "video" ? "ready" : "reading", stage: null });
    if (slot === "video") {
      setSlot("video", { ready: file, stage: file.size > 22 * 1048576 ? "Compressed on the server, in the background" : null });
      return;
    }
    if (slot === "waybill" || slot === "packet") {
      const codes = await readCodes(file, { text: slot === "waybill", onStage: (t) => setSlot(slot, { stage: t }) }).catch(() => []);
      if (slot === "waybill") {
        if (codes.length) await find(codes);
        else setFindMsg({ ok: false, text: "Couldn't read the AWB off the photo. Type it below." });
      } else {
        const awb = (info.awb_number || code || "").toUpperCase();
        const id = codes.find((c) => c !== awb && c !== info.sub_order_number);
        if (id) setPacket(id);
      }
      setSlot(slot, { stage: codes.length ? `Read: ${codes.slice(0, 2).join(", ")}` : "Nothing readable. Type it below" });
    }
    setSlot(slot, { ready: file, status: "ready" });
  };

  // ── Meesho's checks, as its form makes them ─────────────────────────────
  const check = useCallback(async (key, keys, vals) => {
    if (!business || !sub) return;
    setChecks((c) => ({ ...c, [key]: { busy: true } }));
    const r = await postJson("validate/", { business_id: business, sub_category_id: sub, values: vals, keys });
    setChecks((c) => ({ ...c, [key]: r.ok ? r.data : { ok: false, message: r.data.error } }));
  }, [business, sub]);
  useEffect(() => {
    if (!fields || !info.sub_order_number) return undefined;
    const t = setTimeout(() => check("sub_order_number", ["sub_order_number"], { sub_order_number: info.sub_order_number }), 400);
    return () => clearTimeout(t);
  }, [fields, info.sub_order_number, check]);
  useEffect(() => {
    if (!fields || !info.awb_number || !info.sub_order_number) return undefined;
    const t = setTimeout(() => check("awb_number", ["sub_order_number", "awb_number"], info), 600);
    return () => clearTimeout(t);
  }, [fields, info, check]);
  useEffect(() => {
    if (!fields || !packet) return undefined;
    const t = setTimeout(() => check("barcode_id", ["barcode_id"], { barcode_id: packet }), 600);
    return () => clearTimeout(t);
  }, [fields, packet, check]);

  // ── Raising it ──────────────────────────────────────────────────────────
  const allValues = () => {
    const v = { ...values, ...info, barcode_id: packet, ticket_desc: desc, callback_number: contact.callback.replace(/\D/g, "").slice(-10) };
    Object.keys(SLOT_BY_KEY).forEach((k) => { delete v[k]; });
    if (Array.isArray(v.attachments) && !v.attachments.length) delete v.attachments;
    return v;
  };
  const filesOf = () => {
    const f = {};
    Object.entries(SLOTS).forEach(([slot, sd]) => { if (slots[slot]?.uploadId) f[sd.key] = [slots[slot].uploadId]; });
    Object.entries(extraFiles).forEach(([key, ids]) => { if (ids.length) f[key] = ids; });
    return f;
  };
  const shown = fields || [];
  const vals = allValues();
  const files = filesOf();
  const missing = shown.filter((f) => f.required && !f.info && !files[f.key]
    && (Array.isArray(vals[f.key]) ? !vals[f.key].length : !vals[f.key])).map((f) => f.label);
  const failedUpload = Object.values(slots).some((st) => st.status === "error" || (st.uploadId && live.get(st.uploadId)?.state === "error"));
  const busyUploads = Object.values(slots).some((st) => st.status === "reading" || (st.status === "uploading" && !st.uploadId));
  const okContact = /\S+@\S+\.\S+/.test(contact.email) && /^\d{10}$/.test(contact.callback.replace(/\D/g, "").slice(-10));
  // A field Meesho has flagged (e.g. "Ticket … has already been raised for this issue") — Meesho would refuse the claim.
  const flagged = Object.values(checks).filter((c) => c && !c.busy && c.ok === false);
  const duplicate = ret?.duplicate;
  // Raise anyway: past a duplicate (and Meesho's own "already raised" check), with a reason that stays on the claim.
  const forcing = force.on && force.reason.trim().length >= 3;
  const ready = ret?.connected && sub && fields && !missing.length && !busyUploads && !failedUpload && okContact && !sending
    && (!flagged.length || forcing) && (!duplicate || forcing);
  const subLabel = opts?.sub_categories?.find((s) => s.id === sub)?.label || "";

  const raise = async () => {
    setSending(true); setResult(null);
    try { localStorage.setItem(REMEMBER, JSON.stringify({ email: contact.email, callback: contact.callback })); } catch { /* fine */ }
    const r = await postJson("", { business_id: business, return_id: ret.id, sub_category_id: sub, sub_category: subLabel,
      values: allValues(), files: filesOf(), labels, email: contact.email,
      ...(forcing && (duplicate || flagged.length) ? { force: true, force_reason: force.reason.trim() } : {}) });
    setSending(false);
    loadClaims();
    if (!r.ok) { setResult({ ok: false, error: r.data.error || "Couldn't queue the claim." }); return; }
    // Queued: the worker raises it. Straight on to the next return.
    setQueuedNote(`Queued ${ret.business_name}'s claim for ${ret.sub_order_no}. It's raised in the background: follow it below.`);
    reset();
  };
  const reset = () => {
    Object.values(slotsRef.current).forEach((s) => s.preview && URL.revokeObjectURL(s.preview));
    setRet(null); setCode(""); setInfo({ sub_order_number: "", awb_number: "" }); setPacket(""); setSlots({});
    setValues({}); setLabels({}); setDesc(""); setChecks({}); setResult(null); setFindMsg(null); setSub(""); setFields(null);
    setExtraFiles({});
    setForce({ on: false, reason: "" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const sendingNow = pendingUploads();
  const sentShare = Math.round(sendingNow.reduce((n, u) => n + u.progress * u.size, 0) / Math.max(1, sendingNow.reduce((n, u) => n + u.size, 0)) * 100);
  const slotProps = (slot) => ({ slot, state: slots[slot], up: live.get(slots[slot]?.uploadId), onPick: (f) => pick(slot, f), onRetry: () => (slots[slot]?.ready ? upload(slot, slots[slot].ready) : null) });
  const choose = <option value="">Choose…</option>;

  return (
    <Stack style={{ maxWidth: 980 }}>
      <PageHeader title="Raise return claim" desc="Photograph the return's waybill. The return and its business are found from it, and the claim is raised on that business's Meesho account." />

      {queuedNote && <Alert tone="good" onClose={() => setQueuedNote(null)}>{queuedNote}</Alert>}
      {sendingNow.length > 0 && (
        <Alert tone="info" title={`Sending ${sendingNow.length} file${sendingNow.length === 1 ? "" : "s"}, ${sentShare}%`}>Keep this page open. You can carry on with the next return.</Alert>
      )}

      <Card title="1. The return">
        <Stack gap={14}>
          <Slot {...slotProps("waybill")} />
          <form onSubmit={(e) => { e.preventDefault(); find(code); }} className="ui-inline">
            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="Or type the AWB, sub-order or packet id" aria-label="AWB, sub-order or packet id" mono />
            <Button type="submit" variant="primary" disabled={!code.trim()} loading={finding}>Find</Button>
          </form>
          {findMsg && !(findMsg.ok && ret) && <Alert tone={findMsg.ok ? "good" : "bad"}>{findMsg.text}</Alert>}
          {ret && (
            <>
              <Parcel image={ret.image_url} fallback={ret.image_fallback_url} sku={ret.sku} size={ret.variation} qty={ret.qty} tag={ret.type_of_return} courier={ret.courier}
                codes={[ret.business_name, ret.delivered_date && `Delivered ${ret.delivered_date}`]}
                meta={<>{ret.product_name && <span>{ret.product_name}</span>}{ret.return_reason && <span>{[ret.return_reason, ret.detailed_return_reason].filter(Boolean).join(": ")}</span>}</>} />
              {!ret.connected && <Alert tone="bad" title={`${ret.business_name}'s Meesho account isn't connected`}>Connect it in Business settings, under Meesho.</Alert>}
              {duplicate && <Alert tone="bad" title="A claim already exists for this return">{duplicate.why} To raise it again, tick “Raise anyway” below and say why.</Alert>}
              <FieldGrid min={260}>
                <Checked label="Sub-order number" required check={checks.sub_order_number}>
                  <Input value={info.sub_order_number} onChange={(e) => setInfo({ ...info, sub_order_number: e.target.value.trim() })} mono />
                </Checked>
                <Checked label="AWB number" required check={checks.awb_number}>
                  <Input value={info.awb_number} onChange={(e) => setInfo({ ...info, awb_number: e.target.value.trim().toUpperCase() })} mono />
                </Checked>
              </FieldGrid>
            </>
          )}
        </Stack>
      </Card>

      <Card title="2. Photos and the unpacking video" desc={!business && Object.keys(slots).length > 0 ? "They're sent to Meesho once the return is found." : undefined}>
        <Stack gap={14}>
          <Grid min={280}>{["packet", "product", "video"].map((slot) => <Slot key={slot} {...slotProps(slot)} />)}</Grid>
          <Checked label="Packet ID" required check={checks.barcode_id} hint="Read off the packet's barcode photo. Correct it if it's wrong.">
            <Input value={packet} onChange={(e) => setPacket(e.target.value.trim().toUpperCase())} placeholder="e.g. RMSP035065945" mono />
          </Checked>
        </Stack>
      </Card>

      <Card title="3. The claim">
        {!ret ? <p className="ui-muted">Find the return first.</p> : optsErr ? <Alert tone="bad">{optsErr}</Alert> : !opts ? <Loading /> : (
          <Stack gap={14}>
            <Field label="What is the claim for?" required>
              <Select value={sub} onChange={(e) => { setSub(e.target.value); setChecks({}); }}>
                {choose}{opts.sub_categories.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </Select>
            </Field>
            {sub && !fields && <Loading />}
            {fields && (
              <>
                {fields.filter((f) => f.info).map((f) => <Note key={f.key} html={f.label} />)}
                <FieldGrid min={260}>
                  {fields.filter((f) => !AUTO_KEYS.has(f.key) && !f.info).map((f) => (
                    <Field key={f.key} label={f.label} required={f.required} hint={f.hint}>
                      {f.type === "drop_down" ? (
                        <Select value={values[f.key] || ""} onChange={(e) => {
                          const o = f.options.find((x) => x.value === e.target.value);
                          setValues({ ...values, [f.key]: e.target.value }); setLabels({ ...labels, [f.key]: o?.label || e.target.value });
                        }}>
                          {choose}{f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                      ) : FILE_TYPES.includes(f.type) ? (
                        <ExtraFiles business={business} ids={extraFiles[f.key] || []} live={live}
                          onChange={(ids) => setExtraFiles((x) => ({ ...x, [f.key]: ids }))} hint={f.key === "attachments" && ret?.pod_url ? "The return's proof of delivery is attached by itself." : ""} />
                      ) : f.type === "text_area" ? (
                        <Textarea rows={3} value={values[f.key] || ""} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                      ) : (
                        <Input value={values[f.key] || ""} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} />
                      )}
                    </Field>
                  ))}
                </FieldGrid>
              </>
            )}
            <Field label="Description" required>
              <Textarea rows={3} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="What's wrong with this return, e.g. 2 of 3 items missing" />
            </Field>
            <FieldGrid min={260}>
              <Field label="Callback number" required>
                <Input inputMode="numeric" value={contact.callback} onChange={(e) => setContact({ ...contact, callback: e.target.value })} placeholder="10 digits" />
              </Field>
              <Field label="Email for Meesho's reply" required>
                <Input type="email" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
              </Field>
            </FieldGrid>
          </Stack>
        )}
      </Card>

      {result && !result.ok && <Alert tone="bad">{result.error}</Alert>}

      {!result?.ok && ret && (
        <div className="ui-finish">
          {flagged.length > 0 && <Alert tone="bad" title="Meesho won't take it yet">{flagged.map((c) => c.message).filter(Boolean).join(" ")}</Alert>}
          {(duplicate || flagged.length > 0) && (
            <>
              <Checkbox checked={force.on} onChange={(on) => setForce((f) => ({ ...f, on }))} label="Raise anyway"
                hint={`${duplicate ? "A claim already exists for this return." : "Meesho flagged a field."} Meesho may still refuse a second ticket for the same issue.`} />
              {force.on && <Input value={force.reason} onChange={(e) => setForce((f) => ({ ...f, reason: e.target.value }))} autoFocus placeholder="Why raise it again? Kept with the claim" aria-label="Why raise it again" />}
            </>
          )}
          {failedUpload && <p className="ui-field__error">A file didn't get through. Press Try again on it.</p>}
          {busyUploads ? <p className="ui-small ui-muted">Reading the photos…</p> : missing.length > 0 && fields && <p className="ui-small ui-muted">Still needed: {missing.join(", ")}</p>}
          <Button variant="primary" size="lg" icon="send" onClick={raise} disabled={!ready} loading={sending}>
            {forcing && (duplicate || flagged.length) ? "Raise anyway" : "Raise claim"} on {ret.business_name}'s Meesho</Button>
        </div>
      )}

      {claims.length > 0 && (
        <Card pad={false} title="Claims raised">
          <Columns minWidth={720} rows={claims.slice(0, 50)} rowKey={(c) => c.id}
            cols={[
              { label: "Status", render: (c) => { const [tone, text] = CLAIM_STATE[c.status] || ["neutral", () => c.status];
                return <span className="ui-twoline"><Badge tone={tone}>{text(c)}</Badge>{c.status !== "OK" && c.message && <small>{c.message}</small>}</span>; } },
              { label: "Sub-order", render: (c) => <span className="ui-twoline"><Code>{c.sub_order_no}</Code><small>{c.business_name}</small></span> },
              { label: "Claim", render: (c) => <>{c.sub_category} {c.pod_attached && <Badge>Proof of delivery attached</Badge>} {c.forced && <span title={c.force_reason}><Badge tone="warn">Raised anyway</Badge></span>}</> },
              { label: "When", nowrap: true, muted: true, render: (c) => `${fmtTime(c.at)}${c.by ? `, ${c.by}` : ""}` },
              { label: "", num: true, render: (c) => c.status === "FAILED" && <Button size="sm" icon="refresh" onClick={() => retry(c)}>Try again</Button> },
            ]} />
        </Card>
      )}
    </Stack>
  );
}

/**
 * A note from Meesho's form (a tip, a sample image). Its HTML is never put on the
 * page as HTML: only its text, and a sample image when it's Meesho's own.
 */
function Note({ html }) {
  const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
  const text = (doc.body.textContent || "").replace(/\s+/g, " ").trim();
  const img = [...doc.querySelectorAll("img")].map((i) => i.getAttribute("src") || "").find((u) => /^https:\/\/images\.meesho\.com\//.test(u));
  if (!text && !img) return null;
  return (
    <Alert tone="info">
      {text}
      {img && <img src={img} alt="Sample from Meesho" className="ui-sample" />}
    </Alert>
  );
}

/** Any further photos a claim type asks for — each sent to Meesho as it's chosen. */
function ExtraFiles({ business, ids, onChange, live, hint }) {
  const [err, setErr] = useState(null);
  const add = async (files) => {
    setErr(null);
    const got = [];
    for (const f of files) {
      try {
        // eslint-disable-next-line no-await-in-loop
        got.push(await beginUpload(business, f));
      } catch (e) {
        setErr(e.message || "Couldn't send it.");
      }
    }
    onChange([...ids, ...got]);
  };
  const sending = ids.filter((id) => live.get(id)?.state === "sending").length;
  const failed = ids.filter((id) => live.get(id)?.state === "error").length;
  return (
    <div className="ui-actions">
      <label className="ui-btn ui-btn--secondary ui-btn--sm">
        <Icon name="add" size={16} /><span className="ui-btn__label">Add photos</span>
        <input type="file" accept="image/*" multiple hidden onChange={(e) => { const f = [...(e.target.files || [])]; e.target.value = ""; if (f.length) add(f); }} />
      </label>
      {ids.length > 0 && <StatusDot tone={failed ? "bad" : sending ? "info" : "good"}>{[`${ids.length} photo${ids.length === 1 ? "" : "s"}`, sending && `${sending} sending`, failed && `${failed} failed`].filter(Boolean).join(", ")}</StatusDot>}
      {ids.length > 0 && <Button size="sm" variant="quiet" onClick={() => onChange([])}>Clear</Button>}
      {hint && <span className="ui-small ui-muted">{hint}</span>}
      {err && <span className="ui-field__error">{err}</span>}
    </div>
  );
}
