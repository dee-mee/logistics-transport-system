import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import AppShell from "./components/AppShell";
import LiveMapLayout from "./components/LiveMapLayout";
import Login from "./pages/Login";

// Pages are split into their own chunks so the first load only pulls what it shows
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Shipments = lazy(() => import("./pages/Shipments"));
const Fleet = lazy(() => import("./pages/Fleet"));
const Trips = lazy(() => import("./pages/Trips"));
const RoutePlanner = lazy(() => import("./pages/Routes"));
const LiveMap = lazy(() => import("./pages/LiveMap"));
const Alerts = lazy(() => import("./pages/Alerts"));
const FuelManagement = lazy(() => import("./pages/Fuel"));
const Maintenance = lazy(() => import("./pages/Maintenance"));
const Profile = lazy(() => import("./pages/Profile"));
const Settings = lazy(() => import("./pages/Settings"));
const Notifications = lazy(() => import("./pages/Notifications"));
const Users = lazy(() => import("./pages/Users"));
const Organization = lazy(() => import("./pages/Organization"));
const Reports = lazy(() => import("./pages/Reports"));
const Documents = lazy(() => import("./pages/Documents"));
const TrackShipment = lazy(() => import("./pages/TrackShipment"));

const Loading = () => (
  <div className="min-h-screen flex items-center justify-center text-gray-700/50 text-sm">Loading…</div>
);

function PrivateRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

function AppRoutes() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;

  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/dashboard" replace /> : <Login />} />
        {/* Public: customers follow their shipment with the tracking code, no account needed */}
        <Route path="/track" element={<TrackShipment />} />
        <Route path="/track/:code" element={<TrackShipment />} />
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
          <Route index element={<Dashboard />} />
          <Route path="dashboard" element={<Dashboard />} />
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
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
