import { useState, useEffect, useRef, useCallback } from "react";
import { parseBolt11Msats, isHexPubkey, zapperPubkeyFromKind9735, zapCommentFromKind9735, isQuoteRepost, directReplyParentId, directReplyParentCoord } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";

// metaSub below shares one 500-event budget across every note from every
// followed author, so on an active feed any single note's reaction/zap count
// is frequently truncated until its thread is opened (which does a dedicated
// per-note "#e" fetch). This sweep periodically re-runs that same dedicated
// fetch for notes already loaded into the feed, so cards show accurate
// counts without requiring a visit to the thread.
const STATS_BACKFILL_INTERVAL_MS = 5_000;
const STATS_BACKFILL_CHUNK = 100;

// 1111 (NIP-22 comments) is included so replyCount() sees replies to kind-1
// posts that clients like Amethyst now publish as comments instead of kind 1
// — App.jsx's root-post filter already excludes them from rendering as cards.
const MAIN_FEED_KINDS = [1, 6, 16, 9802, 30023, 1068, 6969, 31922, 31923, 30311, 9041, 1111];

function compareFeedEventsDesc(a, b) {
  const ta = Number(a?.created_at) || 0;
  const tb = Number(b?.created_at) || 0;
  if (tb !== ta) return tb - ta;
  const ia = a?.id ?? "";
  const ib = b?.id ?? "";
  return ia < ib ? 1 : ia > ib ? -1 : 0;
}

function sortFeedEventsChronological(events) {
  return [...events].sort(compareFeedEventsDesc);
}

