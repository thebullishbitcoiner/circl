import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import ListingCard from "./ListingCard.jsx";
import ListingDetailModal from "./ListingDetailModal.jsx";
import { getOutboxes } from "applesauce-core/helpers/mailboxes";
import { selectOptimalRelays, groupPubkeysByRelay } from "applesauce-core/helpers/relay-selection";
import { pool, eventStore, validRelays } from "../nostr.js";
import { DEFAULT_RELAYS } from "../constants.js";
import { LISTING_KIND, listingAddress, parseListing } from "../utils/listings.js";

const CHUNK = 100;
const MAX_OUTBOX_RELAYS = 15;   // extra relays opened to reach sellers' own relays
const MAX_RELAYS_PER_SELLER = 2;
const norm = u => u.replace(/\/+$/, "");

/** Listings from the people the user follows: the newest version of each, minus hidden, deleted and muted ones.
 *  Looks on the relays already connected and on each seller's own (NIP-65 outbox) relays. */
export default function SpendView({ follows, myPubkey, profiles, isMuted, onOpenProfile, onDismiss }) {
  const [events,   setEvents]   = useState([]);
  const [deleted,  setDeleted]  = useState(() => new Set());
  const [loading,  setLoading]  = useState(true);
  const [query,    setQuery]    = useState("");
  const [selected, setSelected] = useState(null);

  const authorsKey = useMemo(() => [...new Set(follows || [])].sort().join(","), [follows]);

  useEffect(() => {
    const authors = authorsKey ? authorsKey.split(",") : [];
    setEvents([]);
    setDeleted(new Set());
    if (!authors.length) { setLoading(false); return; }
    setLoading(true);

    const relays = pool.relays.size > 0 ? [...pool.relays.keys()] : DEFAULT_RELAYS;
    const queried = new Set(relays.map(norm));
    const authorSet = new Set(authors);
    const subs = [];
    let cancelled = false;
    let pending = 0;
    const done = () => { if (--pending <= 0 && !cancelled) setLoading(false); };

    const onListing = raw => {
      if (cancelled || raw.kind !== LISTING_KIND || !authorSet.has(raw.pubkey)) return;
      try { eventStore.add(raw); } catch {}
      setEvents(prev => prev.some(e => e.id === raw.id) ? prev : [...prev, raw]);
    };
    const onDeletion = raw => {
      if (cancelled || !authorSet.has(raw.pubkey)) return;
      const refs = raw.tags.filter(t => (t[0] === "a" || t[0] === "e") && t[1]).map(t => `${t[0]}:${t[1]}`);
      if (refs.length) setDeleted(prev => new Set([...prev, ...refs]));
    };
    const query = (urls, who, countLoading) => {
      for (let i = 0; i < who.length; i += CHUNK) {
        const chunk = who.slice(i, i + CHUNK);
        if (countLoading) pending++;
        subs.push(pool.group(urls, false).request([{ kinds: [LISTING_KIND], authors: chunk, limit: 500 }]).subscribe({
          next: onListing,
          complete: countLoading ? done : undefined,
          error: countLoading ? done : undefined,
        }));
        subs.push(pool.group(urls, false).request([{ kinds: [5], authors: chunk, "#k": [String(LISTING_KIND)] }]).subscribe({ next: onDeletion }));
      }
    };

    // 1) relays already connected
    query(relays, authors, true);

    // 2) each seller's own relays: fetch relay lists, pick a small set of relays that covers them
    const relayLists = new Map();
    for (const pk of authors) {
      const ev = eventStore.getReplaceable(10002, pk);
      if (ev) relayLists.set(pk, ev);
    }
    let listPending = 0;
    const queryOutboxes = () => {
      if (cancelled) return;
      const pointers = [];
      for (const [pk, ev] of relayLists) {
        const urls = validRelays(getOutboxes(ev)).filter(u => !queried.has(norm(u)));
        if (urls.length) pointers.push({ pubkey: pk, relays: urls });
      }
      if (!pointers.length) return;
      const chosen = selectOptimalRelays(pointers, { maxConnections: MAX_OUTBOX_RELAYS, maxRelaysPerUser: MAX_RELAYS_PER_SELLER });
      for (const [url, users] of Object.entries(groupPubkeysByRelay(chosen))) {
        queried.add(norm(url));
        query([url], users.map(u => u.pubkey), false);
      }
    };
    for (let i = 0; i < authors.length; i += CHUNK) {
      listPending++;
      const finish = () => { if (--listPending === 0) queryOutboxes(); };
      subs.push(pool.group(relays, false).request([{ kinds: [10002], authors: authors.slice(i, i + CHUNK) }]).subscribe({
        next: raw => {
          try { eventStore.add(raw); } catch {}
          const cur = relayLists.get(raw.pubkey);
          if (!cur || raw.created_at > cur.created_at) relayLists.set(raw.pubkey, raw);
        },
        complete: finish,
        error: finish,
      }));
    }
    return () => { cancelled = true; for (const s of subs) { try { s.unsubscribe(); } catch {} } };
  }, [authorsKey]);

  const listings = useMemo(() => {
    const newest = new Map();
    for (const ev of events) {
      const addr = listingAddress(ev);
      const cur = newest.get(addr);
      if (!cur || ev.created_at > cur.created_at) newest.set(addr, ev);
    }
    const out = [];
    for (const [addr, ev] of newest) {
      if (deleted.has(`a:${addr}`) || deleted.has(`e:${ev.id}`)) continue;
      if (isMuted?.(ev.pubkey)) continue;
      const l = parseListing(ev);
      if (l.isHidden) continue;
      out.push({ ev, gone: l.isSold || l.isSoldOut });
    }
    // Available first, then sold / sold out; newest first within each
    return out.sort((a, b) => (a.gone - b.gone) || (b.ev.created_at - a.ev.created_at)).map(x => x.ev);
  }, [events, deleted, isMuted]);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? listings.filter(ev => {
        const l = parseListing(ev);
        return [l.title, l.summary, l.location, l.hashtags.join(" "), ev.content].join(" ").toLowerCase().includes(q);
      })
    : listings;

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", padding: "14px 16px 12px", borderBottom: "1px solid var(--border)", position: "sticky", top: 0, background: "var(--bg)", zIndex: 1 }}>
        <button onClick={onDismiss}
          style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-muted)", padding: "0 10px 0 0", fontSize: 22, lineHeight: 1 }}>
          ‹
        </button>
        <div style={{ flex: 1, textAlign: "center", fontSize: 15, fontWeight: 600, color: "var(--text)", fontFamily: "'DM Sans',sans-serif" }}>Spend</div>
        <div style={{ width: 30 }} />
      </div>

      {listings.length > 0 && (
        <div style={{ padding: "12px 12px 0", position: "relative" }}>
          <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} style={{ position: "absolute", left: 21, top: "calc(50% + 6px)", transform: "translateY(-50%)", color: "var(--text-faint)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search listings…"
            style={{ width: "100%", boxSizing: "border-box", padding: "7px 10px 7px 28px", borderRadius: 20, border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: 13, fontFamily: "'DM Sans', sans-serif", outline: "none" }}
          />
        </div>
      )}

      {loading && listings.length === 0 ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0" }}>
          <div style={{ width: 18, height: 18, border: "2px solid var(--border)", borderTopColor: "var(--primary)", borderRadius: "50%", animation: "spin .7s linear infinite" }} />
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-title">{listings.length === 0 ? "No listings yet" : "No results"}</div>
          <div className="empty-state-sub">{listings.length === 0 ? "Listings from people you follow will appear here" : "Try a different search term"}</div>
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, padding: "12px 12px 24px" }}>
          {filtered.map(ev => (
            <ListingCard key={ev.id} event={ev} onSelect={setSelected} seller={ev.pubkey} profiles={profiles} />
          ))}
        </div>
      )}

      {selected && createPortal(
        <ListingDetailModal event={selected} profiles={profiles} myPubkey={myPubkey} onOpenProfile={onOpenProfile} onClose={() => setSelected(null)} />,
        document.body
      )}
    </div>
  );
}
