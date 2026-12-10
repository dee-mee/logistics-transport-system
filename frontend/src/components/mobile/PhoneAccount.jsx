import { Link } from "react-router-dom";
import { ChevronRight, LogOut, Monitor, Moon, Sun, SunMoon, User } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useTheme } from "../../theme";
import { roleOf } from "../../utils/role";

const ROLE_LABEL = { driver: "Driver", customer: "Customer" };

/** Account tab for the phone screens: who you are, appearance, full site, sign out. */
export default function PhoneAccount({ fullSitePath = "/dashboard?full=1" }) {
  const { user, logout } = useAuth();
  const [theme, setTheme] = useTheme();
  const name = user?.first_name ? `${user.first_name} ${user.last_name || ""}`.trim() : user?.username;

  return (
    <div className="px-5">
      <div className="flex items-center justify-between pt-2 pb-6">
        <div className="min-w-0">
          <h1 className="text-[28px] font-bold tracking-tight text-gray-900 truncate">{name}</h1>
          <p className="text-sm text-gray-500">{ROLE_LABEL[roleOf(user)] || roleOf(user)} · {user?.current_organization_name || "Ascent Transport"}</p>
        </div>
        <span className="w-16 h-16 shrink-0 rounded-full bg-gray-950 text-white flex items-center justify-center text-2xl font-semibold">
          {(name || "?")[0].toUpperCase()}
        </span>
      </div>

      <h2 className="text-sm font-semibold text-gray-900 mb-2">Appearance</h2>
      <div className="grid grid-cols-3 gap-2 mb-6">
        {[["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "Device", SunMoon]].map(([value, label, Icon]) => (
          <button key={value} onClick={() => setTheme(value)}
            className={`h-16 rounded-xl flex flex-col items-center justify-center gap-1 text-sm font-medium border-2 transition-colors ${theme === value ? "border-gray-950 text-gray-950" : "border-transparent bg-gray-100 text-gray-600"}`}>
            <Icon size={18} /> {label}
          </button>
        ))}
      </div>

      <ul className="divide-y divide-gray-100 border-y border-gray-100">
        <li>
          <Link to="/profile?full=1" className="flex items-center gap-4 py-4 text-gray-900">
            <User size={20} /> <span className="flex-1 text-[15px]">Profile and password</span> <ChevronRight size={18} className="text-gray-400" />
          </Link>
        </li>
        <li>
          <Link to={fullSitePath} className="flex items-center gap-4 py-4 text-gray-900">
            <Monitor size={20} /> <span className="flex-1 text-[15px]">Open the full site</span> <ChevronRight size={18} className="text-gray-400" />
          </Link>
        </li>
        <li>
          <button onClick={logout} className="w-full flex items-center gap-4 py-4 text-red-600">
            <LogOut size={20} /> <span className="flex-1 text-left text-[15px]">Sign out</span>
          </button>
        </li>
      </ul>
      <p className="text-xs text-gray-400 text-center mt-8">Ascent Transport</p>
    </div>
  );
}
