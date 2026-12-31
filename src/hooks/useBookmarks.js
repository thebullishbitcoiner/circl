import { useState, useEffect, useCallback, useRef } from "react";
import { isHexPubkey, normPubkey, hasNip44, hasNip04, decryptListContent } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";
import { fetchLatestList, listTagKey, createQueue } from "./listSync.js";

const BOOKMARK_LIST_KIND = 10003;
const CACHE_KEY = "circl_bookmarks";

export function bookmarkTagFromEvent(event) {
  if (!event?.id || !event.pubkey) return null;
  const pk = normPubkey(event.pubkey);
  if (!isHexPubkey(pk)) return null;
  if (event.kind === 30023) {
    const d = event.tags?.find(t => t[0] === "d")?.[1];
    if (d) return ["a", `30023:${pk}:${d}`];
  }
  return ["e", event.id];
}

export function bookmarkKey(tag) {
  if (!tag || tag.length < 2 || typeof tag[0] !== "string" || typeof tag[1] !== "string") return null;
  if (tag[0] === "e") return `e:${tag[1]}`;
  if (tag[0] === "a") return `a:${tag[1]}`;
  return null;
}

// Decrypts a bookmark list's private items, retrying (a signer can transiently
// fail under concurrent load). Returns the array, or null if it couldn't.
async function decryptBookmarkItems(ev, isCancelled = () => false) {
  const content = (ev?.content || "").trim();
  if (!content) return [];
  // On mobile the signer may not be injected yet — wait up to 3 s
  if (!hasNip44() && !hasNip04()) {
    for (let i = 0; i < 6 && !hasNip44() && !hasNip04(); i++) {
      await new Promise(r => setTimeout(r, 500));
      if (isCancelled()) return null;
    }
  }
  if (!hasNip44() && !hasNip04()) return null;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt > 0) await new Promise(r => setTimeout(r, 700 * attempt));
    if (isCancelled()) return null;
    const plain = await decryptListContent(ev.pubkey, content);
    if (plain) {
      try {
        const parsed = JSON.parse(plain);
        return Array.isArray(parsed) ? parsed.filter(Array.isArray) : null;
      } catch { return null; }
    }
  }
  return null;
}

function mergeBookmarkTags(decryptedTags, publicEventTags) {
  const out = [];
  const seen = new Set();
  const push = t => {
    const k = bookmarkKey(t);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };
  if (Array.isArray(decryptedTags)) for (const t of decryptedTags) { if (Array.isArray(t)) push(t); }
  for (const t of publicEventTags || []) { if (t[0] === "e" || t[0] === "a") push(t); }
  return out;
}

// Cache stores decrypted bookmark tags + public key set per account
function readCache(pk) {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY))?.[pk] ?? null; } catch { return null; }
}
function writeCache(pk, items, publicKeys, created_at) {
  try {
    const store = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    store[pk] = { created_at, items, publicKeys: [...publicKeys] };
    localStorage.setItem(CACHE_KEY, JSON.stringify(store));
  } catch {}
}

