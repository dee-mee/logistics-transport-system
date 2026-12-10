import { useEffect, useState } from "react";
import { registerPlugin } from "@capacitor/core";
import client from "../api/client";
import { isNativeApp, nativePlatform } from "./platform";

// Push notifications: Firebase in the phone app, Web Push in browsers.
// Both register the device with the backend (/notifications/push/devices/), which then
// pushes every in-app notification to it, SOS alerts with high priority.

const PushNotifications = registerPlugin("PushNotifications");
const DEVICE_KEY = "wb_push_token";

function remember(token) {
  try {
    localStorage.setItem(DEVICE_KEY, typeof token === "string" ? token : JSON.stringify(token));
  } catch {
    /* ignore */
  }
}

async function registerDevice(platform, token) {
  await client.post("/notifications/push/devices/", { platform, token });
  remember(token);
}

/** Stop pushes to this device (call before signing out, while still authenticated). */
export async function unregisterPushDevice() {
  const token = localStorage.getItem(DEVICE_KEY);
  if (!token) return;
  try {
    await client.delete("/notifications/push/devices/", { data: { token: token.startsWith("{") ? JSON.parse(token) : token } });
  } catch {
    /* best effort */
  }
  localStorage.removeItem(DEVICE_KEY);
}

// ---- phone app ----------------------------------------------------------------

let nativeListenersAdded = false;
async function registerNative() {
  // Registering before Firebase is set up crashes the Android app, so wait until the
  // server says it can send (FIREBASE_CREDENTIALS_FILE set, and the app built with the
  // matching google-services.json; see frontend/MOBILE_APP.md).
  const { fcm_enabled: ready } = await pushConfig();
  if (!ready) return false;
  if (!nativeListenersAdded) {
    nativeListenersAdded = true;
    await PushNotifications.addListener("registration", ({ value }) => registerDevice(nativePlatform(), value).catch(() => {}));
    await PushNotifications.addListener("registrationError", (err) => console.warn("Push registration failed", err));
    // Tapping a notification opens the page it is about
    await PushNotifications.addListener("pushNotificationActionPerformed", ({ notification }) => {
      const url = notification?.data?.url;
      if (url) window.location.assign(url);
    });
  }
  let perm = await PushNotifications.checkPermissions();
  if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") perm = await PushNotifications.requestPermissions();
  if (perm.receive !== "granted") return false;

  if (nativePlatform() === "android") {
    // Android shows urgent alerts (SOS) through a high-importance channel that makes noise
    await PushNotifications.createChannel({ id: "alerts", name: "Urgent alerts", description: "SOS and safety alerts", importance: 5, visibility: 1, vibration: true });
    await PushNotifications.createChannel({ id: "default", name: "Updates", description: "Trips, documents and other updates", importance: 3 });
  }
  await PushNotifications.register();
  return true;
}

// ---- browser --------------------------------------------------------------------

export const browserPushSupported = () =>
  typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function keyBytes(base64url) {
  const pad = "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

let serverConfig = null;
async function pushConfig() {
  serverConfig ??= client.get("/notifications/push/devices/").then((r) => r.data).catch(() => ({}));
  return serverConfig;
}

async function subscribeBrowser() {
  const { web_push_public_key: key } = await pushConfig();
  if (!key) return false;
  const registration = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const subscription =
    (await registration.pushManager.getSubscription()) ||
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  await registerDevice("web", subscription.toJSON());
  return true;
}

/** Ask for permission (needs a click) and subscribe this browser. Resolves to true when on. */
export async function enableBrowserPush() {
  if (!browserPushSupported()) return false;
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return false;
  return subscribeBrowser();
}

/** Whether to offer the "turn on alerts" button: supported, configured, not yet decided. */
export function useBrowserPushOffer() {
  const [offer, setOffer] = useState(false);
  useEffect(() => {
    if (isNativeApp() || !browserPushSupported() || Notification.permission !== "default") return;
    pushConfig().then((c) => setOffer(Boolean(c.web_push_public_key)));
  }, []);
  return [offer, setOffer];
}

// ---- both -------------------------------------------------------------------------

/** Register this device for pushes whenever someone is signed in. */
export function usePushRegistration(user) {
  const userId = user?.id;
  useEffect(() => {
    if (!userId) return;
    if (isNativeApp()) {
      registerNative().catch((err) => console.warn("Push setup failed", err));
    } else if (browserPushSupported() && Notification.permission === "granted") {
      // Already allowed earlier: refresh the subscription quietly (it can rotate)
      subscribeBrowser().catch(() => {});
    }
  }, [userId]);
}
