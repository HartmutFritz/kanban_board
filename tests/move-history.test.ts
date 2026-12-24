import { describe, expect, it } from 'vitest';
import { moveOf } from '../src/client/move-history';
import { createTask, emptyBoard } from './fixtures';
import { projectOperation } from '../src/shared/domain';

describe('move history', () => {
  const board = projectOperation(emptyBoard(), createTask(emptyBoard(), 'Ship it'));
  const task = board.tasks[0]!;

  it('records what a move changes, before and after', () => {
    const doing = board.columns[1]!.id;
    expect(moveOf(task, { columnId: doing, position: 'a5' })).toEqual({
      taskId: task.id,
      title: 'Ship it',
      before: { columnId: task.columnId, position: task.position },
      after: { columnId: doing, position: 'a5' },
    });
  });

  it('ignores a drop that leaves the task where it was', () => {
    expect(moveOf(task, { columnId: task.columnId, position: task.position })).toBeUndefined();
  });
});
