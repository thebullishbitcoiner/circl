import { useState, useEffect, useCallback, useRef } from "react";
import { isHexPubkey, normPubkey } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";
import { fetchLatestList, listTagKey, createQueue } from "./listSync.js";

const PIN_LIST_KIND = 10001;
const CACHE_KEY = "circl_pins";
const PINNABLE_KINDS = [1, 1068, 6969];

export function readPinnedCache(pk) {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY))?.[pk] ?? null; } catch { return null; }
}
export function writePinnedCache(pk, items, created_at, events = []) {
  try {
    const store = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    store[pk] = { created_at, items, events };
    localStorage.setItem(CACHE_KEY, JSON.stringify(store));
  } catch {}
}
const readCache = readPinnedCache;

const pinIdsFromTags = tags => (tags || []).filter(t => t[0] === "e" && typeof t[1] === "string").map(t => t[1]);

export default function usePinnedNotes({ pubkey, signAndPublish } = {}) {
  const [items, setItems] = useState(() => {
    const pk = normPubkey(pubkey);
    return isHexPubkey(pk) ? (readCache(pk)?.items ?? []) : [];
  });
  const itemsRef = useRef(items);
  useEffect(() => { itemsRef.current = items; }, [items]);
  // created_at of the newest pin list this device has applied (relay or own publish)
  const knownRef = useRef(readCache(normPubkey(pubkey))?.created_at ?? 0);
  const queueRef = useRef(null);
  if (!queueRef.current) queueRef.current = createQueue();

  useEffect(() => {
    const pk = normPubkey(pubkey);
    if (!isHexPubkey(pk)) { setItems([]); return; }

    let cancelled = false;
    let generation = 0;

    const cached = readCache(pk);
    if (cached) {
      setItems(cached.items);
    } else {
      setItems([]);
    }

    let latestEvent = null;
    knownRef.current = cached?.created_at ?? 0;
    let processTimer = null;
    let loaded = !!cached;

    const process = () => {
      if (cancelled || !latestEvent) return;
      const gen = ++generation;
      const ev = latestEvent;
      if (ev.created_at <= knownRef.current) return;
      const ids = pinIdsFromTags(ev.tags);
      if (!cancelled && generation === gen) {
        setItems(ids);
        itemsRef.current = ids;
        writePinnedCache(pk, ids, ev.created_at, readCache(pk)?.events ?? []);
        knownRef.current = ev.created_at;
        loaded = true;
      }
    };

    const sub = pool.group(relayUrls$, false).subscription([{ kinds: [PIN_LIST_KIND], authors: [pk] }]).subscribe({
      next: raw => {
        if (raw.kind !== PIN_LIST_KIND) return;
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
      // successfully applied — otherwise this redundantly re-emits a new
      // (but content-identical) `items` array for no reason.
      if (latestEvent && latestEvent.created_at > knownRef.current) process();
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(processTimer);
      clearTimeout(cutoffTimer);
      sub.unsubscribe();
    };
  }, [pubkey]);

  // Applies one change to the newest pin list on relays (never to a possibly stale
  // local copy), then publishes. Every other tag in the list is kept as found.
  const writeChange = useCallback((id, want) => queueRef.current(async () => {
    const pk = normPubkey(pubkey);
    if (!signAndPublish || !isHexPubkey(pk)) throw new Error("Sign in to update pin list");
    const latest = await fetchLatestList(PIN_LIST_KIND, pk, { knownCreatedAt: knownRef.current });
    let tags = [...(latest?.tags ?? [])];
    const k = listTagKey(["e", id]);
    const has = tags.some(t => listTagKey(t) === k);
    if (want && !has) tags = [...tags, ["e", id]];
    if (!want && has) tags = tags.filter(t => listTagKey(t) !== k);
    let result = latest;
    if (want !== has) result = await signAndPublish({ kind: PIN_LIST_KIND, content: latest?.content ?? "", tags });
    const ids = pinIdsFromTags(tags);
    itemsRef.current = ids;
    setItems(ids);
    if (result?.created_at) {
      knownRef.current = Math.max(knownRef.current, result.created_at);
      writePinnedCache(pk, ids, result.created_at, readCache(pk)?.events ?? []);
    }
  }), [signAndPublish, pubkey]);

  // Optimistic UI, then the real read-modify-write; on failure show the list as it was
  const applyChange = useCallback(async (id, want) => {
    const prev = itemsRef.current;
    const without = prev.filter(x => x !== id);
    const optimistic = want ? [...without, id] : without;
    itemsRef.current = optimistic;
    setItems(optimistic);
    try { await writeChange(id, want); }
    catch (e) { itemsRef.current = prev; setItems(prev); throw e; }
  }, [writeChange]);

  const pinNote = useCallback(
    async event => {
      if (!PINNABLE_KINDS.includes(event?.kind) || !event?.id) return;
      await applyChange(event.id, true);
    },
    [applyChange]
  );

  const unpinNote = useCallback(
    async event => {
      if (!event?.id) return;
      await applyChange(event.id, false);
    },
    [applyChange]
  );

  const togglePin = useCallback(
    async event => {
      if (itemsRef.current.includes(event?.id)) return unpinNote(event);
      return pinNote(event);
    },
    [pinNote, unpinNote]
  );

  const isPinned = useCallback(
    event => {
      if (!PINNABLE_KINDS.includes(event?.kind) || !event?.id) return false;
      return items.includes(event.id);
    },
    [items]
  );

  return { pinnedIds: items, pinNote, unpinNote, togglePin, isPinned };
}
