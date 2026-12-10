import { useEffect, useMemo, useState } from "react";
import { MapContainer, TileLayer, Marker, Polyline, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Plus, X, Sparkles, ArrowUp, ArrowDown, Trash2, Package, Play, CheckCircle, Waypoints } from "lucide-react";
import client from "../api/client";
import StatusBadge from "../components/StatusBadge";
import LocationPicker from "../components/LocationPicker";
import { useAuth } from "../context/AuthContext";
import { apiError, canDispatch, roleOf } from "../utils/role";
import { fetchTruckRoute } from "../utils/routing";

const STOP_TYPES = ["delivery", "pickup", "warehouse", "fuel", "rest", "custom"];
const STOP_COLORS = { pickup: "#D97706", delivery: "#0F766E", warehouse: "#1E3A8A", fuel: "#6B7280", rest: "#6B7280", custom: "#6B7280" };

function stopIcon(n, type) {
  return L.divIcon({
    className: "",
    html: `<div style="background:${STOP_COLORS[type] || "#334155"};color:#fff;width:26px;height:26px;border-radius:9999px;display:flex;align-items:center;justify-content:center;font:600 12px system-ui;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)">${n}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

function FitBounds({ points }) {
  const map = useMap();
  useEffect(() => {
    if (points.length === 1) map.setView(points[0], 13);
    else if (points.length > 1) map.fitBounds(points, { padding: [30, 30] });
  }, [map, JSON.stringify(points)]);
  return null;
}

function minutes(m) {
  if (m == null) return "—";
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

function NewRouteModal({ onClose, onCreated }) {
  const [form, setForm] = useState({ name: "", route_type: "delivery", planned_start_time: "", description: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = { ...form, planned_start_time: form.planned_start_time ? new Date(form.planned_start_time).toISOString() : null };
      const res = await client.post("/routes/routes/", payload);
      onCreated(res.data);
    } catch (err) {
      setError(apiError(err, "Could not create route"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/40 flex items-center justify-center z-50 p-4">
      <form onSubmit={submit} className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-lg font-semibold text-ink">New route</h2>
          <button type="button" onClick={onClose} className="text-ink-700/50 hover:text-ink"><X size={20} /></button>
        </div>
        <input required placeholder="Route name, e.g. Thika Road morning run" value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
        <div className="grid grid-cols-2 gap-3">
          <select value={form.route_type} onChange={(e) => setForm({ ...form, route_type: e.target.value })}
            className="border border-line rounded-lg px-3 py-2 text-sm">
            <option value="delivery">Delivery</option>
            <option value="pickup">Pickup</option>
            <option value="mixed">Mixed</option>
            <option value="transfer">Transfer</option>
          </select>
          <input type="datetime-local" value={form.planned_start_time}
            onChange={(e) => setForm({ ...form, planned_start_time: e.target.value })}
            className="border border-line rounded-lg px-3 py-2 text-sm" />
        </div>
        <textarea placeholder="Notes (optional)" rows={2} value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
          className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
        {error && <p className="text-sm text-rust">{error}</p>}
        <button disabled={busy} className="w-full bg-brand text-white rounded-lg py-2.5 text-sm font-medium hover:bg-brand-600 disabled:opacity-50">
          {busy ? "Creating…" : "Create route"}
        </button>
      </form>
    </div>
  );
}

function AddStopForm({ routeId, onAdded }) {
  const [form, setForm] = useState({ name: "", stop_type: "delivery", address: "", lat: null, lng: null, contact_phone: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    if (form.lat == null) return setError("Pick the stop's location from the suggestions or the map.");
    setBusy(true);
    setError("");
    try {
      await client.post(`/routes/routes/${routeId}/add_stop/`, {
        ...form,
        name: form.name || form.address.split(",")[0],
        lat: Number(form.lat).toFixed(6),
        lng: Number(form.lng).toFixed(6),
      });
      setForm({ name: "", stop_type: "delivery", address: "", lat: null, lng: null, contact_phone: "" });
      onAdded();
    } catch (err) {
      setError(apiError(err, "Could not add stop"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <LocationPicker label="Stop address" value={form.address}
        onChange={(address) => setForm((f) => ({ ...f, address }))}
        onCoordinatesChange={(c) => setForm((f) => ({ ...f, lat: c.lat, lng: c.lng }))} />
      <div className="grid grid-cols-3 gap-2">
        <input placeholder="Label (optional)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
          className="col-span-1 border border-line rounded-lg px-2 py-1.5 text-sm" />
        <select value={form.stop_type} onChange={(e) => setForm({ ...form, stop_type: e.target.value })}
          className="border border-line rounded-lg px-2 py-1.5 text-sm capitalize">
          {STOP_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input placeholder="Contact phone" value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
          className="border border-line rounded-lg px-2 py-1.5 text-sm" />
      </div>
      {error && <p className="text-xs text-rust">{error}</p>}
      <button disabled={busy} className="w-full border border-line rounded-lg py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50">
        {busy ? "Adding…" : "Add stop"}
      </button>
    </form>
  );
}

function RouteDetail({ routeId, onChanged }) {
  const { user } = useAuth();
  const editable = canDispatch(user);
  const [route, setRoute] = useState(null);
  const [drivers, setDrivers] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [shipments, setShipments] = useState([]);
  const [shipmentId, setShipmentId] = useState("");
  const [optimization, setOptimization] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    const res = await client.get(`/routes/routes/${routeId}/`);
    setRoute(res.data);
  }

  useEffect(() => {
    setRoute(null);
    setOptimization(null);
    load();
    if (!editable) return;
    client.get("/fleet/drivers/").then((r) => setDrivers(r.data.results ?? r.data)).catch(() => {});
    client.get("/fleet/vehicles/").then((r) => setVehicles(r.data.results ?? r.data)).catch(() => {});
    client.get("/orders/shipments/?exclude_delivered=true").then((r) => setShipments(r.data.results ?? r.data)).catch(() => {});
  }, [routeId]);

  async function act(fn, fallback) {
    setBusy(true);
    setError("");
    try {
      const res = await fn();
      if (res?.data?.stops) setRoute(res.data);
      else await load();
      onChanged();
      return res;
    } catch (err) {
      setError(apiError(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  const stops = useMemo(() => [...(route?.stops || [])].sort((a, b) => a.sequence_number - b.sequence_number), [route]);
  const points = stops.map((s) => [Number(s.lat), Number(s.lng)]);
  const pointsKey = JSON.stringify(points);

  // Draw the route along the truck road network; straight lines until (or unless) it arrives
  const [roadShape, setRoadShape] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setRoadShape(null);
    if (points.length > 1) fetchTruckRoute(points).then((shape) => !cancelled && setRoadShape(shape));
    return () => { cancelled = true; };
  }, [pointsKey]);

  if (!route) return <div className="p-8 text-sm text-ink-700/50">Loading route…</div>;

  const move = (index, delta) => {
    const ids = stops.map((s) => s.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + delta, 0, moved);
    act(() => client.post(`/routes/routes/${route.id}/reorder/`, { stop_ids: ids }), "Could not reorder");
  };

  const optimize = async (apply) => {
    const res = await act(() => client.post(`/routes/routes/${route.id}/optimize/`, { apply }), "Could not optimize");
    if (res) setOptimization(apply ? null : res.data);
  };

  const onRoute = new Set(stops.map((s) => s.shipment).filter(Boolean));
  const addable = shipments.filter((s) => !onRoute.has(s.id) && s.pickup_lat != null && s.dropoff_lat != null);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h2 className="font-display text-xl font-semibold text-ink">{route.name}</h2>
          <p className="text-sm text-ink-700/60">
            {stops.length} stops · {route.total_distance_km ?? 0} km · {minutes(route.estimated_duration_minutes)}
            {route.planned_start_time && <> · starts {new Date(route.planned_start_time).toLocaleString()}</>}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={route.status} />
          {["planned", "assigned"].includes(route.status) && (editable || roleOf(user) === "driver") && (
            <button onClick={() => act(() => client.post(`/routes/routes/${route.id}/start/`), "Could not start route")}
              disabled={busy} className="flex items-center gap-1 bg-teal text-white px-3 py-1.5 rounded-lg text-sm disabled:opacity-50">
              <Play size={14} /> Start
            </button>
          )}
          {route.status === "in_progress" && (editable || roleOf(user) === "driver") && (
            <button onClick={() => act(() => client.post(`/routes/routes/${route.id}/complete/`), "Could not complete route")}
              disabled={busy} className="flex items-center gap-1 bg-brand text-white px-3 py-1.5 rounded-lg text-sm disabled:opacity-50">
              <CheckCircle size={14} /> Complete
            </button>
          )}
        </div>
      </div>

      <div className="h-80 rounded-xl overflow-hidden border border-line">
        <MapContainer center={points[0] || [-1.286389, 36.817223]} zoom={11} className="h-full w-full">
          <TileLayer attribution='&copy; OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
          {points.length > 1 && (
            <Polyline
              positions={roadShape || points}
              pathOptions={roadShape
                ? { color: "#0B2A5B", weight: 4, opacity: 0.75 }
                : { color: "#0B2A5B", weight: 3, opacity: 0.5, dashArray: "6 8" }}
            />
          )}
          {stops.map((s, i) => (
            <Marker key={s.id} position={[Number(s.lat), Number(s.lng)]} icon={stopIcon(i + 1, s.stop_type)}>
              <Popup><strong>{i + 1}. {s.name}</strong><br />{s.address}</Popup>
            </Marker>
          ))}
          <FitBounds points={points} />
        </MapContainer>
      </div>
      {points.length > 1 && (
        <p className="text-xs text-ink-700/60 -mt-2">
          {roadShape
            ? "Route follows truck-legal roads (avoids the Nairobi Expressway)."
            : "Dashed line: straight-line view while road routing is loading or unavailable."}
        </p>
      )}

      {error && <p className="text-sm text-rust">{error}</p>}

      {optimization && (
        <div className="bg-teal-light border border-teal/30 rounded-xl p-4 text-sm flex items-center justify-between gap-4 flex-wrap">
          <div>
            {Number(optimization.distance_savings_km) > 0 ? (
              <>Reordering saves <strong>{optimization.distance_savings_km} km</strong> ({optimization.distance_savings_percent}%),
                about {optimization.duration_savings_minutes} min: {optimization.original_distance_km} → {optimization.optimized_distance_km} km.</>
            ) : <>This order is already the shortest the optimizer can find.</>}
          </div>
          {Number(optimization.distance_savings_km) > 0 && (
            <button onClick={() => optimize(true)} disabled={busy}
              className="bg-teal text-white px-3 py-1.5 rounded-lg text-sm font-medium disabled:opacity-50">Apply new order</button>
          )}
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-4">
        <div className="bg-white border border-line rounded-xl">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <h3 className="font-medium text-ink text-sm">Stops</h3>
            {editable && stops.length >= 3 && route.status !== "completed" && (
              <button onClick={() => optimize(false)} disabled={busy}
                className="flex items-center gap-1 text-sm text-teal hover:underline disabled:opacity-50">
                <Sparkles size={14} /> Optimize order
              </button>
            )}
          </div>
          {stops.length === 0 ? (
            <p className="p-4 text-sm text-ink-700/50">No stops yet. The first stop is treated as the start point (e.g. your depot).</p>
          ) : (
            <ol className="divide-y divide-line">
              {stops.map((s, i) => (
                <li key={s.id} className="px-4 py-3 flex items-start gap-3 text-sm">
                  <span className="w-6 h-6 rounded-full text-white text-xs font-semibold flex items-center justify-center shrink-0"
                    style={{ background: STOP_COLORS[s.stop_type] || "#334155" }}>{i + 1}</span>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-ink truncate">{s.name}</div>
                    <div className="text-ink-700/60 truncate">{s.address}</div>
                    <div className="text-xs text-ink-700/50 capitalize">
                      {s.stop_type}{s.shipment_code && <> · {s.shipment_code}</>}
                      {s.distance_from_previous_km != null && <> · {s.distance_from_previous_km} km, ~{s.estimated_travel_time_minutes} min from previous</>}
                    </div>
                  </div>
                  {editable && route.status !== "completed" && (
                    <div className="flex items-center gap-1 text-ink-700/50">
                      <button disabled={busy || i === 0} onClick={() => move(i, -1)} className="hover:text-ink disabled:opacity-30" title="Move up"><ArrowUp size={14} /></button>
                      <button disabled={busy || i === stops.length - 1} onClick={() => move(i, 1)} className="hover:text-ink disabled:opacity-30" title="Move down"><ArrowDown size={14} /></button>
                      <button disabled={busy}
                        onClick={() => act(() => client.post(`/routes/routes/${route.id}/remove_stop/`, { stop_id: s.id }), "Could not remove stop")}
                        className="hover:text-rust" title="Remove"><Trash2 size={14} /></button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
        </div>

        {editable && route.status !== "completed" && (
          <div className="space-y-4">
            <div className="bg-white border border-line rounded-xl p-4 space-y-3">
              <h3 className="font-medium text-ink text-sm">Driver & vehicle</h3>
              <div className="grid grid-cols-2 gap-2">
                <select value={route.driver || ""} disabled={busy}
                  onChange={(e) => e.target.value && act(() => client.post(`/routes/routes/${route.id}/assign/`, { driver_id: e.target.value }), "Could not assign driver")}
                  className="border border-line rounded-lg px-2 py-1.5 text-sm">
                  <option value="">Driver…</option>
                  {drivers.map((d) => <option key={d.id} value={d.id}>{[d.user_first_name, d.user_last_name].filter(Boolean).join(" ") || d.user_username || d.license_number}</option>)}
                </select>
                <select value={route.vehicle || ""} disabled={busy}
                  onChange={(e) => e.target.value && act(() => client.post(`/routes/routes/${route.id}/assign/`, { vehicle_id: e.target.value }), "Could not assign vehicle")}
                  className="border border-line rounded-lg px-2 py-1.5 text-sm">
                  <option value="">Vehicle…</option>
                  {vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate_number}{v.capacity_kg ? ` · ${Number(v.capacity_kg)} kg` : ""}</option>)}
                </select>
              </div>
            </div>

            <div className="bg-white border border-line rounded-xl p-4 space-y-2">
              <h3 className="font-medium text-ink text-sm flex items-center gap-2"><Package size={14} /> Add a shipment</h3>
              <p className="text-xs text-ink-700/50">Adds its pickup and delivery as two stops.</p>
              <div className="flex gap-2">
                <select value={shipmentId} onChange={(e) => setShipmentId(e.target.value)}
                  className="flex-1 border border-line rounded-lg px-2 py-1.5 text-sm min-w-0">
                  <option value="">{addable.length ? "Choose a shipment…" : "No shipments with map locations"}</option>
                  {addable.map((s) => <option key={s.id} value={s.id}>{s.tracking_code} · {s.pickup_address} → {s.dropoff_address}</option>)}
                </select>
                <button disabled={!shipmentId || busy}
                  onClick={() => act(() => client.post(`/routes/routes/${route.id}/add_shipment/`, { shipment_id: shipmentId }), "Could not add shipment").then(() => setShipmentId(""))}
                  className="bg-brand text-white px-3 rounded-lg text-sm disabled:opacity-50">Add</button>
              </div>
            </div>

            <div className="bg-white border border-line rounded-xl p-4 space-y-2">
              <h3 className="font-medium text-ink text-sm">Add a stop</h3>
              <AddStopForm routeId={route.id} onAdded={() => { load(); onChanged(); }} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function RoutesPage() {
  const { user } = useAuth();
  const [routes, setRoutes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");

  function load() {
    const q = statusFilter ? `?status=${statusFilter}` : "";
    client.get(`/routes/routes/${q}`)
      .then((res) => {
        const rows = res.data.results ?? res.data;
        setRoutes(rows);
        setSelectedId((id) => id ?? rows[0]?.id ?? null);
      })
      .catch(() => setRoutes([]))
      .finally(() => setLoading(false));
  }

  useEffect(load, [statusFilter]);

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
        <div>
          <h1 className="font-display text-2xl font-semibold text-ink mb-1">Route Planner</h1>
          <p className="text-sm text-ink-700/60">Plan multi-stop runs, then let the optimizer find a shorter order.</p>
        </div>
        <div className="flex items-center gap-2">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="border border-line rounded-lg px-3 py-2 text-sm">
            <option value="">All statuses</option>
            {["planned", "assigned", "in_progress", "completed", "cancelled"].map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
          </select>
          {canDispatch(user) && (
            <button onClick={() => setShowNew(true)}
              className="flex items-center gap-2 bg-brand text-white rounded-lg px-4 py-2.5 text-sm font-medium hover:bg-brand-600">
              <Plus size={16} /> New route
            </button>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-[300px_1fr] gap-6 items-start">
        <div className="bg-white border border-line rounded-xl overflow-hidden">
          {loading ? (
            <p className="p-5 text-sm text-ink-700/50">Loading…</p>
          ) : routes.length === 0 ? (
            <div className="p-6 text-center text-sm text-ink-700/50">
              <Waypoints className="mx-auto mb-2 text-ink-700/30" />
              No routes yet.
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {routes.map((r) => (
                <li key={r.id}>
                  <button onClick={() => setSelectedId(r.id)}
                    className={`w-full text-left px-4 py-3 hover:bg-gray-50 ${selectedId === r.id ? "bg-gray-50 border-l-4 border-ink" : "border-l-4 border-transparent"}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink text-sm truncate">{r.name}</span>
                      <StatusBadge status={r.status} />
                    </div>
                    <div className="text-xs text-ink-700/60 mt-1">
                      {r.stop_count} stops · {r.total_distance_km ?? 0} km · {minutes(r.estimated_duration_minutes)}
                    </div>
                    <div className="text-xs text-ink-700/50">{r.driver_name || "No driver"}{r.vehicle_plate && ` · ${r.vehicle_plate}`}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bg-white border border-line rounded-xl p-5 min-h-[300px]">
          {selectedId ? <RouteDetail key={selectedId} routeId={selectedId} onChanged={load} />
            : <p className="text-sm text-ink-700/50">Select or create a route.</p>}
        </div>
      </div>

      {showNew && (
        <NewRouteModal onClose={() => setShowNew(false)}
          onCreated={(r) => { setShowNew(false); setSelectedId(r.id); load(); }} />
      )}
    </div>
  );
}
