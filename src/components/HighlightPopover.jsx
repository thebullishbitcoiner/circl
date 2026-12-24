import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";

const BTN_H = 32;
const GAP = 10;
// Touch devices show their own Copy/Look Up callout above the selection, so
// put our button below it there (above it with a mouse, where there's none).
const coarse = () => window.matchMedia?.("(pointer: coarse)").matches;

// Nearest block-level ancestor's text, as the highlight's surrounding context
function contextFor(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const block = el?.closest?.("p, li, blockquote, h1, h2, h3, h4, h5, h6, .note-text") ?? el;
  const text = (block?.textContent ?? "").trim();
  return text.length > 1000 ? text.slice(0, 1000) : text;
}

export default function HighlightPopover({ sourceEvent, onHighlight, containerRef }) {
  const [pos, setPos] = useState(null);
  const timerRef = useRef(null);
  const posRef = useRef(null);
  posRef.current = pos;
  const btnRef = useRef(null);
  const activateRef = useRef(null);

  const check = useCallback(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim();
    if (!sel || sel.rangeCount === 0 || !text || text.length < 3) { setPos(null); return; }

    // Both ends of the selection must be inside this note's content
    const root = containerRef?.current;
    if (root && (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode))) { setPos(null); return; }

    const rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect.width && !rect.height) { setPos(null); return; }

    const vw = window.innerWidth, vh = window.innerHeight;
    const below = coarse() ? rect.bottom + GAP < vh - BTN_H - 90 : rect.top - BTN_H - GAP < 60;
    const y = below ? rect.bottom + GAP : rect.top - BTN_H - GAP;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 70), vw - 70);
    setPos({ x, y: Math.max(8, Math.min(y, vh - BTN_H - 8)), text, context: contextFor(sel.anchorNode) });
  }, [containerRef]);

  useEffect(() => {
    // selectionchange covers every way a selection is made or adjusted —
    // including iOS long-press and handle drags, which deliver no touchend
    // to the page. Debounced so the button settles once the user stops.
    const schedule = (ms) => { clearTimeout(timerRef.current); timerRef.current = setTimeout(check, ms); };
    const onSelChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) { clearTimeout(timerRef.current); setPos(null); return; }
      schedule(250);
    };
    const onUp = () => schedule(30);
    // Content scrolls inside panels, so a fixed-position button would drift
    const onScroll = () => { if (posRef.current) schedule(60); };

    document.addEventListener("selectionchange", onSelChange);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("touchend", onUp);
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      clearTimeout(timerRef.current);
      document.removeEventListener("selectionchange", onSelChange);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchend", onUp);
      window.removeEventListener("scroll", onScroll, { capture: true });
      window.removeEventListener("resize", onScroll);
    };
  }, [check]);

  // Native, non-passive: preventDefault on touchstart also cancels the
  // follow-up click, which would otherwise land on whatever opens beneath
  // (e.g. the highlight sheet's backdrop) and dismiss it immediately.
  useEffect(() => {
    const btn = btnRef.current;
    if (!btn) return;
    const onTouchStart = e => activateRef.current?.(e);
    btn.addEventListener("touchstart", onTouchStart, { passive: false });
    return () => btn.removeEventListener("touchstart", onTouchStart);
  }, [!!pos]);

  if (!pos) return null;

  // Act on pointerdown: on touch, the tap itself collapses the selection
  // (→ selectionchange → button unmounts) before a click would ever fire.
  const activate = e => {
    if (e.pointerType === "touch") return; // the native touchstart handler owns touch
    e.preventDefault();
    e.stopPropagation();
    const { text, context } = pos;
    setPos(null);
    window.getSelection()?.removeAllRanges();
    onHighlight?.({ text, context, sourceEvent });
  };
  activateRef.current = activate;

  return createPortal(
    <button
      type="button"
      ref={btnRef}
      className="highlight-popover-btn"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={activate}
      onMouseDown={e => e.preventDefault()}
      onClick={e => e.stopPropagation()}
    >
      ✦ Highlight
    </button>,
    document.body
  );
}
