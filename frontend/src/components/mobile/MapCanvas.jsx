import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, Marker, Polyline, useMap } from "react-leaflet";
import L from "leaflet";
import { LocateFixed } from "lucide-react";

// Pins for the phone screens. Drawn as HTML so they stay crisp and take the brand colours.
const ICONS = {
  pickup: () => L.divIcon({ className: "", html: '<div class="map-pin-pickup"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }),
  dropoff: () => L.divIcon({ className: "", html: '<div class="map-pin-dropoff"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }),
  me: () => L.divIcon({ className: "", html: '<div class="map-pin-me"><span></span></div>', iconSize: [22, 22], iconAnchor: [11, 11] }),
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
 * Navigation camera: street zoom with the road ahead of the truck in view, gliding as it
 * moves. Dragging the map pauses it
 * until "Re-centre" is pressed.
 */
function Follow({ follow, bottomPad, topPad = 0, followingRef, onFollowingChange, recenterRef }) {
  const map = useMap();
  useEffect(() => {
    const stop = (e) => {
      if (!e.originalEvent && e.type !== "dragstart") return;
      followingRef.current = false;
      onFollowingChange?.(false);
    };
    map.on("dragstart", stop);
    map.on("zoomstart", stop);
    return () => { map.off("dragstart", stop); map.off("zoomstart", stop); };
  }, [map, followingRef, onFollowingChange]);

  const place = (animate) => {
    if (!follow) return;
    const zoom = 17;
    const size = map.getSize();
    const top = topPad;
    const visible = size.y - bottomPad - top;
    // Look-ahead: the map stays north-up, so shift the truck away from where the road goes
    // next and the road in front of it fills the visible part of the screen.
    const h = ((follow.lookHeading ?? follow.heading ?? 0) * Math.PI) / 180;
    const reach = Math.min(visible, size.x) * 0.3;
    const truckScreen = L.point(size.x / 2 - Math.sin(h) * reach, top + visible / 2 + Math.cos(h) * reach);
    const truckPx = map.project([follow.lat, follow.lng], zoom);
    const center = map.unproject(truckPx.subtract(truckScreen.subtract(L.point(size.x / 2, size.y / 2))), zoom);
    map.setView(center, zoom, { animate, duration: 0.9, easeLinearity: 0.25, noMoveStart: true });
  };
  recenterRef.current = () => {
    followingRef.current = true;
    onFollowingChange?.(true);
    place(true);
  };
  useEffect(() => {
    if (follow && followingRef.current) place(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follow?.lat, follow?.lng, Math.round((follow?.lookHeading ?? follow?.heading ?? 0) / 20), bottomPad, topPad]);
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

/**
 * Full-screen map behind the phone screens.
 * pins: [{ id, kind: 'truck'|'pickup'|'dropoff'|'me', lat, lng }]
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
  // follow = { lat, lng, heading, lookHeading }: navigation camera instead of fitting everything in view
  const followingRef = useRef(true);
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    if (follow) { followingRef.current = true; setFollowing(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!follow]);
  const recenter = useRef(() => {});
  const icons = useMemo(() => ({ pickup: ICONS.pickup(), dropoff: ICONS.dropoff(), me: ICONS.me() }), []);
  const valid = pins.filter((p) => p && p.lat != null && p.lng != null && !Number.isNaN(Number(p.lat)));
  const points = [...valid.map((p) => [Number(p.lat), Number(p.lng)]), ...(route || [])];

  return (
    <div className="absolute inset-0 map-soft">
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
            <Marker key={p.id} position={[Number(p.lat), Number(p.lng)]} icon={icons[p.kind] || icons.dropoff} />
          )
        )}
        {follow ? (
          <Follow follow={follow} bottomPad={bottomPad} topPad={topPad} followingRef={followingRef} onFollowingChange={setFollowing} recenterRef={recenter} />
        ) : (
          <Fit points={points} bottomPad={bottomPad} fitKey={fitKey} recenterRef={recenter} />
        )}
      </MapContainer>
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
