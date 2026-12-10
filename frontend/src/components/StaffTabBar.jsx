import { Link, useLocation } from "react-router-dom";
import { Bell, LayoutDashboard, Map, Menu, Package, Siren, Truck, ListChecks } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { roleOf } from "../utils/role";
import { TAB_BAR_H, useUnreadCount } from "./mobile/TabBar";

// The four pages each role uses most; everything else is under "More" (the full menu).
const TABS = {
  customer: ["/dashboard", "/shipments", "/notifications"], // no fleet alerts for customers
  driver: ["/dashboard", "/trips", "/live-map", "/notifications"],
  default: ["/dashboard", "/shipments", "/live-map", "/alerts"],
};
const ITEMS = {
  "/dashboard": ["Home", LayoutDashboard],
  "/shipments": ["Shipments", Package],
  "/trips": ["Trips", ListChecks],
  "/live-map": ["Live map", Map],
  "/alerts": ["Alerts", Siren],
  "/fleet": ["Fleet", Truck],
  "/notifications": ["Inbox", Bell],
};

/** Bottom navigation for the full site on phones (the sidebar is too wide for them). */
export default function StaffTabBar({ onMore }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [unread] = useUnreadCount();
  const paths = TABS[roleOf(user)] || TABS.default;

  return (
    <nav className="lg:hidden fixed inset-x-0 bottom-0 z-[1050] bg-white border-t border-gray-200 flex"
      style={{ height: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`, paddingBottom: "env(safe-area-inset-bottom)" }}
      aria-label="Main">
      {paths.map((path) => {
        const [label, Icon] = ITEMS[path];
        const on = pathname === path || (path === "/dashboard" && pathname === "/");
        const badge = path === "/notifications" ? unread : 0;
        return (
          <Link key={path} to={`${path}?full=1`} aria-current={on ? "page" : undefined}
            className={`flex-1 flex flex-col items-center justify-center gap-1 ${on ? "text-gray-950" : "text-gray-400"}`}>
            <span className="relative">
              <Icon size={23} strokeWidth={on ? 2.4 : 1.9} />
              {badge > 0 && (
                <span className="absolute -top-1.5 -right-2.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {badge > 9 ? "9+" : badge}
                </span>
              )}
            </span>
            <span className={`text-[11px] ${on ? "font-semibold" : "font-medium"}`}>{label}</span>
          </Link>
        );
      })}
      <button onClick={onMore} className="flex-1 flex flex-col items-center justify-center gap-1 text-gray-400">
        <Menu size={23} strokeWidth={1.9} />
        <span className="text-[11px] font-medium">More</span>
      </button>
    </nav>
  );
}
