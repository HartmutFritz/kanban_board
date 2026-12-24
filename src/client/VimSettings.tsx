import { useId, useMemo, useState } from 'react';
import { VIM_CONFIG_LIMIT } from '../shared/domain';
import { parseVimConfig, type VimConfigError } from './vim-config';

const EXAMPLE = `" Lines like in a vimrc. Comments start with a quote.
let mapleader = " "
imap jk <Esc>
nnoremap <Leader>w :w<CR>`;

/**
 * Vim mode for task titles and descriptions, and the account's configuration file for it. Both
 * follow the account to its other devices and work offline.
 */
export function VimSettings({
  vimMode,
  vimConfig,
  onChange,
}: {
  vimMode: boolean;
  vimConfig: string;
  onChange: (changes: { vimMode?: boolean; vimConfig?: string }) => void;
}) {
  const [draft, setDraft] = useState(vimConfig);
  const [saved, setSaved] = useState('');
  const [applied, setApplied] = useState<VimConfigError[]>([]);
  const editorId = useId();
  const problems = useMemo(() => parseVimConfig(draft).errors, [draft]);
  const shown = draft === vimConfig && applied.length ? applied : problems;

  async function save() {
    onChange({ vimConfig: draft });
    // Applying also finds options the editor does not know.
    const { applyVimConfig } = await import('./VimField');
    setApplied(applyVimConfig(draft));
    setSaved('Configuration saved.');
  }
  async function load(file: File | undefined) {
    if (!file) return;
    if (file.size > VIM_CONFIG_LIMIT * 4) {
      setSaved('That file is too large for a configuration.');
      return;
    }
    setDraft(await file.text());
    setSaved('File loaded. Save it to use it.');
  }

  return (
    <fieldset className="settings-section">
      <legend>Vim mode</legend>
      <label className="setting-toggle">
        <span>Edit task titles and descriptions with Vim keys</span>
        <input
          type="checkbox"
          checked={vimMode}
          onChange={(event) => onChange({ vimMode: event.target.checked })}
        />
      </label>
      <p className="muted">
        New tasks start in insert mode, existing ones in normal mode. Enter in normal mode or :w
        saves. Not used on touch screens.
      </p>
      {vimMode && (
        <>
          <label htmlFor={editorId} className="vim-config-label">
            Configuration file
          </label>
          <textarea
            id={editorId}
            className="vim-config"
            value={draft}
            placeholder={EXAMPLE}
            rows={7}
            spellCheck={false}
            maxLength={VIM_CONFIG_LIMIT}
            onChange={(event) => {
              setDraft(event.target.value);
              setSaved('');
              setApplied([]);
            }}
          />
          <p className="muted">
            Supported: map, noremap (also n, i, v, x), unmap, mapclear, set, and let mapleader.
          </p>
          {shown.length > 0 && (
            <ul className="vim-config-errors" aria-label="Configuration problems">
              {shown.map((problem) => (
                <li key={`${problem.line}:${problem.message}`}>
                  {problem.line > 0 && `Line ${problem.line}: `}
                  {problem.message}
                </li>
              ))}
            </ul>
          )}
          <div className="inline-actions">
            <button
              type="button"
              className="secondary"
              disabled={draft === vimConfig}
              onClick={() => void save()}
            >
              Save configuration
            </button>
            <label className="text-button file-button">
              Load from file…
              <input
                type="file"
                accept=".vim,.vimrc,.txt,text/plain"
                onChange={(event) => void load(event.target.files?.[0])}
              />
            </label>
          </div>
          {saved && (
            <p className="success-message" role="status">
              {saved}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}
