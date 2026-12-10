import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  Navigation, Phone, MessageCircle, Siren, Menu, X, Monitor, LogOut, RefreshCw, MapPin, Package, ChevronLeft, Clock,
  ArrowUp, ArrowRight, ArrowLeft, ArrowUpRight, ArrowUpLeft, CornerUpLeft, RotateCw, Flag, Merge,
} from "lucide-react";
import client from "../api/client";
import ProofOfDeliveryModal from "../components/ProofOfDeliveryModal";
import LiveAlerts from "../components/LiveAlerts";
import ShipmentChat from "../components/ShipmentChat";
import MapCanvas from "../components/mobile/MapCanvas";
import BottomSheet from "../components/mobile/BottomSheet";
import SlideToConfirm from "../components/mobile/SlideToConfirm";
import { useAuth } from "../context/AuthContext";
import { apiError, currentPosition, formatAccuracy, formatDuration, locationErrorMessage } from "../utils/role";
import { navigateTo } from "../native/locationTracker";
import { useLocationSharing } from "../native/useLocationSharing";
import { askCompassPermission, useCompass } from "../native/compass";
import { fetchTruckRouteInfo } from "../utils/routing";
import { bearing, formatDistance, locate, metres, nextTurn, turnKind } from "../utils/navigation";
import { useLiveEvent } from "../realtime/socket";

const ACTIVE = ["in_progress", "dispatched", "planned"];

function stopPlace(stop) {
  const pickup = stop.stop_type === "pickup";
  return {
    pickup,
    address: pickup ? stop.pickup_address : stop.dropoff_address,
    phone: pickup ? stop.pickup_contact_phone : stop.dropoff_contact_phone,
    lat: pickup ? stop.pickup_lat : stop.dropoff_lat,
    lng: pickup ? stop.pickup_lng : stop.dropoff_lng,
  };
}

const TURN_ICONS = {
  straight: ArrowUp, right: ArrowRight, left: ArrowLeft, "slight-right": ArrowUpRight, "slight-left": ArrowUpLeft,
  uturn: CornerUpLeft, roundabout: RotateCw, arrive: Flag, merge: Merge,
};
const OFF_ROUTE_M = 60;

// Below this speed GPS can't tell which way the truck points: use the compass instead
const MOVING_MPS = 2; // ~7 km/h

/**
 * The driver's own position for the map (separate from what is reported to dispatch).
 * heading: the way the truck faces. While moving, the direction of travel; when parked or
 * crawling, the phone's compass (or the last direction it moved, without a compass).
 * moving: whether it's actually driving.
 */
