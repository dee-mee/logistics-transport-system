import { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import client from "../api/client";
import { apiError } from "../utils/role";
import { useLiveEvent } from "../realtime/socket";

const ROLE_LABEL = { customer: "Customer", driver: "Driver", dispatcher: "Dispatch", admin: "Dispatch", owner: "Dispatch", manager: "Dispatch" };

/** Messages about one shipment between the customer, the driver and dispatch, live. */
export default function ShipmentChat({ shipmentId, height = "h-64" }) {
  const [messages, setMessages] = useState([]);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const bottom = useRef(null);

  useEffect(() => {
    client.get(`/orders/shipments/${shipmentId}/messages/`).then((r) => setMessages(r.data)).catch(() => {});
  }, [shipmentId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length]);

  useLiveEvent("shipment.message", (m) => {
    if (m.shipment !== String(shipmentId)) return;
    setMessages((list) => (list.some((x) => x.id === m.id) ? list : [...list, { ...m, mine: false }]));
  });

  async function send(e) {
    e.preventDefault();
    const text = body.trim();
    if (!text) return;
    setSending(true);
    setError("");
    try {
      const res = await client.post(`/orders/shipments/${shipmentId}/messages/`, { body: text });
      setMessages((list) => (list.some((x) => x.id === res.data.id) ? list.map((x) => (x.id === res.data.id ? res.data : x)) : [...list, res.data]));
      setBody("");
    } catch (err) {
      setError(apiError(err, "Message not sent"));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex flex-col">
      <div className={`${height} overflow-y-auto space-y-2 rounded-lg bg-gray-50 p-3`}>
        {messages.length === 0 && <p className="text-xs text-gray-400 text-center mt-6">No messages yet.</p>}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.mine ? "bg-[#1e3a8a] text-white rounded-br-sm" : "bg-white border rounded-bl-sm"}`}>
              {!m.mine && (
                <div className="text-[11px] font-semibold text-gray-500 mb-0.5">
                  {m.sender_name} · {ROLE_LABEL[m.sender_role] || m.sender_role}
                </div>
              )}
              <div className="whitespace-pre-wrap break-words">{m.body}</div>
              <div className={`text-[10px] mt-0.5 ${m.mine ? "text-white/60" : "text-gray-400"}`}>
                {new Date(m.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </div>
            </div>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form onSubmit={send} className="flex gap-2 mt-2">
        <input value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a message…" maxLength={2000}
          className="flex-1 min-w-0 border border-gray-300 rounded-lg px-3 py-2 text-sm" />
        <button disabled={sending || !body.trim()} className="bg-[#1e3a8a] text-white rounded-lg px-3 disabled:opacity-50" title="Send">
          <Send size={16} />
        </button>
      </form>
      {error && <p className="text-xs text-red-700 mt-1">{error}</p>}
    </div>
  );
}
