import { FORM_FIELDS, type Account, type FormField, type FormFields } from '../shared/domain';
import { Avatar, Icon, Modal } from './components';
import { useTheme } from './preferences';
import { OfflineStorage } from './OfflineStorage';
import { VimSettings } from './VimSettings';
import type { PwaState } from './pwa';

const FORM_FIELD_LABELS: Record<FormField, string> = {
  status: 'Status',
  assignee: 'Assignee',
  dueDate: 'Due date',
};

/**
 * Where the people using this server find its source code. If you run a modified version, the
 * AGPL asks you to offer them your source: point this to it.
 */
const SOURCE_URL = 'https://github.com/HartmutFritz/kanban_board';

export function Settings({
  user,
  pwa,
  vimMode,
  vimConfig,
  onVimChange,
  formFields,
  onFormFieldsChange,
  onClose,
  onLogout,
  onOpenAccount,
  onOpenAdmin,
}: {
  user: Account;
  pwa: PwaState;
  vimMode: boolean;
  vimConfig: string;
  onVimChange: (changes: { vimMode?: boolean; vimConfig?: string }) => void;
  formFields: FormFields;
  onFormFieldsChange: (changes: FormFields) => void;
  onClose: () => void;
  onLogout: () => void;
  onOpenAccount: () => void;
  onOpenAdmin: () => void;
}) {
  const [theme, setTheme] = useTheme();
  return (
    <Modal title="Settings" onClose={onClose}>
      <fieldset className="settings-section">
        <legend>Appearance</legend>
        <div className="theme-options">
          {(['light', 'dark'] as const).map((option) => (
            <label key={option} className="theme-option">
              <input
                type="radio"
                name="theme"
                value={option}
                checked={theme === option}
                onChange={() => setTheme(option)}
              />
              <Icon name={option === 'light' ? 'sun' : 'moon'} />
              <span>{option === 'light' ? 'Light' : 'Dark'}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="settings-section">
        <legend>Task form</legend>
        <p className="muted">
          Fields to show when you add or edit a task. Hidden fields keep their values.
        </p>
        {FORM_FIELDS.map((field) => (
          <label key={field} className="setting-toggle">
            <span>{FORM_FIELD_LABELS[field]}</span>
            <input
              type="checkbox"
              checked={formFields[field] !== false}
              onChange={(event) => onFormFieldsChange({ [field]: event.target.checked })}
            />
          </label>
        ))}
      </fieldset>
      <VimSettings vimMode={vimMode} vimConfig={vimConfig} onChange={onVimChange} />
      <OfflineStorage userId={user.id} pwa={pwa} />
      <div className="settings-account">
        <Avatar name={user.name} />
        <span>
          <strong>{user.name}</strong>
          <small>{user.email}</small>
        </span>
        <button className="secondary" onClick={onLogout}>
          <Icon name="logout" />
          Sign out
        </button>
      </div>
      <div className="inline-actions settings-links">
        <button className="text-button" onClick={onOpenAccount}>
          Name, email, and password
        </button>
        {user.admin && (
          <button className="text-button" onClick={onOpenAdmin}>
            Administration
          </button>
        )}
      </div>
      <p className="muted">
        Teamboard is free software under the AGPL-3.0 license.{' '}
        <a href={SOURCE_URL} target="_blank" rel="noreferrer">
          Source code
        </a>
      </p>
    </Modal>
  );
}
