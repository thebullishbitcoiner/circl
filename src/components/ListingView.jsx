import { useState } from "react";
import { createPortal } from "react-dom";
import NoteContent, { MediaMosaic } from "./NoteContent.jsx";
import ZapOutModal from "./ZapOutModal.jsx";
import MediaLightbox from "./MediaLightbox.jsx";
import { parseListing, formatPrice, listingBadges } from "../utils/listings.js";

const FORMAT_LABEL = { physical: "Physical item", digital: "Digital item" };

// Whitespace-insensitive, so "a. \nb" and "a.\nb" compare equal.
const norm = s => (s || "").replace(/\s+/g, " ").trim();

/** Read-only body of a listing: photos, price, status, details, description. */
export default function ListingView({ event, profiles, myPubkey, onOpenProfile, scrollable = false }) {
  const [zapOutOpen, setZapOutOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(null);

  const l = parseListing(event);
  const price = formatPrice(l.price);
  const badges = listingBadges(l);
  const sellerLnAddr = profiles?.[event.pubkey]?.lud16 || profiles?.[event.pubkey]?.lud06 || null;
  const mosaicItems = l.images.map(({ url }) => ({ url, type: "image" }));
  // Many clients copy the description into the summary; don't show it twice.
  const showSummary = !!l.summary && !norm(event.content).startsWith(norm(l.summary));
  const details = [
    l.format && FORMAT_LABEL[l.format] ? ["Type", FORMAT_LABEL[l.format]] : null,
    l.stock != null && l.stock > 0 ? ["In stock", String(l.stock)] : null,
    l.weight ? ["Weight", l.weight] : null,
    l.dimensions ? ["Size", l.dimensions] : null,
    ...l.specs,
  ].filter(Boolean);

  return (
    <>
      {mosaicItems.length > 0 && (
        <div style={{ padding: "12px 16px 0", flexShrink: 0 }}>
          <MediaMosaic items={mosaicItems} onItemClick={i => setLightboxIndex(i)} />
        </div>
      )}
      <div style={{ padding: "12px 16px", ...(scrollable ? { overflowY: "auto", flex: 1, minHeight: 0 } : {}) }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
          {l.title && <span style={{ fontWeight: 700, fontSize: 17, flex: 1, minWidth: 0 }}>{l.title}</span>}
          {badges.map(b => (
            <span key={b.label} className={`zap-goal-badge${b.cls === "sold" ? " zap-goal-badge-closed" : ""}`}
              style={b.cls === "sold" ? undefined : { background: "var(--border)", color: "var(--text-faint)" }}>{b.label}</span>
          ))}
        </div>
        {price && <div style={{ fontSize: 16, fontWeight: 700, color: "var(--primary)", marginBottom: 8 }}>{price}</div>}
        {showSummary && <div style={{ fontSize: 14, color: "var(--text-secondary, var(--text-faint))", marginBottom: 10 }}>{l.summary}</div>}
        {l.location && (
          <div style={{ fontSize: 13, color: "var(--text-faint)", display: "flex", alignItems: "center", gap: 4, marginBottom: 10 }}>
            <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} style={{ flexShrink: 0 }}><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" /><circle cx="12" cy="10" r="3" /></svg>
            {l.location}
          </div>
        )}
        {event.content && (
          <NoteContent content={event.content} tags={event.tags} profiles={profiles} onOpenProfile={onOpenProfile} allowEmbeds={false} className="note-text" />
        )}
        {details.length > 0 && (
          <div className="listing-details">
            {details.map(([k, v], i) => (
              <div key={`${k}-${i}`} className="listing-details-row">
                <span className="listing-details-key">{k}</span>
                <span className="listing-details-val">{v}</span>
              </div>
            ))}
          </div>
        )}
        {l.hashtags.length > 0 && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
            {l.hashtags.map(tag => (
              <span key={tag} style={{ fontSize: 12, color: "var(--primary)", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 50, padding: "2px 10px" }}>#{tag}</span>
            ))}
          </div>
        )}
      </div>
      {sellerLnAddr && !l.isDraft && event.pubkey !== myPubkey && (
        <div style={{ padding: "0 16px 16px", flexShrink: 0 }}>
          <button type="button" className="zap-send-btn" style={{ width: "100%" }} onClick={() => setZapOutOpen(true)}>
            ⚡ Zap Out
          </button>
        </div>
      )}

      {lightboxIndex != null && mosaicItems.length > 0 && (
        <MediaLightbox items={mosaicItems} index={lightboxIndex} onClose={() => setLightboxIndex(null)} onIndexChange={setLightboxIndex} />
      )}
      {zapOutOpen && createPortal(
        <ZapOutModal event={event} sellerLnAddr={sellerLnAddr} onClose={() => setZapOutOpen(false)} />,
        document.body
      )}
    </>
  );
}
