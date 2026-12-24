import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { labelsOf, orderMembers, progressOf, type Progress } from '../shared/domain';
import type { TaskFilter } from './task-meta';
import { useAccountPreferences } from './account-preferences';
import { AccountDialog } from './AccountDialog';
import { AdminDialog } from './AdminDialog';
import { Auth } from './Auth';
import { Board } from './Board';
import { BoardForm, BoardSettings, type SettingsTab } from './BoardDialogs';
import { HelpDialog } from './HelpDialog';
import { useBoards } from './boards';
import { ErrorMessage, Icon } from './components';
import { invitationFromLocation, InvitationPage } from './Invitation';
import { OnboardingTips } from './OnboardingTips';
import { BoardProgress } from './Progress';
import { useTheme } from './preferences';
import { usePwa, useViewportHeight } from './pwa';
import { resetFromLocation, ResetPasswordPage } from './ResetPassword';
import { SavedChanges } from './SavedChanges';
import { useSession } from './session';
import { Settings } from './Settings';
import { Sidebar } from './Sidebar';
import { store } from './store';
import { usePush } from './push';
import { useSynchronization } from './sync';
import { SyncState } from './SyncState';
import { resolveShortcuts } from './task-shortcuts';

export function App() {
  useTheme();
  useViewportHeight();
  const pwa = usePwa();
  const session = useSession();
  const { user } = session;
  const [live, setLive] = useState(false);
  const preferences = useAccountPreferences(user?.id, live);
  const boards = useBoards(user?.id, live);
  const { summaries, selectedId } = boards;
  const [creating, setCreating] = useState(false);
  // Board settings, and the tab they open on.
  const [sharing, setSharing] = useState<SettingsTab | false>(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<TaskFilter>('');
  const [error, setError] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [invitation, setInvitation] = useState(invitationFromLocation);
  const [passwordReset, setPasswordReset] = useState(resetFromLocation);
  const [accountOpen, setAccountOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  // A board joined through an invitation, opened once the session's hooks know the account.
  const [joinedBoard, setJoinedBoard] = useState<string>();
  const view = useLiveQuery(
    () => (user && selectedId ? store.view(user.id, selectedId) : Promise.resolve(undefined)),
    [user?.id, selectedId],
  );
  const sync = useSynchronization(user?.id, selectedId, live);
  usePush(user?.id, {
    board: (boardId) => {
      if (boardId === selectedId) void sync.synchronize();
    },
    // Added, removed, or deleted: refresh the list and check the board itself, which downloads
    // a new board for offline use or forgets one this account can no longer open.
    boards: (boardId) => {
      void boards.refresh();
      sync.checkBoard(boardId);
    },
    preferences: () => void preferences.refresh(),
    sync: () => {
      void sync.synchronize();
      void boards.refresh();
      void preferences.refresh();
    },
    status: setLive,
  });
  const cached = view?.board;
  // Members, and so swimlanes, in this person's own order for the board.
  const laneOrder = cached ? preferences.laneOrders[cached.id] : undefined;
  const board = useMemo(
    () => cached && { ...cached, members: orderMembers(cached.members, laneOrder) },
    [cached, laneOrder],
  );
  // Vim mode needs a keyboard: touch-only devices keep the plain fields.
  const vim = useMemo(
    () =>
      preferences.vimMode && !matchMedia('(hover: none) and (pointer: coarse)').matches
        ? { config: preferences.vimConfig }
        : undefined,
    [preferences.vimMode, preferences.vimConfig],
  );
  useEffect(() => {
    // Load the editor ahead of the first task form.
    if (vim) void import('./VimField');
  }, [vim]);
  const bindings = useMemo(() => resolveShortcuts(preferences.shortcuts), [preferences.shortcuts]);
  const grouped = Boolean(board && preferences.boardViews[board.id] === 'lanes');
  const savedChanges = view?.operations.filter((entry) => entry.status !== 'pending') ?? [];
  const collapsed = preferences.sidebarCollapsed;
  // Progress of every downloaded board for the sidebar; the open board includes queued changes.
  const cachedProgress = useLiveQuery(
    async () =>
      user
        ? Object.fromEntries(
            (await store.boards.where('userId').equals(user.id).toArray()).map((cached) => [
              cached.id,
              progressOf(cached.columns, cached.tasks),
            ]),
          )
        : {},
    [user?.id],
    {} as Record<string, Progress | undefined>,
  );
  const progress = board
    ? { ...cachedProgress, [board.id]: progressOf(board.columns, board.tasks) }
    : cachedProgress;

  useEffect(() => {
    setSearch('');
    setFilter('');
    setShowSaved(false);
    setSharing(false);
  }, [user?.id, selectedId]);
  useEffect(() => setError(''), [user?.id]);
  useEffect(() => {
    if (!joinedBoard || !user) return;
    setJoinedBoard(undefined);
    // List the board before selecting it, then download it for offline use.
    void boards.refresh().then(() => {
      boards.select(joinedBoard);
      sync.checkBoard(joinedBoard);
    });
  }, [joinedBoard, user, boards, sync]);

  function selectBoard(id: string) {
    boards.select(id);
    if (matchMedia('(max-width: 720px)').matches) preferences.setSidebarCollapsed(true);
  }
  // The next or previous board in the sidebar's order, wrapping around at either end.
  function switchBoard(step: 1 | -1) {
    const list = summaries ?? [];
    const index = list.findIndex((summary) => summary.id === selectedId);
    if (list.length < 2 || index < 0) return;
    boards.select(list[(index + step + list.length) % list.length]!.id);
  }
  async function signOut() {
    try {
      await session.signOut(new Set((summaries ?? []).map((summary) => summary.id)));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not sign out.');
    }
  }

  if (!session.ready)
    return (
      <div className="loading-screen">
        <span className="brand">▥ teamboard</span>
        <p>Opening your workspace…</p>
      </div>
    );
  if (passwordReset)
    return (
      <ResetPasswordPage
        token={passwordReset}
        onAuthenticated={session.authenticated}
        onDone={() => {
          history.replaceState(null, '', '/');
          setPasswordReset(undefined);
        }}
      />
    );
  if (invitation)
    return (
      <InvitationPage
        token={invitation}
        user={user}
        onAuthenticated={session.authenticated}
        onDone={(boardId) => {
          history.replaceState(null, '', '/');
          setInvitation(undefined);
          setJoinedBoard(boardId);
        }}
      />
    );
  if (!user || session.reauthenticate)
    return <Auth onAuthenticated={session.authenticated} reauthenticate={session.reauthenticate} />;
  return (
    <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>
      {!collapsed && (
        <button
          className="sidebar-backdrop"
          aria-label="Close sidebar"
          onClick={() => preferences.setSidebarCollapsed(true)}
        />
      )}
      <Sidebar
        boards={summaries ?? []}
        progress={progress}
        selectedId={selectedId}
        collapsed={collapsed}
        onCollapse={preferences.setSidebarCollapsed}
        onSelect={selectBoard}
        onRefresh={() => void boards.refresh()}
        onCreate={() => setCreating(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <main className="main-content">
        <header className="topbar">
          <h1>
            {board?.name ??
              summaries?.find((summary) => summary.id === selectedId)?.name ??
              'Boards'}
          </h1>
          <SyncState
            status={sync.status}
            pendingCount={sync.pendingCount}
            reviewCount={savedChanges.length}
            onRetry={() => void sync.synchronize()}
            onSignIn={session.requestReauthentication}
          />
        </header>
        <div className="content-padding">
          <ErrorMessage message={error || boards.error} />
          {sync.status === 'error' && <ErrorMessage message={sync.message} />}
          {board ? (
            <>
              <div className="board-toolbar">
                <div className="toolbar-left">
                  <div className="view-toggle" role="group" aria-label="Board layout">
                    <button
                      aria-pressed={!grouped}
                      className={!grouped ? 'active' : ''}
                      onClick={() => preferences.setBoardView(board.id, 'board')}
                    >
                      <Icon name="board" /> Board
                    </button>
                    <button
                      aria-pressed={grouped}
                      className={grouped ? 'active' : ''}
                      onClick={() => preferences.setBoardView(board.id, 'lanes')}
                    >
                      <Icon name="rows" /> By assignee
                    </button>
                  </div>
                  <BoardProgress progress={progress[board.id]} />
                </div>
                <div className="toolbar-right">
                  {savedChanges.length > 0 && (
                    <button className="conflict-button" onClick={() => setShowSaved(!showSaved)}>
                      {savedChanges.length} saved {savedChanges.length === 1 ? 'change' : 'changes'}{' '}
                      to review
                    </button>
                  )}
                  <select
                    className="task-filter"
                    aria-label="Filter tasks"
                    value={filter}
                    onChange={(event) => setFilter(event.target.value as TaskFilter)}
                  >
                    <option value="">All tasks</option>
                    <option value="overdue">Overdue</option>
                    <option value="week">Due within 7 days</option>
                    {labelsOf(board).map((label) => (
                      <option key={label.id} value={`label:${label.id}`}>
                        Label: {label.name}
                      </option>
                    ))}
                  </select>
                  <label className="search-box">
                    <Icon name="search" />
                    <input
                      ref={searchInput}
                      aria-label="Search tasks"
                      type="search"
                      value={search}
                      onChange={(event) => setSearch(event.target.value)}
                      placeholder="Search tasks…"
                    />
                  </label>
                  <button className="secondary share-button" onClick={() => setSharing('members')}>
                    <Icon name="users" />
                    <span>Team · {board.members.length}</span>
                  </button>
                </div>
              </div>
              {showSaved && <SavedChanges entries={savedChanges} userId={user.id} board={board} />}
              <Board
                key={board.id}
                board={board}
                userId={user.id}
                search={search}
                filter={filter}
                grouped={grouped}
                bindings={bindings}
                vim={vim}
                formFields={preferences.formFields}
                onSearch={() => searchInput.current?.focus()}
                onHelp={() => setHelpOpen(true)}
                onSwitchBoard={switchBoard}
              />
            </>
          ) : selectedId ? (
            <section className="empty-state">
              <h1>Opening your board</h1>
              <p>Connect once to download this board for offline use.</p>
              <button className="secondary" onClick={() => void sync.synchronize()}>
                Try again
              </button>
            </section>
          ) : (
            <section className="empty-state">
              <h2>No boards yet</h2>
              <button className="primary" onClick={() => setCreating(true)}>
                <Icon name="plus" /> Create your first board
              </button>
            </section>
          )}
        </div>
      </main>
      {creating && (
        <BoardForm userId={user.id} onClose={() => setCreating(false)} onCreated={selectBoard} />
      )}
      {sharing && board && (
        <BoardSettings
          board={board}
          userId={user.id}
          shortcuts={preferences.shortcuts}
          onShortcutsChange={preferences.setShortcuts}
          onReorderMembers={(memberIds) => preferences.setLaneOrder(board.id, memberIds)}
          initialTab={sharing}
          onClose={() => setSharing(false)}
        />
      )}
      {settingsOpen && (
        <Settings
          user={user}
          pwa={pwa}
          vimMode={preferences.vimMode}
          vimConfig={preferences.vimConfig}
          onVimChange={preferences.setVim}
          formFields={preferences.formFields}
          onFormFieldsChange={preferences.setFormFields}
          onClose={() => setSettingsOpen(false)}
          onLogout={() => {
            void signOut().then(() => setSettingsOpen(false));
          }}
          onOpenAccount={() => {
            setSettingsOpen(false);
            setAccountOpen(true);
          }}
          onOpenAdmin={() => {
            setSettingsOpen(false);
            setAdminOpen(true);
          }}
        />
      )}
      {accountOpen && (
        <AccountDialog
          user={user}
          onUpdated={session.updated}
          onClose={() => setAccountOpen(false)}
        />
      )}
      {helpOpen && (
        <HelpDialog
          bindings={bindings}
          onCustomize={() => {
            setHelpOpen(false);
            setSharing('shortcuts');
          }}
          onClose={() => setHelpOpen(false)}
        />
      )}
      {adminOpen && <AdminDialog userId={user.id} onClose={() => setAdminOpen(false)} />}
      {board && (
        <OnboardingTips
          userId={user.id}
          boardId={board.id}
          paused={
            settingsOpen || creating || Boolean(sharing) || helpOpen || accountOpen || adminOpen
          }
          allowed={preferences.tipsAllowed}
          bindings={bindings}
          onDismiss={preferences.dismissTips}
        />
      )}
    </div>
  );
}
