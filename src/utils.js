import * as nip19Lib from "nostr-tools/nip19";
import { decodeInvoice } from "@getalby/lightning-tools";
import { getActivePubkey, knownProfileNames } from "./nostr.js";
import {
  getCalendarEventTitle,
  getCalendarEventSummary,
  getCalendarEventImage,
  getCalendarEventStart,
  getCalendarEventEnd,
  getCalendarEventStartTimezone,
  getCalendarEventLocations,
  getCalendarEventHashtags,
} from "applesauce-common/helpers/calendar-event";
import {
  getStreamTitle,
  getStreamStatus,
  getStreamImage,
  getStreamHost,
  getStreamViewers,
  getStreamStreamingURLs,
  getStreamHashtags,
  getStreamSummary,
  getStreamStartTime,
} from "applesauce-common/helpers/stream";

/** Nostr hex pubkey: exactly 64 hex chars (NDK / nostr-tools validate this). */
export const isHexPubkey = pk =>
  typeof pk === "string" && /^[0-9a-fA-F]{64}$/.test(pk);

/** Lowercase hex pubkeys for consistent Map keys and nip19 (mixed case breaks profile lookup). */
export const normPubkey = pk => {
  if (typeof pk !== "string") return pk;
  return isHexPubkey(pk) ? pk.toLowerCase() : pk;
};

export const nip19 = {
  npubEncode:   pk    => nip19Lib.npubEncode(pk),
  noteEncode:   id    => nip19Lib.noteEncode(id),
  neventEncode: event => nip19Lib.neventEncode(event),
  naddrEncode:  addr  => nip19Lib.naddrEncode(addr),
  decode:       str   => nip19Lib.decode(str),
};

export const truncNpub = pk => {
  const h = normPubkey(pk);
  try {
    const npub = nip19.npubEncode(h);
    return `${npub.slice(0, 11)}…${npub.slice(-11)}`;
  } catch { return (pk?.slice(0, 8) ?? "") + "…"; }
};

/**
 * Bech32 body of an npub/nprofile mention, without any "nostr:"/"@" prefix.
 * Shared source so every mention-matching regex in the app (note text, profile
 * bio, listing/badge descriptions, ...) recognizes the same set of forms.
 */
export const MENTION_BODY_SRC = "(?:npub1|nprofile1)[023456789acdefghjklmnpqrstuvwxyz]+";

/**
 * Decodes an npub/nprofile mention token — bare, "nostr:"-prefixed, and/or
 * "@"-prefixed all work — tolerating trailing non-bech32 characters absorbed
 * by a greedy text split (e.g. "nd" left over from "...npub1abc...and").
 * Returns { pubkey, trailing } or null if nothing decodable is found.
 */
export function decodeMentionToken(raw) {
  if (typeof raw !== "string") return null;
  const body = raw.replace(/^(?:nostr:)?@?/i, "");
  const maxTrim = Math.max(Math.min(8, body.length - 10), 0);
  for (let trim = 0; trim <= maxTrim; trim++) {
    const attempt = trim === 0 ? body : body.slice(0, -trim);
    try {
      const d = nip19.decode(attempt);
      if (d?.type === "npub" && d.data)
        return { pubkey: d.data, trailing: trim > 0 ? body.slice(-trim) : "" };
      if (d?.type === "nprofile" && d.data?.pubkey)
        return { pubkey: d.data.pubkey, trailing: trim > 0 ? body.slice(-trim) : "" };
    } catch { /* not decodable at this trim length, try shorter */ }
  }
  return null;
}

export const shortNpub = truncNpub;

export const nip05OrNpub = (pk, profiles) => {
  const k = normPubkey(pk);
  const nip05 = profiles?.[k]?.nip05;
  if (nip05) return nip05;
  return truncNpub(k);
};

export const relativeTime = ts => {
  const d = Math.floor(Date.now() / 1000) - ts;
  if (d < 60)     return `${d}s`;
  if (d < 3600)   return `${Math.floor(d / 60)}m`;
  if (d < 86400)  return `${Math.floor(d / 3600)}h`;
  if (d < 604800) return `${Math.floor(d / 86400)}d`;
  return new Date(ts * 1000).toLocaleDateString();
};

export const parseArticle = ev => {
  const get = n => ev.tags?.find(t => t[0] === n)?.[1] ?? null;
  const hashtags = (ev.tags || [])
    .filter(t => t[0] === "t" && t[1])
    .map(t => t[1]);
  const w   = ev.content?.split(/\s+/).length || 0;
  return {
    title:    get("title")   || "Untitled",
    summary:  get("summary") || ev.content?.slice(0, 160) + "…",
    tag:      get("t")       || "Article",
    hashtags,
    image:    get("image")   || "",
    readtime: `${Math.max(1, Math.ceil(w / 200))} min read`,
    dTag:     get("d")       || "",
  };
};

