import React, { useState, useEffect, useCallback } from "react";
import { Link } from "react-router-dom";
import { API, C, S, btn } from "../App";

/**
 * On every page: each Flipkart Seller Hub login of this person's businesses that
 * is logged out (GET flipkart-seller/login-state/). The server logs in again by
 * itself when Flipkart ends a session — straight in when Flipkart allows, else
 * the OTP is sent to the phone, and sent again while nobody enters it. Admins
 * enter the OTP right here (or have a new one sent); others are asked to tell
 * an admin. Nothing shows when every login is open, or for whoever can't open
 * the Flipkart page.
 */

const at = (iso) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) : "");
const since = (iso) => {
  if (!iso) return "";
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export default function FlipkartLoginBanner() {
  const [d, setD] = useState(null);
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
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 18 }}>
      {d.accounts.map((a) => <Row key={a.business} a={a} admin={d.is_admin} reload={load} />)}
    </div>
  );
}

function Row({ a, admin, reload }) {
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
      if (!res.ok) setMsg({ bad: true, text: r.error || "That didn't work — try again." });
      else if (key === "otp") { setOtp(""); setMsg({ text: "Logged in to Flipkart again ✓" }); }
      else setMsg({ text: r.result === "logged_in" ? "Logged in again — no OTP was needed ✓" : "A new OTP was sent to the phone." });
      await reload();
    } catch { setMsg({ bad: true, text: "Network error." }); }
    finally { setBusy(null); }
  };

  const text = waiting
    ? <>An OTP was sent to the phone ({a.username}) {since(a.otp_sent_at)}. Enter it to log in again.</>
    : refused
      ? <>Flipkart refused the login{a.message ? `: ${a.message.replace(/^Flipkart refused the login:\s*/, "")}` : ""}.</>
      : <>Flipkart ended the session {since(a.logged_out_at)}{a.message && /Couldn't log in again/.test(a.message) ? ` — ${a.message}` : " — sending a new OTP to the phone…"}</>;

  return (
    <div role="alert" style={{
      display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 14px", borderRadius: 10,
      background: C.redLight, border: `1px solid ${C.redBorder}`, fontSize: 13, color: C.gray800,
    }}>
      <span aria-hidden style={{ fontSize: 18 }}>🔑</span>
      <div style={{ display: "flex", flexDirection: "column", gap: 2, flex: "1 1 280px", minWidth: 0 }}>
        <b style={{ color: C.red }}>Flipkart is logged out — {a.business_name}</b>
        <span>
          {text} Nothing is read, accepted or printed for its Flipkart orders until then.
          {waiting && a.next_otp_at && <span style={{ color: C.gray500 }}> If it isn't entered, a new OTP is sent by itself at {at(a.next_otp_at)}.</span>}
        </span>
        {msg && <span style={{ fontWeight: 700, color: msg.bad ? C.red : C.green }}>{msg.text}</span>}
      </div>
      {admin ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {waiting && (
            <form onSubmit={(e) => { e.preventDefault(); post("otp", "otp/", { otp }); }} style={{ display: "flex", gap: 8 }}>
              <input value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric"
                autoComplete="one-time-code" placeholder="OTP" aria-label={`Flipkart OTP for ${a.business_name}`}
                style={{ ...S.inp, width: 110, fontFamily: "monospace", letterSpacing: ".15em", fontSize: 15, padding: "7px 10px" }} />
              <button type="submit" disabled={!!busy || otp.length < 4} style={btn("primary", "sm")}>{busy === "otp" ? "Checking…" : "Log in"}</button>
            </form>
          )}
          {refused
            ? <Link to="/flipkart-seller" style={{ ...btn("ghost", "sm"), textDecoration: "none" }}>Log in on Flipkart Seller Hub</Link>
            : <button type="button" onClick={() => post("resend", "resend/")} disabled={!!busy} style={btn("ghost", "sm")}>
                {busy === "resend" ? "Sending…" : waiting ? "Send OTP again" : "Send OTP now"}
              </button>}
        </div>
      ) : (
        <span style={{ fontSize: 12.5, color: C.gray600 }}>Ask an admin to enter the OTP.</span>
      )}
    </div>
  );
}
