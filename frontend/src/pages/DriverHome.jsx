import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Navigation, Phone, Play, PackageCheck, CheckCircle, Flag, LogOut, RefreshCw, Monitor, MessageCircle } from "lucide-react";
import client from "../api/client";
import DriverToolbar from "../components/DriverToolbar";
import ProofOfDeliveryModal from "../components/ProofOfDeliveryModal";
import LiveAlerts from "../components/LiveAlerts";
import ShipmentChat from "../components/ShipmentChat";
import { useAuth } from "../context/AuthContext";
import { apiError, currentPosition } from "../utils/role";
import { navigateTo } from "../native/locationTracker";
import { useLiveEvent } from "../realtime/socket";

const ACTIVE = ["in_progress", "dispatched", "planned"];

function stopPlace(stop) {
  const pickup = stop.stop_type === "pickup";
  return {
    pickup,
    address: pickup ? stop.pickup_address : stop.dropoff_address,
    phone: pickup ? stop.pickup_contact_phone : stop.dropoff_contact_phone,
    lat: pickup ? stop.pickup_lat : stop.dropoff_lat,
    lng: pickup ? stop.pickup_lng : stop.dropoff_lng,
  };
}

function BigButton({ children, className = "", ...props }) {
  return (
    <button
      {...props}
      className={`w-full flex items-center justify-center gap-2 rounded-xl py-3.5 text-base font-semibold disabled:opacity-50 active:scale-[0.99] transition ${className}`}
    >
      {children}
    </button>
  );
}

