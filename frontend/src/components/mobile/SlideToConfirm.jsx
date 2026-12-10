import { useRef, useState } from "react";
import { ChevronsRight, Loader2 } from "lucide-react";

const KNOB = 56;

/**
 * Slide the knob to the end to confirm: hard to trigger by accident in a moving truck.
 * Keyboard and screen-reader users can press the knob (Enter/Space) instead.
 */
export default function SlideToConfirm({ label, onConfirm, disabled = false, tone = "brand" }) {
  const track = useRef(null);
  const [x, setX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const startX = useRef(0);

  const max = () => (track.current ? track.current.clientWidth - KNOB - 8 : 200);
  const colors = tone === "teal" ? "bg-teal" : tone === "amber" ? "bg-amber-500" : tone === "red" ? "bg-red-600" : "bg-gray-950";

  async function confirm() {
    if (busy || disabled) return;
    setBusy(true);
    setX(max());
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setX(0);
    }
  }

  const onPointerDown = (e) => {
    if (busy || disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startX.current = e.clientX - x;
    setDragging(true);
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    setX(Math.min(Math.max(e.clientX - startX.current, 0), max()));
  };
  const onPointerUp = () => {
    if (!dragging) return;
    setDragging(false);
    if (x >= max() * 0.85) confirm();
    else setX(0);
  };

  const progress = Math.min(x / max(), 1);
  return (
    <div ref={track} className={`relative h-16 rounded-xl ${colors} select-none overflow-hidden ${disabled ? "opacity-50" : ""}`}>
      <div className="absolute inset-0 flex items-center justify-center text-white font-semibold text-[15px] pl-12 pointer-events-none"
        style={{ opacity: busy ? 1 : 1 - progress * 1.4 }}>
        {busy ? "Working…" : label}
      </div>
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); confirm(); } }}
        className="absolute top-1 left-1 h-14 w-14 rounded-lg bg-white flex items-center justify-center shadow touch-none"
        style={{ transform: `translateX(${x}px)`, transition: dragging ? "none" : "transform 380ms cubic-bezier(0.32, 0.72, 0, 1)" }}
      >
        {busy ? <Loader2 className="animate-spin text-gray-700" size={22} /> : <ChevronsRight className="text-gray-800" size={26} />}
      </button>
    </div>
  );
}
