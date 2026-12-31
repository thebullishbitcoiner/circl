// NIP-46 remote signer ("Nostr Connect" / bunker) login.
//
// The rest of the app signs and encrypts through window.nostr (NIP-07). Rather
// than touch every call site, a remote-signer login installs a NIP-07-shaped
// object backed by applesauce's NostrConnectSigner as window.nostr, so signing,
// NIP-04/44 encryption, relay AUTH and the wallet all work unchanged.
//
// The pairing (a throwaway client key the remote signer has authorized, plus
// the signer's pubkey and relays) is kept in localStorage so a reload doesn't
// need re-pairing. The client key can only *ask* the remote signer to act;
// the user's own key never leaves the signer.
import { NostrConnectSigner, PrivateKeySigner } from "applesauce-signers";
import { RelayPool } from "applesauce-relay";
import { probeRelay } from "./relayHealth.js";

const bytesToHex = b => Array.from(b, x => x.toString(16).padStart(2, "0")).join("");
const hexToBytes = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));

const STORAGE_KEY = "circl_nip46_v1";

/** Relays offered to signers in the nostrconnect:// QR flow */
export const NOSTR_CONNECT_RELAYS = ["wss://relay.damus.io", "wss://nos.lol"];

/** What the app asks the signer for up front (signers may still prompt per request) */
const PERMISSIONS = ["sign_event", "nip04_encrypt", "nip04_decrypt", "nip44_encrypt", "nip44_decrypt"];

const APP_METADATA = () => ({
  name: "Circl",
  url: window.location.origin,
  image: `${window.location.origin}/apple-touch-icon.png`,
  permissions: PERMISSIONS,
});

// auth_url challenges (e.g. nsec.app asking the user to confirm in a popup)
const onAuth = async url => {
  const win = window.open(url, "nip46-auth", "width=420,height=640");
  if (!win) window.location.assign(url);
};

let active = null;            // the live NostrConnectSigner
let originalNostr;            // whatever window.nostr was before we replaced it
let installed = false;

// ── Transport ───────────────────────────────────────────────────────────────
// NIP-46 messages (kind 24133) are ephemeral: relays forward them but don't
// store them. On a phone the app is suspended while you approve in the signer
// app, its sockets die (sometimes silently, staying "open"), and any reply
// sent meanwhile is simply gone — the request then hangs until it times out.
//
// So the signer gets its own relay pool that can be thrown away and rebuilt
// with fresh sockets (on resume, when the network returns, or when a request
// stalls), and every unanswered request is re-sent after a rebuild.
const newTransport = () => new RelayPool({ enablePing: true, pingFrequency: 15_000, pingTimeout: 8_000 });
let transport = newTransport();
const STALL_MS = 12_000;      // no reply by then → check the sockets
const PUBLISH_WAIT_MS = 5_000;

const makeDefer = () => {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  p.resolve = resolve;
  p.reject = reject;
  return p;
};
const randomId = () => Math.random().toString(36).slice(2, 10);

class ResilientConnectSigner extends NostrConnectSigner {
  /** request id → { encrypted, kind } for requests still waiting on a reply */
  inflight = new Map();

  // The base class unwraps any plaintext shaped like '["…"]' and returns only
  // its first element (a workaround for some old signer). That truncates real
  // data whose plaintext is a JSON array of strings, e.g. the legacy circl mute
  // list (an array of pubkeys) comes back as just the first pubkey. Return the
  // signer's reply as-is.
  async nip04Decrypt(pubkey, ciphertext) {
    await this.requireConnection();
    return this.makeRequest("nip04_decrypt", [pubkey, ciphertext]);
  }
  async nip44Decrypt(pubkey, ciphertext) {
    await this.requireConnection();
    return this.makeRequest("nip44_decrypt", [pubkey, ciphertext]);
  }

  // Replaces NostrConnectSigner.makeRequest: same wire format, but remembers
  // the request so it can be re-sent, and never blocks on a dead relay.
  async makeRequest(method, params, kind = 24133) {
    if (!this.remote) throw new Error("Missing remote signer pubkey");
    const id = randomId();
    const encrypted = await this.signer.nip44.encrypt(this.remote, JSON.stringify({ id, method, params }));
    const p = makeDefer();
    this.requests.set(id, p);
    this.inflight.set(id, { encrypted, kind });
    const settle = () => {
      this.inflight.delete(id);
      this.requests.delete(id);
      this.auths.delete(id);
      clearTimeout(stall);
    };
    p.then(settle, settle);
    // Slow replies are normal (the signer may be waiting for you to approve),
    // so only rebuild + resend if the connection itself turns out to be dead.
    const stall = setTimeout(async () => {
      if (!this.inflight.has(id)) return;
      const relays = this.relays.map(url => [...transport.relays.values()].find(r => r.url === url || r.url === url + "/"));
      const healthy = await Promise.all(relays.map(r => (r && r.connected ? probeRelay(r) : false)));
      if (this.inflight.has(id) && healthy.some(ok => !ok)) refreshTransport("dead socket");
    }, STALL_MS);

    const sent = await this.sendRequest(id);
    if (!sent && this.inflight.has(id)) {
      // Nothing accepted it: rebuild the sockets and try once more right away.
      await refreshTransport("publish failed", { resend: false });
      if (!(await this.sendRequest(id)) && this.inflight.has(id)) {
        p.reject(new Error(`Couldn't reach your remote signer's relay (${this.relays.join(", ")}).`));
      }
    }
    return p;
  }

