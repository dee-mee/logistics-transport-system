// Helpers for the driver's turn-by-turn view: where on the route the truck is, how far
// the next turn is, and which way it's heading.

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;

/** Metres between two [lat, lng] points. */
export function metres(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Compass bearing (0 = north) from a to b, in degrees. */
export function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Index of the route point closest to `pos`, and how far off the route the truck is (m). */
export function locate(shape, pos) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < shape.length; i++) {
    const d = metres(shape[i], pos);
    if (d < bestD) { bestD = d; best = i; }
  }
  return { index: best, offRouteM: bestD };
}

/** The next turn after route point `index`, with the distance to it along the road (m). */
export function nextTurn(shape, steps, index, pos) {
  const step = (steps || []).find((s) => s.at > index && s.type !== 1 && s.type !== 2 && s.type !== 3);
  if (!step) return null;
  let d = metres(pos, shape[Math.min(index + 1, shape.length - 1)]);
  for (let i = index + 1; i < step.at && i < shape.length - 1; i++) d += metres(shape[i], shape[i + 1]);
  return { ...step, inM: d };
}

/** "300 m", "1.2 km" — rounded the way drivers read them. */
export function formatDistance(m) {
  if (m == null) return "";
  if (m < 50) return "Now";
  if (m < 1000) return `${Math.round(m / 50) * 50} m`;
  return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

/** Arrow to draw for a routing maneuver type. */
export function turnKind(type) {
  if ([9, 23, 18, 20].includes(type)) return "slight-right";
  if ([10, 11].includes(type)) return "right";
  if ([16, 24, 19, 21].includes(type)) return "slight-left";
  if ([14, 15].includes(type)) return "left";
  if ([12, 13].includes(type)) return "uturn";
  if ([26, 27].includes(type)) return "roundabout";
  if ([4, 5, 6].includes(type)) return "arrive";
  if (type === 25) return "merge";
  return "straight";
}
