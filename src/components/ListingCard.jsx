import { memo } from "react";
import Avatar from "./Avatar.jsx";
import { displayName } from "../utils.js";
import { parseListing, formatPrice, listingBadges } from "../utils/listings.js";

function ListingCard({ event, onSelect, delay = 0, seller, profiles }) {
  const l = parseListing(event);
  const image = l.images[0]?.url || null;
  const price = formatPrice(l.price);
  const badges = listingBadges(l);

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
