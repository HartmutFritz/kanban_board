import { lazy, Suspense, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  expectedFor,
  labelsOf,
  taskLabels,
  FORM_FIELDS,
  type BoardSnapshot,
  type FormField,
  type FormFields,
  type Operation,
  type Task,
  type TaskFields,
} from '../shared/domain';
import { appendPosition } from './ordering';
import { ErrorMessage, Modal } from './components';
import { titleAssignee } from './title-assignee';

// Loaded only for accounts that use Vim mode.
const VimField = lazy(() => import('./VimField'));

export type Enqueue = (operation: Operation, label: string) => Promise<void>;
export interface EditorState {
  task?: Task;
  columnId: string;
  assigneeId: string | null;
}

const sameLabels = (a: string[], b: string[]) =>
  a.length === b.length && [...a].sort().join() === [...b].sort().join();

/** The form for a new task or an existing one. */
export function TaskEditor({
  board,
  editor,
  enqueue,
  vim,
  formFields = {},
  onClose,
  onSaved,
}: {
  board: BoardSnapshot;
  editor: EditorState;
  enqueue: Enqueue;
  /** Optional fields this person hides. */
  formFields?: FormFields;
  /** Vim keys for the title and description, with the account's configuration file. */
  vim?: { config: string };
  onClose: () => void;
  onSaved: (taskId: string, version?: string) => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const shown = Object.fromEntries(
    FORM_FIELDS.map((field) => [field, formFields[field] !== false]),
  ) as Record<FormField, boolean>;
  const submitForm = () => form.current?.requestSubmit();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hintId = useId();
  const original = editor.task;
  const title = useRef<HTMLInputElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  // The title as typed, for "+name" (see title-assignee.ts).
  const [titleText, setTitleText] = useState(original?.title ?? '');
  const mention = titleAssignee(titleText, board.members);
  const mentionId = useId();
  const mentionHint = mention.kind !== 'none' && (
    <small id={mentionId} className="muted field-hint mention-hint" role="status">
      {mention.kind === 'match'
        ? `Assigned to ${mention.member.name} when saved.`
        : mention.kind === 'ambiguous'
          ? `+${mention.token} fits ${mention.members.map((member) => member.name).join(', ')}. Type more of the name.`
          : `No member is called “${mention.token}”; +${mention.token} stays in the title.`}
    </small>
  );
  useEffect(() => {
    // The form opens at the end of the title, for a new task and an existing one alike.
    // This runs after the dialog has opened, which would otherwise focus its close button.
    const field = title.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [original]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    const columnId = String(form.get('columnId'));
    const chosen = new Set(form.getAll('labels').map(String));
    // "+name" in the title assigns the task, whatever the assignee field says.
    const typed = titleAssignee(String(form.get('title')), board.members);
    const fields: TaskFields = {
      title: (typed.kind === 'match' ? typed.title : String(form.get('title'))).trim(),
      description: String(form.get('description')),
      columnId,
      assigneeId: typed.kind === 'match' ? typed.member.id : String(form.get('assigneeId')) || null,
      // In the board's label order, so unchanged selections compare equal.
      labels: labelsOf(board)
        .map((label) => label.id)
        .filter((id) => chosen.has(id)),
      dueDate: String(form.get('dueDate') ?? '') || null,
      position:
        original && original.columnId === columnId
          ? original.position
          : appendPosition(
              board.tasks,
              (task) => task.columnId === columnId && task.id !== original?.id,
            ),
    };
    try {
      if (!fields.title) throw new Error('Give this task a title.');
      const id = crypto.randomUUID();
      const taskId = original?.id ?? crypto.randomUUID();
      let version: string | undefined = original ? undefined : id;
      if (original) {
        const changes = Object.fromEntries(
          Object.entries(fields).filter(([field, value]) =>
            field === 'labels'
              ? !sameLabels(taskLabels(original), value as string[])
              : (original[field as keyof TaskFields] ?? null) !== value,
          ),
        );
        if (Object.keys(changes).length) {
          await enqueue(
            {
              id,
              type: 'update',
              taskId: original.id,
              changes,
              expected: expectedFor(original, changes),
            },
            `Edit “${fields.title}”`,
          );
          version = id;
        }
      } else
        await enqueue({ id, type: 'create', taskId, task: fields }, `Create “${fields.title}”`);
      onSaved(taskId, version);
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save the task.');
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!original) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    try {
      await enqueue(
        {
          id: crypto.randomUUID(),
          type: 'delete',
          taskId: original.id,
          expectedVersion: original.version,
        },
        `Delete “${original.title}”`,
      );
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not delete the task.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={original ? 'Task details' : 'New task'} onClose={onClose}>
      <form ref={form} onSubmit={(event) => void submit(event)}>
        {vim ? (
          <Suspense fallback={<p className="muted">Loading Vim mode…</p>}>
            <div className="vim-label">Title</div>
            <VimField
              name="title"
              label="Title"
              multiline={false}
              initialValue={original?.title ?? ''}
              placeholder="What needs to happen?"
              config={vim.config}
              insertMode={!original}
              autoFocus
              onChange={setTitleText}
              onSubmit={submitForm}
              onQuit={onClose}
            />
            {mentionHint}
            <div className="vim-label">Description</div>
            <VimField
              name="description"
              label="Description"
              multiline
              initialValue={original?.description ?? ''}
              placeholder="Add context, links, or a few helpful details…"
              config={vim.config}
              insertMode={!original}
              autoFocus={false}
              onSubmit={submitForm}
              onQuit={onClose}
            />
            <small className="muted field-hint vim-hint">
              Vim mode: Enter in normal mode or :w saves, :q or Escape twice in normal mode closes.
              Enter in insert mode starts a new line in the description.
            </small>
          </Suspense>
        ) : (
          <>
            <label>
              Title
              <input
                ref={title}
                name="title"
                defaultValue={original?.title ?? ''}
                placeholder="What needs to happen?"
                maxLength={200}
                required
                aria-describedby={mention.kind !== 'none' ? mentionId : undefined}
                onChange={(event) => setTitleText(event.target.value)}
              />
            </label>
            {mentionHint}
            <label>
              Description
              <textarea
                ref={description}
                name="description"
                aria-describedby={hintId}
                defaultValue={original?.description ?? ''}
                onKeyDown={(event) => {
                  // Enter saves, like in the title; Shift+Enter starts a new line.
                  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing)
                    return;
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }}
                placeholder="Add context, links, or a few helpful details…"
                rows={5}
                maxLength={10_000}
              />
            </label>
            <small id={hintId} className="muted field-hint">
              Enter saves the task. Shift+Enter starts a new line.
            </small>
          </>
        )}
        {/* A hidden field keeps its value: the column added to, the default assignee, or
            what the task already has. */}
        {!shown.status && <input type="hidden" name="columnId" value={editor.columnId} />}
        {!shown.assignee && (
          <input type="hidden" name="assigneeId" value={editor.assigneeId ?? ''} />
        )}
        {!shown.dueDate && <input type="hidden" name="dueDate" value={original?.dueDate ?? ''} />}
        {(shown.status || shown.assignee) && (
          <div className="form-row">
            {shown.status && (
              <label>
                Status
                <select name="columnId" defaultValue={editor.columnId}>
                  {board.columns.map((column) => (
                    <option key={column.id} value={column.id}>
                      {column.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {shown.assignee && (
              <label>
                Assignee
                <select name="assigneeId" defaultValue={editor.assigneeId ?? ''}>
                  <option value="">Unassigned</option>
                  {board.members.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        )}
        {shown.dueDate && (
          <div className="form-row">
            <label>
              Due date
              <input type="date" name="dueDate" defaultValue={original?.dueDate ?? ''} />
            </label>
          </div>
        )}
        {labelsOf(board).length > 0 && (
          <fieldset className="label-picker">
            <legend>Labels</legend>
            {labelsOf(board).map((label) => (
              <label key={label.id} className={`label-option label-${label.color}`}>
                <input
                  type="checkbox"
                  name="labels"
                  value={label.id}
                  defaultChecked={original ? taskLabels(original).includes(label.id) : false}
                />
                {label.name}
              </label>
            ))}
          </fieldset>
        )}
        <ErrorMessage message={error} />
        <footer className="dialog-actions">
          {original && (
            <button
              type="button"
              className="danger text-button"
              disabled={busy}
              onClick={() => void remove()}
            >
              {confirmDelete ? 'Confirm delete' : 'Delete task'}
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Saving…' : original ? 'Save changes' : 'Create task'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
