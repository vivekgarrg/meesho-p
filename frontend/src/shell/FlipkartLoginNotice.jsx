import React, { useCallback, useEffect, useState } from "react";
import { Button, Icon, Input } from "../ui";
import { Link } from "react-router-dom";
import { API } from "../lib/apiBase";

/**
 * On every page: each Flipkart Seller Hub login of this person's businesses that
 * is logged out (GET flipkart-seller/login-state/). The server logs in again by
 * itself when Flipkart ends a session — straight in when Flipkart allows, else
 * the OTP is sent to the phone, and sent again while nobody enters it. Admins
 * enter the OTP right here (or have a new one sent); others are asked to tell
 * an admin. Nothing shows when every login is open, or for whoever can't open
 * the Flipkart page.
 *
 * One line, so it never pushes the page away; it opens by itself for an admin
 * while an OTP is waiting to be entered.
 */

const at = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
const since = (iso) => {
  if (!iso) return "";
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export function FlipkartLoginNotice() {
  const [d, setD] = useState(null);
  const [choice, setChoice] = useState(null); // null until someone opens or shuts it
  const load = useCallback(async () => {
    const res = await fetch(`${API}/flipkart-seller/login-state/`).catch(() => null);
    setD(res?.ok ? await res.json().catch(() => null) : null);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [load]);

  if (!d?.accounts?.length) return null;
  const waiting = d.accounts.some((a) => a.status === "OTP_SENT");
  const open = choice ?? (waiting && d.is_admin);
  return (
    <div className="sh-login" role="alert">
      <button type="button" className="sh-login__head" aria-expanded={open} onClick={() => setChoice(!open)}>
        <Icon name="key" size={18} />
        <span><b>Flipkart is logged out</b> for {d.accounts.map((a) => a.business_name).join(" and ")}{waiting && !open ? (d.is_admin ? ". An OTP is waiting to be entered." : ". An OTP was sent.") : ""}</span>
        <Icon name={open ? "up" : "down"} size={18} />
      </button>
      {open && d.accounts.map((a) => <Login key={a.business} a={a} admin={d.is_admin} reload={load} />)}
    </div>
  );
}

function Login({ a, admin, reload }) {
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState(null);
  const waiting = a.status === "OTP_SENT";
  const refused = a.status === "FAILED";

  const post = async (key, path, body) => {
    setBusy(key); setMsg(null);
    try {
      const res = await fetch(`${API}/flipkart-seller/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ business: a.business, ...body }),
      });
      const r = await res.json().catch(() => ({}));
      if (!res.ok) setMsg({ bad: true, text: r.error || "That didn't work. Try again." });
      else if (key === "otp") { setOtp(""); setMsg({ text: "Logged in to Flipkart again." }); }
      else setMsg({ text: r.result === "logged_in" ? "Logged in again. No OTP was needed." : "A new OTP was sent to the phone." });
      await reload();
    } catch { setMsg({ bad: true, text: "Couldn't reach the server. Check your connection." }); }
    finally { setBusy(null); }
  };

  const text = waiting
    ? <>An OTP was sent to the phone ({a.username}) {since(a.otp_sent_at)}. Enter it to log in again.</>
    : refused
      ? <>Flipkart refused the login, so no OTP was sent{a.message ? `: ${a.message.replace(/^Flipkart refused the login( \(no OTP sent\))?:\s*/, "")}` : ""}.</>
      : <>Flipkart ended the session {since(a.logged_out_at)}{a.message && /Couldn't log in again/.test(a.message) ? `. ${a.message}` : ". A new OTP is being sent to the phone."}</>;

  return (
    <div className="sh-login__row">
      <div>
        <b>{a.business_name}:</b> {text} Nothing is read, accepted or printed for its Flipkart orders until then.
        {waiting && a.next_otp_at && <span className="ui-muted"> If it isn't entered, a new OTP is sent by itself at {at(a.next_otp_at)}.</span>}
        {msg && <div className={msg.bad ? "ui-bad" : "ui-good"} style={{ fontWeight: 600 }}>{msg.text}</div>}
      </div>
      {admin ? (
        <div className="ui-actions">
          {waiting && (
            <form onSubmit={(e) => { e.preventDefault(); post("otp", "otp/", { otp }); }}>
              <Input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" mono size="sm"
                autoComplete="one-time-code" placeholder="OTP" aria-label={`Flipkart OTP for ${a.business_name}`} style={{ width: 104 }} />
              <Button type="submit" variant="primary" size="sm" disabled={!!busy || otp.length < 4} loading={busy === "otp"}>Log in</Button>
            </form>
          )}
          <Button size="sm" onClick={() => post("resend", "resend/")} disabled={!!busy} loading={busy === "resend"}>
            {waiting || refused ? "Send OTP again" : "Send OTP now"}
          </Button>
          {refused && <Link to="/flipkart-seller">Logins</Link>}
        </div>
      ) : <span className="ui-muted">Ask an admin to enter the OTP.</span>}
    </div>
  );
}
