import { useState } from 'react';
import {
  LABEL_COLORS,
  LABEL_LIMIT,
  labelsOf,
  taskLabels,
  type BoardSnapshot,
  type Label,
  type LabelColor,
  type LabelSet,
} from '../shared/domain';
import { Icon } from './components';

/**
 * Edits a board's labels: name, color, order, add, and remove. Nothing changes until the owner
 * saves. Removing a label takes it off every task that has it.
 */
export function LabelEditor({
  board,
  busy,
  onSave,
}: {
  board: BoardSnapshot;
  busy: boolean;
  onSave: (labels: LabelSet) => void;
}) {
  const saved = labelsOf(board);
  const [rows, setRows] = useState<Label[]>(saved);
  const usage = (id: string) => board.tasks.filter((task) => taskLabels(task).includes(id)).length;
  const changed =
    rows.length !== saved.length ||
    rows.some(
      (row, index) =>
        row.id !== saved[index]?.id ||
        row.name !== saved[index]?.name ||
        row.color !== saved[index]?.color,
    );
  const update = (id: string, change: Partial<Label>) =>
    setRows(rows.map((row) => (row.id === id ? { ...row, ...change } : row)));
  function add() {
    const used = new Set(rows.map((row) => row.color));
    const color = LABEL_COLORS.find((candidate) => !used.has(candidate)) ?? 'gray';
    let number = rows.length + 1;
    const names = new Set(rows.map((row) => row.name.toLocaleLowerCase()));
    while (names.has(`label ${number}`)) number += 1;
    setRows([...rows, { id: crypto.randomUUID(), name: `Label ${number}`, color }]);
  }
  const removedInUse = saved
    .filter((label) => !rows.some((row) => row.id === label.id))
    .reduce((count, label) => count + usage(label.id), 0);

  return (
    <section aria-label="Labels">
      <p className="muted">
        Every member can add these labels to tasks and filter by them. Removing a label takes it off
        its tasks.
      </p>
      {rows.length > 0 && (
        <ol className="column-editor label-editor">
          {rows.map((row, index) => (
            <li key={row.id}>
              <span className={`label-swatch label-${row.color}`} aria-hidden="true" />
              <input
                aria-label={`Label ${index + 1} name`}
                value={row.name}
                maxLength={30}
                onChange={(event) => update(row.id, { name: event.target.value })}
              />
              <select
                aria-label={`${row.name} color`}
                value={row.color}
                onChange={(event) => update(row.id, { color: event.target.value as LabelColor })}
              >
                {LABEL_COLORS.map((color) => (
                  <option key={color} value={color}>
                    {color[0]!.toUpperCase() + color.slice(1)}
                  </option>
                ))}
              </select>
              <button
                className="icon-button"
                aria-label={`Remove ${row.name}`}
                title={
                  usage(row.id)
                    ? `Remove label (used on ${usage(row.id)} ${usage(row.id) === 1 ? 'task' : 'tasks'})`
                    : 'Remove label'
                }
                onClick={() => setRows(rows.filter((item) => item.id !== row.id))}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ol>
      )}
      {removedInUse > 0 && (
        <p className="muted" role="status">
          Saving removes the deleted labels from {removedInUse}{' '}
          {removedInUse === 1 ? 'task' : 'tasks'}.
        </p>
      )}
      <div className="inline-actions">
        <button className="text-button" disabled={rows.length >= LABEL_LIMIT} onClick={add}>
          <Icon name="plus" /> Add label
        </button>
        <span className="column-editor-save">
          <button className="secondary" disabled={!changed || busy} onClick={() => setRows(saved)}>
            Undo changes
          </button>
          <button
            className="primary"
            disabled={!changed || busy || rows.some((row) => !row.name.trim())}
            onClick={() =>
              onSave({
                labels: rows.map((row) => ({ ...row, name: row.name.trim() })),
              })
            }
          >
            Save labels
          </button>
        </span>
      </div>
    </section>
  );
}
