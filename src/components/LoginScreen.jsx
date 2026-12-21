import { useState, useEffect, useRef } from "react";
import QRCode from "react-qr-code";

// NIP-46 remote signer login: scan a nostrconnect:// QR with a signer app
// (Amber, Primal, nsec.app…) or paste a bunker:// link.
function RemoteSignerPanel({ onBunkerLogin, onNostrConnect, status }) {
  const [tab, setTab] = useState("qr");
  const [connectUri, setConnectUri] = useState(null);
  const [bunker, setBunker] = useState("");
  const [copied, setCopied] = useState(false);
  const cancelRef = useRef(null);

  // A fresh pairing each time the QR tab is shown; stop waiting when it isn't
  useEffect(() => {
    if (tab !== "qr") return;
    const { uri, cancel } = onNostrConnect();
    setConnectUri(uri);
    cancelRef.current = cancel;
    return () => { cancel(); cancelRef.current = null; setConnectUri(null); };
  }, [tab, onNostrConnect]);

  const copy = async () => {
    try { await navigator.clipboard.writeText(connectUri); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch {}
  };

  const busy = status === "checking";
  return (
    <div className="login-remote">
      <div className="login-remote-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "qr"} className={tab === "qr" ? "is-active" : ""} onClick={() => setTab("qr")}>Scan QR</button>
        <button type="button" role="tab" aria-selected={tab === "bunker"} className={tab === "bunker" ? "is-active" : ""} onClick={() => setTab("bunker")}>Bunker link</button>
      </div>
      {tab === "qr" ? (
        <div className="login-remote-body">
          {connectUri && (
            <div className="login-remote-qr">
              <QRCode value={connectUri} size={196} bgColor="#ffffff" fgColor="#000000" level="M" style={{ display: "block" }} />
            </div>
          )}
          <div className="login-remote-hint">Scan with your signer app (Amber, Primal, nsec.app…) and approve. Circl logs you in once it connects.</div>
          <div className="login-remote-actions">
            <a className="login-remote-btn" href={connectUri || undefined}>Open signer app</a>
            <button type="button" className="login-remote-btn" onClick={copy} disabled={!connectUri}>{copied ? "Copied" : "Copy link"}</button>
          </div>
          <div className="login-remote-waiting" aria-live="polite">Waiting for your signer…</div>
        </div>
      ) : (
        <form className="login-remote-body" onSubmit={e => { e.preventDefault(); if (bunker.trim() && !busy) onBunkerLogin(bunker); }}>
          <input
            className="login-remote-input"
            type="text"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="bunker://…"
            aria-label="Bunker link"
            value={bunker}
            onChange={e => setBunker(e.target.value)}
          />
          <button type="submit" className="login-remote-btn login-remote-btn-primary" disabled={!bunker.trim() || busy}>
            {busy ? "Waiting for approval…" : "Connect"}
          </button>
          <div className="login-remote-hint">Paste the bunker:// link from your signer (nsec.app, Amber, nsecBunker…).</div>
        </form>
      )}
    </div>
  );
}

export default function LoginScreen({ onLogin, onBunkerLogin, onNostrConnect, status, error }) {
  const [showRemote, setShowRemote] = useState(false);
  const features = [
    { icon: "🎯", color: "#0EA5E9", bg: "rgba(14,165,233,.13)", title: "One Feed", desc: "Focused on keeping in touch with your follows" },
    { icon: "📡", color: "#6D28D9", bg: "rgba(109,40,217,.13)", title: "Advanced Relay Support", desc: "Configure different relay lists to ensure the best Nostr experience" },
    { icon: "🔒", color: "#3B82F6", bg: "rgba(59,130,246,.13)", title: "Private Bookmarks and Mutes", desc: "Encrypted via NIP-44" },
    { icon: "🤝", color: "#10B981", bg: "rgba(16,185,129,.13)", title: "Interactions", desc: "A dedicated \"Between Us\" profile tab to see past interactions" },
    { icon: "🌐", color: "#F59E0B", bg: "rgba(245,158,11,.13)", title: "Outbox Model", desc: "Promote decentralization by reading/writing from other users' configured relays" },
    { icon: "🎨", color: "#EC4899", bg: "rgba(236,72,153,.13)", title: "Express Yourself", desc: "GIFs and custom emojis supported throughout the app" },
  ];

  return (
    <div className="login-page">
      <section className="login-hero-section">
        <div className="login-topbar">
          <a className="login-topbar-logo home-logo-button" href="/" aria-label="Go to home">
            <img src="/circl-logo.svg" alt="" className="home-logo-mark" style={{ height: 26, width: "auto" }} />
            <span className="login-topbar-name">Circl</span>
          </a>
        </div>

        <div className="login-hero-content">
<h1 className="login-headline">
            Your circle.<br />
            <span className="login-headline-gradient">Your signal.</span><br />
            Nothing else.
          </h1>
          <p className="login-subhead">
            A client built to keep in touch with your circle.<br />No algorithm. No noise.
          </p>
          <button className="login-cta-btn" onClick={onLogin} disabled={status === "checking"}>
            {status === "checking" ? "Connecting…" : "Login with Nostr"}
          </button>
          {error && <div className="login-error">{error}</div>}
          <button type="button" className="login-remote-toggle" onClick={() => setShowRemote(v => !v)} aria-expanded={showRemote}>
            {showRemote ? "Hide remote signer" : "Use a remote signer (NIP-46)"}
          </button>
          {showRemote && <RemoteSignerPanel onBunkerLogin={onBunkerLogin} onNostrConnect={onNostrConnect} status={status} />}
          <div className="login-note">
            Log in with a NIP-07 extension like{" "}
            <a href="https://getalby.com/alby-extension" target="_blank" rel="noreferrer">Alby</a>,{" "}
            <a
              href="https://chromewebstore.google.com/detail/nos2x/kpgefcfmnafjgpblomihpgmejjdanjjp"
              target="_blank"
              rel="noreferrer"
            >
              nos2x
            </a>, or{" "}
            <a href="https://sidecar.top/" target="_blank" rel="noreferrer">Sidecar</a>, or a remote signer app like{" "}
            <a href="https://github.com/greenart7c3/Amber" target="_blank" rel="noreferrer">Amber</a> or{" "}
            <a href="https://nsec.app" target="_blank" rel="noreferrer">nsec.app</a>.
          </div>
        </div>

        <div className="login-scroll-hint">↓</div>
      </section>

      <section className="login-features-section">
        <h2 className="login-features-heading">What makes Circl different</h2>
        <div className="login-grid">
          {features.map((f, i) => (
            <div className="login-feat" key={i}>
              <div className="login-feat-icon" style={{ background: f.bg, color: f.color }}>{f.icon}</div>
              <div className="login-feat-title">{f.title}</div>
              <div className="login-feat-desc">{f.desc}</div>
            </div>
          ))}
        </div>
        <div className="login-version-footer">{__APP_VERSION__}</div>
      </section>
    </div>
  );
}