// Addressable events (kind:pubkey:d) keep their d tag across edits but get a new
// id each time they're republished. Collapses same-coordinate revisions down to
// the newest one, tagging it with `_olderIds` so callers can still merge stats
// (zaps/reactions/reposts/replies) accumulated under the earlier revisions' ids.
export function collapseEventRevisions(events, kinds) {
  const byCoord = new Map();
  const rest = [];
  for (const e of events) {
    if (!kinds.includes(e.kind)) { rest.push(e); continue; }
    const d = e.tags?.find(t => t[0] === "d")?.[1] ?? "";
    const coord = `${e.kind}:${e.pubkey}:${d}`;
    if (!byCoord.has(coord)) byCoord.set(coord, []);
    byCoord.get(coord).push(e);
  }
  if (!byCoord.size) return rest;
  const collapsed = [];
  for (const versions of byCoord.values()) {
    versions.sort((a, b) => b.created_at - a.created_at);
    const [latest, ...older] = versions;
    collapsed.push(older.length ? { ...latest, _olderIds: older.map(v => v.id) } : latest);
  }
  return [...rest, ...collapsed].sort((a, b) => b.created_at - a.created_at);
}

export function parseCalendarEvent(event) {
  const isDateBased = event.kind === 31922;
  const start = getCalendarEventStart(event);
  const end = getCalendarEventEnd(event);
  return {
    title: getCalendarEventTitle(event) ?? "",
    summary: getCalendarEventSummary(event) ?? event.content?.slice(0, 200) ?? "",
    image: getCalendarEventImage(event) ?? null,
    start,
    end,
    isDateBased,
    timezone: getCalendarEventStartTimezone(event) ?? null,
    locations: (getCalendarEventLocations(event) ?? []).filter(l => l.trim()),
    hashtags: getCalendarEventHashtags(event) ?? [],
    d: event.tags?.find(t => t[0] === "d")?.[1] ?? "",
  };
}

export function formatCalendarDate(start, end, isDateBased) {
  if (!start) return "";
  const dateOpts = { month: "short", day: "numeric", year: "numeric" };
  const timeOpts = { hour: "numeric", minute: "2-digit" };
  const fmt = date => {
    const d = date.toLocaleDateString(undefined, dateOpts);
    return isDateBased ? d : `${d} ${date.toLocaleTimeString(undefined, timeOpts)}`;
  };
  const startDate = new Date(start * 1000);
  const startStr = fmt(startDate);
  if (!end || end === start) return startStr;
  const endDate = new Date(end * 1000);
  const sameDay = startDate.getFullYear() === endDate.getFullYear()
    && startDate.getMonth() === endDate.getMonth()
    && startDate.getDate() === endDate.getDate();
  const endStr = (!isDateBased && sameDay)
    ? endDate.toLocaleTimeString(undefined, timeOpts)
    : fmt(endDate);
  return `${startStr} – ${endStr}`;
}

export const displayName = (pk, p) => {
  const k = normPubkey(pk);
  return p?.[k]?.display_name || p?.[k]?.name || shortNpub(k);
};
export const avatarInitial = (pk, p) => {
  const k = normPubkey(pk);
  const n = p?.[k]?.display_name || p?.[k]?.name;
  return n ? n[0].toUpperCase() : (k?.[0]?.toUpperCase() ?? "?");
};
// Profile picture/banner URLs are relay-controlled (set by whoever owns the
// profile being viewed) and were being passed straight into <img src> with
// no scheme check, unlike note media (parseNoteMediaSegments). javascript:/data:
// aren't script-executable from <img src>, but validate explicitly anyway for
// defense-in-depth and consistency with note media handling.
export const safeImageUrl = url => {
  if (typeof url !== "string" || !url) return null;
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") ? url : null;
  } catch {
    return null;
  }
};
export const avatarUrl = (pk, p) => {
  const k = normPubkey(pk);
  return safeImageUrl(p?.[k]?.picture);
};

// Decrypted-at-rest localStorage caches (NIP-51 lists decrypted via the NIP-07
// extension, then cached as plaintext JSON for speed). Unlike circl_wallet
// (self NIP-44-encrypted before it ever touches localStorage) these are plain
// text, so on logout we clear this account's slice rather than leaving it
// readable to the next person who opens the browser. Each key is shared
// across accounts as { [pubkey]: data }, so only the logged-out pubkey's
// entry is removed -- other accounts cached on the same device are untouched.
const SENSITIVE_CACHE_KEYS = ["circl_mutes", "circl_bookmarks", "circl_circles", "circl_custom_emoji"];
export function clearSensitiveAccountCache(pubkey) {
  if (!pubkey) return;
  for (const key of SENSITIVE_CACHE_KEYS) {
    try {
      const store = JSON.parse(localStorage.getItem(key) ?? "{}");
      if (!(pubkey in store)) continue;
      delete store[pubkey];
      if (Object.keys(store).length) localStorage.setItem(key, JSON.stringify(store));
      else localStorage.removeItem(key);
    } catch { /* leave as-is rather than risk corrupting another account's entry */ }
  }
}

export const fmtSatsVal = sats => {
  if (sats >= 1_000_000) return `${(sats / 1_000_000).toFixed(1)}M`;
  if (sats >= 1_000)     return `${(sats / 1_000).toFixed(sats >= 10_000 ? 0 : 1)}k`;
  return String(sats);
};

export const fmtSats = msats => fmtSatsVal(Math.round(msats / 1000));

export const isQuoteRepost = e =>
  e?.kind === 1 && e.tags?.some(t => t[0] === "q");

