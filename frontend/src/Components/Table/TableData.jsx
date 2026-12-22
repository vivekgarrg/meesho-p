import React, { useState } from 'react'
import { Badge, C, R, SHADOW, Td, fmt } from "../../ui";

export default function TableData({ mainKey, data, dataKey, color = "amber", profit = false, showTotalData: show, claims }) {
    const [showTotalData, setTotalData] = useState(false);

    const handleMouseOver = () => {
        if (show) {
            setTotalData(true)
        }
    }
    const handleMouseLeave = () => {
        setTotalData(false)
    }

    const capitalKey = dataKey.toUpperCase();
    const profitLossKey = profit ? "profit" : "loss";

    const claimData = claims ? `CLAIMS SETTLED : ${fmt(data?.["claims_settled"] ?? 0)}` : `TOTAL ${capitalKey} : ${data?.[dataKey] ?? 0}`


    return (
        <Td num style={{ position: "relative" }} onMouseEnter={handleMouseOver} onMouseLeave={handleMouseLeave}>
            <div
                style={{
                    minWidth: "auto",
                    maxWidth: "500%",
                    height: "auto",
                    padding: "1rem",
                    border: `1px solid ${C.infoSoft}`,
                    boxShadow: SHADOW.pop,
                    borderRadius: R.md,
                    position: "absolute",
                    right: "50%",
                    top: "50%",
                    display: showTotalData ? "flex" : "none",
                    alignItems: "center", justifyContent: "center",
                    flexDirection: "column",
                    borderTopRightRadius: "0%",
                    gap: 8,
                    backgroundColor: C.surface,
                    zIndex: 1000,
                }}>
                <Badge tone="brand"> {claimData}</Badge>
                <Badge tone="good"> {capitalKey} : {mainKey ?? 0}</Badge>
                <Badge tone="info">PACKAGING COST : {fmt(data?.[`${dataKey}_packaging_cost`] ?? 0)}</Badge>
                <Badge tone="warn">PURCHASE COST : {fmt(data?.[`${dataKey}_purchase_cost`] ?? 0)}</Badge>
                <Badge tone="info">QUANTITY : {data?.[`${dataKey}_quantity`] ?? 0}</Badge>
                <div style={{ margin: "8px 0px", width: "100%", border: `1px solid ${C.lineStrong}` }}></div>

                <Badge tone={profit ? "good" : "bad"}>{profitLossKey.toLocaleUpperCase()} : {fmt(data?.[`${dataKey}_${profitLossKey}`] ?? 0)}</Badge>
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3 }}>

                <Badge tone={mainKey > 0 ? color : "neutral"}>{mainKey} {capitalKey}</Badge>
                {mainKey > 0 && (
                    <span style={{ fontSize: 12, color: C?.[color], fontWeight: 500 }}>
                        {fmt(data?.[`${dataKey}_${profitLossKey}`])}
                    </span>
                )}
            </div>
        </Td>
    )
}
