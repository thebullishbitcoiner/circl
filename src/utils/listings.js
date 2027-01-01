// Classified listings: NIP-99 (kind 30402, legacy public drafts 30403), plus the
// extra product metadata from the Open Markets spec (stock, visibility, specs,
// weight, dimensions, image order). circl reads both dialects, writes NIP-99,
// and never drops tags it doesn't edit.

export const LISTING_KIND = 30402;
export const LEGACY_DRAFT_KIND = 30403;
export const DRAFT_WRAP_KIND = 31234; // NIP-37 encrypted draft

const tag = (ev, name) => ev?.tags?.find(t => t[0] === name);
const val = (ev, name) => tag(ev, name)?.[1] ?? "";

const SAT_CODES = new Set(["sat", "sats", "satoshi", "satoshis", "msat", "msats"]);
/** Any spelling of sats (or millisats) another client may have used. */
export const isSatCurrency = c => SAT_CODES.has((c || "").trim().toLowerCase());
/** How a currency code is shown: every sat spelling reads "sats". */
export const currencyLabel = c => (isSatCurrency(c) && !/^m/i.test(c.trim()) ? "sats" : c);

// Written as the price currency. "SAT" keeps the 3-character ISO 4217-like form
// both specs ask for; sat/sats/SATS from other clients read the same.
export const CURRENCIES = ["SAT", "BTC", "USD", "EUR", "GBP", "CAD", "AUD", "CHF", "JPY"];

// NIP-99 writes a noun (month), Open Markets an ISO 8601 unit (M). Read both,
// write the NIP-99 noun.
const PERIOD_ALIASES = { h: "hour", hour: "hour", d: "day", day: "day", w: "week", week: "week", m: "month", month: "month", y: "year", year: "year" };
export const PERIODS = ["hour", "day", "week", "month", "year"];
export const normPeriod = p => PERIOD_ALIASES[(p || "").trim().toLowerCase()] ?? (p || "").trim();

export const listingAddress = ev => `${ev.kind}:${ev.pubkey}:${val(ev, "d")}`;

export function parseListing(ev) {
  const priceTag = tag(ev, "price");
  const images = (ev?.tags || [])
    .filter(t => t[0] === "image" && t[1])
    .map((t, i) => ({ url: t[1], dim: t[2] || "", order: Number.isFinite(parseInt(t[3], 10)) ? parseInt(t[3], 10) : null, i }))
    .sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.i - b.i)
    .map(({ url, dim }) => ({ url, dim }));
  const stockRaw = val(ev, "stock");
  const stock = /^\d+$/.test(stockRaw.trim()) ? parseInt(stockRaw, 10) : null;
  const typeTag = tag(ev, "type");
  const weight = tag(ev, "weight");
  const dim = tag(ev, "dim");
  const status = (val(ev, "status") || "active").toLowerCase();
  const visibility = (val(ev, "visibility") || "").toLowerCase();
  return {
    d: val(ev, "d"),
    title: val(ev, "title"),
    summary: val(ev, "summary"),
    location: val(ev, "location"),
    images,
    status,
    price: priceTag ? { amount: priceTag[1] ?? "", currency: priceTag[2] ?? "", frequency: priceTag[3] ?? "" } : null,
    hashtags: (ev?.tags || []).filter(t => t[0] === "t" && t[1]).map(t => t[1]),
    stock,
    visibility,
    productType: typeTag?.[1] || "",
    format: typeTag?.[2] || "",
    specs: (ev?.tags || []).filter(t => t[0] === "spec" && t[1]).map(t => [t[1], t[2] ?? ""]),
    weight: weight?.[1] ? `${weight[1]}${weight[2] ? " " + weight[2] : ""}` : "",
    dimensions: dim?.[1] ? `${dim[1]}${dim[2] ? " " + dim[2] : ""}` : "",
    isDraft: ev?.kind === LEGACY_DRAFT_KIND || !!ev?._draft,
    isSold: status === "sold",
    isSoldOut: stock === 0,
    isHidden: visibility === "hidden",
    isPreOrder: visibility === "pre-order",
  };
}

