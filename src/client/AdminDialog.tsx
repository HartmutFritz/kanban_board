import { useEffect, useState } from 'react';
import type { AdminUser, PasswordResetLink } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { Avatar, ErrorMessage, Modal } from './components';

const passwordResetLink = (token: string) => `${location.origin}/reset/${token}`;

/**
 * Server administration: every account, with administrator access, disabling (which signs the
 * account out everywhere), and password-reset links for people who cannot sign in.
 */
export function AdminDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [accounts, setAccounts] = useState<AdminUser[]>();
  const [reset, setReset] = useState<{ name: string; link: PasswordResetLink }>();
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const failed = (error: unknown) =>
    setError(
      error instanceof NetworkError
        ? 'Connect to the server to manage accounts.'
        : error instanceof Error
          ? error.message
          : 'The change could not be saved.',
    );
  useEffect(() => {
    api<AdminUser[]>('/admin/users').then(setAccounts).catch(failed);
  }, []);

  async function change(account: AdminUser, update: { admin?: boolean; disabled?: boolean }) {
    setBusy(true);
    setError('');
    try {
      const next = await api<AdminUser>(`/admin/users/${account.id}`, {
        method: 'PATCH',
        body: JSON.stringify(update),
      });
      setAccounts((list) => list?.map((item) => (item.id === next.id ? next : item)));
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  }
  async function createReset(account: AdminUser) {
    setBusy(true);
    setError('');
    setCopied(false);
    try {
      const link = await api<PasswordResetLink>(
        `/admin/users/${account.id}/password-reset`,
        post({}),
      );
      setReset({ name: account.name, link });
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  }
  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setError('Copying is not available here. Select the link and copy it.');
    }
  }

  return (
    <Modal title="Administration" onClose={onClose}>
      <p className="muted">
        Disabled accounts are signed out everywhere and cannot sign in. Their boards and tasks stay
        as they are. A reset link lets someone choose a new password; send it to them yourself.
      </p>
      {reset && (
        <div className="invite-link" role="status" aria-label="Password reset link">
          <input
            readOnly
            aria-label={`Reset link for ${reset.name}`}
            value={passwordResetLink(reset.link.token)}
            onFocus={(event) => event.currentTarget.select()}
          />
          <button
            className="primary"
            onClick={() => void copy(passwordResetLink(reset.link.token))}
          >
            {copied ? 'Copied' : 'Copy link'}
          </button>
          <small className="muted">
            For {reset.name}, valid for 24 hours and once. Creating another link replaces it.
          </small>
        </div>
      )}
      <ErrorMessage message={error} />
      {!accounts ? (
        <p className="muted">Loading accounts…</p>
      ) : (
        <ul className="member-list admin-list" aria-label="Accounts">
          {accounts.map((account) => (
            <li key={account.id}>
              <Avatar name={account.name} />
              <span>
                <strong>
                  {account.name}
                  {account.id === userId && ' (you)'}
                </strong>
                <small>{account.email}</small>
                <small>
                  {[
                    account.admin && 'Administrator',
                    account.disabled && 'Disabled',
                    `${account.boards} ${account.boards === 1 ? 'board' : 'boards'}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              {account.id !== userId && (
                <span className="member-actions">
                  <button
                    className="text-button"
                    disabled={busy || account.disabled}
                    aria-label={`Create a password reset link for ${account.name}`}
                    onClick={() => void createReset(account)}
                  >
                    Reset password
                  </button>
                  <button
                    className="text-button"
                    disabled={busy}
                    aria-label={`${account.admin ? 'Remove administrator access from' : 'Make'} ${account.name}${account.admin ? '' : ' an administrator'}`}
                    onClick={() => void change(account, { admin: !account.admin })}
                  >
                    {account.admin ? 'Remove admin' : 'Make admin'}
                  </button>
                  <button
                    className={`text-button ${account.disabled ? '' : 'danger'}`}
                    disabled={busy}
                    aria-label={`${account.disabled ? 'Enable' : 'Disable'} ${account.name}`}
                    onClick={() => void change(account, { disabled: !account.disabled })}
                  >
                    {account.disabled ? 'Enable' : 'Disable'}
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
