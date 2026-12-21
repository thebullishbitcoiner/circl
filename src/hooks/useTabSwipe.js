import { useEffect, useRef } from "react";

// Horizontal swipe on the main column to move between bottom-nav tabs.
//
//   useTabSwipe(containerRef, {
//     enabled,                 // false while panels/sheets are open, on desktop, …
//     getContent: () => el,    // element that follows the finger (the tab's scroller)
//     canGo: dir => bool,      // is there a tab to the left (-1) / right (+1)?
//     onSwipe: dir => void,    // commit: switch tab
//   });
//
// Native listeners on the container, so React-level stopPropagation in
// children (carousels etc.) does not stop us — those regions are skipped by
// selector / by being horizontally scrollable instead.

const COMMIT_PX = 70;
const MAX_SHIFT = 56;
const SKIP = [
  "input", "textarea", "select", "[contenteditable='true']",
  ".pinned-carousel-track", ".voice-scrub-zone", ".vrs-scrub-zone",
  "[data-no-tab-swipe]",
].join(",");

function inHorizontalScroller(target, stop) {
  for (let n = target; n && n !== stop; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth + 2) {
      const ox = getComputedStyle(n).overflowX;
      if (ox === "auto" || ox === "scroll") return true;
    }
  }
  return false;
}

export default function useTabSwipe(containerRef, opts) {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    let sx = 0, sy = 0, t0 = 0;
    let state = "idle"; // idle | pending | swiping
    let content = null;
    let dx = 0;

    const paint = (shift, animate) => {
      if (!content) return;
      content.style.transition = animate ? "transform .22s ease, opacity .22s ease" : "none";
      content.style.transform = shift ? `translateX(${shift}px)` : "";
      content.style.opacity = shift ? String(1 - Math.min(0.35, Math.abs(shift) / 160)) : "";
    };

    const onStart = e => {
      const o = optsRef.current;
      state = "idle";
      if (!o.enabled || e.touches.length !== 1) return;
      const t = e.target;
      if (t.closest?.(SKIP) || inHorizontalScroller(t, root)) return;
      // Leave the screen edges to the OS (iOS back gesture in Safari, etc.).
      const x = e.touches[0].clientX;
      if (x < 16 || x > window.innerWidth - 16) return;
      sx = x; sy = e.touches[0].clientY; t0 = Date.now();
      dx = 0;
      state = "pending";
    };

    const onMove = e => {
      if (state === "idle") return;
      const x = e.touches[0].clientX - sx;
      const y = e.touches[0].clientY - sy;
      if (state === "pending") {
        if (Math.abs(y) > 10 && Math.abs(y) >= Math.abs(x)) { state = "idle"; return; }
        if (Math.abs(x) < 14 || Math.abs(x) < Math.abs(y) * 1.6) return;
        const dir = x < 0 ? 1 : -1;
        if (!optsRef.current.canGo(dir)) { state = "idle"; return; }
        state = "swiping";
        content = optsRef.current.getContent();
        sx = e.touches[0].clientX - (x > 0 ? 14 : -14);
      }
      if (e.cancelable) e.preventDefault(); // no vertical scroll mid-swipe
      dx = e.touches[0].clientX - sx;
      const shift = Math.sign(dx) * Math.min(MAX_SHIFT, Math.abs(dx) * 0.35);
      paint(shift, false);
    };

    const onEnd = () => {
      if (state !== "swiping") { state = "idle"; return; }
      state = "idle";
      const fast = Math.abs(dx) > 40 && Date.now() - t0 < 250;
      const dir = dx < 0 ? 1 : -1;
      const el = content;
      if ((Math.abs(dx) >= COMMIT_PX || fast) && optsRef.current.canGo(dir)) {
        if (el) { el.style.transition = "none"; el.style.transform = ""; el.style.opacity = ""; }
        content = null;
        optsRef.current.onSwipe(dir);
      } else {
        paint(0, true);
        content = null;
      }
    };

    root.addEventListener("touchstart", onStart, { passive: true });
    root.addEventListener("touchmove", onMove, { passive: false });
    root.addEventListener("touchend", onEnd, { passive: true });
    root.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      root.removeEventListener("touchstart", onStart);
      root.removeEventListener("touchmove", onMove);
      root.removeEventListener("touchend", onEnd);
      root.removeEventListener("touchcancel", onEnd);
    };
  }, [containerRef]);
}

// Render-null wrapper so the listeners attach when the container mounts
// (App's own effects run before the logged-in layout exists).
export function TabSwipe({ targetRef, ...opts }) {
  useTabSwipe(targetRef, opts);
  return null;
}
