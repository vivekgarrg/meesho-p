import React, { useState, useRef, useEffect } from "react";
import {
  Alert, Badge, BarList, Button, Card, Code, Columns, EmptyState, Field, FieldGrid, Icon, Input, List, ListRow, Select, Stack, Stat,
  StatGrid, StatusDot, Textarea, inrShort,
} from "../../ui";
import { Link, useLocation } from "react-router-dom";
import PublicShell, { OFFER, WHATSAPP_DISPLAY, WhatsAppButton, useGoToSignup } from "./PublicShell";

/*
 * The public front page. Its product pictures are the app's own parts with sample
 * figures: sharp on any screen, no weight, and they change when the app does.
 */

const FEATURES = [
  {
    tag: "Profit",
    title: "Know what you actually made",
    body: "Settlement, commission, shipping, returns, ads and GST netted off against your real purchase cost, per SKU, per order and per month. Not an estimate you typed into a spreadsheet.",
    points: ["Profit and loss per SKU", "Ads cost attributed to the SKUs it sold", "Loss-makers surfaced before they eat the month"],
    mock: "profit",
  },
  {
    tag: "Returns & claims",
    title: "Stop losing claim money to the clock",
    body: "Every return that comes back starts a 7-day claim window. Scan the parcel, decide if a claim is due, capture the packet as evidence, and upload the ticket sheet to reconcile what Meesho actually paid.",
    points: ["Countdown on every open claim", "Packet scan checked against what you shipped", "Approved, rejected and paid amounts imported from the panel"],
    mock: "claims",
  },
  {
    tag: "Dispatch",
    title: "Nothing unshipped leaves the building",
    body: "Scan each parcel at the desk. We check it against the marketplace's own status and flag anything still sitting as ready to ship or cancelled, before it goes in the courier bag.",
    points: ["Continuous camera scanning, verdict on screen", "Cross-checked across every business you run", "Duplicate scans caught instantly"],
    mock: "scan",
  },
  {
    tag: "Team",
    title: "Pay your team for what they finished",
    body: "Hand out listing and claim work, set the rate per marketplace, review each SKU, and the worker's wallet updates itself. Settle in one click and keep an auditable ledger.",
    points: ["Rate per platform, fixed once", "Approve each SKU, and it joins your catalogue", "Wallet balance, payouts and adjustments recorded"],
    mock: "tasks",
  },
];

const MODULES = [
  "Orders", "Payments", "Unsettled", "Pay mismatch", "SKU analysis", "Ads analysis",
  "Estimated profit", "Labels & barcodes", "Order scan", "Returns & claims",
  "Claim sheet", "GST", "Tax check", "Inventory", "Purchases", "Expenses",
  "Meesho stock", "Price update", "Fraud watch", "Team tasks", "Browser extension",
];

const Frame = ({ title, children }) => <div className="pub-frame" aria-label={`Sample of ${title}`} role="img"><header>{title}</header>{children}</div>;

