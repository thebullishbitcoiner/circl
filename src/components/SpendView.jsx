import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import ListingCard from "./ListingCard.jsx";
import ListingDetailModal from "./ListingDetailModal.jsx";
import { getOutboxes } from "applesauce-core/helpers/mailboxes";
import { selectOptimalRelays, groupPubkeysByRelay } from "applesauce-core/helpers/relay-selection";
import { pool, eventStore, validRelays } from "../nostr.js";
import { DEFAULT_RELAYS } from "../constants.js";
import { LISTING_KIND, listingAddress, parseListing, getBtcRates, priceInSats, priceKind } from "../utils/listings.js";

const CHUNK = 100;
const MAX_OUTBOX_RELAYS = 15;   // extra relays opened to reach sellers' own relays
const MAX_RELAYS_PER_SELLER = 2;
const norm = u => u.replace(/\/+$/, "");

const PREFS_KEY = "circl_spend_prefs_v1";
const SORTS = [
  { id: "newest",     label: "Newest" },
  { id: "oldest",     label: "Oldest" },
  { id: "price-asc",  label: "Price: low to high" },
  { id: "price-desc", label: "Price: high to low" },
];
const NO_FILTERS = { availableOnly: false, priceIn: "", format: "", maxSats: "", tags: [] };
function readPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
    return { view: p.view === "list" ? "list" : "grid", sort: SORTS.some(s => s.id === p.sort) ? p.sort : "newest" };
  } catch { return { view: "grid", sort: "newest" }; }
}

const GridIcon = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" />
  </svg>
);
const ListIcon = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <line x1="9" y1="6" x2="21" y2="6" /><line x1="9" y1="12" x2="21" y2="12" /><line x1="9" y1="18" x2="21" y2="18" />
    <circle cx="4" cy="6" r="1.2" /><circle cx="4" cy="12" r="1.2" /><circle cx="4" cy="18" r="1.2" />
  </svg>
);
const FilterIcon = () => (
  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3" />
  </svg>
);

function Chip({ active, onClick, children }) {
  return <button type="button" className={`search-filter-chip${active ? " active" : ""}`} onClick={onClick}>{children}</button>;
}

/** Listings from the people the user follows: the newest version of each, minus hidden, deleted and muted ones.
 *  Looks on the relays already connected and on each seller's own (NIP-65 outbox) relays. */
