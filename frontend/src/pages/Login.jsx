import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, ArrowRight, Eye, EyeOff, Loader2, MapPinned, PackageSearch, Route, Smartphone } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import BrandLogo from "../components/BrandLogo";
import Splash from "../components/Splash";
import { homePathFor, PHONE_QUERY } from "../utils/role";
import { isNativeApp } from "../native/platform";

function usePhone() {
  const query = PHONE_QUERY;
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return phone;
}

/** Little route line for the welcome screen: pickup, road, drop-off. */
function RouteArt() {
  return (
    <svg viewBox="0 0 320 200" className="w-full max-w-[340px] h-auto max-h-full" aria-hidden="true">
      <defs>
        <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
          <path d="M20 0H0V20" fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
        </pattern>
      </defs>
      <rect width="320" height="200" fill="url(#grid)" />
      <path d="M40 160 C 90 160, 90 90, 150 90 S 220 40, 280 40" fill="none" stroke="rgba(255,255,255,0.18)" strokeWidth="14" strokeLinecap="round" />
      <path d="M40 160 C 90 160, 90 90, 150 90 S 220 40, 280 40" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" className="login-route" />
      <circle cx="40" cy="160" r="9" fill="#0B0F19" stroke="#fff" strokeWidth="5" />
      <rect x="271" y="31" width="18" height="18" rx="3" fill="#0B0F19" stroke="#fff" strokeWidth="5" />
      <g className="login-truck">
        <rect x="-11" y="-20" width="22" height="40" rx="3" fill="#f8fafc" stroke="#0B0F19" strokeWidth="1.5" />
        <rect x="-10" y="-22" width="20" height="13" rx="4" fill="#0B0F19" />
        <rect x="-7" y="-20" width="14" height="4" rx="1.5" fill="#7dd3fc" />
      </g>
    </svg>
  );
}

export default function Login() {
  const phone = usePhone();
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [entering, setEntering] = useState(false); // signed in, opening their screen

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const signedIn = await login(username, password);
      setEntering(true);
      // straight to their own screen: phone screens for drivers/customers on phones
      navigate(homePathFor(signedIn, { nativeApp: isNativeApp() }), { replace: true });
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

  if (entering) return <Splash label="Signing you in" />;

  if (phone) {
    return (
      <PhoneLogin
        username={username} setUsername={setUsername}
        password={password} setPassword={setPassword}
        error={error} setError={setError}
        busy={busy} onSubmit={handleSubmit}
      />
    );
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

// Phone sign-in, one question per screen like the ride-hailing apps drivers and customers know.
function PhoneLogin({ username, setUsername, password, setPassword, error, setError, busy, onSubmit }) {
  const [step, setStep] = useState("welcome"); // welcome | username | password
  // load the phone screens now, so they open instantly after signing in
  useEffect(() => {
    import("./DriverHome").catch(() => {});
    import("./CustomerHome").catch(() => {});
  }, []);
  const [show, setShow] = useState(false);
  const field = useRef(null);
  useEffect(() => { if (step !== "welcome") setTimeout(() => field.current?.focus(), 250); }, [step]);

  const go = (next) => { setError(""); setStep(next); };
  const safeTop = { paddingTop: "max(env(safe-area-inset-top), 16px)" };
  const safeBottom = { paddingBottom: "max(env(safe-area-inset-bottom), 20px)" };

  if (step === "welcome") {
    return (
      <div className="h-[100dvh] bg-[#0B0F19] text-white flex flex-col px-6 fade-swap overflow-hidden" style={{ ...safeTop, ...safeBottom }}>
        <div className="pt-2"><BrandLogo size="lg" /></div>
        <div className="flex-1 min-h-0 flex flex-col justify-center items-center py-6">
          <RouteArt />
        </div>
        <h1 className="text-[34px] max-[700px]:text-[28px] font-bold leading-[1.1] tracking-tight">
          Move it.<br />Track it.<br />Get it there.
        </h1>
        <p className="text-white/60 mt-3 text-[15px]">Drivers, customers and dispatch, all in one app.</p>
        <button onClick={() => go("username")}
          className="mt-8 w-full h-14 rounded-xl bg-white text-[#0B0F19] text-[17px] font-semibold flex items-center justify-center gap-2 active:scale-[0.99] transition">
          Sign in <ArrowRight size={20} />
        </button>
        <Link to="/track" className="mt-3 w-full h-14 rounded-xl border border-white/20 text-white text-[16px] font-medium flex items-center justify-center gap-2 active:bg-white/5">
          <PackageSearch size={19} /> Track a delivery
        </Link>
      </div>
    );
  }

  const isUser = step === "username";
  return (
    <form
      key={step}
      onSubmit={(e) => {
        if (isUser) {
          e.preventDefault();
          if (username.trim()) go("password");
          return;
        }
        onSubmit(e);
      }}
      className="min-h-[100dvh] bg-white flex flex-col px-6 slide-in"
      style={{ ...safeTop, ...safeBottom }}
    >
      <button type="button" onClick={() => go(isUser ? "welcome" : "username")}
        className="w-11 h-11 -ml-2 rounded-full flex items-center justify-center text-gray-900 active:bg-gray-100" aria-label="Back">
        <ArrowLeft size={24} />
      </button>

      <div className="mt-6">
        {isUser ? (
          <>
            <h1 className="text-[28px] font-bold tracking-tight text-gray-900 leading-tight">What's your username?</h1>
            <p className="text-[15px] text-gray-500 mt-2">The one your company gave you.</p>
          </>
        ) : (
          <>
            <h1 className="text-[28px] font-bold tracking-tight text-gray-900 leading-tight">Welcome back, {username}</h1>
            <p className="text-[15px] text-gray-500 mt-2">Enter your password to continue.</p>
          </>
        )}
      </div>

      <div className="mt-8">
        {isUser ? (
          <input
            ref={field}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="Username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            className="w-full h-14 rounded-xl bg-gray-100 px-4 text-[17px] text-gray-900 placeholder:text-gray-400 outline-none border-2 border-transparent focus:border-gray-900 focus:bg-white transition-colors"
          />
        ) : (
          <>
            {/* lets password managers save the pair */}
            <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
            <div className="relative">
              <input
                ref={field}
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                autoComplete="current-password"
                enterKeyHint="go"
                className="w-full h-14 rounded-xl bg-gray-100 pl-4 pr-14 text-[17px] text-gray-900 placeholder:text-gray-400 outline-none border-2 border-transparent focus:border-gray-900 focus:bg-white transition-colors"
              />
              <button type="button" onClick={() => setShow((v) => !v)}
                className="absolute inset-y-0 right-0 w-14 flex items-center justify-center text-gray-500"
                aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff size={20} /> : <Eye size={20} />}
              </button>
            </div>
          </>
        )}
        {error && <p className="mt-3 text-[15px] text-red-600 fade-swap">{error}</p>}
      </div>

      <div className="flex-1" />

      {!isUser && (
        <p className="text-sm text-gray-500 mb-4">Forgot your password? Ask your company's admin to reset it.</p>
      )}
      <button
        type="submit"
        disabled={busy || (isUser ? !username.trim() : !password)}
        className="w-full h-14 rounded-xl bg-[#0B0F19] text-white text-[17px] font-semibold flex items-center justify-center gap-2 disabled:bg-gray-200 disabled:text-gray-400 active:scale-[0.99] transition"
      >
        {busy && <Loader2 size={20} className="animate-spin" />}
        {isUser ? "Continue" : busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
