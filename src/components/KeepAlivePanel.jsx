import { useLayoutEffect, useRef } from "react";

// A stacked screen that stays mounted (CSS-hidden) while another screen is on
// top. While hidden, its live lists can still grow above where the user was
// (new notes prepended, images loading), which would leave them somewhere else
// on return. So: on hide, remember the item at the top of each scroll area
// and its offset; on show (before paint), scroll by however far it moved.

const TOP_STYLE = { height: "100%", display: "flex", flexDirection: "column", overflow: "hidden" };
const HIDDEN_STYLE = { position: "absolute", inset: 0, visibility: "hidden", pointerEvents: "none", overflow: "hidden", display: "flex", flexDirection: "column" };

// Vertical scroll areas near the top of the panel (screens put theirs within a
// few levels of the root); doesn't descend into one once found.
function findScrollers(root) {
  const out = [];
  let level = [root];
  for (let depth = 0; depth < 6 && level.length; depth++) {
    const next = [];
    for (const el of level) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === "auto" || oy === "scroll") && el.scrollHeight > el.clientHeight + 1 && el.clientHeight > 150) {
        out.push(el);
        continue;
      }
      next.push(...el.children);
    }
    level = next;
  }
  return out;
}

// The first item showing at the top of the scroll area: walk down through
// wrappers taller than the viewport until reaching a row-sized element.
function findAnchor(scroller) {
  const top = scroller.getBoundingClientRect().top;
  let el = scroller;
  for (let depth = 0; depth < 12; depth++) {
    let pick = null;
    for (const child of el.children) {
      const r = child.getBoundingClientRect();
      if (!(r.height > 0 && r.bottom > top + 1)) continue;
      // Sticky headers / overlays don't move with the content
      const pos = getComputedStyle(child).position;
      if (pos === "sticky" || pos === "fixed" || pos === "absolute") continue;
      pick = child; break;
    }
    if (!pick) break;
    el = pick;
    if (pick.getBoundingClientRect().height <= scroller.clientHeight) break;
  }
  if (el === scroller) return null;
  return { el, offset: el.getBoundingClientRect().top - top };
}

export default function KeepAlivePanel({ isTop, children }) {
  const ref = useRef(null);
  const anchors = useRef(null);
  const wasTop = useRef(isTop);

  useLayoutEffect(() => {
    if (wasTop.current === isTop) return;
    wasTop.current = isTop;
    const root = ref.current;
    if (!root) return;
    if (!isTop) {
      // Just hidden: layout still exists under visibility:hidden, so measure now
      anchors.current = findScrollers(root)
        .filter(s => s.scrollTop > 0)
        .map(s => ({ scroller: s, anchor: findAnchor(s) }))
        .filter(a => a.anchor);
      return;
    }
    // Back on top: put each anchor back where it was
    for (const { scroller, anchor } of anchors.current || []) {
      if (!scroller.isConnected || !anchor.el.isConnected || !scroller.contains(anchor.el)) continue;
      const now = anchor.el.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const delta = now - anchor.offset;
      if (Math.abs(delta) >= 1) scroller.scrollTop += delta;
    }
    anchors.current = null;
  }, [isTop]);

  return (
    <div ref={ref} style={isTop ? TOP_STYLE : HIDDEN_STYLE}>
      {children}
    </div>
  );
}
