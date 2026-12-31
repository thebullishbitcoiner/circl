import { useState, useEffect, useCallback, useRef } from "react";
import { isHexPubkey, normPubkey, hasNip44, hasNip04, decryptListContent } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";
import { fetchLatestList, createQueue } from "./listSync.js";

const MUTE_LIST_KIND = 10000;
const CACHE_KEY = "circl_mutes";

function readCache(pk) {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY))?.[pk] ?? null; } catch { return null; }
}

function writeCache(pk, data, created_at) {
  try {
    const store = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    store[pk] = { created_at, ...data };
    localStorage.setItem(CACHE_KEY, JSON.stringify(store));
  } catch {}
}

function parseMuteTags(tags) {
  const pubkeys = [], hashtags = [], words = [], threads = [];
  for (const t of tags) {
    if (!Array.isArray(t) || !t[1]) continue;
    if (t[0] === "p" && isHexPubkey(normPubkey(t[1]))) {
      const norm = normPubkey(t[1]);
      if (!pubkeys.includes(norm)) pubkeys.push(norm);
    } else if (t[0] === "t") {
      const norm = t[1].toLowerCase().replace(/^#/, "");
      if (norm && !hashtags.includes(norm)) hashtags.push(norm);
    } else if (t[0] === "word") {
      const norm = t[1].toLowerCase();
      if (norm && !words.includes(norm)) words.push(norm);
    } else if (t[0] === "e") {
      if (!threads.includes(t[1])) threads.push(t[1]);
    }
  }
  return { pubkeys, hashtags, words, threads };
}

function mergeUniq(a, b) {
  const out = [...a];
  for (const x of b) if (!out.includes(x)) out.push(x);
  return out;
}

function combine(publicTags, privateTags) {
  const pub = parseMuteTags(publicTags || []);
  const priv = parseMuteTags(privateTags || []);
  return {
    pubkeys: mergeUniq(priv.pubkeys, pub.pubkeys),
    hashtags: mergeUniq(priv.hashtags, pub.hashtags),
    words: mergeUniq(priv.words, pub.words),
    threads: mergeUniq(priv.threads, pub.threads),
  };
}

// Identity of a mute entry, matched the same way the list is displayed
// (hashtags/words case-insensitive, pubkeys normalised), so unmuting "bitcoin"
// also removes a "Bitcoin" entry another client stored.
function muteKey(tag) {
  if (!Array.isArray(tag) || typeof tag[0] !== "string" || typeof tag[1] !== "string") return null;
  const [type, v] = tag;
  if (type === "p") return `p:${normPubkey(v)}`;
  if (type === "t") return `t:${v.toLowerCase().replace(/^#/, "")}`;
  if (type === "word") return `word:${v.toLowerCase()}`;
  if (type === "e") return `e:${v.toLowerCase()}`;
  return `${type}:${v}`;
}

// Decrypts a mute list's private entries, retrying (a signer can be slow to
// inject on mobile, or transiently fail). Returns an array of tags ([] when the
// list has no private part), or null if it couldn't be read. The legacy Circl
// format (an array of pubkey strings) is converted to p tags.
async function decryptMuteTags(ev, isCancelled = () => false) {
  const content = (ev?.content || "").trim();
  if (!content) return [];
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
        if (!Array.isArray(parsed)) return null;
        const out = [];
        for (const x of parsed) {
          if (Array.isArray(x)) out.push(x);
          else if (typeof x === "string" && isHexPubkey(normPubkey(x))) out.push(["p", normPubkey(x)]);
        }
        return out;
      } catch { return null; }
    }
  }
  return null;
}

