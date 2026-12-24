import { useEffect, useState, type FormEvent } from 'react';
import type { Account } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { ErrorMessage } from './components';

const RESET_PATH = /^\/reset\/([0-9a-f]{64})\/?$/;

/** The password-reset token in the current URL, if the app was opened from a reset link. */
export function resetFromLocation() {
  return RESET_PATH.exec(location.pathname)?.[1];
}

const message = (error: unknown, fallback: string) =>
  error instanceof NetworkError
    ? 'Connect to the server to reset your password.'
    : error instanceof Error
      ? error.message
      : fallback;

/** Shown for `/reset/<token>`: choose a new password, which signs in on this device. */
export function ResetPasswordPage({
  token,
  onAuthenticated,
  onDone,
}: {
  token: string;
  onAuthenticated: (user: Account) => void;
  onDone: () => void;
}) {
  const [account, setAccount] = useState<{ name: string; email: string }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api<{ name: string; email: string }>(`/password-resets/${token}`)
      .then((value) => {
        if (active) setAccount(value);
      })
      .catch((error: unknown) => {
        if (active) setError(message(error, 'This reset link could not be opened.'));
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (form.get('password') !== form.get('repeat')) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const user = await api<Account>(
        `/password-resets/${token}`,
        post({ password: form.get('password') }),
      );
      onAuthenticated(user);
      onDone();
    } catch (error) {
      setError(message(error, 'Could not reset the password.'));
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <section className="auth-panel">
        <div className="auth-form invitation-panel">
          <a className="brand" href="/">
            teamboard
          </a>
          <h1>{account ? 'Choose a new password' : 'Reset your password'}</h1>
          {account ? (
            <form onSubmit={(event) => void submit(event)}>
              <p className="muted">
                For {account.name} ({account.email}). Every other device is signed out.
              </p>
              <label>
                New password
                <input
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                  autoFocus
                />
              </label>
              <label>
                Repeat new password
                <input
                  name="repeat"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                />
              </label>
              <small className="muted">Use at least 12 characters.</small>
              <ErrorMessage message={error} />
              <button className="primary full" disabled={busy}>
                {busy ? 'Saving…' : 'Set password and sign in'}
              </button>
            </form>
          ) : error ? (
            <>
              <ErrorMessage message={error} />
              <button className="primary full" onClick={onDone}>
                Continue to teamboard
              </button>
            </>
          ) : (
            <p className="muted">Checking your reset link…</p>
          )}
        </div>
      </section>
    </div>
  );
}
