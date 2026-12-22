# The app's design system

Every screen is built from the parts in this folder. Import them from `ui` and nowhere deeper:

```jsx
import { Button, Card, PageHeader } from "../../ui";
```

A screen should need no colours, font sizes or shadows of its own. If something is missing, add it here so every screen gets it.

## The look

- White panels on a light grey page, separated by one thin line. Cards have no shadow; only things that float (dialogs, menus) do.
- Violet means two things: the main action, and where you are. Green, red and amber say how something is going, never decorate.
- Meesho's and Flipkart's colours appear only on the marketplace switch and its badges.
- One typeface (Inter), few sizes. Numbers line up in columns. SKUs, AWBs and order ids go in `<Code>`.
- Icons come by name (`<Icon name="truck" />`, full list in `Icon.jsx`). No emoji, no arrows typed as text.
- Labels are plain sentences: "Upload to all businesses", not "UPLOAD → ALL". Dates read "4 Nov", money reads "₹1,250".

## Order of a page

1. `PageHeader`: title, one line saying what the page is for, the page's main buttons.
2. Notices, then the key figures (`StatGrid` with `Stat`).
3. `Tabs` for the page's sections. Use `Segmented` for ways to see the same thing, `FilterChips` to narrow a list.
4. Content in `Card`s. A list or table sits in `<Card pad={false}>` with a `<Toolbar inCard>` above it.

The frame around it (sidebar, top bar, period picker, business switch) is in `shell/` and needs nothing from the page.

## A new screen

```jsx
import React, { useCallback, useEffect, useState } from "react";
import {
  Button, Card, Code, Columns, Field, Input, Modal, PageHeader, SearchInput, Stack, Stat, StatGrid,
  Toolbar, Waiting, confirm, dayLabel, inr, num, toast,
} from "../../ui";
import { API_BASE as API } from "../../lib/apiBase";

export function RefundsTab() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`${API}/refunds/`).catch(() => null);
    setFailed(!res?.ok);
    if (res?.ok) setData(await res.json());
  }, []);
  useEffect(() => { load(); }, [load]);

  const remove = async (r) => {
    const yes = await confirm({ title: "Delete this refund?", body: `${r.sku}, ${inr(r.amount)}`, action: "Delete", danger: true });
    if (!yes) return;
    const res = await fetch(`${API}/refunds/${r.id}/`, { method: "DELETE" }).catch(() => null);
    toast(res?.ok ? "Refund deleted." : "Couldn't delete it. Try again.", res?.ok ? "good" : "bad");
    load();
  };

  const header = (
    <PageHeader title="Refunds" desc="Money given back to customers."
      actions={<Button variant="primary" icon="add" onClick={() => setAdding(true)}>Add refund</Button>} />
  );
  if (!data) return <Stack>{header}<Waiting failed={failed} onRetry={load} skeleton /></Stack>;

  const rows = data.rows.filter((r) => r.sku.toLowerCase().includes(q.toLowerCase()));
  return (
    <Stack>
      {header}
      <StatGrid>
        <Stat label="Refunds" value={num(data.rows.length)} />
        <Stat label="Paid back" value={inr(data.total)} tone="bad" />
      </StatGrid>
      <Card pad={false} title="All refunds">
        <Toolbar inCard><SearchInput value={q} onChange={setQ} placeholder="Search SKU" /></Toolbar>
        <Columns rows={rows} rowKey={(r) => r.id} minWidth={520} empty="No refunds yet." cols={[
          { label: "Date", nowrap: true, muted: true, render: (r) => dayLabel(r.date) },
          { label: "SKU", render: (r) => <Code>{r.sku}</Code> },
          { label: "Amount", num: true, strong: true, render: (r) => inr(r.amount) },
          { label: "", num: true, render: (r) => <Button size="sm" variant="quiet" icon="trash" aria-label="Delete refund" onClick={() => remove(r)} /> },
        ]} />
      </Card>
      {adding && (
        <Modal title="Add refund" onClose={() => setAdding(false)}
          footer={<><Button onClick={() => setAdding(false)}>Cancel</Button><Button variant="primary" type="submit" form="refund">Save</Button></>}>
          <form id="refund" onSubmit={(e) => { e.preventDefault(); setAdding(false); }}>
            <Field label="SKU" required><Input required /></Field>
          </form>
        </Modal>
      )}
    </Stack>
  );
}
```

Then add the page to the routes in `App.jsx` and to the sidebar in `navConfig.js`. Its path must also exist in `accounts/nav.py` on the server, which decides who may open it.

## Which part to use

| You need | Use |
| --- | --- |
| A button | `Button`. One `primary` on a view; `quiet` for small actions, `danger` for deleting. `loading` while it works. |
| A button with only an icon | `IconButton` with a `label` (it's read out and shown on hover) |
| Key figures | `StatGrid` and `Stat`; `onClick` makes one a filter |
| A panel | `Card` with `title`, `desc`, `actions`; `pad={false}` for a list or table |
| A table | `Columns`; `detail` lets rows open. `Table`, `Th`, `Td` when you need control. `DataGrid` (imported from `ui/DataGrid`) for long sortable lists |
| A list of things | `List` and `ListRow` |
| A product | `ProductCell`, or `Thumb` for the photo alone |
| Pages of results | `Pagination` (counts from 1) |
| Acting on ticked rows | `SelectionBar` |
| Form fields | `Field` around `Input`, `Select`, `Textarea`; `FieldGrid` to lay them out |
| On or off | `Switch` when it acts at once, `Checkbox` when it's saved with a form |
| Choosing a file | `FileDrop`, or `FileButton` |
| A form or details on top | `Modal` |
| Asking first | `await confirm({ title, body, action, danger })`. Always `await` it, also through a function of your own |
| A short result | `toast("Saved.")`, `toast("Couldn't save it.", "bad")` |
| Something the page must say | `Alert` with a `tone` |
| A state in a word | `Badge`, `StatusDot`, `OrderStatus` |
| Progress and shares | `Meter`, `SplitBar`, `BarList` |
| Charts | `Components/Charts`: `AppBarChart`, `AppLineChart`, `AppPieChart`, `DayColumns` |

Shared between a few screens, in `Components/shared`: `TabbedPage` (a page made of tabs, kept in the address), `Platform` (Meesho or Flipkart), `ScanDesk` and `BarcodeScanner` (scanning), `ParentPicker`, `SkuReport`, `MeeshoCatalog` (listing on Meesho).

## Every screen handles four states

- **Loading:** `Waiting` until the first answer comes, `Loading` inside a card.
- **Failed:** `Waiting failed` or `ErrorState`, with a retry. As a safety net, `shell/LoadNotice` shows a notice on any page whose data the server failed to give, so a missing figure is never taken for 0.
- **Empty:** `EmptyState`, or `empty` on `Columns`. Say what will appear here and how to get it.
- **Full:** check it with long names and large amounts, at 1440 and at 390 pixels wide. A wide table scrolls inside its card; the page never scrolls sideways.

## Changing the look

Colours, sizes, corners and shadows are in `tokens.js`; the parts' styles are in `ui.css`. Change them there and every screen follows, including MUI's dialogs and grids (`theme.js` reads the same values). Screens don't import MUI components directly.
