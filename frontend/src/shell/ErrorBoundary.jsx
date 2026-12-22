import React from "react";
import { Alert, Button, Card, Stack } from "../ui";

/**
 * Catches render/lifecycle errors so one broken screen can't blank the whole app.
 *
 * Two placements, both useful:
 *  · around each routed view, keyed by pathname — a failing tab shows a message
 *    while the sidebar and top bar keep working, so you can navigate away and
 *    changing route clears the error automatically;
 *  · around the whole shell as a last resort, in case the shell itself throws.
 *
 * Note this only catches errors thrown while React renders. Failures inside
 * event handlers, promises and `fetch` callbacks never reach a boundary — those
 * still need their own try/catch at the call site.
 */
export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, info: null, showDetail: false };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.setState({ info });
    // Keep the real stack in the console — the on-screen message is deliberately
    // brief, but whoever is debugging still needs the original trace.
    console.error("[ErrorBoundary]", this.props.label || "app", error, info?.componentStack);
  }

  componentDidUpdate(prevProps) {
    // A new resetKey (e.g. a route change) means the user has moved on; drop the
    // error so they aren't stuck looking at it.
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null, info: null, showDetail: false });
    }
  }

  render() {
    const { error, info, showDetail } = this.state;
    if (!error) return this.props.children;

    return (
      <Card>
        <Stack gap={14}>
          <Alert tone="bad" title="This screen ran into a problem">
            The rest of the app is still working — use the menu to go elsewhere, or try again. Nothing you've saved is affected.
          </Alert>
          <div className="ui-actions">
            <Button variant="primary" icon="refresh" onClick={() => this.setState({ error: null, info: null, showDetail: false })}>Try again</Button>
            <Button onClick={() => window.location.reload()}>Reload page</Button>
            <Button variant="quiet" onClick={() => this.setState({ showDetail: !showDetail })}>{showDetail ? "Hide details" : "Show details"}</Button>
          </div>
          {showDetail && (
            <pre className="ui-pre">
              {String(error?.stack || error?.message || error)}
              {info?.componentStack ? `\n${info.componentStack}` : ""}
            </pre>
          )}
        </Stack>
      </Card>
    );
  }
}
