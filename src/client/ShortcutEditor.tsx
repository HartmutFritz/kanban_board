import { useId, useState, type KeyboardEvent } from 'react';
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  type Shortcuts,
} from '../shared/domain';
import { keyName, resolveShortcuts, SHORTCUT_LABELS, shortcutKey } from './task-shortcuts';

const ACTIONS = SHORTCUT_LABELS;

/**
 * The account's single-key board shortcuts. Choosing a key that another action has swaps the
 * two. Changes apply at once, work offline, and follow the account to its other devices.
 */
export function ShortcutEditor({
  shortcuts,
  onChange,
}: {
  shortcuts: Shortcuts;
  onChange: (changes: Shortcuts) => void;
}) {
  const [recording, setRecording] = useState<ShortcutAction>();
  const [message, setMessage] = useState('');
  const id = useId();
  const bindings = resolveShortcuts(shortcuts);
  const customized = SHORTCUT_ACTIONS.some(
    (action) => bindings[action] !== DEFAULT_SHORTCUTS[action],
  );

  function assign(action: ShortcutAction, key: string | null) {
    const changes: Shortcuts = { [action]: key };
    const other = key && SHORTCUT_ACTIONS.find((each) => each !== action && bindings[each] === key);
    if (other) changes[other] = bindings[action];
    onChange(changes);
    setMessage(
      key === null
        ? `${ACTIONS[action]} is turned off.`
        : other
          ? `${keyName(key)} now does “${ACTIONS[action]}”. “${ACTIONS[other]}” ${bindings[action] ? `moved to ${keyName(bindings[action])}` : 'is turned off'}.`
          : `${keyName(key)} now does “${ACTIONS[action]}”.`,
    );
  }
  function record(action: ShortcutAction, event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'Tab') return setRecording(undefined);
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') return setRecording(undefined);
    // Wait for the key that a modifier like Shift combines with.
    if (['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Dead'].includes(event.key))
      return;
    const key =
      !event.ctrlKey && !event.metaKey && !event.altKey && shortcutKey(event.key, event.shiftKey);
    if (!key) {
      setMessage(
        'Use a single letter, digit, or symbol key, with Shift if you like, but without Ctrl, Alt, or ⌘. Arrow keys, Enter, and Space are not available.',
      );
      return;
    }
    setRecording(undefined);
    assign(action, key);
  }

  return (
    <section aria-label="Keyboard shortcuts">
      <p className="muted">
        Your own shortcuts, on every board and every device you sign in on. They pause while you
        type or a dialog is open. Arrow keys always move the focus, and Enter opens a task.
      </p>
      <ul className="shortcut-list">
        {SHORTCUT_ACTIONS.map((action) => {
          const key = bindings[action];
          const chosen = shortcuts[action];
          const lost = Boolean(chosen && !key);
          return (
            <li key={action}>
              <span>
                {ACTIONS[action]}
                {lost && (
                  <small className="muted">
                    {keyName(chosen!)} is taken by another action on another device.
                  </small>
                )}
              </span>
              <button
                id={`${id}-${action}`}
                type="button"
                className={`shortcut-key ${recording === action ? 'recording' : ''}`}
                aria-label={
                  recording === action
                    ? `Press a key for ${ACTIONS[action]}, or Escape to cancel`
                    : `Change the key for ${ACTIONS[action]}, currently ${key ? keyName(key) : 'off'}`
                }
                onClick={() => {
                  setMessage('');
                  setRecording(recording === action ? undefined : action);
                }}
                onKeyDown={(event) => {
                  if (recording === action) record(action, event);
                }}
                onBlur={() => setRecording((current) => (current === action ? undefined : current))}
              >
                {recording === action ? 'Press a key…' : key ? <kbd>{key}</kbd> : 'Off'}
              </button>
              <button
                type="button"
                className="text-button"
                aria-label={`${key ? 'Turn off' : 'Turn on'} ${ACTIONS[action]}`}
                onClick={() => {
                  if (key) return assign(action, null);
                  const fallback = DEFAULT_SHORTCUTS[action];
                  if (SHORTCUT_ACTIONS.some((each) => bindings[each] === fallback)) {
                    setMessage(`${keyName(fallback)} is in use. Press a key for this action.`);
                    setRecording(action);
                    document.getElementById(`${id}-${action}`)?.focus();
                  } else assign(action, fallback);
                }}
              >
                {key ? 'Turn off' : 'Turn on'}
              </button>
            </li>
          );
        })}
      </ul>
      <p className="shortcut-message" role="status">
        {message}
      </p>
      <div className="inline-actions">
        <button
          type="button"
          className="secondary"
          disabled={!customized}
          onClick={() => {
            onChange({ ...DEFAULT_SHORTCUTS });
            setMessage('Default shortcuts restored.');
          }}
        >
          Restore defaults
        </button>
        <button
          type="button"
          className="text-button"
          disabled={SHORTCUT_ACTIONS.every((action) => !bindings[action])}
          onClick={() => {
            onChange(Object.fromEntries(SHORTCUT_ACTIONS.map((action) => [action, null])));
            setMessage('All single-key shortcuts are turned off.');
          }}
        >
          Turn all off
        </button>
      </div>
    </section>
  );
}
