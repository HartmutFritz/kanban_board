import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useResume } from './resume';

export function usePwa() {
  const registration = useRef<ServiceWorkerRegistration | undefined>(undefined);
  const [offlineAvailable, setOfflineAvailable] = useState(
    Boolean(navigator.serviceWorker?.controller),
  );
  const [error, setError] = useState('');
  const {
    needRefresh: [updateAvailable],
    updateServiceWorker,
  } = useRegisterSW({
    immediate: true,
    onRegisteredSW(_url, value) {
      registration.current = value;
    },
    onRegisterError() {
      setError('Offline app installation could not finish. Reconnect and reopen the app to retry.');
    },
  });
  useEffect(() => {
    const controlled = () => setOfflineAvailable(Boolean(navigator.serviceWorker?.controller));
    navigator.serviceWorker?.addEventListener('controllerchange', controlled);
    return () => navigator.serviceWorker?.removeEventListener('controllerchange', controlled);
  }, []);
  // Look for a new app version when the app resumes, at most once a minute.
  const lastCheck = useRef(0);
  useResume(() => {
    if (!document.hidden && Date.now() - lastCheck.current > 60_000) {
      lastCheck.current = Date.now();
      void registration.current?.update().catch(() => {});
    }
  });
  return { offlineAvailable, updateAvailable, error, update: () => updateServiceWorker(true) };
}
export type PwaState = ReturnType<typeof usePwa>;

export async function protectOfflineStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export function useViewportHeight() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const resize = () =>
      document.documentElement.style.setProperty(
        '--viewport-height',
        `${viewport?.height ?? innerHeight}px`,
      );
    resize();
    viewport?.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    return () => {
      viewport?.removeEventListener('resize', resize);
      window.removeEventListener('resize', resize);
    };
  }, []);
}
