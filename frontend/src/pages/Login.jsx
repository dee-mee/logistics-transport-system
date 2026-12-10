import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Eye, EyeOff, MapPinned, PackageSearch, Route, Smartphone } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import BrandLogo from "../components/BrandLogo";

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(username, password);
      // Force navigation after a small delay to ensure state is updated
      setTimeout(() => {
        navigate("/");
      }, 100);
    } catch (err) {
      console.error("Login failed:", err);
      if (err.isPermissionError) {
        setError(err.customMessage || "Permission denied");
      } else if (err.isLockedError) {
        setError(err.customMessage || "Account locked");
      } else if (err.response) {
        // Backend responded with error
        console.error("Backend error response:", err.response.data);
        setError(err.response.data.detail || "Login failed. Please check your credentials.");
      } else if (err.request) {
        // Request made but no response
        console.error("No response from server:", err.message);
        setError("Network error. Please check your connection.");
      } else {
        // Other error
        console.error("Unexpected error:", err.message);
        setError("An unexpected error occurred. Please try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#0A1220]">
      {/* Brand panel (wide screens) */}
      <div className="hidden lg:flex lg:w-[46%] relative overflow-hidden bg-brand text-white flex-col justify-between p-12">
        <div className="absolute inset-0 opacity-[0.07] pointer-events-none"
          style={{ backgroundImage: "radial-gradient(circle at 1px 1px, #fff 1px, transparent 0)", backgroundSize: "22px 22px" }} />
        <div className="absolute -right-24 -bottom-24 w-96 h-96 rounded-full bg-teal/30 blur-3xl pointer-events-none" />
        <BrandLogo size="lg" className="relative" />
        <div className="relative max-w-md">
          <h1 className="font-display text-4xl font-semibold leading-tight">
            Every load, every truck, <span className="text-teal-300">in view.</span>
          </h1>
          <p className="mt-4 text-white/70">
            Dispatch, live tracking and proof of delivery for your fleet, from the depot to the customer's door.
          </p>
          <ul className="mt-8 space-y-4 text-sm">
            {[
              [MapPinned, "Live truck tracking", "Positions, ETAs and SOS alerts as they happen"],
              [Route, "Truck-legal routing", "Real road distances, no restricted roads"],
              [Smartphone, "Pay with M-Pesa", "Instant quotes and payment on delivery"],
            ].map(([Icon, title, text]) => (
              <li key={title} className="flex gap-3">
                <span className="w-9 h-9 shrink-0 rounded-lg bg-white/10 flex items-center justify-center"><Icon size={18} className="text-teal-300" /></span>
                <span><span className="block font-medium">{title}</span><span className="text-white/60">{text}</span></span>
              </li>
            ))}
          </ul>
        </div>
        <p className="relative text-xs text-white/40">© {new Date().getFullYear()} Ascent Transport</p>
      </div>

      {/* Sign-in */}
      <div className="flex-1 flex items-center justify-center px-5 py-10">
        <div className="w-full max-w-sm">
          <div className="lg:hidden mb-8 flex justify-center">
            <BrandLogo size="lg" light={false} />
          </div>
          <h2 className="font-display text-2xl font-semibold text-slate-900 dark:text-white">Welcome back</h2>
          <p className="text-sm text-slate-500 mt-1 mb-6">Sign in to dispatch, drive or follow your deliveries.</p>

          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</div>
            )}
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Username</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal focus:border-teal"
                autoComplete="username"
                autoFocus
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Password</label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full bg-white border border-slate-300 rounded-lg pl-3 pr-10 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-teal focus:border-teal"
                  autoComplete="current-password"
                  required
                />
                <button type="button" onClick={() => setShowPassword((v) => !v)}
                  className="absolute inset-y-0 right-0 px-3 text-slate-400 hover:text-slate-600"
                  title={showPassword ? "Hide password" : "Show password"}>
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full bg-brand text-white rounded-lg py-2.5 text-sm font-semibold hover:bg-brand-600 transition-colors disabled:opacity-50"
            >
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>

          <div className="mt-6 rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600 flex items-center gap-3">
            <PackageSearch size={18} className="text-teal shrink-0" />
            <span>Expecting a delivery? <Link to="/track" className="font-medium text-teal hover:underline">Track a shipment</Link></span>
          </div>
        </div>
      </div>
    </div>
  );
}
