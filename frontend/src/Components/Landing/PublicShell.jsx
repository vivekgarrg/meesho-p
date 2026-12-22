import React from "react";
import { Button, Icon } from "../../ui";
import { Link, useNavigate, useLocation } from "react-router-dom";
import { Logo } from "../../shell/Logo";
import "./public.css";

/*
 * What every page a signed-out visitor can reach has around it: the offer, the
 * menu and the footer. The login page has it too, so someone who presses "Sign
 * in" without an account is one click from the front page or a conversation.
 *
 * Uses the app's own look (ui/) and nothing else of the app.
 */

export const WHATSAPP = "918273343222";
export const WHATSAPP_DISPLAY = "+91 82733 43222";
export const WA_LINK = `https://wa.me/${WHATSAPP}?text=${encodeURIComponent(
  "Hi! I'd like to know more about Rudam Commerce OS."
)}`;
export const OFFER = "First year free for sellers joining now";

const outside = { target: "_blank", rel: "noreferrer" };
export const WhatsAppButton = ({ children, ...rest }) => <Button href={WA_LINK} icon="chat" {...outside} {...rest}>{children}</Button>;

/**
 * Jump to the signup form, from anywhere in the public site.
 *
 * A plain <Link to="/#signup"> does not work: React Router owns navigation and
 * does not scroll to hash targets, so on the landing page it re-renders the
 * same route and nothing moves at all. From the login page the form isn't even
 * mounted yet, so the scroll has to wait for the landing page to render —
 * hence the state flag rather than a timer, which would race the render.
 */
export function useGoToSignup() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return (e) => {
    e?.preventDefault();
    if (pathname === "/") {
      document.getElementById("signup")?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      navigate("/", { state: { scrollTo: "signup" } });
    }
  };
}

/** Wraps any public page in the shared frame. */
export default function PublicShell({ children }) {
  const goToSignup = useGoToSignup();
  return (
    <div className="pub">
      <p className="pub-offer"><b>{OFFER}.</b> <span>No card, cancel anytime.</span></p>
      <header className="pub-head">
        <div className="pub-wrap">
          <Link to="/" className="pub-brand"><Logo size={32} /><span>Rudam <span>Commerce OS</span></span></Link>
          <nav className="ui-actions" aria-label="Main">
            <WhatsAppButton variant="quiet" className="pub-head__wa" aria-label={`WhatsApp ${WHATSAPP_DISPLAY}`}>{WHATSAPP_DISPLAY}</WhatsAppButton>
            <Button to="/login">Sign in</Button>
            <Button variant="primary" href="/#signup" onClick={goToSignup}>Get started</Button>
          </nav>
        </div>
      </header>
      <main className="pub-main">{children}</main>
      <footer className="pub-foot">
        <div className="pub-wrap">
          <div><b>Rudam Commerce OS</b><p>Profit, returns, claims, GST and dispatch in one place. {OFFER}.</p></div>
          <nav aria-label="Footer"><Link to="/">Home</Link><Link to="/login">Sign in</Link><a href={WA_LINK} {...outside}>WhatsApp {WHATSAPP_DISPLAY}</a></nav>
        </div>
      </footer>
      <a className="pub-fab" href={WA_LINK} {...outside} aria-label="Chat on WhatsApp" title="Chat on WhatsApp"><Icon name="chat" size={26} /></a>
    </div>
  );
}
