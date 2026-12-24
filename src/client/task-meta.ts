import { labelsOf, taskLabels, type BoardSnapshot, type Task } from '../shared/domain';

/** Today's date on this device, as YYYY-MM-DD. Due dates are calendar dates without a zone. */
export function today(now = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** The date `days` after a YYYY-MM-DD date. */
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

type DueState = 'overdue' | 'today' | 'upcoming';

/** How urgent a due date is. Tasks in the done column are never overdue. */
export function dueState(
  task: Pick<Task, 'dueDate'>,
  done: boolean,
  on = today(),
): DueState | undefined {
  if (!task.dueDate) return undefined;
  if (done) return 'upcoming';
  if (task.dueDate < on) return 'overdue';
  if (task.dueDate === on) return 'today';
  return 'upcoming';
}

/** "3 Dec", or "3 Dec 2027" outside the current year. */
export function formatDue(date: string, on = today()) {
  const value = new Date(`${date}T00:00:00Z`);
  return value.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(date.slice(0, 4) === on.slice(0, 4) ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  });
}

/** Toolbar filter: all tasks, overdue, due within a week, or one label (`label:<id>`). */
export type TaskFilter = '' | 'overdue' | 'week' | `label:${string}`;

export function matchesFilter(
  task: Task,
  filter: TaskFilter,
  board: BoardSnapshot,
  on = today(),
): boolean {
  if (!filter) return true;
  if (filter.startsWith('label:')) return taskLabels(task).includes(filter.slice(6));
  const done = board.columns.find((column) => column.done)?.id === task.columnId;
  if (done || !task.dueDate) return false;
  if (filter === 'overdue') return task.dueDate < on;
  return task.dueDate <= addDays(on, 6);
}

/** The task's labels in the board's order, skipping any the board no longer has. */
export function labelsFor(task: Task, board: BoardSnapshot) {
  const ids = new Set(taskLabels(task));
  return labelsOf(board).filter((label) => ids.has(label.id));
}
