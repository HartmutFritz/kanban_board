import { useCallback, useMemo, useRef } from 'react';
import type { Task, TaskFields } from '../shared/domain';

type MoveFields = Pick<TaskFields, 'columnId' | 'position' | 'assigneeId'>;

/** One move of a task: its column, position, and lane before and after. */
export interface Move {
  taskId: string;
  title: string;
  before: Partial<MoveFields>;
  after: Partial<MoveFields>;
}

const LIMIT = 100;

/** The move a change makes to a task, or undefined when it changes nothing that moves it. */
export function moveOf(task: Task, changes: Partial<TaskFields>): Move | undefined {
  const fields = (['columnId', 'position', 'assigneeId'] as const).filter(
    (field) => field in changes && changes[field] !== task[field],
  );
  if (!fields.length) return undefined;
  const pick = (source: Partial<MoveFields>) =>
    Object.fromEntries(fields.map((field) => [field, source[field]])) as Partial<MoveFields>;
  return { taskId: task.id, title: task.title, before: pick(task), after: pick(changes) };
}

/**
 * Undo and redo stacks of task moves on one board, for this page session. A new move clears
 * what could be redone. One undo or redo runs at a time, so each sees the result of the last.
 */
export function useMoveHistory() {
  const state = useRef({ undo: [] as Move[], redo: [] as Move[], busy: false });
  const record = useCallback((task: Task, changes: Partial<TaskFields>) => {
    const move = moveOf(task, changes);
    if (!move) return;
    const { current } = state;
    current.undo = [...current.undo, move].slice(-LIMIT);
    current.redo = [];
  }, []);
  return useMemo(
    () => ({
      record,
      can: (direction: 'undo' | 'redo') => state.current[direction].length > 0,
      /** The move to replay, taken off its stack; 'busy' while another replay is running. */
      take(direction: 'undo' | 'redo'): Move | 'busy' | undefined {
        const { current } = state;
        if (current.busy) return 'busy';
        const move = current[direction].at(-1);
        if (!move) return undefined;
        current[direction] = current[direction].slice(0, -1);
        current.busy = true;
        return move;
      },
      /** A replayed move can be replayed back the other way. */
      done(direction: 'undo' | 'redo', move: Move) {
        const other = direction === 'undo' ? 'redo' : 'undo';
        state.current[other] = [...state.current[other], move];
      },
      release() {
        state.current.busy = false;
      },
    }),
    [record],
  );
}
