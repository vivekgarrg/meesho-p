import React, { useEffect, useRef, useState } from "react";

/**
 * A button that opens a small panel under it. Closes on Escape, on a click
 * outside, and — for the panel's own buttons — when they call close().
 *   trigger  ({ open, toggle }) => the button
 *   children ({ close }) => the panel's contents
 */
export function Popover({ trigger, children, align = "right", className = "", width }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", outside); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="sh-popwrap" ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && <div className={`ui-pop sh-pop sh-pop--${align} ${className}`} style={{ width }}>{children({ close: () => setOpen(false) })}</div>}
    </div>
  );
}
