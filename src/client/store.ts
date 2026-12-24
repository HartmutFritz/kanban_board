import Dexie, { type EntityTable, type Table } from 'dexie';
import {
  applyChanges,
  operationSchema,
  projectOperation,
  type BoardChanges,
  type BoardRead,
  type BoardSnapshot,
  type BoardSummary,
  type Operation,
  type Receipt,
} from '../shared/domain';

export interface CachedBoard extends BoardSnapshot {
  userId: string;
}
export interface CachedSummary extends BoardSummary {
  userId: string;
}
export interface PendingOperation {
  sequence?: number;
  id: string;
  userId: string;
  boardId: string;
  operation: Operation;
  status: 'pending' | 'conflict' | 'rejected';
  message?: string;
  label: string;
}

export class BoardStore extends Dexie {
  boards!: Table<CachedBoard, [string, string]>;
  summaries!: Table<CachedSummary, [string, string]>;
  outbox!: EntityTable<PendingOperation, 'sequence'>;

  constructor(name = 'teamboard') {
    super(name);
    this.version(1).stores({
      boards: '[userId+id], userId',
      summaries: '[userId+id], userId',
      outbox: '++sequence, &id, [userId+boardId], userId',
    });
  }

  /**
   * Caches a server snapshot unless a newer one is already cached. `replace` skips that check,
   * for a server whose history was restored from an older backup.
   */
  async saveSnapshot(userId: string, board: BoardSnapshot, replace = false) {
    const existing = await this.boards.get([userId, board.id]);
    if (replace || !existing || existing.revision <= board.revision)
      await this.boards.put({ ...board, userId });
  }

  async enqueue(userId: string, boardId: string, operation: Operation, label: string) {
    operation = operationSchema.parse(operation);
    await this.outbox.add({
      id: operation.id,
      userId,
      boardId,
      operation,
      label,
      status: 'pending',
    });
  }

  /**
   * Caches a board read: a full board, or a change set. A change set applies only to a cached
   * board at exactly its base revision; otherwise this returns false, nothing is stored, and the
   * caller downloads the full board. Must run inside a transaction that includes `boards`.
   */
  private async storeUpdate(userId: string, update: BoardRead | BoardChanges) {
    if (!('kind' in update)) {
      const { reset, ...board } = update;
      await this.saveSnapshot(userId, board, reset === true);
      return true;
    }
    const cached = await this.boards.get([userId, update.id]);
    if (cached && cached.revision >= update.revision) return true;
    if (!cached || cached.revision !== update.since) return false;
    await this.boards.put({ ...applyChanges(cached, update), userId });
    return true;
  }

  /** Caches a board read. Returns false when a change set does not fit the cached board. */
  async saveUpdate(userId: string, update: BoardRead | BoardChanges) {
    return this.transaction('rw', this.boards, () => this.storeUpdate(userId, update));
  }

  /**
   * Caches the board and settles every receipt's queued operation in one transaction. Returns
   * false, settling nothing, when a change set does not fit the cached board.
   */
  async acknowledge(userId: string, update: BoardRead | BoardChanges, receipts: Receipt[]) {
    return this.transaction('rw', this.boards, this.outbox, async () => {
      if (!(await this.storeUpdate(userId, update))) return false;
      for (const receipt of receipts) {
        const entry = await this.outbox.where('id').equals(receipt.operationId).first();
        if (!entry || entry.userId !== userId) continue;
        if (receipt.status === 'applied') await this.outbox.delete(entry.sequence!);
        else
          await this.outbox.update(entry.sequence!, {
            status: receipt.status,
            message: receipt.message,
          });
      }
      return true;
    });
  }

  /** Keep an operation the server will never accept for review, so it stops blocking the queue. */
  async reject(userId: string, operationId: string, message: string) {
    await this.transaction('rw', this.outbox, async () => {
      const entry = await this.outbox.where('id').equals(operationId).first();
      if (entry?.userId === userId && entry.status === 'pending')
        await this.outbox.update(entry.sequence!, { status: 'rejected', message });
    });
  }

  /** Used when the whole board is gone or inaccessible, e.g. after membership removal. */
  async rejectPending(userId: string, boardId: string, message: string) {
    await this.outbox
      .where('[userId+boardId]')
      .equals([userId, boardId])
      .filter((entry) => entry.status === 'pending')
      .modify({ status: 'rejected', message });
  }

  /**
   * Removes a board this account can no longer open (deleted, or membership removed) from the
   * device. Its queued changes stay in storage, marked rejected, unless `discardChanges` is set
   * because the user deleted or left the board themselves.
   */
  async forgetBoard(userId: string, boardId: string, discardChanges = false) {
    await this.transaction('rw', this.boards, this.summaries, this.outbox, async () => {
      await this.boards.delete([userId, boardId]);
      await this.summaries.delete([userId, boardId]);
      if (discardChanges)
        await this.outbox.where('[userId+boardId]').equals([userId, boardId]).delete();
    });
  }

  async view(userId: string, boardId: string) {
    return this.transaction('r', this.boards, this.outbox, async () => {
      const board = await this.boards.get([userId, boardId]);
      const operations = await this.outbox
        .where('[userId+boardId]')
        .equals([userId, boardId])
        .sortBy('sequence');
      return {
        board: board
          ? operations
              .filter((entry) => entry.status === 'pending')
              .reduce<BoardSnapshot>(
                (current, entry) => projectOperation(current, entry.operation),
                board,
              )
          : undefined,
        operations,
      };
    });
  }
}

export const store = new BoardStore();
