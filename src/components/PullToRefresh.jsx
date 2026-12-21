import { useEffect, useRef, useState } from "react";
import { haptic } from "../utils.js";

// Pull-to-refresh for a scroll container (touch only). Renders a small glass
// indicator that slides out from under the header; the list itself doesn't
// move, so long feeds don't have to re-layout while you drag.
//
//   <PullToRefresh scrollRef={ref} onRefresh={() => promise} disabled={bool} />
//
// Place it directly after the sticky header, inside a positioned parent.

const THRESHOLD = 64;   // indicator travel (px) needed to trigger
const MAX_PULL = 130;   // indicator travel never exceeds this
const HOLD_AT = 56;     // where the indicator rests while refreshing
const MIN_SPIN_MS = 650;
const MAX_SPIN_MS = 12000;

// Rubber-band: travel grows quickly at first, then flattens toward MAX_PULL.
const damp = dy => MAX_PULL * (1 - Math.exp(-dy / 200));

export default function PullToRefresh({ scrollRef, onRefresh, disabled = false }) {
  const indicatorRef = useRef(null);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    const el = scrollRef.current;
    const ind = indicatorRef.current;
    if (!el || !ind) return;

    let startX = 0, startY = 0;
    let tracking = false;   // finger down at the top of the list
    let pulling = false;    // decided this is a vertical pull, not a scroll/swipe
    let dist = 0;
    let armed = false;

    const paint = (d, animate) => {
      ind.style.transition = animate ? "transform .28s cubic-bezier(.2,.9,.3,1.2), opacity .2s" : "none";
      ind.style.transform = `translate(-50%, ${d - 48}px)`;
      ind.style.opacity = d <= 0 ? "0" : String(Math.min(1, d / (THRESHOLD * 0.6)));
      const arrow = ind.firstElementChild;
      if (arrow && !refreshingRef.current) {
        const p = Math.min(1, d / THRESHOLD);
        arrow.style.transform = `rotate(${p * 270}deg)`;
        ind.classList.toggle("armed", d >= THRESHOLD);
      }
    };

    const reset = () => {
      tracking = false;
      pulling = false;
      armed = false;
      dist = 0;
    };

    const onStart = e => {
      if (disabledRef.current || refreshingRef.current || e.touches.length !== 1) return;
      if (el.scrollTop > 0) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
      pulling = false;
    };

    const onMove = e => {
      if (!tracking) return;
      if (e.touches.length !== 1) { reset(); paint(0, true); return; }
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!pulling) {
        // Let horizontal swipes (carousels, back-swipe panels) and upward
        // scrolls through untouched.
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { reset(); return; }
        if (dy < -4 || el.scrollTop > 0) { reset(); return; }
        if (dy < 8) return;
        pulling = true;
        startY = e.touches[0].clientY; // start the travel from here, no jump
      }
      const pull = e.touches[0].clientY - startY;
      if (pull <= 0) { dist = 0; paint(0, false); return; }
      // Stop iOS rubber-banding / native scrolling while we own the gesture.
      if (e.cancelable) e.preventDefault();
      dist = damp(pull);
      if (!armed && dist >= THRESHOLD) { armed = true; haptic.tap(); }
      else if (armed && dist < THRESHOLD) armed = false;
      paint(dist, false);
    };

    const onEnd = async () => {
      if (!tracking) return;
      const wasPulling = pulling;
      const trigger = wasPulling && dist >= THRESHOLD;
      reset();
      if (!wasPulling) return;
      if (!trigger) { paint(0, true); return; }

      refreshingRef.current = true;
      setRefreshing(true);
      paint(HOLD_AT, true);
      const started = Date.now();
      try {
        await Promise.race([
          Promise.resolve(onRefreshRef.current?.()),
          new Promise(r => setTimeout(r, MAX_SPIN_MS)),
        ]);
      } catch { /* the screen keeps whatever it had */ }
      const left = MIN_SPIN_MS - (Date.now() - started);
      if (left > 0) await new Promise(r => setTimeout(r, left));
      refreshingRef.current = false;
      setRefreshing(false);
      paint(0, true);
    };

    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd, { passive: true });
    el.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, [scrollRef]);

  return (
    <div className="ptr-anchor" aria-hidden={!refreshing}>
      <div
        ref={indicatorRef}
        className={`ptr-indicator${refreshing ? " refreshing" : ""}`}
        role="status"
        aria-label={refreshing ? "Refreshing" : undefined}
      >
        {refreshing ? (
          <span className="ptr-spinner" />
        ) : (
          <svg className="ptr-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-3-6.7" />
            <polyline points="21 3 21 9 15 9" />
          </svg>
        )}
      </div>
    </div>
  );
}
