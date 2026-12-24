import { describe, expect, it } from 'vitest';
import { progressOf } from '../src/shared/domain';
import { emptyBoard } from './fixtures';

describe('board progress', () => {
  it('counts tasks in the done column, whatever it is called', () => {
    const board = emptyBoard();
    const [backlog, , , done] = board.columns;
    const tasks = [backlog!.id, done!.id, done!.id].map((columnId) => ({ columnId }));
    expect(progressOf(board.columns, tasks)).toEqual({ done: 2, total: 3 });
    const renamed = board.columns.map((column) =>
      column.done ? { ...column, name: 'Shipped' } : column,
    );
    expect(progressOf(renamed, tasks)).toEqual({ done: 2, total: 3 });
    expect(progressOf(board.columns, [])).toEqual({ done: 0, total: 0 });
  });

  it('reports no progress without a done column', () => {
    const board = emptyBoard();
    const columns = board.columns.map((column) => ({ ...column, done: false }));
    expect(progressOf(columns, [{ columnId: columns[0]!.id }])).toBeUndefined();
  });
});
