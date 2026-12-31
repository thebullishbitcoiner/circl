import { useState, useEffect, useCallback, useRef } from "react";
import { isHexPubkey, normPubkey } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";
import { fetchLatestList, createQueue } from "./listSync.js";

// Last-known follow list per account, seeded synchronously so the feed can
// start fetching immediately on load instead of waiting on a relay round-trip
// for the user's own kind:3 every single time (mirrors the profile cache in
// nostr.js). The live fetch below still runs and corrects this if it's stale.
const CACHE_KEY = "circl_follows_cache_v1";

function readCache(pk) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    return all[pk] || null; // { follows: string[], rawEvent } | null
  } catch { return null; }
}
function writeCache(pk, follows, rawEvent) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
    all[pk] = { follows, rawEvent };
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {}
}

const followsFromTags = tags => {
  const out = [];
  for (const t of tags || []) {
    if (t[0] !== "p") continue;
    const pk = normPubkey(t[1]);
    if (isHexPubkey(pk) && !out.includes(pk)) out.push(pk);
  }
  return out;
};

export default function useFollows({ pubkey, signAndPublish }) {
  const [follows, setFollows] = useState(() => (isHexPubkey(pubkey) ? readCache(pubkey)?.follows : null) ?? []);
  const followsRef = useRef(follows);
  useEffect(() => { followsRef.current = follows; }, [follows]);
  // App mounts once with pubkey still null (before session restore/login
  // resolves), so an initializer keyed off pubkey/cache here would just
  // capture that stale null forever — it only runs at true mount, not on
  // every prop change. Defaulting to true and only clearing it once the
  // effect below actually resolves for the current pubkey avoids a
  // "loaded and empty" flash on every load while that catches up.
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  // created_at of the newest follow list this device has applied (relay or own
  // publish). A write refuses to go ahead if relays only return something older.
  const knownRef = useRef(0);
  const queueRef = useRef(null);
  if (!queueRef.current) queueRef.current = createQueue();

  const refresh = useCallback(() => setRefreshKey(k => k + 1), []);

  useEffect(() => {
    if (!isHexPubkey(pubkey)) { setLoading(false); knownRef.current = 0; return; }
    setLoading(true);

    const cached = readCache(pubkey);
    if (cached?.follows) {
      setFollows(cached.follows);
      followsRef.current = cached.follows;
    }
    // (own publishes write the cache, so this never goes below them)
    knownRef.current = cached?.rawEvent?.created_at || 0;

    const sub = pool.group(relayUrls$, false).request([{ kinds: [3], authors: [pubkey], limit: 1 }]).subscribe({
      next: raw => {
        if (raw.kind !== 3 || raw.pubkey !== pubkey) return;
        eventStore.add(raw);
        if ((raw.created_at || 0) <= knownRef.current) return;
        knownRef.current = raw.created_at;
        const pks = followsFromTags(raw.tags);
        setFollows(pks);
        followsRef.current = pks;
        writeCache(pubkey, pks, raw);
      },
      complete: () => setLoading(false),
      error: () => setLoading(false),
    });

    return () => sub.unsubscribe();
  }, [pubkey, refreshKey]);

  // Applies one change to the newest follow list on relays (never to a possibly
  // stale local copy), then publishes. Every other entry (hashtags, relay hints,
  // pet names, the legacy relay JSON in content) is kept exactly as found.
  // If no follow list can be found at all, nothing is published: starting a new
  // one from scratch would wipe a list that lives on relays we can't reach.
  const writeChange = useCallback((targetPk, want) => queueRef.current(async () => {
    if (!signAndPublish || !isHexPubkey(pubkey)) throw new Error("Sign in to follow people");
    const latest = await fetchLatestList(3, pubkey, { knownCreatedAt: knownRef.current });
    if (!latest) throw new Error("Couldn't find your follow list on your relays, so nothing was changed.");

    const has = latest.tags.some(t => t[0] === "p" && normPubkey(t[1]) === targetPk);
    let result = latest;
    if (want !== has) {
      const tags = want
        ? [...latest.tags, ["p", targetPk]]
        : latest.tags.filter(t => !(t[0] === "p" && normPubkey(t[1]) === targetPk));
      result = await signAndPublish({ kind: 3, tags, content: latest.content ?? "" });
    }
    const pks = followsFromTags(result.tags);
    setFollows(pks);
    followsRef.current = pks;
    knownRef.current = Math.max(knownRef.current, result.created_at || 0);
    writeCache(pubkey, pks, result);
  }), [signAndPublish, pubkey]);

  // Optimistic UI, then the real read-modify-write; on failure undo just this change
  const applyChange = useCallback(async (targetPk, want) => {
    const norm = normPubkey(targetPk);
    if (!isHexPubkey(norm)) return;
    const shown = followsRef.current.includes(norm);
    if (shown === want) return;
    const optimistic = want ? [...followsRef.current, norm] : followsRef.current.filter(pk => pk !== norm);
    followsRef.current = optimistic;
    setFollows(optimistic);
    try { await writeChange(norm, want); }
    catch (e) {
      const cur = followsRef.current.filter(pk => pk !== norm);
      const reverted = want ? cur : [...cur, norm];
      followsRef.current = reverted;
      setFollows(reverted);
      throw e;
    }
  }, [writeChange]);

  const follow = useCallback(targetPk => applyChange(targetPk, true), [applyChange]);
  const unfollow = useCallback(targetPk => applyChange(targetPk, false), [applyChange]);

  return { follows, loading, follow, unfollow, refresh };
}
