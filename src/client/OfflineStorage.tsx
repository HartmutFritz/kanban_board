import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { store } from './store';
import { protectOfflineStorage, type PwaState } from './pwa';
import { ErrorMessage } from './components';

export function OfflineStorage({ userId, pwa }: { userId: string; pwa: PwaState }) {
  const downloaded = useLiveQuery(
    () => store.boards.where('userId').equals(userId).count(),
    [userId],
    0,
  );
  const [persistent, setPersistent] = useState(false);
  const [requested, setRequested] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void navigator.storage
      ?.persisted?.()
      .then(setPersistent)
      .catch(() => {});
  }, []);
  return (
    <fieldset className="settings-section offline-settings">
      <legend>Offline access</legend>
      <dl>
        <div>
          <dt>App cache</dt>
          <dd>
            {pwa.offlineAvailable
              ? 'Ready'
              : !import.meta.env.PROD
                ? 'Production build only'
                : window.isSecureContext
                  ? 'Preparing'
                  : 'Requires HTTPS'}
          </dd>
        </div>
        <div>
          <dt>Downloaded boards</dt>
          <dd>{downloaded}</dd>
        </div>
        <div>
          <dt>Device storage</dt>
          <dd>{persistent ? 'Protected' : 'Best effort'}</dd>
        </div>
      </dl>
      {!persistent && typeof navigator.storage?.persist === 'function' && (
        <button
          className="secondary"
          onClick={async () => {
            setPersistent(await protectOfflineStorage());
            setRequested(true);
          }}
        >
          Protect offline data
        </button>
      )}
      {requested && !persistent && (
        <p className="muted" role="status">
          The browser manages storage protection. Your changes are still saved on this device.
        </p>
      )}
      {pwa.updateAvailable && (
        <button
          className="secondary"
          disabled={updating}
          onClick={async () => {
            setUpdating(true);
            setError('');
            try {
              await pwa.update();
            } catch {
              setError('Could not update the app. Try again when connected.');
            } finally {
              setUpdating(false);
            }
          }}
        >
          {updating ? 'Updating…' : 'Update app'}
        </button>
      )}
      <ErrorMessage message={error || pwa.error} />
    </fieldset>
  );
}