  /** (Re)publish a pending request as a fresh event. Resolves to whether any relay took it. */
  async sendRequest(id) {
    const req = this.inflight.get(id);
    if (!req) return true;
    try {
      const event = await this.createRequestEvent(req.encrypted, this.remote, req.kind);
      const results = await Promise.race([
        Promise.resolve(this.publishMethod(this.relays, event)),
        new Promise(r => setTimeout(() => r(null), PUBLISH_WAIT_MS)),
      ]);
      if (results == null) return false;
      return Array.isArray(results) ? results.some(r => r?.ok) : true;
    } catch {
      return false;
    }
  }

  resendInflight() {
    for (const id of this.inflight.keys()) this.sendRequest(id);
  }

  /** Re-open the reply subscription on the current transport. */
  async reopen() {
    if (!this.listening) return;
    try { this.req?.unsubscribe(); } catch {}
    this.req = undefined;
    this.listening = false;
    await this.open();
  }
}

let refreshing = null;
let lastRefreshAt = 0;
/** Swap in fresh sockets for the signer and re-send anything unanswered. */
function refreshTransport(reason, { resend = true } = {}) {
  if (refreshing) return refreshing;
  // Don't thrash: a stall right after a rebuild just waits for the next one.
  if (resend && Date.now() - lastRefreshAt < 4_000) return Promise.resolve();
  refreshing = (async () => {
    const old = transport;
    transport = newTransport();
    lastRefreshAt = Date.now();
    const s = active ?? pairing;
    if (s) {
      await s.reopen();
      if (resend) s.resendInflight();
    }
    for (const relay of old.relays.values()) { try { relay.close(); } catch {} }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

let pairing = null; // signer of an in-progress login (before it becomes `active`)

if (typeof document !== "undefined") {
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
    if (hiddenAt && Date.now() - hiddenAt > 1_500 && (active || pairing)) refreshTransport("resumed");
    hiddenAt = 0;
  });
  window.addEventListener("online", () => { if (active || pairing) refreshTransport("online"); });
  window.addEventListener("pageshow", e => { if (e.persisted && (active || pairing)) refreshTransport("pageshow"); });
}

function makeSigner(opts) {
  return new ResilientConnectSigner({
    // Always go through the *current* transport, so a rebuild takes effect
    // for this signer without recreating it.
    subscriptionMethod: (relays, filters) => transport.subscription(relays, filters),
    publishMethod: (relays, event) => transport.publish(relays, event),
    onAuth,
    ...opts,
  });
}

/** A NIP-07-shaped facade over the remote signer. */
function shimFor(signer, pubkey) {
  return {
    _circlRemoteSigner: true,
    getPublicKey: async () => pubkey,
    signEvent: template => signer.signEvent(template),
    getRelays: async () => ({}),
    nip04: {
      encrypt: (pk, text) => signer.nip04Encrypt(pk, text),
      decrypt: (pk, text) => signer.nip04Decrypt(pk, text),
    },
    nip44: {
      encrypt: (pk, text) => signer.nip44Encrypt(pk, text),
      decrypt: (pk, text) => signer.nip44Decrypt(pk, text),
    },
  };
}

// Extensions can inject window.nostr after we've installed ours (some at
// document_end, some lazily), which would silently switch signers mid-session.
// A getter/setter keeps ours in place and just remembers theirs for logout.
function installShim(shim) {
  if (!installed) originalNostr = window.nostr;
  try {
    Object.defineProperty(window, "nostr", {
      configurable: true,
      get: () => shim,
      set: v => { if (!v?._circlRemoteSigner) originalNostr = v; },
    });
  } catch {
    try { window.nostr = shim; } catch {}
  }
  if (window.nostr !== shim) {
    throw new Error("Couldn't take over signing from your Nostr extension. Disable it for this site to use a remote signer.");
  }
  installed = true;
}

function uninstallShim() {
  if (!installed) return;
  try {
    Object.defineProperty(window, "nostr", { configurable: true, writable: true, value: originalNostr });
  } catch {}
  if (originalNostr === undefined) { try { delete window.nostr; } catch {} }
  installed = false;
  originalNostr = undefined;
}

function persist(signer, pubkey) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      clientKey: bytesToHex(signer.signer.key),
      remote: signer.remote,
      relays: signer.relays,
      pubkey,
    }));
  } catch {}
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function finishLogin(signer) {
  const pubkey = await withTimeout(signer.getPublicKey(), 60_000,
    "The remote signer didn't share your public key. Approve the request in your signer app and try again.");
  if (!/^[0-9a-f]{64}$/i.test(pubkey || "")) throw new Error("The remote signer returned an invalid public key.");
  const pk = pubkey.toLowerCase();
  // Pin it so later getPublicKey() calls don't round-trip to the signer
  signer.pubkey = pk;
  installShim(shimFor(signer, pk));
  active = signer;
  persist(signer, pk);
  return pk;
}

