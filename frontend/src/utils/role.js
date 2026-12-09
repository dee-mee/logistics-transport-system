// The user's role in their current organization. `user.role` is a legacy account-level
// field that can lag behind (e.g. a manager whose account role is still "customer").
export function roleOf(user) {
  if (!user) return null;
  if (user.is_superuser || user.is_staff) return user.current_organization_role || "admin";
  return user.current_organization_role || user.role || null;
}

export const STAFF_ROLES = ["owner", "admin", "manager", "dispatcher"];
export const isStaff = (user) => STAFF_ROLES.includes(roleOf(user));
export const canDispatch = (user) => ["owner", "admin", "dispatcher"].includes(roleOf(user));

// Best-effort current position; resolves to {} when unavailable so callers never block on it.
export function currentPosition(timeout = 8000) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({});
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: pos.coords.latitude.toFixed(6),
        lng: pos.coords.longitude.toFixed(6),
        speed_kmh: pos.coords.speed != null ? (pos.coords.speed * 3.6).toFixed(1) : undefined,
        heading_deg: pos.coords.heading != null && !Number.isNaN(pos.coords.heading) ? pos.coords.heading.toFixed(1) : undefined,
      }),
      () => resolve({}),
      { enableHighAccuracy: true, timeout, maximumAge: 30000 }
    );
  });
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
