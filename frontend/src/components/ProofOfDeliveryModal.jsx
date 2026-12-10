import { useState } from "react";
import { X, Camera, AlertTriangle, CheckCircle } from "lucide-react";
import client from "../api/client";
import SignaturePad from "./SignaturePad";
import { apiError, currentPosition } from "../utils/role";

// Driver closes a dropoff stop: either delivered (recipient + signature/photo) or failed (reason).
export default function ProofOfDeliveryModal({ trip, stop, onClose, onDone }) {
  const [failed, setFailed] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [signature, setSignature] = useState("");
  const [photo, setPhoto] = useState(null);
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!failed && !recipient.trim()) return setError("Enter who received the shipment.");
    if (failed && !reason.trim()) return setError("Say why the delivery failed.");

    setBusy(true);
    try {
      const pos = await currentPosition();
      const form = new FormData();
      if (pos.lat) {
        form.append("lat", pos.lat);
        form.append("lng", pos.lng);
      }
      form.append("notes", notes);
      if (failed) {
        form.append("failed", "true");
        form.append("failure_reason", reason.trim());
      } else {
        form.append("recipient_name", recipient.trim());
        if (signature) form.append("signature", signature);
        if (photo) form.append("photo", photo);
      }
      const res = await client.post(`/dispatch/trips/${trip.id}/stops/${stop.id}/complete/`, form);
      onDone(res.data);
    } catch (err) {
      setError(apiError(err, "Could not complete this stop"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-ink/50 flex items-end sm:items-center justify-center z-[60] p-0 sm:p-4">
      <form onSubmit={submit} className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[95vh] overflow-y-auto">
        <div className="px-5 py-4 border-b border-line flex items-center justify-between sticky top-0 bg-white">
          <div>
            <h2 className="font-display text-lg font-semibold text-ink">Complete delivery</h2>
            <p className="text-xs text-ink-700/60">{stop.shipment_tracking_code} · {stop.dropoff_address}</p>
          </div>
          <button type="button" onClick={onClose} className="text-ink-700/50 hover:text-ink"><X size={20} /></button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <button type="button" onClick={() => setFailed(false)}
              className={`flex items-center justify-center gap-2 py-2 rounded-lg border ${!failed ? "bg-teal-light border-teal text-teal font-medium" : "border-line text-ink-700"}`}>
              <CheckCircle size={16} /> Delivered
            </button>
            <button type="button" onClick={() => setFailed(true)}
              className={`flex items-center justify-center gap-2 py-2 rounded-lg border ${failed ? "bg-rust-light border-rust text-rust font-medium" : "border-line text-ink-700"}`}>
              <AlertTriangle size={16} /> Couldn't deliver
            </button>
          </div>

          {failed ? (
            <label className="block text-sm">
              <span className="text-ink-700/70">Reason</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)}
                className="mt-1 w-full border border-line rounded-lg px-3 py-2 text-sm">
                <option value="">Choose a reason…</option>
                <option>Recipient not available</option>
                <option>Wrong or incomplete address</option>
                <option>Recipient refused the shipment</option>
                <option>Goods damaged</option>
                <option>Premises closed</option>
                <option>Unsafe to deliver</option>
              </select>
            </label>
          ) : (
            <>
              <label className="block text-sm">
                <span className="text-ink-700/70">Received by</span>
                <input value={recipient} onChange={(e) => setRecipient(e.target.value)} autoFocus
                  placeholder="Full name of the person receiving"
                  className="mt-1 w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </label>
              <div className="text-sm">
                <span className="text-ink-700/70">Signature</span>
                <div className="mt-1"><SignaturePad onChange={setSignature} /></div>
              </div>
              <label className="flex items-center gap-2 text-sm border border-dashed border-line rounded-lg px-3 py-3 cursor-pointer hover:bg-gray-50">
                <Camera size={16} className="text-ink-700/60" />
                <span className="text-ink-700/80 truncate">{photo ? photo.name : "Add a photo of the delivered goods (optional)"}</span>
                <input type="file" accept="image/*" capture="environment" className="hidden"
                  onChange={(e) => setPhoto(e.target.files?.[0] || null)} />
              </label>
            </>
          )}

          <label className="block text-sm">
            <span className="text-ink-700/70">Notes (optional)</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2}
              className="mt-1 w-full border border-line rounded-lg px-3 py-2 text-sm" />
          </label>

          {error && <p className="text-sm text-rust">{error}</p>}

          <button type="submit" disabled={busy}
            className={`w-full rounded-lg py-2.5 text-sm font-medium text-white disabled:opacity-50 ${failed ? "bg-rust hover:opacity-90" : "bg-brand hover:bg-brand-600"}`}>
            {busy ? "Saving…" : failed ? "Record failed delivery" : "Confirm delivery"}
          </button>
        </div>
      </form>
    </div>
  );
}
