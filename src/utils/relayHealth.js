// Detecting "zombie" relay sockets.
//
// When iOS suspends a PWA (or the network changes underneath it) a WebSocket
// can stay in the OPEN state while nothing actually flows: messages we send
// vanish and nothing comes back, so publishes and subscriptions silently hang
// until their timeouts. The only reliable test is a round trip.

const PROBE_FILTER = { ids: ["0".repeat(64)], limit: 1 };

/**
 * Send a throwaway REQ and wait for its EOSE/CLOSED. Resolves true if the
 * relay answered within `ms`, false otherwise. Relays that aren't connected
 * resolve true (nothing to revive: they'll connect fresh when next used).
 */
export function probeRelay(relay, ms = 3_500) {
  if (!relay?.connected || !relay.socket) return Promise.resolve(true);
  return new Promise(resolve => {
    const id = "alive:" + Math.random().toString(36).slice(2, 10);
    let done = false;
    let sub = null;
    const finish = ok => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sub?.unsubscribe(); } catch {}
      if (ok) { try { relay.send(["CLOSE", id]); } catch {} }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), ms);
    try {
      sub = relay.socket.subscribe({
        next: m => { if (Array.isArray(m) && (m[0] === "EOSE" || m[0] === "CLOSED") && m[1] === id) finish(true); },
        error: () => finish(false),
        complete: () => finish(false),
      });
      relay.send(["REQ", id, PROBE_FILTER]);
    } catch {
      finish(false);
    }
  });
}

/**
 * Drop a dead socket so the next REQ/EVENT opens a fresh one. Erroring the
 * socket subject (rather than completing it) makes applesauce's own retry
 * logic resubscribe live subscriptions on the new connection.
 */
export function dropSocket(relay) {
  try { relay.socket.error({ code: 4000, reason: "unresponsive" }); } catch {}
}

/** Probe every connected relay in a pool; drop the dead ones. Resolves to the URLs dropped. */
export async function reviveStaleRelays(pool, ms) {
  const relays = [...pool.relays.values()];
  const results = await Promise.all(relays.map(r => probeRelay(r, ms)));
  const dropped = [];
  results.forEach((ok, i) => { if (!ok) { dropSocket(relays[i]); dropped.push(relays[i].url); } });
  return dropped;
}
