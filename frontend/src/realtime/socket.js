import { useEffect, useRef, useState } from "react";
import { API_BASE, refreshAccessToken } from "../api/client";

// One WebSocket per page, shared by every component that wants live updates.
// Reconnects with backoff, refreshes an expired login token, and sends a keep-alive so
// proxies and phone networks don't silently drop an idle connection.

// With a relative API address (npm run dev:https, or a same-site deployment) live updates
// go to this same host; otherwise to the API's host
const WS_BASE = import.meta.env.VITE_WS_BASE || (API_BASE.startsWith("/")
  ? `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`
  : API_BASE.replace(/^http/, "ws").replace(/\/api\/?$/, ""));
const KEEPALIVE_MS = 25000;

function createSocket(path, { auth }) {
  const handlers = new Map(); // event type -> Set(handler)
  const statusListeners = new Set();
  let ws = null;
  let attempts = 0;
  let timer = null;
  let keepalive = null;
  let closedByUs = false;
  let status = "connecting";

  const setStatus = (next) => {
    status = next;
    statusListeners.forEach((fn) => fn(next));
  };

  function open() {
    clearTimeout(timer);
    const token = auth ? localStorage.getItem("wb_access_token") : null;
    if (auth && !token) return setStatus("offline");
    const url = `${WS_BASE}${path}${auth ? `?token=${encodeURIComponent(token)}` : ""}`;
    ws = new WebSocket(url);
    setStatus("connecting");

    ws.onopen = () => {
      attempts = 0;
      setStatus("live");
      keepalive = setInterval(() => ws?.readyState === 1 && ws.send("ping"), KEEPALIVE_MS);
    };
    ws.onmessage = (event) => {
      if (event.data === "pong") return;
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      handlers.get(message.type)?.forEach((fn) => fn(message.data));
      handlers.get("*")?.forEach((fn) => fn(message));
    };
    ws.onclose = async (event) => {
      clearInterval(keepalive);
      ws = null;
      if (closedByUs) return;
      setStatus("offline");
      if (event.code === 4404) return; // e.g. unknown tracking code: retrying won't help
      if (event.code === 4401 && auth) {
        try {
          await refreshAccessToken();
        } catch {
          return; // signed out
        }
      }
      attempts += 1;
      const delay = Math.min(30000, 1000 * 2 ** Math.min(attempts, 5)) * (0.75 + Math.random() * 0.5);
      timer = setTimeout(open, delay);
    };
  }

  // Phones pause background tabs; reconnect straight away when the page comes back
  const onVisible = () => {
    if (document.visibilityState === "visible" && !ws && !closedByUs) open();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", onVisible);

  open();

  return {
    on(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
      return () => handlers.get(type)?.delete(fn);
    },
    onStatus(fn) {
      statusListeners.add(fn);
      fn(status);
      return () => statusListeners.delete(fn);
    },
    close() {
      closedByUs = true;
      clearTimeout(timer);
      clearInterval(keepalive);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      ws?.close();
    },
  };
}

// The signed-in user's feed: notifications for everyone; vehicles, alerts and shipment
// changes for staff. Opened lazily, closed on sign-out (see closeLiveSocket).
let live = null;
export function liveSocket() {
  live ??= createSocket("/ws/live/", { auth: true });
  return live;
}
export function closeLiveSocket() {
  live?.close();
  live = null;
}

// Public feed for one shipment's tracking page (no login).
export function trackingSocket(code) {
  return createSocket(`/ws/track/${encodeURIComponent(code)}/`, { auth: false });
}

/** Run `handler(data)` for every live event of `type` while the component is mounted. */
export function useLiveEvent(type, handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => liveSocket().on(type, (data) => ref.current(data)), [type]);
}

/** "live" | "connecting" | "offline" */
export function useLiveStatus() {
  const [status, setStatus] = useState("connecting");
  useEffect(() => liveSocket().onStatus(setStatus), []);
  return status;
}
