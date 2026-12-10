import { useEffect, useState } from "react";
import { Play, CheckCircle, X, Phone, Ban, PackageCheck, Circle } from "lucide-react";
import client from "../api/client";
import StatusBadge from "../components/StatusBadge";
import ManifestTag from "../components/ManifestTag";
import ProofOfDeliveryModal from "../components/ProofOfDeliveryModal";
import { useAuth } from "../context/AuthContext";
import { apiError, canDispatch, currentPosition, roleOf } from "../utils/role";

const STATUS_OPTIONS = ["planned", "dispatched", "in_progress", "completed", "cancelled"];

function formatWhen(value, fallback) {
  return value ? new Date(value).toLocaleString() : fallback;
}

function timeUntil(value) {
  const diffMs = new Date(value) - new Date();
  if (diffMs < 0) return "Due now";
  const hrs = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  if (hrs > 24) return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function StopRow({ stop, index, canComplete, busy, onComplete }) {
  const isPickup = stop.stop_type === "pickup";
  const address = isPickup ? stop.pickup_address : stop.dropoff_address;
  const phone = isPickup ? stop.pickup_contact_phone : stop.dropoff_contact_phone;
  const done = Boolean(stop.completed_at);

  return (
    <div className="flex gap-3 items-start">
      <div className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium shrink-0 ${done ? "bg-teal text-white" : "bg-teal-light text-teal"}`}>
        {done ? <CheckCircle size={16} /> : index + 1}
      </div>
      <div className="flex-1 text-sm min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-ink">{isPickup ? "Pickup" : "Dropoff"}</span>
          <span className="text-xs text-ink-700/50">{stop.shipment_tracking_code}</span>
        </div>
        <div className="text-ink-700/70">{address}</div>
        {stop.cargo_description && <div className="text-xs text-ink-700/50 mt-0.5">{stop.cargo_description}</div>}
        {phone && (
          <a href={`tel:${phone}`} className="inline-flex items-center gap-1 text-xs text-teal mt-1">
            <Phone size={12} /> {phone}
          </a>
        )}
        {done ? (
          <div className="text-xs text-ink-700/50 mt-1">
            Done {new Date(stop.completed_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            {!isPickup && stop.shipment_status === "failed" && <span className="text-rust"> · delivery failed</span>}
            {!isPickup && stop.recipient_name && <> · received by {stop.recipient_name}</>}
          </div>
        ) : canComplete && (
          <button onClick={() => onComplete(stop)} disabled={busy}
            className="mt-2 inline-flex items-center gap-1.5 bg-brand text-white rounded-lg px-3 py-1.5 text-xs font-medium hover:bg-brand-600 disabled:opacity-50">
            {isPickup ? <><PackageCheck size={14} /> Confirm pickup</> : <><CheckCircle size={14} /> Deliver</>}
          </button>
        )}
      </div>
    </div>
  );
}

function TripDrawer({ trip: initialTrip, onClose, onChanged }) {
  const { user } = useAuth();
  const [trip, setTrip] = useState(initialTrip);
  const [busy, setBusy] = useState(false);
  const [podStop, setPodStop] = useState(null);
  const [error, setError] = useState("");

  const isMyTrip = roleOf(user) === "driver" && trip.status === "in_progress";
  const stops = [...(trip.stops || [])].sort((a, b) => a.sequence - b.sequence);

  function updated(data) {
    setTrip(data);
    onChanged();
  }

  async function completeStop(stop) {
    setError("");
    if (stop.stop_type === "dropoff") return setPodStop(stop);
    setBusy(true);
    try {
      const pos = await currentPosition();
      const res = await client.post(`/dispatch/trips/${trip.id}/stops/${stop.id}/complete/`, pos);
      updated(res.data);
    } catch (err) {
      setError(apiError(err, "Could not confirm pickup"));
    } finally {
      setBusy(false);
    }
  }

  async function cancelTrip() {
    const reason = window.prompt("Why is this trip being cancelled? Undelivered shipments go back to the pending queue.");
    if (reason === null) return;
    setBusy(true);
    try {
      const res = await client.post(`/dispatch/trips/${trip.id}/cancel/`, { reason });
      updated(res.data);
    } catch (err) {
      setError(apiError(err, "Could not cancel trip"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/40 flex justify-end z-50">
      <div className="bg-white w-full max-w-md h-full overflow-y-auto shadow-2xl">
        <div className="px-6 py-4 border-b border-line flex items-center justify-between sticky top-0 bg-white z-10">
          <ManifestTag>{trip.reference}</ManifestTag>
          <button onClick={onClose} className="text-ink-700/50 hover:text-ink"><X size={20} /></button>
        </div>
        <div className="p-6 space-y-6">
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-medium text-ink">Trip details</h3>
              <StatusBadge status={trip.status} />
            </div>
            <dl className="text-sm space-y-2">
              {[
                ["Driver", trip.driver_name || "Not assigned"],
                ["Vehicle", trip.vehicle_plate || "Not assigned"],
                ["Scheduled start", formatWhen(trip.scheduled_start, "Not set")],
                ...(trip.status === "planned" && trip.scheduled_start ? [["Starts in", timeUntil(trip.scheduled_start)]] : []),
                ["Actual start", formatWhen(trip.actual_start, "Not started")],
                ["Actual end", formatWhen(trip.actual_end, "Not completed")],
                ["Progress", `${trip.stops_completed ?? 0} of ${trip.stops_total ?? stops.length} stops`],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-4">
                  <dt className="text-ink-700/60">{label}</dt>
                  <dd className="text-right">{value}</dd>
                </div>
              ))}
              {trip.notes && (
                <div>
                  <dt className="text-ink-700/60">Notes</dt>
                  <dd className="whitespace-pre-line text-ink-700 mt-1">{trip.notes}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="border-t border-line pt-4">
            <h3 className="font-medium text-ink mb-3">Stops</h3>
            {roleOf(user) === "driver" && trip.status === "planned" && (
              <p className="text-xs text-ink-700/60 mb-3">Start the trip to check off stops.</p>
            )}
            {stops.length === 0 ? (
              <div className="text-sm text-ink-700/50">No stops recorded</div>
            ) : (
              <div className="space-y-4">
                {stops.map((stop, index) => (
                  <StopRow key={stop.id} stop={stop} index={index} busy={busy}
                    canComplete={isMyTrip} onComplete={completeStop} />
                ))}
              </div>
            )}
          </div>

          {error && <p className="text-sm text-rust">{error}</p>}

          {canDispatch(user) && ["planned", "dispatched", "in_progress"].includes(trip.status) && (
            <div className="border-t border-line pt-4">
              <button onClick={cancelTrip} disabled={busy}
                className="w-full flex items-center justify-center gap-2 border border-rust text-rust rounded-lg py-2 text-sm font-medium hover:bg-rust-light disabled:opacity-50">
                <Ban size={16} /> Cancel trip
              </button>
            </div>
          )}
        </div>
      </div>

      {podStop && (
        <ProofOfDeliveryModal trip={trip} stop={podStop} onClose={() => setPodStop(null)}
          onDone={(data) => { setPodStop(null); updated(data); }} />
      )}
    </div>
  );
}

export default function Trips() {
  const { user } = useAuth();
  const role = roleOf(user);
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedTrip, setSelectedTrip] = useState(null);

  useEffect(() => {
    loadTrips();
  }, [statusFilter, user]);

  function loadTrips() {
    setLoading(true);
    const q = statusFilter ? `?status=${statusFilter}` : "";
    client.get(`/dispatch/trips/${q}`)
      .then((res) => setTrips(res.data.results ?? res.data))
      .catch(() => setTrips([]))
      .finally(() => setLoading(false));
  }

  async function runAction(trip, verb) {
    setActionLoading(trip.id);
    try {
      const res = await client.post(`/dispatch/trips/${trip.id}/${verb}/`);
      loadTrips();
      if (verb === "start") setSelectedTrip(res.data);
    } catch (error) {
      alert(apiError(error, `Failed to ${verb} trip`));
    } finally {
      setActionLoading(null);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-4 flex-wrap">
        <div>
          <h1 className="font-display text-2xl font-semibold text-ink mb-1">Trips</h1>
          <p className="text-sm text-ink-700/60">
            {role === "manager"
              ? "Trips currently on the road."
              : "Vehicle + driver runs, each covering one or more shipments."}
          </p>
        </div>
        {role !== "manager" && (
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="border border-line rounded-lg px-3 py-2 text-sm">
            <option value="">All statuses</option>
            {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
          </select>
        )}
      </div>

      <div className="bg-white border border-line rounded-xl overflow-x-auto">
        {loading ? (
          <div className="px-5 py-8 text-center text-sm text-ink-700/50">Loading…</div>
        ) : trips.length === 0 ? (
          <div className="px-5 py-8 text-center text-sm text-ink-700/50">
            No trips yet. Trips are created once shipments are assigned to a vehicle and driver.
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-ink-700/50">
                <th className="px-5 py-3 font-medium">Reference</th>
                <th className="px-5 py-3 font-medium">Vehicle</th>
                <th className="px-5 py-3 font-medium">Driver</th>
                <th className="px-5 py-3 font-medium">Scheduled</th>
                <th className="px-5 py-3 font-medium">Progress</th>
                <th className="px-5 py-3 font-medium">Status</th>
                {role === "driver" && <th className="px-5 py-3 font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {trips.map((t) => (
                <tr key={t.id} className="border-b border-line last:border-0 hover:bg-gray-50 cursor-pointer"
                  onClick={() => setSelectedTrip(t)}>
                  <td className="px-5 py-3"><ManifestTag>{t.reference}</ManifestTag></td>
                  <td className="px-5 py-3 text-ink-700">{t.vehicle_plate || "Not assigned"}</td>
                  <td className="px-5 py-3 text-ink-700">{t.driver_name}</td>
                  <td className="px-5 py-3 text-ink-700 whitespace-nowrap">
                    {t.scheduled_start
                      ? new Date(t.scheduled_start).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
                      : "Not set"}
                  </td>
                  <td className="px-5 py-3 text-ink-700">
                    <span className="inline-flex items-center gap-1">
                      {Array.from({ length: t.stops_total ?? 0 }).map((_, i) => (
                        <Circle key={i} size={8}
                          className={i < (t.stops_completed ?? 0) ? "fill-teal text-teal" : "text-line"} />
                      ))}
                    </span>
                  </td>
                  <td className="px-5 py-3"><StatusBadge status={t.status} /></td>
                  {role === "driver" && (
                    <td className="px-5 py-3" onClick={(e) => e.stopPropagation()}>
                      {["planned", "dispatched"].includes(t.status) && (
                        <button onClick={() => runAction(t, "start")} disabled={actionLoading === t.id}
                          className="flex items-center gap-1 bg-teal text-white px-3 py-1 rounded text-sm hover:opacity-90 disabled:opacity-50">
                          <Play size={14} /> {actionLoading === t.id ? "Starting…" : "Start"}
                        </button>
                      )}
                      {t.status === "in_progress" && (
                        <div className="flex gap-2">
                          <button onClick={() => setSelectedTrip(t)}
                            className="flex items-center gap-1 bg-brand text-white px-3 py-1 rounded text-sm hover:bg-brand-600">
                            Stops
                          </button>
                          <button
                            onClick={() => window.confirm("Finish the trip? Shipments still on board will be marked delivered.") && runAction(t, "finish")}
                            disabled={actionLoading === t.id}
                            className="flex items-center gap-1 border border-line px-3 py-1 rounded text-sm hover:bg-gray-50 disabled:opacity-50">
                            <CheckCircle size={14} /> {actionLoading === t.id ? "Finishing…" : "Finish"}
                          </button>
                        </div>
                      )}
                      {t.status === "completed" && <span className="text-sm text-gray-500">Completed</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selectedTrip && (
        <TripDrawer key={selectedTrip.id + selectedTrip.status} trip={selectedTrip}
          onClose={() => setSelectedTrip(null)} onChanged={loadTrips} />
      )}
    </div>
  );
}