export default function useFeed({ follows, feedKinds, setLocalReaction, addLocalZap, addLocalRepost, addLocalReply }) {
  // User-selected display kinds (from useFeedFilterSettings), falling back to the
  // full known set. 1 and 1111 are always fetched so replyCount() stays accurate
  // even when "Notes" is filtered out of the rendered feed.
  const enabledKinds = (feedKinds && feedKinds.length) ? feedKinds : MAIN_FEED_KINDS;
  const subKinds = [...new Set([...enabledKinds, 1, 1111])];
  const subKindsKey = subKinds.join(",");
  const [events, setEvents] = useState([]);
  // `follows` starts empty regardless of any cache (App mounts once before
  // useFollows's own state has a chance to resolve), so an initializer keyed
  // off it here would still race the same way. Default to loading and only
  // clear it once the effect below has an actual answer — either events
  // start arriving, or `authors` turns out to be genuinely empty.
  const [loading, setLoading] = useState(true);
  const seen = useRef(new Set());
  // pubkey → { ids: Set<eventId>, addrs: Set<"kind:pubkey:d"> }
  const [deletionMap, setDeletionMap] = useState(new Map());

  const eventsRef = useRef(events);
  useEffect(() => { eventsRef.current = events; }, [events]);

  // Pull-to-refresh / resume: bumping refreshTick re-opens every subscription
  // (which also reconnects relays the OS dropped while the PWA was suspended)
  // without clearing what's already on screen. refresh() resolves once the
  // new subscription delivers its first event, or after a timeout.
  const [refreshTick, setRefreshTick] = useState(0);
  const refreshWaiters = useRef([]);
  const feedKeyRef = useRef(null);
  const settleRefresh = useCallback(() => {
    const waiters = refreshWaiters.current;
    refreshWaiters.current = [];
    for (const w of waiters) w();
  }, []);
  const refresh = useCallback(() => new Promise(resolve => {
    refreshWaiters.current.push(resolve);
    setRefreshTick(t => t + 1);
  }), []);

  useEffect(() => {
    const authors = (follows || []).filter(isHexPubkey);
    const feedKey = `${authors.join(",")}|${subKindsKey}`;
    const soft = feedKeyRef.current === feedKey;
    feedKeyRef.current = feedKey;
    if (!authors.length) {
      // Genuinely nothing to fetch for (e.g. a brand new account that follows
      // no one yet) — resolve loading instead of leaving it stuck forever.
      setLoading(false);
      setEvents([]);
      settleRefresh();
      return;
    }
    if (!soft) {
      setLoading(true);
      setEvents([]);
      setDeletionMap(new Map());
      seen.current = new Set();
    }
    const refreshTimer = setTimeout(settleRefresh, 6000);

    const since = Math.floor(Date.now() / 1000) - 60 * 60 * 48;

    // Pre-fetch profiles for all follows in parallel with the feed so names are
    // ready before (or immediately as) feed events render. Chunked to 50 per
    // request to stay within relay filter size limits.
    const CHUNK = 50;
    const profileSubs = [];
    for (let i = 0; i < authors.length; i += CHUNK) {
      const chunk = authors.slice(i, i + CHUNK);
      profileSubs.push(
        pool.group(relayUrls$, false).request([{ kinds: [0], authors: chunk }]).subscribe({
          next: event => eventStore.add(event),
        })
      );
    }

    const activeKinds = subKindsKey.split(",").map(Number);
    const mainSub = pool.group(relayUrls$, false).subscription([{ kinds: activeKinds, authors, since, limit: 300 }]).subscribe({
      next: raw => {
        if (!MAIN_FEED_KINDS.includes(raw.kind)) return;
        eventStore.add(raw);
        settleRefresh();
        if (seen.current.has(raw.id)) return;
        seen.current.add(raw.id);
        setEvents(prev => sortFeedEventsChronological([raw, ...prev]));
        setLoading(false);
      },
    });

    const deleteSub = pool.group(relayUrls$, false).subscription([{ kinds: [5], authors, since }]).subscribe({
      next: raw => {
        if (raw.kind !== 5) return;
        const newIds = raw.tags.filter(t => t[0] === "e" && t[1]).map(t => t[1]);
        const newAddrs = raw.tags.filter(t => t[0] === "a" && t[1]).map(t => t[1]);
        if (!newIds.length && !newAddrs.length) return;
        setDeletionMap(prev => {
          const next = new Map(prev);
          const existing = next.get(raw.pubkey) ?? { ids: new Set(), addrs: new Set() };
          next.set(raw.pubkey, {
            ids: new Set([...existing.ids, ...newIds]),
            addrs: new Set([...existing.addrs, ...newAddrs]),
          });
          return next;
        });
      },
    });

    // Simulate EOSE timeout so loading clears if no events arrive
    const eoseTimer = setTimeout(() => setLoading(false), 10000);

    const handleMetaEvent = raw => {
      eventStore.add(raw);
      if (raw.kind === 7) {
        const targetId = raw.tags.find(t => t[0] === "e")?.[1];
        if (targetId && raw.content) {
          setLocalReaction?.(targetId, raw.pubkey, raw.content === "+" ? "💜" : raw.content, { id: raw.id, tags: raw.tags });
        }
      }
      if (raw.kind === 9735) {
        const targetId = raw.tags.find(t => t[0] === "e")?.[1];
        const bolt11 = raw.tags.find(t => t[0] === "bolt11")?.[1];
        if (targetId && bolt11) {
          const msats = parseBolt11Msats(bolt11);
          const descTag = raw.tags.find(t => t[0] === "description");
          let comment = "";
          if (descTag) {
            try { comment = JSON.parse(descTag[1]).content || ""; } catch {}
          }
          const zapper = zapperPubkeyFromKind9735(raw) ?? raw.pubkey;
          addLocalZap?.(targetId, { id: raw.id, zapper, amount: msats, comment });
        }
      }
    };

    const metaSub = pool.group(relayUrls$, false).subscription(
      [
        { kinds: [7], "#p": authors, since, limit: 500 },
        { kinds: [9735], "#p": authors, since, limit: 500 },
      ]
    ).subscribe({ next: handleMetaEvent });

    // Reposts/quotes are handled separately from handleMetaEvent because,
    // unlike reactions/zaps, kind-6/quote events from *followed* authors are
    // also fetched live by mainSub and rendered as their own feed cards. A
    // repost/quote from anyone else (found only via this backfill's "#e"/"#q"
    // sweep) must NOT be added to `events`, or it would start rendering as an
    // unrelated top-level card in the feed. It only feeds the local repost
    // ledger, which repostAndQuoteCount() unions with `events` by id so nothing
    // already counted from the live stream is double-counted.
    // Resolve an addressable "kind:pubkey:d" coordinate to a feed event's version id.
    const idForCoord = coord => {
      if (!coord) return null;
      for (const e of eventsRef.current) {
        if (e.kind >= 30000 && e.kind < 40000
          && `${e.kind}:${e.pubkey}:${e.tags?.find(t => t[0] === "d")?.[1] ?? ""}` === coord) return e.id;
      }
      return null;
    };

    const handleBackfillEvent = raw => {
      const isRepost = raw.kind === 6 || raw.kind === 16;
      const isQuote = raw.kind === 1 && raw.tags?.some(t => t[0] === "q");
      if (isRepost || isQuote) {
        eventStore.add(raw);
        const targetId = isRepost
          ? (raw.tags.find(t => t[0] === "e")?.[1] ?? idForCoord(raw.tags.find(t => t[0] === "a")?.[1]))
          : raw.tags.find(t => t[0] === "q")?.[1];
        if (targetId) addLocalRepost?.(targetId, { id: raw.id, pubkey: raw.pubkey, kind: raw.kind });
        return;
      }
      // Replies from authors outside `follows` are never fetched by mainSub, so
      // this is the only place cards can learn about them without a thread visit.
      // Not merged into `events` (same reasoning as reposts above) — only feeds
      // the local reply-count ledger.
      if ((raw.kind === 1 || raw.kind === 1111 || raw.kind === 1244) && !isQuoteRepost(raw)) {
        const targetId = directReplyParentId(raw) ?? idForCoord(directReplyParentCoord(raw));
        if (targetId) {
          eventStore.add(raw);
          addLocalReply?.(targetId, { id: raw.id, pubkey: raw.pubkey });
          return;
        }
      }
      // Reactions / zaps that only carry an "a" coordinate (no "e").
      if ((raw.kind === 7 || raw.kind === 9735) && !raw.tags.some(t => t[0] === "e")) {
        const targetId = idForCoord(raw.tags.find(t => t[0] === "a")?.[1]);
        if (targetId) {
          eventStore.add(raw);
          if (raw.kind === 7 && raw.content) {
            setLocalReaction?.(targetId, raw.pubkey, raw.content === "+" ? "💜" : raw.content, { id: raw.id, tags: raw.tags });
          } else if (raw.kind === 9735) {
            const bolt11 = raw.tags.find(t => t[0] === "bolt11")?.[1];
            if (bolt11) addLocalZap?.(targetId, { id: raw.id, zapper: zapperPubkeyFromKind9735(raw) ?? raw.pubkey, amount: parseBolt11Msats(bolt11), comment: zapCommentFromKind9735(raw) ?? "" });
          }
          return;
        }
      }
      handleMetaEvent(raw);
    };

    // Stats backfill sweep — see STATS_BACKFILL_INTERVAL_MS comment above.
    // Runs dedicated "#e"/"#q" fetches (no shared limit) for whatever notes
    // are currently loaded into the feed, so reaction/zap/repost/quote/reply
    // counts are already accurate by the time a card scrolls into view instead
    // of only resolving when its thread is opened.
    const backfilled = new Set();
    const backfillSubs = [];
    const backfillTick = () => {
      const ids = eventsRef.current.map(e => e.id).filter(id => !backfilled.has(id));
      if (!ids.length) return;
      for (const id of ids) backfilled.add(id);
      for (let i = 0; i < ids.length; i += STATS_BACKFILL_CHUNK) {
        const chunk = ids.slice(i, i + STATS_BACKFILL_CHUNK);
        backfillSubs.push(
          pool.group(relayUrls$, false).request([
            { kinds: [6, 16, 7, 9735, 1, 1111, 1244], "#e": chunk },
            { kinds: [1], "#q": chunk },
          ]).subscribe({ next: handleBackfillEvent })
        );
      }
      // Addressable feed items (emoji sets, …) get interactions tagged by their
      // "kind:pubkey:d" coordinate rather than the version id.
      const coords = eventsRef.current
        .filter(e => e.kind >= 30000 && e.kind < 40000)
        .map(e => `${e.kind}:${e.pubkey}:${e.tags?.find(t => t[0] === "d")?.[1] ?? ""}`)
        .filter(c => !backfilled.has(c));
      for (const c of coords) backfilled.add(c);
      for (let i = 0; i < coords.length; i += STATS_BACKFILL_CHUNK) {
        const chunk = coords.slice(i, i + STATS_BACKFILL_CHUNK);
        backfillSubs.push(
          pool.group(relayUrls$, false).request([
            { kinds: [16, 7, 9735, 1111, 1244], "#a": chunk },
          ]).subscribe({ next: handleBackfillEvent })
        );
      }
    };
    const firstBackfill = setTimeout(backfillTick, 1500);
    const backfillInterval = setInterval(backfillTick, STATS_BACKFILL_INTERVAL_MS);

    return () => {
      clearTimeout(refreshTimer);
      clearTimeout(eoseTimer);
      clearTimeout(firstBackfill);
      clearInterval(backfillInterval);
      for (const s of profileSubs) s.unsubscribe();
      for (const s of backfillSubs) s.unsubscribe();
      mainSub.unsubscribe();
      metaSub.unsubscribe();
      deleteSub.unsubscribe();
    };
  }, [(follows || []).filter(isHexPubkey).join(","), subKindsKey, refreshTick]);

  const prependEvent = useCallback(e => {
    if (!e || !MAIN_FEED_KINDS.includes(e.kind) || seen.current.has(e.id)) return;
    seen.current.add(e.id);
    setEvents(prev => sortFeedEventsChronological([e, ...prev]));
  }, []);

  const isDeleted = useCallback((event) => {
    if (!event) return false;
    const record = deletionMap.get(event.pubkey);
    if (!record) return false;
    if (record.ids.has(event.id)) return true;
    if (event.kind >= 30000 && event.kind < 40000) {
      const d = event.tags?.find(t => t[0] === "d")?.[1] ?? "";
      if (record.addrs.has(`${event.kind}:${event.pubkey}:${d}`)) return true;
    }
    return false;
  }, [deletionMap]);

  return { events, loading, prependEvent, isDeleted, refresh };
}
