import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { history, insertNewline } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import {
  drawSelection,
  EditorView,
  keymap,
  placeholder as placeholderText,
} from '@codemirror/view';
import { getCM, Vim, vim } from '@replit/codemirror-vim';
import { LEADER_PLACEHOLDER, parseVimConfig, type VimConfigError } from './vim-config';

type VimAdapter = NonNullable<ReturnType<typeof getCM>>;
/** The editor as Vim's own commands take it; its Vim state exists once the editor does. */
type VimEditor = Parameters<typeof Vim.handleEx>[0];
const vimOf = (editor: EditorView) => getCM(editor) as VimEditor | null;
const EVENT = 'teamboard-vim';
/** Two Escapes in normal mode within this time close the form. */
const DOUBLE_ESCAPE_MS = 500;

/** Ex commands that save or close the task form, sent to the field as a DOM event. */
function signal(cm: VimAdapter, action: 'submit' | 'quit') {
  (cm as unknown as { cm6: EditorView }).cm6.dom.dispatchEvent(
    new CustomEvent(EVENT, { detail: action, bubbles: false }),
  );
}
Vim.defineEx('write', 'w', (cm) => signal(cm, 'submit'));
Vim.defineEx('wq', 'wq', (cm) => signal(cm, 'submit'));
Vim.defineEx('xit', 'x', (cm) => signal(cm, 'submit'));
Vim.defineEx('quit', 'q', (cm) => signal(cm, 'quit'));

let appliedConfig: string | undefined;
/** The leader key, when the configuration maps keys after it. */
let leaderKey: string | undefined;

/**
 * Applies a configuration file to every Vim field: earlier mappings are cleared first. Returns
 * the lines that could not be applied, together with the ones that could not be read.
 */
export function applyVimConfig(text: string): VimConfigError[] {
  const { commands, errors, leader } = parseVimConfig(text);
  leaderKey = commands.some(
    (command) => 'lhs' in command && command.lhs.includes(LEADER_PLACEHOLDER),
  )
    ? leader
    : undefined;
  Vim.mapclear();
  for (const command of commands) {
    try {
      if (command.kind === 'map')
        (command.recursive ? Vim.map : Vim.noremap)(command.lhs, command.rhs, command.context!);
      else if (command.kind === 'unmap') Vim.unmap(command.lhs, command.context!);
      else if (command.kind === 'mapclear') Vim.mapclear(command.context);
      else {
        const failure = Vim.setOption(command.name, command.value);
        if (failure) errors.push({ line: command.line, message: failure.message });
      }
    } catch (error) {
      errors.push({
        line: command.line,
        message: error instanceof Error ? error.message : 'This line could not be applied.',
      });
    }
  }
  appliedConfig = text;
  return errors.sort((a, b) => a.line - b.line);
}

