import { useEffect, useRef, useState } from "react";
import { TAB_BAR_H } from "./TabBar";

// iOS-style ease: quick start, long soft settle (what makes ride-hailing sheets feel "springy")
export const SHEET_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * The panel over the map. It follows the finger while dragged and springs to
 * "peek" or "expanded" when let go; flicks count as well as distance.
 * Reports its height so the map keeps pins visible above it.
 */
export default function BottomSheet({ children, expanded, onExpandedChange, onHeight, header = null, aboveTabs = false }) {
  const ref = useRef(null);
  const body = useRef(null);
  const drag = useRef(null); // { y, t, fromBody }
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!ref.current || !onHeight) return;
    const ro = new ResizeObserver(([entry]) => onHeight(Math.round(entry.contentRect.height)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, [onHeight]);

  const begin = (e, fromBody) => {
    if (fromBody && body.current && body.current.scrollTop > 0) return; // let the list scroll
    drag.current = { y: e.touches[0].clientY, t: performance.now(), fromBody };
  };
  const move = (e) => {
    if (!drag.current) return;
    const dy = e.touches[0].clientY - drag.current.y;
    if (drag.current.fromBody && dy < 0 && expanded) { drag.current = null; return; } // scrolling up inside
    if (!dragging && Math.abs(dy) < 6) return;
    setDragging(true);
    // rubber-band past the ends
    setOffset(dy < 0 ? -Math.pow(-dy, 0.82) : dy);
  };
  const end = (e) => {
    if (!drag.current) return;
    const dy = e.changedTouches[0].clientY - drag.current.y;
    const speed = dy / Math.max(performance.now() - drag.current.t, 1); // px per ms
    drag.current = null;
    setDragging(false);
    setOffset(0);
    if (dy < -40 || speed < -0.45) onExpandedChange?.(true);
    else if (dy > 40 || speed > 0.45) onExpandedChange?.(false);
  };

  return (
    <div
      ref={ref}
      className="fixed inset-x-0 z-[1000] bg-white rounded-t-[24px] shadow-[0_-6px_28px_rgba(0,0,0,0.14)] flex flex-col sheet-enter"
      style={{
        // sits on the tab bar when there is one (the bar takes the phone's safe area)
        bottom: aboveTabs ? `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))` : 0,
        paddingBottom: aboveTabs ? 0 : "env(safe-area-inset-bottom)",
        transform: offset ? `translateY(${offset}px)` : undefined,
        transition: dragging ? "none" : `transform 420ms ${SHEET_EASE}`,
        willChange: "transform",
      }}
      onTouchMove={move}
      onTouchEnd={end}
      onTouchCancel={end}
    >
      <div onTouchStart={(e) => begin(e, false)} className="shrink-0 touch-none">
        <button
          type="button"
          onClick={() => onExpandedChange?.(!expanded)}
          className="w-full pt-2.5 pb-2 flex justify-center"
          aria-label={expanded ? "Show less" : "Show more"}
        >
          <span className="w-9 h-[5px] rounded-full bg-gray-300" />
        </button>
        {header}
      </div>
      <div
        ref={body}
        onTouchStart={(e) => begin(e, true)}
        className={`overflow-y-auto overscroll-contain px-5 pb-5 ${expanded ? (aboveTabs ? "max-h-[70dvh]" : "max-h-[80dvh]") : (aboveTabs ? "max-h-[40dvh]" : "max-h-[46dvh]")}`}
        style={{ transition: `max-height 420ms ${SHEET_EASE}` }}
      >
        {children}
      </div>
    </div>
  );
}
