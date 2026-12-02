import { CssBaseline, ThemeProvider } from '@mui/material';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { createGnomonTheme } from './gnomon-theme';
import { DEFAULT_THEME, palettes, themeNames, type ThemeName } from './palettes';

const STORAGE_KEY = 'gnomon:theme';
const PREVIOUS_KEY = 'gnomon:theme-before-rainbow';

interface ThemeModeContextValue {
  themeName: ThemeName;
  setThemeName: (name: ThemeName) => void;
  /** Turns Rainbow on, or back off to the theme used before it. */
  toggleRainbow: () => void;
}

const ThemeModeContext = createContext<ThemeModeContextValue | null>(null);

function readStoredTheme(): ThemeName {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return themeNames.includes(stored as ThemeName) ? (stored as ThemeName) : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

/** Provides the selected Gnomon theme (Slate unless the user chose another). */
export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [themeName, setThemeName] = useState<ThemeName>(readStoredTheme);
  const theme = useMemo(() => createGnomonTheme(palettes[themeName]), [themeName]);

  useEffect(() => {
    document.documentElement.dataset.gnomonTheme = themeName;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', palettes[themeName].base);
    try {
      localStorage.setItem(STORAGE_KEY, themeName);
    } catch {
      // The choice is a convenience; ignore blocked storage.
    }
  }, [themeName]);

  const previous = useRef<ThemeName | null>(null);
  const toggleRainbow = useCallback(() => {
    setThemeName((current) => {
      if (current !== 'rainbow') {
        previous.current = current;
        try {
          localStorage.setItem(PREVIOUS_KEY, current);
        } catch {
          // Ignore blocked storage.
        }
        return 'rainbow';
      }
      let before = previous.current;
      try {
        before ??= localStorage.getItem(PREVIOUS_KEY) as ThemeName | null;
      } catch {
        // Ignore blocked storage.
      }
      return before && before !== 'rainbow' && themeNames.includes(before) ? before : DEFAULT_THEME;
    });
  }, []);

  const value = useMemo(
    () => ({ themeName, setThemeName, toggleRainbow }),
    [themeName, toggleRainbow],
  );
  return (
    <ThemeModeContext.Provider value={value}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        {children}
      </ThemeProvider>
    </ThemeModeContext.Provider>
  );
}

export function useThemeMode(): ThemeModeContextValue {
  const context = useContext(ThemeModeContext);
  if (!context) throw new Error('useThemeMode must be used inside ThemeModeProvider');
  return context;
}
