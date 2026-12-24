import { useState, useRef } from "react";
import { createPortal } from "react-dom";
import Overlay from "./Overlay.jsx";
import Avatar from "./Avatar.jsx";
import EmojiPicker from "./EmojiPicker.jsx";
import GifPicker from "./GifPicker.jsx";
import { sheetPortal } from "../utils/sheetPortal.js";
import { displayName, videoPosterUrl } from "../utils.js";
import { uploadFileWithMeta } from "../utils/upload.js";
import { getActivePubkey } from "../nostr.js";
import { cachedBlossomServers } from "../hooks/useBlossomServers.js";
import useRichTextEditor from "../hooks/useRichTextEditor.js";
import useGifPicker from "../hooks/useGifPicker.js";

// The comment is composed like a regular note: @mentions, emoji (incl. custom),
// GIFs and image/video uploads. It's published in the highlight's NIP-84
// "comment" tag, with the usual p/t/emoji/imeta tags alongside.
export default function HighlightSheet({
  text, context, sourceEvent, onDismiss, publishHighlight, onPrepend,
  profiles = {}, myPubkey, customEmojis = [],
}) {
  const me = myPubkey || getActivePubkey();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [media, setMedia] = useState([]);
  const [emojiTags, setEmojiTags] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const fileRef = useRef(null);

  const uploadFiles = async files => {
    setUploading(true);
    setError(null);
    for (const file of files) {
      try {
        const uploaded = await uploadFileWithMeta(file, { blossomServers: cachedBlossomServers(me), myPubkey: me });
        setMedia(m => [...m, { ...uploaded, type: file.type.startsWith("video/") ? "video" : "image" }]);
      } catch {
        setError("Upload failed. Try again.");
      }
    }
    setUploading(false);
  };

  const richText = useRichTextEditor({ profiles, myPubkey: me, onFilesDropped: uploadFiles });
  const gifPicker = useGifPicker({ onPick: item => setMedia(m => [...m, item]) });
  const { showGif, setShowGif } = gifPicker;

  const insertEmoji = picked =>
    richText.insertEmoji(picked, tag => setEmojiTags(prev => prev.some(t => t[1] === tag[1]) ? prev : [...prev, tag]));

  const handlePublish = async () => {
    if (busy || uploading) return;
    setBusy(true);
    setError(null);
    const comment = richText.getContent().trim();
    const ev = await publishHighlight({ text, context, sourceEvent, comment, media, emojiTags });
    setBusy(false);
    if (!ev) {
      setError("Failed to publish. Check your Nostr extension and try again.");
      return;
    }
    onPrepend?.(ev);
    onDismiss?.();
  };

  const handleKeyDown = e => {
    if (richText.handleMentionKeyDown(e)) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); handlePublish(); }
  };

  const toolBtn = active => (active ? { color: "var(--primary)", background: "var(--surface)" } : undefined);

  return createPortal(
    <Overlay onDismiss={onDismiss}>
      <div className="action-sheet highlight-sheet" onClick={e => e.stopPropagation()}>
        <div className="action-sheet-handle" />
        <div className="highlight-sheet-title">New Highlight</div>
        <blockquote className="highlight-blockquote highlight-sheet-preview">{text}</blockquote>

        <div
          ref={richText.editorRef}
          className={`highlight-sheet-comment compose-richtext${richText.isDragOver ? " drag-over" : ""}`}
          contentEditable
          suppressContentEditableWarning
          onInput={richText.handleInput}
          onKeyDown={handleKeyDown}
          onPaste={richText.handlePaste}
          onDragOver={richText.handleDragOver}
          onDragLeave={richText.handleDragLeave}
          onDrop={richText.handleDrop}
          data-placeholder="Add a comment… (optional)"
        />

        {richText.mentionResults.length > 0 && (
          <div className="mention-list highlight-sheet-mentions">
            {richText.mentionResults.map((pk, i) => (
              <button
                key={pk}
                type="button"
                className={`mention-item${i === richText.mentionIndex ? " active" : ""}`}
                onMouseDown={e => { e.preventDefault(); richText.selectMention(pk); }}
                onMouseEnter={() => richText.setMentionIndex(i)}
              >
                <Avatar pk={pk} profiles={profiles} size={28} />
                <div className="mention-item-info">
                  <span className="mention-item-name">{displayName(pk, profiles)}</span>
                  {profiles[pk]?.nip05 && <span className="mention-item-nip05">{profiles[pk].nip05}</span>}
                </div>
              </button>
            ))}
          </div>
        )}

        {media.length > 0 && (
          <div className="compose-previews highlight-sheet-previews">
            {media.map((m, i) => (
              <div key={i} className="compose-preview">
                {m.type === "video"
                  ? <video src={m.url} poster={videoPosterUrl(m.url)} muted playsInline style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  : <img src={m.url} alt="" />}
                <button type="button" className="compose-preview-remove" onClick={() => setMedia(ms => ms.filter((_, j) => j !== i))}>✕</button>
              </div>
            ))}
          </div>
        )}

        {showEmoji && (
          <EmojiPicker customEmojis={customEmojis} height={260} onSelect={emoji => { insertEmoji(emoji); setShowEmoji(false); }} />
        )}
        {showGif && <GifPicker picker={gifPicker} variant="sheet" closeClassName="compose-media-btn" />}

        <div className="compose-sheet-footer highlight-sheet-toolbar">
          <input
            ref={fileRef} type="file" accept="image/*,video/*" multiple style={{ display: "none" }}
            onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ""; if (files.length) uploadFiles(files); }}
          />
          <button type="button" className="compose-media-btn" title="Add image or video" aria-label="Add image or video" onClick={() => fileRef.current?.click()}>
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="8.5" cy="8.5" r="1.5" /><polyline points="21 15 16 10 5 21" />
            </svg>
          </button>
          <button
            type="button" className="compose-media-btn" title="Emoji" aria-label="Insert emoji" aria-pressed={showEmoji}
            onClick={() => { setShowGif(false); setShowEmoji(v => !v); }} style={toolBtn(showEmoji)}
          >
            <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" /><path d="M8 14s1.5 2 4 2 4-2 4-2" />
              <line x1="9" y1="9" x2="9.01" y2="9" /><line x1="15" y1="9" x2="15.01" y2="9" />
            </svg>
          </button>
          <button
            type="button" className="compose-media-btn" title="Add GIF" aria-label="Add GIF" aria-pressed={showGif}
            onClick={() => { setShowEmoji(false); setShowGif(v => !v); }} style={toolBtn(showGif)}
          >
            <span style={{ fontSize: 11, fontWeight: 700, fontFamily: "'DM Sans',sans-serif", letterSpacing: "-.5px" }}>GIF</span>
          </button>
          {uploading && <span className="compose-upload-status" style={{ padding: 0 }}>Uploading…</span>}
        </div>

        {error && <div className="highlight-sheet-error">{error}</div>}
        <button
          type="button"
          className="action-sheet-btn highlight-sheet-submit"
          onClick={handlePublish}
          disabled={busy || uploading}
        >
          {busy ? "Publishing…" : uploading ? "Uploading…" : "✦ Highlight"}
        </button>
        <button type="button" className="action-sheet-cancel" onClick={onDismiss}>Cancel</button>
      </div>
    </Overlay>,
    sheetPortal()
  );
}
