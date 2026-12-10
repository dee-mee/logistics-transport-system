import { Capacitor } from "@capacitor/core";

/** True inside the installed Android/iOS app, false in a browser. */
export const isNativeApp = () => Capacitor.isNativePlatform();
export const nativePlatform = () => Capacitor.getPlatform(); // "android" | "ios" | "web"
