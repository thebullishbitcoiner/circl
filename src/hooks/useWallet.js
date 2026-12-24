import { useState, useEffect, useCallback, useRef } from "react";
import { hasNip44, isHexPubkey, normPubkey } from "../utils.js";
import { pool, eventStore, relayUrls$ } from "../nostr.js";

const STORAGE_KEY = "circl_wallet";

// Cross-device sync: the connection rides in a NIP-78 app-data event,
// NIP-44 encrypted to the owner's own key (same scheme as circl-settings).
// Payload: { v: 1, wallet: { nwc_uri, lightning_address, source } | null, reason? }
// where a null wallet means "disconnected everywhere" (reason "disconnect")
// or "stopped syncing" (reason "unsync" — other devices keep their copy).
const SYNC_KIND = 30078;
const SYNC_D_TAG = "circl-wallet";
const SETTLE_MS = 8000;

function readStore() {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {}; } catch { return {}; }
}

// Browsers word a full localStorage differently (Safari/Firefox: "The quota has
// been exceeded."), none of it actionable — say what to do instead.
const isQuotaError = e =>
  e?.name === "QuotaExceededError" || e?.name === "NS_ERROR_DOM_QUOTA_REACHED" || e?.code === 22 || e?.code === 1014;

function writeStore(store) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch (e) {
    if (isQuotaError(e)) throw new Error("Browser storage is full. Clear the profile cache in Settings → Storage, then try again.");
    throw e;
  }
}

function patchRecord(pk, patch) {
  const store = readStore();
  if (!store[pk]) return;
  store[pk] = { ...store[pk], ...patch };
  try { writeStore(store); } catch {}
}

// Pre-namespacing installs stored a single flat, plaintext
// { nwc_uri, lightning_address, source } object directly under this key —
// recognizable by the top-level nwc_uri string, which the new per-pubkey
// map shape never has (its top-level keys are pubkeys, not "nwc_uri").
function readLegacyFlat(store) {
  return typeof store.nwc_uri === "string" ? store : null;
}

async function waitForNip44(isCancelled) {
  for (let i = 0; i < 6 && !isCancelled() && !hasNip44(); i++) await new Promise(r => setTimeout(r, 500));
  return hasNip44();
}

const walletPayload = data => ({
  nwc_uri: data.nwc_uri,
  lightning_address: data.lightning_address ?? null,
  source: data.source ?? null,
});

