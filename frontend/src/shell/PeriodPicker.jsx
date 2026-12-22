import React from "react";
import { Button, Icon, Input } from "../ui";
import { useDateFilter } from "../contexts/DateFilterContext";
import { Popover } from "./Popover";

/**
 * The one period for the whole app — all time, a month, or two dates. Every page
 * reads it with useDateFilter(); no page keeps a date picker of its own.
 */
export function PeriodPicker() {
  const { months, mode, setMode, selectedMonth, setSelectedMonth, customFrom, setCustomFrom, customTo, setCustomTo, label } = useDateFilter();

  const years = {};
  months.forEach((ym) => { const [y] = ym.split("-"); (years[y] = years[y] || []).push(ym); });
  const short = (ym) => { const [y, m] = ym.split("-").map(Number); return new Date(y, m - 1, 1).toLocaleString("en-IN", { month: "short" }); };

  const text = mode === "month" && selectedMonth ? `${short(selectedMonth)} ${selectedMonth.slice(0, 4)}` : label;

  return (
    <Popover className="sh-period" trigger={({ open, toggle }) => (
      <button type="button" className={`sh-ctl${open ? " is-open" : ""}`} onClick={toggle} aria-expanded={open} aria-label={`Period: ${label}`}>
        <Icon name="calendar" size={17} /><span className="sh-ctl__text">{text}</span><Icon name="down" size={17} />
      </button>
    )}>
      {({ close }) => (
        <>
          <button type="button" className={`sh-period__all${mode === "all" ? " is-on" : ""}`} aria-pressed={mode === "all"} onClick={() => { setMode("all"); close(); }}>All time</button>
          <div className="sh-period__months">
            {Object.keys(years).sort((a, b) => b - a).map((y) => (
              <div key={y}>
                <h4>{y}</h4>
                <div>
                  {years[y].slice().sort().map((ym) => {
                    const on = mode === "month" && selectedMonth === ym;
                    return <button key={ym} type="button" aria-pressed={on} className={on ? "is-on" : ""} onClick={() => { setMode("month"); setSelectedMonth(ym); close(); }}>{short(ym)}</button>;
                  })}
                </div>
              </div>
            ))}
            {months.length === 0 && <p className="ui-muted">No months with orders yet.</p>}
          </div>
          <form className="sh-period__custom" onSubmit={(e) => { e.preventDefault(); if (customFrom && customTo) { setMode("custom"); close(); } }}>
            <h4>Between two dates</h4>
            <div>
              <Input type="date" size="sm" value={customFrom} max={customTo || undefined} aria-label="From" onChange={(e) => setCustomFrom(e.target.value)} />
              <Input type="date" size="sm" value={customTo} min={customFrom || undefined} aria-label="To" onChange={(e) => setCustomTo(e.target.value)} />
            </div>
            <Button type="submit" size="sm" variant={customFrom && customTo ? "primary" : "secondary"} block disabled={!customFrom || !customTo}>Show these dates</Button>
          </form>
        </>
      )}
    </Popover>
  );
}
