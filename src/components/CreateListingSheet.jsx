import { createPortal } from "react-dom";
import Overlay from "./Overlay.jsx";
import ListingEditor from "./ListingEditor.jsx";
import { sheetPortal } from "../utils/sheetPortal.js";

export default function CreateListingSheet({ publishEvent, myPubkey, blossomServers, onCreated, onDismiss }) {
  return createPortal(
    <Overlay onDismiss={onDismiss} compose>
      <div style={{ width: "100%", maxWidth: 700, background: "var(--bg)", borderRadius: "20px 20px 0 0", paddingTop: 8, maxHeight: "90vh", display: "flex", flexDirection: "column", animation: "slideUp .22s cubic-bezier(.4,0,.2,1)" }} onClick={e => e.stopPropagation()}>
        <div className="action-sheet-handle" />
        <div className="highlight-sheet-title">New Listing</div>
        <div style={{ overflowY: "auto", flex: 1, minHeight: 0, padding: "0 16px 4px" }}>
          <ListingEditor
            myPubkey={myPubkey}
            blossomServers={blossomServers}
            publishEvent={publishEvent}
            onSaved={saved => { onCreated?.(saved); onDismiss?.(); }}
          />
        </div>
        <button type="button" className="action-sheet-cancel" onClick={onDismiss}>Cancel</button>
      </div>
    </Overlay>,
    sheetPortal()
  );
}
