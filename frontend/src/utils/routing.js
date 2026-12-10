import client from "../api/client";

// Road routing for trucks.
//
// The backend plans on the truck road network and keeps routes off roads trucks may not
// use (such as the Nairobi Expressway), so every map in the app draws the same routes the
// Route Planner measures. See backend/routes/road_network.py.
const cache = new Map();

/**
 * Road-snapped truck route through an ordered list of [lat, lng] points.
 * Resolves to an array of [lat, lng], or null when no road route is available
 * (callers draw straight lines in that case).
 */
export async function fetchTruckRoute(points) {
  const info = await fetchTruckRouteInfo(points);
  return info ? info.shape : null;
}

/**
 * Same, with the road distance, driving time and turn-by-turn steps:
 * { shape, km, minutes, steps: [{ instruction, type, km, street, at }] }, or null.
 */
export async function fetchTruckRouteInfo(points) {
  if (!points || points.length < 2) return null;
  const clean = points.map(([lat, lng]) => [Number(Number(lat).toFixed(6)), Number(Number(lng).toFixed(6))]);
  const key = JSON.stringify(clean);
  if (cache.has(key)) return cache.get(key);

  const request = client
    .post("/routes/road-route/", { points: clean })
    .then((res) => (res.data?.on_roads ? { shape: res.data.shape, km: res.data.km, minutes: res.data.minutes, steps: res.data.steps || [] } : null))
    .catch(() => null);

  cache.set(key, request);
  const route = await request;
  if (!route) cache.delete(key); // retry next time instead of caching a failure
  return route;
}