export function isRemoteSignerActive() {
  return installed && !!active;
}

/** Log in with a bunker://… URI pasted by the user. Resolves to the user's pubkey. */
export async function loginWithBunkerUri(uri) {
  const trimmed = (uri || "").trim();
  if (!/^bunker:\/\//i.test(trimmed)) throw new Error("That doesn't look like a bunker:// link.");
  let parsed;
  try { parsed = NostrConnectSigner.parseBunkerURI(trimmed); }
  catch { throw new Error("That bunker link is missing its signer key or relays."); }
  if (!parsed.relays?.length) throw new Error("That bunker link doesn't list any relays.");

  await logoutRemoteSigner();
  const signer = makeSigner({ relays: parsed.relays, remote: parsed.remote });
  pairing = signer;
  const TIMEOUT_MSG = "The remote signer didn't respond. Check it's online and approve the connection, then try again.";
  try {
    try {
      await withTimeout(signer.connect(parsed.bunkerSecret ?? parsed.secret, PERMISSIONS), 90_000, TIMEOUT_MSG);
    } catch (e) {
      if (e?.message === TIMEOUT_MSG) throw e;
      // A relay that can't be reached rejects with an empty error
      if (!e?.message?.trim()) {
        throw new Error(`Couldn't reach the signer's relay (${parsed.relays.join(", ")}). Check the link or try again later.`);
      }
      // Signer-side rejections, e.g. "Invalid connection secret"
      throw new Error(`The remote signer refused: ${e.message}`);
    }
    return await finishLogin(signer);
  } catch (e) {
    signer.close().catch(() => {});
    throw e;
  } finally {
    if (pairing === signer) pairing = null;
  }
}

/**
 * Start a nostrconnect:// pairing (the signer app scans a QR code or opens a
 * link). Returns { uri, done, cancel }: `done` resolves to the user's pubkey
 * once the signer connects; `cancel()` stops waiting.
 */
export function startNostrConnect() {
  const signer = makeSigner({ relays: NOSTR_CONNECT_RELAYS });
  const uri = signer.getNostrConnectURI(APP_METADATA());
  const abort = new AbortController();
  const done = (async () => {
    await logoutRemoteSigner();
    pairing = signer;
    try {
      await signer.waitForSigner(abort.signal);
      return await finishLogin(signer);
    } finally {
      if (pairing === signer) pairing = null;
    }
  })();
  done.catch(() => signer.close().catch(() => {}));
  return { uri, done, cancel: () => abort.abort() };
}

/**
 * Reconnect a saved pairing on page load. Returns the user's pubkey, or null
 * if there is no saved pairing. Doesn't wait on the network: the signer is
 * treated as connected (it already authorized this client key), and requests
 * simply queue until its relays are reachable.
 */
export function restoreRemoteSigner() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch { saved = null; }
  if (!saved?.clientKey || !saved?.remote || !saved?.pubkey || !saved?.relays?.length) return null;
  try {
    const signer = makeSigner({
      relays: saved.relays,
      remote: saved.remote,
      pubkey: saved.pubkey,
      signer: new PrivateKeySigner(hexToBytes(saved.clientKey)),
    });
    signer.open();
    signer.isConnected = true;
    installShim(shimFor(signer, saved.pubkey));
    active = signer;
    return saved.pubkey;
  } catch {
    return null;
  }
}

/** Forget the pairing and hand window.nostr back to any extension. */
export async function logoutRemoteSigner() {
  try { localStorage.removeItem(STORAGE_KEY); } catch {}
  const s = active;
  active = null;
  uninstallShim();
  if (s) await s.close().catch(() => {});
}
