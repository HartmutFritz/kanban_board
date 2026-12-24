import { useEffect, useRef, useState } from 'react';
import {
  closestCorners,
  DndContext,
  DragOverlay,
  MouseSensor,
  pointerWithin,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  compareTasks,
  expectedFor,
  progressOf,
  type BoardSnapshot,
  type FormFields,
  type Progress,
  type Task,
} from '../shared/domain';
import { planDrop, type DropTarget } from './ordering';
import { Avatar, ErrorMessage, Icon, Modal } from './components';
import { store } from './store';
import { matchesFilter, type TaskFilter } from './task-meta';
import { useMoveHistory } from './move-history';
import { defaultBindings, describeShortcuts, navigateTask, type Bindings } from './task-shortcuts';
import { useTaskShortcuts } from './useTaskShortcuts';
import { Cell } from './BoardCell';
import { TaskEditor, type EditorState, type Enqueue } from './TaskEditor';

/** Where a dragged task would land: the cell or task under the pointer, else the closest. */
const boardCollisions: CollisionDetection = (arguments_) => {
  const underPointer = pointerWithin(arguments_);
  return underPointer.length ? underPointer : closestCorners(arguments_);
};

/** Asks before a keyboard deletion. Delete has the focus, so Enter confirms at once. */
function ConfirmDelete({
  task,
  onCancel,
  onConfirm,
}: {
  task: Task;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // After the dialog has opened, which would otherwise focus its close button.
    confirm.current?.focus();
  }, []);
  return (
    <Modal title="Delete task?" onClose={onCancel}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          void onConfirm().finally(() => setBusy(false));
        }}
      >
        <p>Delete “{task.title}” for everyone on this board? This cannot be undone.</p>
        <footer className="dialog-actions">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button ref={confirm} className="danger-button" disabled={busy}>
            Delete task
          </button>
        </footer>
      </form>
    </Modal>
  );
}

/** Open and done tasks of one swimlane, when the board has a done column. */
function LaneProgress({ progress }: { progress: Progress | undefined }) {
  if (!progress?.total) return null;
  return (
    <small className="lane-progress">
      {progress.total - progress.done} open · {progress.done} done
    </small>
  );
}

