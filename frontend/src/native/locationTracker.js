import { latestCompassHeading } from "./compass";
import { createGpsFilter } from "./gpsFilter";
import { registerPlugin } from "@capacitor/core";
import client from "../api/client";
import { isNativeApp } from "./platform";
import { locationErrorMessage, trustedAccuracy } from "../utils/role";

// Continuous driver location sharing, like a ride-hailing driver app.
//
// In the phone app this uses a background location service (with the persistent
// "sharing location" notification Android requires), so tracking carries on with the
// screen locked. In a browser it uses watchPosition, which stops when the tab sleeps.
//
// To keep battery and data use down, positions are sent
//   - every MOVING_INTERVAL_MS while the truck is moving (moved > MIN_MOVE_M), and
//   - every PARKED_INTERVAL_MS as a heartbeat while it is parked.

const MOVING_INTERVAL_MS = 15 * 1000;
const PARKED_INTERVAL_MS = 2 * 60 * 1000;
const MIN_MOVE_M = 25;
// Readings worse than this are Wi-Fi/network guesses. Don't let one replace a good GPS
// position on the map, unless nothing better has come for a while.
const ROUGH_ACCURACY_M = 200;

const BackgroundGeolocation = registerPlugin("BackgroundGeolocation");

function metersBetween(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function createSender(onSent, onError) {
  let last = null; // { lat, lng, accuracy, at }
  let sending = false;

  return async function maybeSend(fix) {
    const now = Date.now();
    if (sending) return;
    const rough = fix.accuracy != null && fix.accuracy > ROUGH_ACCURACY_M;
    if (rough && last && last.accuracy != null && last.accuracy <= ROUGH_ACCURACY_M && now - last.at < PARKED_INTERVAL_MS) {
      return; // keep the good GPS position rather than jumping to a network guess
    }
    if (last) {
      const moved = metersBetween(last, fix);
      const since = now - last.at;
      const due = moved >= MIN_MOVE_M ? since >= MOVING_INTERVAL_MS : since >= PARKED_INTERVAL_MS;
      if (!due) return;
    }
    sending = true;
    try {
      await client.post("/tracking/location-pings/report_location/", {
        lat: fix.lat.toFixed(6),
        lng: fix.lng.toFixed(6),
        accuracy_m: fix.accuracy != null ? Math.round(fix.accuracy) : undefined,
        speed_kmh: fix.speed != null && fix.speed >= 0 ? (fix.speed * 3.6).toFixed(1) : undefined,
        heading_deg: headingFor(fix),
        address: "Live location",
      });
      last = { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, at: now };
      onSent?.(new Date(now), fix.accuracy);
    } catch (err) {
      onError?.(err);
    } finally {
      sending = false;
    }
  };
}

// Which way the truck faces: GPS course while driving, the phone's compass when parked
// (GPS can't tell direction without movement).
function headingFor(fix) {
  const moving = fix.speed != null && fix.speed >= 2;
  const course = fix.bearing != null && !Number.isNaN(fix.bearing) ? fix.bearing : null;
  const heading = moving && course != null ? course : latestCompassHeading() ?? course;
  return heading != null ? Number(heading).toFixed(1) : undefined;
}

/**
 * Start sharing. Returns a function that stops it.
 * onSent(date) after each successful upload; onError(err) on failures (e.g. permission denied).
 */
export async function startLocationSharing({ onSent, onError } = {}) {
  const send = createSender(onSent, onError);
  let parkedTimer = null;
  let latest = null;
  // Steady the readings before sending, so a parked truck doesn't hop about (and spin)
  // on the dispatch and customer maps. The reported accuracy stays the phone's own.
  const filter = createGpsFilter();
  const steady = (r) => {
    const f = filter({ lat: r.lat, lng: r.lng, accuracy: r.accuracy, speed: r.speed, heading: r.bearing });
    return { lat: f.lat, lng: f.lng, accuracy: r.accuracy, speed: f.moving ? r.speed : 0, bearing: f.moving ? f.course ?? r.bearing : r.bearing };
  };

  // watchers only fire on movement; resend the last fix as a heartbeat while parked
  const heartbeat = () => {
    parkedTimer = setInterval(() => latest && send(latest), PARKED_INTERVAL_MS);
  };

  if (isNativeApp()) {
    const id = await BackgroundGeolocation.addWatcher(
      {
        backgroundTitle: "Sharing your location with dispatch",
        backgroundMessage: "Live tracking is on while you are on duty.",
        requestPermissions: true,
        stale: false,
        distanceFilter: 10,
      },
      (location, error) => {
        if (error) {
          if (error.code === "NOT_AUTHORIZED") {
            onError?.(new Error("Location permission is off. Turn on 'Allow all the time' for this app in Settings."));
          } else {
            onError?.(error);
          }
          return;
        }
        latest = steady({ lat: location.latitude, lng: location.longitude, accuracy: location.accuracy, speed: location.speed, bearing: location.bearing });
        send(latest);
      }
    );
    heartbeat();
    return () => {
      clearInterval(parkedTimer);
      BackgroundGeolocation.removeWatcher({ id });
    };
  }

  if (window.isSecureContext === false || !navigator.geolocation) {
    onError?.(new Error(locationErrorMessage(window.isSecureContext === false ? "insecure" : "unsupported")));
    return () => {};
  }
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      latest = steady({
        lat: pos.coords.latitude, lng: pos.coords.longitude,
        accuracy: trustedAccuracy(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy),
        speed: pos.coords.speed, bearing: pos.coords.heading,
      });
      send(latest);
    },
    (err) => onError?.(new Error(locationErrorMessage(err.code === 1 ? "denied" : err.code === 2 ? "unavailable" : "timeout"))),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }
  );
  heartbeat();
  return () => {
    clearInterval(parkedTimer);
    navigator.geolocation.clearWatch(watchId);
  };
}

/** Open turn-by-turn navigation to a point: the Google Maps app on phones, the website elsewhere. */
export function navigateTo(lat, lng) {
  const url = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`;
  window.open(url, "_blank", "noopener");
}
