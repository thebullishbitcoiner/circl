import { useState, useEffect, useMemo } from "react";
import { isHexPubkey, normPubkey, nip19 } from "../utils.js";
import { getProfileContent } from "applesauce-core/helpers/profile";
import { pool, eventStore, relayUrls$ } from "../nostr.js";

const PRIORITY_COUNT = 32; // self + notification actors + first feed authors
const REST_DELAY_MS = 600;
// A profile fetch can miss even when the author really has one published —
// most often because it ran before our outbox relays finished connecting
// (the same relay-bootstrap race `useFollows`/`useFeed` guard against).
// Retry a bounded number of times with backoff instead of giving up for
// the rest of the session after a single attempt.
const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [5000, 20000];

// Module-scope: pubkey → attempt count so far (persists across remounts,
// reset only on a full page reload)
const _attempts = new Map();

// Module-scope: pending "rest" pubkeys batch, debounced
const _pendingRest = new Set();
let _restTimer = null;

function pubkeysToKey(pubkeys) {
  const seen = new Set();
  const out = [];
  for (const pk of pubkeys || []) {
    const n = normPubkey(pk);
    if (isHexPubkey(n) && !seen.has(n)) { seen.add(n); out.push(n); }
  }
  return out.join(",");
}

function normalizeProfilePubkey(pk) {
  const n = normPubkey(pk);
  if (isHexPubkey(n)) return n;
  if (typeof n === "string" && n.startsWith("npub1")) {
    try {
      const d = nip19.decode(n);
      if (d?.type === "npub" && isHexPubkey(d.data)) return normPubkey(d.data);
    } catch {}
  }
  return null;
}

/** Read a profile synchronously from EventStore's ReplaySubject(1) model. */
function profileFromStore(pk) {
  let val;
  const sub = eventStore.profile(pk).subscribe(v => { val = v; });
  sub.unsubscribe();
  return val;
}

function toProfileShape(k, data) {
  if (!data) return null;
  return {
    name: data.display_name || data.preferred_name || data.name || k.slice(0, 8),
    display_name: data.display_name || data.preferred_name || null,
    preferred_name: data.preferred_name || null,
    picture: data.picture ?? null,
    about: data.about ?? data.description ?? data.bio ?? "",
    nip05: data.nip05 ?? null,
    lud16: data.lud16 ?? null,
    lud06: data.lud06 ?? null,
    website: data.website ?? data.url ?? null,
    banner: data.banner ?? data.cover ?? data.header ?? null,
    clink_noffer: data.clink_noffer ?? data.clink_offer ?? data.noffer
      ?? Object.values(data).find(v => typeof v === "string" && v.startsWith("noffer1"))
      ?? null,
    _raw: data,
  };
}

const FETCH_CHUNK_SIZE = 50;

function scheduleRetry(pk) {
  const attempts = _attempts.get(pk) || 1;
  if (attempts >= MAX_ATTEMPTS) return;
  _attempts.set(pk, attempts + 1);
  const delay = RETRY_DELAYS_MS[attempts - 1] ?? RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
  setTimeout(() => {
    if (profileFromStore(pk)) return; // resolved via some other path meanwhile
    fetchBatch([pk]);
  }, delay);
}

function fetchBatch(pubkeys) {
  if (!pubkeys.length) return;
  // Chunk to stay within relay filter size limits. Uses the same reactive
  // relay-list pattern as useFollows/useFeed/useBookmarkedEvents — a static
  // snapshot of pool.relays here would miss outbox relays that connect a
  // moment later, which is exactly the class of bug this hook was hitting.
  for (let i = 0; i < pubkeys.length; i += FETCH_CHUNK_SIZE) {
    const chunk = pubkeys.slice(i, i + FETCH_CHUNK_SIZE);
    const found = new Set();
    pool.group(relayUrls$, false).request([{ kinds: [0], authors: chunk }]).subscribe({
      next: event => {
        eventStore.add(event);
        const k = normalizeProfilePubkey(event.pubkey);
        if (k) found.add(k);
      },
      complete: () => {
        for (const pk of chunk) if (!found.has(pk)) scheduleRetry(pk);
      },
      error: () => {
        for (const pk of chunk) scheduleRetry(pk);
      },
    });
  }
}

function flushRest() {
  _restTimer = null;
  if (_pendingRest.size) {
    fetchBatch([..._pendingRest]);
    _pendingRest.clear();
  }
}

export default function useProfiles({ pubkeys }) {
  const pubkeysKey = useMemo(() => pubkeysToKey(pubkeys), [pubkeys]);

  // Initialize synchronously from EventStore — avoids npub flash on remounts
  const [profiles, setProfiles] = useState(() => {
    const initial = {};
    for (const pk of pubkeysKey.split(",").filter(Boolean)) {
      const k = normalizeProfilePubkey(pk);
      if (!k) continue;
      const content = profileFromStore(k);
      if (content) initial[k] = toProfileShape(k, content);
    }
    return initial;
  });

  // Reactive updates: when any kind-0 is added to EventStore, update state.
  // Parse the inserted event itself rather than reading back through
  // eventStore.profile(): that model is cached (kept warm after a recent
  // lookup), and insert$ reaches us before the model has seen the new event —
  // so a profile that arrives right after a miss would read as still missing.
  // (insert$ only fires for a new winning version, so this event is current.)
  useEffect(() => {
    const sub = eventStore.insert$.subscribe(event => {
      if (event.kind !== 0) return;
      const k = normalizeProfilePubkey(event.pubkey);
      if (!k) return;
      const content = getProfileContent(event);
      if (!content) return;
      setProfiles(prev => ({ ...prev, [k]: toProfileShape(k, content) }));
    });
    return () => sub.unsubscribe();
  }, []);

  // When pubkeys list changes: sync cached profiles from EventStore + fetch missing ones
  useEffect(() => {
    if (!pubkeysKey) return;
    const list = pubkeysKey.split(",").filter(Boolean);

    // First pass: populate any newly visible pubkeys from EventStore cache (no relay needed)
    const fromStore = {};
    for (const pk of list) {
      const k = normalizeProfilePubkey(pk);
      if (!k) continue;
      const content = profileFromStore(k);
      if (content) fromStore[k] = toProfileShape(k, content);
    }
    if (Object.keys(fromStore).length > 0) {
      setProfiles(prev => ({ ...fromStore, ...prev }));
    }

    // Second pass: fetch pubkeys not yet fetched from relays
    // Priority profiles (first PRIORITY_COUNT by allPks order) → immediate, no debounce
    // Rest → batched with debounce that only resets when NEW pubkeys appear
    const priorityNew = [];

    for (let i = 0; i < list.length; i++) {
      const k = normalizeProfilePubkey(list[i]);
      if (!k || _attempts.has(k)) continue;
      _attempts.set(k, 1);

      if (i < PRIORITY_COUNT) {
        priorityNew.push(k);
      } else {
        _pendingRest.add(k);
        // Start the timer only if not already running — don't reset on each new key.
        // This ensures the batch fires 600ms after the *first* rest-batch pubkey appears,
        // not 600ms after the last, which would delay fetching indefinitely while the feed loads.
        if (!_restTimer) _restTimer = setTimeout(flushRest, REST_DELAY_MS);
      }
    }

    if (priorityNew.length) fetchBatch(priorityNew);
  }, [pubkeysKey]);

  return { profiles };
}
