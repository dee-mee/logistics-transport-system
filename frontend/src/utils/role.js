// The user's role in their current organization. `user.role` is a legacy account-level
// field that can lag behind (e.g. a manager whose account role is still "customer").
export function roleOf(user) {
  if (!user) return null;
  if (user.is_superuser || user.is_staff) return user.current_organization_role || "admin";
  return user.current_organization_role || user.role || null;
}

// Phones (and the installed app) get the map-first screens; matches the phone sign-in.
export const PHONE_QUERY = "(max-width: 1023px)";
export const isPhoneScreen = () => typeof window !== "undefined" && window.matchMedia(PHONE_QUERY).matches;

/** Where someone lands after signing in: their phone screen, or the dashboard. */
export function homePathFor(user, { nativeApp = false } = {}) {
  const role = roleOf(user);
  if (role === "driver" && (nativeApp || isPhoneScreen())) return "/driver";
  if (role === "customer" && isPhoneScreen()) return "/home";
  return "/dashboard";
}

export const STAFF_ROLES = ["owner", "admin", "manager", "dispatcher"];
export const isStaff = (user) => STAFF_ROLES.includes(roleOf(user));
export const canDispatch = (user) => ["owner", "admin", "dispatcher"].includes(roleOf(user));

// Best-effort current position; resolves to {} when unavailable so callers never block on it.
// A fix this close is as good as phone GPS gets; stop waiting once we have one
export const GOOD_ACCURACY_M = 30;
// Worse than this is a Wi-Fi / network guess, not GPS
export const ROUGH_ACCURACY_M = 200;

const FALLBACK_MAX_AGE_MS = 10 * 60 * 1000;

// Rough size of a city: what an internet-address lookup really knows
export const CITY_LEVEL_ACCURACY_M = 20000;

/**
 * Some browsers (e.g. Brave on Linux) have no Wi-Fi/GPS location and fall back to
 * looking up the internet connection's address, which returns a city's official
 * centre point (Nairobi: -1.2841, 36.8155) with a meaningless "1 m" accuracy. Real
 * measurements carry 6+ decimals and wobble; a lookup is rounded to 4 or fewer.
 */
export function looksLikeCityLookup(lat, lng) {
  const roundedTo4 = (x) => Math.abs(x * 1e4 - Math.round(x * 1e4)) < 1e-6;
  return roundedTo4(lat) && roundedTo4(lng);
}

/** The accuracy to trust for a reading, in metres. */
export function trustedAccuracy(lat, lng, reported) {
  if (looksLikeCityLookup(lat, lng)) return CITY_LEVEL_ACCURACY_M;
  return reported != null ? Math.round(reported) : undefined;
}

function toPosition(pos) {
  const c = pos.coords;
  return {
    lat: c.latitude.toFixed(6),
    lng: c.longitude.toFixed(6),
    accuracy_m: trustedAccuracy(c.latitude, c.longitude, c.accuracy),
    speed_kmh: c.speed != null && c.speed >= 0 ? (c.speed * 3.6).toFixed(1) : undefined,
    heading_deg: c.heading != null && !Number.isNaN(c.heading) ? c.heading.toFixed(1) : undefined,
  };
}

/**
 * The driver's position right now. The first reading a device gives is often a rough
 * Wi-Fi/network guess; GPS sharpens over a few seconds. So listen for up to `timeout`
 * ms, keep the most precise reading, and stop early once it's GPS-grade. If nothing
 * fresh arrives, fall back to the device's own recent position (last 10 minutes).
 *
 * Resolves the position, or {error} with one of: insecure, unsupported, denied,
 * unavailable, timeout. Pass that to locationErrorMessage() for the driver.
 */
export function currentPosition(timeout = 10000) {
  return new Promise((resolve) => {
    // Browsers only allow location on https:// pages and on localhost
    if (typeof window !== "undefined" && window.isSecureContext === false) return resolve({ error: "insecure" });
    if (!navigator.geolocation) return resolve({ error: "unsupported" });

    let best = null;
    let lastError = null;
    let done = false;
    let watchId = null;

    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      resolve(result);
    };

    const fallback = () => {
      if (best) return finish(toPosition(best));
      if (lastError === 1) return finish({ error: "denied" });
      // nothing fresh in time: accept the device's recent position, network-based is fine
      navigator.geolocation.getCurrentPosition(
        (pos) => finish(toPosition(pos)),
        (err) => finish({ error: err.code === 1 ? "denied" : err.code === 2 ? "unavailable" : lastError === 2 ? "unavailable" : "timeout" }),
        { enableHighAccuracy: false, maximumAge: FALLBACK_MAX_AGE_MS, timeout: 8000 }
      );
    };

    const timer = setTimeout(() => {
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      watchId = null;
      fallback();
    }, timeout);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const acc = (p) => trustedAccuracy(p.coords.latitude, p.coords.longitude, p.coords.accuracy) ?? Infinity;
        if (!best || acc(pos) < acc(best)) best = pos;
        if (acc(pos) <= GOOD_ACCURACY_M) finish(toPosition(best));
      },
      (err) => {
        lastError = err.code;
        if (err.code === 1) finish({ error: "denied" }); // permission denied: no point waiting
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout }
    );
  });
}

/** What to tell the driver when currentPosition() gave no position. */
export function locationErrorMessage(error) {
  switch (error) {
    case "insecure":
      return `Location only works on a secure address. This page is open at ${window.location.origin}; open it at https://… (for testing, start the app with npm run dev:https), or use the driver phone app.`;
    case "denied":
      return "Location is blocked for this site. Click the lock icon next to the address bar, set Location to Allow, then try again. On a phone, also check that the browser itself has location permission.";
    case "unavailable":
      return "This device couldn't work out where it is. Turn on Location (or GPS) in the device settings; on a computer, turn on Wi-Fi so it can estimate a position.";
    case "unsupported":
      return "This browser can't share location. Use Chrome, Safari or the driver phone app.";
    default:
      return "Getting your location took too long. Move somewhere with a clearer sky or turn on Wi-Fi, then try again.";
  }
}

/** "within 12 m" / "within 3.2 km" */
export function formatAccuracy(metres) {
  if (metres == null) return "";
  if (metres >= CITY_LEVEL_ACCURACY_M) return "city-level only, from your internet connection";
  return metres >= 1000 ? `within ${(metres / 1000).toFixed(1)} km` : `within ${Math.round(metres)} m`;
}

export function apiError(err, fallback = "Something went wrong") {
  const data = err?.response?.data;
  if (!data) return err?.customMessage || fallback;
  if (typeof data === "string") return fallback;
  if (data.error) return data.error;
  if (data.detail) return data.detail;
  return Object.values(data).flat().join(" ") || fallback;
}

// "in 1h 25m" style duration for ETAs
export function formatDuration(minutes) {
  if (minutes == null) return "";
  if (minutes < 1) return "any minute now";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h}h ${m}m` : `${m} min`;
}

// Arrival time, with the day when it isn't today
export function formatEta(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}
