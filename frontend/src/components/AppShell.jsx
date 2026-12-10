import { Suspense } from "react";
import { Outlet } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import Sidebar from "./Sidebar";
import LiveAlerts from "./LiveAlerts";
import NotificationDropdown from "./NotificationDropdown";
import ThemeToggle from "./ThemeToggle";
import ProfileDropdown from "./ProfileDropdown";

export default function AppShell() {
  const { user } = useAuth();

  return (
    <div className="flex min-h-screen bg-slate-100">
      {/* Fixed Sidebar with new design */}
      <Sidebar />
      <LiveAlerts />
      
      {/* Main Content Area */}
      <div className="flex-1 ml-[256px] flex flex-col">
        {/* Blue Top Navbar */}
        <div className="bg-brand dark:bg-brand-800 text-white px-6 py-3.5 flex items-center justify-between shadow-md">
          <div className="flex items-center gap-4">
            <h1 className="text-lg font-semibold tracking-tight">Ascent Transport</h1>
          </div>
          <div className="flex items-center gap-4">
            <ThemeToggle />
            <NotificationDropdown />
            <ProfileDropdown user={user} />
          </div>
        </div>
        
        {/* Content Area */}
        <div className="flex-1 p-6">
          <div className="bg-white shadow-card p-8 min-h-[calc(100vh-112px)] rounded-xl">
            {/* Suspense here keeps the sidebar and header mounted while a page chunk loads */}
            <Suspense fallback={<div className="flex items-center justify-center py-20 text-sm text-gray-400">Loading…</div>}>
              <Outlet />
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  );
}
