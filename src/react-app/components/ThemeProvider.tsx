import { useEffect, useState, type ReactNode } from "react";
import {
  SYSTEM_THEME_QUERY,
  ThemeContext,
  applyThemeClass,
  readSystemTheme,
  type Theme,
} from "../theme-context";

export interface ThemeProviderProps {
  children: ReactNode;
}

/**
 * Follows the OS `prefers-color-scheme` setting, toggles the `dark` class on
 * `<html>`, and exposes the current theme to descendants via `useTheme()`.
 */
const ThemeProvider = ({ children }: ThemeProviderProps) => {
  const [theme, setTheme] = useState<Theme>(() => {
    const initial = readSystemTheme();
    applyThemeClass(initial);
    return initial;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia(SYSTEM_THEME_QUERY);
    const sync = (matches: boolean) => {
      const next: Theme = matches ? "dark" : "light";
      applyThemeClass(next);
      setTheme(next);
    };
    sync(media.matches);
    const handleChange = (event: MediaQueryListEvent) => sync(event.matches);
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  useEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  return <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>;
};

export default ThemeProvider;
