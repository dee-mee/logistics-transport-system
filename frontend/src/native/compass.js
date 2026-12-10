import { useEffect, useRef, useState } from "react";

// Which way the phone is facing (0 = north), from its compass.
//
// Android Chrome gives it through "deviceorientationabsolute"; iPhone Safari through
// webkitCompassHeading, after the driver allows it from a tap (see askCompassPermission).
// With the phone in a dashboard mount facing forward, this is the way the truck faces,
// which is what we show while it's parked or crawling and GPS can't tell direction.

/** iPhone needs a tap before it shares the compass. Call from a button handler. */
export async function askCompassPermission() {
  const D = window.DeviceOrientationEvent;
  if (D && typeof D.requestPermission === "function") {
    try {
      return (await D.requestPermission()) === "granted";
    } catch {
      return false;
    }
  }
  return true;
}

function screenAngle() {
  const a = window.screen?.orientation?.angle ?? window.orientation ?? 0;
  return Number(a) || 0;
}

/** Compass heading in degrees, smoothed, or null when the phone has no compass. */
export function useCompass(enabled = true) {
  const [heading, setHeading] = useState(null);
  const smooth = useRef(null);
  const last = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const onReading = (e) => {
      let h = null;
      if (typeof e.webkitCompassHeading === "number") h = e.webkitCompassHeading; // iPhone: already compass degrees
      else if (e.absolute && typeof e.alpha === "number") h = 360 - e.alpha; // Android: alpha counts anticlockwise
      if (h == null || Number.isNaN(h)) return;
      h = (h + screenAngle() + 360) % 360;
      // low-pass filter, going the short way round 0/360
      if (smooth.current == null) smooth.current = h;
      else {
        const diff = ((h - smooth.current) % 360 + 540) % 360 - 180;
        smooth.current = (smooth.current + diff * 0.15 + 360) % 360;
      }
      const now = performance.now();
      if (now - last.current > 150) { // ~6 updates a second is plenty for the map
        last.current = now;
        // only report a real turn (3° or more): the sensor jitters by a degree or two at rest
        const next = Math.round(smooth.current);
        setHeading((cur) => (cur == null || Math.abs(((next - cur) % 360 + 540) % 360 - 180) >= 3 ? next : cur));
      }
    };
    const type = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
    window.addEventListener(type, onReading, true);
    return () => window.removeEventListener(type, onReading, true);
  }, [enabled]);

  return heading;
}

// Latest compass reading for code outside React (the background location sender).
let latest = null;
let listening = false;
function startGlobalCompass() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const type = "ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation";
  window.addEventListener(type, (e) => {
    let h = null;
    if (typeof e.webkitCompassHeading === "number") h = e.webkitCompassHeading;
    else if (e.absolute && typeof e.alpha === "number") h = 360 - e.alpha;
    if (h != null && !Number.isNaN(h)) latest = { heading: (h + screenAngle() + 360) % 360, at: Date.now() };
  }, true);
}

/** The phone's compass heading from the last few seconds, or null. */
export function latestCompassHeading() {
  startGlobalCompass();
  return latest && Date.now() - latest.at < 5000 ? latest.heading : null;
}
