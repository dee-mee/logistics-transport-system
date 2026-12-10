import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Search, MapPin, Phone, MessageCircle, ChevronLeft, ChevronRight, Star, Package, Bell, Loader2, Truck, Check, Home, ReceiptText, CircleUser,
} from "lucide-react";
import client from "../api/client";
import LiveAlerts from "../components/LiveAlerts";
import ShipmentChat from "../components/ShipmentChat";
import PayWithMpesa from "../components/PayWithMpesa";
import RateDelivery from "../components/RateDelivery";
import QuoteBreakdown from "../components/QuoteBreakdown";
import MapCanvas from "../components/mobile/MapCanvas";
import BottomSheet from "../components/mobile/BottomSheet";
import TabBar, { TAB_BAR_H, useUnreadCount } from "../components/mobile/TabBar";
import PhoneInbox from "../components/mobile/PhoneInbox";
import PhoneAccount from "../components/mobile/PhoneAccount";
import { useAuth } from "../context/AuthContext";
import { apiError, currentPosition, formatDuration } from "../utils/role";
import { fetchTruckRouteInfo } from "../utils/routing";
import { bearing, metres } from "../utils/navigation";
import { trackingSocket, useLiveEvent } from "../realtime/socket";

const ACTIVE = ["pending", "confirmed", "assigned", "in_transit"];
const STEPS = ["confirmed", "assigned", "in_transit", "delivered"];

const money = (v, currency = "KES") =>
  v == null ? "" : `${currency} ${Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

/** Where things are searched: OpenStreetMap place names, biased to Kenya. */
async function searchPlaces(q) {
  if (q.trim().length < 3) return [];
  const res = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&limit=6&countrycodes=ke&q=${encodeURIComponent(q)}`,
    { headers: { "Accept-Language": "en" } }
  );
  const rows = await res.json();
  return rows.map((r) => {
    const [name, ...rest] = r.display_name.split(", ");
    return { name, detail: rest.slice(0, 3).join(", "), address: r.display_name, lat: Number(r.lat), lng: Number(r.lon) };
  });
}

