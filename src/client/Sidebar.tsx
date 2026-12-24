import type { BoardSummary, Progress } from '../shared/domain';
import { ProgressCount } from './Progress';
import { Icon, initials } from './components';

/** Workspace navigation. Collapsed, it becomes a compact rail (and a drawer on small screens). */
export function Sidebar({
  boards,
  progress,
  selectedId,
  collapsed,
  onCollapse,
  onSelect,
  onRefresh,
  onCreate,
  onOpenSettings,
}: {
  boards: BoardSummary[];
  /** Done/total per board, from the boards downloaded to this device. */
  progress: Record<string, Progress | undefined>;
  selectedId: string | undefined;
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
  onSelect: (boardId: string) => void;
  onRefresh: () => void;
  onCreate: () => void;
  onOpenSettings: () => void;
}) {
  return (
    <aside className="sidebar" aria-label="Workspace sidebar">
      <div className="sidebar-top">
        <a className="brand sidebar-label" href="/">
          teamboard
        </a>
        <button
          className="icon-button"
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          aria-controls="workspace-navigation"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          onClick={() => onCollapse(!collapsed)}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <div className="sidebar-heading">
        <span className="sidebar-label">Workspaces</span>
        <button className="icon-button" onClick={onRefresh} aria-label="Refresh boards">
          <Icon name="refresh" />
        </button>
      </div>
      <nav id="workspace-navigation" aria-label="Workspaces">
        {boards.map((summary) => (
          <button
            key={summary.id}
            className={`board-link ${summary.id === selectedId ? 'selected' : ''}`}
            onClick={() => onSelect(summary.id)}
            aria-label={summary.name}
            aria-current={summary.id === selectedId ? 'page' : undefined}
            title={summary.name}
          >
            <span className="workspace-symbol">
              <Icon name="board" />
            </span>
            <span className="workspace-initials" aria-hidden="true">
              {initials(summary.name)}
            </span>
            <span className="sidebar-label">{summary.name}</span>
            <ProgressCount progress={progress[summary.id]} />
          </button>
        ))}
      </nav>
      <button className="new-board" onClick={onCreate} aria-label="New board" title="New board">
        <Icon name="plus" />
        <span className="sidebar-label">New board</span>
      </button>
      <div className="sidebar-bottom">
        <button
          className="sidebar-settings"
          onClick={onOpenSettings}
          aria-label="Settings"
          title="Settings"
        >
          <Icon name="settings" />
          <span className="sidebar-label">Settings</span>
        </button>
      </div>
    </aside>
  );
}
