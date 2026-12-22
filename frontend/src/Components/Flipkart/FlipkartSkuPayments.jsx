import React, { useEffect, useState } from "react";
import { Alert, Button, Code, Field, FieldGrid, Input, Loading, Modal, Stack, Table, Td, Th, dayLabel, fmt, words } from "../../ui";
import { API } from "../../lib/apiBase";
import { ParentLinkInline } from "../Tabs/ParentLinkInline";
import { Signed } from "./FlipkartShared";

const PARTS = [
  ["sale_amount", "Sale"], ["total_offer_amount", "Offer"], ["my_share", "My share"], ["marketplace_fee", "Fee"], ["taxes", "Taxes"], ["offer_adjustments", "Offer adj."],
  ["protection_fund", "Protection fund"], ["refund", "Refund"], ["tcs", "TCS"], ["tds", "TDS"], ["gst_on_mp_fees", "GST on fees"],
];

/**
 * Every order behind one SKU's payments. Flipkart can settle one order item in
 * several lines (the sale on one NEFT, an offer refund on another): the server
 * groups them and charges the cost once per item, so the instalments are listed
 * under the order, never costed twice.
 */
export function SkuPayments({ sku, dateQuery }) {
  const [state, setState] = useState({ loading: true, error: null, orders: [] });

  useEffect(() => {
    let dead = false;
    setState({ loading: true, error: null, orders: [] });
    const params = new URLSearchParams(dateQuery);
    params.set("sku", sku);
    fetch(`${API}/flipkart-profit/sku-payments/?${params}`)
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!dead) setState(ok ? { loading: false, error: null, orders: d.orders || [] } : { loading: false, error: d.error || "Couldn't load these payments.", orders: [] });
      })
      .catch(() => { if (!dead) setState({ loading: false, error: "Couldn't reach the server.", orders: [] }); });
    return () => { dead = true; };
  }, [sku, dateQuery]);

  if (state.loading) return <Loading />;
  if (state.error) return <Alert tone="bad">{state.error}</Alert>;
  if (!state.orders.length) return <p className="ui-muted ui-small">No orders in this period.</p>;
  return (
    <Table dense minWidth={1280} maxHeight={420}>
      <thead><tr><Th>Order</Th><Th>Ordered</Th><Th num>Units</Th><Th>Status</Th>{PARTS.map(([k, label]) => <Th num key={k}>{label}</Th>)}<Th num>Payment</Th><Th num>Cost</Th><Th num>Profit</Th></tr></thead>
      <tbody>
        {state.orders.map((o) => (
          <React.Fragment key={o.order_item_id}>
            <tr>
              <Td><Code>{o.order_id}</Code></Td>
              <Td nowrap>{dayLabel(o.order_date)}</Td>
              <Td num>{o.quantity}</Td>
              <Td nowrap tone={o.is_return ? "bad" : undefined}>{o.is_return ? words(o.return_type) : "Delivered"}
                {o.excluded_reason && <div className="ui-muted ui-small">{o.excluded_reason === "missing_price" ? "No price set" : "Not a loss"}</div>}</Td>
              {PARTS.map(([k]) => <Td num key={k} tone={o[k] < 0 ? "bad" : undefined}>{fmt(o[k])}</Td>)}
              <Td num><Signed value={o.settlement_value} /></Td>
              <Td num>{o.cost ? fmt(o.cost) : "—"}</Td>
              <Td num><Signed value={o.net_profit} /></Td>
            </tr>
            {o.payments.length > 1 && (
              <tr className="is-sub"><Td colSpan={7 + PARTS.length} muted>
                Paid in {o.payments.length} parts: {o.payments.map((p) => `${fmt(p.settlement_value)}${p.sale_amount ? " (sale)" : p.total_offer_amount ? " (offer)" : ""} on ${dayLabel(p.payment_date)}`).join(", ")}. The cost is counted once.
              </Td></tr>
            )}
          </React.Fragment>
        ))}
      </tbody>
    </Table>
  );
}

/** A SKU with no cost: link it to a parent, or give it a price of its own. */
export function MissingPriceSkuRow({ sku, onSaved, showSku = true }) {
  const [open, setOpen] = useState(false);
  const [itemPrice, setItemPrice] = useState("");
  const [packagingCost, setPackagingCost] = useState("");
  const [taxPercent, setTaxPercent] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const save = async () => {
    if (!itemPrice) {
      setErr("Enter the item price.");
      return;
    }
    setSaving(true);
    setErr(null);
    try {
      const res = await fetch(`${API}/final-prices/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku_id: sku,
          item_price: Number(itemPrice),
          packaging_cost: Number(packagingCost || 0),
          tax_percent: Number(taxPercent || 0),
          final_price: Number(itemPrice) + Number(packagingCost || 0),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.detail || d.error || JSON.stringify(d) || 'Failed to save price');
      }
      setOpen(false);
      onSaved();
    } catch (e) {
      setErr(e.message || 'Failed to save price');
    }
    setSaving(false);
  };

  return (
    <>
      <span className="ui-chipset">
        {showSku && <Code>{sku}</Code>}
        {showSku && <ParentLinkInline sku={sku} currentParent={null} onDone={() => onSaved()} />}
        <Button variant="quiet" size="sm" onClick={() => setOpen(true)}>Add price</Button>
      </span>
      {open && (
        <Modal title={`Price for ${sku}`} desc="This makes the SKU stand on its own. If it shares a price with another product, link it to a parent instead." onClose={() => setOpen(false)} busy={saving}
          footer={<><Button onClick={() => setOpen(false)} disabled={saving}>Cancel</Button><Button variant="primary" onClick={save} loading={saving}>Save price</Button></>}>
          <Stack>
            <FieldGrid min={150}>
              <Field label="Item price"><Input type="number" value={itemPrice} onChange={(e) => setItemPrice(e.target.value)} autoFocus /></Field>
              <Field label="Packaging" optional><Input type="number" value={packagingCost} onChange={(e) => setPackagingCost(e.target.value)} /></Field>
              <Field label="Tax %" optional><Input type="number" value={taxPercent} onChange={(e) => setTaxPercent(e.target.value)} /></Field>
            </FieldGrid>
            {err && <Alert tone="bad">{err}</Alert>}
          </Stack>
        </Modal>
      )}
    </>
  );
}