export const directReplyParentId = event => {
  if (!event?.tags?.length) return null;
  const replyMark = event.tags.find(t => t[0] === "e" && t[3] === "reply");
  if (replyMark?.[1]) return replyMark[1];
  const roots = event.tags.filter(t => t[0] === "e" && t[3] === "root");
  const hasReply = event.tags.some(t => t[0] === "e" && t[3] === "reply");
  if (roots.length === 1 && !hasReply && roots[0][1]) return roots[0][1];
  const legacy = event.tags.filter(
    t => t[0] === "e" && t[3] !== "mention" && t[3] !== "quote"
  );
  if (legacy.length === 1 && legacy[0][1]) return legacy[0][1];
  // Positional convention (NIP-10 legacy): last e-tag = direct reply target
  if (legacy.length > 1) return legacy[legacy.length - 1][1];
  return null;
};

/** For a NIP-22 comment on an addressable event, the parent coordinate (lowercase "a"). */
export const directReplyParentCoord = event => {
  if (!event?.tags?.length) return null;
  const a = event.tags.find(t => t[0] === "a" && t[3] !== "mention" && t[1]);
  return a?.[1] ?? null;
};

// localReplies is an optional list of {id} backfilled out-of-band (e.g. from a
// thread-view visit that discovered replies outside the feed pool) — merged in
// by id so anything already found in `pool` isn't double-counted.
export const replyCount = (eventId, pool, localReplies = []) => {
  const ids = new Set();
  for (const e of pool) {
    if (
      (e.kind === 1 || e.kind === 1111 || e.kind === 1244) &&
      e.id !== eventId &&
      !isQuoteRepost(e) &&
      directReplyParentId(e) === eventId
    ) ids.add(e.id);
  }
  for (const r of localReplies) if (r?.id) ids.add(r.id);
  return ids.size;
};

// Like replyCount, but also reports how many of those replies are from authors
// `isHidden(pubkey)` filters out (web of trust / mutes). Replies whose author is
// unknown (older ledger entries without a pubkey) count as visible.
export const replyCountBreakdown = (eventId, pool, localReplies = [], isHidden) => {
  const byId = new Map(); // reply id -> author pubkey | null
  for (const e of pool) {
    if (
      (e.kind === 1 || e.kind === 1111 || e.kind === 1244) &&
      e.id !== eventId &&
      !isQuoteRepost(e) &&
      directReplyParentId(e) === eventId
    ) byId.set(e.id, e.pubkey);
  }
  for (const r of localReplies) if (r?.id && !byId.has(r.id)) byId.set(r.id, r.pubkey ?? null);
  let hidden = 0;
  if (isHidden) for (const pk of byId.values()) if (pk && isHidden(pk)) hidden++;
  return { total: byId.size, hidden, visible: byId.size - hidden };
};

// localReposts is an optional list of {id} backfilled out-of-band (e.g. from
// reposts/quotes by authors outside the feed pool) — merged in by event id so
// anything already found in `pool` isn't double-counted.
export const repostAndQuoteCount = (eventId, pool, localReposts = []) => {
  const ids = new Set();
  for (const e of pool) {
    if ((e.kind === 6 || e.kind === 16) && e.tags.some(t => t[0] === "e" && t[1] === eventId)) ids.add(e.id);
    else if (e.kind === 1 && e.id !== eventId && e.tags.some(t => t[0] === "q" && t[1] === eventId)) ids.add(e.id);
  }
  for (const r of localReposts) if (r?.id) ids.add(r.id);
  return ids.size;
};

/**
 * Who reposted or quoted a note, for the reposts list: kind 6/16 reposts and
 * q-tagged quote notes found in `pool`, plus backfilled `localReposts` entries
 * not already found there. `targetIds` covers older versions of the same note.
 */
export const repostItemsFor = (targetIds, pool = [], localReposts = []) => {
  const ids = new Set(targetIds);
  const quoted = pool.find(e => e.id === targetIds[0]) || null;
  const items = [];
  const seen = new Set();
  for (const e of pool) {
    if ((e.kind === 6 || e.kind === 16) && e.tags.some(t => t[0] === "e" && ids.has(t[1]))) {
      seen.add(e.id); items.push({ type: "repost", pubkey: e.pubkey });
    } else if (e.kind === 1 && !ids.has(e.id) && e.tags.some(t => t[0] === "q" && ids.has(t[1]))) {
      seen.add(e.id); items.push({ type: "quote", pubkey: e.pubkey, event: e, quotedEvent: quoted });
    }
  }
  for (const r of localReposts || []) {
    if (r?.id && r.pubkey && !seen.has(r.id)) { seen.add(r.id); items.push({ type: "repost", pubkey: r.pubkey }); }
  }
  return items;
};

/** Thread root note id for `replyTo` (walks parents in `pool` when markers are missing). */
export const threadRootId = (replyTo, pool = []) => {
  const marked = replyTo.tags?.find(t => t[0] === "e" && t[3] === "root")?.[1];
  if (marked) return marked;
  let cur = replyTo;
  const seen = new Set();
  while (cur) {
    if (seen.has(cur.id)) return replyTo.id;
    seen.add(cur.id);
    const pid = directReplyParentId(cur);
    if (!pid) return cur.id;
    const parent = pool.find(e => e.id === pid);
    if (!parent) return cur.id;
    cur = parent;
  }
  return replyTo.id;
};

