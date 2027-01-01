import { useState } from "react";
import { createPortal } from "react-dom";
import NoteJsonModal from "./NoteJsonModal.jsx";
import ListingEditor from "./ListingEditor.jsx";
import ListingView from "./ListingView.jsx";
import { nip19 } from "../utils.js";
import { broadcastEvent } from "../nostr.js";
import { removeListing } from "../utils/listings.js";

export function ListingContextMenu({ event, onClose, onViewJson, onDelete }) {
  const isDraft = !!event._draft;
  const copyId = () => {
    let encoded = event.id || "";
    try {
      const d = event.tags?.find(t => t[0] === "d")?.[1] ?? "";
      encoded = "nostr:" + nip19.naddrEncode({ kind: event.kind, pubkey: event.pubkey, identifier: d });
    } catch {}
    navigator.clipboard?.writeText(encoded).catch(() => {});
    onClose();
  };
  return (
    <div className="note-card-menu" onClick={e => e.stopPropagation()}>
      {!isDraft && <button type="button" className="note-card-menu-item" onClick={copyId}>Copy Listing Link</button>}
      {!isDraft && <button type="button" className="note-card-menu-item" onClick={() => { broadcastEvent(event); onClose(); }}>Broadcast</button>}
      <button type="button" className="note-card-menu-item" onClick={() => { onClose(); onViewJson(); }}>View JSON</button>
      {onDelete && (
        <button type="button" className="note-card-menu-item note-card-menu-item--danger" onClick={() => { onDelete(); onClose(); }}>
          {isDraft ? "Delete Draft" : "Request Delete"}
        </button>
      )}
    </div>
  );
}

export default function ListingDetail({ event, profiles, myPubkey, blossomServers, onOpenProfile, publishEvent, onDelete, onUpdated, onBack }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);

  const isOwn = event.pubkey === myPubkey;

  const handleDelete = (publishEvent && isOwn)
    ? async () => {
        await removeListing(publishEvent, event);
        onDelete?.(event);
        onBack();
      }
    : null;

  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", padding: "8px 16px", borderBottom: "1px solid var(--border)", position: "relative" }}>
        <button
          type="button"
          onClick={onBack}
          style={{ display: "flex", alignItems: "center", gap: 4, background: "none", border: "none", cursor: "pointer", color: "var(--text-faint)", fontSize: 13, padding: "4px 0", fontFamily: "'DM Sans', sans-serif" }}
        >
          <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}><polyline points="15 18 9 12 15 6" /></svg>
          Listings
        </button>
        <div style={{ flex: 1 }} />
        <button type="button" className="note-card-menu-btn" onClick={e => { e.stopPropagation(); setMenuOpen(v => !v); }} aria-label="More options">
          <span /><span /><span />
        </button>
        {menuOpen && (
          <ListingContextMenu event={event} onClose={() => setMenuOpen(false)} onViewJson={() => setJsonOpen(true)} onDelete={handleDelete} />
        )}
      </div>

      {isOwn ? (
        <div style={{ padding: "12px 16px 16px" }}>
          <ListingEditor
            event={event}
            myPubkey={myPubkey}
            blossomServers={blossomServers}
            publishEvent={publishEvent}
            onSaved={(saved, original) => { onUpdated?.(original, saved); onBack(); }}
          />
        </div>
      ) : (
        <ListingView event={event} profiles={profiles} myPubkey={myPubkey} onOpenProfile={onOpenProfile} />
      )}

      {jsonOpen && createPortal(
        <NoteJsonModal event={event._wrap ? { ...event, _wrap: undefined, _draft: undefined } : event} onClose={() => setJsonOpen(false)} />,
        document.body
      )}
    </div>
  );
}
