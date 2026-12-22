import React from 'react'
import { Badge, C } from "../../ui";

export default function SkuItem({sku, onClick}) {
  return (
    <div onClick={onClick} style={{margin: "1rem", cursor: onClick && "pointer"}}>
      <Badge tone={onClick ? "bad" : "info"}>
        ↳ {sku}
      </Badge>
        <span style={{fontWeight: 600, color: C.muted}}>  </span>
    </div>
  )
}
