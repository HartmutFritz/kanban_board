import type { SyncStatus } from './sync';

function label(status: SyncStatus, pendingCount: number, reviewCount: number) {
  if (status === 'offline') return 'Working offline';
  if (status === 'auth') return 'Sign in to sync';
  if (status === 'error') return 'Sync needs attention';
  if (status === 'syncing') return 'Synchronizing…';
  if (pendingCount) return 'Changes saved locally';
  if (reviewCount) return 'Saved changes need review';
  return 'All changes synced';
}

/** The header's synchronization status, with a retry or sign-in action when needed. */
export function SyncState({
  status,
  pendingCount,
  reviewCount,
  onRetry,
  onSignIn,
}: {
  status: SyncStatus;
  pendingCount: number;
  reviewCount: number;
  onRetry: () => void;
  onSignIn: () => void;
}) {
  return (
    <div className={`sync-state ${status} ${reviewCount ? 'review' : ''}`} role="status">
      <i />
      <span>{label(status, pendingCount, reviewCount)}</span>
      {pendingCount > 0 && <span className="pending-badge">{pendingCount}</span>}
      {['error', 'offline'].includes(status) && (
        <button className="text-button" onClick={onRetry}>
          Retry
        </button>
      )}
      {status === 'auth' && (
        <button className="text-button" onClick={onSignIn}>
          Sign in
        </button>
      )}
    </div>
  );
}
