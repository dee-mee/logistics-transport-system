import { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { MapContainer, TileLayer, CircleMarker, Polyline, Tooltip } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { Truck, Search, CheckCircle2, Circle, PackageX } from "lucide-react";
import client from "../api/client";
import { formatDuration, formatEta } from "../utils/role";
import L from "leaflet";
import AnimatedMarker from "../components/AnimatedMarker";
import { trackingSocket } from "../realtime/socket";

const truckIcon = L.divIcon({
  className: "",
  html: '<div style="background:#1e3a8a;color:#fff;width:34px;height:34px;border-radius:9999px;display:flex;align-items:center;justify-content:center;font-size:18px;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35)">🚚</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const STEPS = [
  { key: "pending", label: "Order received" },
  { key: "assigned", label: "Driver assigned" },
  { key: "in_transit", label: "On the way" },
  { key: "delivered", label: "Delivered" },
];
const RANK = { pending: 0, confirmed: 0, assigned: 1, in_transit: 2, delivered: 3 };

function Lookup({ initial = "" }) {
  const navigate = useNavigate();
  const [code, setCode] = useState(initial);
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (code.trim()) navigate(`/track/${code.trim().toUpperCase()}`); }}
      className="flex gap-2">
      <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Tracking code, e.g. SHP-1A2B3C4D5E"
        className="flex-1 min-w-0 border border-line rounded-lg px-3 py-2.5 text-sm bg-white" />
      <button className="flex items-center gap-2 bg-ink text-white rounded-lg px-4 text-sm font-medium hover:bg-ink-700">
        <Search size={16} /> Track
      </button>
    </form>
  );
}

