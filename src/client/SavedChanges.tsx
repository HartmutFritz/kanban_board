import { useState } from 'react';
import { expectedFor, type BoardSnapshot, type Operation } from '../shared/domain';
import { ErrorMessage } from './components';
import { store, type PendingOperation } from './store';

function SavedChange({
  entry,
  userId,
  board,
}: {
  entry: PendingOperation;
  userId: string;
  board: BoardSnapshot;
}) {
  const [error, setError] = useState('');
  async function retry() {
    const current = (await store.view(userId, board.id)).board;
    const task = current?.tasks.find((task) => task.id === entry.operation.taskId);
    if (!task) {
      setError('This task no longer exists. Copy your saved change before dismissing it.');
      return;
    }
    const id = crypto.randomUUID();
    const operation: Operation =
      entry.operation.type === 'update'
        ? { ...entry.operation, id, expected: expectedFor(task, entry.operation.changes) }
        : entry.operation.type === 'delete'
          ? { ...entry.operation, id, expectedVersion: task.version }
          : { ...entry.operation, id };
    try {
      await store.transaction('rw', store.outbox, async () => {
        await store.outbox.delete(entry.sequence!);
        await store.enqueue(userId, board.id, operation, entry.label);
      });
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not retry the change.');
    }
  }
  return (
    <article className="saved-change">
      <strong>{entry.label}</strong>
      <p>{entry.message}</p>
      {entry.operation.type !== 'delete' && (
        <pre>
          {JSON.stringify(
            entry.operation.type === 'create' ? entry.operation.task : entry.operation.changes,
            null,
            2,
          )}
        </pre>
      )}
      <ErrorMessage message={error} />
      <div className="inline-actions">
        {entry.status === 'conflict' && (
          <button className="secondary" onClick={() => void retry()}>
            Apply my change to latest version
          </button>
        )}
        <button
          className="text-button"
          onClick={() => {
            void store.outbox
              .delete(entry.sequence!)
              .catch((error: Error) => setError(error.message));
          }}
        >
          Dismiss saved change
        </button>
      </div>
    </article>
  );
}

/** Changes the server did not apply (conflicts and refusals), kept for the user to review. */
export function SavedChanges({
  entries,
  userId,
  board,
}: {
  entries: PendingOperation[];
  userId: string;
  board: BoardSnapshot;
}) {
  return (
    <section className="saved-changes">
      <h2>Changes that need your attention</h2>
      <p>These changes were not applied. Review the current task before applying your version.</p>
      {entries.map((entry) => (
        <SavedChange key={entry.id} entry={entry} userId={userId} board={board} />
      ))}
    </section>
  );
}
