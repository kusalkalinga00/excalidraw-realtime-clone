import { createContext, useContext } from "react";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

export const DEFAULT_THEME: Theme = "light";
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "system";
export const THEME_PREFERENCE_STORAGE_KEY = "excalidraw-theme-preference";

const DARK_QUERY = "(prefers-color-scheme: dark)";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

/**
 * Storage access can throw (blocked cookies, private mode, quota) or the
 * property getter itself can throw. Everything here is best-effort.
 */
const getStorage = (): StorageLike | null => {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
};

export const isThemePreference = (value: unknown): value is ThemePreference =>
  value === "system" || value === "light" || value === "dark";

/** Parse a stored preference; missing or unrecognized values mean "system". */
export const parseThemePreference = (raw: string | null): ThemePreference =>
  isThemePreference(raw) ? raw : DEFAULT_THEME_PREFERENCE;

/** Read the persisted theme preference, falling back to "system". Never throws. */
export const readStoredThemePreference = (
  storage: StorageLike | null = getStorage()
): ThemePreference => {
  if (!storage) {
    return DEFAULT_THEME_PREFERENCE;
  }
  try {
    return parseThemePreference(storage.getItem(THEME_PREFERENCE_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
};

/** Persist the theme preference. Returns false when storage is unavailable. */
export const writeStoredThemePreference = (
  preference: ThemePreference,
  storage: StorageLike | null = getStorage()
): boolean => {
  if (!storage || !isThemePreference(preference)) {
    return false;
  }
  try {
    storage.setItem(THEME_PREFERENCE_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
};

/** Resolve the active theme from a preference and the current OS theme. */
export const resolveTheme = (
  preference: ThemePreference,
  systemTheme: Theme
): Theme => (preference === "system" ? systemTheme : preference);

/** Current resolved app theme (never "system"). */
export const ThemeContext = createContext<Theme>(DEFAULT_THEME);

export type ThemePreferenceContextValue = [
  ThemePreference,
  (preference: ThemePreference) => void,
];

/** Current theme preference plus a setter that persists it. */
export const ThemePreferenceContext =
  createContext<ThemePreferenceContextValue>([
    DEFAULT_THEME_PREFERENCE,
    () => {},
  ]);

/** Returns the active theme: `"light"` or `"dark"`. Single source for UI and Excalidraw sync. */
export const useTheme = (): Theme => useContext(ThemeContext);

/** Returns `[preference, setPreference]` for light / dark / system selection. */
export const useThemePreference = (): ThemePreferenceContextValue =>
  useContext(ThemePreferenceContext);

/** Read the OS color-scheme preference; defaults to light when unavailable. */
export const readSystemTheme = (): Theme => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
};

/**
 * Listen for OS color-scheme changes. Calls `onChange` immediately with the
 * current system theme and returns an unsubscribe function.
 */
export const subscribeToSystemTheme = (
  onChange: (theme: Theme) => void
): (() => void) => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia(DARK_QUERY);
  const notify = (matches: boolean) => onChange(matches ? "dark" : "light");
  notify(media.matches);
  const handleChange = (event: MediaQueryListEvent) => notify(event.matches);
  media.addEventListener("change", handleChange);
  return () => media.removeEventListener("change", handleChange);
};

/** Toggle shadcn's `.dark` class on `<html>`. */
export const applyThemeClass = (theme: Theme): void => {
  if (typeof document === "undefined") {
    return;
  }
  document.documentElement.classList.toggle("dark", theme === "dark");
};

export const SYSTEM_THEME_QUERY = DARK_QUERY;
