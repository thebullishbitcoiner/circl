import { Fragment } from "react";
import { displayName, decodeMentionToken, MENTION_BODY_SRC } from "../utils.js";

function trimUrlToken(url) {
  return url.replace(/(?:[),.;:!?*»\]}]|[^\x00-\x7F])+$/, "");
}

// Explicit scheme allowlist (mirrors ProfileText.jsx's toHref) rather than relying
// only on the regexes above happening to never match a dangerous scheme — keeps
// this safe even if SPLIT_RE/BARE_URL_RE are ever loosened later.
function safeHref(url) {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") ? u.toString() : null;
  } catch {
    return null;
  }
}

// Matches garbage left behind when the bech32 regex stops at a non-bech32 char that
// was actually part of a corrupted nostr entity HRP (e.g. "ofile1qqs8…" from a
// mangled "nprofile1qqs8…"). Pattern: up to 12 non-whitespace non-separator chars,
// then "1" (bech32 separator), then 30+ bech32 data chars.
const BECH32_GARBAGE_RE = /^[^\s1]{0,12}1[023456789acdefghjklmnpqrstuvwxyz]{30,}/;

// Common TLDs used to detect bare URLs (no protocol) like "example.com" or "github.com/path".
const _TLD = "com|net|org|io|co|app|dev|xyz|me|info|biz|gov|edu|tv|fm|gg|ai|so|uk|us|ca|au|de|fr|jp|br|ru|in|it|nl|es|pl|se|no|fi|ch|be|nz|mx|sg|hk|za|ae|ng|ke|ly|sh|social|media|news";
// Host = dot-separated non-empty labels ending in a known TLD that isn't followed by
// more letters (so "easy...run" or "a.company" aren't links), then an optional path.
const _HOST = `[a-zA-Z0-9][a-zA-Z0-9-]*(?:\\.[a-zA-Z0-9-]+)*\\.(?:${_TLD})(?![a-zA-Z0-9-])`;
const _BARE = `(?:www\\.[^\\s<>'"]+|${_HOST}(?:[/?#:][^\\s<>'"]*)?)`;
const SPLIT_RE = new RegExp(
  `(https?://[^\\s<>'"]+|(?<!\\S)${_BARE}|nostr:${MENTION_BODY_SRC}|(?<!\\S)${MENTION_BODY_SRC}|#[a-zA-Z0-9][a-zA-Z0-9_]+|(?<!\\S)@\\S+|:[a-zA-Z0-9_]+:)`,
  "gi"
);
const BARE_URL_RE = new RegExp(`^(?:www\\.|${_HOST})`, "i");

// Order matters: ***bold-italic*** before **bold** before *italic*, all before single *.
// Excludes newlines and delimiter chars inside spans to prevent runaway matches.
const INLINE_MD_RE = /(\*\*\*[^*\n]+\*\*\*|\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|\*[^*\n]+\*)/g;

