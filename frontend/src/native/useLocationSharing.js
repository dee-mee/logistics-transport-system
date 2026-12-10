import { useEffect, useRef, useState } from "react";
import { startLocationSharing } from "./locationTracker";
import { formatAccuracy, ROUGH_ACCURACY_M } from "../utils/role";

const SHARE_KEY = "wb_share_location";

export const ROUGH_HINT =
  "That's an estimate from your network, not GPS. For your real position use a phone with Location on (or the driver app); some browsers, like Brave on a computer, can only guess the nearest city.";

function readShare() {
  try {
    return localStorage.getItem(SHARE_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * A driver being "online": live location sharing with dispatch, remembered on this device.
 * Returns { sharing, setSharing, lastShared, lastAccuracy, notice }.
 */
export function useLocationSharing() {
  const [sharing, setSharing] = useState(readShare);
  const [lastShared, setLastShared] = useState(null);
  const [lastAccuracy, setLastAccuracy] = useState(null);
  const [notice, setNotice] = useState("");
  const stop = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem(SHARE_KEY, sharing ? "1" : "0");
    } catch {
      /* storage unavailable: sharing just won't be remembered */
    }
    if (!sharing) {
      setNotice("");
      return;
    }
    let cancelled = false;
    startLocationSharing({
      onSent: (at, accuracy) => {
        setLastShared(at);
        setLastAccuracy(accuracy ?? null);
        setNotice(accuracy > ROUGH_ACCURACY_M ? `Your position is approximate (${formatAccuracy(accuracy)}). ${ROUGH_HINT}` : "");
      },
      onError: (err) => setNotice(err?.message || "Location sharing hit a problem."),
    }).then((stopFn) => {
      if (cancelled) stopFn();
      else stop.current = stopFn;
    });
    return () => {
      cancelled = true;
      stop.current?.();
      stop.current = null;
    };
  }, [sharing]);

  return { sharing, setSharing, lastShared, lastAccuracy, notice };
}