async function placeName(lat, lng) {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=17&lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`);
    const r = await res.json();
    return r.display_name || "Current location";
  } catch {
    return "Current location";
  }
}

/** What the customer is told, in one line, for each stage. */
function headline(s) {
  const eta = s.eta;
  if (s.status === "pending") return { title: "Finding you a truck", sub: "We'll assign a driver shortly." };
  if (s.status === "confirmed") return { title: "Booking confirmed", sub: "A driver will be assigned soon." };
  if (s.status === "assigned") {
    if (eta?.heading_to === "pickup") return { title: `Driver arriving in ${formatDuration(eta.remaining_minutes)}`, sub: "On the way to pick up your goods" };
    return { title: "Driver assigned", sub: "They'll head to the pickup when their trip starts." };
  }
  if (s.status === "in_transit") {
    if (eta) return { title: `Arriving in ${formatDuration(eta.remaining_minutes)}`, sub: `${eta.remaining_km} km to go · ETA ${new Date(eta.eta).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` };
    return { title: "On the way", sub: "Your goods are on the road." };
  }
  if (s.status === "delivered") return { title: "Delivered", sub: s.delivered_at ? new Date(s.delivered_at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "" };
  return { title: s.status_display || s.status, sub: "" };
}

function PlaceRow({ dot, label, value, onClick }) {
  return (
    <button onClick={onClick} className="w-full flex items-center gap-3 py-3 text-left">
      <span className={`w-2.5 h-2.5 shrink-0 ${dot === "square" ? "bg-gray-950" : "rounded-full bg-gray-950"}`} />
      <span className="min-w-0 flex-1">
        <span className="block text-xs text-gray-500">{label}</span>
        <span className={`block truncate text-[15px] ${value ? "text-gray-900 font-medium" : "text-gray-400"}`}>{value || "Choose a place"}</span>
      </span>
    </button>
  );
}

/** Full-screen place search (pickup or drop-off). */
function PlaceSearch({ title, onPick, onClose, allowCurrent }) {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (q.trim().length < 3) { setRows([]); return; }
    setBusy(true);
    const t = setTimeout(() => searchPlaces(q).then(setRows).catch(() => setRows([])).finally(() => setBusy(false)), 350);
    return () => clearTimeout(t);
  }, [q]);

  async function useCurrent() {
    setNote("Finding you…");
    const pos = await currentPosition();
    if (!pos.lat) return setNote("Couldn't get your location. Search for the place instead.");
    onPick({ lat: pos.lat, lng: pos.lng, address: await placeName(pos.lat, pos.lng) });
  }

  return (
    <div className="fixed inset-0 z-[1150] bg-white flex flex-col rise-in" style={{ paddingTop: "max(env(safe-area-inset-top), 12px)" }}>
      <div className="flex items-center gap-2 px-3 pb-2">
        <button onClick={onClose} className="w-10 h-10 rounded-full flex items-center justify-center text-gray-900" aria-label="Back"><ChevronLeft size={24} /></button>
        <div className="font-bold text-gray-900 text-lg">{title}</div>
      </div>
      <div className="px-4">
        <div className="flex items-center gap-2 bg-gray-100 rounded-xl px-3 h-12">
          <Search size={18} className="text-gray-500" />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search for a place or address"
            className="flex-1 bg-transparent outline-none text-[16px] text-gray-900 placeholder:text-gray-500" />
          {busy && <Loader2 size={16} className="animate-spin text-gray-400" />}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-4 mt-2">
        {allowCurrent && (
          <button onClick={useCurrent} className="w-full flex items-center gap-4 py-3.5 border-b border-gray-100 text-left">
            <span className="w-10 h-10 rounded-full bg-gray-100 flex items-center justify-center"><MapPin size={18} /></span>
            <span><span className="block font-medium text-gray-900">Use my current location</span>{note && <span className="block text-xs text-gray-500">{note}</span>}</span>
          </button>
        )}
        {rows.map((r, i) => (
          <button key={i} onClick={() => onPick(r)} className="w-full flex items-center gap-4 py-3.5 border-b border-gray-100 text-left">
            <span className="w-10 h-10 shrink-0 rounded-full bg-gray-100 flex items-center justify-center"><MapPin size={18} /></span>
            <span className="min-w-0"><span className="block font-medium text-gray-900 truncate">{r.name}</span><span className="block text-sm text-gray-500 truncate">{r.detail}</span></span>
          </button>
        ))}
        {!busy && q.trim().length >= 3 && rows.length === 0 && <p className="text-sm text-gray-500 py-6 text-center">No places found. Try a nearby landmark or town.</p>}
      </div>
    </div>
  );
}

// Phone screen for customers: book a delivery like ordering a ride (where from, where to,
// see the price, book), then follow the truck on the map with the driver one tap away.
export default function CustomerHome() {
  const { user } = useAuth();
  const [shipments, setShipments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [current, setCurrent] = useState(null); // full shipment (with eta) being followed
  const [mode, setMode] = useState("home"); // home | book
  const [expanded, setExpanded] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [tab, setTab] = useState("home"); // home | activity | inbox | account
  const [unread, refreshUnread] = useUnreadCount();
  const [chatOpen, setChatOpen] = useState(false);
  const [error, setError] = useState("");

  // booking
  const [pickup, setPickup] = useState(null);
  const [dropoff, setDropoff] = useState(null);
  const [searching, setSearching] = useState(null); // 'pickup' | 'dropoff'
  const [priority, setPriority] = useState("standard");
  const [cargo, setCargo] = useState("");
  const [weight, setWeight] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [quote, setQuote] = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [booking, setBooking] = useState(false);
  const [preview, setPreview] = useState(null); // road route for the booking

  const [truckRoute, setTruckRoute] = useState(null);
  const [nearby, setNearby] = useState([]); // free trucks around, for the home/booking map
  const [you, setYou] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await client.get("/orders/shipments/", { params: { ordering: "-created_at", page_size: 20, include_delivered: true } });
      const rows = res.data.results ?? res.data;
      setShipments(rows);
      setError("");
      return rows;
    } catch (err) {
      setError(apiError(err, "Couldn't load your deliveries"));
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  const open = useCallback(async (id) => {
    try {
      const res = await client.get(`/orders/shipments/${id}/`);
      setCurrent(res.data);
    } catch (err) {
      setError(apiError(err, "Couldn't open that delivery"));
    }
  }, []);

  useEffect(() => {
    load().then((rows) => {
      const live = rows.find((s) => ACTIVE.includes(s.status));
      if (live) open(live.id);
    });
  }, [load, open]);

  // Live: the truck moving and the ETA, through the shipment's tracking feed
  useEffect(() => {
    if (!current?.tracking_code || !ACTIVE.includes(current.status)) return;
    const socket = trackingSocket(current.tracking_code);
    socket.on("shipment.location", (u) => setCurrent((c) => (c ? { ...c, current_location: u.current_location, eta: u.eta ?? c.eta } : c)));
    socket.on("shipment.status", () => { open(current.id); load(); });
    const timer = setInterval(() => open(current.id), 90000);
    return () => { clearInterval(timer); socket.close(); };
  }, [current?.tracking_code, current?.status, current?.id, open, load]);

  // A status change notification also refreshes the screen
  useLiveEvent("notification", () => { load(); if (current) open(current.id); });

  // The truck's position comes from the public tracking data
  const [truck, setTruck] = useState(null);
  useEffect(() => {
    if (!current?.tracking_code || !ACTIVE.includes(current.status)) { setTruck(null); return; }
    if (current.current_location) { setTruck(current.current_location); return; }
    client.get(`/tracking/track/${encodeURIComponent(current.tracking_code)}/`)
      .then((r) => setTruck(r.data.current_location || null))
      .catch(() => {});
  }, [current?.tracking_code, current?.status, current?.current_location]);

  // Road line from the truck to where it's going
  const heading = current?.eta?.heading_to;
  const target = current && (heading === "pickup" ? [current.pickup_lat, current.pickup_lng] : [current.dropoff_lat, current.dropoff_lng]);
  const truckKey = truck && target?.[0] != null ? `${Number(truck.lat).toFixed(3)},${Number(truck.lng).toFixed(3)}>${target}` : "";
  useEffect(() => {
    if (!truckKey) { setTruckRoute(null); return; }
    let cancelled = false;
    fetchTruckRouteInfo([[Number(truck.lat), Number(truck.lng)], target.map(Number)]).then((r) => !cancelled && setTruckRoute(r?.shape || null));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [truckKey]);

  // Free trucks nearby (rough positions), while no delivery of theirs is on screen
  const showNearby = !current;
  useEffect(() => {
    if (!showNearby) return;
    let cancelled = false;
    const get = () => client.get("/orders/shipments/nearby_trucks/")
      .then((r) => !cancelled && setNearby(r.data.trucks || []))
      .catch(() => {});
    get();
    const t = setInterval(get, 30000);
    return () => { cancelled = true; clearInterval(t); };
  }, [showNearby]);

  // Where the customer is, only if they've already allowed location (no prompt just for this)
  useEffect(() => {
    if (!navigator.permissions || !navigator.geolocation || window.isSecureContext === false) return;
    navigator.permissions.query({ name: "geolocation" }).then((st) => {
      if (st.state !== "granted") return;
      navigator.geolocation.getCurrentPosition(
        (p) => setYou({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => {},
        { maximumAge: 120000, timeout: 10000 }
      );
    }).catch(() => {});
  }, []);

  // Booking: price and route as soon as both places are chosen
  useEffect(() => {
    if (!pickup || !dropoff) { setQuote(null); setPreview(null); return; }
    let cancelled = false;
    setQuoting(true);
    const t = setTimeout(() => {
      client.post("/orders/shipments/quote/", {
        pickup_lat: pickup.lat, pickup_lng: pickup.lng, dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng,
        weight_kg: Number(weight) || 0, priority,
      })
        .then((r) => !cancelled && setQuote(r.data))
        .catch((err) => !cancelled && setError(apiError(err, "Couldn't price this delivery")))
        .finally(() => !cancelled && setQuoting(false));
    }, 300);
    fetchTruckRouteInfo([[pickup.lat, pickup.lng], [dropoff.lat, dropoff.lng]]).then((r) => !cancelled && setPreview(r?.shape || null));
    return () => { cancelled = true; clearTimeout(t); };
  }, [pickup, dropoff, weight, priority]);

  async function book() {
    setBooking(true);
    setError("");
    try {
      const res = await client.post("/orders/shipments/book/", {
        pickup_address: pickup.address, pickup_lat: pickup.lat.toFixed(6), pickup_lng: pickup.lng.toFixed(6),
        dropoff_address: dropoff.address, dropoff_lat: dropoff.lat.toFixed(6), dropoff_lng: dropoff.lng.toFixed(6),
        dropoff_contact_phone: recipientPhone, cargo_description: cargo, weight_kg: Number(weight) || 0, priority,
      });
      setMode("home");
      setPickup(null); setDropoff(null); setCargo(""); setWeight(""); setRecipientPhone(""); setQuote(null);
      setExpanded(false);
      await load();
      open(res.data.id);
    } catch (err) {
      setError(apiError(err, "Couldn't book this delivery"));
    } finally {
      setBooking(false);
    }
  }

  const pins = useMemo(() => {
    const around = nearby.map((t, i) => ({ id: `n${i}`, kind: "truck", lat: t.lat, lng: t.lng, heading: t.heading }));
    if (mode === "book") {
      const chosen = [pickup && { id: "p", kind: "pickup", ...pickup }, dropoff && { id: "d", kind: "dropoff", ...dropoff }].filter(Boolean);
      return chosen.length ? chosen : [...around, you && { id: "you", kind: "you", ...you }].filter(Boolean);
    }
    if (!current) return [...around, you && { id: "you", kind: "you", ...you }].filter(Boolean);
    const list = [];
    if (current.status !== "in_transit" && current.status !== "delivered") list.push({ id: "p", kind: "pickup", lat: current.pickup_lat, lng: current.pickup_lng });
    list.push({ id: "d", kind: "dropoff", lat: current.dropoff_lat, lng: current.dropoff_lng });
    if (truck) {
      const ahead = truckRoute?.find((p) => metres([Number(truck.lat), Number(truck.lng)], p) > 25);
      // the way the phone in the truck says it faces; otherwise along the road it's about to drive
      const heading = truck.heading != null ? Number(truck.heading) : ahead ? bearing([Number(truck.lat), Number(truck.lng)], ahead) : null;
      list.push({ id: "truck", kind: "truck", lat: truck.lat, lng: truck.lng, heading });
    }
    return list;
  }, [mode, pickup, dropoff, current, truck, truckRoute, nearby, you]);

  const route = mode === "book" ? preview : truckRoute;
  const fitKey = mode === "book"
    ? `b-${pickup?.lat}-${dropoff?.lat}-${nearby.length}`
    : current ? `s-${current.id}-${current.status}-${!!truck}` : `home-${nearby.length}-${!!you}`;
  const recent = shipments.filter((s) => s.id !== current?.id).slice(0, 6);
  const driver = current?.driver_details;
  const firstName = user?.first_name || user?.username;
  const step = current ? STEPS.indexOf(current.status) : -1;
  const tabsShown = mode !== "book" && !searching && !chatOpen;

  return (
    <div className="fixed inset-0 bg-gray-100 overflow-hidden">
      <LiveAlerts />
      <MapCanvas pins={pins} route={route} fitKey={fitKey} bottomPad={sheetHeight + (tabsShown && tab === "home" ? TAB_BAR_H : 0)} />

      {mode === "book" && (
        <div className="absolute inset-x-0 top-0 z-[1001] px-4 flex items-center" style={{ paddingTop: "max(env(safe-area-inset-top), 14px)" }}>
          <button onClick={() => { setMode("home"); setExpanded(false); }} className="w-12 h-12 rounded-full bg-white shadow-lg flex items-center justify-center text-gray-900" aria-label="Back">
            <ChevronLeft size={24} />
          </button>
        </div>
      )}

      {tab === "home" && (
      <BottomSheet expanded={expanded} onExpandedChange={setExpanded} onHeight={setSheetHeight} aboveTabs={tabsShown}>
        {error && <div className="mb-3 text-sm text-red-700 bg-red-50 rounded-xl px-3 py-2">{error}</div>}

        {mode === "book" ? (
          <div key="book" className="fade-swap space-y-4">
            <h2 className="text-[22px] font-bold tracking-tight text-gray-900">Book a delivery</h2>
            <div className="relative bg-gray-100 rounded-xl px-4">
              <span className="absolute left-[21px] top-[34px] bottom-[34px] w-px bg-gray-400" />
              <PlaceRow dot="circle" label="Pick up from" value={pickup?.address} onClick={() => setSearching("pickup")} />
              <div className="h-px bg-gray-200 ml-6" />
              <PlaceRow dot="square" label="Deliver to" value={dropoff?.address} onClick={() => setSearching("dropoff")} />
            </div>

            {pickup && dropoff && (
              <div className="space-y-2">
                {[
                  ["standard", "Standard", "Planned with other deliveries"],
                  ["express", "Express", "Picked up sooner"],
                  ["urgent", "Urgent", "Next available truck"],
                ].map(([value, label, hint]) => (
                  <button key={value} onClick={() => setPriority(value)}
                    className={`w-full flex items-center gap-3 rounded-xl px-4 py-3 border-2 text-left transition-colors ${priority === value ? "border-gray-950 bg-white" : "border-transparent bg-gray-100"}`}>
                    <Truck size={26} className="text-gray-900 shrink-0" />
                    <span className="flex-1 min-w-0"><span className="block font-semibold text-gray-900">{label}</span><span className="block text-xs text-gray-500">{hint}</span></span>
                    {priority === value && (
                      <span className="text-right">
                        {quoting ? <Loader2 size={16} className="animate-spin text-gray-400" /> : quote && <span className="block font-bold text-gray-900">{money(quote.total, quote.currency)}</span>}
                        {quote && !quoting && <span className="block text-xs text-gray-500">{quote.distance_km} km</span>}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {pickup && dropoff && (
              <div className="grid grid-cols-2 gap-2">
                <input value={cargo} onChange={(e) => setCargo(e.target.value)} placeholder="What are you sending?"
                  className="col-span-2 h-12 rounded-xl bg-gray-100 px-4 text-[15px] outline-none focus:ring-2 focus:ring-gray-900" />
                <input value={weight} onChange={(e) => setWeight(e.target.value)} inputMode="decimal" placeholder="Weight (kg)"
                  className="h-12 rounded-xl bg-gray-100 px-4 text-[15px] outline-none focus:ring-2 focus:ring-gray-900" />
                <input value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} inputMode="tel" placeholder="Recipient phone"
                  className="h-12 rounded-xl bg-gray-100 px-4 text-[15px] outline-none focus:ring-2 focus:ring-gray-900" />
              </div>
            )}

            {quote && expanded && <QuoteBreakdown quote={quote} />}

            <button onClick={book} disabled={!pickup || !dropoff || !quote || booking || quoting}
              className="w-full h-14 rounded-xl bg-gray-950 text-white text-[16px] font-semibold disabled:opacity-40 active:scale-[0.99] transition flex items-center justify-center gap-2">
              {booking && <Loader2 size={18} className="animate-spin" />}
              {quote ? `Book ${priority} · ${money(quote.total, quote.currency)}` : "Book delivery"}
            </button>
            {quote && <p className="text-xs text-gray-500 text-center -mt-1">Pull up for the price breakdown. Pay with M-Pesa after booking.</p>}
          </div>
        ) : current ? (
          <div key={`s-${current.id}-${current.status}`} className="fade-swap space-y-5">
            {(() => {
              const h = headline(current);
              return (
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-[22px] font-bold tracking-tight text-gray-900 leading-tight">{h.title}</h2>
                      {h.sub && <p className="text-[15px] text-gray-500 mt-1">{h.sub}</p>}
                    </div>
                    {recent.length > 0 || !ACTIVE.includes(current.status) ? (
                      <button onClick={() => setCurrent(null)} className="text-sm font-semibold text-gray-900 bg-gray-100 rounded-full px-3 py-1.5 shrink-0">All</button>
                    ) : null}
                  </div>
                  {step >= 0 && current.status !== "delivered" && (
                    <div className="mt-4 grid grid-cols-4 gap-1.5" aria-label={`Step ${step + 1} of 4`}>
                      {STEPS.map((s, i) => (
                        <span key={s} className={`h-1 rounded-full ${i <= step ? "bg-gray-950" : "bg-gray-200"} ${i === step + 1 ? "overflow-hidden relative" : ""}`}>
                          {i === step + 1 && <span className="absolute inset-y-0 w-1/3 bg-gray-400 animate-searching" />}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {driver && ACTIVE.includes(current.status) && (
              <div className="flex items-center gap-3">
                <span className="w-14 h-14 rounded-full bg-gray-950 text-white flex items-center justify-center text-xl font-semibold shrink-0">
                  {(driver.user_first_name || driver.user_name || "D")[0].toUpperCase()}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-gray-900 truncate">{driver.user_first_name || driver.user_name}</div>
                  <div className="text-sm text-gray-500 flex items-center gap-1">
                    {driver.rating && <><Star size={13} className="fill-gray-900 text-gray-900" /> {driver.rating} · </>}
                    {driver.vehicle_type ? String(driver.vehicle_type).replace(/_/g, " ") : "Truck"}
                  </div>
                </div>
                {driver.vehicle_plate && <span className="font-mono font-bold text-gray-900 bg-gray-100 rounded-lg px-2.5 py-1.5 text-sm tracking-wider">{driver.vehicle_plate}</span>}
              </div>
            )}

            {ACTIVE.includes(current.status) && (
              <div className="flex gap-2">
                <button onClick={() => setChatOpen(true)} className="flex-1 h-12 rounded-full bg-gray-100 text-gray-500 text-[15px] flex items-center gap-2 px-4 text-left">
                  <MessageCircle size={18} className="text-gray-900" /> Message {driver ? driver.user_first_name || "driver" : "dispatch"}
                </button>
                {driver?.user_phone && (
                  <a href={`tel:${driver.user_phone}`} className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center text-gray-900" aria-label="Call driver"><Phone size={18} /></a>
                )}
              </div>
            )}

            {current.status === "delivered" && !current.rating && <RateDelivery shipment={current} onRated={() => open(current.id)} />}
            {current.payment_status !== "paid" && current.price && !["cancelled", "failed"].includes(current.status) && (
              <PayWithMpesa shipment={current} defaultPhone={user?.phone_number || ""} onPaid={() => open(current.id)} />
            )}

            <div className="relative">
              <span className="absolute left-[4px] top-[22px] bottom-[22px] w-px bg-gray-300" />
              <div className="flex gap-3 py-2"><span className="w-2.5 h-2.5 rounded-full bg-gray-950 mt-1.5 shrink-0" /><div className="min-w-0"><div className="text-xs text-gray-500">Pickup</div><div className="text-[15px] text-gray-900">{current.pickup_address}</div></div></div>
              <div className="flex gap-3 py-2"><span className="w-2.5 h-2.5 bg-gray-950 mt-1.5 shrink-0" /><div className="min-w-0"><div className="text-xs text-gray-500">Drop-off</div><div className="text-[15px] text-gray-900">{current.dropoff_address}</div></div></div>
            </div>

            <div className="flex items-center justify-between text-sm border-t border-gray-100 pt-4">
              <span className="text-gray-500 flex items-center gap-1.5"><Package size={15} /> {current.tracking_code}{current.cargo_description && ` · ${current.cargo_description}`}</span>
              <span className="font-semibold text-gray-900 flex items-center gap-1">
                {money(current.price)}{current.payment_status === "paid" && <Check size={15} className="text-teal" />}
              </span>
            </div>
          </div>
        ) : (
          <div key="home" className="fade-swap space-y-5">
            <div>
              <h2 className="text-[22px] font-bold tracking-tight text-gray-900">{loading ? "Loading…" : `Hi ${firstName}, what are we moving?`}</h2>
              {nearby.length > 0 && (
                <p className="text-sm text-gray-500 mt-1 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-teal animate-pulse" />
                  {nearby.length === 1 ? "1 truck available nearby" : `${nearby.length} trucks available nearby`}
                </p>
              )}
            </div>
            <button onClick={() => { setMode("book"); setSearching("dropoff"); }}
              className="w-full h-14 rounded-xl bg-gray-100 flex items-center gap-3 px-4 text-left active:scale-[0.99] transition">
              <Search size={20} className="text-gray-900" />
              <span className="text-[17px] font-semibold text-gray-900">Where to?</span>
            </button>

            {shipments.length > 0 && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <h3 className="text-sm font-semibold text-gray-900">Recent</h3>
                  {shipments.length > 3 && <button onClick={() => setTab("activity")} className="text-sm font-semibold text-gray-900">See all</button>}
                </div>
                <ul className="divide-y divide-gray-100">
                  {shipments.slice(0, 3).map((s) => (
                    <li key={s.id}>
                      <button onClick={() => open(s.id)} className="w-full flex items-center gap-3 py-3 text-left">
                        <span className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${ACTIVE.includes(s.status) ? "bg-gray-950 text-white" : "bg-gray-100 text-gray-700"}`}><Truck size={18} /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-[15px] font-medium text-gray-900 truncate">{s.dropoff_address}</span>
                          <span className="block text-xs text-gray-500">{s.status_display || s.status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())} · {new Date(s.created_at).toLocaleDateString([], { day: "numeric", month: "short" })}</span>
                        </span>
                        <ChevronRight size={18} className="text-gray-400" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </BottomSheet>
      )}

      {/* Activity, Inbox and Account open over the map, above the tab bar */}
      {tab !== "home" && (
        <div className="fixed inset-x-0 top-0 z-[1040] bg-white overflow-y-auto fade-swap"
          style={{ bottom: `calc(${TAB_BAR_H}px + env(safe-area-inset-bottom))`, paddingTop: "max(env(safe-area-inset-top), 16px)" }}>
          {tab === "activity" && (
            <div className="px-5 pb-6">
              <h1 className="text-[28px] font-bold tracking-tight text-gray-900 pt-2 pb-2">Activity</h1>
              {shipments.length === 0 ? (
                <div className="py-16 text-center">
                  <Truck className="mx-auto text-gray-300" size={40} />
                  <p className="text-gray-900 font-semibold mt-3">No deliveries yet</p>
                  <button onClick={() => { setTab("home"); setMode("book"); setSearching("dropoff"); }} className="mt-4 h-12 px-6 rounded-full bg-gray-950 text-white font-semibold">Book a delivery</button>
                </div>
              ) : (
                [["Ongoing", shipments.filter((s) => ACTIVE.includes(s.status))], ["Past", shipments.filter((s) => !ACTIVE.includes(s.status))]]
                  .filter(([, rows]) => rows.length)
                  .map(([title, rows]) => (
                    <div key={title} className="mt-4">
                      <h2 className="text-sm font-semibold text-gray-900 mb-1">{title}</h2>
                      <ul className="divide-y divide-gray-100">
                        {rows.map((s) => (
                          <li key={s.id}>
                            <button onClick={() => { open(s.id); setTab("home"); }} className="w-full flex items-center gap-3 py-3.5 text-left">
                              <span className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${ACTIVE.includes(s.status) ? "bg-gray-950 text-white" : "bg-gray-100 text-gray-700"}`}><Truck size={20} /></span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[15px] font-medium text-gray-900 truncate">{s.dropoff_address}</span>
                                <span className="block text-xs text-gray-500">
                                  {new Date(s.created_at).toLocaleDateString([], { day: "numeric", month: "short" })} · {s.status_display || s.status.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())}
                                </span>
                              </span>
                              {s.price && <span className="text-sm font-semibold text-gray-900">{money(s.price)}</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))
              )}
            </div>
          )}
          {tab === "inbox" && <PhoneInbox onRead={refreshUnread} />}
          {tab === "account" && <PhoneAccount fullSitePath="/shipments?full=1" />}
        </div>
      )}

      {tabsShown && (
        <TabBar
          active={tab}
          onSelect={(key) => { setTab(key); if (key === "home") setExpanded(false); }}
          items={[
            { key: "home", label: "Home", icon: Home },
            { key: "activity", label: "Activity", icon: ReceiptText },
            { key: "inbox", label: "Inbox", icon: Bell, badge: unread },
            { key: "account", label: "Account", icon: CircleUser },
          ]}
        />
      )}

      {searching && (
        <PlaceSearch
          title={searching === "pickup" ? "Pick up from" : "Deliver to"}
          allowCurrent={searching === "pickup"}
          onClose={() => { setSearching(null); if (!pickup && !dropoff) setMode("home"); }}
          onPick={(place) => {
            if (searching === "pickup") setPickup(place);
            else setDropoff(place);
            const nextField = searching === "dropoff" && !pickup ? "pickup" : null;
            setSearching(nextField);
          }}
        />
      )}

      {chatOpen && current && (
        <div className="fixed inset-0 z-[1150] bg-white flex flex-col rise-in" style={{ paddingTop: "max(env(safe-area-inset-top), 12px)" }}>
          <div className="flex items-center gap-2 px-3 pb-3 border-b">
            <button onClick={() => setChatOpen(false)} className="w-10 h-10 rounded-full flex items-center justify-center text-gray-900" aria-label="Back"><ChevronLeft size={24} /></button>
            <div>
              <div className="font-bold text-gray-900">{driver ? driver.user_first_name || driver.user_name : "Messages"}</div>
              <div className="text-xs text-gray-500">{current.tracking_code} · driver and dispatch</div>
            </div>
          </div>
          <div className="flex-1 min-h-0 p-3 flex flex-col" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
            <ShipmentChat shipmentId={current.id} height="flex-1 min-h-0" />
          </div>
        </div>
      )}
    </div>
  );
}
