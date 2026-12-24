import { useCallback, useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { BoardSummary } from '../shared/domain';
import { api, ApiError } from './api';
import { useResume } from './resume';
import { store } from './store';

const selectedKey = (userId: string) => `teamboard:selected:${userId}`;

/**
 * The account's board list (cached for offline use and refreshed from the server) and the
 * selected board, which is remembered per account.
 */
export function useBoards(userId: string | undefined, live = false) {
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState('');
  const summaries = useLiveQuery(
    async () => (userId ? await store.summaries.where('userId').equals(userId).sortBy('name') : []),
    [userId],
  );

  const refresh = useCallback(async () => {
    if (!userId) return;
    try {
      const list = await api<BoardSummary[]>('/boards', {
        headers: { 'X-Teamboard-User': userId },
      });
      await store.transaction('rw', store.summaries, async () => {
        await store.summaries.where('userId').equals(userId).delete();
        await store.summaries.bulkPut(list.map((board) => ({ ...board, userId })));
      });
      setError('');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      setError('Board list could not refresh. Previously downloaded boards are still available.');
    }
  }, [userId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Pushes announce list changes, so polling slows down while they are live.
  useResume(refresh, live ? 300_000 : 30_000);

  useEffect(() => {
    setSelectedId(userId ? (localStorage.getItem(selectedKey(userId)) ?? undefined) : undefined);
  }, [userId]);
  // Whether the selected board is still on this device. A live query, so the selection moves
  // on as soon as a deleted or inaccessible board is removed, in whatever order that happens.
  const selectedStored = useLiveQuery(
    async () =>
      !userId || !selectedId
        ? undefined
        : Boolean(
            (await store.summaries.get([userId, selectedId])) ??
            (await store.boards.get([userId, selectedId])),
          ),
    [userId, selectedId],
  );
  useEffect(() => {
    // Select the first board when none is selected, or when the selected board is gone.
    if (!userId || !summaries) return;
    if (selectedId && selectedStored !== false) return;
    setSelectedId(summaries[0]?.id);
  }, [userId, summaries, selectedId, selectedStored]);
  useEffect(() => {
    if (userId && selectedId) localStorage.setItem(selectedKey(userId), selectedId);
  }, [userId, selectedId]);

  return { summaries, selectedId, select: setSelectedId, refresh, error };
}