export default function TrackShipment() {
  const { code } = useParams();
  const [data, setData] = useState(null);
  const [state, setState] = useState(code ? "loading" : "idle");
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!code) return;
    setState("loading");
    let cancelled = false;
    const load = () =>
      client.get(`/tracking/track/${encodeURIComponent(code)}/`)
        .then((res) => { if (!cancelled) { setData(res.data); setState("ok"); } })
        .catch((err) => { if (!cancelled) setState(err.response?.status === 404 ? "missing" : "error"); });
    load();
    // The truck's position and ETA arrive live; the slow refresh keeps the history current
    const timer = setInterval(load, 120000);
    const socket = trackingSocket(code);
    socket.on("shipment.location", (update) => !cancelled && setData((d) => (d ? { ...d, ...update } : d)));
    socket.on("shipment.status", (update) => {
      if (cancelled) return;
      setData((d) => (d ? { ...d, ...update } : d));
      load(); // pick up the new history entry
    });
    const stopStatus = socket.onStatus((s) => !cancelled && setLive(s === "live"));
    return () => { cancelled = true; clearInterval(timer); stopStatus(); socket.close(); };
  }, [code]);

  const rank = data ? RANK[data.status] : -1;
  const terminalBad = data && ["cancelled", "failed"].includes(data.status);
  const pickup = data?.pickup_lat != null ? [Number(data.pickup_lat), Number(data.pickup_lng)] : null;
  const dropoff = data?.dropoff_lat != null ? [Number(data.dropoff_lat), Number(data.dropoff_lng)] : null;
  const current = data?.current_location ? [Number(data.current_location.lat), Number(data.current_location.lng)] : null;
  const mapPoints = [pickup, current, dropoff].filter(Boolean);

  return (
    <div className="min-h-screen bg-paper">
      <header className="bg-[#1e3a8a] text-white">
        <div className="max-w-3xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold"><Truck size={20} /> LogisticsPro tracking</div>
          <Link to="/login" className="text-sm text-white/80 hover:text-white">Staff sign in</Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-8 space-y-6">
        <Lookup initial={code || ""} />

        {state === "loading" && <p className="text-sm text-ink-700/60">Looking up your shipment…</p>}
        {state === "missing" && (
          <div className="bg-white border border-line rounded-xl p-6 text-center text-sm text-ink-700/70">
            <PackageX className="mx-auto mb-2 text-ink-700/40" />
            We couldn't find a shipment with code <strong>{code}</strong>. Check the code and try again.
          </div>
        )}
        {state === "error" && <p className="text-sm text-rust">Tracking is temporarily unavailable. Please try again shortly.</p>}

        {state === "ok" && data && (
          <>
            <section className="bg-white border border-line rounded-xl p-6">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <p className="text-xs text-ink-700/50 uppercase tracking-wide">Shipment</p>
                  <h1 className="font-display text-xl font-semibold text-ink">{data.tracking_code}</h1>
                </div>
                {data.status === "in_transit" && live && (
                  <span className="flex items-center gap-1.5 text-xs font-medium text-teal ml-auto">
                    <span className="w-2 h-2 rounded-full bg-teal animate-pulse" /> Live
                  </span>
                )}
                <span className={`px-3 py-1 rounded-full text-sm font-medium ${terminalBad ? "bg-rust-light text-rust" : data.status === "delivered" ? "bg-teal-light text-teal" : "bg-amber-light text-amber"}`}>
                  {data.status_display}
                </span>
              </div>
              <div className="grid sm:grid-cols-2 gap-4 mt-4 text-sm">
                <div><p className="text-ink-700/50 text-xs">From</p><p className="text-ink">{data.pickup_address}</p></div>
                <div><p className="text-ink-700/50 text-xs">To</p><p className="text-ink">{data.dropoff_address}</p></div>
              </div>
              {data.eta && (
                <div className="mt-4 rounded-lg bg-teal-light/60 border border-teal/20 px-4 py-3">
                  <p className="text-xs text-ink-700/60 uppercase tracking-wide">Estimated arrival</p>
                  <p className="text-lg font-semibold text-ink">
                    {formatEta(data.eta.eta)}
                    <span className="text-sm font-normal text-ink-700/70"> · {formatDuration(data.eta.remaining_minutes)} away, about {data.eta.remaining_km} km</span>
                  </p>
                  {data.eta.stale && (
                    <p className="text-xs text-amber mt-1">
                      Based on the driver's last update at {new Date(data.eta.location_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, so it may change.
                    </p>
                  )}
                </div>
              )}
              {data.status === "delivered" && data.delivered_at && (
                <p className="mt-4 text-sm text-teal">
                  Delivered {new Date(data.delivered_at).toLocaleString()}{data.recipient_name && <> · received by {data.recipient_name}</>}
                </p>
              )}

              {!terminalBad && (
                <ol className="mt-6 grid grid-cols-4 gap-2">
                  {STEPS.map((step, i) => (
                    <li key={step.key} className="text-center">
                      <div className={`h-1.5 rounded-full mb-2 ${i <= rank ? "bg-teal" : "bg-line"}`} />
                      <span className={`text-xs ${i <= rank ? "text-ink font-medium" : "text-ink-700/50"}`}>{step.label}</span>
                    </li>
                  ))}
                </ol>
              )}
            </section>

            {mapPoints.length > 0 && (
              <section className="h-72 rounded-xl overflow-hidden border border-line">
                <MapContainer bounds={mapPoints.length > 1 ? mapPoints : undefined} center={mapPoints.length === 1 ? mapPoints[0] : undefined}
                  zoom={12} boundsOptions={{ padding: [30, 30] }} className="h-full w-full">
                  <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                  {pickup && dropoff && <Polyline positions={[pickup, dropoff]} pathOptions={{ color: "#94a3b8", dashArray: "6 8" }} />}
                  {pickup && <CircleMarker center={pickup} radius={8} pathOptions={{ color: "#D97706", fillOpacity: 1 }}><Tooltip>Pickup</Tooltip></CircleMarker>}
                  {dropoff && <CircleMarker center={dropoff} radius={8} pathOptions={{ color: "#0F766E", fillOpacity: 1 }}><Tooltip>Destination</Tooltip></CircleMarker>}
                  {current && (
                    <AnimatedMarker position={current} icon={truckIcon}>
                      <Tooltip permanent direction="top" offset={[0, -16]}>Your shipment</Tooltip>
                    </AnimatedMarker>
                  )}
                </MapContainer>
              </section>
            )}

            <section className="bg-white border border-line rounded-xl p-6">
              <h2 className="font-medium text-ink mb-4">History</h2>
              <ol className="space-y-4">
                {[...data.events].reverse().map((ev, i) => (
                  <li key={i} className="flex gap-3 text-sm">
                    {i === 0 ? <CheckCircle2 size={18} className="text-teal shrink-0" /> : <Circle size={18} className="text-line shrink-0" />}
                    <div>
                      <p className="text-ink">{ev.description || ev.status.replace(/_/g, " ")}</p>
                      <p className="text-xs text-ink-700/50">{new Date(ev.created_at).toLocaleString()}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
