import { useCallback, useEffect, useState } from "react";
import client from "../../api/client";
import { useLiveEvent } from "../../realtime/socket";

export const TAB_BAR_H = 64; // px, without the phone's bottom safe area

/**
 * Bottom tab bar for the phone screens.
 * items: [{ key, label, icon: LucideIcon, badge? }]; active: key; onSelect(key).
 */
export default function TabBar({ items, active, onSelect }) {
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-[1050] bg-white border-t border-gray-200 flex"
      style={{ height: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`, paddingBottom: "env(safe-area-inset-bottom)" }}
      aria-label="Main"
    >
      {items.map(({ key, label, icon: Icon, badge }) => {
        const on = key === active;
        return (
          <button
            key={key}
            onClick={() => onSelect(key)}
            aria-current={on ? "page" : undefined}
            className={`flex-1 flex flex-col items-center justify-center gap-1 transition-colors active:scale-95 ${on ? "text-gray-950" : "text-gray-400"}`}
          >
            <span className="relative">
              <Icon size={24} strokeWidth={on ? 2.4 : 1.9} fill={on && key !== "inbox" ? "currentColor" : "none"} fillOpacity={on ? 0.12 : 0} />
              {badge > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {badge > 9 ? "9+" : badge}
                </span>
              )}
            </span>
            <span className={`text-[11px] ${on ? "font-semibold" : "font-medium"}`}>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}

/** Unread notifications, kept current by the live feed. */
export function useUnreadCount() {
  const [count, setCount] = useState(0);
  const refresh = useCallback(() => {
    client.get("/notifications/unread_count/").then((r) => setCount(r.data.unread_count || 0)).catch(() => {});
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useLiveEvent("notification", refresh);
  return [count, refresh];
}
