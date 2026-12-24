import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { type BoardSnapshot, type Task } from '../shared/domain';
import { Avatar } from './components';
import { dueState, formatDue, labelsFor } from './task-meta';

function TaskCard({
  task,
  board,
  showAssignee,
  current,
  onFocus,
  onEdit,
}: {
  task: Task;
  board: BoardSnapshot;
  showAssignee: boolean;
  current: boolean;
  onFocus: () => void;
  onEdit: (touch?: boolean) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    data: { kind: 'task', task },
  });
  const assignee = board.members.find((member) => member.id === task.assigneeId);
  const chips = labelsFor(task, board);
  const due = dueState(task, board.columns.find((column) => column.done)?.id === task.columnId);
  const pointerType = useRef('mouse');
  return (
    <article
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={`task-card ${isDragging ? 'dragging' : ''} ${current ? 'task-current' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      aria-label={task.title}
      aria-roledescription="draggable task"
      aria-current={current ? 'true' : undefined}
      data-task-id={task.id}
      data-task-version={task.version}
      onFocus={onFocus}
      onPointerDownCapture={(event) => {
        pointerType.current = event.pointerType;
      }}
      onClick={() => {
        if (pointerType.current === 'touch' && !isDragging) onEdit(true);
      }}
      onContextMenu={(event) => {
        if (pointerType.current === 'touch') event.preventDefault();
      }}
      onDoubleClick={() => {
        if (pointerType.current !== 'touch' && !isDragging) onEdit();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !isDragging) {
          event.preventDefault();
          event.stopPropagation();
          onEdit();
        } else listeners?.onKeyDown?.(event);
      }}
    >
      <span className="task-title">{task.title}</span>
      {task.description && <p className="task-description">{task.description}</p>}
      {(chips.length > 0 || task.dueDate) && (
        <div className="task-meta">
          {chips.map((label) => (
            <span key={label.id} className={`label-chip label-${label.color}`}>
              {label.name}
            </span>
          ))}
          {task.dueDate && (
            <span
              className={`due-chip due-${due}`}
              title={due === 'overdue' ? 'Overdue' : due === 'today' ? 'Due today' : undefined}
            >
              {due === 'overdue' ? 'Overdue · ' : ''}
              {due === 'today' ? 'Due today' : `Due ${formatDue(task.dueDate)}`}
            </span>
          )}
        </div>
      )}
      {showAssignee && (
        <footer>
          {assignee ? (
            <span className="assignee">
              <Avatar name={assignee.name} small />
              <span>{assignee.name}</span>
            </span>
          ) : (
            <span className="unassigned">Unassigned</span>
          )}
        </footer>
      )}
    </article>
  );
}

/** How many more done tasks "Show more" reveals. */
const DONE_STEP = 20;
type Expansion = 'base' | 'more' | 'all';

/**
 * How many of a done cell's tasks fit in its height, leaving room for "Show more" and
 * "Add task" below them. The cell is rendered with all its tasks for this measurement.
 */
function fittingTasks(cell: HTMLElement): number {
  const style = getComputedStyle(cell);
  const bottom =
    cell.getBoundingClientRect().bottom -
    parseFloat(style.paddingBottom) -
    parseFloat(style.borderBottomWidth);
  const cards = [...cell.querySelectorAll<HTMLElement>(':scope > [data-task-id]')];
  const more = cell.querySelector<HTMLElement>('.show-tasks')?.offsetHeight ?? 0;
  const add = cell.querySelector<HTMLElement>('.add-task')?.offsetHeight ?? 0;
  const ends = cards.map(
    (card) => card.getBoundingClientRect().bottom + parseFloat(getComputedStyle(card).marginBottom),
  );
  // Everything fits with just "Add task" below: no "Show more" is needed.
  if (!ends.length || ends.at(-1)! + add <= bottom) return cards.length;
  const room = bottom - add - more;
  const fit = ends.findIndex((end) => end > room);
  return fit === -1 ? cards.length : fit;
}

/** The tasks of one column, or of one person in one column in swimlane view. */
export function Cell({
  board,
  columnId,
  done,
  assigneeId,
  grouped,
  showAssignee,
  tasks,
  currentId,
  onFocus,
  onEdit,
  onAdd,
}: {
  board: BoardSnapshot;
  columnId: string;
  /**
   * The done column: as tall as the other columns, showing the tasks that fit, and more on
   * request.
   */
  done: boolean;
  assigneeId: string | null;
  grouped: boolean;
  showAssignee: boolean;
  tasks: Task[];
  currentId: string | null;
  onFocus: (id: string) => void;
  onEdit: (task: Task, touch?: boolean) => void;
  onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `cell:${columnId}:${grouped ? (assigneeId ?? 'unassigned') : 'all'}`,
    data: { kind: 'cell', columnId, assigneeId },
  });
  const cell = useRef<HTMLDivElement | null>(null);
  // The done tasks that fit in the cell; null while they are measured.
  const [fit, setFit] = useState<number | null>(null);
  const [expansion, setExpansion] = useState<Expansion>('base');
  const capped = done && expansion === 'base';
  const base = fit ?? tasks.length;
  const limit = !done || expansion === 'all' ? tasks.length : base + (capped ? 0 : DONE_STEP);
  // A hidden task that gets the keyboard focus, or is moved here, is shown.
  const [seen, setSeen] = useState(currentId);
  if (currentId !== seen) {
    setSeen(currentId);
    const index = tasks.findIndex((task) => task.id === currentId);
    if (done && index >= limit) setExpansion(index < base + DONE_STEP ? 'more' : 'all');
  }
  const shown = tasks.slice(0, limit);
  const hidden = shown.length < tasks.length;
  // The "Show more" field is part of the measurement.
  const measuring = capped && fit === null;

  // Measure again when the tasks change, and when the cell is capped again.
  const signature = tasks.map((task) => `${task.id}@${task.version}`).join();
  useLayoutEffect(() => {
    if (capped) setFit(null);
  }, [capped, signature]);
  // Runs after every render on purpose: it stops once there is a measurement.
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (measuring && cell.current) setFit(fittingTasks(cell.current));
  });
  // ...and when the cell's height changes, with the other columns or the window.
  useEffect(() => {
    const element = cell.current;
    if (!capped || !element) return;
    let size = '';
    const observer = new ResizeObserver(() => {
      const next = `${element.offsetWidth}x${element.offsetHeight}`;
      if (size && next !== size) setFit(null);
      size = next;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [capped]);

  return (
    <div
      ref={(element) => {
        setNodeRef(element);
        cell.current = element;
      }}
      className={`board-cell ${capped ? 'done-cell' : ''} ${isOver ? 'drop-active' : ''}`}
    >
      <SortableContext items={shown.map((task) => task.id)} strategy={verticalListSortingStrategy}>
        {shown.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            board={board}
            showAssignee={showAssignee}
            current={currentId === task.id}
            onFocus={() => onFocus(task.id)}
            onEdit={(touch) => onEdit(task, touch)}
          />
        ))}
      </SortableContext>
      {(measuring || (capped && hidden)) && (
        <div className="show-tasks">
          <button type="button" onClick={() => setExpansion('more')}>
            Show more
          </button>
        </div>
      )}
      {done && !capped && (
        <div className="show-tasks">
          {hidden && (
            <button type="button" onClick={() => setExpansion('all')}>
              Show all tasks
            </button>
          )}
          <button type="button" onClick={() => setExpansion('base')}>
            Show less
          </button>
        </div>
      )}
      <button className="add-task" onClick={onAdd}>
        ＋ Add task
      </button>
    </div>
  );
}
