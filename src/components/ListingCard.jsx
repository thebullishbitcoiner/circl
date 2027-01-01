import { memo } from "react";
import Avatar from "./Avatar.jsx";
import { displayName } from "../utils.js";
import { parseListing, formatPrice, listingBadges } from "../utils/listings.js";

function ListingCard({ event, onSelect, delay = 0, seller, profiles, layout = "grid" }) {
  const l = parseListing(event);
  const image = l.images[0]?.url || null;
  const price = formatPrice(l.price);
  const badges = listingBadges(l);

  if (layout === "list") {
    return (
      <div className="listing-row" style={{ animationDelay: `${delay}s` }} onClick={() => onSelect?.(event)}>
        <div className="listing-row-image">
          {image
            ? <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
            : <div className="listing-tile-placeholder" style={{ fontSize: 20 }}>◎</div>}
        </div>
        <div className="listing-row-body">
          <div className="listing-row-top">
            <span className="listing-tile-title" style={{ marginBottom: 0 }}>{l.title || "Untitled"}</span>
            {badges[0] && <span className={`listing-row-badge listing-tile-badge--${badges[0].cls}`}>{badges[0].label}</span>}
          </div>
          {price && <div className="listing-tile-price" style={{ marginBottom: 2 }}>{price}</div>}
          {l.summary && <div className="listing-row-summary">{l.summary}</div>}
          {seller && (
            <div className="listing-tile-seller" style={{ marginTop: 3 }}>
              <Avatar pk={seller} profiles={profiles} size={14} />
              <span>{displayName(seller, profiles)}</span>
              {l.location && <span className="listing-row-loc">· {l.location}</span>}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="listing-tile"
      style={{ animationDelay: `${delay}s`, cursor: "pointer" }}
      onClick={() => onSelect?.(event)}
    >
      <div className="listing-tile-image">
        {image
          ? <img src={image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
          : <div className="listing-tile-placeholder">◎</div>
        }
        {badges[0] && <span className={`listing-tile-badge listing-tile-badge--${badges[0].cls}`}>{badges[0].label}</span>}
      </div>
      <div className="listing-tile-body">
        {l.title && <div className="listing-tile-title">{l.title}</div>}
        {price   && <div className="listing-tile-price">{price}</div>}
        {l.summary && <div className="listing-tile-summary">{l.summary}</div>}
        {seller && (
          <div className="listing-tile-seller">
            <Avatar pk={seller} profiles={profiles} size={16} />
            <span>{displayName(seller, profiles)}</span>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(ListingCard);
