import { useEffect, useRef, useState } from "react";
import { Smartphone, CheckCircle, XCircle, Loader2 } from "lucide-react";
import client from "../api/client";
import { apiError } from "../utils/role";
import { useLiveEvent } from "../realtime/socket";

const POLL_MS = 5000;
const GIVE_UP_MS = 3 * 60 * 1000;

/**
 * Lipa na M-Pesa: sends the PIN prompt to the customer's phone and waits for the result
 * (pushed live, with a slow poll as backup).
 */
export default function PayWithMpesa({ shipment, defaultPhone = "", onPaid }) {
  const [info, setInfo] = useState(null); // { configured, payment_status, payments }
  const [phone, setPhone] = useState(defaultPhone);
  const [payment, setPayment] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const poll = useRef(null);

  useEffect(() => {
    client.get(`/payments/shipment/${shipment.id}/`).then((r) => setInfo(r.data)).catch(() => setInfo({ configured: false }));
    return () => clearInterval(poll.current);
  }, [shipment.id]);

  function finished(p) {
    clearInterval(poll.current);
    if (p.status === "paid") {
      setInfo((i) => ({ ...i, payment_status: "paid" }));
      onPaid?.(p);
    }
  }

  useLiveEvent("payment", (p) => {
    if (p.shipment !== String(shipment.id)) return;
    setPayment(p);
    if (p.status !== "pending") finished(p);
  });

  async function pay(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await client.post("/payments/mpesa/pay/", { shipment_id: shipment.id, phone });
      setPayment(res.data);
      const started = Date.now();
      clearInterval(poll.current);
      poll.current = setInterval(async () => {
        if (Date.now() - started > GIVE_UP_MS) return clearInterval(poll.current);
        try {
          const r = await client.get(`/payments/${res.data.id}/`);
          setPayment(r.data);
          if (r.data.status !== "pending") finished(r.data);
        } catch {
          /* keep waiting */
        }
      }, POLL_MS);
    } catch (err) {
      setError(apiError(err, "Couldn't start the payment"));
    } finally {
      setBusy(false);
    }
  }

  if (!info) return null;
  const price = Number(shipment.price || 0);
  if (info.payment_status === "paid" || shipment.payment_status === "paid") {
    const receipt = payment?.mpesa_receipt || info.payments?.find((p) => p.status === "paid")?.mpesa_receipt;
    return (
      <div className="flex items-center gap-2 text-sm text-green-700 bg-green-50 rounded-lg px-3 py-2">
        <CheckCircle size={16} /> Paid{receipt && <> · M-Pesa {receipt}</>}
      </div>
    );
  }
  if (!info.configured || !price) return null;

  if (payment?.status === "pending") {
    return (
      <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm">
        <div className="flex items-center gap-2 font-medium text-green-800">
          <Loader2 size={16} className="animate-spin" /> Check your phone
        </div>
        <p className="text-green-800/80 mt-1">
          Enter your M-Pesa PIN on {payment.phone} to pay KES {payment.amount.toLocaleString()}.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={pay} className="space-y-2">
      {payment && payment.status !== "paid" && (
        <div className="flex items-center gap-2 text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">
          <XCircle size={16} />
          {payment.status === "cancelled" ? "Payment was cancelled on the phone." : payment.status === "expired" ? "The prompt timed out." : `Payment failed${payment.result_desc ? `: ${payment.result_desc}` : "."}`}
          {" "}Try again.
        </div>
      )}
      <div className="flex gap-2">
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="M-Pesa number, e.g. 0712 345 678"
          inputMode="tel"
          className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 text-sm"
          required
        />
        <button disabled={busy} className="shrink-0 flex items-center gap-1.5 bg-[#00a651] text-white rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50">
          <Smartphone size={16} /> {busy ? "Sending…" : `Pay KES ${Math.ceil(price).toLocaleString()}`}
        </button>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </form>
  );
}
