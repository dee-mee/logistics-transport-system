import { Suspense, useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import StaffTabBar from "./StaffTabBar";
import { useAuth } from "../context/AuthContext";
import Sidebar from "./Sidebar";
import LiveAlerts from "./LiveAlerts";
import NotificationDropdown from "./NotificationDropdown";
import ThemeToggle from "./ThemeToggle";
import ProfileDropdown from "./ProfileDropdown";

const PageLoading = () => (
  <div className="flex items-center justify-center py-20">
    <div className="w-8 h-8 rounded-full border-2 border-gray-200 border-t-brand animate-spin" aria-label="Loading" />
  </div>
);

export default function AppShell() {
  const { user } = useAuth();
  // On phones the sidebar is a drawer opened from the bottom bar's "More"
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMenuOpen(false), [pathname]);
  // Map pages fill the space under the header edge to edge, without the white card
  const fullBleed = pathname === "/live-map";

  return (
    <div className="flex min-h-screen bg-slate-100">
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} />
      {menuOpen && <div className="lg:hidden fixed inset-0 z-[1090] bg-black/40 overlay-in" onClick={() => setMenuOpen(false)} />}
      <LiveAlerts />

      {/* Main Content Area */}
      <div className={`flex-1 min-w-0 lg:ml-[256px] flex flex-col pb-[calc(64px+env(safe-area-inset-bottom))] lg:pb-0 ${fullBleed ? "h-[100dvh]" : ""}`}>
        {/* Blue Top Navbar */}
        <div className="bg-brand dark:bg-brand-800 text-white px-4 lg:px-6 py-3 lg:py-3.5 flex items-center justify-between shadow-md sticky top-0 z-20"
          style={{ paddingTop: "max(env(safe-area-inset-top), 12px)" }}>
          <div className="flex items-center gap-4">
            <h1 className="text-lg font-semibold tracking-tight">Ascent Transport</h1>
          </div>
          <div className="flex items-center gap-3 lg:gap-4">
            <ThemeToggle />
            <NotificationDropdown />
            <ProfileDropdown user={user} />
          </div>
        </div>
        
        {/* Content Area: one stable tree for every page, so switching only swaps the page inside */}
        <div className={fullBleed ? "flex-1 min-h-0 relative" : "flex-1 p-2 sm:p-4 lg:p-6"}>
          <div className={fullBleed ? "h-full" : "bg-white shadow-card p-4 sm:p-6 lg:p-8 min-h-[calc(100vh-112px)] rounded-xl"}>
            {/* Suspense here keeps the sidebar and header mounted while a page chunk loads */}
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          </div>
        </div>
      </div>
      <StaffTabBar onMore={() => setMenuOpen(true)} />
    </div>
  );
}