export default function useMutes({ pubkey, signAndPublish } = {}) {
  const cached0 = readCache(normPubkey(pubkey));

  const [mutes, setMutes] = useState(cached0?.pubkeys ?? []);
  const [hashtags, setHashtags] = useState(cached0?.hashtags ?? []);
  const [words, setWords] = useState(cached0?.words ?? []);
  const [threads, setThreads] = useState(cached0?.threads ?? []);
  const [muteEvent, setMuteEvent] = useState(null);

  const mutesRef = useRef(mutes);
  const hashtagsRef = useRef(hashtags);
  const wordsRef = useRef(words);
  const threadsRef = useRef(threads);

  useEffect(() => { mutesRef.current = mutes; }, [mutes]);
  useEffect(() => { hashtagsRef.current = hashtags; }, [hashtags]);
  useEffect(() => { wordsRef.current = words; }, [words]);
  useEffect(() => { threadsRef.current = threads; }, [threads]);

  // created_at of the newest list this device has applied (relay or own publish).
  // A write refuses to go ahead if relays only return something older.
  const knownRef = useRef(cached0?.created_at ?? 0);
  const queueRef = useRef(null);
  if (!queueRef.current) queueRef.current = createQueue();

  const applyState = useCallback(r => {
    setMutes(r.pubkeys); mutesRef.current = r.pubkeys;
    setHashtags(r.hashtags); hashtagsRef.current = r.hashtags;
    setWords(r.words); wordsRef.current = r.words;
    setThreads(r.threads); threadsRef.current = r.threads;
  }, []);

  useEffect(() => {
    const pk = normPubkey(pubkey);
    if (!isHexPubkey(pk)) {
      applyState({ pubkeys: [], hashtags: [], words: [], threads: [] });
      knownRef.current = 0;
      return;
    }

    let cancelled = false;
    let generation = 0;

    const cached = readCache(pk);
    if (cached) {
      applyState({
        pubkeys: cached.pubkeys ?? [], hashtags: cached.hashtags ?? [],
        words: cached.words ?? [], threads: cached.threads ?? [],
      });
    } else {
      applyState({ pubkeys: [], hashtags: [], words: [], threads: [] });
      setMuteEvent(null);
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

      const privateTags = await decryptMuteTags(ev, () => cancelled || generation !== gen);
      if (cancelled || generation !== gen) return;
      if (!privateTags) {
        // Keep whatever's showing rather than clobbering it, and self-heal with a
        // couple of delayed retries. Writes don't depend on this: they re-fetch
        // and decrypt the list themselves, and refuse if they can't.
        if (bgRetryCount < 2) {
          bgRetryCount++;
          setTimeout(() => { if (!cancelled) process(); }, 5000);
        } else {
          setMuteEvent(ev);
        }
        return;
      }
      if (ev.created_at <= knownRef.current) return;

      const result = combine(ev.tags, privateTags);
      applyState(result);
      writeCache(pk, result, ev.created_at);
      knownRef.current = ev.created_at;
      loaded = true;
      setMuteEvent(ev);
    };

    const sub = pool.group(relayUrls$, false).subscription([{ kinds: [MUTE_LIST_KIND], authors: [pk] }]).subscribe({
      next: raw => {
        if (raw.kind !== MUTE_LIST_KIND) return;
        eventStore.add(raw);
        if (!cancelled && raw.created_at > Math.max(knownRef.current, latestEvent?.created_at ?? 0)) {
          latestEvent = raw;
          clearTimeout(processTimer);
          processTimer = setTimeout(process, 300);
        }
      },
      // Only show empty on a subscription error if we never got a real answer at
      // all — a relay disconnecting after delivering the list must not clobber it.
      error: () => {
        if (!cancelled && !loaded) applyState({ pubkeys: [], hashtags: [], words: [], threads: [] });
      },
    });

    const cutoffTimer = setTimeout(() => {
      sub.unsubscribe();
      if (latestEvent && latestEvent.created_at > knownRef.current) process();
    }, 8000);

    return () => {
      cancelled = true;
      clearTimeout(processTimer);
      clearTimeout(cutoffTimer);
      sub.unsubscribe();
    };
  }, [pubkey, applyState]);

  // Applies one change to the newest mute list on relays (never to a possibly
  // stale local copy), then publishes. want: true → make sure `tag` is muted,
  // false → make sure it isn't. Every other entry is kept exactly as found,
  // including entry types circl doesn't use and extra fields. Existing public
  // entries stay public; new ones go in the encrypted part.
  const writeChange = useCallback((tag, want) => queueRef.current(async () => {
    const pk = normPubkey(pubkey);
    if (!signAndPublish || !isHexPubkey(pk)) throw new Error("Sign in to update mute list");
    if (!hasNip44()) throw new Error("Your wallet does not support NIP-44 (update the extension)");
    const k = muteKey(tag);
    if (!k) return;

    const latest = await fetchLatestList(MUTE_LIST_KIND, pk, { knownCreatedAt: knownRef.current });
    let publicTags = [...(latest?.tags ?? [])];
    let privateTags = [];
    if ((latest?.content || "").trim()) {
      const dec = await decryptMuteTags(latest);
      if (!dec) throw new Error("Couldn't decrypt your mute list, so it wasn't changed. Please try again.");
      privateTags = dec;
    }

    const has = publicTags.some(t => muteKey(t) === k) || privateTags.some(t => muteKey(t) === k);
    if (want && !has) privateTags = [...privateTags, tag];
    if (!want && has) {
      publicTags = publicTags.filter(t => muteKey(t) !== k);
      privateTags = privateTags.filter(t => muteKey(t) !== k);
    }

    let published = latest;
    if (want !== has) {
      const content = privateTags.length > 0
        ? await window.nostr.nip44.encrypt(pk, JSON.stringify(privateTags))
        : "";
      published = await signAndPublish({ kind: MUTE_LIST_KIND, content, tags: publicTags });
    }
    const result = combine(publicTags, privateTags);
    applyState(result);
    if (published?.created_at) {
      knownRef.current = Math.max(knownRef.current, published.created_at);
      writeCache(pk, result, published.created_at);
      setMuteEvent(published);
    }
  }), [signAndPublish, pubkey, applyState]);

  // Optimistic UI, then the real read-modify-write; on failure show the list as it was
  const applyChange = useCallback(async (tag, want) => {
    const refs = { p: [mutesRef, setMutes], t: [hashtagsRef, setHashtags], word: [wordsRef, setWords], e: [threadsRef, setThreads] };
    const [ref, set] = refs[tag[0]];
    const prev = ref.current;
    const v = tag[1];
    if (want === prev.includes(v)) return;
    const optimistic = want ? [...prev, v] : prev.filter(x => x !== v);
    ref.current = optimistic; set(optimistic);
    try { await writeChange(tag, want); }
    catch (e) { ref.current = prev; set(prev); throw e; }
  }, [writeChange]);

  const mute = useCallback(async targetPk => {
    const norm = normPubkey(targetPk);
    if (!isHexPubkey(norm)) return;
    await applyChange(["p", norm], true);
  }, [applyChange]);

  const unmute = useCallback(async targetPk => {
    const norm = normPubkey(targetPk);
    if (!isHexPubkey(norm)) return;
    await applyChange(["p", norm], false);
  }, [applyChange]);

  const muteHashtag = useCallback(async tag => {
    const norm = tag.toLowerCase().replace(/^#/, "");
    if (!norm) return;
    await applyChange(["t", norm], true);
  }, [applyChange]);

  const unmuteHashtag = useCallback(async hashtag => {
    const norm = hashtag.toLowerCase().replace(/^#/, "");
    if (!norm) return;
    await applyChange(["t", norm], false);
  }, [applyChange]);

  const muteWord = useCallback(async word => {
    const norm = word.toLowerCase().trim();
    if (!norm) return;
    await applyChange(["word", norm], true);
  }, [applyChange]);

  const unmuteWord = useCallback(async word => {
    const norm = word.toLowerCase().trim();
    if (!norm) return;
    await applyChange(["word", norm], false);
  }, [applyChange]);

  const muteThread = useCallback(async eventId => {
    const norm = (eventId || "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(norm)) throw new Error("Invalid thread id");
    await applyChange(["e", norm], true);
  }, [applyChange]);

  const unmuteThread = useCallback(async eventId => {
    if (!eventId) return;
    await applyChange(["e", eventId], false);
  }, [applyChange]);

  const isMuted = useCallback(
    targetPk => {
      if (!targetPk) return false;
      return mutesRef.current.includes(normPubkey(targetPk));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mutes]
  );

  const isContentMuted = useCallback(
    event => {
      if (!event) return null;
      if (hashtagsRef.current.length > 0) {
        for (const t of event.tags || []) {
          if (t[0] === "t" && t[1] && hashtagsRef.current.includes(t[1].toLowerCase().replace(/^#/, "")))
            return `#${t[1].toLowerCase().replace(/^#/, "")}`;
        }
      }
      if (wordsRef.current.length > 0 && event.content) {
        const lower = event.content.toLowerCase();
        for (const word of wordsRef.current) {
          if (lower.includes(word)) return word;
        }
      }
      // Checked last so hashtag/word reasons win — callers that skip the
      // thread reason (e.g. ThreadView) still gate on the more specific ones
      if (threadsRef.current.length > 0) {
        if (threadsRef.current.includes(event.id)) return "thread";
        for (const t of event.tags || []) {
          if (t[0] === "e" && t[1] && t[3] !== "mention" && threadsRef.current.includes(t[1])) return "thread";
        }
      }
      return null;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hashtags, words, threads]
  );

  const toggleMute = useCallback(
    async targetPk => {
      const norm = normPubkey(targetPk);
      if (mutesRef.current.includes(norm)) return unmute(targetPk);
      return mute(targetPk);
    },
    [mute, unmute]
  );

  return {
    mutes, hashtags, words, threads,
    muteEvent, mute, unmute, muteHashtag, muteWord, muteThread, unmuteHashtag, unmuteWord, unmuteThread,
    isMuted, isContentMuted, toggleMute,
  };
}