function Sample({ kind }) {
  if (kind === "today") {
    return (
      <Frame title="Today">
        <StatGrid min={110}><Stat label="Net profit" value="₹1,84,320" tone="good" /><Stat label="Orders" value="1,264" /><Stat label="Claims paid" value="₹49,481" /></StatGrid>
        <List>
          <ListRow lead={<Icon name="truck" size={20} />} title="38 orders to send out today" sub="Labels are ready to print" right={<Badge tone="info">Dispatch</Badge>} />
          <ListRow lead={<Icon name="returns" size={20} />} title="3 claims close today" sub="Worth about ₹1,530" right={<Badge tone="bad">Last day</Badge>} />
          <ListRow lead={<Icon name="trendDown" size={20} />} title="2 SKUs are losing money" sub="Returns ate the margin" right={<Badge tone="warn">Pricing</Badge>} />
        </List>
      </Frame>
    );
  }
  if (kind === "profit") {
    return (
      <Frame title="Overview">
        <StatGrid min={110}><Stat label="Net profit" value="₹1,84,320" tone="good" /><Stat label="Settlement" value="₹9,42,110" /><Stat label="Returns" value="₹71,240" tone="bad" /></StatGrid>
        <div className="ui-card__body"><BarList format={(v) => inrShort(v)} rows={[{ label: "KURTI-COT-RED-M", value: 42180, tone: "good" }, { label: "SAREE-SLK-BLU-FS", value: 19640, tone: "good" }, { label: "DECOR-BRS-VAS-S", value: 4210, tone: "bad", sub: "Loss" }]} /></div>
      </Frame>
    );
  }
  if (kind === "claims") {
    return (
      <Frame title="Returns & claims">
        <StatGrid min={100}><Stat label="Open" value="22" tone="warn" /><Stat label="Approved" value="120" /><Stat label="Recovered" value="₹49,481" tone="good" /></StatGrid>
        <List>
          <ListRow title="KURTI-COT-RED-M" sub="Wrong item came back" right={<Badge tone="bad">Last day to claim</Badge>} />
          <ListRow title="SAREE-SLK-BLU-FS" sub="Damaged in transit" right={<Badge tone="warn">2 days left</Badge>} />
          <ListRow title="DECOR-BRS-VAS-S" sub="Claim approved" right={<Badge tone="good">₹511.56 paid</Badge>} />
        </List>
      </Frame>
    );
  }
  if (kind === "scan") {
    return (
      <Frame title="Order scan">
        <div className="ui-card__body"><Stack gap={10}>
          <Alert tone="good" title="Recorded">Shipped, and the marketplace says so too.</Alert>
          <Alert tone="bad" title="Do not ship">This order was cancelled.</Alert>
          <Alert tone="warn" title="Already scanned">This parcel was scanned before.</Alert>
          <p className="ui-small ui-muted">The camera stays on. Keep scanning, and each answer appears here.</p>
        </Stack></div>
      </Frame>
    );
  }
  return (
    <Frame title="Team tasks">
      <StatGrid min={110}><Stat label="Owed to Priya" value="₹120" tone="good" /><Stat label="Waiting for review" value="1" /></StatGrid>
      <Columns rowKey={(r) => r.sku} rows={[{ sku: "KURTI-COT-RED-S", ok: true }, { sku: "KURTI-COT-RED-M", ok: true }, { sku: "KURTI-COT-RED-L" }]} cols={[
        { label: "SKU", render: (r) => <Code>{r.sku}</Code> }, { label: "Status", nowrap: true, render: (r) => <StatusDot tone={r.ok ? "good" : "warn"}>{r.ok ? "Approved" : "Pending"}</StatusDot> }, { label: "Pay", num: true, render: (r) => (r.ok ? "₹60" : "—") },
      ]} />
    </Frame>
  );
}

const Ticks = ({ items }) => <ul className="pub-ticks">{items.map((t) => <li key={t}><Icon name="check" size={20} /><span>{t}</span></li>)}</ul>;

function SignupForm({ innerRef }) {
  const [form, setForm] = useState({
    name: "", business_name: "", phone: "", email: "",
    marketplaces: "", monthly_orders: "", message: "", company_website: "",
  });
  const [state, setState] = useState("idle");   // idle | sending | done | error
  const [error, setError] = useState("");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { setError("Please tell us your name."); return; }
    if (!form.phone.trim() && !form.email.trim()) {
      setError("Leave a phone number or an email so we can get back to you."); return;
    }
    setState("sending"); setError("");
    try {
      const res = await fetch("/api/auth/leads/", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (res.status === 429) { setState("error"); setError("Too many requests just now. Try again shortly, or message us on WhatsApp."); return; }
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setState("error");
        setError(d.detail || Object.values(d)[0] || "Something went wrong. WhatsApp us instead?");
        return;
      }
      setState("done");
    } catch {
      setState("error");
      setError("Couldn't reach the server. WhatsApp us instead?");
    }
  };

  if (state === "done") {
    return (
      <div ref={innerRef} id="signup"><Card>
        <EmptyState icon="check" title="Got it. We'll be in touch." action={<WhatsAppButton variant="primary">WhatsApp {WHATSAPP_DISPLAY}</WhatsAppButton>}>
          We'll set your account up and walk you through it. If you'd rather talk now, message us on WhatsApp.
        </EmptyState>
      </Card></div>
    );
  }

  const text = (key, label, more) => <Field label={label} required={key === "name"}><Input size="lg" value={form[key]} onChange={set(key)} {...more} /></Field>;
  return (
    <Card className="pub-form">
      <form ref={innerRef} id="signup" onSubmit={submit} noValidate>
        <h3>Get started</h3>
        <p style={{ margin: "6px 0 20px" }}>Tell us about your shop and we'll set you up. <b className="ui-good">Your first year is free</b>, with no card and no commitment.</p>
        <Stack gap={14}>
          <FieldGrid min={190}>
            {text("name", "Your name", { placeholder: "Vivek Garg", autoComplete: "name" })}
            {text("business_name", "Business name", { placeholder: "Rudam Enterprises", autoComplete: "organization" })}
            {text("phone", "WhatsApp number", { placeholder: "+91", inputMode: "tel", autoComplete: "tel" })}
            {text("email", "Email", { placeholder: "you@shop.com", type: "email", autoComplete: "email" })}
            {text("marketplaces", "Where do you sell?", { placeholder: "Meesho, Amazon, Flipkart" })}
            <Field label="Orders a month">
              <Select size="lg" value={form.monthly_orders} onChange={set("monthly_orders")}>
                <option value="">Choose</option>
                {["Under 500", "500 – 2,000", "2,000 – 10,000", "10,000+"].map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            </Field>
          </FieldGrid>
          <Field label="Anything specific?"><Textarea rows={2} value={form.message} onChange={set("message")} placeholder="What's costing you the most time right now?" /></Field>
          {/* Honeypot — invisible to people, irresistible to bots. */}
          <input className="pub-trap" value={form.company_website} onChange={set("company_website")} tabIndex={-1} autoComplete="off" aria-hidden="true" />
          {error && <Alert tone="bad">{error}</Alert>}
          <Button type="submit" variant="primary" size="lg" block loading={state === "sending"}>Claim my free year</Button>
          <p className="ui-small ui-muted" style={{ textAlign: "center" }}>Already have an account? <Link to="/login" className="ui-link">Sign in</Link></p>
        </Stack>
      </form>
    </Card>
  );
}

