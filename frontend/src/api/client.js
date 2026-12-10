import axios from "axios";

const API_BASE = import.meta.env.VITE_API_BASE || "http://127.0.0.1:8000/api";

const client = axios.create({ baseURL: API_BASE });

// Swap the refresh token for a new access token. Shared by the API client and the live socket.
let refreshing = null;
export function refreshAccessToken() {
  const refreshToken = localStorage.getItem("wb_refresh_token");
  if (!refreshToken) return Promise.reject(new Error("Not signed in"));
  refreshing ??= axios
    .post(`${API_BASE}/auth/login/refresh/`, { refresh: refreshToken })
    .then((response) => {
      localStorage.setItem("wb_access_token", response.data.access);
      if (response.data.refresh) localStorage.setItem("wb_refresh_token", response.data.refresh);
      return response.data.access;
    })
    .finally(() => { refreshing = null; });
  return refreshing;
}

client.interceptors.request.use((config) => {
  const accessToken = localStorage.getItem("wb_access_token");
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`;
  return config;
});

client.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Handle 401 Unauthorized - try to refresh token
    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      
      try {
        if (localStorage.getItem("wb_refresh_token")) {
          const access = await refreshAccessToken();
          originalRequest.headers.Authorization = `Bearer ${access}`;
          return client(originalRequest);
        }
      } catch (refreshError) {
        // Refresh failed, clear tokens and redirect to login
        localStorage.removeItem("wb_access_token");
        localStorage.removeItem("wb_refresh_token");
        window.location.href = "/login";
        return Promise.reject(refreshError);
      }
    }

    // Handle 403 Forbidden - permission denied
    if (error.response?.status === 403) {
      return Promise.reject({
        ...error,
        customMessage: "You don't have permission to access this resource.",
        isPermissionError: true
      });
    }

    // Handle 423 Locked - account locked
    if (error.response?.status === 423) {
      return Promise.reject({
        ...error,
        customMessage: "Your account has been locked due to too many failed login attempts. Please try again later.",
        isLockedError: true
      });
    }

    return Promise.reject(error);
  }
);

export { API_BASE };
export default client;
export const apiClient = client;
