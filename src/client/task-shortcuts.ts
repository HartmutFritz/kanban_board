import {
  compareTasks,
  DEFAULT_SHORTCUTS,
  expectedFor,
  SHORTCUT_ACTIONS,
  type BoardSnapshot,
  type ShortcutAction,
  type Shortcuts,
  type Task,
  type TaskFields,
} from '../shared/domain';
import { appendPosition, planDrop } from './ordering';
import type { BoardStore } from './store';

export type Direction = 'left' | 'down' | 'up' | 'right';
const arrows: Record<string, Direction> = {
  ArrowLeft: 'left',
  ArrowDown: 'down',
  ArrowUp: 'up',
  ArrowRight: 'right',
};

/** What each shortcut does, for the shortcut editor and the help. */
export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  left: 'Focus the task to the left',
  down: 'Focus the task below',
  up: 'Focus the task above',
  right: 'Focus the task to the right',
  add: 'New task in the first column',
  advance: 'Move the focused task one column right',
  moveLeft: 'Move the focused task left',
  moveDown: 'Move the focused task down',
  moveUp: 'Move the focused task up',
  moveRight: 'Move the focused task right',
  search: 'Search tasks',
  help: 'Show keyboard shortcuts and tips',
  delete: 'Delete the focused task (asks first)',
  undo: 'Undo the last move of a task',
};

/** The key of each action, or null when it is turned off. */
export type Bindings = Record<ShortcutAction, string | null>;

/**
 * The account's choices applied to the defaults. Two devices can each give one key to a
 * different action before they synchronize; the action listed first keeps it.
 */
export function resolveShortcuts(choices: Shortcuts): Bindings {
  const bindings = {} as Bindings;
  const used = new Set<string>();
  for (const action of SHORTCUT_ACTIONS) {
    const choice = choices[action];
    const key = choice === undefined ? DEFAULT_SHORTCUTS[action] : choice;
    bindings[action] = key && !used.has(key) ? key : null;
    if (key) used.add(key);
  }
  return bindings;
}
export const defaultBindings = resolveShortcuts({});

/**
 * The shortcut key a key press stands for: one printable character. Shift+letter is the capital
 * letter, a separate key. With `shift` given, Caps Lock is ignored: a letter is capital exactly
 * when Shift is held.
 */
export function shortcutKey(key: string, shift?: boolean) {
  if ([...key].length !== 1 || !key.trim()) return undefined;
  const letter = key.toLowerCase() !== key.toUpperCase();
  if (!letter || shift === undefined) return key;
  return shift ? key.toUpperCase() : key.toLowerCase();
}

export function actionForKey(
  key: string,
  bindings: Bindings,
  shift?: boolean,
): ShortcutAction | undefined {
  const pressed = shortcutKey(key, shift);
  return pressed ? SHORTCUT_ACTIONS.find((action) => bindings[action] === pressed) : undefined;
}

/** Readable name of a shortcut key, for labels and screen reader instructions. */
export function keyName(key: string) {
  return ({ '/': 'slash', '?': 'question mark', ',': 'comma', '.': 'period' } as const)[key] ?? key;
}

