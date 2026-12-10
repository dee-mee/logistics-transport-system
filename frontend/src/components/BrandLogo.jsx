import { Truck } from "lucide-react";

export const BRAND_NAME = "Ascent Transport";

/** The Ascent Transport mark: a truck on a teal tile, with the wordmark beside it. */
export default function BrandLogo({ size = "md", subtitle, light = true, className = "" }) {
  const big = size === "lg";
  return (
    <div className={`flex items-center gap-2.5 ${className}`}>
      <div className={`${big ? "w-11 h-11 rounded-xl" : "w-8 h-8 rounded-lg"} bg-teal flex items-center justify-center shadow-sm shrink-0`}>
        <Truck className="text-white" size={big ? 24 : 18} strokeWidth={2.25} />
      </div>
      <div className="min-w-0 leading-tight">
        <div className={`font-display font-semibold tracking-tight ${big ? "text-2xl" : "text-base"} ${light ? "text-white" : "text-brand dark:text-white"}`}>
          Ascent <span className="text-teal-300">Transport</span>
        </div>
        {subtitle && <div className={`text-xs ${light ? "text-white/60" : "text-slate-500"}`}>{subtitle}</div>}
      </div>
    </div>
  );
}