export default function LandingPage() {
  const signupRef = useRef(null);
  const toSignup = useGoToSignup();
  const location = useLocation();

  // Arriving from another public page (or a shared /#signup link) should land
  // on the form. Waits a frame so the section exists before scrolling to it.
  useEffect(() => {
    if (location.state?.scrollTo !== "signup" && location.hash !== "#signup") return;
    const id = requestAnimationFrame(() =>
      signupRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
    return () => cancelAnimationFrame(id);
  }, [location]);

  return (
    <PublicShell>
      <section className="pub-hero">
        <div className="pub-wrap">
          <div>
            <p className="pub-hero__for">For Meesho, Amazon and Flipkart sellers</p>
            <h1>Run the whole shop from one screen.</h1>
            <p className="pub-lead">
              Rudam Commerce OS turns your marketplace exports into real numbers: true profit per SKU, claims you'd
              otherwise miss, parcels that shouldn't ship, GST that reconciles, and a team you can pay for exactly what they finished.
            </p>
            <div className="ui-actions">
              <Button variant="primary" size="lg" href="#signup" onClick={toSignup}>Start free for a year</Button>
              <WhatsAppButton size="lg">Chat on WhatsApp</WhatsAppButton>
            </div>
            <div className="pub-counts">{[["21", "modules"], ["3", "marketplaces"], ["1", "place for all of it"]].map(([n, l]) => <div key={l}><b>{n}</b>{l}</div>)}</div>
          </div>
          <Sample kind="today" />
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap">
          <div className="pub-section__head">
            <h2>Everything a marketplace seller has to do</h2>
            <p>Not a dashboard bolted onto a spreadsheet. The daily jobs of packing, claiming, pricing, filing and paying, each with the numbers already worked out.</p>
          </div>
          {FEATURES.map((f) => (
            <div key={f.tag} className="pub-two">
              <div><div className="pub-two__tag">{f.tag}</div><h3>{f.title}</h3><p>{f.body}</p><Ticks items={f.points} /></div>
              <Sample kind={f.mock} />
            </div>
          ))}
        </div>
      </section>

      <section className="pub-section pub-section--tint">
        <div className="pub-wrap">
          <div className="pub-section__head" style={{ marginBottom: 28 }}>
            <h2>And everything else you'd otherwise keep in spreadsheets</h2>
            <p>All included, with no pricing per module, and free for your first year.</p>
          </div>
          <div className="pub-modules">{MODULES.map((m) => <span key={m}>{m}</span>)}</div>
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap pub-two">
          <div>
            <h2>Start with your own numbers, free for a year</h2>
            <p>Send us your details and we'll get you set up, usually the same day. Upload one month of exports and you'll see your real profit, the claims still open, and where the money went.</p>
            <Ticks items={[OFFER, "We set the account up for you", "Bring your existing exports, with nothing to enter again", "Talk to a person on WhatsApp, not a ticket queue"]} />
            <WhatsAppButton size="lg" style={{ marginTop: 22 }}>Or message {WHATSAPP_DISPLAY}</WhatsAppButton>
          </div>
          <SignupForm innerRef={signupRef} />
        </div>
      </section>
    </PublicShell>
  );
}
