import 'fake-indexeddb/auto';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  actionForKey,
  advanceTask,
  defaultBindings,
  describeShortcuts,
  directionForKey,
  moveTask,
  navigateTask,
  resolveShortcuts,
  shortcutKey,
} from '../src/client/task-shortcuts';
import { BoardStore } from '../src/client/store';
import {
  compareTasks,
  evaluateOperation,
  projectOperation,
  shortcutsSchema,
  type BoardSnapshot,
  type TaskFields,
} from '../src/shared/domain';
import { createTask, emptyBoard, userId } from './fixtures';

function add(board: BoardSnapshot, title: string, fields: Partial<TaskFields> = {}) {
  const creation = createTask(board, title);
  creation.task = { ...creation.task, ...fields };
  return projectOperation(board, creation);
}

describe('arrow and Vim task navigation', () => {
  it('selects the top-left visible task for every initial navigation key', () => {
    let board = emptyBoard();
    board = add(board, 'Top left', { position: 'a1' });
    board = add(board, 'Earlier rank in Done', { columnId: board.columns[3]!.id, position: 'Zz' });
    for (const key of ['h', 'j', 'k', 'l', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'ArrowRight']) {
      const direction = directionForKey(key)!;
      expect(navigateTask(board, [...board.tasks].sort(compareTasks), null, direction, false)).toBe(
        board.tasks[0]!.id,
      );
      expect(navigateTask(board, board.tasks, randomUUID(), direction, false)).toBe(
        board.tasks[0]!.id,
      );
    }
    expect(navigateTask(board, [], null, 'down', false)).toBeNull();
  });
  it('moves within columns, preserves the row horizontally, and skips empty columns', () => {
    let board = emptyBoard();
    board = add(board, 'A', { position: 'a0' });
    board = add(board, 'B', { position: 'a1' });
    board = add(board, 'C', { columnId: board.columns[1]!.id, position: 'a0' });
    board = add(board, 'D', { columnId: board.columns[1]!.id, position: 'a1' });
    board = add(board, 'E', { columnId: board.columns[3]!.id });
    const [a, b, c, d, e] = board.tasks;
    expect(navigateTask(board, board.tasks, a!.id, 'down', false)).toBe(b!.id);
    expect(navigateTask(board, board.tasks, b!.id, 'up', false)).toBe(a!.id);
    expect(navigateTask(board, board.tasks, b!.id, 'right', false)).toBe(d!.id);
    expect(navigateTask(board, board.tasks, d!.id, 'left', false)).toBe(b!.id);
    expect(navigateTask(board, board.tasks, c!.id, 'right', false)).toBe(e!.id);
    expect(navigateTask(board, board.tasks, e!.id, 'right', false)).toBe(e!.id);
    expect(navigateTask(board, board.tasks, b!.id, 'down', false)).toBe(b!.id);
    expect(navigateTask(board, [c!, e!], a!.id, 'left', false)).toBe(c!.id);
  });
  it('keeps sparsely populated swimlanes reachable without changing assignees', () => {
    let board = emptyBoard();
    board = add(board, 'Assigned', { assigneeId: userId });
    board = add(board, 'Unassigned', { columnId: board.columns[3]!.id });
    const [a, b] = board.tasks;
    expect(navigateTask(board, board.tasks, a!.id, 'down', true)).toBe(b!.id);
    expect(navigateTask(board, board.tasks, b!.id, 'up', true)).toBe(a!.id);
    expect(board.tasks.map((task) => task.assigneeId)).toEqual([userId, null]);
  });
});

describe('advance-column shortcut', () => {
  let database: BoardStore | undefined;
  afterEach(async () => {
    await database?.delete();
  });

  it('serializes rapid presses, preserves assignees, and stops at Done', async () => {
    database = new BoardStore(`advance-${randomUUID()}`);
    let board = emptyBoard();
    board = add(board, 'Advance me', { assigneeId: userId });
    board = add(board, 'Existing Doing task', { columnId: board.columns[1]!.id });
    await database.saveSnapshot(userId, board);
    const id = board.tasks[0]!.id;
    await Promise.all([
      advanceTask(database, userId, board.id, id, true),
      advanceTask(database, userId, board.id, id, true),
      advanceTask(database, userId, board.id, id, true),
    ]);
    expect(await advanceTask(database, userId, board.id, id, true)).toBeUndefined();
    database.close();
    await database.open();
    const entries = await database.outbox.orderBy('sequence').toArray();
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(evaluateOperation(board, entry.operation).status).toBe('applied');
      board = projectOperation(board, entry.operation);
    }
    expect(board.tasks.find((task) => task.id === id)).toMatchObject({
      columnId: board.columns[3]!.id,
      assigneeId: userId,
    });
  });

  it('advances a newly created offline task and appends it to the next column', async () => {
    database = new BoardStore(`advance-${randomUUID()}`);
    let board = emptyBoard();
    board = add(board, 'Already Doing', { columnId: board.columns[1]!.id });
    await database.saveSnapshot(userId, board);
    const creation = createTask(board, 'Quick add');
    await database.enqueue(userId, board.id, creation, 'Create');
    await advanceTask(database, userId, board.id, creation.taskId, false);
    const view = (await database.view(userId, board.id)).board!;
    expect(
      view.tasks
        .filter((task) => task.columnId === board.columns[1]!.id)
        .sort(compareTasks)
        .map((task) => task.title),
    ).toEqual(['Already Doing', 'Quick add']);
    for (const entry of await database.outbox.orderBy('sequence').toArray()) {
      expect(evaluateOperation(board, entry.operation).status).toBe('applied');
      board = projectOperation(board, entry.operation);
    }
    expect(board.tasks.find((task) => task.id === creation.taskId)?.assigneeId).toBeNull();
  });
});