// Phone-first screen for drivers: today's job, one big next action, live location and SOS.
// It's what the installed driver app opens on, and what drivers get on small screens.
export default function DriverHome() {
  const { user, logout } = useAuth();
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [podStop, setPodStop] = useState(null);
  const [chatOpen, setChatOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await client.get("/dispatch/trips/");
      const rows = res.data.results ?? res.data;
      setTrips(rows.filter((t) => ACTIVE.includes(t.status)));
      setError("");
    } catch (err) {
      setError(apiError(err, "Couldn't load your trips"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    return () => clearInterval(timer);
  }, [load]);

  // New assignment or a change from dispatch: show it straight away
  useLiveEvent("notification", () => load());

  // The trip on the road first, then the next one scheduled
  const order = { in_progress: 0, dispatched: 1, planned: 2 };
  const sorted = [...trips].sort((a, b) => order[a.status] - order[b.status] || new Date(a.scheduled_start) - new Date(b.scheduled_start));
  const trip = sorted[0];
  const upcoming = sorted.slice(1);
  const stops = trip ? [...(trip.stops || [])].sort((a, b) => a.sequence - b.sequence) : [];
  const next = stops.find((s) => !s.completed_at);
  const place = next ? stopPlace(next) : null;

  async function act(fn, fallback) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await load();
    } catch (err) {
      setError(apiError(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const startTrip = () => act(() => client.post(`/dispatch/trips/${trip.id}/start/`), "Couldn't start the trip");
  const finishTrip = () => act(() => client.post(`/dispatch/trips/${trip.id}/finish/`), "Couldn't finish the trip");
  const confirmPickup = () =>
    act(async () => {
      const pos = await currentPosition();
      await client.post(`/dispatch/trips/${trip.id}/stops/${next.id}/complete/`, pos);
    }, "Couldn't confirm the pickup");

  return (
    <div className="min-h-screen bg-gray-100 pb-8">
      <LiveAlerts />
      <header className="bg-[#1e3a8a] text-white px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-4 flex items-center justify-between">
        <div>
          <div className="text-xs text-white/70">Ascent Transport · Driver</div>
          <div className="font-semibold">{user?.first_name || user?.username}</div>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={load} className="p-2 rounded-lg hover:bg-white/10" title="Refresh"><RefreshCw size={18} /></button>
          <Link to="/dashboard?full=1" className="p-2 rounded-lg hover:bg-white/10" title="Full site"><Monitor size={18} /></Link>
          <button onClick={logout} className="p-2 rounded-lg hover:bg-white/10" title="Sign out"><LogOut size={18} /></button>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-4 space-y-4 -mt-1 pt-4">
        <section className="bg-white rounded-2xl shadow-sm p-4">
          <DriverToolbar />
        </section>

        {error && <p className="text-sm text-red-700 bg-red-50 rounded-xl p-3">{error}</p>}

        {loading ? (
          <div className="bg-white rounded-2xl p-6 text-center text-sm text-gray-500">Loading your trips…</div>
        ) : !trip ? (
          <div className="bg-white rounded-2xl p-8 text-center">
            <CheckCircle className="mx-auto mb-2 text-teal" />
            <div className="font-semibold text-gray-900">No trips right now</div>
            <p className="text-sm text-gray-500 mt-1">Keep location sharing on: dispatch can see you're available. New trips appear here as soon as they're assigned.</p>
          </div>
        ) : (
          <section className="bg-white rounded-2xl shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b flex items-center justify-between">
              <div>
                <div className="text-xs text-gray-500">{trip.status === "in_progress" ? "On the road" : "Next trip"}</div>
                <div className="font-semibold text-gray-900">{trip.reference}</div>
              </div>
              <div className="text-xs text-gray-500 text-right">
                {trip.stops_completed ?? 0}/{trip.stops_total ?? stops.length} stops
                {trip.vehicle_plate && <div className="font-medium text-gray-700">{trip.vehicle_plate}</div>}
              </div>
            </div>

            <div className="p-4 space-y-3">
              {trip.status !== "in_progress" ? (
                <>
                  {trip.scheduled_start && (
                    <p className="text-sm text-gray-600">Scheduled for {new Date(trip.scheduled_start).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}</p>
                  )}
                  <BigButton onClick={startTrip} disabled={busy} className="bg-teal text-white">
                    <Play size={20} /> Start trip
                  </BigButton>
                </>
              ) : next ? (
                <>
                  <div>
                    <div className={`text-xs font-semibold uppercase tracking-wide ${place.pickup ? "text-amber-600" : "text-teal"}`}>
                      Next: {place.pickup ? "Pickup" : "Delivery"} · {next.shipment_tracking_code}
                    </div>
                    <div className="text-lg font-semibold text-gray-900 mt-1">{place.address}</div>
                    {next.cargo_description && <div className="text-sm text-gray-500 mt-0.5">{next.cargo_description}</div>}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <BigButton
                      onClick={() => navigateTo(place.lat, place.lng)}
                      disabled={place.lat == null}
                      className="bg-[#1e3a8a] text-white"
                    >
                      <Navigation size={18} /> Navigate
                    </BigButton>
                    {place.phone ? (
                      <a href={`tel:${place.phone}`} className="w-full flex items-center justify-center gap-2 rounded-xl py-3.5 text-base font-semibold border-2 border-gray-200 text-gray-800">
                        <Phone size={18} /> Call
                      </a>
                    ) : (
                      <BigButton disabled className="border-2 border-gray-200 text-gray-400"><Phone size={18} /> No phone</BigButton>
                    )}
                  </div>
                  {place.pickup ? (
                    <BigButton onClick={confirmPickup} disabled={busy} className="bg-amber-500 text-white">
                      <PackageCheck size={20} /> Confirm pickup
                    </BigButton>
                  ) : (
                    <BigButton onClick={() => setPodStop(next)} disabled={busy} className="bg-teal text-white">
                      <CheckCircle size={20} /> Deliver (signature & photo)
                    </BigButton>
                  )}
                </>
              ) : (
                <BigButton onClick={finishTrip} disabled={busy} className="bg-teal text-white">
                  <Flag size={20} /> All stops done · Finish trip
                </BigButton>
              )}
            </div>

            {next?.shipment && (
              <div className="border-t px-4 py-3">
                <button onClick={() => setChatOpen((v) => !v)} className="w-full flex items-center justify-between text-sm font-medium text-gray-700">
                  <span className="flex items-center gap-2"><MessageCircle size={16} /> Messages · {next.shipment_tracking_code}</span>
                  <span className="text-gray-400">{chatOpen ? "Hide" : "Open"}</span>
                </button>
                {chatOpen && <div className="mt-3"><ShipmentChat shipmentId={next.shipment} height="h-48" /></div>}
              </div>
            )}

            {stops.length > 1 && (
              <ol className="border-t divide-y">
                {stops.map((s, i) => {
                  const p = stopPlace(s);
                  return (
                    <li key={s.id} className={`px-4 py-2.5 flex gap-3 text-sm ${s.completed_at ? "text-gray-400" : "text-gray-800"}`}>
                      <span className={`w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-semibold ${s.completed_at ? "bg-teal text-white" : s === next ? "bg-[#1e3a8a] text-white" : "bg-gray-100"}`}>
                        {s.completed_at ? "✓" : i + 1}
                      </span>
                      <span className="min-w-0">
                        <span className="font-medium">{p.pickup ? "Pickup" : "Drop-off"}</span> · <span className="truncate">{p.address}</span>
                      </span>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        )}

        {upcoming.length > 0 && (
          <section className="bg-white rounded-2xl shadow-sm p-4">
            <h2 className="text-sm font-semibold text-gray-700 mb-2">Later</h2>
            <ul className="space-y-2 text-sm">
              {upcoming.map((t) => (
                <li key={t.id} className="flex justify-between gap-3">
                  <span className="font-medium text-gray-900">{t.reference}</span>
                  <span className="text-gray-500">{t.scheduled_start ? new Date(t.scheduled_start).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : t.status}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      {podStop && (
        <ProofOfDeliveryModal
          trip={trip}
          stop={podStop}
          onClose={() => setPodStop(null)}
          onDone={() => {
            setPodStop(null);
            load();
          }}
        />
      )}
    </div>
  );
}