export default function useBookmarks({ pubkey, signAndPublish, refreshKey = 0 } = {}) {
  const [items, setItems] = useState(() => {
    const pk = normPubkey(pubkey);
    return isHexPubkey(pk) ? (readCache(pk)?.items ?? []) : [];
  });
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  // created_at of the newest list this device has applied (relay or own publish).
  // A write refuses to go ahead if relays only return something older.
  const knownRef = useRef(readCache(normPubkey(pubkey))?.created_at ?? 0);
  const queueRef = useRef(null);
  if (!queueRef.current) queueRef.current = createQueue();

  useEffect(() => {
    const pk = normPubkey(pubkey);
    if (!isHexPubkey(pk)) { setItems([]); return; }

    let cancelled = false;
    let generation = 0;

    // Restore from decrypted cache immediately — no relay round-trip or crypto needed
    const cached = readCache(pk);
    if (cached) {
      setItems(cached.items);
    } else {
      setItems([]);
    }

    let latestEvent = null;
    knownRef.current = cached?.created_at ?? 0;
    let processTimer = null;
    let bgRetryCount = 0;
    let loaded = !!cached;

    const process = async () => {
      if (cancelled || !latestEvent) return;
      const gen = ++generation;
      const ev = latestEvent;
      if (ev.created_at <= knownRef.current) return;

      const decrypted = await decryptBookmarkItems(ev, () => cancelled || generation !== gen);
      if (cancelled || generation !== gen) return;
      if (!decrypted) {
        // Don't let a failed decrypt clobber a known-good list with an empty one —
        // keep whatever's already showing (cache or prior state). Self-heal with a
        // couple of delayed background retries instead of requiring a manual refresh.
        // (Writes don't depend on this: they re-fetch and decrypt the list themselves.)
        if (!cancelled && bgRetryCount < 2) {
          bgRetryCount++;
          setTimeout(() => { if (!cancelled) process(); }, 5000);
        }
        return;
      }
      if (!cancelled && generation === gen && ev.created_at > knownRef.current) {
        const merged = mergeBookmarkTags(decrypted, ev.tags);
        setItems(merged);
        itemsRef.current = merged;
        writeCache(pk, merged, [], ev.created_at);
        knownRef.current = ev.created_at;
        loaded = true;
      }
    };

    const sub = pool.group(relayUrls$, false).subscription([{ kinds: [BOOKMARK_LIST_KIND], authors: [pk] }]).subscribe({
      next: raw => {
        if (raw.kind !== BOOKMARK_LIST_KIND) return;
        eventStore.add(raw);
        if (!cancelled && raw.created_at > Math.max(knownRef.current, latestEvent?.created_at ?? 0)) {
          latestEvent = raw;
          clearTimeout(processTimer);
          processTimer = setTimeout(process, 300);
        }
      },
      // Only show empty on a subscription error if we never got a real
      // answer at all — a relay disconnecting *after* successfully
      // delivering the list (normal for a long-lived subscription) must not
      // clobber data that's already loaded and showing.
      error: () => { if (!cancelled && !loaded) setItems([]); },
    });

    const cutoffTimer = setTimeout(() => {
      sub.unsubscribe();
      // Only reprocess if the current latestEvent hasn't already been
      // successfully applied — otherwise this redundantly re-decrypts and
      // re-emits a new (but content-identical) `items` array, which ripples
      // into anything downstream keyed on that reference (e.g. the bookmarks
      // screen's event-resolution effect tearing down and restarting).
      if (latestEvent && latestEvent.created_at > knownRef.current) process();
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(processTimer);
      clearTimeout(cutoffTimer);
      sub.unsubscribe();
    };
  }, [pubkey, refreshKey]);

  // Applies one change to the newest list on relays (never to a possibly stale
  // local copy), then publishes. want: true → make sure `tag` is bookmarked,
  // false → make sure it isn't. Every other entry is kept exactly as found,
  // including kinds of bookmark circl doesn't display (hashtags, URLs, …).
  // Existing public entries stay public; new ones go in the encrypted part.
  const writeChange = useCallback((tag, want) => queueRef.current(async () => {
    const pk = normPubkey(pubkey);
    if (!signAndPublish || !isHexPubkey(pk)) throw new Error("Sign in to sync bookmarks");
    if (!hasNip44()) throw new Error("Your wallet does not support NIP-44 (update the extension)");
    const k = listTagKey(tag);
    if (!k) return;

    const latest = await fetchLatestList(BOOKMARK_LIST_KIND, pk, { knownCreatedAt: knownRef.current });
    let publicTags = [...(latest?.tags ?? [])];
    let privateTags = [];
    if ((latest?.content || "").trim()) {
      const dec = await decryptBookmarkItems(latest);
      if (!dec) throw new Error("Couldn't decrypt your bookmark list, so it wasn't changed. Please try again.");
      privateTags = dec;
    }

    const has = publicTags.some(t => listTagKey(t) === k) || privateTags.some(t => listTagKey(t) === k);
    if (want && !has) privateTags = [...privateTags, tag];
    if (!want && has) {
      publicTags = publicTags.filter(t => listTagKey(t) !== k);
      privateTags = privateTags.filter(t => listTagKey(t) !== k);
    }

    let result = latest;
    if (want !== has) {
      const content = privateTags.length > 0
        ? await window.nostr.nip44.encrypt(pk, JSON.stringify(privateTags))
        : "";
      result = await signAndPublish({ kind: BOOKMARK_LIST_KIND, content, tags: publicTags });
    }
    const merged = mergeBookmarkTags(privateTags, publicTags);
    itemsRef.current = merged;
    setItems(merged);
    if (result?.created_at) {
      knownRef.current = Math.max(knownRef.current, result.created_at);
      writeCache(pk, merged, [], result.created_at);
    }
  }), [signAndPublish, pubkey]);

  // Optimistic UI, then the real read-modify-write; on failure show the list as it was
  const applyChange = useCallback(async (tag, want) => {
    const k = bookmarkKey(tag);
    if (!k) return;
    const prev = itemsRef.current;
    const without = prev.filter(t => bookmarkKey(t) !== k);
    const optimistic = want ? [...without, tag] : without;
    itemsRef.current = optimistic;
    setItems(optimistic);
    try { await writeChange(tag, want); }
    catch (e) { itemsRef.current = prev; setItems(prev); throw e; }
  }, [writeChange]);

  const toggle = useCallback(
    async event => {
      const tag = bookmarkTagFromEvent(event);
      const k = bookmarkKey(tag);
      if (!k) return;
      // Intent comes from what the user sees: bookmarked → remove, else add
      const shown = itemsRef.current.some(t => bookmarkKey(t) === k);
      await applyChange(tag, !shown);
    },
    [applyChange]
  );

  // Removes a raw bookmark tag directly by key, for entries that never resolved to
  // an event (e.g. an unsupported addressable kind) and so have no event object to
  // derive the tag from via toggle()/bookmarkTagFromEvent.
  const removeTag = useCallback(
    async tag => {
      if (!bookmarkKey(tag)) return;
      await applyChange(tag, false);
    },
    [applyChange]
  );

  const isBookmarked = useCallback(
    event => {
      if (!event?.id) return false;
      const t = bookmarkTagFromEvent(event);
      const k = bookmarkKey(t);
      if (!k) return false;
      return items.some(x => bookmarkKey(x) === k);
    },
    [items]
  );

  return { toggle, isBookmarked, bookmarkItems: items, nip44Bookmarks: hasNip44(), removeTag };
}
