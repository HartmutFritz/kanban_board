import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { BoardSnapshot, Task, TaskFields } from '../shared/domain';
import {
  actionForKey,
  directionForKey,
  MOVE_ACTIONS,
  moveTask,
  navigateTask,
  type Bindings,
} from './task-shortcuts';
import { store } from './store';

interface Options {
  board: BoardSnapshot;
  tasks: Task[];
  userId: string;
  grouped: boolean;
  paused: boolean;
  bindings: Bindings;
  onSearch?: () => void;
  onHelp?: () => void;
  /** Opens the next (1) or previous (-1) board in the sidebar's order. */
  onSwitchBoard?: (step: 1 | -1) => void;
  /** Asks whether to delete the focused task. */
  onDelete?: (task: Task) => void;
  /** A task was moved with a move shortcut, from its state `before`. */
  onMoved?: (before: Task, changes: Partial<TaskFields>) => void;
  onUndo?: () => void;
  /** Redoes the last undone move; false when there is none, so Ctrl+R reloads as usual. */
  onRedo?: () => boolean;
  root: RefObject<HTMLDivElement | null>;
  /** `assigneeId` is the focused task's lane in swimlane view, otherwise undefined. */
  onQuickAdd: (columnId: string, assigneeId: string | null | undefined) => void;
  onError: (message: string) => void;
}

export function useTaskShortcuts({
  board,
  tasks,
  userId,
  grouped,
  paused,
  bindings,
  onSearch,
  onHelp,
  onSwitchBoard,
  onDelete,
  onMoved,
  onUndo,
  onRedo,
  root,
  onQuickAdd,
  onError,
}: Options) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = useRef<string | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ id: string; version?: string } | null>(null);
  const current = tasks.find((task) => task.id === selectedId);

  function selectTask(id: string, focus = false, version?: string) {
    selected.current = id;
    setSelectedId(id);
    if (focus) setFocusRequest({ id, version });
  }
  function restoreFocus() {
    if (selected.current) setFocusRequest((before) => before ?? { id: selected.current! });
  }

  // Runs after every render on purpose: the card may appear in a later one.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!focusRequest || paused || document.querySelector('dialog[open]')) return;
    const element = root.current?.querySelector<HTMLElement>(`[data-task-id="${focusRequest.id}"]`);
    // A move may reparent the card asynchronously through IndexedDB's live query.
    if (!element || (focusRequest.version && element.dataset.taskVersion !== focusRequest.version))
      return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setFocusRequest(null);
  });

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.altKey ||
        paused ||
        document.querySelector('dialog[open]')
      )
        return;
      if (
        event.target instanceof Element &&
        event.target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]',
        )
      )
        return;
      if (event.ctrlKey) {
        // Ctrl+R redoes, like in Vim. With nothing to redo, it reloads the page as usual.
        const key = event.shiftKey ? '' : event.key.toLowerCase();
        if (key === 'r' && onRedo?.()) event.preventDefault();
        // Ctrl+J and Ctrl+K switch boards.
        else if ((key === 'j' || key === 'k') && onSwitchBoard) {
          event.preventDefault();
          if (!event.repeat) onSwitchBoard(key === 'j' ? 1 : -1);
        }
        return;
      }
      const direction = directionForKey(event.key, bindings, event.shiftKey);
      const action = actionForKey(event.key, bindings, event.shiftKey);
      if (direction) {
        event.preventDefault();
        const next = navigateTask(board, tasks, current?.id ?? null, direction, grouped);
        if (next) selectTask(next, true);
      } else if (action === 'help' && onHelp) {
        event.preventDefault();
        if (!event.repeat) onHelp();
      } else if (action === 'search' && onSearch) {
        event.preventDefault();
        onSearch();
      } else if (action === 'add') {
        event.preventDefault();
        // The first column is the intake column, whatever it is named or translated to.
        const intake = board.columns[0];
        if (intake && !event.repeat)
          onQuickAdd(intake.id, grouped && current ? current.assigneeId : undefined);
      } else if (action === 'undo' && onUndo) {
        event.preventDefault();
        onUndo();
      } else if (action === 'delete' && current && onDelete) {
        event.preventDefault();
        if (!event.repeat) onDelete(current);
      } else if (action && action in MOVE_ACTIONS && current) {
        event.preventDefault();
        if (event.repeat) return;
        const id = current.id;
        const direction = MOVE_ACTIONS[action as keyof typeof MOVE_ACTIONS];
        // The lanes in this person's order: the members (already ordered), then Unassigned.
        const lanes = [...board.members.map((member) => member.id), null];
        void moveTask(store, userId, board.id, id, direction, grouped, lanes)
          .then((moved) => {
            if (moved) onMoved?.(moved.before, moved.changes);
            if (moved && selected.current === id) selectTask(id, true, moved.version);
          })
          .catch((error: unknown) =>
            onError(error instanceof Error ? error.message : 'Could not move the task.'),
          );
      }
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  return { selectedId: current?.id ?? null, selectTask, restoreFocus };
}
