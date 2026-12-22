import React, { useEffect, useId, useState } from "react";
import Dialog from "@mui/material/Dialog";
import { IconButton, Button } from "./Button";
import { useIsMobile } from "./responsive";

const WIDTHS = { sm: 420, md: 560, lg: 760, xl: 1040, full: "calc(100vw - 48px)" };

/**
 * A pop-up: title, scrolling body, and a footer with its buttons (main one last).
 * MUI's Dialog underneath keeps the focus inside, closes on Escape and returns the
 * focus after. On a phone it fills the screen from the bottom.
 *   top      stays put above the scrolling part (tabs, a period filter)
 *   actions  more buttons beside Close
 *   busy     while saving: can't be closed by accident
 */
export function Modal({ open = true, onClose, title, desc, size = "md", top, actions, footer, children, busy = false, pad = true, ...rest }) {
  const id = useId();
  const mobile = useIsMobile();
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} aria-labelledby={id} scroll="paper" {...rest}
      slotProps={{ paper: { className: `ui-modal${mobile ? " ui-modal--sheet" : ""}`, style: { width: mobile ? "100%" : WIDTHS[size] || size, height: size === "full" && !mobile ? "calc(100% - 48px)" : undefined, maxHeight: size === "full" && !mobile ? "none" : undefined, maxWidth: mobile ? "100%" : "calc(100vw - 48px)" } } }}
      sx={mobile ? { "& .MuiDialog-container": { alignItems: "flex-end" } } : undefined}>
      <header className="ui-modal__head">
        <div>
          <h2 id={id}>{title}</h2>
          {desc && <p>{desc}</p>}
        </div>
        {actions}
        {onClose && <IconButton icon="close" label="Close" onClick={onClose} disabled={busy} />}
      </header>
      {top && <div className="ui-modal__top">{top}</div>}
      <div className={pad ? "ui-modal__body" : "ui-modal__body ui-modal__body--flush"}>{children}</div>
      {footer && <footer className="ui-modal__foot">{footer}</footer>}
    </Dialog>
  );
}

// ── Confirmation ─────────────────────────────────────────────────────────────
let show = null;

/**
 * Ask before something that can't be taken back. Resolves to true or false:
 *   if (!(await confirm({ title: "Delete this invoice?", body: "…", action: "Delete", danger: true }))) return;
 * A plain string works too: the first line is the question, the rest is the detail.
 */
export function confirm(opts) {
  const o = typeof opts === "string" ? fromText(opts) : opts;
  if (!show) return Promise.resolve(window.confirm([o.title, o.body].filter((x) => typeof x === "string").join("\n\n")));
  return new Promise((resolve) => show({ ...o, resolve }));
}
function fromText(text) {
  const cut = text.search(/\n|(?<=\?)\s/);
  return cut < 0 ? { title: text } : { title: text.slice(0, cut).trim(), body: text.slice(cut).trim() };
}

/** Mounted once, in App. */
export function ConfirmHost() {
  const [q, setQ] = useState(null);
  useEffect(() => { show = setQ; return () => { show = null; }; }, []);
  const answer = (yes) => { q?.resolve(yes); setQ(null); };
  if (!q) return null;
  return (
    <Modal open onClose={() => answer(false)} title={q.title} size={q.size || "sm"}
      footer={(
        <>
          <Button onClick={() => answer(false)}>{q.cancel || "Cancel"}</Button>
          <Button variant={q.danger ? "dangerSolid" : "primary"} onClick={() => answer(true)} autoFocus>{q.action || "Continue"}</Button>
        </>
      )}>
      {typeof q.body === "string" ? <p className="ui-prewrap">{q.body}</p> : q.body || null}
    </Modal>
  );
}
