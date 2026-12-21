import { useEffect, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { videoPosterUrl } from "../utils.js";

const preloadedUrls = new Set();

const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;
const DOUBLE_TAP_MS = 300;
const SWIPE_PX = 56;
const TAP_SLOP_PX = 10;

/**
 * Image with pinch-zoom, drag-to-pan while zoomed, double-tap (or double-click)
 * to toggle zoom at that point, and ctrl/trackpad-pinch wheel zoom on desktop.
 * At 1× a horizontal swipe calls onSwipe(±1) for prev/next. The app disables
 * browser zoom (user-scalable=no), so this does it all with pointer events
 * and a CSS transform written straight to the element (no re-render per move).
 */
function ZoomableImage({ url, onSwipe }) {
  const wrapRef = useRef(null);
  const imgRef = useRef(null);
  const v = useRef({ s: 1, x: 0, y: 0 });       // current transform
  const pointers = useRef(new Map());            // pointerId → {x, y}
  const gesture = useRef(null);                   // active pinch/pan/swipe
  const lastTap = useRef({ t: 0, x: 0, y: 0 });
  const [zoomed, setZoomed] = useState(false);

  // Rendered image size at 1× (object-fit: contain leaves letterboxing inside the box)
  const contentSize = () => {
    const img = imgRef.current;
    if (!img) return { w: 0, h: 0 };
    const bw = img.clientWidth, bh = img.clientHeight;
    const nw = img.naturalWidth || bw, nh = img.naturalHeight || bh;
    const k = Math.min(bw / nw, bh / nh) || 1;
    return { w: nw * k, h: nh * k };
  };

  const clamp = ({ s, x, y }) => {
    s = Math.min(MAX_SCALE, Math.max(1, s));
    if (s === 1) return { s, x: 0, y: 0 };
    const wrap = wrapRef.current.getBoundingClientRect();
    const { w, h } = contentSize();
    const mx = Math.max(0, (w * s - wrap.width) / 2);
    const my = Math.max(0, (h * s - wrap.height) / 2);
    return { s, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
  };

  const apply = (next, animate = false) => {
    v.current = next;
    const img = imgRef.current;
    if (!img) return;
    img.style.transition = animate ? "transform .22s ease" : "none";
    img.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.s})`;
    setZoomed(next.s > 1.01);
  };

  // Zoom to scale `s` keeping screen point (px, py) over the same image point.
  const zoomAt = (s, px, py, from = v.current) => {
    const r = wrapRef.current.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const qx = (px - cx - from.x) / from.s, qy = (py - cy - from.y) / from.s;
    return { s, x: px - cx - qx * s, y: py - cy - qy * s };
  };

  // Safari fires its own gesture events for pinch; keep them from reaching the page.
  useEffect(() => {
    const el = wrapRef.current;
    const stop = e => e.preventDefault();
    el.addEventListener("gesturestart", stop);
    el.addEventListener("gesturechange", stop);
    // Non-passive so ctrl+wheel (trackpad pinch) doesn't zoom the page
    const onWheel = e => {
      if (!e.ctrlKey && v.current.s === 1) return;
      e.preventDefault();
      if (e.ctrlKey) {
        apply(clamp(zoomAt(v.current.s * Math.exp(-e.deltaY / 100), e.clientX, e.clientY)));
      } else {
        apply(clamp({ ...v.current, x: v.current.x - e.deltaX, y: v.current.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("gesturestart", stop);
      el.removeEventListener("gesturechange", stop);
      el.removeEventListener("wheel", onWheel);
    };
  }, []);

  const startGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const [a, b] = pts;
      gesture.current = {
        type: "pinch",
        dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
        mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        from: { ...v.current },
      };
    } else if (pts.length === 1) {
      gesture.current = { type: "drag", start: { ...pts[0] }, from: { ...v.current }, moved: false, multi: gesture.current?.multi };
    } else {
      gesture.current = null;
    }
  };

  const onPointerDown = e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const wasPinch = pointers.current.size >= 2;
    startGesture();
    if (wasPinch) gesture.current.multi = true;
  };

  const onPointerMove = e => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.type === "pinch") {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      // Anchor at the starting midpoint, then follow the fingers as they move
      const z = zoomAt(Math.min(MAX_SCALE * 1.2, Math.max(0.8, g.from.s * dist / g.dist)), g.mid.x, g.mid.y, g.from);
      apply({ s: z.s, x: z.x + mid.x - g.mid.x, y: z.y + mid.y - g.mid.y });
    } else if (g.type === "drag") {
      const dx = e.clientX - g.start.x, dy = e.clientY - g.start.y;
      if (Math.hypot(dx, dy) > TAP_SLOP_PX) g.moved = true;
      if (v.current.s > 1 || g.from.s > 1) apply(clamp({ ...g.from, x: g.from.x + dx, y: g.from.y + dy }));
    }
  };

  const onPointerUp = e => {
    if (!pointers.current.has(e.pointerId)) return;
    const g = gesture.current;
    pointers.current.delete(e.pointerId);

    if (g?.type === "pinch") {
      // Settle back into bounds; keep going as a pan if one finger stays down
      apply(clamp(v.current), true);
      startGesture();
      if (gesture.current) gesture.current.multi = true;
      return;
    }
    gesture.current = null;
    if (g?.type !== "drag" || e.type === "pointercancel") return;

    const dx = e.clientX - g.start.x, dy = e.clientY - g.start.y;
    if (!g.moved && !g.multi) {
      // Tap: second tap close in time and place toggles zoom
      const now = Date.now(), lt = lastTap.current;
      if (now - lt.t < DOUBLE_TAP_MS && Math.hypot(e.clientX - lt.x, e.clientY - lt.y) < 30) {
        lastTap.current = { t: 0, x: 0, y: 0 };
        apply(v.current.s > 1.01 ? { s: 1, x: 0, y: 0 } : clamp(zoomAt(DOUBLE_TAP_SCALE, e.clientX, e.clientY)), true);
      } else {
        lastTap.current = { t: now, x: e.clientX, y: e.clientY };
      }
      return;
    }
    // Swipe between images only at 1× and when mostly horizontal
    if (g.from.s <= 1.01 && !g.multi && Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
      onSwipe?.(dx > 0 ? -1 : 1);
    }
  };

  return (
    <div
      ref={wrapRef}
      className={`media-lightbox-zoom${zoomed ? " is-zoomed" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <img ref={imgRef} src={url} alt="" referrerPolicy="no-referrer" loading="eager" draggable={false} />
    </div>
  );
}

export default function MediaLightbox({ items, index, onClose, onIndexChange }) {
  const n = items?.length ?? 0;
  const safe = n > 0 ? Math.max(0, Math.min(index, n - 1)) : 0;
  const current = items?.[safe];
  const touchX = useRef(null);

  const go = useCallback(
    delta => {
      if (n <= 1) return;
      onIndexChange(Math.max(0, Math.min(n - 1, index + delta)));
    },
    [n, index, onIndexChange]
  );

  useEffect(() => {
    const onKey = e => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, go]);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, []);

  useEffect(() => {
    for (const item of items || []) {
      if (!item?.url || item.type !== "image" || preloadedUrls.has(item.url)) continue;
      const img = new Image();
      img.decoding = "async";
      img.loading = "eager";
      img.referrerPolicy = "no-referrer";
      img.src = item.url;
      preloadedUrls.add(item.url);
    }
  }, [items]);

  if (!items?.length) return null;

  return createPortal(
    <div className="media-lightbox" onClick={onClose} role="presentation">
      <button
        type="button"
        className="media-lightbox-close"
        onClick={e => { e.stopPropagation(); onClose(); }}
        aria-label="Close"
      >
        ×
      </button>
      {n > 1 && (
        <button
          type="button"
          className="media-lightbox-nav media-lightbox-prev"
          onClick={e => { e.stopPropagation(); go(-1); }}
          disabled={safe <= 0}
          aria-label="Previous"
        >
          ‹
        </button>
      )}
      {n > 1 && (
        <button
          type="button"
          className="media-lightbox-nav media-lightbox-next"
          onClick={e => { e.stopPropagation(); go(1); }}
          disabled={safe >= n - 1}
          aria-label="Next"
        >
          ›
        </button>
      )}
      <div
        className="media-lightbox-stage"
        onClick={e => e.stopPropagation()}
        // Videos keep the simple touch swipe; images handle their own gestures
        onTouchStart={e => { touchX.current = current?.type === "video" ? e.touches[0].clientX : null; }}
        onTouchEnd={e => {
          if (touchX.current == null || n <= 1) return;
          const dx = e.changedTouches[0].clientX - touchX.current;
          if (dx > SWIPE_PX) go(-1);
          else if (dx < -SWIPE_PX) go(1);
          touchX.current = null;
        }}
      >
        {current?.type === "video" ? (
          <video
            key={current.url}
            src={current.url}
            poster={videoPosterUrl(current.url)}
            controls
            autoPlay
            playsInline
            preload="metadata"
          />
        ) : (
          <ZoomableImage key={current?.url} url={current?.url} onSwipe={go} />
        )}
      </div>
      {n > 1 && (
        <div className="media-lightbox-counter" onClick={e => e.stopPropagation()}>
          {safe + 1} / {n}
        </div>
      )}
    </div>,
    document.body
  );
}
