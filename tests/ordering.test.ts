import { describe, expect, it } from 'vitest';
import { appendPosition, planDrop, positionBetween } from '../src/client/ordering';
import {
  compareTasks,
  projectOperation,
  taskFieldsSchema,
  type BoardSnapshot,
} from '../src/shared/domain';
import { createTask, emptyBoard, userId } from './fixtures';

const validKey = (key: string) => taskFieldsSchema.shape.position.safeParse(key).success;

function board(positions: string[], columnIndex = 0) {
  let result = emptyBoard();
  for (const [index, position] of positions.entries()) {
    const creation = createTask(result, `Task ${index}`);
    creation.task = { ...creation.task, position, columnId: result.columns[columnIndex]!.id };
    result = projectOperation(result, creation);
  }
  return result;
}
function withTask(
  snapshot: BoardSnapshot,
  title: string,
  fields: Partial<BoardSnapshot['tasks'][number]>,
) {
  const creation = createTask(snapshot, title);
  creation.task = { ...creation.task, ...fields };
  const next = projectOperation(snapshot, creation);
  return { snapshot: next, task: next.tasks.find((task) => task.id === creation.taskId)! };
}
const titles = (snapshot: BoardSnapshot, columnId: string) =>
  snapshot.tasks
    .filter((task) => task.columnId === columnId)
    .sort(compareTasks)
    .map((task) => task.title);

describe('task ordering keys', () => {
  it('produces valid keys strictly between their bounds, including prefix bounds', () => {
    const bounds: [string | null, string | null][] = [
      [null, null],
      ['a0', null],
      [null, 'a0'],
      ['a0', 'a1'],
      // Plain fractional indexing returns a prefix of the upper bound for these.
      [null, 'a1V'],
      ['a0', 'a0V'],
      ['a0V', 'a0V1'],
      ['Zz', 'a0'],
    ];
    for (const [before, after] of bounds)
      for (let attempt = 0; attempt < 200; attempt++) {
        const key = positionBetween(before, after);
        expect(validKey(key), key).toBe(true);
        if (before !== null) expect(key > before, `${key} > ${before}`).toBe(true);
        if (after !== null) expect(key < after, `${key} < ${after}`).toBe(true);
      }
    // Extreme random draws must stay valid: no trailing zero, no out-of-range digit.
    for (const random of [() => 0, () => 0.999_999]) {
      const key = positionBetween('a0', 'a1', random);
      expect(validKey(key), key).toBe(true);
      expect(key.endsWith('0')).toBe(false);
    }
  });

  it('gives concurrent offline appends to the same column distinct keys', () => {
    // Several devices append to the same column while offline. With about 14.5 million possible
    // suffixes, 200 rounds of three devices collide roughly once in 25,000 test runs. (Equal
    // keys are still handled: task IDs break the tie and drops move past them.)
    for (let round = 0; round < 200; round++) {
      const keys = new Set(Array.from({ length: 3 }, () => positionBetween('a0', null)));
      expect(keys.size).toBe(3);
    }
  });

  it('keeps keys short under repeated insertion into the same gap', () => {
    let after = 'a1';
    for (let insert = 0; insert < 300; insert++) after = positionBetween('a0', after);
    expect(after.length).toBeLessThan(80);
  });
});

describe('dropping tasks', () => {
  it('inserts before a target from another column and appends on empty cell space', () => {
    const snapshot = board(['a0', 'a1', 'a2']);
    const [backlog, doing] = [snapshot.columns[0]!.id, snapshot.columns[1]!.id];
    const { snapshot: moved, task } = withTask(snapshot, 'Moved', {
      columnId: doing,
      position: 'a0',
    });
    const onTarget = planDrop(moved.tasks, task, { kind: 'task', task: moved.tasks[1]! }, false);
    expect(onTarget.columnId).toBe(backlog);
    expect(onTarget.assigneeId).toBeUndefined();
    const placed = moved.tasks.map((item) =>
      item.id === task.id ? { ...item, ...onTarget } : item,
    );
    expect(titles({ ...moved, tasks: placed }, backlog)).toEqual([
      'Task 0',
      'Moved',
      'Task 1',
      'Task 2',
    ]);
    const appended = planDrop(
      moved.tasks,
      task,
      { kind: 'cell', columnId: backlog, assigneeId: null },
      false,
    );
    expect(appended.position! > 'a2').toBe(true);
  });

  it('places a task after its target when moving down within the same cell', () => {
    const snapshot = board(['a0', 'a1', 'a2']);
    const [first, , last] = [...snapshot.tasks].sort(compareTasks);
    const changes = planDrop(snapshot.tasks, first!, { kind: 'task', task: last! }, false);
    expect(changes).toEqual({ position: expect.any(String) });
    const tasks = snapshot.tasks.map((item) =>
      item.id === first!.id ? { ...item, ...changes } : item,
    );
    expect(titles({ ...snapshot, tasks }, snapshot.columns[0]!.id)).toEqual([
      'Task 1',
      'Task 2',
      'Task 0',
    ]);
  });

  it('never reuses a key shared by concurrently created tasks', () => {
    // Two clients appended offline before keys were randomized: both got "a1".
    const snapshot = board(['a0', 'a1', 'a1', 'a2']);
    const sorted = [...snapshot.tasks].sort(compareTasks);
    const { snapshot: next, task: moved } = withTask(snapshot, 'Moved', {
      columnId: snapshot.columns[1]!.id,
    });
    // Nothing fits between two equal keys, so a drop onto the second one lands after the pair.
    const intoGroup = planDrop(next.tasks, moved, { kind: 'task', task: sorted[2]! }, false);
    expect(intoGroup.position).not.toBe('a1');
    expect(intoGroup.position! > 'a1' && intoGroup.position! < 'a2').toBe(true);
    // Before the pair, a distinct key still fits.
    const beforeGroup = planDrop(next.tasks, moved, { kind: 'task', task: sorted[1]! }, false);
    expect(beforeGroup.position! > 'a0' && beforeGroup.position! < 'a1').toBe(true);
  });

  it('assigns the destination lane in swimlane view and appends within that lane', () => {
    const snapshot = board(['a0']);
    const { snapshot: lane } = withTask(snapshot, 'Lane task', {
      assigneeId: userId,
      position: 'a5',
    });
    const unassigned = lane.tasks.find((task) => task.title === 'Task 0')!;
    const target = { kind: 'cell', columnId: lane.columns[0]!.id, assigneeId: userId } as const;
    const changes = planDrop(lane.tasks, unassigned, target, true);
    expect(changes.assigneeId).toBe(userId);
    expect(changes.position! > 'a5').toBe(true);
    // The standard board keeps the assignee, whatever the cell.
    expect(planDrop(lane.tasks, unassigned, target, false).assigneeId).toBeUndefined();
  });

  it('appends after the last task in a cell', () => {
    const snapshot = board(['a0', 'a5']);
    const column = snapshot.columns[0]!.id;
    expect(appendPosition(snapshot.tasks, (task) => task.columnId === column) > 'a5').toBe(true);
    expect(validKey(appendPosition([], () => true))).toBe(true);
  });
});