const theme = EditorView.theme({
  '&': { fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-content': { padding: '9px 11px', fontFamily: 'var(--mono)', caretColor: 'var(--text)' },
  '.cm-line': { padding: '0' },
  // Monospace, as in a terminal editor: columns line up for Vim motions and visual blocks.
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.5' },
  '.cm-placeholder': { color: 'var(--faint)' },
  // A steady cursor in every mode: the blink animation of both cursor layers is off.
  '.cm-cursorLayer': { animation: 'none !important' },
  '.cm-cursor': { borderLeftColor: 'var(--text)', borderLeftWidth: '2px' },
  '.cm-panels': {
    background: 'var(--subtle)',
    color: 'var(--muted)',
    fontSize: '12px',
  },
  '.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-panels input': { color: 'var(--text)', background: 'transparent' },
  '.cm-fat-cursor': { background: 'var(--accent) !important', color: 'var(--surface) !important' },
  // Only the focused field shows a cursor.
  '&:not(.cm-focused) .cm-cursorLayer': { display: 'none' },
});

/**
 * A task title or description edited with Vim keys. Its text is kept in a hidden field with
 * `name`, so the form reads it like any other field.
 *
 * Enter saves in normal mode, and in the title also in insert mode; in the description, insert
 * mode Enter starts a new line. :w, :wq, and :x save; :q, and Escape in normal mode, close.
 */
export default function VimField({
  name,
  label,
  multiline,
  initialValue,
  placeholder,
  config,
  insertMode,
  autoFocus,
  onChange,
  onSubmit,
  onQuit,
}: {
  name: string;
  label: string;
  multiline: boolean;
  initialValue: string;
  placeholder: string;
  /** The account's Vim configuration file. */
  config: string;
  /** Start in insert mode (a new task) rather than normal mode. */
  insertMode: boolean;
  /** Focus this field, with the cursor at the end of its text. */
  autoFocus: boolean;
  /** The text after each change. */
  onChange?: (value: string) => void;
  onSubmit: () => void;
  onQuit: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const hidden = useRef<HTMLInputElement>(null);
  const view = useRef<EditorView>(null);
  const handlers = useRef({ onSubmit, onQuit, onChange });
  // When Escape was last pressed in normal mode, for a double Escape.
  const lastEscape = useRef(0);
  useLayoutEffect(() => {
    handlers.current = { onSubmit, onQuit, onChange };
  });

  useEffect(() => {
    if (appliedConfig !== config) applyVimConfig(config);
  }, [config]);

  useEffect(() => {
    if (appliedConfig === undefined) applyVimConfig(config);
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: initialValue,
        extensions: [
          // Vim first, so its keys take precedence over the other key bindings.
          vim({ status: true }),
          // CodeMirror draws the cursor (instead of the browser), and it does not blink.
          drawSelection({ cursorBlinkRate: 0 }),
          history(),
          theme,
          placeholderText(placeholder),
          EditorView.contentAttributes.of({
            'aria-label': label,
            'aria-multiline': String(multiline),
          }),
          multiline
            ? [EditorView.lineWrapping, keymap.of([{ key: 'Enter', run: insertNewline }])]
            : // A title is one line: o, O, and pasted line breaks cannot add another.
              EditorState.transactionFilter.of((transaction) =>
                transaction.newDoc.lines > 1 ? [] : transaction,
              ),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            const text = update.state.doc.toString();
            if (hidden.current) hidden.current.value = text;
            handlers.current.onChange?.(text);
          }),
        ],
      }),
    });
    view.current = editor;
    if (hidden.current) hidden.current.value = initialValue;
    const onSignal = (event: Event) => {
      const action = (event as CustomEvent<'submit' | 'quit'>).detail;
      if (action === 'submit') handlers.current.onSubmit();
      else handlers.current.onQuit();
    };
    editor.dom.addEventListener(EVENT, onSignal);
    const cm = vimOf(editor);
    const length = editor.state.doc.length;
    if (insertMode) {
      editor.dispatch({ selection: { anchor: length } });
      if (cm) Vim.handleEx(cm, 'startinsert');
    } else {
      // Normal mode rests on the last character, not after it.
      const last = editor.state.doc.sliceString(length - 1, length);
      editor.dispatch({ selection: { anchor: last && last !== '\n' ? length - 1 : length } });
    }
    // After the dialog has opened: opening it moves the focus to its first button.
    const frame = autoFocus ? requestAnimationFrame(() => editor.focus()) : 0;
    return () => {
      cancelAnimationFrame(frame);
      editor.dom.removeEventListener(EVENT, onSignal);
      editor.destroy();
      view.current = null;
    };
    // The editor is created once; later prop changes do not reset what was typed.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Runs before CodeMirror sees the key, which happens on its content element further down.
  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    const editor = view.current;
    const state = editor && getCM(editor)?.state.vim;
    // Keys typed into Vim's own command line (:, /) belong to it.
    if (!editor || !state || !editor.contentDOM.contains(event.target as Node)) return;
    // Any other key between two Escapes means they are not a double Escape.
    if (event.key !== 'Escape') lastEscape.current = 0;
    // The leader starts a leader mapping in normal and visual mode; see LEADER_PLACEHOLDER.
    if (
      leaderKey !== undefined &&
      event.key === leaderKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      !state.insertMode &&
      !state.inputState?.keyBuffer.length
    ) {
      event.preventDefault();
      event.stopPropagation();
      Vim.handleKey(vimOf(editor)!, LEADER_PLACEHOLDER, 'user');
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const idle =
      !state.insertMode &&
      !state.visualMode &&
      !state.inputState?.keyBuffer.length &&
      !state.inputState?.operator;
    if (event.key === 'Enter' && (idle || (!multiline && state.insertMode))) {
      event.preventDefault();
      event.stopPropagation();
      handlers.current.onSubmit();
    } else if (event.key === 'Escape') {
      // The dialog closes on Escape unless it is prevented; Vim decides here instead.
      event.preventDefault();
      event.stopPropagation();
      if (!idle) {
        Vim.handleKey(vimOf(editor)!, '<Esc>', 'user');
        return;
      }
      // In normal mode one Escape does nothing; two in quick succession close without saving.
      if (event.timeStamp - lastEscape.current < DOUBLE_ESCAPE_MS) handlers.current.onQuit();
      else lastEscape.current = event.timeStamp;
    }
  }

  return (
    <div
      className={`vim-field ${multiline ? 'multiline' : ''}`}
      ref={host}
      onKeyDownCapture={keydown}
    >
      {/* Its value is set by the editor only: React would reset a hidden field's defaultValue
          on every render. */}
      <input type="hidden" name={name} ref={hidden} />
    </div>
  );
}
