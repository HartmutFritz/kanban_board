import { SHORTCUT_ACTIONS } from '../shared/domain';
import { Modal } from './components';
import { SHORTCUT_LABELS, shortcutKey, type Bindings } from './task-shortcuts';

function Keys({ keys }: { keys: (string | null)[] }) {
  const shown = keys.filter((key): key is string => Boolean(key));
  if (!shown.length) return <span className="muted">Off</span>;
  return (
    <span className="help-keys">
      {shown.map((key, index) => (
        <span key={key}>
          {index > 0 && <span className="muted"> or </span>}
          <kbd>{key}</kbd>
        </span>
      ))}
    </span>
  );
}

const ARROWS = { left: '←', down: '↓', up: '↑', right: '→' } as const;

/** Fixed keys that cannot be changed. */
const FIXED: [string, string[]][] = [
  ['Open the focused task', ['Enter']],
  ['Open the next board', ['Ctrl', 'J']],
  ['Open the previous board', ['Ctrl', 'K']],
  ['Redo the last undone move', ['Ctrl', 'R']],
  ['Close a dialog, or cancel a drag', ['Esc']],
  ['Save the task in the task form', ['Enter']],
  ['New line in a description', ['Shift', 'Enter']],
];

const TIPS = [
  'Double-click a task to open it. Drag it from anywhere on the card; on a touch screen, press and hold first.',
  'Choose By assignee to see one row per person. Team → Members sets the order of the rows, just for you.',
  'Boards you have opened work offline. The status at the top right shows when your changes reach the server.',
  'If a teammate changed the same thing while you were offline, your version waits under “saved changes to review”.',
  'The filter next to search shows overdue tasks, tasks due this week, or one label.',
];

/** Every keyboard shortcut with this person's keys, then the most important tips. */
export function HelpDialog({
  bindings,
  onCustomize,
  onClose,
}: {
  bindings: Bindings;
  onCustomize: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title="Keyboard shortcuts"
      onClose={onClose}
      onKeyDown={(event) => {
        // The focus keys scroll the help, like the arrow keys (j and k by default).
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const key = shortcutKey(event.key, event.shiftKey);
        const step = key === bindings.down ? 1 : key === bindings.up ? -1 : 0;
        if (!key || !step) return;
        event.preventDefault();
        event.currentTarget.scrollBy({ top: step * 60 });
      }}
    >
      <p className="muted">Board shortcuts pause while you type in a field or a dialog is open.</p>
      <table className="help-table">
        <tbody>
          {SHORTCUT_ACTIONS.map((action) => (
            <tr key={action}>
              <th scope="row">{SHORTCUT_LABELS[action]}</th>
              <td>
                <Keys
                  keys={
                    action in ARROWS
                      ? [ARROWS[action as keyof typeof ARROWS], bindings[action]]
                      : [bindings[action]]
                  }
                />
              </td>
            </tr>
          ))}
          {FIXED.map(([label, keys]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>
                <span className="help-keys">
                  {keys.map((key, index) => (
                    <span key={key}>
                      {index > 0 && <span className="muted"> </span>}
                      <kbd>{key}</kbd>
                    </span>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="inline-actions">
        <button type="button" className="text-button" onClick={onCustomize}>
          Change your shortcuts
        </button>
      </div>
      <h3 className="dialog-section-title help-tips-title">Tips</h3>
      <ul className="help-tips">
        {TIPS.map((tip) => (
          <li key={tip}>{tip}</li>
        ))}
      </ul>
    </Modal>
  );
}
