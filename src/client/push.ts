import { useEffect, useRef } from 'react';

/** What the server announces. Each event is a hint; handlers fetch the changes themselves. */
export interface PushHandlers {
  /** A board this account belongs to changed. */
  board: (boardId: string, revision: number) => void;
  /** This account's board list changed: added, removed, deleted, renamed, or roles. */
  boards: (boardId: string) => void;
  /** This account's synchronized preferences changed on another device. */
  preferences: () => void;
  /** Events may have been missed (connection opened or the server reconnected). */
  sync: () => void;
  /** Whether the stream is connected; polling slows down while it is. */
  status: (connected: boolean) => void;
}

const FIRST_RETRY = 5_000;
const LAST_RETRY = 120_000;

/**
 * Keeps a server-sent event stream open while the page is visible and online. Hidden pages
 * close it, so phones and background tabs hold no connection; the resume scheduler synchronizes
 * when they come back. A refused stream (expired session, too many tabs) is retried with a
 * growing delay, while regular polling keeps working.
 */
export function usePush(userId: string | undefined, handlers: PushHandlers) {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    if (!userId || typeof EventSource === 'undefined') return;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY;
    const parse = (event: Event) => {
      try {
        return JSON.parse((event as MessageEvent<string>).data) as Record<string, unknown>;
      } catch {
        return {};
      }
    };
    function open() {
      if (source || document.hidden || !navigator.onLine) return;
      clearTimeout(retry);
      const stream = new EventSource(`/api/events?user=${encodeURIComponent(userId!)}`);
      source = stream;
      stream.onopen = () => {
        delay = FIRST_RETRY;
        latest.current.status(true);
        latest.current.sync();
      };
      stream.onerror = () => {
        latest.current.status(false);
        // Dropped connections reconnect on their own; refused ones are closed for good.
        if (stream.readyState !== EventSource.CLOSED) return;
        source = undefined;
        retry = setTimeout(open, delay);
        delay = Math.min(delay * 2, LAST_RETRY);
      };
      stream.addEventListener('board', (event) => {
        const data = parse(event);
        if (typeof data.boardId === 'string' && typeof data.revision === 'number')
          latest.current.board(data.boardId, data.revision);
      });
      stream.addEventListener('boards', (event) => {
        const data = parse(event);
        if (typeof data.boardId === 'string') latest.current.boards(data.boardId);
      });
      stream.addEventListener('preferences', () => latest.current.preferences());
      stream.addEventListener('sync', () => latest.current.sync());
    }
    function close() {
      clearTimeout(retry);
      source?.close();
      source = undefined;
      latest.current.status(false);
    }
    const visibility = () => (document.hidden ? close() : open());
    open();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('online', open);
    window.addEventListener('offline', close);
    return () => {
      close();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('online', open);
      window.removeEventListener('offline', close);
    };
  }, [userId]);
}
