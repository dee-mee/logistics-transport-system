import { useState } from "react";
import { Star } from "lucide-react";
import client from "../api/client";
import { apiError } from "../utils/role";

/** Stars and an optional comment; shows the existing rating once given. */
export default function RateDelivery({ shipment, onRated }) {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (shipment.rating) {
    return (
      <div className="text-sm">
        <div className="flex gap-0.5">
          {[1, 2, 3, 4, 5].map((n) => (
            <Star key={n} size={18} className={n <= shipment.rating ? "fill-amber-400 text-amber-400" : "text-gray-300"} />
          ))}
        </div>
        {shipment.rating_comment && <p className="text-gray-600 mt-1">“{shipment.rating_comment}”</p>}
      </div>
    );
  }

  async function submit(e) {
    e.preventDefault();
    if (!rating) return setError("Pick 1 to 5 stars");
    setBusy(true);
    try {
      const res = await client.post(`/orders/shipments/${shipment.id}/rate/`, { rating, comment });
      onRated?.(res.data);
    } catch (err) {
      setError(apiError(err, "Couldn't save your rating"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex gap-1" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button type="button" key={n} onClick={() => setRating(n)} onMouseEnter={() => setHover(n)} title={`${n} star${n > 1 ? "s" : ""}`}>
            <Star size={26} className={n <= (hover || rating) ? "fill-amber-400 text-amber-400" : "text-gray-300"} />
          </button>
        ))}
      </div>
      <input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} placeholder="Anything to add? (optional)"
        className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
      {error && <p className="text-xs text-red-700">{error}</p>}
      <button disabled={busy} className="bg-[#1e3a8a] text-white rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50">
        {busy ? "Saving…" : "Rate delivery"}
      </button>
    </form>
  );
}
