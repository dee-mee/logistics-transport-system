import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, Marker, Polyline, useMap } from "react-leaflet";
import L from "leaflet";
import { LocateFixed } from "lucide-react";

// Pins for the phone screens. Drawn as HTML so they stay crisp and take the brand colours.
const ICONS = {
  // Map pins: a teardrop whose tip sits on the place, with what happens there inside
  pickup: () => L.divIcon({
    className: "",
    html: `<div class="map-pin pickup"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg></div>`,
    iconSize: [34, 42], iconAnchor: [17, 40],
  }),
  dropoff: () => L.divIcon({
    className: "",
    html: `<div class="map-pin dropoff"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg></div>`,
    iconSize: [34, 42], iconAnchor: [17, 40],
  }),
  me: () => L.divIcon({ className: "", html: '<div class="map-pin-me"><span></span></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
  // The customer: a small shaded figure standing on the spot (same 3D style as the truck)
  you: () => L.divIcon({
    className: "",
    html: `<div class="map-person"><svg viewBox="0 0 40 56" width="34" height="48">
      <defs>
        <radialGradient id="pHead" cx="38%" cy="32%" r="70%"><stop offset="0" stop-color="#5eead4"/><stop offset=".55" stop-color="#0E9384"/><stop offset="1" stop-color="#075e55"/></radialGradient>
        <linearGradient id="pBody" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#14b8a6"/><stop offset=".45" stop-color="#0E9384"/><stop offset="1" stop-color="#064e47"/></linearGradient>
      </defs>
      <ellipse cx="20" cy="51" rx="11" ry="3.5" fill="rgba(0,0,0,.28)"/>
      <path d="M8 46c0-9 5.4-15 12-15s12 6 12 15c0 2.2-1.8 4-4 4H12c-2.2 0-4-1.8-4-4Z" fill="url(#pBody)" stroke="#fff" stroke-width="2.2"/>
      <circle cx="20" cy="17" r="10" fill="url(#pHead)" stroke="#fff" stroke-width="2.2"/>
      <ellipse cx="16.5" cy="13" rx="3.2" ry="2" fill="#fff" opacity=".45"/>
    </svg></div>`,
    iconSize: [34, 48], iconAnchor: [17, 46],
  }),
};

// Top-down truck drawn for this app (cab at the top = facing north), rotated to its heading.
const TRUCK_TOP = `<svg viewBox="0 0 28 56" width="22" height="44">
  <rect x="3" y="15" width="22" height="39" rx="3" fill="#f8fafc" stroke="#111" stroke-width="1.6"/>
  <line x1="7" y1="22" x2="21" y2="22" stroke="#cbd5e1" stroke-width="1.2"/>
  <line x1="7" y1="46" x2="21" y2="46" stroke="#cbd5e1" stroke-width="1.2"/>
  <rect x="4" y="2" width="20" height="14" rx="5" fill="#111"/>
  <rect x="7" y="4.5" width="14" height="4.5" rx="1.5" fill="#7dd3fc" opacity=".9"/>
  <rect x="1.5" y="6" width="2.5" height="3" rx="1" fill="#111"/><rect x="24" y="6" width="2.5" height="3" rx="1" fill="#111"/>
</svg>`;

/**
 * A truck on the map that faces where it's going. Heading comes from the GPS when given,
 * otherwise from the direction between its last two positions. It glides between fixes.
 */
export function VehicleMarker({ position, heading = null, zIndexOffset = 500 }) {
  const ref = useRef(null);
  const prev = useRef(null);
  const angle = useRef(heading ?? 0);
  const icon = useMemo(() => L.divIcon({
    className: "glide",
    html: `<div class="map-vehicle">${TRUCK_TOP}</div>`,
    iconSize: [48, 48], iconAnchor: [24, 24],
  }), []);

  if (heading != null) angle.current = heading;
  else if (prev.current) {
    const [a, b] = [prev.current, position];
    const moved = Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) > 0.00005;
    if (moved) {
      const y = Math.sin(((b[1] - a[1]) * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180);
      const x = Math.cos((a[0] * Math.PI) / 180) * Math.sin((b[0] * Math.PI) / 180)
        - Math.sin((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.cos(((b[1] - a[1]) * Math.PI) / 180);
      angle.current = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    }
  }
  prev.current = position;

  useEffect(() => {
    const el = ref.current?.getElement()?.querySelector(".map-vehicle");
    if (el) el.style.setProperty("--heading", `${angle.current}deg`);
  });
  return <Marker ref={ref} position={position} icon={icon} zIndexOffset={zIndexOffset} />;
}

/**
 * Navigation camera: the truck sits at the centre of the (rotated) map, at street zoom,
 * gliding as it moves. While following, Leaflet's own dragging is off (it can't drag a
 * rotated map); touching the map hands control back to the driver, north-up.
 */
function Follow({ follow, following, layoutKey }) {
  const map = useMap();
  useEffect(() => {
    if (following) map.dragging.disable();
    else map.dragging.enable();
    return () => map.dragging.enable();
  }, [map, following]);

  // the container changes size when the view rotates: let Leaflet re-measure first
  useEffect(() => {
    map.invalidateSize({ pan: false });
    if (follow && following) map.setView([follow.lat, follow.lng], 17, { animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // re-centre only for a real move (4 m or more), so the camera never chases GPS wobble
  const centred = useRef(null);
  useEffect(() => {
    if (!follow || !following) { centred.current = null; return; }
    const here = L.latLng(follow.lat, follow.lng);
    if (centred.current && centred.current.distanceTo(here) < 4) return;
    centred.current = here;
    map.setView(here, 17, { animate: true, duration: 1, easeLinearity: 0.5, noMoveStart: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow?.lat, follow?.lng, following]);
  return null;
}

function Fit({ points, bottomPad, fitKey, recenterRef }) {
  const map = useMap();
  const fit = () => {
    const valid = points.filter(Boolean);
    if (!valid.length) return;
    // smooth camera glide, like a ride-hailing app re-framing the trip
    const opts = { paddingTopLeft: [48, 110], paddingBottomRight: [48, bottomPad + 36], maxZoom: 16, duration: 0.9, easeLinearity: 0.2 };
    if (valid.length === 1) {
      // a lone pin sits in the visible part of the map, above the sheet
      const p = L.latLng(valid[0]);
      map.flyToBounds(L.latLngBounds([p, p]), { ...opts, maxZoom: 15 });
    } else {
      map.flyToBounds(L.latLngBounds(valid), opts);
    }
  };
  recenterRef.current = fit;
  useEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey, bottomPad > 0]);
  return null;
}

const TILT_DEG = 32; // gentle 3D lean, road ahead recedes into the distance

/**
 * Turn the map by the shortest way round (359° -> 1° is a 2° turn, not 358°).
 * Small changes are ignored: 6° while moving, 15° while stopped (when only the compass,
 * which wobbles, says which way we face).
 */
function useUnwrappedAngle(target, minStep = 6) {
  const angle = useRef(target ?? 0);
  if (target != null) {
    const diff = ((target - angle.current) % 360 + 540) % 360 - 180;
    if (Math.abs(diff) > minStep) angle.current += diff;
  }
  return angle.current;
}

/**
 * Full-screen map behind the phone screens.
 * pins: [{ id, kind: 'truck'|'pickup'|'dropoff'|'me'|'you', lat, lng, heading? }]
 * ('me' is the driver's own truck; 'you' is the customer, drawn as a small person)
 * route: [[lat, lng], ...] drawn as the road line; fitKey: change it to re-frame the map.
 */
function useDark() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const mo = new MutationObserver(() => setDark(document.documentElement.classList.contains("dark")));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

export default function MapCanvas({ pins = [], route = null, fitKey = "", bottomPad = 0, topPad = 0, center = [-1.2864, 36.8172], follow = null }) {
  const dark = useDark();
  // follow = { lat, lng, heading }: heading-up navigation instead of fitting everything in view
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    if (follow) setFollowing(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!follow]);
  const recenter = useRef(() => {});
  const rotated = !!follow && following;

  // Size of the screen area, to work out the rotating square that always covers it
  const outer = useRef(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setBox({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(outer.current);
    return () => ro.disconnect();
  }, []);
  const bearing = useUnwrappedAngle(follow?.heading, follow?.moving === false ? 15 : 6);

  // Truck low in the visible area; the map turns (and leans back) around it
  let frame = null;
  if (rotated && box.w) {
    const px = box.w / 2;
    const py = topPad + (box.h - bottomPad - topPad) * 0.74;
    const reach = Math.max(Math.hypot(px, py), Math.hypot(px, box.h - py));
    const side = Math.ceil(reach * 2 * 1.45); // extra for the tilt
    frame = {
      left: px - side / 2, top: py - side / 2, width: side, height: side,
      transform: `perspective(${Math.round(box.h * 1.6)}px) rotateX(${TILT_DEG}deg) rotate(${-bearing}deg)`,
      transformOrigin: "50% 50%",
      transition: "transform 1s cubic-bezier(0.25, 0.1, 0.25, 1)",
    };
  }
  const layoutKey = frame ? `${frame.width}x${Math.round(frame.top)}` : "flat";

  // Touching the map while navigating: straighten up and let the driver look around
  const touch = useRef(null);
  const onPointerDown = (e) => { if (rotated) touch.current = { x: e.clientX, y: e.clientY }; };
  const onPointerMove = (e) => {
    if (!touch.current) return;
    if (Math.hypot(e.clientX - touch.current.x, e.clientY - touch.current.y) > 10) {
      touch.current = null;
      setFollowing(false);
    }
  };
  const onPointerUp = () => { touch.current = null; };
  if (follow) recenter.current = () => setFollowing(true);
  const icons = useMemo(() => ({ pickup: ICONS.pickup(), dropoff: ICONS.dropoff(), me: ICONS.me(), you: ICONS.you() }), []);
  const valid = pins.filter((p) => p && p.lat != null && p.lng != null && !Number.isNaN(Number(p.lat)));
  const points = [...valid.map((p) => [Number(p.lat), Number(p.lng)]), ...(route || [])];

  return (
    <div ref={outer} className="absolute inset-0 map-soft overflow-hidden"
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <div className={`absolute ${frame ? "" : "inset-0"}`} style={frame || undefined}>
      <MapContainer center={center} zoom={12} zoomControl={false} attributionControl={false} zoomSnap={0.25}
        wheelPxPerZoomLevel={90} className="h-full w-full">
        {/* Quiet grey basemap so the route and pins carry the screen */}
        <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
        {route && route.length > 1 && (
          <>
            <Polyline positions={route} pathOptions={{ color: dark ? "#0b0f19" : "#ffffff", weight: follow ? 14 : 9, opacity: 0.9, className: "route-in" }} />
            <Polyline positions={route} pathOptions={{ color: follow ? "#1A73E8" : dark ? "#ffffff" : "#111111", weight: follow ? 9 : 5, opacity: 1, className: "route-in" }} />
          </>
        )}
        {follow && <VehicleMarker position={[follow.lat, follow.lng]} heading={follow.heading} zIndexOffset={1000} />}
        {valid.map((p) =>
          p.kind === "truck" || p.kind === "me" ? (
            <VehicleMarker key={p.id} position={[Number(p.lat), Number(p.lng)]} heading={p.heading ?? null} />
          ) : (
            <Marker key={p.id} position={[Number(p.lat), Number(p.lng)]} icon={icons[p.kind] || icons.dropoff} zIndexOffset={p.kind === "you" ? 800 : 0} />
          )
        )}
        {follow ? (
          <Follow follow={follow} following={following} layoutKey={layoutKey} />
        ) : (
          <Fit points={points} bottomPad={bottomPad} fitKey={fitKey} recenterRef={recenter} />
        )}
      </MapContainer>
      </div>
      <div className="absolute right-3 z-[500] transition-[bottom] duration-300" style={{ bottom: bottomPad + 12 }}>
        {follow && !following ? (
          <button onClick={() => recenter.current()} className="h-12 px-5 rounded-full bg-white shadow-lg flex items-center gap-2 text-gray-900 font-semibold text-sm active:scale-95">
            <LocateFixed size={18} /> Re-centre
          </button>
        ) : (
          <button onClick={() => recenter.current()} title="Re-centre map"
            className="w-12 h-12 rounded-full bg-white shadow-lg flex items-center justify-center text-gray-700 active:scale-95">
            <LocateFixed size={20} />
          </button>
        )}
      </div>
      <div className="absolute left-2 z-[500] text-[10px] text-gray-500/80 transition-[bottom] duration-300" style={{ bottom: bottomPad + 4 }}>
        © OpenStreetMap
      </div>
    </div>
  );
}
