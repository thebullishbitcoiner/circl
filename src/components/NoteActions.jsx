import { useState, useRef, useCallback, useLayoutEffect, useEffect } from "react";
import { createPortal } from "react-dom";
import { Zi, Hi, Ri, Rpi, Bi } from "./icons.jsx";

// Action row icon size (px). Count text size lives in app.css (.note-actions).
const ICON = 16;
// When labels don't all fit, they're hidden in this order (longest words first).
const LABEL_DROP_ORDER = ["react", "repost", "reply", "zap"];
import { haptic, replyCountBreakdown, repostAndQuoteCount as computeRepostCount, repostItemsFor, addressableCoordinate } from "../utils.js";
import { useNavigation } from "../context/NavigationContext.jsx";
import { broadcastEvent } from "../nostr.js";
import ZapBadges from "./ZapBadges.jsx";
import ZapModal from "./ZapModal.jsx";
import ZapAnimation from "./ZapAnimation.jsx";
import EmojiPickerSheet from "./EmojiPickerSheet.jsx";
import ComposeSheet from "./ComposeSheet.jsx";
import RepostSheet from "./RepostSheet.jsx";

export default function NoteActions({
  event, profiles, myPubkey, myProfile, events: allEvents,
  repostCount: repostCountProp,
  commentCount,   // overrides the reply count (e.g. NIP-22 comments on an article)
  onOpenThread, onOpenZaps, onOpenReactions, onOpenReposts,
  onOpenReplies,   // reply count tapped; defaults to opening the thread
  onPublish, onBookmark, isBookmarked, publishEvent, onPrepend,
  getLocalZaps, addLocalZap, getLocalReactions, setLocalReaction, getLocalReposts, getLocalReplies,
  onRequestModal, onDismissModal,
  sendZap, defaultZapAmount = 21, defaultZapMsg = "", onZapFail,
  customEmojis,
  additionalEventIds = [],
  addressableCoord,
  hideFilteredHint = false,
}) {
  // "kind:pubkey:d" coordinate for addressable events (30023/30030/30311/…) so
  // reactions, zaps and reposts attach to the replaceable event, not just one
  // version's id. Auto-detected from the event; kind-1 notes resolve to null.
  const coord = addressableCoord ?? addressableCoordinate(event);

  const nav = useNavigation();
  const { isTrusted, wotActive, isMuted } = nav;
  // Lists behind the counts: fall back to the app-wide handlers when a card doesn't pass them
  onOpenZaps      = onOpenZaps      ?? nav.onOpenZaps;
  onOpenReactions = onOpenReactions ?? nav.onOpenReactions;
  onOpenReposts   = onOpenReposts   ?? nav.onOpenReposts;
  // A reply is hidden if its author is muted or (when WoT is active) outside your
  // trust graph. You and the note's author always pass.
  const replyHidden = pk =>
    !!isMuted?.(pk) ||
    (wotActive && !!isTrusted && !isTrusted(pk) && pk !== myPubkey && pk !== event.pubkey);
  const replyStats = [event.id, ...additionalEventIds].reduce((acc, id) => {
    const b = replyCountBreakdown(id, allEvents, getLocalReplies?.(id), replyHidden);
    return { total: acc.total + b.total, hidden: acc.hidden + b.hidden, visible: acc.visible + b.visible };
  }, { total: 0, hidden: 0, visible: 0 });
  const filteredReplyCount = hideFilteredHint ? 0 : replyStats.hidden;

  const primaryReactions = getLocalReactions?.(event.id) ?? [];
  const reactions = additionalEventIds.length === 0 ? primaryReactions : (() => {
    const seen = new Set(primaryReactions.map(r => r.id).filter(Boolean));
    const extra = additionalEventIds.flatMap(id => (getLocalReactions?.(id) ?? []).filter(r => !r.id || !seen.has(r.id)));
    return [...primaryReactions, ...extra];
  })();
  const rCount = commentCount ?? replyStats.visible;
  const primaryZaps = getLocalZaps?.(event.id) ?? [];
  const localZaps = additionalEventIds.length === 0 ? primaryZaps : (() => {
    const seen = new Set(primaryZaps.map(z => z.id).filter(Boolean));
    const extra = additionalEventIds.flatMap(id => (getLocalZaps?.(id) ?? []).filter(z => !z.id || !seen.has(z.id)));
    return [...primaryZaps, ...extra].sort((a, b) => b.amount - a.amount);
  })();
  const myReaction   = reactions.find(r => (r.pk ?? r) === myPubkey);

  const [reaction,     setReaction]     = useState(myReaction?.emoji || null);
  // Keep in step with the shared store, e.g. when another action row for the same event reacts.
  useEffect(() => {
    if (myReaction?.emoji && !reaction) setReaction(myReaction.emoji);
  }, [myReaction?.emoji]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resolve a custom emoji string like ":name:" to an image URL.
  // Checks the stored reaction's own tags first (relay-loaded events already carry the URL),
  // then falls back to the user's emoji list (picker-chosen reactions).
  const reactionEmojiUrl = (() => {
    if (!reaction) return null;
    const m = reaction.match(/^:([a-zA-Z0-9_-]+):$/);
    if (!m) return null;
    const name = m[1];
    const fromTags = myReaction?.tags?.find(t => t[0] === "emoji" && t[1] === name)?.[2];
    if (fromTags) return fromTags;
    return customEmojis?.find(e => e.name === name)?.url ?? null;
  })();
  const [showZapModal, setShowZapModal] = useState(false);
  const [localModal,   setLocalModal]   = useState(null);
  const zapBtnRef     = useRef(null);
  const reactBtnRef   = useRef(null);
  const zapAnimCoords = useRef(null);

  const recipientLnAddr = profiles[event.pubkey]?.lud16 || profiles[event.pubkey]?.lud06 || null;

  const dismiss   = () => { onDismissModal?.(); setLocalModal(null); };
  const openModal = node => {
    if (onRequestModal) onRequestModal(node);
    else setLocalModal(node);
  };

  const addZap = ({ amount, msg }) => {
    addLocalZap?.(event.id, { zapper: myPubkey, amount: amount * 1000, comment: msg || "" });
  };

  const doSendZap = useCallback(async ({ amount, msg, onPaid }) => {
    if (!sendZap) { onZapFail?.("no_wallet"); return; }
    if (!recipientLnAddr) { onZapFail?.("no_lud16"); return; }
    const result = await sendZap({ amountSats: amount, recipientLnAddr, recipientPubkey: event.pubkey, eventId: event.id, eventKind: event.kind, aTag: coord, msg, onPaid });
    if (!result.ok) onZapFail?.(result.reason);
  }, [sendZap, recipientLnAddr, event.pubkey, event.id, event.kind, coord, onZapFail]);

  const playZapAnim = () => {
    const r = zapBtnRef.current?.isConnected ? zapBtnRef.current.getBoundingClientRect() : null;
    const coords = r && r.width ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : { cx: window.innerWidth / 2, cy: window.innerHeight / 2 };
    if (coords) openModal(<ZapAnimation cx={coords.cx} cy={coords.cy} onDone={dismiss} />);
  };

  // Wallet can't cover it: no animation or count yet. The invoice sheet opens straight
  // away and both happen once it's paid (the receipt itself adds the zap).
  const zapViaInvoice = ({ amount, msg }) => {
    if (!sendZap?.lacksBalance?.(amount) || !recipientLnAddr) return false;
    doSendZap({ amount, msg, onPaid: () => { haptic.zap(); playZapAnim(); } });
    if (event.pubkey !== myPubkey) broadcastEvent(event, { silent: true });
    return true;
  };

  const handleZapFromModal = ({ amount, msg }) => {
    setShowZapModal(false);
    if (zapViaInvoice({ amount, msg })) return;
    if (zapBtnRef.current) {
      const r = zapBtnRef.current.getBoundingClientRect();
      zapAnimCoords.current = { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    }
    const coords = zapAnimCoords.current;
    if (coords) openModal(<ZapAnimation cx={coords.cx} cy={coords.cy} onDone={dismiss} />);
    setTimeout(() => { addZap({ amount, msg }); doSendZap({ amount, msg }); }, 680);
    if (event.pubkey !== myPubkey) broadcastEvent(event, { silent: true });
  };

  const handleZapInstant = useCallback(() => {
    if (zapViaInvoice({ amount: defaultZapAmount, msg: defaultZapMsg })) return;
    haptic.zap();
    const coords = zapBtnRef.current
      ? (() => { const r = zapBtnRef.current.getBoundingClientRect(); return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()
      : null;
    if (coords) openModal(<ZapAnimation cx={coords.cx} cy={coords.cy} onDone={dismiss} />);
    setTimeout(() => { addZap({ amount: defaultZapAmount, msg: defaultZapMsg }); doSendZap({ amount: defaultZapAmount, msg: defaultZapMsg }); }, 680);
    if (event.pubkey !== myPubkey) broadcastEvent(event, { silent: true });
  }, [localZaps, defaultZapAmount, defaultZapMsg, doSendZap, event, myPubkey]);

  const publishReaction = useCallback((content, emojiTag) => {
    const tags = [["e", event.id], ["p", event.pubkey]];
    if (coord) { tags.push(["a", coord]); tags.push(["k", String(event.kind)]); }
    if (emojiTag) tags.push(emojiTag);
    publishEvent?.({ kind: 7, content, tags });
  }, [publishEvent, event.id, event.pubkey, event.kind, coord]);

  const handleReact = useCallback((emoji = "💜") => {
    if (reaction) return;
    haptic.tap();
    setReaction(emoji);
    if (setLocalReaction) setLocalReaction(event.id, myPubkey, emoji);
    publishReaction(emoji);
    if (event.pubkey !== myPubkey) broadcastEvent(event, { silent: true });
  }, [reaction, publishReaction, event, myPubkey]);

  // One row, Threads-style: the icon does the action, the number next to it
  // opens who did it (zappers, reactions, reposts/quotes, replies).
  const allIds = [event.id, ...additionalEventIds];
  const repostCount = (repostCountProp ?? computeRepostCount(event.id, allEvents, getLocalReposts?.(event.id)))
    + additionalEventIds.reduce((s, id) => s + computeRepostCount(id, allEvents, getLocalReposts?.(id)), 0);
  const openReplies = onOpenReplies ?? onOpenThread;
  const openReposts = onOpenReposts && (() => onOpenReposts({
    eventId: event.id,
    reposts: repostItemsFor(allIds, allEvents || [], allIds.flatMap(id => getLocalReposts?.(id) ?? [])),
  }));
  const plural = (n, one, many) => (n === 1 ? one : many);

  // Labels ("3 replies") show whenever they fit. If the row would run past the
  // card's edge, labels drop one at a time, longest word first, until it fits
  // (the numbers stay). Re-checked when the counts or the row's width change;
  // runs before paint, so nothing flickers.
  const rowRef = useRef(null);
  const [dropped, setDropped] = useState(0);   // how many of LABEL_DROP_ORDER are hidden
  const countsKey = `${localZaps.length}|${reactions.length}|${rCount}|${repostCount}`;
  useLayoutEffect(() => { setDropped(0); }, [countsKey]);
  useLayoutEffect(() => {
    const el = rowRef.current;
    if (dropped < LABEL_DROP_ORDER.length && el && el.scrollWidth > el.clientWidth + 1) setDropped(d => d + 1);
  });
  useEffect(() => {
    const el = rowRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let lastW = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth !== lastW) { lastW = el.clientWidth; setDropped(0); }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The number plus a short word ("3 replies") gives a bigger, clearer tap target.
  const count = (key, value, word, onOpen, ariaLabel, style) => {
    if (!value) return null;
    const showWord = LABEL_DROP_ORDER.indexOf(key) >= dropped;
    // A real space (not a margin) keeps the underline continuous under "2 zaps"
    const body = <span className="action-count-text">{value}{showWord && <>{" "}<span className="action-count-label">{word}</span></>}</span>;
    if (!onOpen) return <span className="action-count static" style={style}>{body}</span>;
    return (
      <button type="button" className="action-count" style={style} aria-label={ariaLabel}
        onClick={e => { e.stopPropagation(); onOpen(); }}>
        {body}
      </button>
    );
  };

  const handleReactPick = useCallback(picked => {
    haptic.tap();
    const isCustom = picked && typeof picked === "object";
    const displayEmoji = isCustom ? picked.content : picked;
    const emojiTag    = isCustom ? picked.emojiTag  : null;
    setReaction(displayEmoji);
    if (setLocalReaction) setLocalReaction(event.id, myPubkey, displayEmoji, emojiTag ? { tags: [emojiTag] } : {});
    publishReaction(displayEmoji, emojiTag);
    if (event.pubkey !== myPubkey) broadcastEvent(event, { silent: true });
  }, [publishReaction, event, myPubkey]);

  return (
    <>
      <div onClick={e => e.stopPropagation()} style={{ marginTop: 8 }}>
        <ZapBadges zaps={localZaps} eventId={event.id} profiles={profiles}
          onOpenZaps={() => onOpenZaps?.({ eventId: event.id, zaps: localZaps })} />
        <div className="note-actions" ref={rowRef}>
          <div className="action-group">
          <button ref={zapBtnRef} className="action-btn" aria-label="Zap"
            onClick={e => { e.stopPropagation(); handleZapInstant(); }}
            onMouseDown={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); setShowZapModal(true); }, 600); window.addEventListener("mouseup", () => clearTimeout(t), { once: true }); }}
            onTouchStart={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); setShowZapModal(true); }, 600); window.addEventListener("touchend", () => clearTimeout(t), { once: true }); }}
          >
            <Zi s={ICON} />
          </button>
          {count("zap", localZaps.length, plural(localZaps.length, "zap", "zaps"), onOpenZaps && (() => onOpenZaps({ eventId: event.id, zaps: localZaps })), `${localZaps.length} zaps, see who zapped`)}
          </div>
          <div className="action-group">
          <button ref={reactBtnRef} className={`action-btn${reaction ? " reacted" : ""}`} aria-label="React"
            style={reaction ? { color: "var(--primary)" } : {}}
            onClick={e => { e.stopPropagation(); handleReact(); }}
            onMouseDown={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); const rect = reactBtnRef.current?.getBoundingClientRect(); openModal(<EmojiPickerSheet customEmojis={customEmojis} triggerRect={rect} onPick={emoji => { handleReactPick(emoji); dismiss(); }} onDismiss={dismiss} />); }, 600); window.addEventListener("mouseup", () => clearTimeout(t), { once: true }); }}
            onTouchStart={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); const rect = reactBtnRef.current?.getBoundingClientRect(); openModal(<EmojiPickerSheet customEmojis={customEmojis} triggerRect={rect} onPick={emoji => { handleReactPick(emoji); dismiss(); }} onDismiss={dismiss} />); }, 600); window.addEventListener("touchend", () => clearTimeout(t), { once: true }); }}
          >
            {reaction && reaction !== "💜"
              ? reactionEmojiUrl
                ? <img src={reactionEmojiUrl} alt={reaction} style={{ width: ICON + 2, height: ICON + 2, objectFit: "contain", verticalAlign: "middle", display: "inline-block" }} />
                : <span style={{ fontSize: ICON, lineHeight: 1 }}>{reaction}</span>
              : <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill={reaction ? "var(--primary)" : "none"} stroke={reaction ? "var(--primary)" : "currentColor"} strokeWidth={2}><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" /></svg>
            }
          </button>
          {count("react", reactions.length, plural(reactions.length, "reaction", "reactions"), onOpenReactions && (() => onOpenReactions({ eventId: event.id, reactions })), `${reactions.length} reactions, see who reacted`, reaction ? { color: "var(--primary)" } : undefined)}
          </div>
          <div className="action-group">
          <button className="action-btn" aria-label="Reply"
            onClick={e => { e.stopPropagation(); openModal(<ComposeSheet replyTo={event} profiles={profiles} myPubkey={myPubkey} myProfile={myProfile} events={allEvents} publishEvent={publishEvent} onPrepend={onPrepend} onDismiss={dismiss} customEmojis={customEmojis} />); }}>
            <Ri s={ICON} />
          </button>
          {count("reply", rCount, (commentCount != null || coord) ? plural(rCount, "comment", "comments") : plural(rCount, "reply", "replies"), openReplies && (() => openReplies(event)), `${rCount} replies, show replies`)}
          </div>
          <div className="action-group">
          <button className="action-btn" aria-label="Repost"
            onClick={e => { e.stopPropagation(); openModal(<RepostSheet event={event} profiles={profiles} publishEvent={publishEvent} onPrepend={onPrepend} onQuoteRepost={() => openModal(<ComposeSheet quotedEvent={event} profiles={profiles} myPubkey={myPubkey} myProfile={myProfile} events={allEvents} publishEvent={publishEvent} onPrepend={onPrepend} onDismiss={dismiss} customEmojis={customEmojis} />)} onDismiss={dismiss} />); }}
            onMouseDown={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); openModal(<ComposeSheet quotedEvent={event} profiles={profiles} myPubkey={myPubkey} myProfile={myProfile} events={allEvents} publishEvent={publishEvent} onPrepend={onPrepend} onDismiss={dismiss} customEmojis={customEmojis} />); }, 600); window.addEventListener("mouseup", () => clearTimeout(t), { once: true }); }}
            onTouchStart={e => { e.stopPropagation(); const t = setTimeout(() => { haptic.longPress(); openModal(<ComposeSheet quotedEvent={event} profiles={profiles} myPubkey={myPubkey} myProfile={myProfile} events={allEvents} publishEvent={publishEvent} onPrepend={onPrepend} onDismiss={dismiss} customEmojis={customEmojis} />); }, 600); window.addEventListener("touchend", () => clearTimeout(t), { once: true }); }}
          >
            <Rpi s={ICON} />
          </button>
          {count("repost", repostCount, plural(repostCount, "repost", "reposts"), openReposts, `${repostCount} reposts, see who reposted`)}
          </div>
          <button className={`action-btn${isBookmarked?.(event) ? " saved" : ""}`} aria-label="Bookmark"
            onClick={e => { e.stopPropagation(); onBookmark?.(event); }}>
            <Bi f={!!isBookmarked?.(event)} s={ICON} />
          </button>
        </div>
        {filteredReplyCount > 0 && (
          <button
            type="button"
            onClick={e => { e.stopPropagation(); onOpenThread?.(event); }}
            style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 4, background: "none", border: "none", padding: 0, cursor: "pointer", color: "var(--text-faint)", fontFamily: "'DM Sans',sans-serif", fontSize: 11.5 }}
          >
            <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg>
            {filteredReplyCount} {filteredReplyCount === 1 ? "reply" : "replies"} filtered
          </button>
        )}
      </div>
      {showZapModal && createPortal(<ZapModal event={event} profiles={profiles} defaultAmount={defaultZapAmount} defaultMsg={defaultZapMsg} onZap={handleZapFromModal} onDismiss={() => setShowZapModal(false)} />, document.body)}
      {localModal && createPortal(localModal, document.body)}
    </>
  );
}
