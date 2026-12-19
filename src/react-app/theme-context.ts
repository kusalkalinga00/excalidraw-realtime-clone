import { createContext, useContext } from "react";

export type Theme = "light" | "dark";

export const DEFAULT_THEME: Theme = "light";

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** Current app theme (derived from the system preference). */
export const ThemeContext = createContext<Theme>(DEFAULT_THEME);

/** Returns the active theme: `"light"` or `"dark"`. Single source for UI and Excalidraw sync. */
export const useTheme = (): Theme => useContext(ThemeContext);

/** Read the OS color-scheme preference; defaults to light when unavailable. */
export const readSystemTheme = (): Theme => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
};

/** Toggle shadcn's `.dark` class on `<html>`. */
export const applyThemeClass = (theme: Theme): void => {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.classList.toggle("dark", theme === "dark");
};

export const SYSTEM_THEME_QUERY = DARK_QUERY;
