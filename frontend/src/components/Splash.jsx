import { Truck } from "lucide-react";

/**
 * Full-screen loader: the logo with a sliding bar. Dark on phones (like the phone sign-in),
 * light on computers. Same look and timing as the start-up splash in index.html, and it
 * appears without a fade, so loaders swapping in turn never show a blank frame.
 */
export default function Splash({ label = "Loading" }) {
  return (
    <div role="status" aria-label={label}
      className="fixed inset-0 z-[3000] flex flex-col items-center justify-center gap-7 bg-[#F1F4F9] max-lg:bg-[#0B0F19] dark:bg-[#0B0F19]">
      <div className="w-16 h-16 rounded-[18px] bg-teal flex items-center justify-center shadow-[0_8px_24px_rgba(14,147,132,0.35)]">
        <Truck className="text-white" size={34} strokeWidth={2.25} />
      </div>
      <div className="w-[120px] h-1 rounded-full bg-gray-500/25 overflow-hidden">
        {/* continue the bar from where the previous loader left it, so swapping loaders doesn't jump */}
        <span className="block h-full w-2/5 rounded-full bg-teal splash-slide"
          style={{ animationDelay: `-${Math.round(performance.now() % 1200)}ms` }} />
      </div>
      {label !== "Loading" && <p className="text-sm text-gray-500 max-lg:text-white/60 dark:text-white/60 -mt-2">{label}</p>}
    </div>
  );
}
