import { useId, useState, type FormEvent } from 'react';
import { labelsOf, type BoardSnapshot, type Member, type Shortcuts } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { ColumnEditor } from './ColumnEditor';
import { LabelEditor } from './LabelEditor';
import { Invitations } from './Invitations';
import { Avatar, ErrorMessage, Icon, Modal, tabPanelProps, Tabs } from './components';
import { ShortcutEditor } from './ShortcutEditor';
import { store } from './store';

export function BoardForm({
  onClose,
  onCreated,
  userId,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
  userId: string;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const board = await api<BoardSnapshot>('/boards', post({ name: form.get('name') }));
      await store.transaction('rw', store.boards, store.summaries, async () => {
        await store.saveSnapshot(userId, board);
        await store.summaries.put({ userId, id: board.id, name: board.name, role: 'owner' });
      });
      onCreated(board.id);
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not create the board.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="New board" onClose={onClose}>
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Board name
          <input
            name="name"
            placeholder="e.g. Product development"
            autoFocus
            required
            maxLength={100}
          />
        </label>
        <ErrorMessage message={error} />
        <footer className="dialog-actions">
          <button className="secondary" type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {busy ? 'Creating…' : 'Create board'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

type Confirmation = { message: string; action: string; run: () => Promise<void> };

/**
 * Board settings in tabs: members and invitations, columns, labels, the account's keyboard
 * shortcuts, and the board's name and deletion. Owners manage the board; members can leave it.
 * Board changes need a connection; shortcuts are saved offline.
 */
export type SettingsTab = 'members' | 'columns' | 'labels' | 'shortcuts' | 'general';

export function BoardSettings({
  board,
  userId,
  shortcuts,
  onShortcutsChange,
  onReorderMembers,
  initialTab = 'members',
  onClose,
}: {
  board: BoardSnapshot;
  userId: string;
  /** The account's keyboard shortcuts, edited on their own tab. */
  shortcuts: Shortcuts;
  onShortcutsChange: (changes: Shortcuts) => void;
  /** Saves this person's own order of the members and swimlanes; works offline. */
  onReorderMembers: (memberIds: string[]) => void;
  /** The tab to open on; the Team button opens Members. */
  initialTab?: SettingsTab;
  onClose: () => void;
}) {
  const tabsId = useId();
  const [chosenTab, setTab] = useState<SettingsTab>(initialTab);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const role = board.members.find((member) => member.id === userId)?.role;
  const owner = role === 'owner';

  async function attempt(task: () => Promise<void>, failure: string) {
    setBusy(true);
    setError('');
    setAdded(false);
    try {
      await task();
      setConfirmation(undefined);
    } catch (error) {
      setError(
        error instanceof NetworkError
          ? 'Connect to the server to change this board.'
          : error instanceof Error
            ? error.message
            : failure,
      );
    } finally {
      setBusy(false);
    }
  }
  // The server answers with the changed board; cache it and its sidebar entry together.
  async function saved(next: BoardSnapshot) {
    await store.transaction('rw', store.boards, store.summaries, async () => {
      await store.saveSnapshot(userId, next);
      const role = next.members.find((member) => member.id === userId)?.role ?? 'member';
      await store.summaries.put({ userId, id: next.id, name: next.name, role });
    });
  }
  // After deleting or leaving, the board disappears from this device, and the dialog with it.
  const gone = () => store.forgetBoard(userId, board.id, true);

  function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name');
    void attempt(
      async () => saved(await api<BoardSnapshot>(`/boards/${board.id}`, patch({ name }))),
      'Could not rename the board.',
    );
  }
  function addMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const email = new FormData(formElement).get('email');
    void attempt(async () => {
      await saved(await api<BoardSnapshot>(`/boards/${board.id}/members`, post({ email })));
      formElement.reset();
      setAdded(true);
    }, 'Could not add the member.');
  }
  function reorder(index: number, step: -1 | 1) {
    const memberIds = board.members.map((member) => member.id);
    [memberIds[index], memberIds[index + step]] = [memberIds[index + step]!, memberIds[index]!];
    onReorderMembers(memberIds);
  }
  const remove = (member: Member) =>
    setConfirmation({
      message: `Remove ${member.name} from this board? Their tasks become unassigned.`,
      action: 'Remove member',
      run: async () =>
        saved(await api<BoardSnapshot>(`/boards/${board.id}/members/${member.id}`, deletion())),
    });
  const transfer = (member: Member) =>
    setConfirmation({
      message: `Make ${member.name} the owner? You stay a member, but can no longer manage the board.`,
      action: 'Make owner',
      run: async () =>
        saved(
          await api<BoardSnapshot>(`/boards/${board.id}/owner`, {
            method: 'PUT',
            body: JSON.stringify({ userId: member.id }),
          }),
        ),
    });
  const leave = () =>
    setConfirmation({
      message:
        'Leave this board? It is removed from your devices, including changes not yet synchronized. An owner can add you again.',
      action: 'Leave board',
      run: async () => {
        await api(`/boards/${board.id}/members/${userId}`, deletion());
        await gone();
      },
    });
  const destroy = () =>
    setConfirmation({
      message: `Delete “${board.name}” with all of its tasks, for every member? This cannot be undone.`,
      action: 'Delete board permanently',
      run: async () => {
        await api(`/boards/${board.id}`, deletion());
        await gone();
      },
    });

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'members', label: 'Members' },
    ...(owner
      ? [{ id: 'columns', label: 'Columns' } as const, { id: 'labels', label: 'Labels' } as const]
      : []),
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'general', label: 'General' },
  ];
  // Handing the board over removes the owner's tabs, possibly the open one.
  const tab = tabs.some((each) => each.id === chosenTab) ? chosenTab : 'members';
  function select(next: SettingsTab) {
    setTab(next);
    setConfirmation(undefined);
    setError('');
    setAdded(false);
  }

  return (
    <Modal title="Board settings" onClose={onClose}>
      <Tabs id={tabsId} label="Board settings" tabs={tabs} selected={tab} onSelect={select} />
      <div {...tabPanelProps(tabsId, tab)}>
        {tab === 'members' && (
          <>
            <p className="muted">
              Members can view and edit every task on this board.
              {owner && ' Add someone who already has an account on this server.'}
              {board.members.length > 1 &&
                ' Use the arrows to choose the order of the swimlanes. The order is yours alone.'}
            </p>
            <ul className="member-list">
              {board.members.map((member, index) => (
                <li key={member.id}>
                  {board.members.length > 1 && (
                    <span className="member-order">
                      <button
                        className="icon-button"
                        aria-label={`Move ${member.name} up`}
                        title="Move up"
                        disabled={index === 0}
                        onClick={() => reorder(index, -1)}
                      >
                        <Icon name="up" />
                      </button>
                      <button
                        className="icon-button"
                        aria-label={`Move ${member.name} down`}
                        title="Move down"
                        disabled={index === board.members.length - 1}
                        onClick={() => reorder(index, 1)}
                      >
                        <Icon name="down" />
                      </button>
                    </span>
                  )}
                  <Avatar name={member.name} />
                  <span>
                    <strong>{member.name}</strong>
                    <small>{member.email}</small>
                  </span>
                  <span className="role">{member.role}</span>
                  {owner && member.id !== userId && (
                    <span className="member-actions">
                      <button
                        className="text-button"
                        aria-label={`Make ${member.name} the owner`}
                        disabled={busy}
                        onClick={() => transfer(member)}
                      >
                        Make owner
                      </button>
                      <button
                        className="text-button danger"
                        aria-label={`Remove ${member.name}`}
                        disabled={busy}
                        onClick={() => remove(member)}
                      >
                        Remove
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
            {owner && (
              <form onSubmit={addMember}>
                <label>
                  Email address
                  <input type="email" name="email" placeholder="teammate@example.com" required />
                </label>
                {added && (
                  <p className="success-message" role="status">
                    Member added. They can now open this board.
                  </p>
                )}
                <footer className="dialog-actions">
                  <button className="primary" disabled={busy}>
                    {busy ? 'Saving…' : 'Add member'}
                  </button>
                </footer>
              </form>
            )}
            {owner && <Invitations boardId={board.id} />}
          </>
        )}
        {tab === 'columns' && owner && (
          <ColumnEditor
            // Start over from the saved columns whenever they change.
            key={board.columns.map((column) => `${column.id}:${column.name}:${column.done}`).join()}
            board={board}
            busy={busy}
            onSave={(layout) =>
              void attempt(
                async () =>
                  saved(
                    await api<BoardSnapshot>(`/boards/${board.id}/columns`, {
                      method: 'PUT',
                      body: JSON.stringify(layout),
                    }),
                  ),
                'Could not save the columns.',
              )
            }
          />
        )}
        {tab === 'labels' && owner && (
          <LabelEditor
            // Start over from the saved labels whenever they change.
            key={labelsOf(board)
              .map((label) => `${label.id}:${label.name}:${label.color}`)
              .join()}
            board={board}
            busy={busy}
            onSave={(labels) =>
              void attempt(
                async () =>
                  saved(
                    await api<BoardSnapshot>(`/boards/${board.id}/labels`, {
                      method: 'PUT',
                      body: JSON.stringify(labels),
                    }),
                  ),
                'Could not save the labels.',
              )
            }
          />
        )}
        {tab === 'shortcuts' && (
          <ShortcutEditor shortcuts={shortcuts} onChange={onShortcutsChange} />
        )}
        {tab === 'general' && (
          <>
            {owner ? (
              <form className="board-name-form" onSubmit={rename}>
                <label>
                  Board name
                  <input name="name" defaultValue={board.name} required maxLength={100} />
                </label>
                <button className="secondary" disabled={busy}>
                  Rename
                </button>
              </form>
            ) : (
              <p className="muted">
                {board.members.find((member) => member.role === 'owner')?.name ?? 'The owner'} owns
                this board and can rename it, change its columns and labels, and add members.
              </p>
            )}
            {!confirmation && (
              <footer className="board-danger-zone">
                {owner ? (
                  <button className="text-button danger" onClick={destroy}>
                    Delete board
                  </button>
                ) : (
                  <button className="text-button danger" onClick={leave}>
                    Leave board
                  </button>
                )}
              </footer>
            )}
          </>
        )}
        {confirmation && (
          <div className="confirmation" role="alertdialog" aria-label={confirmation.action}>
            <p>{confirmation.message}</p>
            <div className="inline-actions">
              <button className="secondary" onClick={() => setConfirmation(undefined)}>
                Cancel
              </button>
              <button
                className="danger-button"
                disabled={busy}
                onClick={() => void attempt(confirmation.run, `Could not ${confirmation.action}.`)}
              >
                {confirmation.action}
              </button>
            </div>
          </div>
        )}
        <ErrorMessage message={error} />
      </div>
    </Modal>
  );
}

const deletion = (): RequestInit => ({ method: 'DELETE' });
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) });