function useMyPosition() {
  const [fix, setFix] = useState(null); // { lat, lng, course, moving }
  const compass = useCompass();
  useEffect(() => {
    if (!navigator.geolocation || window.isSecureContext === false) return;
    const id = navigator.geolocation.watchPosition(
      (p) => setFix((prev) => {
        const here = [p.coords.latitude, p.coords.longitude];
        const moved = prev ? metres([prev.lat, prev.lng], here) : 0;
        const speed = Number.isFinite(p.coords.speed) ? p.coords.speed : prev?.at ? moved / Math.max((Date.now() - prev.at) / 1000, 1) : 0;
        const moving = speed >= MOVING_MPS || moved > 15;
        let course = prev?.course ?? null;
        if (moving) {
          if (Number.isFinite(p.coords.heading)) course = p.coords.heading;
          else if (prev && moved > 8) course = bearing([prev.lat, prev.lng], here);
        }
        if (prev && moved < 2 && prev.moving === moving) return prev; // standing still: no jitter
        return { lat: here[0], lng: here[1], course, moving, at: Date.now() };
      }),
      () => {},
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 }
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);
  if (!fix) return null;
  const heading = fix.moving ? fix.course ?? compass : compass ?? fix.course;
  return { lat: fix.lat, lng: fix.lng, heading, moving: fix.moving };
}

function RoundButton({ icon: Icon, label, onClick, href, disabled }) {
  const inner = (
    <>
      <span className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center text-gray-900">
        <Icon size={22} />
      </span>
      <span className="text-xs font-medium text-gray-600">{label}</span>
    </>
  );
  const cls = `flex flex-col items-center gap-1.5 ${disabled ? "opacity-35 pointer-events-none" : "active:scale-95"} transition`;
  return href ? <a href={href} className={cls}>{inner}</a> : <button onClick={onClick} className={cls}>{inner}</button>;
}

// Phone screen for drivers: the map with the next stop, one slide-to-confirm action at a
// time, online/offline (live location), SOS, and chat with the customer and dispatch.
// The installed driver app opens on it, and drivers get it on small screens.
export default function DriverHome() {
  const { user, logout } = useAuth();
  const [trips, setTrips] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [podStop, setPodStop] = useState(null);
  const [chatFor, setChatFor] = useState(null); // { id, code }
  const [menuOpen, setMenuOpen] = useState(false);
  const [sosStep, setSosStep] = useState("idle"); // idle | confirm | sending | sent
  const [expanded, setExpanded] = useState(false);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [toStop, setToStop] = useState(null); // { shape, km, minutes, steps }
  const [reroute, setReroute] = useState(0);
  const lastReroute = useRef(0);
  const [reportNote, setReportNote] = useState("");
  const { sharing, setSharing, lastShared, lastAccuracy, notice } = useLocationSharing();
  const me = useMyPosition();

  const load = useCallback(async () => {
    try {
      const res = await client.get("/dispatch/trips/");
      const rows = res.data.results ?? res.data;
      setTrips(rows.filter((t) => ACTIVE.includes(t.status)));
      setError("");
    } catch (err) {
      setError(apiError(err, "Couldn't load your trips"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60000);
    return () => clearInterval(timer);
  }, [load]);

  // New assignment or a change from dispatch: show it straight away
  useLiveEvent("notification", () => load());

  // The trip on the road first, then the next one scheduled
  const order = { in_progress: 0, dispatched: 1, planned: 2 };
  const sorted = [...trips].sort((a, b) => order[a.status] - order[b.status] || new Date(a.scheduled_start) - new Date(b.scheduled_start));
  const trip = sorted[0];
  const upcoming = sorted.slice(1);
  const stops = trip ? [...(trip.stops || [])].sort((a, b) => a.sequence - b.sequence) : [];
  const next = stops.find((s) => !s.completed_at);
  const place = next ? stopPlace(next) : null;
  const started = trip?.status === "in_progress";

  // Road route from where the driver is to the next stop: the line, km, minutes and turns.
  // Fetched once per stop, and again only if the driver leaves the route.
  const hasFix = !!me;
  const routeKey = hasFix && place?.lat != null ? `${place.lat},${place.lng}#${reroute}` : "";
  useEffect(() => {
    if (!routeKey) {
      setToStop(null);
      return;
    }
    let cancelled = false;
    fetchTruckRouteInfo([[me.lat, me.lng], [Number(place.lat), Number(place.lng)]]).then((r) => !cancelled && setToStop(r));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  async function act(fn, fallback) {
    setError("");
    try {
      await fn();
      await load();
    } catch (err) {
      setError(apiError(err, fallback));
    }
  }
  const startTrip = () => act(() => { askCompassPermission(); return client.post(`/dispatch/trips/${trip.id}/start/`); }, "Couldn't start the trip");
  const finishTrip = () => act(() => client.post(`/dispatch/trips/${trip.id}/finish/`), "Couldn't finish the trip");
  const confirmPickup = () =>
    act(async () => {
      const pos = await currentPosition();
      await client.post(`/dispatch/trips/${trip.id}/stops/${next.id}/complete/`, pos);
    }, "Couldn't confirm the pickup");

  async function sendSos() {
    setSosStep("sending");
    const pos = await currentPosition(5000);
    try {
      await client.post("/tracking/alerts/sos/", pos);
      setSosStep("sent");
    } catch (err) {
      setSosStep("idle");
      setError(apiError(err, "SOS failed to send. Call dispatch directly."));
    }
  }

  async function reportNow() {
    setReportNote("Getting your position…");
    const pos = await currentPosition();
    if (!pos.lat) return setReportNote(locationErrorMessage(pos.error));
    try {
      await client.post("/tracking/location-pings/report_location/", { ...pos, address: "Driver reported location" });
      setReportNote(`Sent${pos.accuracy_m != null ? ` (${formatAccuracy(pos.accuracy_m)})` : ""}.`);
    } catch (err) {
      setReportNote(apiError(err, "Couldn't send your location"));
    }
  }

  // Turn-by-turn while driving to the stop
  const navigating = started && !!next && !!me && !!toStop?.shape?.length;
  const nav = useMemo(() => {
    if (!navigating) return null;
    const pos = [me.lat, me.lng];
    const { index, offRouteM } = locate(toStop.shape, pos);
    const ahead = [pos, ...toStop.shape.slice(index + 1)];
    let leftM = 0;
    for (let i = 0; i < ahead.length - 1; i++) leftM += metres(ahead[i], ahead[i + 1]);
    const total = (toStop.km || 0) * 1000 || leftM;
    const minutes = toStop.minutes != null && total ? Math.max(Math.round((toStop.minutes * leftM) / total), 0) : null;
    const turn = nextTurn(toStop.shape, toStop.steps, index, pos);
    // Which way is "up": along the road ~40 m ahead while on the route (steady, like a satnav),
    // otherwise the way the truck is moving
    let walked = 0;
    let along = null;
    for (let i = 0; i < ahead.length - 1; i++) {
      walked += metres(ahead[i], ahead[i + 1]);
      if (walked >= 40) { along = ahead[i + 1]; break; }
    }
    const roadHeading = along && offRouteM < 30 ? bearing(pos, along) : null;
    // Driving: steady road direction. Parked: the way the truck actually faces (compass).
    const heading = me.moving
      ? roadHeading ?? me.heading ?? 0
      : me.heading ?? roadHeading ?? (toStop.shape[index + 1] ? bearing(pos, toStop.shape[index + 1]) : 0);
    return { ahead, leftM, minutes, turn, offRouteM, heading };
  }, [navigating, me, toStop]);

  // Left the route: plan again from here (at most every 15 s)
  useEffect(() => {
    if (nav && nav.offRouteM > OFF_ROUTE_M && Date.now() - lastReroute.current > 15000) {
      lastReroute.current = Date.now();
      setReroute((n) => n + 1);
    }
  }, [nav]);

  const pins = useMemo(() => {
    const list = [];
    if (me && !navigating) list.push({ id: "me", kind: "me", ...me });
    if (place?.lat != null) list.push({ id: "stop", kind: place.pickup ? "pickup" : "dropoff", lat: place.lat, lng: place.lng });
    return list;
  }, [me, navigating, place?.lat, place?.lng, place?.pickup]);

  const firstName = user?.first_name || user?.username;

  return (
    <div className="fixed inset-0 bg-gray-100 overflow-hidden">
      <LiveAlerts />
      <MapCanvas
        pins={pins}
        route={nav ? nav.ahead : toStop?.shape}
        fitKey={`${next?.id || "none"}-${!!me}`}
        bottomPad={sheetHeight}
        topPad={nav ? 170 : 70}
        follow={nav ? { lat: me.lat, lng: me.lng, heading: nav.heading } : null}
      />

      {/* Next turn, like a satnav */}
      {nav && (
        <div className="absolute inset-x-0 top-0 z-[1002] px-3" style={{ paddingTop: "max(env(safe-area-inset-top), 10px)" }}>
          <div className="rounded-2xl bg-gray-950 text-white shadow-xl px-4 py-3 flex items-center gap-4 fade-swap" key={nav.turn ? nav.turn.at : "end"}>
            {(() => {
              const Icon = TURN_ICONS[nav.turn ? turnKind(nav.turn.type) : "arrive"] || ArrowUp;
              return <Icon size={40} strokeWidth={2.5} className="shrink-0" />;
            })()}
            <div className="min-w-0">
              <div className="text-[26px] font-bold leading-none tracking-tight">
                {nav.turn ? formatDistance(nav.turn.inM) : formatDistance(nav.leftM)}
              </div>
              <div className="text-[15px] text-gray-300 mt-1 leading-snug line-clamp-2">
                {nav.turn ? nav.turn.instruction : `${place.pickup ? "Pickup" : "Drop-off"} ahead`}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top bar over the map */}
      <div className="absolute inset-x-0 top-0 z-[1001] px-4 flex items-center justify-between gap-2 transition-[padding] duration-300"
        style={{ paddingTop: nav ? "calc(max(env(safe-area-inset-top), 10px) + 104px)" : "max(env(safe-area-inset-top), 14px)" }}>
        <button onClick={() => setMenuOpen(true)} className="w-12 h-12 rounded-full bg-white shadow-lg flex items-center justify-center text-gray-900" title="Menu">
          <Menu size={22} />
        </button>
        <button
          onClick={() => { askCompassPermission(); setSharing((v) => !v); }}
          className={`h-12 px-6 rounded-full shadow-lg font-semibold text-[15px] flex items-center gap-2 transition-colors ${sharing ? "bg-white text-gray-900" : "bg-gray-900 text-white"}`}
        >
          <span className={`w-2.5 h-2.5 rounded-full ${sharing ? "bg-teal animate-pulse" : "bg-gray-500"}`} />
          {sharing ? "Online" : "Go online"}
        </button>
        <button onClick={() => setSosStep("confirm")} className="w-12 h-12 rounded-full bg-white shadow-lg flex items-center justify-center text-red-600" title="SOS">
          <Siren size={22} />
        </button>
      </div>

      <BottomSheet expanded={expanded} onExpandedChange={setExpanded} onHeight={setSheetHeight}>
        {error && <div className="mb-3 text-sm text-red-700 bg-red-50 rounded-xl px-3 py-2">{error}</div>}
        {notice && sharing && <div className="mb-3 text-xs text-amber-800 bg-amber-50 rounded-xl px-3 py-2">{notice}</div>}

        {loading ? (
          <div className="py-8 text-center text-sm text-gray-400">Loading your trips…</div>
        ) : !trip ? (
          <div key="idle" className="py-2 fade-swap">
            <h2 className="text-[22px] font-bold tracking-tight text-gray-900">{sharing ? "You're online" : "You're offline"}</h2>
            <p className="text-[15px] text-gray-500 mt-1">
              {sharing
                ? "Finding trips for you. Dispatch can see where you are; new trips appear here straight away."
                : `Hi ${firstName}. Go online so dispatch can see you're available and send you trips.`}
            </p>
            {sharing ? (
              <div className="mt-5 h-1 rounded-full bg-gray-100 overflow-hidden"><div className="h-full w-1/3 bg-gray-900 rounded-full animate-searching" /></div>
            ) : (
              <button onClick={() => setSharing(true)} className="mt-5 w-full h-14 rounded-xl bg-gray-950 text-white text-[16px] font-semibold active:scale-[0.99]">Go online</button>
            )}
          </div>
        ) : !started ? (
          <div key="start" className="space-y-5 fade-swap">
            <div>
              <div className="text-xs font-semibold uppercase tracking-wider text-gray-500">Next trip · {trip.reference}</div>
              <h2 className="text-[22px] font-bold tracking-tight text-gray-900 mt-1 leading-snug">{place?.address || "Trip ready"}</h2>
              <p className="text-sm text-gray-500 mt-1.5 flex items-center gap-1.5">
                <Clock size={14} />
                {trip.scheduled_start
                  ? new Date(trip.scheduled_start).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })
                  : "Ready when you are"}
                {" · "}{trip.stops_total ?? stops.length} stops{trip.vehicle_plate && ` · ${trip.vehicle_plate}`}
              </p>
            </div>
            <SlideToConfirm label="Slide to start trip" onConfirm={startTrip} />
          </div>
        ) : next && nav && !expanded ? (
          <div key={`drive-${next.id}`} className="space-y-4 fade-swap">
            {/* While driving: just what's needed at a glance */}
            <button onClick={() => setExpanded(true)} className="w-full flex items-center gap-3 text-left">
              <div className="min-w-0 flex-1">
                <div className="text-[22px] font-bold tracking-tight text-gray-900 leading-none">
                  {nav.minutes != null ? formatDuration(nav.minutes) : formatDistance(nav.leftM)}
                  <span className="text-base font-medium text-gray-500"> · {formatDistance(nav.leftM)}</span>
                </div>
                <div className="text-sm text-gray-500 truncate mt-1.5">{place.pickup ? "Pick up" : "Drop off"} · {place.address}</div>
              </div>
              <span className="text-xs font-semibold text-gray-900 bg-gray-100 rounded-full px-3 py-1.5 shrink-0">Details</span>
            </button>
            {place.pickup ? (
              <SlideToConfirm label="Slide to confirm pickup" onConfirm={confirmPickup} />
            ) : (
              <SlideToConfirm label="Slide to deliver" onConfirm={async () => setPodStop(next)} />
            )}
          </div>
        ) : next ? (
          <div key={`stop-${next.id}`} className="space-y-5 fade-swap">
            <div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold uppercase tracking-wider text-gray-500">
                  {place.pickup ? "Pick up" : "Drop off"} · {next.shipment_tracking_code}
                </span>
                {nav ? (
                  <span className="text-sm font-semibold text-gray-900 whitespace-nowrap">{nav.minutes != null && `${formatDuration(nav.minutes)} · `}{formatDistance(nav.leftM)}</span>
                ) : toStop && <span className="text-sm font-semibold text-gray-900 whitespace-nowrap">{formatDuration(toStop.minutes)} · {toStop.km} km</span>}
              </div>
              <h2 className="text-[22px] font-bold tracking-tight text-gray-900 mt-1 leading-snug">{place.address}</h2>
              {next.cargo_description && <p className="text-sm text-gray-500 mt-1.5 flex items-center gap-1.5"><Package size={14} /> {next.cargo_description}</p>}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <RoundButton icon={Navigation} label="Navigate" onClick={() => navigateTo(place.lat, place.lng)} disabled={place.lat == null} />
              <RoundButton icon={Phone} label="Call" href={place.phone ? `tel:${place.phone}` : undefined} disabled={!place.phone} />
              <RoundButton icon={MessageCircle} label="Message" onClick={() => setChatFor({ id: next.shipment, code: next.shipment_tracking_code })} disabled={!next.shipment} />
            </div>

            {place.pickup ? (
              <SlideToConfirm label="Slide to confirm pickup" onConfirm={confirmPickup} />
            ) : (
              <SlideToConfirm label="Slide to deliver" onConfirm={async () => setPodStop(next)} />
            )}
          </div>
        ) : (
          <div key="done" className="space-y-5 fade-swap">
            <div>
              <h2 className="text-[22px] font-bold tracking-tight text-gray-900">All stops done</h2>
              <p className="text-[15px] text-gray-500 mt-1">{trip.reference} · finish the trip to free up the truck.</p>
            </div>
            <SlideToConfirm label="Slide to finish trip" onConfirm={finishTrip} />
          </div>
        )}

        {/* More, when the sheet is pulled up */}
        {expanded && (
          <div className="mt-7 space-y-7">
            {stops.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Stops</h3>
                <ol className="space-y-3">
                  {stops.map((s, i) => {
                    const p = stopPlace(s);
                    return (
                      <li key={s.id} className={`flex gap-3 text-sm ${s.completed_at ? "text-gray-400" : "text-gray-800"}`}>
                        <span className={`w-6 h-6 shrink-0 rounded-full flex items-center justify-center text-xs font-semibold ${s.completed_at ? "bg-gray-900 text-white" : s === next ? "border-2 border-gray-900" : "bg-gray-100"}`}>
                          {s.completed_at ? "✓" : i + 1}
                        </span>
                        <span className="min-w-0"><span className="font-medium">{p.pickup ? "Pick up" : "Drop off"}</span> · {p.address}</span>
                      </li>
                    );
                  })}
                </ol>
              </div>
            )}

            {upcoming.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold text-gray-900 mb-3">Later</h3>
                <ul className="space-y-2 text-sm">
                  {upcoming.map((t) => (
                    <li key={t.id} className="flex justify-between gap-3">
                      <span className="font-medium text-gray-900">{t.reference}</span>
                      <span className="text-gray-500">{t.scheduled_start ? new Date(t.scheduled_start).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }) : t.status}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <h3 className="text-sm font-semibold text-gray-900 mb-1">Location</h3>
              <p className="text-xs text-gray-500 mb-3">
                {sharing && lastShared
                  ? `Last shared ${lastShared.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}${lastAccuracy != null ? ` · ${formatAccuracy(lastAccuracy)}` : ""}`
                  : sharing ? "Sharing starts with your next position." : "Not shared while you're offline."}
              </p>
              <button onClick={reportNow} className="w-full h-12 rounded-xl bg-gray-100 text-sm font-semibold text-gray-900 flex items-center justify-center gap-2 active:scale-[0.99]">
                <MapPin size={16} /> Send my location now
              </button>
              {reportNote && <p className="text-xs text-gray-500 mt-2">{reportNote}</p>}
            </div>
          </div>
        )}
      </BottomSheet>

      {/* Menu */}
      {menuOpen && (
        <div className="fixed inset-0 z-[1100] bg-black/40 overlay-in" onClick={() => setMenuOpen(false)}>
          <div className="absolute left-0 top-0 bottom-0 w-72 bg-white p-5 flex flex-col drawer-in" style={{ paddingTop: "max(env(safe-area-inset-top), 20px)" }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between mb-8">
              <div>
                <div className="w-14 h-14 rounded-full bg-gray-900 text-white flex items-center justify-center text-xl font-semibold mb-3">{(firstName || "D")[0].toUpperCase()}</div>
                <div className="text-lg font-bold text-gray-900">{user?.first_name ? `${user.first_name} ${user.last_name || ""}` : user?.username}</div>
                <div className="text-sm text-gray-500">Driver · Ascent Transport</div>
              </div>
              <button onClick={() => setMenuOpen(false)} className="text-gray-400" aria-label="Close menu"><X size={22} /></button>
            </div>
            <nav className="space-y-1 text-[15px] font-medium">
              <button onClick={() => { setMenuOpen(false); load(); }} className="w-full flex items-center gap-3 px-3 py-3.5 rounded-xl hover:bg-gray-50 text-gray-900"><RefreshCw size={19} /> Refresh trips</button>
              <Link to="/dashboard?full=1" className="flex items-center gap-3 px-3 py-3.5 rounded-xl hover:bg-gray-50 text-gray-900"><Monitor size={19} /> Full site</Link>
              <button onClick={logout} className="w-full flex items-center gap-3 px-3 py-3.5 rounded-xl hover:bg-gray-50 text-red-600"><LogOut size={19} /> Sign out</button>
            </nav>
          </div>
        </div>
      )}

      {/* SOS */}
      {sosStep !== "idle" && (
        <div className="fixed inset-0 z-[1200] bg-black/60 flex items-end overlay-in">
          <div className="w-full bg-white rounded-t-[24px] p-6 space-y-4 rise-in" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 24px)" }}>
            <div className="w-14 h-14 rounded-full bg-red-100 flex items-center justify-center mx-auto"><Siren className="text-red-600" size={28} /></div>
            {sosStep === "sent" ? (
              <>
                <h2 className="text-[22px] font-bold text-center text-gray-900">SOS sent</h2>
                <p className="text-[15px] text-gray-600 text-center">Dispatch has been alerted with your location and will contact you. If you're in danger, call 999 or 112.</p>
                <button onClick={() => setSosStep("idle")} className="w-full h-14 rounded-xl bg-gray-950 text-white font-semibold">Close</button>
              </>
            ) : (
              <>
                <h2 className="text-[22px] font-bold text-center text-gray-900">Send an SOS?</h2>
                <p className="text-[15px] text-gray-600 text-center">Everyone in dispatch is alerted at once with your location.</p>
                <SlideToConfirm label="Slide to send SOS" tone="red" onConfirm={sendSos} disabled={sosStep === "sending"} />
                <button onClick={() => setSosStep("idle")} className="w-full h-12 text-gray-600 font-medium">Cancel</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Chat about the shipment */}
      {chatFor && (
        <div className="fixed inset-0 z-[1150] bg-white flex flex-col rise-in" style={{ paddingTop: "max(env(safe-area-inset-top), 12px)" }}>
          <div className="flex items-center gap-2 px-3 pb-3 border-b">
            <button onClick={() => setChatFor(null)} className="w-10 h-10 rounded-full flex items-center justify-center text-gray-900" aria-label="Back"><ChevronLeft size={24} /></button>
            <div>
              <div className="font-bold text-gray-900">Messages</div>
              <div className="text-xs text-gray-500">{chatFor.code} · customer and dispatch</div>
            </div>
          </div>
          <div className="flex-1 min-h-0 p-3 flex flex-col" style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}>
            <ShipmentChat shipmentId={chatFor.id} height="flex-1 min-h-0" />
          </div>
        </div>
      )}

      {podStop && (
        <ProofOfDeliveryModal
          trip={trip}
          stop={podStop}
          onClose={() => setPodStop(null)}
          onDone={() => {
            setPodStop(null);
            load();
          }}
        />
      )}
    </div>
  );
}
