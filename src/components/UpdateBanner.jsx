import { useEffect, useState } from "react";

// Notices when a newer build has been deployed and offers a reload.
//
// The build writes /version.json ({ version, build }); this checks it on
// launch, every few minutes while the app is visible, and whenever the app
// comes back to the foreground (an installed PWA can stay "open" for days).

const CHECK_EVERY_MS = 5 * 60_000;
const MIN_GAP_MS = 30_000;
const RELOAD_GUARD_KEY = "circl_chunk_reload_at";

async function fetchLatest() {
  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data.build === "string" ? data : null;
  } catch {
    return null; // offline, or the host returned index.html (old deploy)
  }
}

// After a deploy, an old tab's lazy imports point at chunk files that no
// longer exist. Vite reports that as vite:preloadError — reload into the new
// build instead of breaking (at most once a minute, to avoid a reload loop).
if (typeof window !== "undefined" && !import.meta.env.DEV) {
  window.addEventListener("vite:preloadError", e => {
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY)) || 0; } catch {}
    if (Date.now() - last < 60_000) return;
    try { sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now())); } catch {}
    e.preventDefault();
    window.location.reload();
  });
}

export default function UpdateBanner() {
  const [latest, setLatest] = useState(null);
  const [dismissed, setDismissed] = useState(null);

  useEffect(() => {
    if (import.meta.env.DEV) return;
    let lastCheck = 0;
    let cancelled = false;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastCheck < MIN_GAP_MS) return;
      lastCheck = Date.now();
      const data = await fetchLatest();
      if (!cancelled && data && data.build !== __BUILD_ID__) setLatest(data);
    };
    check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    const onVis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  if (!latest || dismissed === latest.build) return null;

  return (
    <div className="update-banner" role="status">
      <span className="update-banner-text">
        New version available{latest.version && latest.version !== __APP_VERSION__ ? ` · ${latest.version}` : ""}
      </span>
      <button type="button" className="update-banner-reload" onClick={() => window.location.reload()}>
        Reload
      </button>
      <button type="button" className="update-banner-close" aria-label="Dismiss" onClick={() => setDismissed(latest.build)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
    </div>
  );
}
