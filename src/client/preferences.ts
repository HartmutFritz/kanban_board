import { useCallback, useLayoutEffect, useSyncExternalStore } from 'react';

const CHANGE_EVENT = 'teamboard:preferences-changed';
const memoryFallback = new Map<string, string>();
const THEME_KEY = 'teamboard:theme';
export const SIDEBAR_KEY = 'teamboard:sidebar-collapsed';
export const accountPreferencesKey = (userId: string) => `teamboard:account:${userId}`;
/** Storage of earlier versions, read once for migration. */
export const layoutKey = (userId: string) => `teamboard:layout:${userId}`;
export const tipsProgressKey = (userId: string) => `teamboard:tips-seen:${userId}`;
/** How many board tips there are; the progress above counts up to it. */
export const TIP_COUNT = 5;
export const tipsDismissedKey = (userId: string) => `teamboard:tips-dismissed:${userId}`;

export function readPreference(key: string, fallback: string): string {
  if (memoryFallback.has(key)) return memoryFallback.get(key)!;
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
    memoryFallback.delete(key);
  } catch {
    memoryFallback.set(key, value);
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

export function usePreference(key: string, fallback: string) {
  const value = useSyncExternalStore(subscribe, () => readPreference(key, fallback));
  const setValue = useCallback((next: string) => writePreference(key, next), [key]);
  return [value, setValue] as const;
}

export function preferredTheme() {
  return readPreference(
    THEME_KEY,
    matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  ) === 'dark'
    ? 'dark'
    : 'light';
}

export function applyTheme(theme: string) {
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#15171a' : '#ffffff');
}

export function useTheme() {
  const [theme, setTheme] = usePreference(THEME_KEY, preferredTheme());
  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);
  return [theme, setTheme] as const;
}
