import { pool, eventStore } from "../nostr.js";
import { DEFAULT_RELAYS } from "../constants.js";

// Read-before-write for the user's replaceable lists (bookmarks, pins).
//
// An edit must apply to the newest copy of the list, not to whatever this device
// last saw: otherwise changes made elsewhere (another device or client, or while
// the list was still loading) get silently overwritten. So right before a write,
// ask every connected relay (plus the defaults) for the list again and take the
// newest of that, the local store (which holds anything this device just
// published) and nothing else.
//
// Refuses (throws) rather than guess when it can't be sure:
//   • no relay answered at all;
//   • this device has seen a newer list (knownCreatedAt) than any relay returned,
//     meaning the real latest list is somewhere we can't currently reach.
export async function fetchLatestList(kind, pubkey, { knownCreatedAt = 0, timeoutMs = 6000 } = {}) {
  const relays = [...new Set([...DEFAULT_RELAYS, ...pool.relays.keys()])];
  let newest = eventStore.getReplaceable(kind, pubkey) ?? null;
  let answered = 0;

  await Promise.all(relays.map(url => new Promise(resolve => {
    let sub = null;
    const timer = setTimeout(() => { sub?.unsubscribe(); resolve(); }, timeoutMs);
    const finish = () => { clearTimeout(timer); resolve(); };
    try {
      sub = pool.relay(url).request([{ kinds: [kind], authors: [pubkey] }], { timeout: timeoutMs }).subscribe({
        next: ev => {
          if (ev?.kind !== kind || ev.pubkey !== pubkey) return;
          if (!newest || ev.created_at > newest.created_at) newest = ev;
        },
        // EOSE: this relay gave a real answer (even if it holds no list)
        complete: () => { answered++; finish(); },
        error: finish,
      });
    } catch { finish(); }
  })));

  if (newest) eventStore.add(newest);
  // Even with a copy in memory, no answer means a newer list may be out there
  // (and the publish would most likely not get through either).
  if (!answered) {
    throw new Error("Couldn't reach your relays to load your current list. Please try again.");
  }
  if (knownCreatedAt && (newest?.created_at ?? 0) < knownCreatedAt) {
    throw new Error("Couldn't load your latest list from your relays. Please try again in a moment.");
  }
  return newest;
}

/** Identity of a list tag for add/remove/dedupe: its type and value. */
export function listTagKey(tag) {
  if (!Array.isArray(tag) || typeof tag[0] !== "string" || typeof tag[1] !== "string") return null;
  return `${tag[0]}:${tag[1]}`;
}

/** Runs async jobs one at a time, so overlapping edits each build on the last. */
export function createQueue() {
  let tail = Promise.resolve();
  return job => {
    const run = tail.then(job, job);
    tail = run.catch(() => {});
    return run;
  };
}