export const isAddressableKind = k => k >= 30000 && k <= 39999;

/** Event coordinate ("kind:pubkey:d") for an addressable event, or null. */
export const addressableCoordinate = ev => {
  if (!ev || !isAddressableKind(ev.kind)) return null;
  const d = ev.tags?.find(t => t[0] === "d")?.[1] ?? "";
  return `${ev.kind}:${ev.pubkey}:${d}`;
};

/** NIP-22 tags for publishing a kind 1111 comment on a poll, article, or another kind 1111. */
export const kind1111TagsForPublish = (replyTo, pool = []) => {
  if (!replyTo?.id) return [];
  const tags = [];

  if (replyTo.kind === 1111) {
    // Inherit root from the upstream comment's uppercase tags.
    const rootKind     = replyTo.tags?.find(t => t[0] === "K")?.[1] ?? "";
    const rootAuthorPk = replyTo.tags?.find(t => t[0] === "P")?.[1] ?? "";
    const ATag         = replyTo.tags?.find(t => t[0] === "A");
    const ETag         = replyTo.tags?.find(t => t[0] === "E");

    tags.push(["K", rootKind]);
    if (ATag) tags.push(["A", ATag[1], ATag[2] ?? ""]);
    else if (ETag) tags.push(["E", ETag[1], ETag[2] ?? "", rootAuthorPk]);
    if (rootAuthorPk) tags.push(["P", rootAuthorPk]);

    // Parent is the kind 1111 comment itself (a regular event → lowercase e).
    tags.push(["k", "1111"]);
    tags.push(["e", replyTo.id, "", replyTo.pubkey ?? ""]);
    if (replyTo.pubkey) tags.push(["p", replyTo.pubkey]);
  } else if (isAddressableKind(replyTo.kind)) {
    // Addressable root (e.g. kind 30023 article) → use A/a tags.
    const dTag = replyTo.tags?.find(t => t[0] === "d")?.[1] ?? "";
    const addr = `${replyTo.kind}:${replyTo.pubkey}:${dTag}`;
    const pk   = replyTo.pubkey ?? "";

    tags.push(["K", String(replyTo.kind)]);
    tags.push(["A", addr, ""]);
    tags.push(["P", pk]);
    tags.push(["k", String(replyTo.kind)]);
    tags.push(["a", addr, ""]);
    tags.push(["p", pk]);
  } else {
    // Regular event root (e.g. kind 1068/6969 poll) → use E/e tags.
    const pk = replyTo.pubkey ?? "";
    tags.push(["K", String(replyTo.kind)]);
    tags.push(["E", replyTo.id, "", pk]);
    tags.push(["P", pk]);
    tags.push(["k", String(replyTo.kind)]);
    tags.push(["e", replyTo.id, "", pk]);
    tags.push(["p", pk]);
  }

  return tags;
};

/** NIP-A0 + NIP-22 tags for publishing a kind 1244 voice reply. */
export const kind1244TagsForPublish = (replyTo) => {
  if (!replyTo?.id) return [];
  const tags = [];

  if (replyTo.kind === 1244) {
    // Replying to a voice reply — inherit root from upstream uppercase tags.
    const rootKind     = replyTo.tags?.find(t => t[0] === "K")?.[1] ?? "1222";
    const rootAuthorPk = replyTo.tags?.find(t => t[0] === "P")?.[1] ?? "";
    const ETag         = replyTo.tags?.find(t => t[0] === "E");

    tags.push(["K", rootKind]);
    if (ETag) tags.push(["E", ETag[1], ETag[2] ?? "", rootAuthorPk]);
    if (rootAuthorPk) tags.push(["P", rootAuthorPk]);

    tags.push(["k", "1244"]);
    tags.push(["e", replyTo.id, "", replyTo.pubkey ?? ""]);
    if (replyTo.pubkey) tags.push(["p", replyTo.pubkey]);
  } else {
    // Replying to a root voice message (kind 1222).
    const pk = replyTo.pubkey ?? "";
    tags.push(["K", "1222"]);
    tags.push(["E", replyTo.id, "", pk]);
    tags.push(["P", pk]);
    tags.push(["k", "1222"]);
    tags.push(["e", replyTo.id, "", pk]);
    tags.push(["p", pk]);
  }

  return tags;
};

/** NIP-10 marked `e` + `p` tags for publishing a reply (root / reply markers + mentions). */
export const replyTagsForPublish = (replyTo, pool = []) => {
  if (!replyTo?.id) return [];
  const rootId = threadRootId(replyTo, pool);
  const rootEv = pool.find(e => e.id === rootId);
  const eTags = [];
  if (rootId === replyTo.id) {
    eTags.push(["e", rootId, "", "root"]);
  } else {
    eTags.push(["e", rootId, "", "root"]);
    eTags.push(["e", replyTo.id, "", "reply"]);
  }
  const pPubkeys = new Set();
  if (replyTo.pubkey) pPubkeys.add(replyTo.pubkey);
  for (const t of replyTo.tags || []) {
    if (t[0] === "p" && t[1]) pPubkeys.add(t[1]);
  }
  if (rootId !== replyTo.id && rootEv?.pubkey) pPubkeys.add(rootEv.pubkey);
  const pTags = [...pPubkeys].map(pk => ["p", pk, "", "mention"]);
  return [...eTags, ...pTags];
};

