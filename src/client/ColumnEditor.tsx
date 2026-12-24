import { useState } from 'react';
import { COLUMN_LIMIT, type BoardSnapshot, type ColumnLayout } from '../shared/domain';
import { Icon } from './components';

interface Row {
  id: string;
  name: string;
  /** Saved on the server already; a new column that is removed again simply disappears. */
  existing: boolean;
  /** Tasks in this column count as completed (at most one column). */
  done: boolean;
  removed: boolean;
  /** Where a removed column's tasks go; falls back to the nearest remaining column. */
  moveTo?: string;
}

/**
 * Edits a board's columns: rename, reorder, add, and remove. Nothing changes until the owner
 * saves. Removing a column that holds tasks asks where they should go.
 */
export function ColumnEditor({
  board,
  busy,
  onSave,
}: {
  board: BoardSnapshot;
  busy: boolean;
  onSave: (layout: ColumnLayout) => void;
}) {
  const initial = () =>
    board.columns.map((column) => ({ ...column, existing: true, removed: false }));
  const [rows, setRows] = useState<Row[]>(initial);
  const active = rows.filter((row) => !row.removed);
  const taskCount = (columnId: string) =>
    board.tasks.filter((task) => task.columnId === columnId).length;
  const original = (id: string) => board.columns.find((column) => column.id === id)?.name ?? '';
  const changed =
    rows.length !== board.columns.length ||
    rows.some(
      (row, index) =>
        row.removed ||
        row.id !== board.columns[index]?.id ||
        row.name !== board.columns[index]?.name ||
        row.done !== board.columns[index]?.done,
    );

  function targetFor(row: Row) {
    if (row.moveTo && active.some((candidate) => candidate.id === row.moveTo)) return row.moveTo;
    const index = rows.indexOf(row);
    const before = rows
      .slice(0, index)
      .reverse()
      .find((candidate) => !candidate.removed);
    return (before ?? rows.slice(index + 1).find((candidate) => !candidate.removed))?.id;
  }
  const update = (id: string, change: Partial<Row>) =>
    setRows(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  function move(index: number, step: -1 | 1) {
    const next = [...rows];
    [next[index], next[index + step]] = [next[index + step]!, next[index]!];
    setRows(next);
  }
  function remove(row: Row) {
    if (row.existing) update(row.id, { removed: true, done: false });
    else setRows(rows.filter((candidate) => candidate.id !== row.id));
  }
  function add() {
    let number = rows.length + 1;
    const names = new Set(rows.map((row) => row.name.toLocaleLowerCase()));
    while (names.has(`column ${number}`)) number += 1;
    setRows([
      ...rows,
      {
        id: crypto.randomUUID(),
        name: `Column ${number}`,
        existing: false,
        removed: false,
        done: false,
      },
    ]);
  }
  function save() {
    const moveTasks: Record<string, string> = {};
    for (const row of rows)
      if (row.removed && taskCount(row.id)) moveTasks[row.id] = targetFor(row)!;
    onSave({
      columns: active.map((row) => ({ id: row.id, name: row.name.trim(), done: row.done })),
      moveTasks,
    });
  }

  return (
    <section aria-label="Columns">
      <p className="muted">
        The board shows columns left to right in this order. New tasks start in the first column,
        and the advance shortcut moves a task one column to the right. Tasks in the done column
        count as completed for the board’s progress.
      </p>
      <ol className="column-editor">
        {rows.map((row, index) =>
          row.removed ? (
            <li key={row.id} className="removed-column">
              <span>“{original(row.id)}” will be removed.</span>
              {taskCount(row.id) > 0 && (
                <label>
                  Move its {taskCount(row.id)} {taskCount(row.id) === 1 ? 'task' : 'tasks'} to
                  <select
                    value={targetFor(row)}
                    onChange={(event) => update(row.id, { moveTo: event.target.value })}
                  >
                    {active.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.name.trim() || 'Untitled column'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button className="text-button" onClick={() => update(row.id, { removed: false })}>
                Keep column
              </button>
            </li>
          ) : (
            <li key={row.id}>
              <input
                aria-label={`Column ${index + 1} name`}
                value={row.name}
                maxLength={40}
                onChange={(event) => update(row.id, { name: event.target.value })}
              />
              <label className="done-choice" title="Tasks in this column count as done">
                <input
                  type="radio"
                  name="done-column"
                  aria-label={`${row.name} is the done column`}
                  checked={row.done}
                  onChange={() =>
                    setRows(rows.map((item) => ({ ...item, done: item.id === row.id })))
                  }
                />
                Done
              </label>
              <button
                className="icon-button"
                aria-label={`Move ${row.name} up`}
                title="Move up"
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <Icon name="up" />
              </button>
              <button
                className="icon-button"
                aria-label={`Move ${row.name} down`}
                title="Move down"
                disabled={index === rows.length - 1}
                onClick={() => move(index, 1)}
              >
                <Icon name="down" />
              </button>
              <button
                className="icon-button"
                aria-label={`Remove ${row.name}`}
                title="Remove column"
                disabled={active.length === 1}
                onClick={() => remove(row)}
              >
                <Icon name="close" />
              </button>
            </li>
          ),
        )}
      </ol>
      <label className="done-choice none">
        <input
          type="radio"
          name="done-column"
          checked={!active.some((row) => row.done)}
          onChange={() => setRows(rows.map((item) => ({ ...item, done: false })))}
        />
        No done column (hides progress)
      </label>
      <div className="inline-actions">
        <button className="text-button" disabled={rows.length >= COLUMN_LIMIT} onClick={add}>
          <Icon name="plus" /> Add column
        </button>
        <span className="column-editor-save">
          <button
            className="secondary"
            disabled={!changed || busy}
            onClick={() => setRows(initial())}
          >
            Undo changes
          </button>
          <button
            className="primary"
            disabled={!changed || busy || active.some((row) => !row.name.trim())}
            onClick={save}
          >
            Save columns
          </button>
        </span>
      </div>
    </section>
  );
}
