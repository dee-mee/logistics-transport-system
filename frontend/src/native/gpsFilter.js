// Steadies phone GPS before anything is drawn or recorded.
//
// A phone that isn't moving still reports positions that wander 5-30 m (more indoors or
// between tall buildings). Passed straight to the map, that makes the vehicle hop about,
// spin to face each hop, and the camera bounce after it. This filter:
//   - holds one position while stopped, refining it slowly as better readings arrive;
//   - only switches to "moving" when the phone reports speed, or the readings have clearly
//     left the drift circle twice in a row (a single jump is ignored);
//   - while moving, eases toward each reading instead of jumping, trusting accurate
//     readings more than rough ones;
//   - only changes direction from real travel, never from drift;
//   - while it's still finding you (the first rough Wi-Fi/mast guesses), jumps straight to
//     each better reading instead of easing from the first one;
//   - if it settled on a wrong spot, moves there as soon as several readings agree
//     you're somewhere else.
//
// Same file in RideLine (src/lib/gpsFilter.js) and the logistics app
// (frontend/src/native/gpsFilter.js): keep them in step.

const R = 6371000;
const rad = (d) => (d * Math.PI) / 180;
function metres(a, b) {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function bearing(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

const MOVING_MPS = 1.4;   // ~5 km/h: slower than this counts as stopped
const STOP_MPS = 0.8;     // once moving, drop below this to count as stopped again
const MIN_DRIFT_M = 12;   // the smallest "you're still here" circle
const MAX_DRIFT_M = 45;   // the largest, for very rough readings
const BAD_ACCURACY_M = 80;
const SETTLED_M = 25;     // a reading this accurate ends the "finding you" phase
const SETTLE_MS = 20000;  // ...or this long after the first reading, whatever came

/**
 * Make a filter for one stream of readings.
 * filter(reading) takes { lat, lng, accuracy?, speed? (m/s), heading? (deg), time? }
 * and returns { lat, lng, accuracy, moving, course, time }, where course is the direction
 * of real travel (kept while stopped) or null before any travel.
 */
export function createGpsFilter() {
  let anchor = null;   // where we're parked: { lat, lng, weight }
  let out = null;      // last position handed out
  let course = null;
  let moving = false;
  let outside = 0;     // readings in a row outside the drift circle, each farther than the last
  let lastAway = 0;    // how far the previous reading was from the anchor
  let trail = [];      // recent positions while moving, for a steady direction
  let recent = [];     // last few raw readings, averaged to tell travel from drift
  let firstAt = 0;     // when the first reading came
  let settled = false; // past the "finding you" phase
  let disagree = [];   // readings in a row, while stopped, that put you somewhere else

  return function filter(r) {
    const acc = Math.min(Math.max(Number(r.accuracy) || 20, 3), 200);
    const time = r.time || Date.now();
    const here = [r.lat, r.lng];
    const speed = Number.isFinite(r.speed) && r.speed >= 0 ? r.speed : null;

    // Finding you: the first readings are rough guesses. Take each better one outright,
    // so the first guess can't hold the position back.
    if (!out || (!settled && acc <= out.accuracy)) {
      if (!out) firstAt = time;
      anchor = { lat: r.lat, lng: r.lng, weight: 1 / (acc * acc) };
      out = { lat: r.lat, lng: r.lng, accuracy: acc, moving: false, course: null, time };
      recent = []; outside = 0; lastAway = 0; disagree = [];
      settled = acc <= SETTLED_M;
      return out;
    }
    if (!settled && (acc <= SETTLED_M || time - firstAt > SETTLE_MS)) settled = true;

    // A very rough reading after good ones (e.g. a moment indoors) says nothing useful.
    if (acc > BAD_ACCURACY_M && acc > out.accuracy * 2.5) return out;

    recent = [...recent, here].slice(-4);
    const fromAnchor = metres([anchor.lat, anchor.lng], here);
    const drift = Math.min(Math.max(acc * 1.5, MIN_DRIFT_M), MAX_DRIFT_M);
    // Real travel keeps getting farther away; drift jumps out and back.
    // (a little wobble allowed: GPS noise rides on top of real travel)
    outside = fromAnchor > drift && fromAnchor > lastAway - 3 ? outside + 1 : fromAnchor > drift ? 1 : 0;
    lastAway = fromAnchor;

    const saysMoving = speed != null && speed >= (moving ? STOP_MPS : MOVING_MPS);
    const saysStopped = speed != null && speed < (moving ? STOP_MPS : MOVING_MPS);
    // No speed from the phone: trust distance only when it keeps growing and the average of
    // the last few readings has left too (averaging cancels most of the drift).
    const mean = recent.reduce((a, p) => [a[0] + p[0] / recent.length, a[1] + p[1] / recent.length], [0, 0]);
    const meanAway = recent.length >= 4 ? metres([anchor.lat, anchor.lng], mean) : 0;
    moving = saysMoving
      || (!saysStopped && outside >= 2 && meanAway > drift * 0.8)
      || (moving && !saysStopped && fromAnchor > drift * 0.5);

    if (!moving) {
      // Settled on the wrong spot? Several readings in a row that agree with each other,
      // and are well away from where we think you are, win: move there at once.
      const wrongBy = Math.max(drift, (acc + out.accuracy) * 1.5);
      disagree = fromAnchor > wrongBy ? [...disagree, { lat: r.lat, lng: r.lng, acc }].slice(-3) : [];
      if (disagree.length === 3) {
        const c = [disagree.reduce((a, d) => a + d.lat, 0) / 3, disagree.reduce((a, d) => a + d.lng, 0) / 3];
        if (disagree.every((d) => metres([d.lat, d.lng], c) <= Math.max(d.acc * 1.5, MIN_DRIFT_M))) {
          const best = Math.min(...disagree.map((d) => d.acc));
          anchor = { lat: c[0], lng: c[1], weight: 1 / (best * best) };
          out = { lat: c[0], lng: c[1], accuracy: best, moving: false, course, time };
          disagree = []; recent = []; outside = 0; lastAway = 0;
          return out;
        }
      }
      // Stopped: stay put, nudging toward better readings only (weighted by accuracy).
      const w = 1 / (acc * acc);
      const k = w / (anchor.weight + w);
      anchor = {
        lat: anchor.lat + (r.lat - anchor.lat) * k,
        lng: anchor.lng + (r.lng - anchor.lng) * k,
        weight: Math.min(anchor.weight + w, 1 / 16), // never so sure it can't follow a slow walk
      };
      // and only move the dot if that shifts it a visible amount
      if (metres([out.lat, out.lng], [anchor.lat, anchor.lng]) >= 3 || out.moving) {
        out = { lat: anchor.lat, lng: anchor.lng, accuracy: Math.min(out.accuracy, acc), moving: false, course, time };
      } else if (out.moving !== false) {
        out = { ...out, moving: false, time };
      }
      return out;
    }

    // Moving: ease toward the reading. Accurate readings pull harder than rough ones.
    const pull = Math.min(Math.max(12 / acc, 0.35), 0.85);
    const next = [out.lat + (r.lat - out.lat) * pull, out.lng + (r.lng - out.lng) * pull];
    if (!out.moving) trail = [[out.lat, out.lng]];
    trail = [...trail, next].slice(-12);
    if (Number.isFinite(r.heading) && speed != null && speed >= MOVING_MPS) course = r.heading;
    else {
      // direction over the last 20+ m of travel, not from one noisy step
      const span = Math.max(20, acc);
      for (let i = trail.length - 2; i >= 0; i--) {
        if (metres(trail[i], next) >= span) { course = bearing(trail[i], next); break; }
      }
    }
    anchor = { lat: next[0], lng: next[1], weight: 1 / (acc * acc) };
    outside = 0;
    lastAway = 0;
    recent = [];
    disagree = [];
    out = { lat: next[0], lng: next[1], accuracy: acc, moving: true, course, time };
    return out;
  };
}

/** Bearing and distance helpers for callers that don't have their own. */
export { metres as gpsMetres, bearing as gpsBearing };