export function formatPrice(price) {
  if (!price || !String(price.amount).trim()) return null;
  const { amount, currency, frequency } = price;
  const cur = (currency || "").trim();
  const n = Number(amount);
  let text;
  if (isSatCurrency(cur)) {
    const sats = cur.toLowerCase().startsWith("m") ? n / 1000 : n;
    text = Number.isFinite(sats) ? `${sats.toLocaleString()} sats` : `${amount} sats`;
  } else if (cur.toUpperCase() === "BTC") {
    text = `₿${amount}`;
  } else {
    text = `${amount} ${cur}`.trim();
    if (Number.isFinite(n) && /^[A-Za-z]{3}$/.test(cur)) {
      try { text = new Intl.NumberFormat(undefined, { style: "currency", currency: cur.toUpperCase() }).format(n); } catch {}
    }
  }
  const per = normPeriod(frequency);
  return per ? `${text} / ${per}` : text;
}

/** Badges to show on a listing, most important first. */
export function listingBadges(l) {
  const out = [];
  if (l.isDraft) out.push({ label: "Draft", cls: "draft" });
  if (l.isSold) out.push({ label: "Sold", cls: "sold" });
  else if (l.isSoldOut) out.push({ label: "Sold out", cls: "sold" });
  if (l.isHidden) out.push({ label: "Hidden", cls: "draft" });
  if (l.isPreOrder && !l.isSold) out.push({ label: "Pre-order", cls: "draft" });
  return out;
}

// Tags circl's form owns. Everything else on the listing is carried over as-is.
const MANAGED = new Set(["d", "published_at", "title", "summary", "location", "image", "status", "price", "t", "stock", "client"]);

/**
 * Builds listing tags from the form, on top of `baseTags` (the listing being
 * edited, or [] for a new one) so metadata circl doesn't edit survives.
 */
export function buildListingTags(baseTags, f) {
  const now = String(Math.floor(Date.now() / 1000));
  const d = (baseTags || []).find(t => t[0] === "d")?.[1] || f.d || now;
  // First publication time: a draft's placeholder is replaced when it's first published
  const publishedAt = (!f.firstPublish && (baseTags || []).find(t => t[0] === "published_at")?.[1]) || now;
  const tags = [["d", d], ["published_at", publishedAt]];
  if (f.title?.trim()) tags.push(["title", f.title.trim()]);
  if (f.summary?.trim()) tags.push(["summary", f.summary.trim()]);
  if (f.location?.trim()) tags.push(["location", f.location.trim()]);
  (f.images || []).forEach((img, i) => tags.push(["image", img.url, img.dim || "", String(i)]));
  if (f.amount?.trim()) {
    const price = ["price", f.amount.trim(), (f.currency || "").trim()];
    if (f.frequency) price.push(f.frequency);
    tags.push(price);
  }
  tags.push(["status", f.status === "sold" ? "sold" : "active"]);
  if (String(f.stock ?? "").trim() !== "") tags.push(["stock", String(parseInt(f.stock, 10) || 0)]);
  for (const h of f.hashtags || []) tags.push(["t", h]);
  for (const t of baseTags || []) if (Array.isArray(t) && !MANAGED.has(t[0])) tags.push(t);
  return tags;
}

/** Reads an image's pixel size as "WxH" for the image tag ("" if it can't). */
export function readImageDim(url) {
  return new Promise(resolve => {
    const img = new Image();
    const done = v => { clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => done(""), 8000);
    img.onload = () => done(img.naturalWidth && img.naturalHeight ? `${img.naturalWidth}x${img.naturalHeight}` : "");
    img.onerror = () => done("");
    img.referrerPolicy = "no-referrer";
    img.src = url;
  });
}

// ── Private drafts (NIP-37) ──────────────────────────────────────────────────
// A listing draft is a kind 31234 event whose content is the unsigned listing,
// NIP-44 encrypted to yourself, so nobody else can read it (kind 30403 drafts
// are public). Identified by ["d", "listing:<listing d>"] and ["k", "30402"].

const draftD = d => `listing:${d}`;

/** Turns a decrypted draft wrap into a listing-shaped event for display/editing. */
export async function openListingDraft(wrap) {
  if (!wrap?.content || !window.nostr?.nip44) return null;
  try {
    const inner = JSON.parse(await window.nostr.nip44.decrypt(wrap.pubkey, wrap.content));
    if (!Array.isArray(inner?.tags)) return null;
    return {
      kind: LISTING_KIND, pubkey: wrap.pubkey, created_at: wrap.created_at,
      id: wrap.id, tags: inner.tags, content: inner.content ?? "",
      _draft: true, _wrap: wrap,
    };
  } catch { return null; }
}

