import { useState } from "react";
import { Siren, X, Bell } from "lucide-react";
import { useLiveEvent } from "../realtime/socket";
import { useAuth } from "../context/AuthContext";
import { isStaff } from "../utils/role";
import LocationMapModal from "./LocationMapModal";

const TOAST_MS = 6000;

// Two short high beeps, so an SOS is noticed even when nobody is looking at the screen.
function alarm() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.35].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + offset);
      gain.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + offset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + offset + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + offset);
      osc.stop(ctx.currentTime + offset + 0.3);
    });
    setTimeout(() => ctx.close(), 1500);
  } catch {
    /* audio blocked until the user has interacted with the page */
  }
}

/** Live pop-ups on every signed-in page: SOS banners for staff, toasts for notifications. */
export default function LiveAlerts() {
  const { user } = useAuth();
  const staff = isStaff(user);
  const [sosList, setSosList] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [mapLocation, setMapLocation] = useState(null);

  useLiveEvent("alert", (alert) => {
    if (alert.alert_type !== "sos") return;
    if (alert.status !== "active") {
      setSosList((list) => list.filter((a) => a.id !== alert.id)); // acknowledged elsewhere
      return;
    }
    setSosList((list) => (list.some((a) => a.id === alert.id) ? list : [alert, ...list]));
    alarm();
  });

  useLiveEvent("notification", (note) => {
    // Staff already get the SOS banner for driver alerts; don't show the same thing twice
    if (staff && note.related_object_type === "GPSAlert" && /SOS/i.test(note.title)) return;
    setToasts((list) => [...list.slice(-2), note]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== note.id)), TOAST_MS);
  });

  if (!sosList.length && !toasts.length && !mapLocation) return null;

  return (
    <>
      <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[1500] w-full max-w-xl space-y-2 px-4">
        {sosList.map((sos) => (
          <div key={sos.id} className="bg-red-600 text-white rounded-xl shadow-2xl p-4 flex items-start gap-3">
            <Siren className="shrink-0 mt-0.5 animate-pulse" />
            <div className="flex-1">
              <div className="font-semibold">{sos.title}</div>
              <div className="text-sm text-red-100">
                {[sos.vehicle_plate, new Date(sos.created_at).toLocaleTimeString()].filter(Boolean).join(" · ")}
              </div>
              <div className="text-sm mt-1">{sos.description}</div>
              {sos.lat != null && (
                <button
                  onClick={() => setMapLocation({ ...sos, reported_at: sos.created_at })}
                  className="mt-2 bg-white text-red-700 font-medium text-sm px-3 py-1.5 rounded-lg hover:bg-red-50"
                >
                  Show where they are
                </button>
              )}
            </div>
            <button onClick={() => setSosList((list) => list.filter((a) => a.id !== sos.id))} className="text-white/80 hover:text-white" title="Dismiss">
              <X size={18} />
            </button>
          </div>
        ))}
      </div>

      <div className="fixed bottom-4 right-4 z-[1500] space-y-2 w-80">
        {toasts.map((note) => (
          <div key={note.id} className="bg-white border border-gray-200 rounded-lg shadow-xl p-3 flex gap-3">
            <Bell size={16} className="text-[#1e3a8a] mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-gray-900 truncate">{note.title}</div>
              <div className="text-xs text-gray-600 line-clamp-2">{note.message}</div>
            </div>
            <button onClick={() => setToasts((list) => list.filter((t) => t.id !== note.id))} className="text-gray-400 hover:text-gray-600">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>

      <LocationMapModal location={mapLocation} onClose={() => setMapLocation(null)} />
    </>
  );
}