// Wallet data is namespaced per pubkey so switching accounts never exposes one
// account's NWC connection to another. The nwc_uri itself carries the NIP-47
// spend secret, so it's NIP-44 self-encrypted (encrypted to the owner's own
// pubkey, same convention as private list content elsewhere in the app)
// before it touches localStorage — the other fields are non-sensitive.
//
// Local record: { nwc_uri_enc, lightning_address, source, sync, remote_at }
//   sync      — true: mirrored to relays; false: this device only;
//               undefined: connected before sync existed (decided on first load)
//   remote_at — created_at of the newest sync event already handled, so each
//               launch doesn't re-decrypt (a prompt with remote signers)
export default function useWallet({ pubkey, signAndPublish, privateRelayUrls = [] } = {}) {
  const [wallet, setWallet] = useState(null);
  // true when a connection is saved for this pubkey but the current signer
  // can't decrypt it (missing/broken NIP-44 support) — distinct from "never connected"
  const [locked, setLocked] = useState(false);
  const [synced, setSynced] = useState(false);

  const walletRef = useRef(null);
  useEffect(() => { walletRef.current = wallet; }, [wallet]);

  const publishRef = useRef(null);
  publishRef.current = async (pk, payload) => {
    if (!signAndPublish) throw new Error("Not connected");
    const content = await window.nostr.nip44.encrypt(pk, JSON.stringify({ v: 1, ...payload }));
    const opts = privateRelayUrls.length > 0 ? { relays: privateRelayUrls } : {};
    const signed = await signAndPublish({ kind: SYNC_KIND, content, tags: [["d", SYNC_D_TAG]] }, opts);
    return signed.created_at;
  };

  // ── Local load ────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setWallet(null);
    setLocked(false);
    setSynced(false);
    if (!pubkey) return;

    const store = readStore();

    // One-time migration: claim any pre-namespacing plaintext wallet for
    // whichever account is first to load after upgrading, rather than just
    // discarding it. Leaves it in place (retried on next load) if this
    // signer can't encrypt yet — never deletes it without a successful
    // migration to fall back on.
    const legacy = !store[pubkey] ? readLegacyFlat(store) : null;
    if (legacy) {
      if (!hasNip44()) return;
      window.nostr.nip44.encrypt(pubkey, legacy.nwc_uri)
        .then(nwc_uri_enc => {
          if (cancelled) return;
          const fresh = readStore();
          if (fresh[pubkey]) return; // sync adopted one meanwhile
          delete fresh.nwc_uri;
          delete fresh.lightning_address;
          delete fresh.source;
          const data = walletPayload(legacy);
          fresh[pubkey] = { nwc_uri_enc, lightning_address: data.lightning_address, source: data.source };
          writeStore(fresh);
          setWallet(data);
        })
        .catch(() => {});
      return () => { cancelled = true; };
    }

    const rec = store[pubkey];
    if (!rec?.nwc_uri_enc) return;
    setSynced(rec.sync === true);
    if (!hasNip44()) { setLocked(true); return; }

    window.nostr.nip44.decrypt(pubkey, rec.nwc_uri_enc)
      .then(nwc_uri => {
        if (cancelled) return;
        // Sync may have replaced/removed the record while this was in flight
        if (readStore()[pubkey]?.nwc_uri_enc !== rec.nwc_uri_enc) return;
        setWallet({ nwc_uri, lightning_address: rec.lightning_address ?? null, source: rec.source ?? null });
      })
      .catch(() => { if (!cancelled) setLocked(true); });

    return () => { cancelled = true; };
  }, [pubkey]);

  // ── Remote sync ───────────────────────────────────────────────────────────
  useEffect(() => {
    const pk = normPubkey(pubkey);
    if (!isHexPubkey(pk)) return;

    let cancelled = false;
    let latest = null;
    let processTimer = null;
    let processing = Promise.resolve();
    const isCancelled = () => cancelled;

    const apply = async ev => {
      if (cancelled) return;
      let rec = readStore()[pk];
      if (rec?.remote_at >= ev.created_at) return; // already handled (or our own publish)
      // A device-only wallet ignores sync entirely — no decrypt prompt needed
      if (rec && rec.sync === false) { patchRecord(pk, { remote_at: ev.created_at }); return; }

      let payload = { wallet: null, reason: "disconnect" };
      if (ev.content) {
        if (!(await waitForNip44(isCancelled)) || cancelled) return;
        try {
          payload = JSON.parse(await window.nostr.nip44.decrypt(pk, ev.content));
        } catch { return; }
      }
      if (cancelled) return;
      rec = readStore()[pk]; // re-read: the decrypt may have waited on the user
      if (rec?.remote_at >= ev.created_at) return;
      const remote = payload?.wallet?.nwc_uri?.startsWith?.("nostr+walletconnect://") ? walletPayload(payload.wallet) : null;

      if (!remote) {
        if (!rec) return;
        if (rec.sync === true && payload?.reason !== "unsync") {
          // Disconnected on another device
          const store = readStore();
          delete store[pk];
          try { writeStore(store); } catch {}
          setWallet(null); setLocked(false); setSynced(false);
        } else {
          patchRecord(pk, { sync: false, remote_at: ev.created_at });
          setSynced(false);
        }
        return;
      }

      // Pre-sync connection that differs from the synced one: keep this
      // device's wallet, leave it device-only (the toggle can opt it in).
      if (rec && rec.sync === undefined) {
        let localUri = walletRef.current?.nwc_uri;
        if (!localUri) { try { localUri = await window.nostr.nip44.decrypt(pk, rec.nwc_uri_enc); } catch {} }
        if (cancelled) return;
        if (localUri === remote.nwc_uri) {
          patchRecord(pk, { sync: true, remote_at: ev.created_at });
          setSynced(true);
        } else {
          patchRecord(pk, { sync: false, remote_at: ev.created_at });
        }
        return;
      }

      // Adopt: nothing local yet, or this device already follows sync
      let nwc_uri_enc;
      try { nwc_uri_enc = await window.nostr.nip44.encrypt(pk, remote.nwc_uri); } catch { return; }
      if (cancelled) return;
      const store = readStore();
      if (store[pk]?.sync === false) return; // user switched to device-only meanwhile
      store[pk] = { nwc_uri_enc, lightning_address: remote.lightning_address, source: remote.source, sync: true, remote_at: ev.created_at };
      try { writeStore(store); } catch { return; }
      setWallet(remote); setLocked(false); setSynced(true);
    };

    const sub = pool.group(relayUrls$, false).subscription([
      { kinds: [SYNC_KIND], authors: [pk], "#d": [SYNC_D_TAG] },
    ]).subscribe({
      next: raw => {
        if (raw.kind !== SYNC_KIND || cancelled) return;
        eventStore.add(raw);
        if (latest && raw.created_at <= latest.created_at) return;
        latest = raw;
        clearTimeout(processTimer);
        processTimer = setTimeout(() => {
          const ev = latest;
          processing = processing.then(() => apply(ev)).catch(() => {});
        }, 300);
      },
      error: () => {},
    });

    // After settling, push this device's wallet up if an earlier upload failed,
    // or if it predates sync and relays have none (opted in by default).
    const settleTimer = setTimeout(async () => {
      await processing;
      if (cancelled) return;
      const rec = readStore()[pk];
      const w = walletRef.current;
      if (!rec || rec.sync === false || !w?.nwc_uri || !hasNip44()) return;
      if (!rec.pending && !(rec.sync === undefined && !latest)) return;
      try {
        const at = await publishRef.current(pk, { wallet: walletPayload(w) });
        if (cancelled) return;
        patchRecord(pk, { sync: true, pending: false, remote_at: at });
        setSynced(true);
      } catch {}
    }, SETTLE_MS);

    return () => {
      cancelled = true;
      clearTimeout(processTimer);
      clearTimeout(settleTimer);
      sub.unsubscribe();
    };
  }, [pubkey]);

  // ── Actions ───────────────────────────────────────────────────────────────
  const saveWallet = useCallback(async (data, { sync = true } = {}) => {
    if (!pubkey) throw new Error("Sign in to connect a wallet");
    if (!hasNip44()) throw new Error("Your signer doesn't support NIP-44 encryption — update your extension to connect a wallet");
    const w = walletPayload(data);
    const nwc_uri_enc = await window.nostr.nip44.encrypt(pubkey, w.nwc_uri);
    // remote_at = now: anything already on relays is older than this choice
    const now = Math.floor(Date.now() / 1000);
    const store = readStore();
    store[pubkey] = { nwc_uri_enc, lightning_address: w.lightning_address, source: w.source, sync, remote_at: now, pending: sync };
    writeStore(store);
    setWallet(w);
    setLocked(false);
    setSynced(sync);
    if (!sync) return { syncFailed: false };
    try {
      const at = await publishRef.current(pubkey, { wallet: w });
      patchRecord(pubkey, { remote_at: at, pending: false });
      return { syncFailed: false };
    } catch {
      // Saved locally (pending); the settle check retries the upload next launch
      return { syncFailed: true };
    }
  }, [pubkey]);

  const disconnect = useCallback(() => {
    if (!pubkey) return;
    const store = readStore();
    const wasSynced = store[pubkey]?.sync === true;
    delete store[pubkey];
    writeStore(store);
    setWallet(null);
    setLocked(false);
    setSynced(false);
    // Removes it from the user's other devices too
    if (wasSynced && hasNip44()) publishRef.current(pubkey, { wallet: null, reason: "disconnect" }).catch(() => {});
  }, [pubkey]);

  const setSync = useCallback(async on => {
    if (!pubkey) return;
    if (!hasNip44()) throw new Error("Your signer doesn't support NIP-44 encryption");
    const w = walletRef.current;
    if (!w?.nwc_uri) return;
    const at = await publishRef.current(pubkey, on ? { wallet: w } : { wallet: null, reason: "unsync" });
    patchRecord(pubkey, { sync: on, remote_at: at });
    setSynced(on);
  }, [pubkey]);

  return { wallet, locked, synced, saveWallet, disconnect, setSync };
}