export async function saveListingDraft(publishEvent, pubkey, tags, content) {
  if (!window.nostr?.nip44) throw new Error("Your signer can't encrypt, so drafts can't be saved privately.");
  const d = tags.find(t => t[0] === "d")?.[1];
  const plain = JSON.stringify({ kind: LISTING_KIND, tags, content });
  const encrypted = await window.nostr.nip44.encrypt(pubkey, plain);
  const wrap = await publishEvent({ kind: DRAFT_WRAP_KIND, content: encrypted, tags: [["d", draftD(d)], ["k", String(LISTING_KIND)]] });
  if (!wrap) throw new Error("Couldn't save the draft. Please try again.");
  return { kind: LISTING_KIND, pubkey, created_at: wrap.created_at, id: wrap.id, tags, content, _draft: true, _wrap: wrap };
}

/** Removes whatever `ev` was (public listing, legacy draft, private draft). */
export async function removeListing(publishEvent, ev) {
  if (ev?._draft) {
    const d = ev._wrap?.tags?.find(t => t[0] === "d")?.[1];
    return publishEvent({ kind: DRAFT_WRAP_KIND, content: "", tags: [["d", d], ["k", String(LISTING_KIND)]] });
  }
  return publishEvent({ kind: 5, content: "", tags: [["a", listingAddress(ev)], ["e", ev.id], ["k", String(ev.kind)]] });
}

/**
 * Saves the form as a published listing or a private draft. When that moves
 * the listing between the two, the old copy is removed so it doesn't linger.
 */
export async function saveListing(publishEvent, pubkey, original, { tags, content, asDraft }) {
  let saved;
  if (asDraft) {
    saved = await saveListingDraft(publishEvent, pubkey, tags, content);
  } else {
    saved = await publishEvent({ kind: LISTING_KIND, content, tags });
    if (!saved) throw new Error("Couldn't publish the listing. Please try again.");
  }
  if (original) {
    const wasDraft = !!original._draft || original.kind === LEGACY_DRAFT_KIND;
    // published → draft, or any draft → published, or a legacy public draft → private draft
    if ((asDraft && !original._draft) || (!asDraft && wasDraft)) await removeListing(publishEvent, original);
  }
  return saved;
}

// ── BTC exchange rates (for comparing prices across currencies) ──────────────
let ratesPromise = null;
/** BTC price per fiat unit, e.g. { USD: 97000, EUR: 90000 }. Fetched once per session; {} if unavailable. */
export function getBtcRates() {
  if (!ratesPromise) {
    ratesPromise = fetch("https://mempool.space/api/v1/prices", { signal: AbortSignal.timeout(6000) })
      .then(r => (r.ok ? r.json() : {}))
      .then(d => {
        const out = {};
        for (const [k, v] of Object.entries(d || {})) if (/^[A-Z]{3}$/.test(k) && Number(v) > 0) out[k] = Number(v);
        return out;
      })
      .catch(() => { ratesPromise = null; return {}; });
  }
  return ratesPromise;
}

/** A listing price in sats, or null when it has no price or the currency can't be converted. */
export function priceInSats(price, rates = {}) {
  if (!price) return null;
  const n = Number(price.amount);
  if (!String(price.amount).trim() || !Number.isFinite(n)) return null;
  const cur = (price.currency || "").trim();
  if (isSatCurrency(cur)) return cur.toLowerCase().startsWith("m") ? n / 1000 : n;
  const up = cur.toUpperCase();
  if (up === "BTC") return n * 1e8;
  const rate = rates[up];
  return rate ? (n / rate) * 1e8 : null;
}

/** "bitcoin" for sats/BTC prices, "fiat" for anything else, "" when there's no price. */
export function priceKind(price) {
  if (!price || !String(price.amount).trim()) return "";
  const cur = (price.currency || "").trim();
  return isSatCurrency(cur) || cur.toUpperCase() === "BTC" ? "bitcoin" : "fiat";
}
