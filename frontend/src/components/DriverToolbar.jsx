import { useEffect, useState } from "react";
import { MapPin, Siren, Radio, Gauge } from "lucide-react";
import client from "../api/client";
import { apiError, currentPosition, formatAccuracy, locationErrorMessage, ROUGH_ACCURACY_M } from "../utils/role";
import { ROUGH_HINT, useLocationSharing } from "../native/useLocationSharing";

function sentMessage(accuracy) {
  if (accuracy == null) return "Location sent.";
  if (accuracy > ROUGH_ACCURACY_M) return `Location sent, but only approximately (${formatAccuracy(accuracy)}). ${ROUGH_HINT}`;
  return `Location sent (${formatAccuracy(accuracy)}).`;
}

// Driver controls: one-off location report (with optional odometer), live location
// sharing (every ~15 s while moving, 2 min while parked), and the SOS button.
export default function DriverToolbar({ onReported }) {
  const { sharing, setSharing, lastShared, notice } = useLocationSharing();
  const [busy, setBusy] = useState(false);
  const [odometer, setOdometer] = useState("");
  const [showOdo, setShowOdo] = useState(false);
  const [sos, setSos] = useState("idle"); // idle | confirm | sending | sent
  const [message, setMessage] = useState("");

  async function report(extra = {}, quiet = false) {
    const pos = await currentPosition();
    if (!pos.lat) {
      if (!quiet) setMessage(locationErrorMessage(pos.error));
      return false;
    }
    try {
      await client.post("/tracking/location-pings/report_location/", { ...pos, ...extra, address: "Driver reported location" });
      if (!quiet) setMessage(sentMessage(pos.accuracy_m));
      onReported?.();
      return true;
    } catch (err) {
      if (!quiet) setMessage(apiError(err, "Failed to report location"));
      return false;
    }
  }

  // live-sharing problems (permission, rough position) show in the same message line
  useEffect(() => {
    if (notice) setMessage(notice);
  }, [notice]);

  async function manualReport(e) {
    e?.preventDefault();
    setBusy(true);
    setMessage("");
    const extra = odometer ? { odometer_km: odometer } : {};
    if (await report(extra)) {
      setOdometer("");
      setShowOdo(false);
    }
    setBusy(false);
  }

  async function sendSos() {
    setSos("sending");
    const pos = await currentPosition(5000);
    try {
      await client.post("/tracking/alerts/sos/", pos);
      setSos("sent");
      setMessage(pos.lat
        ? "SOS sent with your location. Dispatch has been alerted and will contact you."
        : "SOS sent, but your phone couldn't get a GPS fix. Dispatch has been alerted: tell them where you are when they call.");
    } catch (err) {
      setSos("idle");
      setMessage(apiError(err, "SOS failed to send. Call dispatch directly."));
    }
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex items-center gap-2 flex-wrap justify-end">
        <button
          onClick={() => setSharing((v) => !v)}
          title={lastShared ? `Last shared ${lastShared.toLocaleTimeString()}` : undefined}
          className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border ${sharing ? "bg-teal-light border-teal text-teal" : "border-line text-ink-700 hover:bg-gray-50"}`}>
          <Radio size={16} className={sharing ? "animate-pulse" : ""} />
          {sharing ? "Sharing location" : "Share location"}
        </button>

        <button onClick={() => (showOdo ? manualReport() : setShowOdo(true))} disabled={busy}
          className="flex items-center gap-2 bg-brand text-white px-3 py-2 rounded-lg text-sm font-medium hover:bg-brand-600 disabled:opacity-50">
          <MapPin size={16} /> {busy ? "Sending…" : showOdo ? "Send" : "Report location"}
        </button>

        {sos === "confirm" ? (
          <div className="flex items-center gap-1">
            <button onClick={sendSos} className="bg-rust text-white px-3 py-2 rounded-lg text-sm font-bold">
              Confirm SOS
            </button>
            <button onClick={() => setSos("idle")} className="px-2 py-2 text-sm text-ink-700">Cancel</button>
          </div>
        ) : (
          <button onClick={() => setSos("confirm")} disabled={sos === "sending"}
            className="flex items-center gap-2 bg-rust text-white px-3 py-2 rounded-lg text-sm font-bold hover:opacity-90 disabled:opacity-50">
            <Siren size={16} /> {sos === "sending" ? "Sending…" : sos === "sent" ? "SOS sent" : "SOS"}
          </button>
        )}
      </div>

      {showOdo && (
        <form onSubmit={manualReport} className="flex items-center gap-2 text-sm">
          <Gauge size={16} className="text-ink-700/60" />
          <input type="number" min="0" step="0.1" value={odometer} onChange={(e) => setOdometer(e.target.value)}
            placeholder="Odometer km (optional)" className="border border-line rounded-lg px-2 py-1 w-48" />
          <button type="button" onClick={() => setShowOdo(false)} className="text-ink-700/60">Cancel</button>
        </form>
      )}
      {message && <p className="text-xs text-ink-700/70 max-w-sm text-right">{message}</p>}
    </div>
  );
}