export default function SpendView({ follows, myPubkey, profiles, isMuted, onOpenProfile, onDismiss }) {
  const [events,   setEvents]   = useState([]);
  const [deleted,  setDeleted]  = useState(() => new Set());
  const [loading,  setLoading]  = useState(true);
  const [query,    setQuery]    = useState("");
  const [selected, setSelected] = useState(null);
  const [prefs,    setPrefs]    = useState(readPrefs);
  const [filters,  setFilters]  = useState(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [rates,    setRates]    = useState({});

  const setPref = patch => setPrefs(prev => {
    const next = { ...prev, ...patch };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch {}
    return next;
  });
  const setFilter = patch => setFilters(prev => ({ ...prev, ...patch }));

  // Exchange rates let fiat and bitcoin prices be compared (sort, max price)
  const needRates = prefs.sort.startsWith("price") || !!filters.maxSats;
  useEffect(() => {
    if (!needRates) return;
    let live = true;
    getBtcRates().then(r => { if (live) setRates(r); });
    return () => { live = false; };
  }, [needRates]);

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
      const text = [l.title, l.summary, l.location, l.hashtags.join(" "), ev.content].join(" ").toLowerCase();
      out.push({ ev, l, text, gone: l.isSold || l.isSoldOut, tags: l.hashtags.map(t => t.toLowerCase()) });
    }
    return out;
  }, [events, deleted, isMuted]);

  // Most used hashtags across the listings, offered as filter chips
  const topTags = useMemo(() => {
    const count = new Map();
    for (const x of listings) for (const t of new Set(x.tags)) if (t) count.set(t, (count.get(t) || 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([t]) => t);
  }, [listings]);

  const activeFilters = (filters.availableOnly ? 1 : 0) + (filters.priceIn ? 1 : 0) + (filters.format ? 1 : 0)
    + (filters.maxSats ? 1 : 0) + (filters.tags.length ? 1 : 0);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const max = Number(filters.maxSats);
    const rows = [];
    for (const x of listings) {
      if (q && !x.text.includes(q)) continue;
      if (filters.availableOnly && x.gone) continue;
      if (filters.priceIn && priceKind(x.l.price) !== filters.priceIn) continue;
      if (filters.format && x.l.format !== filters.format) continue;
      if (filters.tags.length && !filters.tags.some(t => x.tags.includes(t))) continue;
      const sats = priceInSats(x.l.price, rates);
      if (filters.maxSats && max > 0 && !(sats !== null && sats <= max)) continue;
      rows.push({ ...x, sats });
    }
    const byPrice = dir => (a, b) => {
      if (a.sats === null && b.sats === null) return b.ev.created_at - a.ev.created_at;
      if (a.sats === null) return 1;          // unpriced / unconvertible last
      if (b.sats === null) return -1;
      return dir * (a.sats - b.sats) || b.ev.created_at - a.ev.created_at;
    };
    const cmp = prefs.sort === "oldest" ? (a, b) => a.ev.created_at - b.ev.created_at
      : prefs.sort === "price-asc" ? byPrice(1)
      : prefs.sort === "price-desc" ? byPrice(-1)
      : (a, b) => b.ev.created_at - a.ev.created_at;
    // Sold / sold out always after what's still available
    return rows.sort((a, b) => (a.gone - b.gone) || cmp(a, b)).map(x => x.ev);
  }, [listings, query, filters, rates, prefs.sort]);

  const toggleTag = t => setFilter({ tags: filters.tags.includes(t) ? filters.tags.filter(x => x !== t) : [...filters.tags, t] });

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
        <>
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
          <div className="spend-toolbar">
            <button type="button" className={`spend-tool-btn${filtersOpen || activeFilters ? " active" : ""}`} onClick={() => setFiltersOpen(v => !v)} aria-expanded={filtersOpen}>
              <FilterIcon /> Filters{activeFilters ? ` · ${activeFilters}` : ""}
            </button>
            <select className="spend-sort" value={prefs.sort} onChange={e => setPref({ sort: e.target.value })} aria-label="Sort">
              {SORTS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <div style={{ flex: 1 }} />
            <div className="spend-view-toggle" role="group" aria-label="View">
              <button type="button" className={prefs.view === "grid" ? "active" : ""} onClick={() => setPref({ view: "grid" })} aria-label="Grid view" aria-pressed={prefs.view === "grid"}><GridIcon /></button>
              <button type="button" className={prefs.view === "list" ? "active" : ""} onClick={() => setPref({ view: "list" })} aria-label="List view" aria-pressed={prefs.view === "list"}><ListIcon /></button>
            </div>
          </div>
          {filtersOpen && (
            <div className="spend-filters">
              <div>
                <div className="spend-filter-label">Availability</div>
                <div className="spend-filter-chips">
                  <Chip active={!filters.availableOnly} onClick={() => setFilter({ availableOnly: false })}>All</Chip>
                  <Chip active={filters.availableOnly} onClick={() => setFilter({ availableOnly: true })}>Available</Chip>
                </div>
              </div>
              <div>
                <div className="spend-filter-label">Priced in</div>
                <div className="spend-filter-chips">
                  <Chip active={!filters.priceIn} onClick={() => setFilter({ priceIn: "" })}>Any</Chip>
                  <Chip active={filters.priceIn === "bitcoin"} onClick={() => setFilter({ priceIn: "bitcoin" })}>Bitcoin</Chip>
                  <Chip active={filters.priceIn === "fiat"} onClick={() => setFilter({ priceIn: "fiat" })}>Fiat</Chip>
                </div>
              </div>
              <div>
                <div className="spend-filter-label">Type</div>
                <div className="spend-filter-chips">
                  <Chip active={!filters.format} onClick={() => setFilter({ format: "" })}>Any</Chip>
                  <Chip active={filters.format === "physical"} onClick={() => setFilter({ format: "physical" })}>Physical</Chip>
                  <Chip active={filters.format === "digital"} onClick={() => setFilter({ format: "digital" })}>Digital</Chip>
                </div>
              </div>
              <div>
                <div className="spend-filter-label">Max price</div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <input className="spend-filter-input" type="text" inputMode="numeric" placeholder="No limit" value={filters.maxSats}
                    onChange={e => setFilter({ maxSats: e.target.value.replace(/[^0-9]/g, "") })} aria-label="Max price in sats" />
                  <span style={{ fontSize: 12, color: "var(--text-muted)", fontFamily: "'DM Sans',sans-serif" }}>sats</span>
                </div>
              </div>
              {topTags.length > 0 && (
                <div>
                  <div className="spend-filter-label">Tags</div>
                  <div className="spend-filter-chips">
                    {topTags.map(t => <Chip key={t} active={filters.tags.includes(t)} onClick={() => toggleTag(t)}>#{t}</Chip>)}
                  </div>
                </div>
              )}
              {activeFilters > 0 && (
                <button type="button" onClick={() => setFilters(NO_FILTERS)}
                  style={{ alignSelf: "flex-start", background: "none", border: "none", padding: 0, color: "var(--primary)", fontSize: 13, fontFamily: "'DM Sans',sans-serif", cursor: "pointer" }}>
                  Clear filters
                </button>
              )}
            </div>
          )}
        </>
      )}

      {loading && listings.length === 0 ? (
        <div style={{ display: "flex", justifyContent: "center", padding: "40px 0" }}>
          <div style={{ width: 18, height: 18, border: "2px solid var(--border)", borderTopColor: "var(--primary)", borderRadius: "50%", animation: "spin .7s linear infinite" }} />
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-title">{listings.length === 0 ? "No listings yet" : "No results"}</div>
          <div className="empty-state-sub">{listings.length === 0 ? "Listings from people you follow will appear here" : activeFilters ? "Try a different search term or fewer filters" : "Try a different search term"}</div>
        </div>
      ) : prefs.view === "list" ? (
        <div style={{ margin: "12px 12px 24px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, overflow: "hidden" }}>
          {shown.map(ev => (
            <ListingCard key={ev.id} event={ev} onSelect={setSelected} seller={ev.pubkey} profiles={profiles} layout="list" />
          ))}
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, padding: "12px 12px 24px" }}>
          {shown.map(ev => (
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
