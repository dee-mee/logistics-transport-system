import { lazy, Suspense, useEffect } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import AppShell from "./components/AppShell";
import LiveMapLayout from "./components/LiveMapLayout";
import Login from "./pages/Login";
import { roleOf } from "./utils/role";
import { isNativeApp } from "./native/platform";
import { usePushRegistration } from "./native/push";

// Pages are split into their own chunks so the first load only pulls what it shows.
// The importers are kept so every chunk can also be fetched in the background after login.
const pageImporters = {
  Dashboard: () => import("./pages/Dashboard"),
  Shipments: () => import("./pages/Shipments"),
  Fleet: () => import("./pages/Fleet"),
  Trips: () => import("./pages/Trips"),
  RoutePlanner: () => import("./pages/Routes"),
  LiveMap: () => import("./pages/LiveMap"),
  Alerts: () => import("./pages/Alerts"),
  FuelManagement: () => import("./pages/Fuel"),
  Maintenance: () => import("./pages/Maintenance"),
  Profile: () => import("./pages/Profile"),
  Settings: () => import("./pages/Settings"),
  Notifications: () => import("./pages/Notifications"),
  Users: () => import("./pages/Users"),
  Organization: () => import("./pages/Organization"),
  Reports: () => import("./pages/Reports"),
  Revenue: () => import("./pages/Revenue"),
  Documents: () => import("./pages/Documents"),
  DriverHome: () => import("./pages/DriverHome"),
  CustomerHome: () => import("./pages/CustomerHome"),
};

const Dashboard = lazy(pageImporters.Dashboard);
const Shipments = lazy(pageImporters.Shipments);
const Fleet = lazy(pageImporters.Fleet);
const Trips = lazy(pageImporters.Trips);
const RoutePlanner = lazy(pageImporters.RoutePlanner);
const LiveMap = lazy(pageImporters.LiveMap);
const Alerts = lazy(pageImporters.Alerts);
const FuelManagement = lazy(pageImporters.FuelManagement);
const Maintenance = lazy(pageImporters.Maintenance);
const Profile = lazy(pageImporters.Profile);
const Settings = lazy(pageImporters.Settings);
const Notifications = lazy(pageImporters.Notifications);
const Users = lazy(pageImporters.Users);
const Organization = lazy(pageImporters.Organization);
const Reports = lazy(pageImporters.Reports);
const Revenue = lazy(pageImporters.Revenue);
const Documents = lazy(pageImporters.Documents);
const DriverHome = lazy(pageImporters.DriverHome);
const CustomerHome = lazy(pageImporters.CustomerHome);
const TrackShipment = lazy(() => import("./pages/TrackShipment"));

// Once signed in, warm up every page chunk while the browser is idle so switching tabs never waits on a download.
function usePrefetchPages(enabled) {
  useEffect(() => {
    if (!enabled) return;
    const run = () => Object.values(pageImporters).forEach((load) => load().catch(() => {}));
    if ("requestIdleCallback" in window) {
      const id = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(run, 1500);
    return () => clearTimeout(id);
  }, [enabled]);
}

const Loading = () => (
  <div className="min-h-screen flex items-center justify-center text-gray-700/50 text-sm">Loading…</div>
);

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

// Drivers in the phone app, or on a phone-sized screen, start on the driver screen.
// "?full=1" lets them through to the full site when they ask for it.
function DriverAware({ children }) {
  const { user } = useAuth();
  const location = useLocation();
  const small = typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches;
  const wantsFull = new URLSearchParams(location.search).has("full");
  if (roleOf(user) === "driver" && (isNativeApp() || small) && !wantsFull) {
    return <Navigate to="/driver" replace />;
  }
  // Customers on a phone get the map-and-panel booking screen
  if (roleOf(user) === "customer" && small && !wantsFull) {
    return <Navigate to="/home" replace />;
  }
  return children;
}

function AppRoutes() {
  const { user, loading } = useAuth();
  usePrefetchPages(!!user);
  usePushRegistration(user);
  if (loading) return <Loading />;

  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <Login />} />
        {/* Public: customers follow their shipment with the tracking code, no account needed */}
        <Route path="/track" element={<TrackShipment />} />
        <Route path="/track/:code" element={<TrackShipment />} />
        <Route
          path="/driver"
          element={
            <PrivateRoute>
              <DriverHome />
            </PrivateRoute>
          }
        />
        <Route
          path="/home"
          element={
            <PrivateRoute>
              <CustomerHome />
            </PrivateRoute>
          }
        />
        <Route
          path="/live-map"
          element={
            <PrivateRoute>
              <LiveMapLayout />
            </PrivateRoute>
          }
        >
          <Route index element={<LiveMap />} />
        </Route>
        <Route
          path="/"
          element={
            <PrivateRoute>
              <AppShell />
            </PrivateRoute>
          }
        >
          <Route index element={<DriverAware><Dashboard /></DriverAware>} />
          <Route path="dashboard" element={<DriverAware><Dashboard /></DriverAware>} />
          <Route path="shipments" element={<Shipments />} />
          <Route path="fleet" element={<Fleet />} />
          <Route path="trips" element={<Trips />} />
          <Route path="routes" element={<RoutePlanner />} />
          <Route path="alerts" element={<Alerts />} />
          <Route path="fuel" element={<FuelManagement />} />
          <Route path="maintenance" element={<Maintenance />} />
          <Route path="notifications" element={<Notifications />} />
          <Route path="users" element={<Users />} />
          <Route path="organization" element={<Organization />} />
          <Route path="reports" element={<Reports />} />
          <Route path="revenue" element={<Revenue />} />
          <Route path="documents" element={<Documents />} />
          <Route path="profile" element={<Profile />} />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    // v7_startTransition: route changes run as transitions, so the current page stays on screen
    // while the next one loads instead of flashing the Suspense fallback.
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
