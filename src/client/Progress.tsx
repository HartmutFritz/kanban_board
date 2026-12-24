import type { Progress } from '../shared/domain';

const describe = ({ done, total }: Progress) =>
  `${done} of ${total} ${total === 1 ? 'task' : 'tasks'} done`;

/** The share of a board's tasks in its done column. Hidden without a done column or tasks. */
export function BoardProgress({ progress }: { progress: Progress | undefined }) {
  if (!progress?.total) return null;
  const percent = Math.round((progress.done / progress.total) * 100);
  return (
    <div className="board-progress">
      <div
        className="progress-track"
        role="progressbar"
        aria-label="Tasks done"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
        aria-valuetext={describe(progress)}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <span className="progress-text">
        {progress.done}/{progress.total} done
      </span>
    </div>
  );
}

/** A compact count for the sidebar, e.g. "12/30". */
export function ProgressCount({ progress }: { progress: Progress | undefined }) {
  if (!progress?.total) return null;
  return (
    <span className="sidebar-label board-count" title={describe(progress)}>
      {progress.done}/{progress.total}
    </span>
  );
}