function applyInlineMarkdown(text, keyPrefix) {
  const parts = [];
  let last = 0;
  const re = new RegExp(INLINE_MD_RE.source, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const token = m[0];
    const key = `${keyPrefix}-md-${m.index}`;
    if (token.startsWith("***")) {
      parts.push(<strong key={key}><em>{token.slice(3, -3)}</em></strong>);
    } else if (token.startsWith("**")) {
      parts.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      parts.push(<del key={key}>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("`")) {
      parts.push(<code key={key} className="note-code">{token.slice(1, -1)}</code>);
    } else {
      parts.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = m.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export default function NoteText({ content, profiles, onOpenProfile, onOpenHashtag, customEmojis, mentionHandles, className = "note-text", style = {} }) {
  const parts = content.split(SPLIT_RE);

  // Plain "@handle" text: link only when a loaded profile's name matches, else leave as text
  const findHandle = mention => {
    const handle = mention.slice(1).toLowerCase();
    return Object.entries(profiles || {}).find(([, p]) =>
      p.name?.toLowerCase() === handle ||
      p.name?.toLowerCase().replace(/\s+/g, "") === handle
    )?.[0] ?? null;
  };

  const renderMention = (key, { pubkey, trailing }) => (
    <Fragment key={key}>
      <span
        className="ix-mention"
        style={{ cursor: "pointer" }}
        onClick={e => { e.stopPropagation(); onOpenProfile?.(pubkey); }}
      >
        @{displayName(pubkey, profiles)}
      </span>
      {trailing}
    </Fragment>
  );

  const elements = [];
  let prevWasDecodedNostr = false;

  for (let i = 0; i < parts.length; i++) {
    let part = parts[i];
    if (!part) { prevWasDecodedNostr = false; continue; }

    if (/^#[a-zA-Z0-9][a-zA-Z0-9_]+$/.test(part)) {
      const tag = part.slice(1);
      elements.push(
        <span key={i} className="note-hashtag" onClick={e => { e.stopPropagation(); onOpenHashtag?.(tag); }}>
          {part}
        </span>
      );
      prevWasDecodedNostr = false;

    } else if (part.startsWith("@")) {
      const decoded = decodeMentionToken(part);
      if (decoded) {
        elements.push(renderMention(i, decoded));
        prevWasDecodedNostr = true;
      } else {
        // "@word," → link "@word", keep the punctuation as text
        const word = (part.match(/^@[\p{L}\p{N}_][\p{L}\p{N}_.-]*/u)?.[0] ?? part).replace(/[.-]+$/, "");
        const pk = (word.length > 1 && mentionHandles?.get(word.toLowerCase())) || findHandle(part);
        if (pk) {
          const linked = mentionHandles?.get(word.toLowerCase()) === pk ? word : part;
          elements.push(
            <Fragment key={i}>
              <span className="ix-mention" style={{ cursor: "pointer" }}
                title={`@${displayName(pk, profiles)}`}
                onClick={e => { e.stopPropagation(); onOpenProfile?.(pk); }}>
                {linked}
              </span>
              {part.slice(linked.length)}
            </Fragment>
          );
        } else {
          elements.push(...applyInlineMarkdown(part, i));
        }
        prevWasDecodedNostr = false;
      }

    } else if (/^:[a-zA-Z0-9_]+:$/.test(part)) {
      const name = part.slice(1, -1);
      const url = customEmojis?.[name];
      if (url) {
        elements.push(
          <img key={i} src={url} alt={part} className="note-custom-emoji" />
        );
      } else {
        elements.push(part);
      }
      prevWasDecodedNostr = false;

    } else if (/^https?:\/\//i.test(part)) {
      const token = trimUrlToken(part);
      const trailing = part.slice(token.length);
      const href = safeHref(token);
      elements.push(
        href ? (
          <Fragment key={i}>
            <a className="note-link" href={href} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>
              {token.replace(/^https?:\/\//, "")}
            </a>
            {trailing}
          </Fragment>
        ) : part
      );
      prevWasDecodedNostr = false;

    } else if (BARE_URL_RE.test(part)) {
      const display = trimUrlToken(part);
      const trailing = part.slice(display.length);
      const href = safeHref(`https://${display}`);
      elements.push(
        href ? (
          <Fragment key={i}>
            <a className="note-link" href={href} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}>
              {display}
            </a>
            {trailing}
          </Fragment>
        ) : part
      );
      prevWasDecodedNostr = false;

    } else if (/^(?:nostr:)?(?:npub1|nprofile1)/i.test(part)) {
      const decoded = decodeMentionToken(part);
      if (decoded) {
        elements.push(renderMention(i, decoded));
        prevWasDecodedNostr = true;
      } else {
        elements.push(part);
        prevWasDecodedNostr = false;
      }

    } else {
      // Plain text. Strip bech32 garbage that immediately follows a decoded nostr entity —
      // it's the leftover HRP tail from a corrupted/concatenated nostr: URI.
      if (prevWasDecodedNostr) {
        part = part.replace(BECH32_GARBAGE_RE, "");
      }
      if (part) elements.push(...applyInlineMarkdown(part, i));
      prevWasDecodedNostr = false;
    }
  }

  return <p className={className} style={style}>{elements}</p>;
}
