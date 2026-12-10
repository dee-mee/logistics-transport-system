import { useEffect, useState } from "react";
import { Zap, Star, Clock, AlertTriangle } from "lucide-react";
import client from "../api/client";
import { formatDuration } from "../utils/role";

/** Best drivers for a shipment right now, nearest by road first. One click picks driver + truck. */
export default function DriverSuggestions({ shipmentId, onPick, selectedDriverId }) {
  const [data, setData] = useState(null);
  const [showUnavailable, setShowUnavailable] = useState(false);

  useEffect(() => {
    setData(null);
    client.get(`/orders/shipments/${shipmentId}/suggest_drivers/`).then((r) => setData(r.data)).catch(() => setData({ candidates: [], unavailable: [] }));
  }, [shipmentId]);

  if (!data) return <p className="text-xs text-gray-500">Finding the nearest available drivers…</p>;

  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold text-gray-600 flex items-center gap-1"><Zap size={13} className="text-amber-500" /> Suggested</div>
      {data.candidates.length === 0 && <p className="text-xs text-gray-500">No driver can take this load right now.</p>}
      {data.candidates.slice(0, 4).map((c, i) => (
        <button
          type="button"
          key={c.driver_id}
          onClick={() => onPick(c)}
          className={`w-full text-left rounded-lg border px-3 py-2 text-sm hover:border-[#1e3a8a] ${selectedDriverId === c.driver_id ? "border-[#1e3a8a] bg-blue-50" : "border-gray-200"}`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-gray-900">
              {i === 0 && <span className="text-[10px] uppercase tracking-wide bg-amber-100 text-amber-800 rounded px-1.5 py-0.5 mr-1.5">Best</span>}
              {c.driver_name}
            </span>
            {c.rating && (
              <span className="flex items-center gap-0.5 text-xs text-gray-600"><Star size={12} className="fill-amber-400 text-amber-400" /> {c.rating}</span>
            )}
          </div>
          <div className="text-xs text-gray-500 mt-0.5 flex flex-wrap gap-x-3">
            <span>{c.vehicle_plate} · {Math.round(c.capacity_kg).toLocaleString()} kg</span>
            {c.eta_minutes != null ? (
              <span className="flex items-center gap-1 text-gray-700"><Clock size={11} /> {formatDuration(c.eta_minutes)} to pickup ({c.distance_km} km)</span>
            ) : (
              <span>position unknown</span>
            )}
            {c.position_stale && c.last_seen && <span className="text-amber-700">last seen {new Date(c.last_seen).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>}
          </div>
        </button>
      ))}
      {data.unavailable.length > 0 && (
        <div className="text-xs">
          <button type="button" onClick={() => setShowUnavailable((v) => !v)} className="text-gray-500 hover:text-gray-700 flex items-center gap-1">
            <AlertTriangle size={12} /> {data.unavailable.length} unavailable {showUnavailable ? "▲" : "▼"}
          </button>
          {showUnavailable && (
            <ul className="mt-1 space-y-0.5 text-gray-500">
              {data.unavailable.map((u) => <li key={u.driver_id}><span className="text-gray-700">{u.driver_name}</span>: {u.reasons.join("; ")}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
