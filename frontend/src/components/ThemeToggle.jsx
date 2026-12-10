import { Moon, Sun } from "lucide-react";
import { useTheme } from "../theme";

/** One-click light/dark switch for the top bar. Settings also offers "match the device". */
export default function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const dark = theme === "dark" || (theme === "system" && document.documentElement.classList.contains("dark"));
  return (
    <button
      onClick={() => setTheme(dark ? "light" : "dark")}
      className="p-2 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
    >
      {dark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}