export function Board({
  board,
  userId,
  search,
  filter = '',
  grouped,
  bindings = defaultBindings,
  vim,
  formFields,
  onSearch,
  onHelp,
  onSwitchBoard,
}: {
  board: BoardSnapshot;
  userId: string;
  search: string;
  /** Toolbar filter: overdue, due this week, or one label. */
  filter?: TaskFilter;
  grouped: boolean;
  /** The account's keyboard shortcuts. */
  bindings?: Bindings;
  /** Vim mode for task titles and descriptions, when it is on. */
  vim?: { config: string };
  /** Task form fields this person hides. */
  formFields?: FormFields;
  /** Moves focus to the task search. */
  onSearch?: () => void;
  /** Shows the keyboard shortcuts and tips. */
  onHelp?: () => void;
  /** Opens the next (1) or previous (-1) board. */
  onSwitchBoard?: (step: 1 | -1) => void;
}) {
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [dragged, setDragged] = useState<Task | null>(null);
  const [deleting, setDeleting] = useState<Task | null>(null);
  const moves = useMoveHistory();
  // Read by screen readers: what an undo or redo did.
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const suppressOpenUntil = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  // Dragging is for the mouse and touch; the keyboard moves tasks with the move shortcuts.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );
  const enqueue: Enqueue = async (operation, label) => {
    await store.enqueue(userId, board.id, operation, label);
  };
  const tasks = board.tasks
    .filter(
      (task) =>
        `${task.title} ${task.description}`.toLowerCase().includes(search.toLowerCase()) &&
        matchesFilter(task, filter, board),
    )
    .sort(compareTasks);
  const lanes = grouped
    ? [
        ...board.members.map((member) => ({ id: member.id as string | null, name: member.name })),
        { id: null, name: 'Unassigned' },
      ]
    : [{ id: null, name: '' }];
  // New tasks are yours unless they are added in someone else's swimlane.
  const me = board.members.some((member) => member.id === userId) ? userId : null;
  const shortcuts = useTaskShortcuts({
    board,
    tasks,
    userId,
    grouped,
    root,
    paused: Boolean(editor || dragged || deleting),
    bindings,
    onSearch,
    onHelp,
    onSwitchBoard,
    onDelete: setDeleting,
    onMoved: moves.record,
    onUndo: () => void replay('undo'),
    onRedo: () => {
      if (!moves.can('redo')) return false;
      void replay('redo');
      return true;
    },
    onQuickAdd: (columnId, assigneeId) =>
      setEditor({ columnId, assigneeId: assigneeId === undefined ? me : assigneeId }),
    onError: setError,
  });
  function openTask(task: Task, touch = false) {
    if (!touch || Date.now() >= suppressOpenUntil.current) {
      shortcuts.selectTask(task.id);
      setEditor({ task, columnId: task.columnId, assigneeId: task.assigneeId });
    }
  }
  /** Moves the task of the last move back (undo) or forward again (redo), as a new change. */
  async function replay(direction: 'undo' | 'redo') {
    const move = moves.take(direction);
    if (move === 'busy') return;
    if (!move) {
      setNotice(direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.');
      return;
    }
    try {
      const task = board.tasks.find((item) => item.id === move.taskId);
      if (!task) {
        setNotice(`“${move.title}” no longer exists.`);
        return;
      }
      const changes = direction === 'undo' ? move.before : move.after;
      const id = crypto.randomUUID();
      // Expected versions are the task's current ones: if a teammate moved it in the meantime,
      // this becomes a saved change to review instead of overwriting their move.
      await enqueue(
        { id, type: 'update', taskId: task.id, changes, expected: expectedFor(task, changes) },
        `${direction === 'undo' ? 'Undo' : 'Redo'} move of “${task.title}”`,
      );
      moves.done(direction, move);
      shortcuts.selectTask(task.id, true, id);
      const column = board.columns.find((each) => each.id === changes.columnId)?.name;
      setNotice(
        `${direction === 'undo' ? 'Undone' : 'Redone'}: “${task.title}”${column ? ` is in ${column}` : ' moved'}.`,
      );
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the move.');
    } finally {
      moves.release();
    }
  }
  async function endDrag({ active, over }: DragEndEvent) {
    suppressOpenUntil.current = Date.now() + 400;
    setDragged(null);
    if (!over || active.id === over.id) return;
    const task = board.tasks.find((item) => item.id === active.id);
    if (!task) return;
    // Task cards and cells register their droppable data as a DropTarget.
    const destination = over.data.current as DropTarget | undefined;
    if (!destination) return;
    const changes = planDrop(board.tasks, task, destination, grouped);
    try {
      const id = crypto.randomUUID();
      await enqueue(
        {
          id,
          type: 'update',
          taskId: task.id,
          changes,
          expected: expectedFor(task, changes),
        },
        `Move “${task.title}”`,
      );
      moves.record(task, changes);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the move.');
    }
  }
  return (
    <>
      <ErrorMessage message={error} />
      <p className="visually-hidden" role="status">
        {notice}
      </p>
      <DndContext
        sensors={sensors}
        accessibility={{
          screenReaderInstructions: {
            draggable: describeShortcuts(bindings),
          },
        }}
        collisionDetection={boardCollisions}
        onDragStart={({ active }) =>
          setDragged(board.tasks.find((task) => task.id === active.id) ?? null)
        }
        onDragCancel={() => {
          suppressOpenUntil.current = Date.now() + 400;
          setDragged(null);
        }}
        onDragEnd={(event) => void endDrag(event)}
      >
        <div className="board-scroll" ref={root}>
          <div
            className={`board-grid ${grouped ? 'with-lanes' : ''}`}
            style={{
              gridTemplateColumns: `${grouped ? '150px ' : ''}repeat(${board.columns.length}, minmax(240px, 1fr))`,
            }}
          >
            {grouped && <div className="lane-header">Assignee</div>}
            {board.columns.map((column, index) => (
              <header key={column.id} className="column-header">
                <span className={`status-dot status-${index % 4}`} />
                <h2>{column.name}</h2>
                <span className="count">
                  {tasks.filter((task) => task.columnId === column.id).length}
                </span>
                <button
                  className="icon-button"
                  aria-label={`Add task to ${column.name}`}
                  onClick={() => setEditor({ columnId: column.id, assigneeId: me })}
                >
                  <Icon name="plus" />
                </button>
              </header>
            ))}
            {lanes.map((lane) => (
              <div className="lane-row" key={lane.id ?? 'unassigned'}>
                {grouped && (
                  <div className="lane-label">
                    {lane.id ? <Avatar name={lane.name} /> : <span className="avatar">—</span>}
                    <strong>{lane.name}</strong>
                    <LaneProgress
                      progress={progressOf(
                        board.columns,
                        tasks.filter((task) => task.assigneeId === lane.id),
                      )}
                    />
                  </div>
                )}
                {board.columns.map((column) => (
                  <Cell
                    key={`${lane.id}:${column.id}`}
                    board={board}
                    currentId={shortcuts.selectedId}
                    onFocus={(id) => shortcuts.selectTask(id)}
                    columnId={column.id}
                    done={column.done}
                    assigneeId={lane.id}
                    grouped={grouped}
                    // The lane already names the assignee.
                    showAssignee={!grouped}
                    tasks={tasks.filter(
                      (task) =>
                        task.columnId === column.id && (!grouped || task.assigneeId === lane.id),
                    )}
                    onEdit={openTask}
                    onAdd={() =>
                      setEditor({ columnId: column.id, assigneeId: grouped ? lane.id : me })
                    }
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
        {/* The IndexedDB projection updates asynchronously. The default drop animation
            would target the card's old DOM position and visibly fly back to its source. */}
        <DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
          {dragged && (
            <div className="task-card drag-preview">
              <strong>{dragged.title}</strong>
            </div>
          )}
        </DragOverlay>
      </DndContext>
      {deleting && (
        <ConfirmDelete
          task={deleting}
          onCancel={() => {
            setDeleting(null);
            shortcuts.restoreFocus();
          }}
          onConfirm={async () => {
            const task = deleting;
            // Keep the keyboard on the board: focus the task below, or else the one above.
            const below = navigateTask(board, tasks, task.id, 'down', grouped);
            const next =
              below !== task.id ? below : navigateTask(board, tasks, task.id, 'up', grouped);
            try {
              await enqueue(
                {
                  id: crypto.randomUUID(),
                  type: 'delete',
                  taskId: task.id,
                  expectedVersion: task.version,
                },
                `Delete “${task.title}”`,
              );
              setDeleting(null);
              if (next && next !== task.id) shortcuts.selectTask(next, true);
            } catch (error) {
              setDeleting(null);
              setError(error instanceof Error ? error.message : 'Could not delete the task.');
            }
          }}
        />
      )}
      {editor && (
        <TaskEditor
          key={editor.task?.id ?? 'new'}
          board={board}
          editor={editor}
          enqueue={enqueue}
          vim={vim}
          formFields={formFields}
          onClose={() => {
            setEditor(null);
            shortcuts.restoreFocus();
          }}
          onSaved={(id, version) => shortcuts.selectTask(id, true, version)}
        />
      )}
    </>
  );
}
