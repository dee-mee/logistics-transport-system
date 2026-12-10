// Light / dark / follow-the-system theme, remembered per browser.
// index.html applies the saved choice before React loads, so pages don't flash white.
import { useEffect, useState } from "react";

const KEY = "ascent_theme";
const media = () => window.matchMedia?.("(prefers-color-scheme: dark)");

export function savedTheme() {
  try {
    return localStorage.getItem(KEY) || "light";
  } catch {
    return "light";
  }
}

export function applyTheme(choice = savedTheme()) {
  const dark = choice === "dark" || (choice === "system" && media()?.matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
}

/** [theme, setTheme] where theme is "light" | "dark" | "system". */
export function useTheme() {
  const [theme, setThemeState] = useState(savedTheme);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = media();
    const onChange = () => applyTheme("system");
    mq?.addEventListener?.("change", onChange);
    return () => mq?.removeEventListener?.("change", onChange);
  }, [theme]);

  useEffect(() => {
    // keep other open tabs in step
    const onStorage = (e) => e.key === KEY && setThemeState(e.newValue || "light");
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  function setTheme(choice) {
    try {
      localStorage.setItem(KEY, choice);
    } catch {
      /* not remembered, but still applied */
    }
    setThemeState(choice);
  }

  return [theme, setTheme];
}