describe('move shortcuts', () => {
  let database: BoardStore | undefined;
  afterEach(async () => {
    await database?.delete();
  });

  it('moves a task left and right between columns, and up and down within its cell', async () => {
    database = new BoardStore(`move-${randomUUID()}`);
    let board = emptyBoard();
    const doing = board.columns[1]!.id;
    for (const [index, title] of ['One', 'Two', 'Three'].entries())
      board = add(board, title, { columnId: doing, position: `a${index + 1}` });
    board = add(board, 'Other lane', { columnId: doing, assigneeId: userId });
    await database.saveSnapshot(userId, board);
    const id = (title: string) => board.tasks.find((task) => task.title === title)!.id;
    const order = async () =>
      (await database!.view(userId, board.id))
        .board!.tasks.filter((task) => task.columnId === doing && task.assigneeId === null)
        .sort(compareTasks)
        .map((task) => task.title);

    await moveTask(database, userId, board.id, id('One'), 'down', true);
    expect(await order()).toEqual(['Two', 'One', 'Three']);
    await moveTask(database, userId, board.id, id('Three'), 'up', true);
    expect(await order()).toEqual(['Two', 'Three', 'One']);
    // At the edge of its cell (its lane, in swimlane view) a task stays.
    expect(await moveTask(database, userId, board.id, id('One'), 'down', true)).toBeUndefined();
    expect(await moveTask(database, userId, board.id, id('Two'), 'up', true)).toBeUndefined();
    await moveTask(database, userId, board.id, id('Two'), 'left', true);
    const view = (await database.view(userId, board.id)).board!;
    expect(view.tasks.find((task) => task.title === 'Two')!.columnId).toBe(board.columns[0]!.id);
    expect(await moveTask(database, userId, board.id, id('Two'), 'left', true)).toBeUndefined();
    for (const entry of await database.outbox.orderBy('sequence').toArray()) {
      expect(evaluateOperation(board, entry.operation).status).toBe('applied');
      board = projectOperation(board, entry.operation);
    }
  });
});

describe('customizable shortcut keys', () => {
  it('moves the focused task with Shift+h/j/k/l, apart from focusing with h/j/k/l', () => {
    expect(actionForKey('H', defaultBindings, true)).toBe('moveLeft');
    expect(actionForKey('J', defaultBindings, true)).toBe('moveDown');
    expect(actionForKey('K', defaultBindings, true)).toBe('moveUp');
    expect(actionForKey('L', defaultBindings, true)).toBe('moveRight');
    expect(directionForKey('J', defaultBindings, true)).toBeUndefined();
    // Caps Lock without Shift still focuses the task below.
    expect(directionForKey('J', defaultBindings, false)).toBe('down');
  });

  it('ignores stored keys of actions that no longer exist', () => {
    expect(shortcutsSchema.parse({ nextBoard: 'J', previousBoard: null, add: 'n' })).toEqual({
      add: 'n',
    });
  });

  it('applies choices to the defaults, with arrows always navigating', () => {
    const bindings = resolveShortcuts({ left: 'a', add: 'n', advance: null });
    expect(bindings).toMatchObject({ left: 'a', down: 'j', add: 'n', advance: null, search: '/' });
    expect(directionForKey('a', bindings)).toBe('left');
    expect(directionForKey('h', bindings)).toBeUndefined();
    expect(directionForKey('ArrowLeft', bindings)).toBe('left');
    expect(actionForKey('N', bindings, false)).toBe('add');
    expect(actionForKey('N', bindings, true)).toBeUndefined();
    expect(actionForKey('d', bindings)).toBeUndefined();
    expect(actionForKey('/', bindings)).toBe('search');
  });

  it('gives a key chosen twice to the first action only', () => {
    // Two devices can each assign "x" before they synchronize.
    expect(resolveShortcuts({ add: 'x', advance: 'x' })).toMatchObject({ add: 'x', advance: null });
    expect(resolveShortcuts({ add: 'h' })).toMatchObject({ left: 'h', add: null });
  });

  it('accepts single printable keys only', () => {
    // Shift+letter is the capital letter; Caps Lock alone is not.
    expect(shortcutKey('K', true)).toBe('K');
    expect(shortcutKey('K', false)).toBe('k');
    expect(shortcutKey('k', true)).toBe('K');
    expect(shortcutKey('?', true)).toBe('?');
    expect(shortcutKey('?')).toBe('?');
    for (const key of [' ', 'Enter', 'Shift', 'ArrowUp', 'Dead'])
      expect(shortcutKey(key)).toBe(undefined);
  });

  it('describes the keys in use for screen readers', () => {
    expect(describeShortcuts(resolveShortcuts({}))).toContain('arrow keys or h j k l');
    const text = describeShortcuts(resolveShortcuts({ down: null, add: 'n', advance: null }));
    expect(text).toContain('Use arrow keys to focus tasks.');
    expect(text).toContain(
      'Press Enter for details, n for a new task in the first column, or question mark for all shortcuts.',
    );
  });
});
