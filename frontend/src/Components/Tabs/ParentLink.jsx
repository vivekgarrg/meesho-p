import React, { useState, useEffect } from "react";
import { Alert, Button, Code, Field, FilterChips, Input, Loading, Modal, Stack } from "../../ui";
import { API } from "../../lib/apiBase";

/*
 * "Link to parent" for a SKU that has no parent on SKU Pricing — from the
 * Orders Panel or a labels list. Picks one of that business's parents (the
 * likeliest first) and links it, as SKU Pricing does: the SKU then takes the
 * parent's price.
 */
export function ParentLinkButton({ businessId, businessName, sku, onLinked, compact = false }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon="link" onClick={(e) => { e.stopPropagation(); setOpen(true); }} title={`Link ${sku} to a parent on SKU Pricing`}
 variant="soft" size="sm">Link to parent</Button>
      {open && <ParentLinkDialog businessId={businessId} businessName={businessName} sku={sku}
        onClose={() => setOpen(false)} onLinked={(p) => { setOpen(false); onLinked?.(p); }} />}
    </>
  );
}

function ParentLinkDialog({ businessId, businessName, sku, onClose, onLinked }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`${API}/meesho-orders/sku-parent/?business=${businessId}&sku=${encodeURIComponent(sku)}`)
      .then(async (r) => {
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Couldn't read the parents.");
        setD(j);
        setPick(j.current || j.suggestions?.[0]?.item_id || "");
      })
      .catch((e) => setErr(e.message === "Failed to fetch" ? "Couldn't reach the server." : e.message));
  }, [businessId, sku]);
  const known = d && d.parents.includes(pick);
  const link = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`${API}/meesho-orders/sku-parent/`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ business: businessId, sku, parent: pick }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Couldn't link it.");
      onLinked(j.parent);
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <Modal size="sm" title="Link to a parent" desc={<><Code wrap>{sku}</Code> · {businessName}</>} onClose={onClose} busy={busy} onClick={(e) => e.stopPropagation()}
      footer={<><Button onClick={onClose}>Cancel</Button><Button onClick={link} disabled={!known || busy} variant="primary">{busy ? "Linking…" : "Link"}</Button></>}>
      <Stack gap={16}>
        {!d && !err && <Loading />}
        {d && (
          <>
            {d.suggestions.length > 0 && (
              <Field label="Looks like"><FilterChips label="Suggested parents" value={pick} onChange={setPick} options={d.suggestions.map((s) => ({ value: s.item_id, label: s.item_id }))} /></Field>
            )}
            <Field label={`Parent on SKU Pricing (${d.parents.length})`} hint="The SKU then takes the parent's price, as on SKU Pricing."
              error={pick && !known ? `No parent called “${pick}”. Pick one from the list, or make it on SKU Pricing first.` : undefined}>
              <Input list="parent-link-options" value={pick} onChange={(e) => setPick(e.target.value)} placeholder="Type to search parents…" autoFocus />
            </Field>
            <datalist id="parent-link-options">{d.parents.map((p) => <option key={p} value={p} />)}</datalist>
          </>
        )}
        {err && <Alert tone="bad">{err}</Alert>}
      </Stack>
    </Modal>
  );
}
