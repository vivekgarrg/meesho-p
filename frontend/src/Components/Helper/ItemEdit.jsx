import React, { useState } from 'react';
import { Badge, Button, C, R, Td, fmt } from "../../ui";

export default function ItemEdit({ item, handleEdit, rowBg = "#fff" }) {
  const [expanded, setExpanded] = useState(false);
  const MAX = 3;
  const skusToShow = expanded ? item.sku_ids : item.sku_ids.slice(0, MAX);
  const hasMore    = !expanded && item.sku_ids.length > MAX;

  return (
    <tr
      style={{ background: rowBg }}
 >
      {/* Item ID */}
      <td>
        <Badge tone="brand">
          {item.item_id}
        </Badge>
      </td>

      {/* Price */}
      <Td num>
        {fmt(item.item_price)}
      </Td>

      {/* Tax */}
      <td style={{ textAlign: "center" }}>
        <Badge>
          {item.tax_percent ?? 0}%
        </Badge>
      </td>

      {/* Packaging */}
      <Td num muted>
        {fmt(item.packaging_cost)}
      </Td>

      {/* Final Price */}
      <Td num>
        <Badge tone="brand">
          {fmt(item.final_price)}
        </Badge>
      </Td>

      {/* Linked SKUs */}
      <td style={{ maxWidth: 280 }}>
        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
          {skusToShow.map(sku => (
            <Badge key={sku} tone="info">
              ↳ {sku}
            </Badge>
          ))}
          {hasMore && (
            <button
              onClick={() => setExpanded(true)}
              style={{ fontSize: 11, color: C.muted, background: C.sunken, border: `1px solid ${C.line}`, padding: "2px 7px", borderRadius: R.sm, cursor: "pointer", fontWeight: 500 }}
 >
              +{item.sku_ids.length - MAX} more
            </button>
          )}
          {item.sku_ids.length === 0 && (
            <span style={{ fontSize: 11, color: C.lineStrong, fontStyle: "italic" }}>no SKUs linked</span>
          )}
        </div>
      </td>

      {/* Edit button */}
      <Td nowrap>
        <Button icon="edit" onClick={() => handleEdit(item)} size="sm">
          Edit
        </Button>
      </Td>
    </tr>
  );
}
