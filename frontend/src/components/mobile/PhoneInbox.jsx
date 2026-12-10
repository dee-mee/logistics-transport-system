import { useEffect, useState } from "react";
import { Bell, Siren, Package, MessageCircle, CreditCard } from "lucide-react";
import client from "../../api/client";
import { useLiveEvent } from "../../realtime/socket";

function iconFor(n) {
  const t = `${n.type} ${n.title}`.toLowerCase();
  if (t.includes("sos") || t.includes("alert")) return Siren;
  if (t.includes("message")) return MessageCircle;
  if (t.includes("pay")) return CreditCard;
  if (t.includes("shipment") || t.includes("deliver") || t.includes("trip")) return Package;
  return Bell;
}

function when(iso) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d) / 60000);
  if (mins < 1) return "Now";
  if (mins < 60) return `${mins} min`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h`;
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

/** Full-screen notifications list for the phone screens. Opening it marks them read. */
export default function PhoneInbox({ onRead }) {
  const [rows, setRows] = useState(null);
  const load = () =>
    client.get("/notifications/", { params: { page_size: 50 } })
      .then((r) => setRows(r.data.results ?? r.data))
      .catch(() => setRows([]));
  useEffect(() => {
    load();
    client.post("/notifications/mark_all_read/").then(() => onRead?.()).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLiveEvent("notification", load);

  return (
    <div className="px-5">
      <h1 className="text-[28px] font-bold tracking-tight text-gray-900 pt-2 pb-4">Inbox</h1>
      {rows === null ? (
        <p className="text-sm text-gray-400 py-10 text-center">Loading…</p>
      ) : rows.length === 0 ? (
        <div className="py-16 text-center">
          <Bell className="mx-auto text-gray-300" size={40} />
          <p className="text-gray-900 font-semibold mt-3">No messages yet</p>
          <p className="text-sm text-gray-500 mt-1">Updates about your deliveries will show up here.</p>
        </div>
      ) : (
        <ul className="divide-y divide-gray-100">
          {rows.map((n) => {
            const Icon = iconFor(n);
            return (
              <li key={n.id} className="flex gap-3 py-4">
                <span className="w-10 h-10 shrink-0 rounded-full bg-gray-100 flex items-center justify-center text-gray-900"><Icon size={18} /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={`text-[15px] truncate ${n.read ? "text-gray-900" : "font-semibold text-gray-950"}`}>{n.title}</span>
                    <span className="text-xs text-gray-400 shrink-0">{when(n.created_at)}</span>
                  </div>
                  <p className="text-sm text-gray-500 mt-0.5 line-clamp-3">{n.message}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
