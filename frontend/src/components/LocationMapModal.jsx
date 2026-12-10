import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import { MapContainer, TileLayer, Circle, CircleMarker, Tooltip } from "react-leaflet";
import { X, ExternalLink, Copy, Check, MapPin } from "lucide-react";
import { formatAccuracy, ROUGH_ACCURACY_M } from "../utils/role";

// Small clickable "where" label for any record that carries lat/lng.
export function LocationLink({ lat, lng, address, onClick, className = "" }) {
  if (lat == null || lng == null) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 hover:underline ${className}`}
      title="Show on map"
    >
      <MapPin size={12} />
      {address && address !== "Driver reported location" ? address : `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`}
      <span className="text-gray-400">· View on map</span>
    </button>
  );
}

// Pop-up map that pins a single reported location (used for SOS and other driver alerts).
export default function LocationMapModal({ location, onClose }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!location) return null;
  const lat = Number(location.lat);
  const lng = Number(location.lng);
  const coords = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  const isSos = location.alert_type === "sos";
  const accuracy = location.accuracy_m;
  const rough = accuracy != null && accuracy > ROUGH_ACCURACY_M;
  // Position taken well before the alert: the phone had no fix and the last known one was used
  const positionAt = location.location_at && location.reported_at &&
    new Date(location.reported_at) - new Date(location.location_at) > 60000 ? new Date(location.location_at) : null;
  const zoom = !accuracy || accuracy < 150 ? 15 : accuracy < 600 ? 14 : accuracy < 2500 ? 12 : 10;
  const googleUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

  async function copyCoords() {
    try {
      await navigator.clipboard.writeText(coords);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[2000] bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className={`px-5 py-4 flex items-start justify-between ${isSos ? "bg-red-600 text-white" : "border-b"}`}>
          <div>
            <h3 className="font-semibold">{location.title || (isSos ? "SOS location" : "Reported location")}</h3>
            <p className={`text-sm mt-0.5 ${isSos ? "text-red-100" : "text-gray-500"}`}>
              {[location.driver_name, location.vehicle_plate].filter(Boolean).join(" · ")}
              {location.reported_at && ` · ${new Date(location.reported_at).toLocaleString()}`}
            </p>
          </div>
          <button onClick={onClose} className={isSos ? "text-white/80 hover:text-white" : "text-gray-400 hover:text-gray-600"}>
            <X size={20} />
          </button>
        </div>

        <div className="h-[380px]">
          <MapContainer center={[lat, lng]} zoom={zoom} className="h-full w-full">
            <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
            {accuracy ? (
              // the driver is somewhere inside this circle
              <Circle center={[lat, lng]} radius={accuracy} pathOptions={{ color: "#dc2626", weight: 1, fillOpacity: 0.12 }} />
            ) : (
              <CircleMarker center={[lat, lng]} radius={22} pathOptions={{ color: "#dc2626", weight: 1, fillOpacity: 0.15 }} />
            )}
            <CircleMarker center={[lat, lng]} radius={9} pathOptions={{ color: "#fff", weight: 3, fillColor: "#dc2626", fillOpacity: 1 }}>
              <Tooltip direction="top" offset={[0, -10]} permanent>
                {location.driver_name || "Driver"}
              </Tooltip>
            </CircleMarker>
          </MapContainer>
        </div>

        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3 border-t">
          <div className="text-sm">
            {location.address && location.address !== "Driver reported location" && (
              <div className="text-gray-900">{location.address}</div>
            )}
            <div className="font-mono text-gray-600">{coords}</div>
            {accuracy != null && (
              <div className={`text-xs mt-0.5 ${rough ? "text-amber-700 font-medium" : "text-gray-500"}`}>
                {rough ? `Approximate: ${formatAccuracy(accuracy)} (network estimate, not GPS)` : `Accurate ${formatAccuracy(accuracy)}`}
              </div>
            )}
            {positionAt && (
              <div className="text-xs mt-0.5 text-amber-700 font-medium">Last known position, from {positionAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</div>
            )}
          </div>
          <div className="flex gap-2">
            <button onClick={copyCoords} className="flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm text-gray-700 hover:bg-gray-50">
              {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? "Copied" : "Copy"}
            </button>
            <a href={googleUrl} target="_blank" rel="noopener noreferrer"
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-brand text-white text-sm hover:bg-brand/90">
              <ExternalLink size={14} /> Open in Google Maps
            </a>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
