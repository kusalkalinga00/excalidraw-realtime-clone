import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ThemeContext,
  ThemePreferenceContext,
  applyThemeClass,
  isThemePreference,
  readStoredThemePreference,
  readSystemTheme,
  resolveTheme,
  subscribeToSystemTheme,
  writeStoredThemePreference,
  type Theme,
  type ThemePreference,
  type ThemePreferenceContextValue,
} from "../theme-context";

export interface ThemeProviderProps {
  children: ReactNode;
}

/**
 * Holds the persisted theme preference (`"system" | "light" | "dark"`),
 * resolves it against the OS `prefers-color-scheme` setting, toggles the
 * `dark` class on `<html>`, and exposes both the resolved theme via
 * `useTheme()` and the preference via `useThemePreference()`.
 */
const ThemeProvider = ({ children }: ThemeProviderProps) => {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    const initialPreference = readStoredThemePreference();
    applyThemeClass(resolveTheme(initialPreference, readSystemTheme()));
    return initialPreference;
  });
  const [systemTheme, setSystemTheme] = useState<Theme>(() =>
    readSystemTheme()
  );
  const theme = resolveTheme(preference, systemTheme);

  useEffect(() => subscribeToSystemTheme(setSystemTheme), []);

  useEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  const setPreference = useCallback((next: ThemePreference) => {
    if (!isThemePreference(next)) {
      return;
    }
    writeStoredThemePreference(next);
    setPreferenceState(next);
  }, []);

  const preferenceValue = useMemo<ThemePreferenceContextValue>(
    () => [preference, setPreference],
    [preference, setPreference]
  );

  return (
    <ThemePreferenceContext.Provider value={preferenceValue}>
      <ThemeContext.Provider value={theme}>{children}</ThemeContext.Provider>
    </ThemePreferenceContext.Provider>
  );
};

export default ThemeProvider;
