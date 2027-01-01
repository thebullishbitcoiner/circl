import { useState } from "react";
import { createPortal } from "react-dom";
import Overlay from "./Overlay.jsx";
import Avatar from "./Avatar.jsx";
import NoteJsonModal from "./NoteJsonModal.jsx";
import ListingView from "./ListingView.jsx";
import { ListingContextMenu } from "./ListingDetail.jsx";
import { displayName, nip05OrNpub, relativeTime } from "../utils.js";

/** A listing opened from outside its seller's profile (e.g. linked in a note). Read-only. */
export default function ListingDetailModal({ event, profiles, myPubkey, onOpenProfile, onClose }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const openProfile = e => { e.stopPropagation(); onOpenProfile?.(event.pubkey); onClose(); };

  return (
    <Overlay onDismiss={onClose} centered>
      <div className="action-sheet" style={{ maxWidth: 480, width: "100%", padding: 0, overflow: "hidden", maxHeight: "90vh", display: "flex", flexDirection: "column", borderRadius: 20 }} onClick={e => e.stopPropagation()}>
        <div className="note-header" style={{ padding: "8px 16px", position: "relative", flexShrink: 0 }}>
          <div onClick={openProfile} style={{ cursor: "pointer", flexShrink: 0 }}>
            <Avatar pk={event.pubkey} profiles={profiles} size={36} />
          </div>
          <div className="note-meta">
            <div className="note-meta-top">
              <span className="note-name" style={{ cursor: "pointer" }} onClick={openProfile}>{displayName(event.pubkey, profiles)}</span>
              <span className="meta-dot" aria-hidden="true">·</span>
              <span className="note-time">{relativeTime(event.created_at)}</span>
            </div>
            <span className="note-npub">{nip05OrNpub(event.pubkey, profiles)}</span>
          </div>
          <button type="button" className="note-card-menu-btn" onClick={e => { e.stopPropagation(); setMenuOpen(v => !v); }} aria-label="More options">
            <span /><span /><span />
          </button>
          {menuOpen && <ListingContextMenu event={event} onClose={() => setMenuOpen(false)} onViewJson={() => setJsonOpen(true)} />}
        </div>

        <div style={{ overflowY: "auto", flex: 1, minHeight: 0 }}>
          <ListingView event={event} profiles={profiles} myPubkey={myPubkey} onOpenProfile={pk => { onOpenProfile?.(pk); onClose(); }} />
        </div>

        <button type="button" className="action-sheet-cancel" style={{ marginBottom: 16, flexShrink: 0 }} onClick={onClose}>Close</button>
      </div>
      {jsonOpen && createPortal(<NoteJsonModal event={event} onClose={() => setJsonOpen(false)} />, document.body)}
    </Overlay>
  );
}
