import { useEffect, useState, type FormEvent } from 'react';
import type { Account, InvitationPreview } from '../shared/domain';
import { api, post } from './api';
import { ErrorMessage } from './components';

export function Auth({
  onAuthenticated,
  reauthenticate = false,
  invitation,
}: {
  onAuthenticated: (user: Account) => void;
  reauthenticate?: boolean;
  /** Opened from an invitation link: registration is allowed even while it is closed. */
  invitation?: InvitationPreview & { token: string };
}) {
  const [register, setRegister] = useState(Boolean(invitation));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Hidden only once the server confirms registration is closed; it enforces the setting anyway.
  const [registrationOpen, setRegistrationOpen] = useState(true);
  const invited = Boolean(invitation);
  useEffect(() => {
    // An invitation allows registration whatever the server's setting.
    if (invited) return;
    let active = true;
    api<{ registration: 'open' | 'closed' }>('/auth/options')
      .then((options) => {
        if (!active) return;
        setRegistrationOpen(options.registration === 'open');
        if (options.registration === 'closed') setRegister(false);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [invited]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (register && form.get('password') !== form.get('repeat')) {
      setError('The passwords do not match.');
      return;
    }
    // The repeated password is checked here only; the server receives one.
    form.delete('repeat');
    if (register && invitation) form.set('invitation', invitation.token);
    setBusy(true);
    setError('');
    try {
      const user = await api<Account>(
        `/auth/${register ? 'register' : 'login'}`,
        post(Object.fromEntries(form)),
      );
      onAuthenticated(user);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="auth-page">
      <section className="auth-panel">
        <div className="auth-form">
          <a className="brand" href="/">
            teamboard
          </a>
          <h1>
            {invitation
              ? `Join “${invitation.boardName}”`
              : reauthenticate
                ? 'Sign in to reconnect'
                : register
                  ? 'Create account'
                  : 'Sign in'}
          </h1>
          {invitation && (
            <p className="muted">
              {invitation.invitedBy} invited you.{' '}
              {register
                ? 'Create an account to join, or sign in if you already have one.'
                : 'Sign in to join.'}
            </p>
          )}
          {reauthenticate && (
            <p className="muted">Your offline changes are still saved on this device.</p>
          )}
          <form onSubmit={(event) => void submit(event)}>
            {register && (
              <label>
                Your name
                <input name="name" autoComplete="name" required maxLength={80} autoFocus />
              </label>
            )}
            <label>
              Email address
              <input
                name="email"
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                autoFocus={!register}
                // An invitation for one address can only be used with that address.
                defaultValue={invitation?.email ?? undefined}
                readOnly={Boolean(invitation?.email)}
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete={register ? 'new-password' : 'current-password'}
                minLength={12}
                maxLength={128}
                required
              />
            </label>
            {register && (
              <label>
                Repeat password
                <input
                  name="repeat"
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={128}
                  required
                />
              </label>
            )}
            {register && <small className="muted">Use at least 12 characters.</small>}
            <ErrorMessage message={error} />
            <button className="primary full" disabled={busy}>
              {busy
                ? 'Connecting…'
                : register
                  ? invitation
                    ? 'Create account and join'
                    : 'Create account'
                  : invitation
                    ? 'Sign in and join'
                    : 'Sign in'}
            </button>
          </form>
          {registrationOpen ? (
            <p className="auth-switch">
              {register ? 'Already have an account?' : 'New here?'}{' '}
              <button
                className="text-button"
                onClick={() => {
                  setRegister(!register);
                  setError('');
                }}
              >
                {register ? 'Sign in' : 'Create an account'}
              </button>
            </p>
          ) : (
            <p className="auth-switch muted">
              New accounts are created by this server's administrator.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
