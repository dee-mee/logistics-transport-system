import { useEffect, useState } from "react";
import { Tag } from "lucide-react";
import client from "../api/client";
import { apiError } from "../utils/role";

const FIELDS = [
  ["base_fee", "Booking fee", "KES per order"],
  ["per_km", "Per km", "KES per road km"],
  ["per_tonne_km", "Per tonne-km", "KES per tonne per km"],
  ["minimum_charge", "Minimum charge", "KES before VAT"],
  ["express_multiplier", "Express ×", "e.g. 1.25"],
  ["urgent_multiplier", "Urgent ×", "e.g. 1.5"],
  ["vat_percent", "VAT %", "16 in Kenya"],
];

/** The rates instant quotes are worked out from. Owners and admins can change them. */
export default function PriceListSettings({ canEdit }) {
  const [prices, setPrices] = useState(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    client.get("/orders/price-list/").then((r) => setPrices(r.data)).catch(() => {});
  }, []);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const body = Object.fromEntries(FIELDS.map(([key]) => [key, prices[key]]));
      const r = await client.patch("/orders/price-list/", body);
      setPrices(r.data);
      setMessage("Saved. New quotes use these rates.");
    } catch (err) {
      setMessage(apiError(err, "Couldn't save the price list"));
    } finally {
      setBusy(false);
    }
  }

  if (!prices) return null;
  return (
    <div className="bg-white shadow-card rounded-lg p-6">
      <h2 className="text-lg font-semibold text-gray-900 mb-1 flex items-center gap-2"><Tag size={20} /> Delivery pricing</h2>
      <p className="text-sm text-gray-500 mb-4">
        Quotes are (booking fee + km × per km + tonnes × km × per tonne-km) × priority, at least the minimum, plus VAT.
      </p>
      <form onSubmit={save} className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {FIELDS.map(([key, label, hint]) => (
          <label key={key} className="text-sm">
            <span className="block font-medium text-gray-700 mb-1">{label}</span>
            <input type="number" step="0.01" min="0" value={prices[key]} disabled={!canEdit}
              onChange={(e) => setPrices({ ...prices, [key]: e.target.value })}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 disabled:bg-gray-50" />
            <span className="text-xs text-gray-400">{hint}</span>
          </label>
        ))}
        {canEdit && (
          <div className="col-span-full flex items-center gap-3">
            <button disabled={busy} className="bg-[#1e3a8a] text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50">
              {busy ? "Saving…" : "Save prices"}
            </button>
            {message && <span className="text-sm text-gray-600">{message}</span>}
          </div>
        )}
      </form>
    </div>
  );
}
