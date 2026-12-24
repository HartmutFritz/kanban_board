import { randomUUID } from 'node:crypto';
import type { BoardSnapshot, Operation } from '../src/shared/domain';

export const userId = randomUUID();
export function emptyBoard(): BoardSnapshot {
  return {
    id: randomUUID(),
    name: 'Product',
    revision: 0,
    columns: ['Backlog', 'Doing', 'Review', 'Done'].map((name, position) => ({
      id: randomUUID(),
      name,
      position,
      done: name === 'Done',
    })),
    members: [{ id: userId, name: 'Alex', email: 'alex@example.com', role: 'owner' }],
    labels: [],
    tasks: [],
  };
}
export function createTask(
  board: BoardSnapshot,
  title = 'Plan the release',
): Extract<Operation, { type: 'create' }> {
  return {
    id: randomUUID(),
    type: 'create',
    taskId: randomUUID(),
    task: {
      title,
      description: '',
      columnId: board.columns[0]!.id,
      assigneeId: null,
      position: 'a0',
      labels: [],
      dueDate: null,
    },
  };
}