/** Screen reader instructions for task cards, with the account's keys. */
export function describeShortcuts(bindings: Bindings) {
  const keys = [bindings.left, bindings.down, bindings.up, bindings.right];
  const moves = [bindings.moveLeft, bindings.moveDown, bindings.moveUp, bindings.moveRight];
  const navigation = keys.every(Boolean) ? `arrow keys or ${keys.join(' ')}` : 'arrow keys';
  const extras = [
    bindings.add && `${keyName(bindings.add)} for a new task in the first column`,
    bindings.advance && `${keyName(bindings.advance)} to advance one column`,
    bindings.help && `${keyName(bindings.help)} for all shortcuts`,
  ].filter(Boolean);
  return [
    `Use ${navigation} to focus tasks.`,
    `Press Enter for details${extras.length ? `, ${extras.join(', or ')}` : ''}.`,
    moves.every(Boolean)
      ? `Press ${moves.join(' ')} to move the focused task left, down, up, or right.`
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Arrow keys always navigate; the four navigation shortcuts do as well. */
export function directionForKey(
  key: string,
  bindings = defaultBindings,
  shift?: boolean,
): Direction | undefined {
  if (Object.hasOwn(arrows, key)) return arrows[key];
  const action = actionForKey(key, bindings, shift);
  return action === 'left' || action === 'down' || action === 'up' || action === 'right'
    ? action
    : undefined;
}

export function navigateTask(
  board: BoardSnapshot,
  visibleTasks: Task[],
  currentId: string | null,
  direction: Direction,
  grouped: boolean,
): string | null {
  const lanes = grouped ? [...board.members.map((member) => member.id), null] : [null];
  const cells = lanes.map((assigneeId) =>
    board.columns.map((column) =>
      visibleTasks
        .filter(
          (task) => task.columnId === column.id && (!grouped || task.assigneeId === assigneeId),
        )
        .sort(compareTasks),
    ),
  );
  const first = cells.flat(2)[0];
  if (!first) return null;
  let current: { lane: number; column: number; row: number } | undefined;
  for (const [lane, columns] of cells.entries())
    for (const [column, tasks] of columns.entries()) {
      const row = tasks.findIndex((task) => task.id === currentId);
      if (row >= 0) current = { lane, column, row };
    }
  // The first navigation key establishes a cursor; it does not also step past it.
  if (!current) return first.id;
  const { lane, column, row } = current;
  if (direction === 'left' || direction === 'right') {
    const step = direction === 'left' ? -1 : 1;
    for (let next = column + step; next >= 0 && next < board.columns.length; next += step) {
      const tasks = cells[lane]![next]!;
      if (tasks.length) return tasks[Math.min(row, tasks.length - 1)]!.id;
    }
  } else {
    const step = direction === 'up' ? -1 : 1;
    const neighbor = cells[lane]![column]![row + step];
    if (neighbor) return neighbor.id;
    // At a swimlane boundary, prefer the same column, then the closest populated
    // column. This keeps rows with tasks in different columns keyboard-reachable.
    for (let next = lane + step; next >= 0 && next < cells.length; next += step) {
      const populated = cells[next]!.map((tasks, index) => ({ tasks, index }))
        .filter((cell) => cell.tasks.length)
        .sort(
          (a, b) => Math.abs(a.index - column) - Math.abs(b.index - column) || a.index - b.index,
        );
      const destination = populated[0]?.tasks;
      if (destination) return direction === 'down' ? destination[0]!.id : destination.at(-1)!.id;
    }
  }
  return currentId;
}

/** The shortcut actions that move the focused task, and where to. */
export const MOVE_ACTIONS = {
  advance: 'right',
  moveLeft: 'left',
  moveDown: 'down',
  moveUp: 'up',
  moveRight: 'right',
} as const satisfies Partial<Record<ShortcutAction, Direction>>;

/**
 * Moves a task one step. Left and right go to the end of the neighboring column (the same
 * assignee lane in swimlane view); up and down swap it with its neighbor in its cell. In swimlane
 * view, up and down continue past the edge of the cell into the same column of the lane above
 * (its end) or below (its start), which assigns the task to that lane's person. `lanes` is the
 * order of the lanes, as this person sees them. A task at the edge of the board stays.
 */
export async function moveTask(
  database: BoardStore,
  userId: string,
  boardId: string,
  taskId: string,
  direction: Direction,
  grouped: boolean,
  lanes: (string | null)[] = [],
) {
  return database.transaction('rw', database.boards, database.outbox, async () => {
    const board = (await database.view(userId, boardId)).board;
    if (!board) throw new Error('Download this board before moving tasks.');
    const task = board.tasks.find((task) => task.id === taskId);
    if (!task) return;
    let changes: Partial<TaskFields>;
    let description: string;
    if (direction === 'left' || direction === 'right') {
      const index = board.columns.findIndex((column) => column.id === task.columnId);
      const next = index < 0 ? undefined : board.columns[index + (direction === 'left' ? -1 : 1)];
      if (!next) return;
      changes = {
        columnId: next.id,
        position: appendPosition(
          board.tasks,
          (other) =>
            other.columnId === next.id && (!grouped || other.assigneeId === task.assigneeId),
        ),
      };
      description = `Move “${task.title}” to ${next.name}`;
    } else {
      const cell = board.tasks
        .filter(
          (other) =>
            other.columnId === task.columnId && (!grouped || other.assigneeId === task.assigneeId),
        )
        .sort(compareTasks);
      const up = direction === 'up';
      const neighbor = cell[cell.findIndex((other) => other.id === taskId) + (up ? -1 : 1)];
      if (neighbor) {
        // Dropping on the neighbor puts the task before it (up) or after it (down).
        changes = planDrop(board.tasks, task, { kind: 'task', task: neighbor }, grouped);
        description = `Move “${task.title}” ${direction}`;
      } else {
        const lane = grouped ? lanes.indexOf(task.assigneeId) : -1;
        if (lane < 0) return;
        const next = lane + (up ? -1 : 1);
        if (next < 0 || next >= lanes.length) return;
        const assigneeId = lanes[next]!;
        const first = up
          ? undefined
          : board.tasks
              .filter(
                (other) => other.columnId === task.columnId && other.assigneeId === assigneeId,
              )
              .sort(compareTasks)[0];
        // Into the lane below: before its first task. Into the lane above: after its last.
        changes = planDrop(
          board.tasks,
          task,
          first
            ? { kind: 'task', task: first }
            : { kind: 'cell', columnId: task.columnId, assigneeId },
          grouped,
        );
        const name = board.members.find((member) => member.id === assigneeId)?.name ?? 'Unassigned';
        description = `Move “${task.title}” to ${name}`;
      }
    }
    const id = crypto.randomUUID();
    await database.enqueue(
      userId,
      boardId,
      { id, type: 'update', taskId, changes, expected: expectedFor(task, changes) },
      description,
    );
    // `before` is the task as this move found it, which a quick earlier press may have changed.
    return { taskId, version: id, changes, before: task };
  });
}

/** Moves a task to the end of the next column; the advance shortcut. */
export function advanceTask(
  database: BoardStore,
  userId: string,
  boardId: string,
  taskId: string,
  grouped: boolean,
) {
  return moveTask(database, userId, boardId, taskId, 'right', grouped);
}
