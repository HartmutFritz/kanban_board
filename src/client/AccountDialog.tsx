import { useState, type FormEvent } from 'react';
import type { Account } from '../shared/domain';
import { api, NetworkError, post } from './api';
import { ErrorMessage, Modal } from './components';

const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body) });

/** One form of the account dialog, with its own result message. */
function useForm() {
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<string>, form?: HTMLFormElement) {
    setBusy(true);
    setError('');
    setDone('');
    try {
      setDone(await task());
      form?.reset();
    } catch (error) {
      setError(
        error instanceof NetworkError
          ? 'Connect to the server to change your account.'
          : error instanceof Error
            ? error.message
            : 'Could not save the change.',
      );
    } finally {
      setBusy(false);
    }
  }
  const feedback = (
    <>
      <ErrorMessage message={error} />
      {done && (
        <p className="success-message" role="status">
          {done}
        </p>
      )}
    </>
  );
  return { busy, run, feedback };
}

/** Name, email, password, and other devices of the signed-in account. All need a connection. */
export function AccountDialog({
  user,
  onUpdated,
  onClose,
}: {
  user: Account;
  onUpdated: (user: Account) => void;
  onClose: () => void;
}) {
  const name = useForm();
  const email = useForm();
  const password = useForm();
  const devices = useForm();
  const values = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
  };

  return (
    <Modal title="Your account" onClose={onClose}>
      <form
        className="account-form"
        aria-label="Name"
        onSubmit={(event) => {
          const input = values(event);
          void name.run(async () => {
            onUpdated(await api<Account>('/me', { method: 'PATCH', body: JSON.stringify(input) }));
            return 'Your name was saved. Teammates see it on their next sync.';
          });
        }}
      >
        <label>
          Name
          <input name="name" defaultValue={user.name} required maxLength={80} />
        </label>
        {name.feedback}
        <button className="secondary" disabled={name.busy}>
          Save name
        </button>
      </form>

      <form
        className="account-form"
        aria-label="Email"
        onSubmit={(event) => {
          const form = event.currentTarget;
          const input = values(event);
          void email.run(async () => {
            onUpdated(await api<Account>('/me/email', put(input)));
            return 'Your email was changed. Use it to sign in from now on.';
          }, form);
        }}
      >
        <h3 className="dialog-section-title">Email</h3>
        <label>
          Email address
          <input name="email" type="email" defaultValue={user.email} required maxLength={254} />
        </label>
        <label>
          Current password
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {email.feedback}
        <button className="secondary" disabled={email.busy}>
          Change email
        </button>
      </form>

      <form
        className="account-form"
        aria-label="Password"
        onSubmit={(event) => {
          const form = event.currentTarget;
          const input = values(event);
          if (input.newPassword !== input.repeatPassword) {
            event.preventDefault();
            void password.run(() => Promise.reject(new Error('The new passwords do not match.')));
            return;
          }
          void password.run(async () => {
            const { endedSessions } = await api<{ endedSessions: number }>(
              '/me/password',
              put({ currentPassword: input.currentPassword, newPassword: input.newPassword }),
            );
            return `Your password was changed.${endedSessions ? ` ${endedSessions} other ${endedSessions === 1 ? 'device was' : 'devices were'} signed out.` : ''}`;
          }, form);
        }}
      >
        <h3 className="dialog-section-title">Password</h3>
        <label>
          Current password
          <input name="currentPassword" type="password" autoComplete="current-password" required />
        </label>
        <label>
          New password
          <input
            name="newPassword"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        </label>
        <label>
          Repeat new password
          <input
            name="repeatPassword"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={128}
            required
          />
        </label>
        <small className="muted">Use at least 12 characters. Other devices are signed out.</small>
        {password.feedback}
        <button className="secondary" disabled={password.busy}>
          Change password
        </button>
      </form>

      <section className="account-form" aria-label="Other devices">
        <h3 className="dialog-section-title">Other devices</h3>
        <p className="muted">
          Signed in somewhere you no longer use? Sign out everywhere except this device. Changes
          they have not synchronized yet stay on those devices.
        </p>
        {devices.feedback}
        <button
          className="secondary"
          disabled={devices.busy}
          onClick={() =>
            void devices.run(async () => {
              const { endedSessions } = await api<{ endedSessions: number }>(
                '/me/sessions/end-others',
                post({}),
              );
              return endedSessions
                ? `${endedSessions} other ${endedSessions === 1 ? 'device was' : 'devices were'} signed out.`
                : 'No other devices were signed in.';
            })
          }
        >
          Sign out other devices
        </button>
      </section>
    </Modal>
  );
}