/**
 * Hashtag `t` tags and `nostr:npub/nprofile` mention `p` tags found in note content.
 * `existingPubkeys` seeds already-tagged pubkeys so mentions aren't duplicated;
 * `excludedMentions` skips pubkeys the user explicitly untagged.
 */
export const extractContentTags = (content, { existingPubkeys = new Set(), excludedMentions = new Set() } = {}) => {
  const tags = [];
  const hashtags = [...new Set(
    [...content.matchAll(/#([a-zA-Z][a-zA-Z0-9_]+)/g)].map(m => m[1].toLowerCase())
  )];
  for (const ht of hashtags) tags.push(["t", ht]);

  const taggedPubkeys = new Set(existingPubkeys);
  for (const m of content.matchAll(new RegExp(`nostr:(${MENTION_BODY_SRC})`, "gi"))) {
    const decoded = decodeMentionToken(m[1]);
    const pk = decoded?.pubkey;
    if (pk && !taggedPubkeys.has(pk) && !excludedMentions.has(pk)) {
      tags.push(["p", pk, "", "mention"]);
      taggedPubkeys.add(pk);
    }
  }
  return tags;
};

export const buildParentChain = (event, pool, seen = new Set()) => {
  if (seen.has(event.id)) return [];
  seen.add(event.id);
  if (isQuoteRepost(event)) return [];
  const parentId = directReplyParentId(event);
  if (!parentId) return [];
  const parent = pool.find(e => e.id === parentId);
  if (!parent) return [];
  return [...buildParentChain(parent, pool, seen), parent];
};

export const buildSelfReplyChain = (event, pool, authorPk, seen = new Set()) => {
  if (seen.has(event.id)) return [];
  seen.add(event.id);
  const next = pool
    .filter(e => {
      if (e.kind !== 1 || e.pubkey !== authorPk || seen.has(e.id)) return false;
      if (!e.tags.some(t => t[0] === "e" && t[1] === event.id && t[3] !== "mention")) return false;
      if (isQuoteRepost(e)) return false;
      return e.tags.filter(t => t[0] === "p").every(t => t[1] === authorPk);
    })
    .sort((a, b) => a.created_at - b.created_at)[0];
  if (!next) return [];
  return [next, ...buildSelfReplyChain(next, pool, authorPk, seen)];
};

export const haptic = {
  tap:      () => navigator.vibrate?.(15),
  medium:   () => navigator.vibrate?.(30),
  heavy:    () => navigator.vibrate?.(50),
  longPress:() => navigator.vibrate?.([10, 40, 10]),
  zap:      () => navigator.vibrate?.([20, 30, 40]),
};

/** Millisatoshis decoded from a BOLT-11 invoice (Alby lightning-tools). */
export const parseBolt11Msats = bolt11 => {
  if (typeof bolt11 !== "string") return 0;
  const decoded = decodeInvoice(bolt11);
  const sats = decoded?.satoshi;
  if (!Number.isFinite(sats)) return 0;
  return Math.round(sats * 1000);
};

/** Kind 6 content often embeds the full reposted note as JSON (NIP-18). */
export function parseKind6EmbeddedEvent(e) {
  if (e?.kind !== 6 || typeof e.content !== "string") return null;
  const t = e.content.trim();
  if (!t.startsWith("{")) return null;
  try {
    const j = JSON.parse(t);
    if (j?.id && j?.pubkey && typeof j.kind === "number" && Array.isArray(j.tags)) return j;
  } catch {}
  return null;
}

/** Zap comment text from kind 9735 `description` tag (JSON). */
export function zapCommentFromKind9735(ev) {
  const desc = ev?.tags?.find(t => t[0] === "description")?.[1];
  if (!desc) return "";
  try {
    return String(JSON.parse(desc)?.content || "").trim();
  } catch {
    return "";
  }
}

/** Pubkey of the person who sent the zap (kind 9734 sender inside the kind 9735 receipt). */
export function zapperPubkeyFromKind9735(ev) {
  const desc = ev?.tags?.find(t => t[0] === "description")?.[1];
  if (!desc) return null;
  try {
    return JSON.parse(desc)?.pubkey ?? null;
  } catch {
    return null;
  }
}

const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|avif|svg)(\?|#|$)/i;
const VIDEO_EXT_RE = /\.(mp4|webm|ogg|mov|m4v)(\?|#|$)/i;
const AUDIO_EXT_RE = /\.(mp3|m4a|wav|flac|aac|opus|oga|wma)(\?|#|$)/i;
const WAVLAKE_RE   = /(?:^|[./])wavlake\.com\/track\//i;

/** Hosts that commonly serve images without a file extension in the path. */
const IMAGE_HOSTS = new Set(["pbs.twimg.com", "imagedelivery.net", "void.cat", "cdn.void.cat", "i.imgur.com"]);
const HASH_SEGMENT_RE = /\/[0-9a-f]{32,}$/i;

function isExtensionlessImageUrl(url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname.toLowerCase();
  if (IMAGE_HOSTS.has(host)) return true;
  // nostr.build also hosts regular pages (e.g. gifs.nostr.build/developers);
  // its extensionless media URLs are content-hash named.
  if (host === "nostr.build" || host.endsWith(".nostr.build")) {
    return HASH_SEGMENT_RE.test(u.pathname.replace(/\/+$/, ""));
  }
  return false;
}

const NOSTR_BUILD_HOST_RE = /nostr\.build/i;
const BLOSSOM_BAND_HOST_RE = /blossom\.band/i;

/**
 * Deterministic poster-frame URL for a nostr.build- or blossom.band-hosted
 * video (nostr.build's poster-frame feature, Aug 2026). Returns null for
 * other hosts. Old/un-backfilled videos resolve to nostr.build's own neutral
 * placeholder image rather than a 404, so it's safe to render unconditionally.
 */
export function videoPosterUrl(url) {
  if (!url || typeof url !== "string") return null;
  if (BLOSSOM_BAND_HOST_RE.test(url)) return url.includes("?") ? `${url}&poster` : `${url}?poster`;
  if (NOSTR_BUILD_HOST_RE.test(url)) return `${url.split("?")[0].replace(/\/+$/, "")}/poster.jpg`;
  return null;
}

/** Builds a NIP-92 `imeta` tag for one uploaded media item, e.g. { url, mimeType, sha256, dim, thumb, image }. */
export function imetaTagForMedia(m) {
  if (!m?.url) return null;
  const parts = [`url ${m.url}`];
  if (m.mimeType) parts.push(`m ${m.mimeType}`);
  if (m.sha256) parts.push(`x ${m.sha256}`);
  if (m.dim) parts.push(`dim ${m.dim}`);
  if (m.thumb) parts.push(`thumb ${m.thumb}`);
  if (m.image) parts.push(`image ${m.image}`);
  if (m.size) parts.push(`size ${m.size}`);
  if (m.alt) parts.push(`alt ${m.alt}`);
  return ["imeta", ...parts];
}

export function trimMediaUrl(url) {
  if (!url || typeof url !== "string") return url;
  return url.replace(/(?:[),.;:!?*»\]}]|[^\x00-\x7F])+$/, "");
}

/** @returns {"image"|"video"|"audio"|"wavlake"|null} */
export function classifyMediaUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  if (/imgur\.com\/(gallery|a)\//i.test(url)) return null;
  const path = url.split("?")[0].toLowerCase();
  if (IMAGE_EXT_RE.test(path)) return "image";
  if (VIDEO_EXT_RE.test(path)) return "video";
  if (AUDIO_EXT_RE.test(path)) return "audio";
  if (isExtensionlessImageUrl(url)) return "image";
  if (WAVLAKE_RE.test(url)) return "wavlake";
  return null;
}

/** First URL in note content that isn't an image or video — used for link preview. */
export function firstLinkPreviewUrl(content) {
  if (!content || typeof content !== "string") return null;
  const _TLD = "com|net|org|io|co|app|dev|xyz|me|info|biz|gov|edu|tv|fm|gg|ai|so|uk|us|ca|au|de|fr|jp|br|ru|in|it|nl|es|pl|se|no|fi|ch|be|nz|mx|sg|hk|za|ae|ng|ke|ly|sh|social|media|news";
  const re = new RegExp(
    `(https?://[^\\s<>'"]+|(?<!\\S)(?:www\\.[^\\s<>'"]+|[a-zA-Z0-9][a-zA-Z0-9.-]*\\.(?:${_TLD})[^\\s<>'"]*))`,
    "gi"
  );
  let m;
  while ((m = re.exec(content)) !== null) {
    let raw = trimMediaUrl(m[0]);
    if (!raw) continue;
    const full = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    if (!classifyMediaUrl(full)) return full;
  }
  return null;
}

// BOLT-11 HRP can include amount+multiplier digits before the bech32 separator, so use [0-9a-z].
// BOLT-12, LNURL, Noffer have an explicit "1" separator in the prefix so strict bech32 data chars follow.
const LIGHTNING_RE = /(lnbcrt[0-9a-z]{50,}|lntb[0-9a-z]{50,}|lnbc[0-9a-z]{50,}|lnurl1[023456789acdefghjklmnpqrstuvwxyz]{50,}|lno1[023456789acdefghjklmnpqrstuvwxyz]{50,}|lni1[023456789acdefghjklmnpqrstuvwxyz]{50,}|noffer1[023456789acdefghjklmnpqrstuvwxyz]{50,})/gi;

function lightningSubtype(token) {
  const t = token.toLowerCase();
  if (t.startsWith("lnbcrt") || t.startsWith("lntb")) return "bolt11";
  if (t.startsWith("lnbc")) return "bolt11";
  if (t.startsWith("lnurl")) return "lnurl";
  if (t.startsWith("lno1")) return "bolt12-offer";
  if (t.startsWith("lni1")) return "bolt12-invoice";
  if (t.startsWith("noffer1")) return "noffer";
  return "unknown";
}

function extractLightningFromText(text) {
  const out = [];
  const re = new RegExp(LIGHTNING_RE.source, "gi");
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ type: "text", value: text.slice(last, m.index) });
    out.push({ type: "lightning", value: m[0], subtype: lightningSubtype(m[0]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", value: text.slice(last) });
  return out.length ? out : [{ type: "text", value: text }];
}

/**
 * Split note body into text / image / video / lightning segments (plain https URLs and markdown ![…](url)).
 */
export function parseNoteMediaSegments(raw) {
  const input = (raw || "").replace(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gi, (_, u) => trimMediaUrl(u));
  const segments = [];
  const re = /https?:\/\/[^\s<>'"]+/gi;
  let last = 0;
  let m;
  while ((m = re.exec(input)) !== null) {
    const rawUrl = m[0];
    const url    = trimMediaUrl(rawUrl);
    const suffix = rawUrl.slice(url.length);
    if (m.index > last) {
      const text = input.slice(last, m.index);
      if (text) segments.push({ type: "text", value: text });
    }
    const kind = classifyMediaUrl(url);
    if (kind === "image") segments.push({ type: "image", url });
    else if (kind === "video") segments.push({ type: "video", url });
    else if (kind === "audio" || kind === "wavlake") segments.push({ type: "audio", url, platform: kind });
    else segments.push({ type: "text", value: rawUrl });
    if (suffix && kind) segments.push({ type: "text", value: suffix });
    last = m.index + rawUrl.length;
  }
  if (last < input.length) {
    const rest = input.slice(last);
    if (rest) segments.push({ type: "text", value: rest });
  }
  if (!segments.length) segments.push({ type: "text", value: input });

  // Second pass: extract lightning payment strings from text segments
  const result = [];
  for (const seg of segments) {
    if (seg.type !== "text") { result.push(seg); continue; }
    for (const s of extractLightningFromText(seg.value)) result.push(s);
  }
  return result;
}

export function parseStreamEvent(event) {
  return {
    title: getStreamTitle(event) ?? "",
    status: getStreamStatus(event),
    image: getStreamImage(event) ?? null,
    host: getStreamHost(event),
    viewers: getStreamViewers(event) ?? null,
    streamingURLs: getStreamStreamingURLs(event),
    hashtags: getStreamHashtags(event) ?? [],
    summary: getStreamSummary(event) ?? event.content?.slice(0, 200) ?? "",
    startTime: getStreamStartTime(event) ?? null,
    d: event.tags?.find(t => t[0] === "d")?.[1] ?? "",
  };
}

const ZAP_REQ_CACHE_KEY = "circl_zap_req_cache";
const ZAP_REQ_CACHE_MAX = 200;

// In-memory cache — parsed once, avoids repeated JSON.parse on wallet list renders.
// Namespaced by pubkey ({ [pubkey]: { [paymentHash]: entry } }): entries record
// *my* outgoing zap targets/comments for whichever account sent them, so switching
// accounts must never surface another account's zap activity.
let _zapReqMemCache = null;
function getZapReqMemCache() {
  if (!_zapReqMemCache) {
    try { _zapReqMemCache = JSON.parse(localStorage.getItem(ZAP_REQ_CACHE_KEY) ?? "{}"); }
    catch { _zapReqMemCache = {}; }
  }
  return _zapReqMemCache;
}

export function cacheZapReq(paymentHash, zapReq) {
  try {
    const pk = getActivePubkey();
    if (!paymentHash || !pk) return;
    const key = String(paymentHash).toLowerCase();
    const all = getZapReqMemCache();
    const prev = all[pk] ?? {};
    const tags = zapReq.tags ?? [];
    const entry = {
      sender:   zapReq.pubkey ?? null,
      receiver: tags.find(t => t[0] === "p")?.[1] ?? null,
      event:    tags.find(t => t[0] === "e")?.[1] ?? null,
      content:  zapReq.content ?? "",
      time:     new Date().toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    };
    delete prev[key];
    const nextForPk = { [key]: entry, ...prev };
    const keys = Object.keys(nextForPk);
    if (keys.length > ZAP_REQ_CACHE_MAX) keys.slice(ZAP_REQ_CACHE_MAX).forEach(k => delete nextForPk[k]);
    all[pk] = nextForPk;
    _zapReqMemCache = all;
    const serialized = JSON.stringify(all);
    try {
      localStorage.setItem(ZAP_REQ_CACHE_KEY, serialized);
    } catch {
      // Quota exceeded — evict profile cache (largest) and retry
      localStorage.removeItem("circl_profiles_v1");
      try { localStorage.setItem(ZAP_REQ_CACHE_KEY, serialized); } catch {}
    }
  } catch {}
}

export function getZapReqFromCache(paymentHash) {
  try {
    const pk = getActivePubkey();
    if (!paymentHash || !pk) return null;
    return getZapReqMemCache()[pk]?.[String(paymentHash).toLowerCase()] ?? null;
  } catch { return null; }
}

/**
 * Collapse consecutive image segments into one `{ type: "images", urls }` for mosaic + lightbox.
 * Whitespace-only text between URLs (common: one image per line) does not break the group.
 */
export function groupNoteMediaSegments(segments) {
  const out = [];
  let i = 0;
  while (i < segments.length) {
    const seg = segments[i];
    if (seg.type === "image") {
      const urls = [];
      while (i < segments.length) {
        const s = segments[i];
        if (s.type === "image") {
          urls.push(s.url);
          i++;
        } else if (s.type === "text" && s.value.trim() === "") {
          i++;
        } else {
          break;
        }
      }
      if (urls.length) out.push({ type: "images", urls });
    } else {
      out.push(seg);
      i++;
    }
  }
  return out;
}

export const parseHighlight = ev => {
  const get = n => ev.tags?.find(t => t[0] === n)?.[1] ?? null;
  const eTag = ev.tags?.find(t => t[0] === "e");
  const aTag = ev.tags?.find(t => t[0] === "a");
  const rTag = ev.tags?.find(t => t[0] === "r");
  // Comment mentions are p tags too (marked "mention") — not the author
  const pTag = ev.tags?.find(t => t[0] === "p" && t[3] === "author")
    ?? ev.tags?.find(t => t[0] === "p" && t[3] !== "mention");
  let sourceTag = null, sourceRef = null;
  if (aTag) { sourceTag = "a"; sourceRef = aTag[1]; }
  else if (eTag) { sourceTag = "e"; sourceRef = eTag[1]; }
  else if (rTag) { sourceTag = "r"; sourceRef = rTag[1]; }
  return {
    text: ev.content || "",
    sourceTag,
    sourceRef,
    authorPubkey: pTag?.[1] ?? null,
    context: get("context"),
    comment: get("comment"),
  };
};

export function hasNip44() {
  return typeof window !== "undefined" &&
    typeof window.nostr?.nip44?.encrypt === "function" &&
    typeof window.nostr?.nip44?.decrypt === "function";
}

export function hasNip04() {
  return typeof window !== "undefined" &&
    typeof window.nostr?.nip04?.decrypt === "function";
}

// Decrypts NIP-51 list content, auto-detecting NIP-04 (?iv=) vs NIP-44.
// Returns the plaintext string or null.
export async function decryptListContent(pubkey, content) {
  let plain = null;
  if (content.includes("?iv=")) {
    if (hasNip04()) try { plain = await window.nostr.nip04.decrypt(pubkey, content); } catch {}
    if (!plain && hasNip44()) try { plain = await window.nostr.nip44.decrypt(pubkey, content); } catch {}
  } else {
    if (hasNip44()) try { plain = await window.nostr.nip44.decrypt(pubkey, content); } catch {}
  }
  return plain;
}

/** Orders people-search results: people you follow first, then your web of
 *  trust, then everyone else. Stable, so relay order is kept within each group. */
export function rankPeopleResults(results, followSet, isTrusted) {
  const tier = ev => {
    const pk = normPubkey(ev.pubkey);
    if (followSet?.has(pk)) return 0;
    if (isTrusted?.(pk)) return 1;
    return 2;
  };
  return results
    .map((ev, i) => [tier(ev), i, ev])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
    .map(r => r[2]);
}

/**
 * Some clients write a mention as plain "@Display Name" text plus a `p` tag,
 * instead of a nostr:npub URI. Rewrite those to nostr:npub URIs so they render
 * as one mention showing the current name. Only the note's own p-tagged
 * pubkeys are matched, against their current names and any previous names
 * this app has seen (so a later rename still matches), longest first,
 * case-insensitive; the name must not run straight into another letter/digit.
 *
 * When a name can't be matched (renamed before we ever saw the old name), the
 * extent of the old name in the text is unknown, so only the "@word" is linked:
 * if the leftover "@words" and leftover tagged pubkeys are equal in number they
 * are paired in order and returned in `handles` ("@word" lowercased → pubkey).
 */
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NO_MENTIONS = { content: "", handles: null };
export function linkPlainMentions(content, pubkeys, profiles) {
  if (!content || !pubkeys?.length || !content.includes("@")) return { ...NO_MENTIONS, content: content || "" };
  const tagged = [...new Set(pubkeys.map(normPubkey).filter(isHexPubkey))];
  const byName = new Map();
  for (const k of tagged) {
    const p = profiles?.[k];
    const names = [p?.display_name, p?._raw?.display_name, p?._raw?.displayName, p?._raw?.name, p?.name, ...knownProfileNames(k)];
    for (const n of names) {
      const name = typeof n === "string" ? n.trim().toLowerCase() : "";
      if (name && !byName.has(name)) byName.set(name, k);
    }
  }
  const matched = new Set();
  let out = content;
  if (byName.size) {
    const names = [...byName.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
    try {
      const re = new RegExp(`(?<!\\S)@(${names.join("|")})(?![\\p{L}\\p{N}_])`, "giu");
      out = content.replace(re, (m, name) => {
        const pk = byName.get(name.toLowerCase());
        if (!pk) return m;
        matched.add(pk);
        return `nostr:${nip19Lib.npubEncode(pk)}`;
      });
    } catch { out = content; }
  }

  // Leftover plain "@word"s (not npub/nprofile) ↔ leftover tagged pubkeys, in order
  const leftoverPks = tagged.filter(k => !matched.has(k));
  const words = [...out.matchAll(/(?<!\S)@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu)]
    .map(m => m[0].replace(/[.-]+$/, "").toLowerCase())
    .filter(w => !/^@(?:npub1|nprofile1)/.test(w));
  let handles = null;
  if (leftoverPks.length && words.length === leftoverPks.length) {
    handles = new Map(words.map((w, i) => [w, leftoverPks[i]]));
  }
  return { content: out, handles };
}
