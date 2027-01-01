import { useState } from "react";
import { createPortal } from "react-dom";
import Avatar from "./Avatar.jsx";
import ListingDetailModal from "./ListingDetailModal.jsx";
import { displayName } from "../utils.js";
import { parseListing, formatPrice, listingBadges } from "../utils/listings.js";
import { useNavigation } from "../context/NavigationContext.jsx";

/** Compact card for a classified listing linked inside a note. Opens the listing on tap. */
export default function ListingEmbed({ event, profiles, onOpenProfile }) {
  const { myPubkey } = useNavigation();
  const [open, setOpen] = useState(false);
  const l = parseListing(event);
  const price = formatPrice(l.price);
  const badge = listingBadges(l)[0];
  const image = l.images[0]?.url;

  return (
    <>
      <div className="listing-embed" role="presentation" onClick={e => { e.stopPropagation(); setOpen(true); }}>
        <div className="listing-embed-image">
          {image ? <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <div className="listing-tile-placeholder">◎</div>}
        </div>
        <div className="listing-embed-body">
          <div className="note-embed-head" style={{ marginBottom: 2 }}>
            <div onClick={e => { e.stopPropagation(); onOpenProfile?.(event.pubkey); }} role="presentation">
              <Avatar pk={event.pubkey} profiles={profiles} size={16} />
            </div>
            <span className="note-embed-name" onClick={e => { e.stopPropagation(); onOpenProfile?.(event.pubkey); }} role="presentation">
              {displayName(event.pubkey, profiles)}
            </span>
            <span className="listing-embed-kind">Listing</span>
          </div>
          {l.title && <div className="listing-tile-title">{l.title}</div>}
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            {price && <span className="listing-tile-price">{price}</span>}
            {badge && <span className={`listing-tile-badge listing-tile-badge--${badge.cls}`} style={{ position: "static" }}>{badge.label}</span>}
          </div>
          {l.summary && <div className="listing-tile-summary">{l.summary}</div>}
        </div>
      </div>
      {open && createPortal(
        <ListingDetailModal event={event} profiles={profiles} myPubkey={myPubkey} onOpenProfile={onOpenProfile} onClose={() => setOpen(false)} />,
        document.body
      )}
    </>
  );
}
