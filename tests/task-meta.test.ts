import { describe, expect, it } from 'vitest';
import { projectOperation, type BoardSnapshot } from '../src/shared/domain';
import { addDays, dueState, matchesFilter, today } from '../src/client/task-meta';
import { createTask, emptyBoard } from './fixtures';

describe('due dates and task filters', () => {
  const on = '2026-11-23';

  it('uses the device’s calendar date', () => {
    expect(today(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('marks overdue and due-today tasks, but never finished ones', () => {
    expect(dueState({ dueDate: null }, false, on)).toBeUndefined();
    expect(dueState({ dueDate: '2026-11-22' }, false, on)).toBe('overdue');
    expect(dueState({ dueDate: '2026-11-23' }, false, on)).toBe('today');
    expect(dueState({ dueDate: '2026-12-01' }, false, on)).toBe('upcoming');
    expect(dueState({ dueDate: '2026-11-01' }, true, on)).toBe('upcoming');
  });

  it('filters by overdue, due within a week, and label', () => {
    let board: BoardSnapshot = {
      ...emptyBoard(),
      labels: [{ id: 'l1', name: 'Bug', color: 'red' }],
    };
    const add = (title: string, fields: object) => {
      const creation = createTask(board, title);
      creation.task = { ...creation.task, ...fields };
      board = projectOperation(board, creation);
    };
    add('Late', { dueDate: '2026-11-20' });
    add('Late but done', { dueDate: '2026-11-20', columnId: board.columns[3]!.id });
    add('Soon', { dueDate: '2026-11-29' });
    add('Later', { dueDate: '2026-11-30' });
    add('Bug', { labels: ['l1'] });
    const titles = (filter: Parameters<typeof matchesFilter>[1]) =>
      board.tasks
        .filter((task) => matchesFilter(task, filter, board, on))
        .map((task) => task.title);
    expect(titles('')).toHaveLength(5);
    expect(titles('overdue')).toEqual(['Late']);
    expect(titles('week')).toEqual(['Late', 'Soon']);
    expect(titles('label:l1')).toEqual(['Bug']);
  });
});
