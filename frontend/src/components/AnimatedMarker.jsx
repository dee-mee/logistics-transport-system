import { useEffect, useRef, useState } from "react";
import { Marker } from "react-leaflet";

const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * A Leaflet marker that glides to its new position instead of jumping, so a truck
 * reporting every few seconds moves smoothly across the map. Big jumps (a truck that was
 * offline for a while) are applied instantly rather than animated across the city.
 */
export default function AnimatedMarker({ position, duration = 1500, children, ...props }) {
  const markerRef = useRef(null);
  const frame = useRef(null);
  // Leaflet is told the first position only; later moves are animated through the ref
  const [initial] = useState(position);
  const [lat, lng] = position;

  useEffect(() => {
    const marker = markerRef.current;
    if (!marker) return;
    const from = marker.getLatLng();
    const to = { lat, lng };
    cancelAnimationFrame(frame.current);

    const far = Math.abs(from.lat - to.lat) > 0.05 || Math.abs(from.lng - to.lng) > 0.05; // ~5 km
    if (far || document.visibilityState !== "visible") {
      marker.setLatLng(to);
      return;
    }
    const start = performance.now();
    const step = (now) => {
      const t = Math.min((now - start) / duration, 1);
      const k = ease(t);
      marker.setLatLng([from.lat + (to.lat - from.lat) * k, from.lng + (to.lng - from.lng) * k]);
      if (t < 1) frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame.current);
  }, [lat, lng, duration]);

  return (
    <Marker ref={markerRef} position={initial} {...props}>
      {children}
    </Marker>
  );
}
