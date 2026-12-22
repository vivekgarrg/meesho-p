import React from "react";

/**
 * The top of every page: its name, one line on what it's for, and the page's own
 * actions at the right. Tabs, if any, come straight after it.
 */
export function PageHeader({ title, desc, actions, meta, children }) {
  return (
    <header className="ui-page">
      <div className="ui-page__titles">
        <h1>{title}{meta && <span className="ui-page__meta">{meta}</span>}</h1>
        {desc && <p>{desc}</p>}
      </div>
      {actions && <div className="ui-actions ui-actions--end">{actions}</div>}
      {children}
    </header>
  );
}
