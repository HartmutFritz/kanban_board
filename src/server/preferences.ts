import { and, asc, eq } from 'drizzle-orm';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  type AccountPreferences,
  type LaneOrders,
  type LayoutPreferences,
  type PreferenceChanges,
  type Shortcuts,
} from '../shared/domain.js';
import type { Transaction } from './database.js';
import { memberships, users } from './schema.js';
import { HttpError } from './http.js';

export async function accountPreferences(
  tx: Transaction,
  userId: string,
): Promise<AccountPreferences> {
  const [user] = await tx
    .select({
      sidebarCollapsed: users.sidebarCollapsed,
      tipsDismissed: users.tipsDismissed,
      shortcuts: users.shortcuts,
      vimMode: users.vimMode,
      vimConfig: users.vimConfig,
      formFields: users.formFields,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for('share');
  const views = await tx
    .select({
      boardId: memberships.boardId,
      viewMode: memberships.viewMode,
      laneOrder: memberships.laneOrder,
    })
    .from(memberships)
    .where(eq(memberships.userId, userId))
    .orderBy(asc(memberships.boardId));
  const boardViews: LayoutPreferences['boardViews'] = {};
  const laneOrders: LaneOrders = {};
  for (const row of views) {
    if (row.viewMode) boardViews[row.boardId] = row.viewMode;
    if (row.laneOrder) laneOrders[row.boardId] = row.laneOrder;
  }
  return {
    sidebarCollapsed: user!.sidebarCollapsed,
    boardViews,
    tipsDismissed: user!.tipsDismissed,
    shortcuts: user!.shortcuts,
    laneOrders,
    vimMode: user!.vimMode,
    vimConfig: user!.vimConfig,
    formFields: user!.formFields,
  };
}

export async function layoutPreferences(
  tx: Transaction,
  userId: string,
): Promise<LayoutPreferences> {
  const { sidebarCollapsed, boardViews } = await accountPreferences(tx, userId);
  return { sidebarCollapsed, boardViews };
}

/**
 * Applies preference changes in one transaction. A view for a board the account is not a member
 * of either fails them all (`fail`, the earlier layout endpoint) or is ignored (`skip`).
 */
export async function changePreferences(
  tx: Transaction,
  userId: string,
  changes: PreferenceChanges,
  lostBoards: 'fail' | 'skip' = 'fail',
) {
  // Serialize this user's preference writes, without changing any shared board revision.
  const [current] = await tx
    .select({ shortcuts: users.shortcuts, formFields: users.formFields })
    .from(users)
    .where(eq(users.id, userId))
    .for('update');
  let shortcuts: Shortcuts | undefined;
  if (changes.shortcuts) {
    // Merge per action; a choice equal to the default is stored as "use the default".
    // Actions that no longer exist are dropped.
    const merged: Shortcuts = { ...current!.shortcuts, ...changes.shortcuts };
    shortcuts = {};
    for (const action of SHORTCUT_ACTIONS)
      if (merged[action] !== undefined && merged[action] !== DEFAULT_SHORTCUTS[action])
        shortcuts[action] = merged[action];
  }
  // Merged per field, like shortcuts.
  const formFields = changes.formFields && { ...current!.formFields, ...changes.formFields };
  if (
    formFields ||
    changes.sidebarCollapsed !== undefined ||
    changes.tipsDismissed ||
    shortcuts ||
    changes.vimMode !== undefined ||
    changes.vimConfig !== undefined
  )
    await tx
      .update(users)
      .set({
        ...(changes.sidebarCollapsed !== undefined
          ? { sidebarCollapsed: changes.sidebarCollapsed }
          : {}),
        ...(changes.tipsDismissed ? { tipsDismissed: true } : {}),
        ...(shortcuts ? { shortcuts } : {}),
        ...(changes.vimMode !== undefined ? { vimMode: changes.vimMode } : {}),
        ...(changes.vimConfig !== undefined ? { vimConfig: changes.vimConfig } : {}),
        ...(formFields ? { formFields } : {}),
      })
      .where(eq(users.id, userId));
  // A lane order for a board the account has left is dropped, like a board view.
  for (const [boardId, laneOrder] of Object.entries(changes.laneOrders ?? {})) {
    const updated = await tx
      .update(memberships)
      .set({ laneOrder })
      .where(and(eq(memberships.userId, userId), eq(memberships.boardId, boardId)))
      .returning({ boardId: memberships.boardId });
    if (!updated.length && lostBoards === 'fail')
      throw new HttpError(404, 'Board not found or access has been removed.');
  }
  for (const [boardId, viewMode] of Object.entries(changes.boardViews ?? {})) {
    const updated = await tx
      .update(memberships)
      .set({ viewMode })
      .where(and(eq(memberships.userId, userId), eq(memberships.boardId, boardId)))
      .returning({ boardId: memberships.boardId });
    if (!updated.length && lostBoards === 'fail')
      throw new HttpError(404, 'Board not found or access has been removed.');
  }
}
