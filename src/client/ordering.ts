import { generateKeyBetween } from 'fractional-indexing';
import { compareTasks, type Task, type TaskFields } from '../shared/domain';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const SUFFIX_LENGTH = 4;

function randomSuffix(random: () => number) {
  let suffix = '';
  for (let index = 0; index < SUFFIX_LENGTH; index++) {
    // Order keys must not end in "0", so the last digit is drawn from 1-z.
    const zeroAllowed = index < SUFFIX_LENGTH - 1;
    const choices = zeroAllowed ? DIGITS.length : DIGITS.length - 1;
    suffix += DIGITS[Math.floor(random() * choices) + (zeroAllowed ? 0 : 1)];
  }
  return suffix;
}

/**
 * Returns an ordering key strictly between `before` and `after` (null means unbounded).
 *
 * Plain fractional indexing is deterministic, so two offline clients appending to the same
 * column produce identical keys. A random suffix keeps concurrent inserts distinct.
 */
export function positionBetween(
  before: string | null,
  after: string | null,
  random: () => number = Math.random,
): string {
  let base = generateKeyBetween(before, after);
  for (;;) {
    // Appending keeps the key above `base`, but can pass `after` when `base` is its prefix
    // (for example null..'a1V' yields 'a1'). Narrow the gap until that cannot happen.
    const candidate = base + randomSuffix(random);
    if (after === null || candidate < after) return candidate;
    base = generateKeyBetween(base, after);
  }
}

/** A key after every task matching `inCell`. */
export function appendPosition(tasks: Task[], inCell: (task: Task) => boolean): string {
  return positionBetween(tasks.filter(inCell).sort(compareTasks).at(-1)?.position ?? null, null);
}

export type DropTarget =
  { kind: 'task'; task: Task } | { kind: 'cell'; columnId: string; assigneeId: string | null };

/**
 * The field changes for dropping `moved` onto a task (insert before it, or after it when moving
 * down within the same cell) or onto a cell's empty space (append). In swimlane view, the
 * destination lane determines the assignee; the standard board preserves it.
 */
export function planDrop(
  tasks: Task[],
  moved: Task,
  target: DropTarget,
  grouped: boolean,
): Partial<TaskFields> {
  const destination = target.kind === 'task' ? target.task : undefined;
  const columnId = destination?.columnId ?? (target.kind === 'cell' ? target.columnId : '');
  const assigneeId = !grouped
    ? moved.assigneeId
    : destination
      ? destination.assigneeId
      : target.kind === 'cell'
        ? target.assigneeId
        : null;
  const cell = tasks
    .filter((task) => task.columnId === columnId && (!grouped || task.assigneeId === assigneeId))
    .sort(compareTasks);
  const siblings = cell.filter((task) => task.id !== moved.id);
  let insertion = destination
    ? siblings.findIndex((task) => task.id === destination.id)
    : siblings.length;
  const from = cell.findIndex((task) => task.id === moved.id);
  if (destination && from >= 0 && from < cell.findIndex((task) => task.id === destination.id))
    insertion += 1;
  const before = siblings[insertion - 1]?.position ?? null;
  // Older data can contain equal keys, and nothing fits between equal keys. Place the task
  // after that group instead of reusing the shared key, which would order it by ID.
  const after =
    siblings.slice(insertion).find((task) => before === null || task.position > before)?.position ??
    null;
  const changes: Partial<TaskFields> = { position: positionBetween(before, after) };
  if (moved.columnId !== columnId) changes.columnId = columnId;
  if (moved.assigneeId !== assigneeId) changes.assigneeId = assigneeId;
  return changes;
}
