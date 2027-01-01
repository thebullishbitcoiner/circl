import { useState } from "react";
import TagChipInput from "./TagChipInput.jsx";
import ListingImageUpload from "./ListingImageUpload.jsx";
import { eventStore } from "../nostr.js";
import { CURRENCIES, PERIODS, LISTING_KIND, normPeriod, parseListing, buildListingTags, saveListing, currencyLabel } from "../utils/listings.js";

const inputStyle = {
  width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 8,
  border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)",
  fontSize: 14, fontFamily: "'DM Sans', sans-serif", outline: "none",
};
const labelStyle = { fontSize: 12, color: "var(--text-faint)", margin: "2px 0 -4px" };

// The newest known copy of a published listing, so an edit builds on it rather
// than on an older version that happened to be on screen.
function latestCopy(ev) {
  if (!ev || ev._draft) return ev;
  const d = ev.tags?.find(t => t[0] === "d")?.[1] ?? "";
  const stored = eventStore.getReplaceable(ev.kind, ev.pubkey, d);
  return stored && stored.created_at > ev.created_at ? stored : ev;
}

/**
 * Create/edit form for a classified listing. `event` is the listing being
 * edited (published, legacy draft or private draft), or null for a new one.
 */
export default function ListingEditor({ event = null, myPubkey, blossomServers, publishEvent, onSaved }) {
  const base = latestCopy(event);
  const init = base ? parseListing(base) : null;
  // Any sat spelling (sats, SATS, sat…) is the same choice in the picker
  const rawCur = init?.price?.currency || "SAT";
  const initCur = currencyLabel(rawCur) === "sats" ? "SAT" : rawCur;

  const [title, setTitle] = useState(init?.title ?? "");
  const [summary, setSummary] = useState(init?.summary ?? "");
  const [description, setDescription] = useState(base?.content ?? "");
  const [amount, setAmount] = useState(init?.price?.amount ?? "");
  const [currency, setCurrency] = useState(initCur);
  const [frequency, setFrequency] = useState(normPeriod(init?.price?.frequency));
  const [stock, setStock] = useState(init?.stock != null ? String(init.stock) : "");
  const [location, setLocation] = useState(init?.location ?? "");
  const [images, setImages] = useState(init?.images ?? []);
  const [hashtags, setHashtags] = useState(init?.hashtags ?? []);
  const [status, setStatus] = useState(init?.isSold ? "sold" : "active");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const currencyOptions = CURRENCIES.some(c => c.toLowerCase() === initCur.toLowerCase()) ? CURRENCIES : [initCur, ...CURRENCIES];
  const periodOptions = !frequency || PERIODS.includes(frequency) ? PERIODS : [frequency, ...PERIODS];
  const isDraft = !event || !!init?.isDraft;

  const submit = async asDraft => {
    if (!title.trim()) { setError("Title is required."); return; }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const tags = buildListingTags(base?.tags ?? [], { title, summary, location, images, amount, currency, frequency, stock, hashtags, status, firstPublish: !asDraft && isDraft });
      const saved = await saveListing(publishEvent, myPubkey, event, { tags, content: description, asDraft });
      onSaved?.(saved, event);
    } catch (e) {
      setError(e?.message || "Couldn't save the listing. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  const btn = primary => ({
    flex: 1, padding: "12px 14px", borderRadius: 10, cursor: "pointer", opacity: busy ? 0.6 : 1,
    fontFamily: "'DM Sans', sans-serif", fontSize: 15, fontWeight: primary ? 600 : 500,
    background: primary ? "var(--primary)" : "var(--surface)", color: primary ? "#fff" : "var(--text)",
    border: primary ? "none" : "1px solid var(--border)",
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <ListingImageUpload images={images} onChange={setImages} myPubkey={myPubkey} blossomServers={blossomServers} />
      <input style={inputStyle} placeholder="Title *" value={title} onChange={e => setTitle(e.target.value)} maxLength={200} />
      <input style={inputStyle} placeholder="Summary (short tagline)" value={summary} onChange={e => setSummary(e.target.value)} maxLength={300} />
      <textarea style={{ ...inputStyle, resize: "vertical" }} placeholder="Description (markdown supported)" value={description} onChange={e => setDescription(e.target.value)} rows={4} />

      <div style={labelStyle}>Price</div>
      <div style={{ display: "flex", gap: 6 }}>
        <input style={{ ...inputStyle, flex: "2 1 80px", minWidth: 0 }} placeholder="Amount" type="number" min="0" step="any" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
        <select style={{ ...inputStyle, flex: "1 1 70px", minWidth: 0 }} value={currency} onChange={e => setCurrency(e.target.value)} aria-label="Currency">
          {currencyOptions.map(c => <option key={c} value={c}>{currencyLabel(c)}</option>)}
        </select>
        <select style={{ ...inputStyle, flex: "1 1 90px", minWidth: 0 }} value={frequency} onChange={e => setFrequency(e.target.value)} aria-label="Billing period">
          <option value="">One-off</option>
          {periodOptions.map(p => <option key={p} value={p}>per {p}</option>)}
        </select>
      </div>

      <div style={{ display: "flex", gap: 6 }}>
        <div style={{ ...labelStyle, flex: 1 }}>Stock</div>
        <div style={{ ...labelStyle, flex: 1 }}>Status</div>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <input style={{ ...inputStyle, flex: 1, minWidth: 0 }} placeholder="Stock (optional)" type="number" min="0" step="1" inputMode="numeric" value={stock} onChange={e => setStock(e.target.value.replace(/[^\d]/g, ""))} />
        <select style={{ ...inputStyle, flex: 1, minWidth: 0 }} value={status} onChange={e => setStatus(e.target.value)} aria-label="Status">
          <option value="active">Available</option>
          <option value="sold">Sold</option>
        </select>
      </div>

      <input style={inputStyle} placeholder="Location" value={location} onChange={e => setLocation(e.target.value)} maxLength={200} />
      <TagChipInput tags={hashtags} onChange={setHashtags} placeholder="Add hashtags…" style={inputStyle} />

      {error && <div className="highlight-sheet-error" style={{ margin: 0 }}>{error}</div>}

      <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
        <button type="button" style={btn(true)} disabled={busy} onClick={() => submit(false)}>
          {busy ? "Saving…" : isDraft ? "Publish" : "Save"}
        </button>
        <button type="button" style={btn(false)} disabled={busy} onClick={() => submit(true)}>
          {isDraft ? "Save draft" : "Move to drafts"}
        </button>
      </div>
      {isDraft && <div style={{ fontSize: 12, color: "var(--text-faint)", textAlign: "center" }}>Drafts are encrypted, so only you can see them.</div>}
      {!isDraft && event?.kind === LISTING_KIND && <div style={{ fontSize: 12, color: "var(--text-faint)", textAlign: "center" }}>Moving to drafts unpublishes the listing.</div>}
    </div>
  );
}
